-- 2026-12-16. Disposable PostgreSQL 17.6 DB78 only; caller owns transaction.
-- E: four non-inlined scalar SQL predicates use shared PL/pgSQL statement plans.
-- This is a measured hypothesis, not a promised memory improvement: PG17 SQL
-- function plans are outer-query scoped; retaining PL/pgSQL plans has a cost.
-- Install after A+C(+D): D's original-source guards must run before this script.
-- Capture and restore all four original pg_get_functiondef definitions; no new
-- function, migration, game rule, client privilege or production setting.
DO $s5_shared_sql_helpers_apply$
DECLARE
  prior_role text := current_setting('role');
  dependency record;
  function_id oid;
  original_def text;
  original_body text;
  normalized_body text;
  replacement_body text;
  replacement_def text;
  before_meta jsonb;
  after_meta jsonb;
  actual_hash text;
BEGIN
  IF inet_server_addr() IS NOT NULL OR current_database()<>'postgres'
     OR current_setting('server_version')<>'17.6'
     OR current_setting('app.s5_latency_profile',true) IS DISTINCT FROM 'local-only'
     OR (SELECT count(*) FROM supabase_migrations.schema_migrations)<>78
     OR encode(sha256(convert_to(pg_get_functiondef(
       'ink_product_engine.ink_s5_lost_link_candidates_v1(ink_product_engine.ink_members_v1,timestamptz)'::regprocedure),
       'UTF8')),'hex') IS DISTINCT FROM 'c30ea545041f47125b68e4a29487d3172caaf8bd17ffd1b0165c95546f28c6d4'
  THEN RAISE EXCEPTION 'LOCAL_DB78_REQUIRED'; END IF;

  FOR dependency IN SELECT * FROM (VALUES
    ('ink_product_engine.ink_s5_enabled_v1(uuid)',
      '7b758a1dcbbcf7e73731006273746872558af2e35a236094ca38959c96998499'),
    ('ink_product_engine.ink_s5_phase1_enabled_v1(uuid)',
      'd51f54ed14cb7e96d8e1b09c471242dcbf2433904990967b9db846d29a201833'),
    ('ink_product_engine.ink_s5_phase2_enabled_v1(uuid)',
      '45315e2c110a922ea047a3a297263a986c5e0bcbfa71b3fc9a3476b2e31896f8'),
    ('ink_product_engine.ink_s5_phase3_enabled_v1(uuid)',
      'c42578a9ffbcbe67aa2fa1a85ce1403e0fc7edb0b0adeb07eca52f960a5fb72e')
  ) AS d(signature,expected_hash)
  LOOP
    function_id := to_regprocedure(dependency.signature);
    SELECT p.prosrc,to_jsonb(p) INTO original_body,before_meta FROM pg_proc p
      WHERE p.oid=function_id AND p.proowner='ink_product_owner'::regrole
        AND p.prolang=(SELECT oid FROM pg_language WHERE lanname='sql')
        AND p.prokind='f' AND p.prorettype='boolean'::regtype AND NOT p.proretset
        AND p.pronargs=1 AND p.proargtypes[0]='uuid'::regtype
        AND p.proargnames=ARRAY['p_session']::text[]
        AND NOT p.prosecdef AND NOT p.proisstrict AND NOT p.proleakproof
        AND p.provolatile='s' AND p.proparallel='u'
        AND p.proconfig=ARRAY['search_path=""']::text[]
        AND p.proacl::text='{ink_product_owner=X/ink_product_owner}'
        AND NOT has_function_privilege('anon',p.oid,'execute')
        AND NOT has_function_privilege('authenticated',p.oid,'execute')
        AND NOT has_function_privilege('service_role',p.oid,'execute');
    IF NOT FOUND THEN
      RAISE EXCEPTION 'SHARED_SQL_HELPER_CONTRACT_DRIFT: %',dependency.signature;
    END IF;
    normalized_body := replace(original_body,chr(13)||chr(10),chr(10));
    actual_hash := encode(sha256(convert_to(normalized_body,'UTF8')),'hex');
    IF actual_hash IS DISTINCT FROM dependency.expected_hash THEN
      RAISE EXCEPTION USING MESSAGE='SHARED_SQL_HELPER_SOURCE_DRIFT',
        DETAIL=jsonb_build_object('signature',dependency.signature,
          'expected',dependency.expected_hash,'actual',actual_hash)::text;
    END IF;
    -- Each reviewed body is a single SELECT EXISTS with one UUID argument.
    -- Positional reference avoids adding PL/pgSQL name-resolution ambiguity.
    -- No result cache is introduced: every invocation still executes the query
    -- using the original STABLE snapshot and original invoker/search_path.
    replacement_body := chr(10)||'BEGIN'||chr(10)||'  RETURN ('||chr(10)||
      replace(btrim(normalized_body,E' \t\r\n;'),'p_session','$1')||chr(10)||
      '  );'||chr(10)||'END;'||chr(10);
    original_def := pg_get_functiondef(function_id);
    IF length(original_def)-length(replace(original_def,original_body,''))<>length(original_body)
       OR position(' LANGUAGE sql'||chr(10) in original_def)=0 THEN
      RAISE EXCEPTION 'SHARED_SQL_HELPER_DEFINITION_DRIFT: %',dependency.signature;
    END IF;
    replacement_def := replace(replace(original_def,original_body,replacement_body),
      ' LANGUAGE sql'||chr(10),' LANGUAGE plpgsql'||chr(10));
    IF current_user<>'ink_product_owner' THEN
      PERFORM set_config('role','ink_product_owner',true);
    END IF;
    EXECUTE replacement_def;
    SELECT to_jsonb(p) INTO after_meta FROM pg_proc p
      WHERE p.oid=function_id
        AND p.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
        AND p.prosrc=replacement_body;
    IF after_meta IS NULL
       OR (before_meta-ARRAY['prolang','prosrc']) IS DISTINCT FROM
          (after_meta-ARRAY['prolang','prosrc'])
       OR pg_get_functiondef(function_id) IS DISTINCT FROM replacement_def THEN
      RAISE EXCEPTION 'SHARED_SQL_HELPER_RESULT_DRIFT: %',dependency.signature;
    END IF;
  END LOOP;
  IF current_setting('role')<>prior_role THEN
    PERFORM set_config('role',prior_role,true);
  END IF;
END
$s5_shared_sql_helpers_apply$;
