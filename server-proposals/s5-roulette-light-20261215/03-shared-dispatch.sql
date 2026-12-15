-- 2026-12-15. Disposable PostgreSQL 17.6 DB78 only. Caller owns BEGIN/COMMIT.
-- C: two existing owner-only entry points share one private dispatcher body.
-- Install A and (if selected) B before this script; B checks the original auto body.
-- Restore both original pg_get_functiondef definitions, then DROP the helper below.
-- No historical migration, policy, public signature or client privilege changes.
DO $s5_dispatch_core_apply$
DECLARE
  prior_role text := current_setting('role');
  manual_id oid := 'ink_product_engine.ink_s4_dispatch_v1_grant(uuid,uuid,jsonb,text,uuid,text,jsonb)'::regprocedure;
  auto_id oid := 'ink_product_engine.ink_s5_phase1_auto_dispatch_v1(timestamptz,uuid,uuid,jsonb,text,uuid,text,jsonb)'::regprocedure;
  helper_sig constant text := 'ink_product_engine.s5_ci_dispatch_core_v1(boolean,timestamptz,uuid,uuid,jsonb,text,uuid,text,jsonb)';
  manual_def text := pg_get_functiondef(manual_id);
  auto_def text := pg_get_functiondef(auto_id);
  manual_body text;
  auto_body text;
  manual_lf text;
  auto_lf text;
  manual_newline text;
  auto_newline text;
  core_body text;
  core_def text;
  manual_patched text;
  auto_patched text;
  before_meta jsonb;
  after_meta jsonb;
  manual_wrapper text := $manual_wrapper$
BEGIN
  RETURN ink_product_engine.s5_ci_dispatch_core_v1(false,NULL::timestamptz,
    p_session,p_request,p_binding,p_scope,p_actor,p_operation,p_payload);
END;
$manual_wrapper$;
  auto_wrapper text := $auto_wrapper$
BEGIN
  RETURN ink_product_engine.s5_ci_dispatch_core_v1(true,p_parent_at,
    p_session,p_request,p_binding,p_scope,p_actor,p_operation,p_payload);
END;
$auto_wrapper$;
BEGIN
  IF inet_server_addr() IS NOT NULL OR current_database()<>'postgres'
     OR current_setting('server_version')<>'17.6'
     OR encode(sha256(convert_to(pg_get_functiondef(
       'ink_product_engine.ink_s5_lost_link_candidates_v1(ink_product_engine.ink_members_v1,timestamptz)'::regprocedure),
       'UTF8')),'hex') IS DISTINCT FROM 'c30ea545041f47125b68e4a29487d3172caaf8bd17ffd1b0165c95546f28c6d4'
  THEN RAISE EXCEPTION 'LOCAL_DB78_REQUIRED'; END IF;
  SELECT p.prosrc INTO manual_body FROM pg_proc p WHERE p.oid=manual_id;
  SELECT p.prosrc INTO auto_body FROM pg_proc p WHERE p.oid=auto_id;
  manual_lf := replace(manual_body,chr(13)||chr(10),chr(10));
  auto_lf := replace(auto_body,chr(13)||chr(10),chr(10));
  IF encode(sha256(convert_to(manual_lf,'UTF8')),'hex') IS DISTINCT FROM 'bc4842041376a69a88bbc25aba020271a82993e7f5c7936993ffdf2000e7d1d6'
     OR encode(sha256(convert_to(auto_lf,'UTF8')),'hex') IS DISTINCT FROM '930cf825a9aa181c36e8eec2d18a305831af17970e4a6d6da33576fbda6f2b65'
  THEN RAISE EXCEPTION USING MESSAGE='DISPATCH_CORE_SOURCE_DRIFT',
    DETAIL=jsonb_build_object('manual',encode(sha256(convert_to(manual_lf,'UTF8')),'hex'),
      'auto',encode(sha256(convert_to(auto_lf,'UTF8')),'hex'))::text;
  END IF;
  SELECT jsonb_object_agg(p.oid::text,to_jsonb(p)-'prosrc') INTO before_meta
    FROM pg_proc p WHERE p.oid IN (manual_id,auto_id)
      AND p.proowner='ink_product_owner'::regrole AND NOT p.prosecdef
      AND p.proacl::text='{ink_product_owner=X/ink_product_owner}'
      AND p.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
      AND p.provolatile='v' AND NOT p.proisstrict AND p.proparallel='u'
      AND p.proconfig=ARRAY['search_path=""']::text[];
  IF before_meta IS NULL OR NOT (before_meta ?& ARRAY[manual_id::text,auto_id::text])
  THEN RAISE EXCEPTION 'DISPATCH_CORE_PERMISSIONS'; END IF;
  IF EXISTS (SELECT FROM pg_proc p WHERE p.pronamespace='ink_product_engine'::regnamespace
      AND p.proname='s5_ci_dispatch_core_v1')
  THEN RAISE EXCEPTION 'DISPATCH_CORE_HELPER_NOT_ABSENT'; END IF;
  IF length(manual_def)-length(replace(manual_def,manual_body,''))<>length(manual_body)
     OR length(auto_def)-length(replace(auto_def,auto_body,''))<>length(auto_body)
  THEN RAISE EXCEPTION 'DISPATCH_CORE_DEFINITION_DRIFT'; END IF;
  manual_newline := CASE WHEN position(chr(13)||chr(10) in manual_body)>0 THEN chr(13)||chr(10) ELSE chr(10) END;
  auto_newline := CASE WHEN position(chr(13)||chr(10) in auto_body)>0 THEN chr(13)||chr(10) ELSE chr(10) END;

  -- The mode is a literal in the two old wrappers. It is never a client input.
  -- An automatic call keeps the original NULL-sensitive pre-admission condition.
  core_body := replace(manual_lf,$start_anchor$BEGIN
  IF p_session IS NULL$start_anchor$,
    'BEGIN'||chr(10)||$admission_branch$  IF p_automatic THEN
    IF NOT ink_product_engine.ink_s5_phase1_enabled_v1(p_session) OR p_scope<>'player'
     OR p_operation NOT IN('attack','censor','trap_install','lost_link','parry','protect','correction','bookmark_install','undo','search','link_index')
     THEN RAISE EXCEPTION 'INVALID_PHASE1_AUTO_DISPATCH'; END IF;
  END IF;
$admission_branch$||'  IF p_session IS NULL');
  -- This stays AFTER the session row lock. Only manual calls sample dispatch_now.
  core_body := replace(core_body,$manual_clock$  v_now := ink_product.dispatch_now_v1(p_session);$manual_clock$,$clock_branch$  IF p_automatic THEN
    v_now := p_parent_at;
  ELSE
    v_now := ink_product.dispatch_now_v1(p_session);
  END IF;$clock_branch$);
  core_body := replace(core_body,$manual_label$      'ink_s4_dispatch_v1_grant', p_session, p_request, p_scope,$manual_label$,$shared_label$      CASE WHEN p_automatic THEN 'ink_s5_phase1_auto_dispatch_v1' ELSE 'ink_s4_dispatch_v1_grant' END, p_session, p_request, p_scope,$shared_label$);
  -- Retain the exact per-entry supported-operation list and rejection ordering.
  core_body := replace(core_body,$manual_operations$  IF (p_scope='player' AND p_operation NOT IN ('attack','parry','protect','resume','normal_link','bookmark_install','bookmark_return','censor','correction','undo','trap_options','trap_install','lost_link','search','link_index','enhancement','weakening','thunder','thief','roulette','cannon','search_execute','joker_claim','reward_claim','reward_discard'))
      OR (p_scope='worker' AND (p_operation<>'advance' OR p_payload<>'{}'::jsonb)) THEN
    RETURN pg_catalog.jsonb_build_object('ok',false,'code','UNSUPPORTED_OPERATION');
  END IF;$manual_operations$,$operations_branch$  IF p_automatic THEN
    IF (p_scope='player' AND p_operation NOT IN ('attack','parry','protect','resume','normal_link','bookmark_install','bookmark_return','censor','correction','undo','trap_options','trap_install','lost_link','search','link_index','enhancement','weakening','thunder','thief','roulette','cannon','search_execute','joker_claim'))
        OR (p_scope='worker' AND (p_operation<>'advance' OR p_payload<>'{}'::jsonb)) THEN
      RETURN pg_catalog.jsonb_build_object('ok',false,'code','UNSUPPORTED_OPERATION');
    END IF;
  ELSE
    IF (p_scope='player' AND p_operation NOT IN ('attack','parry','protect','resume','normal_link','bookmark_install','bookmark_return','censor','correction','undo','trap_options','trap_install','lost_link','search','link_index','enhancement','weakening','thunder','thief','roulette','cannon','search_execute','joker_claim','reward_claim','reward_discard'))
        OR (p_scope='worker' AND (p_operation<>'advance' OR p_payload<>'{}'::jsonb)) THEN
      RETURN pg_catalog.jsonb_build_object('ok',false,'code','UNSUPPORTED_OPERATION');
    END IF;
  END IF;$operations_branch$);
  -- Manual R14 remains; only the server-owned automatic batch clears its code.
  core_body := replace(core_body,$order_anchor$    IF p_operation NOT IN ('correction','resume') AND EXISTS ($order_anchor$,$order_branch$    IF p_automatic THEN
      -- The approved 1-2 effects form one server-owned batch at the parent timestamp.
      -- Keep target, stun, grant, defense and expiry checks; separate manual actions still use R14.
      v_order_code := NULL;
    END IF;
$order_branch$||$order_anchor$    IF p_operation NOT IN ('correction','resume') AND EXISTS ($order_anchor$);
  core_body := replace(core_body,$manual_reward$    IF p_operation IN('reward_claim','reward_discard')AND ink_product_engine.ink_s5_phase2_enabled_v1(p_session)THEN
      v_detail:=ink_product_engine.ink_s5_phase2_reward_v1(v_member,p_operation,p_payload,v_now,v_receipt);
      v_s4_accepted:=(v_detail->>'accepted')::boolean;v_code:=v_detail->>'code';v_detail:=v_detail-ARRAY['accepted','code'];EXIT input;END IF;
$manual_reward$,$reward_branch$    IF NOT p_automatic THEN
      IF p_operation IN('reward_claim','reward_discard')AND ink_product_engine.ink_s5_phase2_enabled_v1(p_session)THEN
        v_detail:=ink_product_engine.ink_s5_phase2_reward_v1(v_member,p_operation,p_payload,v_now,v_receipt);
        v_s4_accepted:=(v_detail->>'accepted')::boolean;v_code:=v_detail->>'code';v_detail:=v_detail-ARRAY['accepted','code'];EXIT input;END IF;
    END IF;
$reward_branch$);
  IF encode(sha256(convert_to(core_body,'UTF8')),'hex') IS DISTINCT FROM 'd960e71ab7c85e5c8853874ecbe8cf81d8422da0d87ed3f81dd20402b6ec9719'
     OR encode(sha256(convert_to(manual_wrapper,'UTF8')),'hex') IS DISTINCT FROM '46e7587fc8e0bf1e5a87dc362ee57775b8b1305d89660ff33f994e53e6ded5de'
     OR encode(sha256(convert_to(auto_wrapper,'UTF8')),'hex') IS DISTINCT FROM '148273748e576f43d9398f0dad0a3720f52a84fb702b0e7d0a369200789da6d5'
  THEN RAISE EXCEPTION USING MESSAGE='DISPATCH_CORE_REWRITE_DRIFT',
    DETAIL=jsonb_build_object('core',encode(sha256(convert_to(core_body,'UTF8')),'hex'),
      'manual',encode(sha256(convert_to(manual_wrapper,'UTF8')),'hex'),
      'auto',encode(sha256(convert_to(auto_wrapper,'UTF8')),'hex'))::text;
  END IF;
  core_def := replace(manual_def,manual_body,replace(core_body,chr(10),manual_newline));
  core_def := replace(core_def,
    'CREATE OR REPLACE FUNCTION ink_product_engine.ink_s4_dispatch_v1_grant(',
    'CREATE OR REPLACE FUNCTION ink_product_engine.s5_ci_dispatch_core_v1(p_automatic boolean, p_parent_at timestamp with time zone, ');
  -- SECURITY INVOKER is explicit for the new private helper.
  core_def := replace(core_def,' LANGUAGE plpgsql'||chr(10),
    ' LANGUAGE plpgsql'||chr(10)||' SECURITY INVOKER'||chr(10));
  manual_patched := replace(manual_def,manual_body,replace(manual_wrapper,chr(10),manual_newline));
  auto_patched := replace(auto_def,auto_body,replace(auto_wrapper,chr(10),auto_newline));
  IF current_user<>'ink_product_owner' THEN PERFORM set_config('role','ink_product_owner',true); END IF;
  EXECUTE core_def;
  EXECUTE 'REVOKE ALL ON FUNCTION '||helper_sig||' FROM PUBLIC, anon, authenticated, service_role';
  EXECUTE manual_patched;
  EXECUTE auto_patched;

  SELECT jsonb_object_agg(p.oid::text,to_jsonb(p)-'prosrc') INTO after_meta
    FROM pg_proc p WHERE p.oid IN (manual_id,auto_id);
  IF before_meta IS DISTINCT FROM after_meta
     OR pg_get_functiondef(manual_id) IS DISTINCT FROM manual_patched
     OR pg_get_functiondef(auto_id) IS DISTINCT FROM auto_patched
  THEN RAISE EXCEPTION 'DISPATCH_CORE_ENTRY_RESULT_DRIFT'; END IF;
  IF NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.oid=to_regprocedure(helper_sig)
      AND p.proowner='ink_product_owner'::regrole AND NOT p.prosecdef
      AND p.proacl::text='{ink_product_owner=X/ink_product_owner}'
      AND NOT has_function_privilege('anon',p.oid,'execute')
      AND NOT has_function_privilege('authenticated',p.oid,'execute')
      AND NOT has_function_privilege('service_role',p.oid,'execute')
      AND p.pronargs=9 AND p.proargnames=ARRAY['p_automatic','p_parent_at','p_session','p_request','p_binding','p_scope','p_actor','p_operation','p_payload']::text[]
      AND replace(p.prosrc,chr(13)||chr(10),chr(10))=core_body
      AND (to_jsonb(p)-ARRAY['oid','proname','prosrc','proargtypes','pronargs','proargnames'])=
          ((before_meta->manual_id::text)-ARRAY['oid','proname','prosrc','proargtypes','pronargs','proargnames'])
  ) THEN RAISE EXCEPTION 'DISPATCH_CORE_HELPER_RESULT_DRIFT'; END IF;
  IF current_setting('role')<>prior_role THEN PERFORM set_config('role',prior_role,true); END IF;
END
$s5_dispatch_core_apply$;
