-- 2026-12-15. Disposable DB78 only, inside the caller's transaction.
-- A: remove the second enhanced-success execution of the same sequential plan.
-- Keep the original roulette function, including p_apply=false, unchanged.
-- The caller must capture the original grant definition and remove this helper
-- when restoring. No migration history, game rules or role privileges change.
DO $roulette_once_apply$
DECLARE
  prior_role text := current_setting('role');
  grant_id oid := 'ink_product_engine.ink_s5_apply_v1_grant(ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid)'::regprocedure;
  roulette_id oid := 'ink_product_engine.ink_s5_phase1_roulette_v1(uuid,ink_product_engine.ink_members_v1,jsonb,timestamptz,uuid,text,boolean)'::regprocedure;
  router_id oid := 'ink_product_engine.ink_s5_joker_v1(uuid,ink_product_engine.ink_members_v1,ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid,text,boolean)'::regprocedure;
  helper_sig constant text := 'ink_product_engine.s5_ci_roulette_apply_once_v1(uuid,ink_product_engine.ink_members_v1,jsonb,timestamptz,uuid,text)';
  grant_def text := pg_get_functiondef(grant_id);
  roulette_def text := pg_get_functiondef(roulette_id);
  router_def text := pg_get_functiondef(router_id);
  before_meta jsonb;
  after_meta jsonb;
  helper text;
  patched text;
  first_pos integer;
  final_pos integer;
  marker constant text := '  IF p_operation=''enhancement'' THEN';
  prefix text := replace($single_pass_prefix$  -- Keep parent admission/tick outside this block. Only the grant and the
  -- roulette application roll back when its sequential auto plan is unavailable.
  IF p_operation='roulette' AND v_tier='enhanced'
     AND ink_product_engine.ink_s5_phase1_enabled_v1(v_session) THEN
    IF ink_product_engine.ink_s5_draw_v1(v_session,p_receipt,'roulette:outcome',10000)<5000 THEN
      BEGIN
        PERFORM ink_product_engine.ink_s2_spend_grant_v1(v_grant,p_at,p_receipt,NULL);
        v_result := ink_product_engine.s5_ci_roulette_apply_once_v1(
          v_session,p_member,p_payload,p_at,p_receipt,v_tier);
        IF v_result->>'accepted' IS DISTINCT FROM 'true' THEN
          RAISE EXCEPTION 'S5 apply diverged from admission';
        END IF;
      EXCEPTION WHEN SQLSTATE 'P1A03' THEN
        -- Only the two plan failures below are admission rejections.
        -- Do not hide an unrelated child-handler exception.
        IF SQLERRM NOT IN ('NO_SAFE_AUTO_PLAN','AUTO_PLAN_CHANGED') THEN RAISE; END IF;
        RETURN jsonb_build_object('accepted',false,'code','ROULETTE_AUTO_UNAVAILABLE');
      END;
      RETURN v_result || jsonb_build_object('tier',v_tier,'s5TestOnly',true);
    END IF;
  END IF;

$single_pass_prefix$,chr(10),chr(13)||chr(10));
BEGIN
  IF inet_server_addr() IS NOT NULL OR current_database()<>'postgres'
     OR current_setting('server_version')<>'17.6'
     OR encode(sha256(convert_to(pg_get_functiondef(
       'ink_product_engine.ink_s5_lost_link_candidates_v1(ink_product_engine.ink_members_v1,timestamptz)'::regprocedure),
       'UTF8')),'hex') IS DISTINCT FROM 'c30ea545041f47125b68e4a29487d3172caaf8bd17ffd1b0165c95546f28c6d4'
  THEN RAISE EXCEPTION 'LOCAL_DB78_REQUIRED'; END IF;
  IF encode(sha256(convert_to(grant_def,'UTF8')),'hex') IS DISTINCT FROM '44848d1e45c60094c65d4d405aa68e9c4cfa931c7e353422743d09c80bd875a5'
     OR encode(sha256(convert_to(roulette_def,'UTF8')),'hex') IS DISTINCT FROM 'ab4b22703b7e98ffaa58b29ab7f12cfb2e73f6640ae6be3f5f84efda27f3f2cb'
     OR encode(sha256(convert_to(router_def,'UTF8')),'hex') IS DISTINCT FROM 'c173268151a285ebcadf4a76ce8b81b67a4d656d5dad942a4ce4b2827a69718a'
  THEN RAISE EXCEPTION USING MESSAGE='ROULETTE_ONCE_SOURCE_DRIFT',
    DETAIL=jsonb_build_object(
      'grant',encode(sha256(convert_to(grant_def,'UTF8')),'hex'),
      'roulette',encode(sha256(convert_to(roulette_def,'UTF8')),'hex'),
      'router',encode(sha256(convert_to(router_def,'UTF8')),'hex'))::text;
  END IF;
  SELECT jsonb_object_agg(p.oid::text,to_jsonb(p)-'prosrc') INTO before_meta
    FROM pg_proc p WHERE p.oid IN (grant_id,roulette_id,router_id)
      AND p.proowner='ink_product_owner'::regrole AND NOT p.prosecdef
      AND p.proacl::text='{ink_product_owner=X/ink_product_owner}';
  IF before_meta IS NULL OR NOT (before_meta ?& ARRAY[grant_id::text,roulette_id::text,router_id::text])
  THEN RAISE EXCEPTION 'ROULETTE_ONCE_PERMISSIONS'; END IF;
  IF EXISTS (SELECT FROM pg_proc p WHERE p.pronamespace='ink_product_engine'::regnamespace
      AND p.proname='s5_ci_roulette_apply_once_v1')
  THEN RAISE EXCEPTION 'ROULETTE_ONCE_HELPER_NOT_ABSENT'; END IF;
  IF current_user <> 'ink_product_owner' THEN
    PERFORM set_config('role','ink_product_owner',true);
  END IF;

  -- Derive the application helper from the exact current function. Its body
  -- retains ordered candidate construction, independent item/target draws,
  -- first-effect state changes before the second draw, and reward delivery.
  helper := replace(roulette_def,
    'CREATE OR REPLACE FUNCTION ink_product_engine.ink_s5_phase1_roulette_v1(',
    'CREATE OR REPLACE FUNCTION ink_product_engine.s5_ci_roulette_apply_once_v1(');
  helper := replace(helper,', p_apply boolean)',')');
  first_pos := strpos(helper,' IF NOT p_apply THEN'||chr(13)||chr(10));
  final_pos := strpos(helper,' success:=ink_product_engine.ink_s5_draw_v1(p_session,p_receipt,''roulette:outcome'',10000)<5000;'||chr(13)||chr(10));
  IF first_pos=0 OR final_pos<=first_pos THEN RAISE EXCEPTION 'ROULETTE_ONCE_PROBE_BLOCK_DRIFT'; END IF;
  helper := overlay(helper placing '' from first_pos for final_pos-first_pos);
  helper := replace(helper,
    'RAISE EXCEPTION ''ROULETTE_NO_EXECUTABLE_AUTO_EFFECT'';',
    'RAISE EXCEPTION USING ERRCODE=''P1A03'',MESSAGE=''NO_SAFE_AUTO_PLAN'';');
  helper := replace(helper,
    'RAISE EXCEPTION ''AUTO_ELIGIBILITY_CHANGED'';',
    'RAISE EXCEPTION USING ERRCODE=''P1A03'',MESSAGE=''AUTO_PLAN_CHANGED'';');
  patched := replace(grant_def,marker,prefix||marker);
  IF encode(sha256(convert_to(helper,'UTF8')),'hex') IS DISTINCT FROM '4674c8218268a326ee0a1626c0c21854d009ff56fed667750f2d259694beae67'
     OR encode(sha256(convert_to(patched,'UTF8')),'hex') IS DISTINCT FROM 'a2b92cce72eeab34da423492e64346c93e5c45354e7d7f1c1c853db930050ac5'
  THEN RAISE EXCEPTION USING MESSAGE='ROULETTE_ONCE_REWRITE_DRIFT',
    DETAIL=jsonb_build_object(
      'helper',encode(sha256(convert_to(helper,'UTF8')),'hex'),
      'grant',encode(sha256(convert_to(patched,'UTF8')),'hex'))::text;
  END IF;
  EXECUTE helper;
  EXECUTE 'REVOKE ALL ON FUNCTION '||helper_sig||' FROM PUBLIC, anon, authenticated, service_role';
  EXECUTE patched;

  SELECT jsonb_object_agg(p.oid::text,to_jsonb(p)-'prosrc') INTO after_meta
    FROM pg_proc p WHERE p.oid IN (grant_id,roulette_id,router_id);
  IF before_meta IS DISTINCT FROM after_meta
     OR pg_get_functiondef(roulette_id) IS DISTINCT FROM roulette_def
     OR pg_get_functiondef(router_id) IS DISTINCT FROM router_def
     OR pg_get_functiondef(grant_id) IS DISTINCT FROM patched
  THEN RAISE EXCEPTION 'ROULETTE_ONCE_RESULT_DRIFT'; END IF;
  IF NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid=to_regprocedure(helper_sig)
      AND p.proowner='ink_product_owner'::regrole AND NOT p.prosecdef
      AND p.proacl::text='{ink_product_owner=X/ink_product_owner}'
      AND NOT has_function_privilege('anon',p.oid,'execute')
      AND NOT has_function_privilege('authenticated',p.oid,'execute')
      AND NOT has_function_privilege('service_role',p.oid,'execute')
      AND pg_get_functiondef(p.oid)=helper)
  THEN RAISE EXCEPTION USING MESSAGE='ROULETTE_ONCE_HELPER_DRIFT',
    DETAIL=jsonb_build_object(
      'actual',encode(sha256(convert_to(pg_get_functiondef(to_regprocedure(helper_sig)),'UTF8')),'hex'),
      'expected',encode(sha256(convert_to(helper,'UTF8')),'hex'))::text;
  END IF;
  IF current_setting('role')<>prior_role THEN PERFORM set_config('role',prior_role,true); END IF;
END
$roulette_once_apply$;
