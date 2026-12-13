-- 2026-12-13. Isolated DB78 only. Run inside the caller's transaction.
-- The original full list and all installation checks remain in place.
-- Preserve the original manual lookup. Only a same-time temporary grant can use the first-choice shortcut.
DO $trap_apply$
DECLARE
  prior_role text := current_setting('role');
  list_id oid := 'ink_product_engine.ink_s4_trap_choices_v1(uuid,ink_product_engine.ink_members_v1,uuid,uuid,timestamptz)'::regprocedure;
  auto_id oid := 'ink_product_engine.ink_s5_phase1_auto_execute_v1(ink_product_engine.ink_members_v1,text,uuid,uuid,integer,timestamptz)'::regprocedure;
  trap_id oid := 'ink_product_engine.ink_s5_phase2_trap_v1(uuid,ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid,text)'::regprocedure;
  first_sig constant text := 'ink_product_engine.s5_ci_first_trap_option_v1(uuid,ink_product_engine.ink_members_v1,uuid,uuid,timestamptz)';
  list_def text := pg_get_functiondef(list_id);
  auto_def text := pg_get_functiondef(auto_id);
  trap_def text := pg_get_functiondef(trap_id);
  list_hash constant text := '3276286f5db72342ac35d818a2218956a7818cdf5ac79361091263b1640c0ea5';
  first_hash constant text := 'b2a8ece60f40a73e0108a71415818fa35bbb6bae3229c2312bfadb4ae7695043';
  old_auto constant text := '00dc7033bc4bc4ff0dd0e54bd15c38f9b6686460c4372940f4588de063787a40';
  new_auto constant text := 'dc03ac0b778787b1784e812dc91eeb4ad24faece4547128e877f4acc7069f044';
  old_trap constant text := '8254e13f1eaa4e897dafd8accdb0373c4ca3afa01442a8929631b37bc5d277a5';
  new_trap constant text := '3685feedc61f2ea1e7e0d75619a1a7fd06688b42268d351478e578ab8c746855';
  before_meta jsonb;
  after_meta jsonb;
  helper text;
  -- Preserve the CRLF bodies of these installed DB78 definitions.
  prefix text := replace($prefix$  -- Auto-execute issues and uses its temporary grant at the same parent time.
  -- This only chooses a lookup strategy. Both branches still verify the token.
  IF p_operation='trap_install' AND p_tier='normal' AND EXISTS (
    SELECT FROM ink_product_engine.ink_grants_v1 g
    WHERE g.session_id=p_session AND g.grant_id=(p_payload->>'grantId')::uuid
      AND g.owner_participant_id=p_member.participant_id AND g.owner_epoch=p_member.owner_epoch
      AND g.item_id='trap' AND g.granted_at=p_at AND g.source_round IS NULL
  ) THEN
    v_options := ink_product_engine.s5_ci_first_trap_option_v1(p_session,p_member,v_target.participant_id,
      (p_payload->>'grantId')::uuid,p_at);
    IF (v_options->0->>'selectionToken')=(p_payload->>'selectionToken') THEN
      v_destination := v_options->0->>'pageId';
    END IF;
  END IF;
  IF v_destination IS NULL THEN
$prefix$,chr(10),chr(13)||chr(10));
  closing text := '  END IF;' || chr(13)||chr(10);
  start_marker constant text := '  v_options := ink_product_engine.ink_s4_trap_choices_v1(';
  end_marker constant text := '  IF v_destination IS NULL THEN RETURN';
BEGIN
  IF inet_server_addr() IS NOT NULL OR current_database()<>'postgres'
     OR encode(sha256(convert_to(pg_get_functiondef(
       'ink_product_engine.ink_s5_lost_link_candidates_v1(ink_product_engine.ink_members_v1,timestamptz)'::regprocedure),
       'UTF8')),'hex') IS DISTINCT FROM 'c30ea545041f47125b68e4a29487d3172caaf8bd17ffd1b0165c95546f28c6d4'
  THEN RAISE EXCEPTION 'LOCAL_DB78_REQUIRED'; END IF;
  IF current_user <> 'ink_product_owner' THEN
    PERFORM set_config('role','ink_product_owner',true);
  END IF;
  IF encode(sha256(convert_to(list_def,'UTF8')),'hex') IS DISTINCT FROM list_hash
     OR encode(sha256(convert_to(auto_def,'UTF8')),'hex') IS DISTINCT FROM old_auto
     OR encode(sha256(convert_to(trap_def,'UTF8')),'hex') IS DISTINCT FROM old_trap
  THEN RAISE EXCEPTION 'TRAP_apply_SOURCE_DRIFT'; END IF;
  SELECT jsonb_object_agg(p.oid::text,to_jsonb(p)-'prosrc') INTO before_meta
    FROM pg_proc p WHERE p.oid IN (list_id,auto_id,trap_id)
      AND p.proowner='ink_product_owner'::regrole AND NOT p.prosecdef
      AND p.proacl::text='{ink_product_owner=X/ink_product_owner}';
  IF before_meta IS NULL OR NOT (before_meta ?& ARRAY[list_id::text,auto_id::text,trap_id::text])
  THEN RAISE EXCEPTION 'TRAP_apply_PERMISSIONS'; END IF;
  IF EXISTS (SELECT FROM pg_proc p WHERE p.pronamespace='ink_product_engine'::regnamespace
      AND p.proname='s5_ci_first_trap_option_v1')
  THEN RAISE EXCEPTION 'TRAP_HELPER_NOT_ABSENT'; END IF;
  -- Select the same first exit as the ordered array before computing its token.
  -- A blocked first exit still fails the ordinary checks without substituting another.
  helper := replace(list_def,'CREATE OR REPLACE FUNCTION ink_product_engine.ink_s4_trap_choices_v1(',
                             'CREATE FUNCTION ink_product_engine.s5_ci_first_trap_option_v1(');
  helper := replace(helper,'CROSS JOIN LATERAL ink_product.course_exits(p_session,m.current_page_id,m.current_revision_id) link(destination)',
    'CROSS JOIN LATERAL (SELECT x.destination FROM ink_product.course_exits(p_session,m.current_page_id,m.current_revision_id) AS x(destination) ORDER BY x.destination LIMIT 1) link(destination)');
  EXECUTE helper;
  EXECUTE 'REVOKE ALL ON FUNCTION '||first_sig||' FROM PUBLIC, anon, authenticated, service_role';
  EXECUTE replace(auto_def,'options:=ink_product_engine.ink_s4_trap_choices_v1(',
                           'options:=ink_product_engine.s5_ci_first_trap_option_v1(');
  -- A non-first or previous-window token uses the original two-window lookup.
  EXECUTE replace(replace(trap_def,start_marker,prefix||start_marker),end_marker,closing||end_marker);
  IF NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid=to_regprocedure(first_sig)
      AND p.proowner='ink_product_owner'::regrole AND NOT p.prosecdef
      AND p.proacl::text='{ink_product_owner=X/ink_product_owner}'
      AND encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex')=first_hash)
  THEN RAISE EXCEPTION 'TRAP_HELPER_DRIFT'; END IF;
  SELECT jsonb_object_agg(p.oid::text,to_jsonb(p)-'prosrc') INTO after_meta
    FROM pg_proc p WHERE p.oid IN (list_id,auto_id,trap_id);
  IF before_meta IS DISTINCT FROM after_meta
     OR pg_get_functiondef(list_id) IS DISTINCT FROM list_def
     OR encode(sha256(convert_to(pg_get_functiondef(auto_id),'UTF8')),'hex') IS DISTINCT FROM new_auto
     OR encode(sha256(convert_to(pg_get_functiondef(trap_id),'UTF8')),'hex') IS DISTINCT FROM new_trap
  THEN RAISE EXCEPTION 'TRAP_apply_RESULT_DRIFT'; END IF;
  IF current_setting('role')<>prior_role THEN PERFORM set_config('role',prior_role,true); END IF;
END
$trap_apply$;
