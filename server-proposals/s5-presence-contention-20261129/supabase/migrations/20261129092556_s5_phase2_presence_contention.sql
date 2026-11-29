-- Prepared forward migration, generated with Supabase CLI 2.114.0 migration new.
-- Proposal only: outside the live 75-file migration chain; not applied to production.
-- Exact reviewed SQL body: docs/ops/sql/s5_presence_contention.review.sql.
-- Bounds phase2-enabled S5 read presence work. No legacy/non-phase2 change.
-- This addresses an observed contention amplification path, not the unknown
-- first cause of the 2026-11-29 incident. Apply only after separate approval.
-- Supabase migration up runs this file in one transaction.

do $baseline_guard$
begin
  if (select count(*) from supabase_migrations.schema_migrations) <> 75
    or (select max(version) from supabase_migrations.schema_migrations) <> '20261128075609' then
    raise exception 'S5_PRESENCE_BASELINE_DRIFT: expected exactly the reviewed 75 migrations';
  end if;
  if to_regprocedure('ink_product.touch_match_presence_v1(uuid,uuid,bigint)') is not null then
    raise exception 'S5_PRESENCE_HELPER_EXISTS: proposal must not overwrite an existing helper';
  end if;
  if (select pg_get_userbyid(proowner) from pg_proc
      where oid='ink_product.read_match_state_v1_grant(uuid,uuid)'::regprocedure)
      is distinct from 'ink_product_owner' then
    raise exception 'S5_PRESENCE_OWNER_DRIFT';
  end if;
end $baseline_guard$;

create temp table _s5_presence_owner_grant on commit drop as
select inherit_option,set_option from pg_auth_members
where roleid='ink_product_owner'::regrole and member='postgres'::regrole
  and grantor='postgres'::regrole;
grant ink_product_owner to postgres with inherit true;
grant ink_product_owner to postgres with set true;
set local role ink_product_owner;

-- No browser role can call this helper. The existing state readers still
-- validate request actor, room, active membership and owner epoch first.
-- lock_timeout is function-local and automatically restored on return.
-- It only bounds the rare initial INSERT / table-lock race; an existing
-- locked presence row is skipped without waiting.
create function ink_product.touch_match_presence_v1(
  p_session uuid,p_participant uuid,p_epoch bigint)
returns void language plpgsql
set search_path='' set lock_timeout='25ms' as $$
declare
  observed timestamptz;
  at_time timestamptz := clock_timestamp();
begin
  select p.observed_at into observed
  from ink_product_engine.ink_s3_presence_v1 p
  where (p.session_id,p.participant_id,p.owner_epoch)=
    (p_session,p_participant,p_epoch);

  if found then
    -- The previous UPSERT locked the row even when its WHERE prevented an
    -- update. A recent heartbeat must return before any row lock is taken.
    if observed>=at_time-interval '2 seconds' then return; end if;

    with available as materialized (
      select p.session_id,p.participant_id,p.owner_epoch
      from ink_product_engine.ink_s3_presence_v1 p
      where (p.session_id,p.participant_id,p.owner_epoch)=
        (p_session,p_participant,p_epoch)
        and p.observed_at<at_time-interval '2 seconds'
      for update skip locked
    )
    update ink_product_engine.ink_s3_presence_v1 p
    set observed_at=at_time
    from available a
    where (p.session_id,p.participant_id,p.owner_epoch)=
      (a.session_id,a.participant_id,a.owner_epoch)
      and p.observed_at<at_time-interval '2 seconds';
  else
    -- Start currently creates members, but does not seed presence rows.
    -- Preserve first-read creation; a simultaneous action/read may win it.
    insert into ink_product_engine.ink_s3_presence_v1
      (session_id,participant_id,owner_epoch,observed_at)
    values (p_session,p_participant,p_epoch,at_time)
    on conflict (session_id,participant_id,owner_epoch) do nothing;
  end if;
exception when lock_not_available then
  -- Presence is observational. A concurrent heartbeat/action can finish
  -- without a second state read holding a connection while waiting for it.
  -- Other database errors still propagate; gameplay work is never swallowed.
  return;
end $$;

revoke all on function ink_product.touch_match_presence_v1(uuid,uuid,bigint)
  from public,anon,authenticated,service_role;

-- Patch only the phase2-enabled path of the grant reader. The legacy reader
-- is not replaced. Non-phase2 grant reads keep the original heartbeat bytes
-- and behavior because their supply eligibility depends on fresh presence.
-- Scope validation, advancement, public signatures and ACLs remain intact.
do $patch$
declare
  target regprocedure := 'ink_product.read_match_state_v1_grant(uuid,uuid)'::regprocedure;
  legacy regprocedure := 'ink_product.read_match_state_v1_legacy(uuid,uuid)'::regprocedure;
  legacy_definition text := pg_get_functiondef(legacy);
  definition text;
  before_exact text;
  newline text;
  before_text text := $before$  INSERT INTO ink_product_engine.ink_s3_presence_v1 VALUES (r.session_id,m.participant_id,m.owner_epoch,clock_timestamp())
    ON CONFLICT (session_id,participant_id,owner_epoch) DO UPDATE SET observed_at=EXCLUDED.observed_at
    WHERE ink_product_engine.ink_s3_presence_v1.observed_at<EXCLUDED.observed_at-interval '2 seconds';$before$;
  after_text text;
begin
  if position('ink_product.touch_match_presence_v1(' in legacy_definition)>0 then
    raise exception 'S5_PRESENCE_LEGACY_DRIFT: legacy reader is already modified';
  end if;
  definition := pg_get_functiondef(target);
  newline := case when position(before_text in definition)>0 then E'\n' else E'\r\n' end;
  before_exact := replace(before_text,E'\n',newline);
  if length(definition)-length(replace(definition,before_exact,''))<>length(before_exact) then
    raise exception 'S5_PRESENCE_DEFINITION_DRIFT: %',target;
  end if;
  after_text := '  IF ink_product_engine.ink_s5_phase2_enabled_v1(r.session_id) THEN' || newline ||
    '    PERFORM ink_product.touch_match_presence_v1(r.session_id,m.participant_id,m.owner_epoch);' || newline ||
    '  ELSE' || newline || before_exact || newline || '  END IF;';
  execute replace(definition,before_exact,after_text);
  if pg_get_functiondef(legacy) is distinct from legacy_definition then
    raise exception 'S5_PRESENCE_LEGACY_CHANGED: legacy definition must remain byte-for-byte identical';
  end if;
end $patch$;

reset role;
do $restore$
begin
  if not exists(select from pg_temp._s5_presence_owner_grant) then
    revoke ink_product_owner from postgres;
  else
    if not (select inherit_option from pg_temp._s5_presence_owner_grant) then
      grant ink_product_owner to postgres with inherit false;
    end if;
    if not (select set_option from pg_temp._s5_presence_owner_grant) then
      grant ink_product_owner to postgres with set false;
    end if;
  end if;
end $restore$;
