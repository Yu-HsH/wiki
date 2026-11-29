-- REVIEW CANDIDATE ONLY — not a migration; not executed against production.
-- Baseline: 58705c8561caf0a7859651125f1ef235b2372271, 2026-11-29.
-- This bounds best-effort presence work. It does not resolve or prove the
-- initial cause of the 2026-11-29 S5 statement-timeout incident.
-- Promote only after isolated PostgreSQL concurrency + authority validation.
-- Use the repository's pinned Supabase CLI 2.114.0 to generate a filename:
--   npx supabase migration new s5_presence_contention
-- The CLI-generated file, not this review file, is the deployment artifact.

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

-- Patch only the existing heartbeat statement in both owner-controlled
-- readers. Scope validation, supply advancement, item and receipt behavior,
-- public RPC signatures, ownership and existing ACLs remain in their bodies.
do $patch$
declare
  target regprocedure;
  definition text;
  before_text text := $before$  INSERT INTO ink_product_engine.ink_s3_presence_v1 VALUES (r.session_id,m.participant_id,m.owner_epoch,clock_timestamp())
    ON CONFLICT (session_id,participant_id,owner_epoch) DO UPDATE SET observed_at=EXCLUDED.observed_at
    WHERE ink_product_engine.ink_s3_presence_v1.observed_at<EXCLUDED.observed_at-interval '2 seconds';$before$;
  after_text text := '  PERFORM ink_product.touch_match_presence_v1(r.session_id,m.participant_id,m.owner_epoch);';
begin
  foreach target in array array[
    'ink_product.read_match_state_v1_grant(uuid,uuid)'::regprocedure,
    'ink_product.read_match_state_v1_legacy(uuid,uuid)'::regprocedure
  ] loop
    definition := replace(pg_get_functiondef(target), E'\r\n', E'\n');
    if length(definition)-length(replace(definition,before_text,''))<>length(before_text) then
      raise exception 'S5_PRESENCE_DEFINITION_DRIFT: %',target;
    end if;
    execute replace(definition,before_text,after_text);
  end loop;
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
