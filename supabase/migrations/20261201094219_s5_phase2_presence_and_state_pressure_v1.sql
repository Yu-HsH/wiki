-- Forward-only S5 database contention fix; apply ONLY after separate production approval.
-- Baseline: operation migration 76 (duel_v4_rematch_target_reset).
-- Atomic because temporary role/schema ACL grants are restored before COMMIT.
-- No change to item semantics, stored match data, Edge or frontend.
BEGIN;
-- This bounds best-effort presence work only in phase2-enabled S5 grant reads.
-- Legacy / non-phase2 reads use presence for supply eligibility and retain
-- their original heartbeat behavior. This does not resolve or prove the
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

-- REVIEW CANDIDATE ONLY. An isolated, additive follow-up to touch_match_presence.
-- Expected source: 76 migrations through 20261129150457; never run on linked production.
-- S5 phase2 due work does not require a freshly written presence heartbeat.
-- Run it before building the expensive STATE projection, eliminating a second
-- state read / presence write whenever work is advanced. Legacy keeps the
-- original presence-first read -> advance -> optional re-read contract.
create temp table _s5_state_owner_grant on commit drop as
select inherit_option,set_option from pg_auth_members
where roleid='ink_product_owner'::regrole and member='postgres'::regrole
  and grantor='postgres'::regrole;
grant ink_product_owner to postgres with inherit true;
grant ink_product_owner to postgres with set true;
-- The existing SECURITY DEFINER function is owned by ink_product_owner,
-- which intentionally has USAGE but not CREATE on public. Grant CREATE only
-- inside the migration's single transaction and restore exact schema ACL.
CREATE TEMP TABLE _s5_state_schema_acl ON COMMIT DROP AS
SELECT nspacl FROM pg_namespace WHERE nspname='public';
DO $schema_precheck$ BEGIN
  IF has_schema_privilege('ink_product_owner','public','CREATE') THEN
    RAISE EXCEPTION 'S5_PUBLIC_SCHEMA_UNEXPECTED_CREATE_PRIVILEGE';
  END IF;
END $schema_precheck$;
GRANT CREATE ON SCHEMA public TO ink_product_owner;
set local role ink_product_owner;

DO $s5_state_patch$
DECLARE
  target regprocedure := 'public.get_group_items_product_state_before_followup(uuid,uuid,jsonb)'::regprocedure;
  previous text := pg_get_functiondef(target);
  previous_meta jsonb;
  new_meta jsonb;
BEGIN
  IF previous IS NULL
    OR position('IF ink_product.advance_due_room_v1(r.id) THEN' in previous)=0
    OR position('EXECUTE ''SELECT ink_product.read_match_state_v1($1,$2)''' in previous)=0
    OR position('v_phase2 :=' in previous)>0
  THEN
    RAISE EXCEPTION 'S5_STATE_WRAPPER_DEFINITION_DRIFT';
  END IF;
  IF to_regprocedure('ink_product.touch_match_presence_v1(uuid,uuid,bigint)') IS NULL THEN
    RAISE EXCEPTION 'S5_STATE_REQUIRES_PRESENCE_REVIEW';
  END IF;
  SELECT jsonb_build_object('owner',proowner,'acl',proacl,'definer',prosecdef,
    'config',proconfig,'volatility',provolatile,'parallel',proparallel,'strict',proisstrict)
    INTO previous_meta FROM pg_proc WHERE oid=target;
  IF previous_meta->>'definer' <> 'true' THEN
    RAISE EXCEPTION 'S5_STATE_WRAPPER_SECURITY_DRIFT';
  END IF;

  CREATE OR REPLACE FUNCTION public.get_group_items_product_state_before_followup(
    p_room uuid,p_session uuid,p_binding jsonb
  )
  RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $body$
  DECLARE r ink_product.rooms; m ink_product.members; body jsonb; v_phase2 boolean;
  BEGIN
    SELECT * INTO r FROM ink_product.rooms
      WHERE id=p_room AND session_id=p_session AND binding=p_binding;
    SELECT * INTO m FROM ink_product.members
      WHERE room_id=r.id AND actor_id=ink_product.request_actor_v1();
    IF m.actor_id IS NULL THEN
      RAISE EXCEPTION 'PRODUCT_MATCH_UNAVAILABLE' USING ERRCODE='42501';
    END IF;
    IF r.phase='finished' OR m.status IN ('finished','left') THEN
      body := '{"ok":true,"code":"SESSION_TERMINAL","readOnly":true,"canAct":false}';
    ELSE
      IF m.status<>'playing'
        OR to_regprocedure('ink_product.read_match_state_v1(uuid,uuid)') IS NULL
      THEN RAISE EXCEPTION 'PRODUCT_MATCH_ENGINE_UNAVAILABLE' USING ERRCODE='55000'; END IF;

      v_phase2 := ink_product_engine.ink_s5_phase2_enabled_v1(r.session_id);
      IF v_phase2 THEN
        -- For phase2, eligibility to settle due supply does not rely on
        -- the state reader's presence upsert. Resolve any due commands first.
        IF ink_product.advance_due_room_v1(r.id) THEN
          SELECT * INTO r FROM ink_product.rooms
            WHERE id=p_room AND session_id=p_session AND binding=p_binding;
          SELECT * INTO m FROM ink_product.members
            WHERE room_id=r.id AND actor_id=ink_product.request_actor_v1();
        END IF;
        IF r.phase='finished' OR m.status IN ('finished','left') THEN
          body := '{"ok":true,"code":"SESSION_TERMINAL","readOnly":true,"canAct":false}';
        ELSE
          EXECUTE 'SELECT ink_product.read_match_state_v1($1,$2)'
            INTO body USING r.id,m.actor_id;
          IF jsonb_typeof(body) IS DISTINCT FROM 'object'
            OR body->>'code' IS DISTINCT FROM 'STATE' THEN
            RAISE EXCEPTION 'PRODUCT_INVALID_ENGINE_STATE';
          END IF;
        END IF;
      ELSE
        -- Preserve pre-phase2 ordering for its presence-dependent supplies.
        EXECUTE 'SELECT ink_product.read_match_state_v1($1,$2)'
          INTO body USING r.id,m.actor_id;
        IF jsonb_typeof(body) IS DISTINCT FROM 'object'
          OR body->>'code' IS DISTINCT FROM 'STATE' THEN
          RAISE EXCEPTION 'PRODUCT_INVALID_ENGINE_STATE';
        END IF;
        IF ink_product.advance_due_room_v1(r.id) THEN
          SELECT * INTO r FROM ink_product.rooms
            WHERE id=p_room AND session_id=p_session AND binding=p_binding;
          SELECT * INTO m FROM ink_product.members
            WHERE room_id=r.id AND actor_id=ink_product.request_actor_v1();
          IF r.phase='finished' OR m.status IN ('finished','left') THEN
            body := '{"ok":true,"code":"SESSION_TERMINAL","readOnly":true,"canAct":false}';
          ELSE
            EXECUTE 'SELECT ink_product.read_match_state_v1($1,$2)'
              INTO body USING r.id,m.actor_id;
            IF body->>'code' IS DISTINCT FROM 'STATE' THEN
              RAISE EXCEPTION 'PRODUCT_INVALID_ENGINE_STATE';
            END IF;
          END IF;
        END IF;
      END IF;
    END IF;
    RETURN jsonb_build_object('scope',ink_product.match_scope(r,m),'body',
      body || jsonb_build_object('binding',r.binding,
        'sessionId',r.session_id,'testOnly',false));
  END $body$;

  SELECT jsonb_build_object('owner',proowner,'acl',proacl,'definer',prosecdef,
    'config',proconfig,'volatility',provolatile,'parallel',proparallel,'strict',proisstrict)
    INTO new_meta FROM pg_proc WHERE oid=target;
  IF previous_meta IS DISTINCT FROM new_meta THEN
    RAISE EXCEPTION 'S5_STATE_WRAPPER_SECURITY_CHANGED';
  END IF;
END $s5_state_patch$;

reset role;
REVOKE CREATE ON SCHEMA public FROM ink_product_owner;
DO $schema_postcheck$ BEGIN
  IF (SELECT nspacl FROM pg_namespace WHERE nspname='public')
     IS DISTINCT FROM
     (SELECT nspacl FROM pg_temp._s5_state_schema_acl) THEN
    RAISE EXCEPTION 'S5_PUBLIC_SCHEMA_ACL_NOT_RESTORED';
  END IF;
END $schema_postcheck$;
do $restore$
begin
  if not exists(select from pg_temp._s5_state_owner_grant) then
    revoke ink_product_owner from postgres;
  else
    if not (select inherit_option from pg_temp._s5_state_owner_grant) then
      grant ink_product_owner to postgres with inherit false;
    end if;
    if not (select set_option from pg_temp._s5_state_owner_grant) then
      grant ink_product_owner to postgres with set false;
    end if;
  end if;
end $restore$;

COMMIT;
