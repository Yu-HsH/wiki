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
