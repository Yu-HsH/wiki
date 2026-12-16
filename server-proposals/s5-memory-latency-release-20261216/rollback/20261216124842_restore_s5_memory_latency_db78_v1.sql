-- Wiki Race DB78 memory/latency selection, PostgreSQL 17.6.
-- RESTORE: exact original function definitions and helper removal.
-- Authored migration name comes from Supabase CLI 2.114.0 migration new.
-- One atomic DO statement; the migration executor owns the outer transaction.
-- No application-data DML, pool setting, game rule or migration-history DML.
-- Source/current DB78 definitions were read-only verified 2026-12-16 KST.
-- Historical experiment guards remain unchanged in their original files.
DO $s5_release_package$
DECLARE
  v_initial_role text := current_setting('role');
  v_initial_path text := current_setting('search_path');
  v_initial_memberships jsonb;
  v_initial_schemas jsonb;
  v_initial_roles jsonb;
  v_before_catalog jsonb;
  v_after_catalog jsonb;
  v_target_oids oid[];
  v_policy_oids oid[];
  v_helper_oids oid[];
  v_pair record;
  v_expected jsonb;
  v_oid oid;
  v_sha text;
  v_contract jsonb;
  v_before jsonb;
  v_after jsonb;
BEGIN
  IF current_database()<>'postgres' OR current_user<>'postgres' OR session_user<>'postgres'
     OR current_setting('server_version_num')<>'170006'
     OR current_setting('standard_conforming_strings')<>'on'
     OR current_setting('plan_cache_mode')<>'auto'
     OR NOT EXISTS(SELECT FROM pg_roles WHERE rolname='postgres' AND NOT rolsuper)
  THEN RAISE EXCEPTION 'S5_RELEASE_EXECUTOR_OR_VERSION_MISMATCH'; END IF;
  PERFORM set_config('search_path','',true);
  PERFORM set_config('lock_timeout','2s',true);
  PERFORM set_config('statement_timeout','30s',true);
  PERFORM pg_advisory_xact_lock(579812,3287);
  IF (SELECT count(*)=79 AND max(version)='20261216124839'
      AND encode(sha256(convert_to(string_agg(version,E'\n' ORDER BY version),'UTF8')),'hex')='b7097392a761a06ff24247c2b7a24eaf6bd55c31c9d701da79b7844228a58cdd'
      FROM supabase_migrations.schema_migrations) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'S5_RELEASE_HISTORY_MISMATCH'; END IF;
  IF pg_has_role('postgres','ink_product_owner','USAGE') OR pg_has_role('postgres','ink_product_owner','SET')
     OR has_schema_privilege('postgres','ink_product','CREATE')
     OR has_schema_privilege('postgres','ink_product_engine','CREATE')
     OR NOT EXISTS(SELECT FROM pg_roles WHERE rolname='ink_product_owner'
          AND NOT rolsuper AND NOT rolcanlogin AND NOT rolbypassrls)
     OR (SELECT count(*) FROM pg_auth_members WHERE roleid='ink_product_owner'::regrole
          AND member='postgres'::regrole)<>1
     OR NOT EXISTS(SELECT FROM pg_auth_members WHERE roleid='ink_product_owner'::regrole
          AND member='postgres'::regrole AND grantor='supabase_admin'::regrole
          AND admin_option AND NOT inherit_option AND NOT set_option)
  THEN RAISE EXCEPTION 'S5_RELEASE_OWNER_CAPABILITY_BASELINE_MISMATCH'; END IF;
  -- Replacing an existing owned function also requires CREATE on its schema.
  -- The public wrapper is owner-only, but its owner deliberately lacks this
  -- capability at rest. Borrow only CREATE, never USAGE or client grants.
  IF has_schema_privilege('ink_product_owner','public','CREATE')
     OR NOT has_schema_privilege('ink_product_owner','public','USAGE')
     OR NOT has_schema_privilege('postgres','public','CREATE WITH GRANT OPTION')
  THEN RAISE EXCEPTION 'S5_RELEASE_PUBLIC_SCHEMA_CAPABILITY_BASELINE_MISMATCH'; END IF;
  IF (SELECT coalesce(jsonb_agg(jsonb_build_object(
      'schema',n.nspname,'table',c.relname,'name',t.tgname,'enabled',t.tgenabled,
      'definition',pg_get_triggerdef(t.oid)) ORDER BY n.nspname,c.relname,t.tgname),'[]'::jsonb)
    FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
      JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE NOT t.tgisinternal AND n.nspname='ink_product_engine'
      AND c.relname=ANY(ARRAY['ink_grants_v1','ink_members_v1','ink_sessions_v1','ink_attack_roots_v1','ink_attack_children_v1','ink_s5_lost_link_frames_v1','ink_rights_v1','ink_s3_presence_v1','ink_receipts_v1','ink_consumptions_v1','ink_s5_phase1_auto_v1']::text[])) IS DISTINCT FROM '[{"name":"ink_s5_bind_pending_v2","table":"ink_grants_v1","schema":"ink_product_engine","enabled":"O","definition":"CREATE TRIGGER ink_s5_bind_pending_v2 AFTER INSERT ON ink_product_engine.ink_grants_v1 FOR EACH ROW EXECUTE FUNCTION ink_product_engine.ink_s5_bind_pending_v2()"},{"name":"ink_s5_close_modifier_units_v2","table":"ink_grants_v1","schema":"ink_product_engine","enabled":"O","definition":"CREATE TRIGGER ink_s5_close_modifier_units_v2 AFTER UPDATE OF consumed_at ON ink_product_engine.ink_grants_v1 FOR EACH ROW WHEN (((old.consumed_at IS NULL) AND (new.consumed_at IS NOT NULL))) EXECUTE FUNCTION ink_product_engine.ink_s5_close_modifier_units_v2()"}]'::jsonb
  THEN RAISE EXCEPTION 'S5_RELEASE_TRIGGER_DRIFT'; END IF;
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace='ink_product_engine'::regnamespace
      AND p.proname=ANY(ARRAY['s5_ci_first_trap_option_v1','s5_ci_roulette_apply_once_v1','s5_ci_dispatch_core_v1','s5_ci_auto_readonly_v1']::text[]))<>4
  THEN RAISE EXCEPTION 'S5_RELEASE_HELPER_BASELINE_MISMATCH'; END IF;

  FOR v_expected IN SELECT value FROM jsonb_array_elements('[{"signature":"ink_product_engine.get_group_item_s4_state_v1(uuid,jsonb,bigint)","sha256":"4bb97eb832bca7e9bbbe969e8755253abe81d5a4db8685946508927d54de5f47","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid, p_binding jsonb, p_since bigint","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":true,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\"","row_security=on","TimeZone=UTC"],"argNames":["p_session","p_binding","p_since"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s2_next_event_v1(uuid,uuid)","sha256":"01a99d1a7122a3e26803100af7924e90a5324182d21504898945d58ad7dff8aa","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid, p_participant uuid","result":"bigint","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_participant"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s2_spend_grant_v1(ink_product_engine.ink_grants_v1,timestamptz,uuid,uuid)","sha256":"d4147e6bdc3fc446e4c7352314cc5cad2955fa3930ca7beeb54087f6606193d8","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_grant ink_product_engine.ink_grants_v1, p_at timestamp with time zone, p_receipt uuid, p_root uuid","result":"void","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_grant","p_at","p_receipt","p_root"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s3_assert_supply_v1(uuid,timestamptz,timestamptz)","sha256":"83ed0ce9fc2355fa0d3c99713cd4f5ebe6eb61cd250a691daed8383f2790e1d8","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid, p_started timestamp with time zone, p_at timestamp with time zone","result":"void","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_started","p_at"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s3_binding_v1()","sha256":"ca0d51545b24c3e3143603f2c222fc80e35f1a08fdde5c612cc26cea01ba0758","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"i","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":null,"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s3_lock_v1(uuid,timestamptz)","sha256":"f459fe287b16154704731c0bda047ca7dc3ddea32c6d6b290c91ff7e0fd9ef62","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid, p_authority_at timestamp with time zone","result":"ink_product_engine.ink_sessions_v1","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_authority_at"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s3_record_v1(uuid,uuid,text,uuid,uuid,text,jsonb,timestamptz,jsonb)","sha256":"0bde6012e33a284f243b95e78a6aa2af6240a51819ed9c4bf9e89cea1a0c4c77","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid, p_receipt uuid, p_scope text, p_actor uuid, p_request uuid, p_operation text, p_payload jsonb, p_at timestamp with time zone, p_reply jsonb","result":"void","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_receipt","p_scope","p_actor","p_request","p_operation","p_payload","p_at","p_reply"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s3_tick_v1(uuid,timestamptz,uuid,boolean)","sha256":"7fdcdc8450fb3b204a8e30151bbd5c6df2d77542c33df9645abec16d01ae20b8","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid, p_at timestamp with time zone, p_receipt uuid, p_initial boolean","result":"integer","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_at","p_receipt","p_initial"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s4_apply_v1_grant(uuid,ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid)","sha256":"8e7d49a8ce7f59ea7e5ea480a3b212b390c479727757e1c6a921846ac48e4ab9","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid, p_member ink_product_engine.ink_members_v1, p_operation text, p_payload jsonb, p_at timestamp with time zone, p_receipt uuid","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_member","p_operation","p_payload","p_at","p_receipt"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s4_apply_v1(uuid,ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid)","sha256":"c011a9089b37df55eacf4bafe46ed0ddea35bfe31dc7a9abbaea6c1f4bbcfc2f","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid, p_member ink_product_engine.ink_members_v1, p_operation text, p_payload jsonb, p_at timestamp with time zone, p_receipt uuid","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_member","p_operation","p_payload","p_at","p_receipt"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s4_attack_defense_v1(uuid,ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid,text)","sha256":"a7961336bc5cefb4c36978f5cb180dd175fff6fb6576c9858ffd0fca7431eb9d","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid, p_member ink_product_engine.ink_members_v1, p_operation text, p_payload jsonb, p_at timestamp with time zone, p_receipt uuid, p_tier text","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_member","p_operation","p_payload","p_at","p_receipt","p_tier"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s4_censored_v1(uuid,ink_product_engine.ink_members_v1,text,timestamptz)","sha256":"006d8a4acd4169fd51a65f5e945a0129b71704b2793efca1696c60b39e566f0e","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid, p_member ink_product_engine.ink_members_v1, p_destination text, p_at timestamp with time zone","result":"boolean","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_member","p_destination","p_at"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s4_client_binding_v1()","sha256":"fb54bf41ffde6a52d16d1de22c2ddcf5531321dcb6b6d8f828237c62f518ff05","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"i","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":null,"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s4_dispatch_v1_grant(uuid,uuid,jsonb,text,uuid,text,jsonb)","sha256":"a93c357ee90019ebb0834f2aa864b1bcef06e25f5f8aeb902ed0f3217e358bd5","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid, p_request uuid, p_binding jsonb, p_scope text, p_actor uuid, p_operation text, p_payload jsonb","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_request","p_binding","p_scope","p_actor","p_operation","p_payload"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s4_expire_traps_v1(uuid,timestamptz,uuid)","sha256":"b08ba3be16741b81710a721d1d793aa139b7a3d838056f9d041ece99133cd43e","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid, p_at timestamp with time zone, p_receipt uuid","result":"void","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_at","p_receipt"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s4_fixture_id_v1(uuid)","sha256":"cfe71a69d3d653ffb88eceb1fa072bd4de510b315c68c9c5d79b479f619a2700","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid","result":"boolean","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"i","strict":true,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s4_matches_v1(ink_product_engine.ink_sessions_v1)","sha256":"eb0f1b55924c6417e548852fab611cdde25f45e2464ed877b92bbc821f3521e0","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session ink_product_engine.ink_sessions_v1","result":"boolean","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s4_navigation_v1(uuid,ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid,text)","sha256":"3bb40ddeed32c56d8e338601c937d036503fc7e44425080de301ac5880d5f1ac","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid, p_member ink_product_engine.ink_members_v1, p_operation text, p_payload jsonb, p_at timestamp with time zone, p_receipt uuid, p_tier text","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_member","p_operation","p_payload","p_at","p_receipt","p_tier"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s4_trap_choices_v1(uuid,ink_product_engine.ink_members_v1,uuid,uuid,timestamptz)","sha256":"3276286f5db72342ac35d818a2218956a7818cdf5ac79361091263b1640c0ea5","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid, p_member ink_product_engine.ink_members_v1, p_target uuid, p_grant uuid, p_at timestamp with time zone","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_member","p_target","p_grant","p_at"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_apply_v1(ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid)","sha256":"77049c18c9f853d112976014773a47bd6949d0c8caa6fe14a0e8eea7af1e6f6e","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_member ink_product_engine.ink_members_v1, p_operation text, p_payload jsonb, p_at timestamp with time zone, p_receipt uuid","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_member","p_operation","p_payload","p_at","p_receipt"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_attack_v1_grant(uuid,ink_product_engine.ink_members_v1,ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid,text,boolean)","sha256":"cb2f53fb2675d144df1795bcbdceb563ab3785d04869215db1c133afbc424aa8","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid, p_member ink_product_engine.ink_members_v1, p_target ink_product_engine.ink_members_v1, p_operation text, p_payload jsonb, p_at timestamp with time zone, p_receipt uuid, p_tier text, p_apply boolean","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_member","p_target","p_operation","p_payload","p_at","p_receipt","p_tier","p_apply"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_attack_v1(uuid,ink_product_engine.ink_members_v1,ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid,text,boolean)","sha256":"96912384d7b03ed39c9c8dc51d31a8d4e40874337b52c346ea17844f337c3519","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid, p_member ink_product_engine.ink_members_v1, p_target ink_product_engine.ink_members_v1, p_operation text, p_payload jsonb, p_at timestamp with time zone, p_receipt uuid, p_tier text, p_apply boolean","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_member","p_target","p_operation","p_payload","p_at","p_receipt","p_tier","p_apply"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_bind_pending_v2()","sha256":"4c83cde54ee2f6864a6c6985aa8260c4683e3d724dfddeba2914f72041f21778","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"","result":"trigger","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":null,"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_close_modifier_units_v2()","sha256":"22078c31ab0d3a1a5e3d5f26021cdae50950ba1a6e03e97aa3d3cbff262d03d7","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"","result":"trigger","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":null,"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_enabled_v1(uuid)","sha256":"6b7baf082d27c60dd38dc10f28ad7d12f1298ccb8e426f568a9c9f3ea18881c8","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid","result":"boolean","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_grant_modifiers_v2(uuid,uuid)","sha256":"d807d568bb0fde89332afc0672d1274629625ebc1d0cdad549779a452f40f6ff","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid, p_grant uuid","result":"text[]","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_grant"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_grant_tier_v2(uuid,uuid,text)","sha256":"b26bb0965ded877e3c6be8d6fe865954e5eeb0d6860dc03ea94b8b0a519d49d7","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid, p_grant uuid, p_base text","result":"text","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_grant","p_base"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_is_sealed_v1(ink_product_engine.ink_members_v1,timestamptz)","sha256":"87e7648a9eb66df3ae88dd89890037c2898ae4f7c8df8dabc9f68b05c2d2bc4f","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_member ink_product_engine.ink_members_v1, p_at timestamp with time zone","result":"boolean","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_member","p_at"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_joker_free_slots_v1(ink_product_engine.ink_members_v1)","sha256":"499e6f09c0527849309247120f76fce0fbedbf84539a70ef58ad4e0ec4f37cc3","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_member ink_product_engine.ink_members_v1","result":"smallint[]","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_member"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_joker_v1(uuid,ink_product_engine.ink_members_v1,ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid,text,boolean)","sha256":"c173268151a285ebcadf4a76ce8b81b67a4d656d5dad942a4ce4b2827a69718a","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid, p_member ink_product_engine.ink_members_v1, p_target ink_product_engine.ink_members_v1, p_operation text, p_payload jsonb, p_at timestamp with time zone, p_receipt uuid, p_tier text, p_apply boolean","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_member","p_target","p_operation","p_payload","p_at","p_receipt","p_tier","p_apply"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_lost_link_candidates_v1(ink_product_engine.ink_members_v1,timestamptz)","sha256":"c30ea545041f47125b68e4a29487d3172caaf8bd17ffd1b0165c95546f28c6d4","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_member ink_product_engine.ink_members_v1, p_at timestamp with time zone","result":"text[]","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_member","p_at"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_phase1_auto_candidates_v1(ink_product_engine.ink_members_v1,uuid,integer,text[],timestamptz)","sha256":"a34a6a41913cedc62b8623292ac98f100d9e8bca4068d542116055349dc946de","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_member ink_product_engine.ink_members_v1, p_parent uuid, p_ordinal integer, p_excluded text[], p_at timestamp with time zone","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_member","p_parent","p_ordinal","p_excluded","p_at"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_phase1_auto_dispatch_v1(timestamptz,uuid,uuid,jsonb,text,uuid,text,jsonb)","sha256":"188338d11a9c0391cb64dea2be0b3edd1854d584a4e6d35512edb01ab1c09c41","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_parent_at timestamp with time zone, p_session uuid, p_request uuid, p_binding jsonb, p_scope text, p_actor uuid, p_operation text, p_payload jsonb","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_parent_at","p_session","p_request","p_binding","p_scope","p_actor","p_operation","p_payload"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_phase1_auto_execute_v1(ink_product_engine.ink_members_v1,text,uuid,uuid,integer,timestamptz)","sha256":"dc03ac0b778787b1784e812dc91eeb4ad24faece4547128e877f4acc7069f044","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_member ink_product_engine.ink_members_v1, p_item text, p_target uuid, p_parent uuid, p_ordinal integer, p_at timestamp with time zone","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_member","p_item","p_target","p_parent","p_ordinal","p_at"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_phase1_enabled_v1(uuid)","sha256":"a459b3ee48ad7747fa172f507a2783474b9c084161d875444fae53db5ed3ae50","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid","result":"boolean","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_phase1_roulette_v1(uuid,ink_product_engine.ink_members_v1,jsonb,timestamptz,uuid,text,boolean)","sha256":"ab4b22703b7e98ffaa58b29ab7f12cfb2e73f6640ae6be3f5f84efda27f3f2cb","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid, p_member ink_product_engine.ink_members_v1, p_payload jsonb, p_at timestamp with time zone, p_receipt uuid, p_tier text, p_apply boolean","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_member","p_payload","p_at","p_receipt","p_tier","p_apply"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_phase2_due_v1(uuid,timestamptz,timestamptz)","sha256":"d66408f042d5c61b84da62583301c7cfb5bd8306276470ec180510c0703dfdf2","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid, p_started timestamp with time zone, p_at timestamp with time zone","result":"bigint","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_started","p_at"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_phase2_enabled_v1(uuid)","sha256":"2064f8a5536d97c71eddb9369cfdd9b1f59c71904a7dfeb2387ee3c4b8d0dabf","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid","result":"boolean","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_phase2_tick_v1(uuid,timestamptz,uuid,boolean)","sha256":"9b40c7563e4e9b33850b34144b477f55bb6742117d0b85ba5d13bbb09d4b8f5b","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid, p_at timestamp with time zone, p_receipt uuid, p_initial boolean","result":"integer","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_at","p_receipt","p_initial"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_warning_window_v1(uuid)","sha256":"1eab5428347179b6ecd88585f4fbc0a30ebcbb93ac6c54ca7c7846b0cc86a73b","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid","result":"interval","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product.course_document(uuid,text)","sha256":"401138c903da97a58aec437eb5133c18340b45174199bf761e260a7392062f41","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid, p_page text","result":"ink_product.wiki_snapshots","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":true,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_page"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product.course_exits(uuid,text,text)","sha256":"8dd6e0516ebb21484559a8ed86de482fb98cb77084fcfb9e76f97c30817dd535","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid, p_page text, p_revision text","result":"SETOF text","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":true,"leakproof":false,"parallel":"u","cost":100,"rows":1000,"config":["search_path=\"\""],"argNames":["p_session","p_page","p_revision"],"argumentDefaults":0,"variadic":"0","returnsSet":true,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product.course_is_goal(uuid,text,text)","sha256":"d07fe14b6375207d8bceeb64a7684fc49d3e5607e58b2b0ec6347354572041de","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid, p_page text, p_revision text","result":"boolean","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":true,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_page","p_revision"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product.request_actor_v1()","sha256":"41f16478bfd51c7a88ed696c8beae2315c44d3f1f36c9ba634f03dddb2b2e829","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"","result":"uuid","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":null,"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product.s5_room_pages_v1(uuid)","sha256":"79f23a3f33847518f6b5e72592266a2cad2769a1ee4536acd2dd5be4f0ab4496","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_room uuid","result":"TABLE(page_id text, snapshot_id uuid)","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":true,"leakproof":false,"parallel":"u","cost":100,"rows":1000,"config":["search_path=\"\""],"argNames":["p_room","page_id","snapshot_id"],"argumentDefaults":0,"variadic":"0","returnsSet":true,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_apply_v1_grant(ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid)","sha256":"a2b92cce72eeab34da423492e64346c93e5c45354e7d7f1c1c853db930050ac5","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_member ink_product_engine.ink_members_v1, p_operation text, p_payload jsonb, p_at timestamp with time zone, p_receipt uuid","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_member","p_operation","p_payload","p_at","p_receipt"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_phase2_trap_v1(uuid,ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid,text)","sha256":"3685feedc61f2ea1e7e0d75619a1a7fd06688b42268d351478e578ab8c746855","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid, p_member ink_product_engine.ink_members_v1, p_operation text, p_payload jsonb, p_at timestamp with time zone, p_receipt uuid, p_tier text","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_member","p_operation","p_payload","p_at","p_receipt","p_tier"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_phase3_enabled_v1(uuid)","sha256":"84493193e23bcb23dab8ea28b2fdce7f76e0a7c019d5a4f250e904c5348f57b2","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid","result":"boolean","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product.read_match_state_v1_grant(uuid,uuid)","sha256":"0f229c06585779212620ab0fe9490e818a9f03e2eee92d23ff87a9e453c7365f","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_room uuid, p_actor uuid","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_room","p_actor"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"public.get_group_items_product_state_before_followup(uuid,uuid,jsonb)","sha256":"2185dee26057dd577cc3e53d329f6da7ed1e9b4178251ded475bb1f986ff6e59","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_room uuid, p_session uuid, p_binding jsonb","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":true,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_room","p_session","p_binding"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.s5_ci_first_trap_option_v1(uuid,ink_product_engine.ink_members_v1,uuid,uuid,timestamptz)","sha256":"b2a8ece60f40a73e0108a71415818fa35bbb6bae3229c2312bfadb4ae7695043","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid, p_member ink_product_engine.ink_members_v1, p_target uuid, p_grant uuid, p_at timestamp with time zone","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_member","p_target","p_grant","p_at"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.s5_ci_roulette_apply_once_v1(uuid,ink_product_engine.ink_members_v1,jsonb,timestamptz,uuid,text)","sha256":"4674c8218268a326ee0a1626c0c21854d009ff56fed667750f2d259694beae67","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid, p_member ink_product_engine.ink_members_v1, p_payload jsonb, p_at timestamp with time zone, p_receipt uuid, p_tier text","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_member","p_payload","p_at","p_receipt","p_tier"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.s5_ci_dispatch_core_v1(boolean,timestamptz,uuid,uuid,jsonb,text,uuid,text,jsonb)","sha256":"d3886766d7e9a12991989ee83c1b65448281d709596a2dd8331e2baa35a9b321","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_automatic boolean, p_parent_at timestamp with time zone, p_session uuid, p_request uuid, p_binding jsonb, p_scope text, p_actor uuid, p_operation text, p_payload jsonb","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_automatic","p_parent_at","p_session","p_request","p_binding","p_scope","p_actor","p_operation","p_payload"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.s5_ci_auto_readonly_v1(ink_product_engine.ink_members_v1,uuid,integer,text[],timestamptz)","sha256":"c54439ef949a274182c29e837ea30a197c98290cfb4d5b9789fe2649ca2bd76f","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_member ink_product_engine.ink_members_v1, p_parent uuid, p_ordinal integer, p_excluded text[], p_at timestamp with time zone","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_member","p_parent","p_ordinal","p_excluded","p_at"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}}]'::jsonb) LOOP
    v_oid := to_regprocedure(v_expected->>'signature');
    IF v_oid IS NULL THEN RAISE EXCEPTION 'S5_RELEASE_BEFORE_MISSING: %',v_expected->>'signature'; END IF;
    SELECT encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex'),
      jsonb_build_object(
      'owner',pg_get_userbyid(p.proowner),'language',l.lanname,
      'identityArguments',pg_get_function_identity_arguments(p.oid),
      'result',pg_get_function_result(p.oid),'acl',p.proacl::text,
      'kind',p.prokind,'securityDefiner',p.prosecdef,'volatility',p.provolatile,
      'strict',p.proisstrict,'leakproof',p.proleakproof,'parallel',p.proparallel,
      'cost',p.procost,'rows',p.prorows,'config',to_jsonb(p.proconfig),
      'argNames',to_jsonb(p.proargnames),'argumentDefaults',p.pronargdefaults,
      'variadic',p.provariadic::text,'returnsSet',p.proretset,
      'clientExecute',jsonb_build_object(
        'anon',has_function_privilege('anon',p.oid,'execute'),
        'authenticated',has_function_privilege('authenticated',p.oid,'execute'),
        'service_role',has_function_privilege('service_role',p.oid,'execute')))
      INTO STRICT v_sha,v_contract FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=v_oid;
    IF v_sha IS DISTINCT FROM v_expected->>'sha256'
       OR v_contract IS DISTINCT FROM v_expected->'contract'
    THEN RAISE EXCEPTION 'S5_RELEASE_BEFORE_FUNCTION_DRIFT: %',v_expected->>'signature'; END IF;
  END LOOP;

  SELECT array_agg(to_regprocedure(x)::oid) INTO v_target_oids FROM unnest(ARRAY['ink_product_engine.ink_s4_dispatch_v1_grant(uuid,uuid,jsonb,text,uuid,text,jsonb)','ink_product_engine.ink_s5_apply_v1_grant(ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid)','ink_product_engine.ink_s5_enabled_v1(uuid)','ink_product_engine.ink_s5_phase1_auto_candidates_v1(ink_product_engine.ink_members_v1,uuid,integer,text[],timestamptz)','ink_product_engine.ink_s5_phase1_auto_dispatch_v1(timestamptz,uuid,uuid,jsonb,text,uuid,text,jsonb)','ink_product_engine.ink_s5_phase1_auto_execute_v1(ink_product_engine.ink_members_v1,text,uuid,uuid,integer,timestamptz)','ink_product_engine.ink_s5_phase1_enabled_v1(uuid)','ink_product_engine.ink_s5_phase2_enabled_v1(uuid)','ink_product_engine.ink_s5_phase2_trap_v1(uuid,ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid,text)','ink_product_engine.ink_s5_phase3_enabled_v1(uuid)','ink_product.read_match_state_v1_grant(uuid,uuid)','public.get_group_items_product_state_before_followup(uuid,uuid,jsonb)']::text[]) x;
  SELECT array_agg(to_regprocedure(x)::oid) INTO v_policy_oids FROM unnest(ARRAY['ink_product_engine.ink_s5_enabled_v1(uuid)','ink_product_engine.ink_s5_phase1_enabled_v1(uuid)','ink_product_engine.ink_s5_phase2_enabled_v1(uuid)','ink_product_engine.ink_s5_phase3_enabled_v1(uuid)']::text[]) x;
  SELECT array_agg(to_regprocedure(x)::oid) INTO v_helper_oids FROM unnest(ARRAY['ink_product_engine.s5_ci_first_trap_option_v1(uuid,ink_product_engine.ink_members_v1,uuid,uuid,timestamptz)','ink_product_engine.s5_ci_roulette_apply_once_v1(uuid,ink_product_engine.ink_members_v1,jsonb,timestamptz,uuid,text)','ink_product_engine.s5_ci_dispatch_core_v1(boolean,timestamptz,uuid,uuid,jsonb,text,uuid,text,jsonb)','ink_product_engine.s5_ci_auto_readonly_v1(ink_product_engine.ink_members_v1,uuid,integer,text[],timestamptz)']::text[]) x;
  v_initial_memberships:=(SELECT jsonb_agg(to_jsonb(m) ORDER BY m.oid) FROM pg_auth_members m);
  v_initial_schemas:=(SELECT jsonb_agg(to_jsonb(n) ORDER BY n.oid) FROM pg_namespace n WHERE nspname IN ('public','ink_product','ink_product_engine','ink_product_events'));
  v_initial_roles:=(SELECT jsonb_agg(to_jsonb(r) ORDER BY r.oid) FROM pg_roles r);
  v_before_catalog:=(SELECT jsonb_object_agg(p.oid::text,to_jsonb(p))
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE p.prokind='f' AND n.nspname IN ('public','ink_product','ink_product_engine','ink_product_events'));
  GRANT ink_product_owner TO postgres WITH INHERIT FALSE GRANTED BY postgres;
  GRANT ink_product_owner TO postgres WITH SET TRUE GRANTED BY postgres;
  IF pg_has_role('postgres','ink_product_owner','USAGE')
     OR NOT pg_has_role('postgres','ink_product_owner','SET')
     OR NOT EXISTS(SELECT FROM pg_auth_members WHERE roleid='ink_product_owner'::regrole
          AND member='postgres'::regrole AND grantor='postgres'::regrole
          AND NOT admin_option AND NOT inherit_option AND set_option)
  THEN RAISE EXCEPTION 'S5_RELEASE_SET_ONLY_REQUIRED'; END IF;
  GRANT CREATE ON SCHEMA public TO ink_product_owner;
  IF NOT has_schema_privilege('ink_product_owner','public','CREATE')
  THEN RAISE EXCEPTION 'S5_RELEASE_TEMPORARY_PUBLIC_CREATE_REQUIRED'; END IF;
  -- S5_RELEASE_PUBLIC_CREATE_READY: local rehearsal fault-injection anchor only.
  PERFORM set_config('role','ink_product_owner',true);
  IF current_user<>'ink_product_owner' OR session_user<>'postgres'
  THEN RAISE EXCEPTION 'S5_RELEASE_OWNER_CONTEXT_MISMATCH'; END IF;
  EXECUTE $s5_static_definition$CREATE OR REPLACE FUNCTION public.get_group_items_product_state_before_followup(p_room uuid, p_session uuid, p_binding jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  END $function$
$s5_static_definition$;
  EXECUTE $s5_static_definition$CREATE OR REPLACE FUNCTION ink_product.read_match_state_v1_grant(p_room uuid, p_actor uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE r ink_product.rooms; m ink_product.members; s ink_product.wiki_snapshots; b jsonb; key text; effects jsonb; w jsonb; e ink_product_engine.ink_members_v1; now_at timestamptz := clock_timestamp();
BEGIN
  IF p_actor IS DISTINCT FROM ink_product.request_actor_v1() THEN RAISE EXCEPTION 'PRODUCT_ACTOR_MISMATCH'; END IF;
  SELECT * INTO STRICT r FROM ink_product.rooms WHERE id=p_room AND phase='playing';
  SELECT * INTO STRICT m FROM ink_product.members WHERE room_id=r.id AND actor_id=p_actor AND status='playing';
  SELECT * INTO STRICT s FROM ink_product.wiki_snapshots WHERE id=m.snapshot_id;
  IF ink_product_engine.ink_s5_phase2_enabled_v1(r.session_id) THEN
    PERFORM ink_product.touch_match_presence_v1(r.session_id,m.participant_id,m.owner_epoch);
  ELSE
  INSERT INTO ink_product_engine.ink_s3_presence_v1 VALUES (r.session_id,m.participant_id,m.owner_epoch,clock_timestamp())
    ON CONFLICT (session_id,participant_id,owner_epoch) DO UPDATE SET observed_at=EXCLUDED.observed_at
    WHERE ink_product_engine.ink_s3_presence_v1.observed_at<EXCLUDED.observed_at-interval '2 seconds';
  END IF;
  b := ink_product_engine.get_group_item_s4_state_v1(r.session_id,ink_product_engine.ink_s4_client_binding_v1(),0);
  b := jsonb_set(b,'{self}',(b->'self') || jsonb_build_object('currentPageId',s.page_id,'currentRevisionId',s.revision_id,'currentSnapshotId',s.id));
  IF ink_product_engine.ink_s5_enabled_v1(r.session_id) THEN
    SELECT * INTO STRICT e FROM ink_product_engine.ink_members_v1 WHERE session_id=r.session_id AND user_id=p_actor;
    b := jsonb_set(b,'{inventory}',(SELECT coalesce(jsonb_agg(i.value || jsonb_build_object('baseTier',g.base_tier,
        'modifierKinds',ink_product_engine.ink_s5_grant_modifiers_v2(r.session_id,g.grant_id),
        'effectiveTier',ink_product_engine.ink_s5_grant_tier_v2(r.session_id,g.grant_id,g.base_tier)) ORDER BY i.ordinality),'[]')
      FROM jsonb_array_elements(b->'inventory') WITH ORDINALITY AS i(value,ordinality)
      JOIN ink_product_engine.ink_grants_v1 g ON g.session_id=r.session_id AND g.grant_id=(i.value->>'grantId')::uuid));
    b := jsonb_set(b,'{results}',(SELECT coalesce(jsonb_agg(i.value || jsonb_build_object('defenseKind',CASE
        WHEN c.outcome='reflected' OR (c.outcome='blocked' AND c.resolution_receipt_id=c.parry_attempt_receipt_id) THEN 'parry'
        WHEN c.outcome IN ('blocked','reflection_blocked') THEN 'protection' END) ORDER BY i.ordinality),'[]')
      FROM jsonb_array_elements(b->'results') WITH ORDINALITY AS i(value,ordinality)
      JOIN ink_product_engine.ink_attack_children_v1 c ON c.session_id=r.session_id AND c.child_id=(i.value->>'childId')::uuid));
    b := b || jsonb_build_object('s5TestOnly',true,'s5ModifierPolicy','grant-v2','modifiers',ink_product_engine.ink_s5_modifier_state_v1(e,now_at))
      || jsonb_build_object('lastForcedMove',(SELECT jsonb_build_object('moveId',mv.move_id,'operation',mv.operation,
        'receiptStep',mv.receipt_step,'pageId',mv.to_page_id,'revisionId',mv.to_revision_id,'progressVersion',mv.version_after::text)
        FROM ink_product_engine.ink_moves_v1 mv WHERE (mv.session_id,mv.actor_participant_id,mv.actor_epoch,mv.version_after)=
          (r.session_id,e.participant_id,e.owner_epoch,e.progress_version) AND mv.operation IN ('lost_link','cannon')))
      || ink_product_engine.ink_s5_navigation_state_v1(r.session_id,e,now_at)
      || ink_product_engine.ink_s5_joker_state_v1(r.session_id,e);
  END IF;
  IF ink_product_engine.ink_s5_phase2_enabled_v1(r.session_id)THEN b:=b||jsonb_build_object('phase2Policy',true,'search',ink_product_engine.ink_s5_phase2_search_state_v1(e,now_at));END IF;
  RETURN b;
END $function$
$s5_static_definition$;
  EXECUTE $s5_static_definition$CREATE OR REPLACE FUNCTION ink_product_engine.ink_s5_phase3_enabled_v1(p_session uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 SELECT EXISTS(SELECT FROM ink_product.rooms r JOIN ink_product.s5_phase3_policies_v1 p USING(binding)WHERE r.session_id=p_session)$function$
$s5_static_definition$;
  EXECUTE $s5_static_definition$CREATE OR REPLACE FUNCTION ink_product_engine.ink_s5_phase2_trap_v1(p_session uuid, p_member ink_product_engine.ink_members_v1, p_operation text, p_payload jsonb, p_at timestamp with time zone, p_receipt uuid, p_tier text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE v_target ink_product_engine.ink_members_v1%ROWTYPE; v_options jsonb; v_destination text; v_trap uuid;
BEGIN
  IF NOT ink_product_engine.ink_s4_fixture_id_v1(p_session)
    OR jsonb_typeof(p_payload->'targetParticipantId') IS DISTINCT FROM 'string'
    OR (p_operation='trap_install' AND (jsonb_typeof(p_payload->'selectionToken') IS DISTINCT FROM 'string'
      OR p_payload-ARRAY['grantId','expectedInventoryVersion','targetParticipantId','selectionToken']<>'{}'::jsonb))
    OR (p_operation='trap_options' AND p_payload-ARRAY['grantId','expectedInventoryVersion','targetParticipantId']<>'{}'::jsonb)
  THEN RETURN jsonb_build_object('accepted',false,'code','INVALID_INPUT'); END IF;
  IF p_tier NOT IN ('normal','weakened') AND NOT (
    p_tier='enhanced' AND ink_product_engine.ink_s5_enabled_v1(p_session)) THEN
    RETURN jsonb_build_object('accepted',false,'code','UNSUPPORTED_TRAP_VARIANT');
  END IF;
  SELECT * INTO v_target FROM ink_product_engine.ink_members_v1 WHERE session_id=p_session
    AND participant_id=(p_payload->>'targetParticipantId')::uuid AND member_role='player'
    AND player_status='playing' AND participant_id<>p_member.participant_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('accepted',false,'code','TARGET_NOT_AVAILABLE'); END IF;
  v_options := ink_product_engine.ink_s4_trap_choices_v1(p_session,p_member,v_target.participant_id,
    (p_payload->>'grantId')::uuid,p_at);
  IF p_operation='trap_options' THEN
    RETURN jsonb_build_object('accepted',true,'code','TRAP_OPTIONS','options',v_options);
  END IF;
  SELECT option->>'pageId' INTO v_destination FROM jsonb_array_elements(v_options || ink_product_engine.ink_s4_trap_choices_v1(p_session,p_member,
      v_target.participant_id,(p_payload->>'grantId')::uuid,p_at-interval '10 seconds')) option
    WHERE option->>'selectionToken'=p_payload->>'selectionToken';
  IF v_destination IS NULL THEN RETURN jsonb_build_object('accepted',false,'code','TRAP_SELECTION_STALE'); END IF;
  IF EXISTS (SELECT 1 FROM ink_product_engine.ink_s4_traps_v1 WHERE session_id=p_session AND participant_id=v_target.participant_id
    AND owner_epoch=v_target.owner_epoch AND page_id=v_target.current_page_id AND revision_id=v_target.current_revision_id AND destination=v_destination AND closed_at IS NULL) THEN
    RETURN jsonb_build_object('accepted',false,'code','TRAP_ALREADY_ARMED');
  END IF;
  IF ink_product_engine.ink_s4_censored_v1(p_session,v_target,v_destination,p_at) THEN
    RETURN jsonb_build_object('accepted',false,'code','CENSORED_LINK');
  END IF;
  IF ink_product_engine.ink_s5_trap_sealed_v1(p_session,v_target,v_destination,p_at) THEN
    RETURN jsonb_build_object('accepted',false,'code','TRAP_SEALED_LINK');
  END IF;
  -- TEST_ONLY: a visit-bound seal must leave a route out of the current page.
  IF p_tier='enhanced' AND NOT EXISTS (
    SELECT FROM ink_product.course_exits(p_session,v_target.current_page_id,v_target.current_revision_id) exit(page_id)
    WHERE exit.page_id<>v_destination
      AND NOT ink_product_engine.ink_s5_trap_sealed_v1(p_session,v_target,exit.page_id,p_at)
      AND NOT ink_product_engine.ink_s4_censored_v1(p_session,v_target,exit.page_id,p_at)
      AND NOT EXISTS(SELECT FROM ink_product_engine.ink_s4_traps_v1 x WHERE x.session_id=p_session AND x.participant_id=v_target.participant_id AND x.owner_epoch=v_target.owner_epoch AND x.page_id=v_target.current_page_id AND x.revision_id=v_target.current_revision_id AND x.destination=exit.page_id AND x.tier='enhanced' AND x.closed_at IS NULL)
  ) THEN RETURN jsonb_build_object('accepted',false,'code','TRAP_LAST_EXIT'); END IF;
  v_trap := gen_random_uuid();
  INSERT INTO ink_product_engine.ink_s4_traps_v1(session_id,trap_id,source_grant_id,participant_id,owner_epoch,
    progress_version,page_id,revision_id,destination,tier,installed_at,expires_at,installed_receipt_id,phase2_contract)
  VALUES(p_session,v_trap,(p_payload->>'grantId')::uuid,v_target.participant_id,v_target.owner_epoch,
    v_target.progress_version,v_target.current_page_id,v_target.current_revision_id,v_destination,p_tier,
    p_at,timestamptz '9999-12-31 23:59:59+00',p_receipt,true);
  PERFORM ink_product_engine.ink_s2_next_event_v1(p_session,v_target.participant_id);
  RETURN jsonb_build_object('accepted',true,'code','TRAP_INSTALLED','trapId',v_trap);
EXCEPTION WHEN invalid_text_representation THEN
  RETURN jsonb_build_object('accepted',false,'code','INVALID_INPUT');
END
$function$
$s5_static_definition$;
  EXECUTE $s5_static_definition$CREATE OR REPLACE FUNCTION ink_product_engine.ink_s5_phase2_enabled_v1(p_session uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 SELECT EXISTS(SELECT FROM ink_product.rooms r JOIN ink_product.s5_phase2_policies_v1 p USING(binding) WHERE r.session_id=p_session AND r.binding->>'schemaVersion'='candidate-v3')$function$
$s5_static_definition$;
  EXECUTE $s5_static_definition$CREATE OR REPLACE FUNCTION ink_product_engine.ink_s5_phase1_enabled_v1(p_session uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 SELECT EXISTS(SELECT FROM ink_product.rooms r JOIN ink_product.s5_phase1_policies_v1 p USING(binding)
 WHERE r.session_id=p_session AND r.binding->>'schemaVersion'='candidate-v3')
 $function$
$s5_static_definition$;
  EXECUTE $s5_static_definition$CREATE OR REPLACE FUNCTION ink_product_engine.ink_s5_phase1_auto_execute_v1(p_member ink_product_engine.ink_members_v1, p_item text, p_target uuid, p_parent uuid, p_ordinal integer, p_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE m ink_product_engine.ink_members_v1; v_virtual_grant uuid:=gen_random_uuid(); request uuid:=gen_random_uuid();
 slots smallint[]; payload jsonb; operation text; reply jsonb; options jsonb; child uuid;
BEGIN
 IF p_item NOT IN('ink','censor','trap','lost_link','parry','shield','correction','bookmark','undo','search','link_index')
  OR NOT ink_product_engine.ink_s5_phase1_enabled_v1(p_member.session_id) THEN RAISE EXCEPTION 'AUTO_ITEM_FORBIDDEN'; END IF;
 SELECT * INTO STRICT m FROM ink_product_engine.ink_members_v1 e WHERE (e.session_id,e.participant_id,e.owner_epoch)=
  (p_member.session_id,p_member.participant_id,p_member.owner_epoch) AND e.player_status='playing';
 slots:=ink_product_engine.ink_s5_joker_free_slots_v1(m);
 IF cardinality(slots)=0 THEN RETURN jsonb_build_object('ok',false,'code','AUTO_NO_TEMPORARY_SLOT'); END IF;
 INSERT INTO ink_product_engine.ink_grants_v1(session_id,grant_id,owner_participant_id,owner_epoch,item_id,base_tier,slot_index,granted_at)
 VALUES(m.session_id,v_virtual_grant,m.participant_id,m.owner_epoch,p_item,'normal',slots[1],p_at);
 UPDATE ink_product_engine.ink_members_v1 SET inventory_version=inventory_version+1
 WHERE session_id=m.session_id AND participant_id=m.participant_id RETURNING * INTO m;
 operation:=CASE p_item WHEN 'ink' THEN 'attack' WHEN 'shield' THEN 'protect' WHEN 'bookmark' THEN 'bookmark_install'
  WHEN 'trap' THEN 'trap_install' ELSE p_item END;
 payload:=jsonb_build_object('grantId',v_virtual_grant,'expectedInventoryVersion',m.inventory_version::text);
 IF p_item IN('ink','censor') THEN payload:=payload||jsonb_build_object('targetParticipantIds',ARRAY[p_target]);
 ELSIF p_item='lost_link' THEN payload:=payload||jsonb_build_object('targetParticipantId',p_target);
 ELSIF p_item='trap' THEN
  options:=ink_product_engine.ink_s4_trap_choices_v1(m.session_id,m,p_target,v_virtual_grant,p_at);
  IF jsonb_array_length(options)=0 THEN RETURN jsonb_build_object('ok',false,'code','AUTO_TRAP_UNAVAILABLE'); END IF;
  payload:=payload||jsonb_build_object('targetParticipantId',p_target,'selectionToken',options->0->>'selectionToken');
 ELSIF p_item IN('bookmark','undo') THEN payload:=payload||jsonb_build_object('expectedProgressVersion',m.progress_version::text);
 ELSIF p_item IN('search','link_index') THEN
  payload:=payload||jsonb_build_object('expectedProgressVersion',m.progress_version::text,
   'expectedSnapshotId',(ink_product.course_document(m.session_id,m.current_page_id)).id);
 ELSIF p_item='parry' THEN
  SELECT c.child_id INTO child FROM ink_product_engine.ink_attack_children_v1 c JOIN ink_product_engine.ink_attack_roots_v1 a USING(session_id,root_id)
  WHERE c.session_id=m.session_id AND c.target_participant_id=m.participant_id AND c.target_epoch=m.owner_epoch
   AND c.state='pending' AND c.parry_attempt_receipt_id IS NULL AND a.accepted_at<=p_at AND a.due_at>p_at ORDER BY a.due_at,c.child_id LIMIT 1;
  IF child IS NULL THEN RETURN jsonb_build_object('ok',false,'code','AUTO_PARRY_UNAVAILABLE'); END IF;
  payload:=jsonb_build_object('grantId',v_virtual_grant,'childId',child);
 END IF;
 reply:=ink_product_engine.ink_s5_phase1_auto_dispatch_v1(p_at,m.session_id,request,ink_product_engine.ink_s4_client_binding_v1(),'player',m.user_id,operation,payload);
 IF reply->>'ok'='true' THEN
  IF EXISTS(SELECT FROM ink_product_engine.ink_grants_v1 g WHERE g.session_id=m.session_id AND g.grant_id=v_virtual_grant AND g.consumed_at IS NULL)
   THEN RAISE EXCEPTION 'AUTO_GRANT_NOT_CONSUMED'; END IF;
  INSERT INTO ink_product_engine.ink_s5_phase1_auto_v1 VALUES(m.session_id,p_parent,p_ordinal,request,v_virtual_grant,p_item,p_target,reply);
 END IF;
 RETURN reply;
END $function$
$s5_static_definition$;
  EXECUTE $s5_static_definition$CREATE OR REPLACE FUNCTION ink_product_engine.ink_s5_phase1_auto_dispatch_v1(p_parent_at timestamp with time zone, p_session uuid, p_request uuid, p_binding jsonb, p_scope text, p_actor uuid, p_operation text, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_session ink_product_engine.ink_sessions_v1%ROWTYPE;
  v_member ink_product_engine.ink_members_v1%ROWTYPE;
  v_previous ink_product_engine.ink_receipts_v1%ROWTYPE;
  v_grant ink_product_engine.ink_grants_v1%ROWTYPE;
  v_child ink_product_engine.ink_attack_children_v1%ROWTYPE;
  v_payload jsonb;
  v_receipt uuid := p_request;
  v_now timestamptz;
  v_due_at timestamptz;
  v_item text;
  v_grant_id uuid;
  v_child_id uuid;
  v_targets uuid[];
  v_target uuid;
  v_target_epoch bigint;
  v_expected_inventory bigint;
  v_root uuid;
  v_enhancement uuid;
  v_weakening uuid;
  v_tier text;
  v_code text;
  v_s4_accepted boolean := false;
  v_trap text;
  v_detail jsonb := '{}'::jsonb;
  v_children jsonb := '[]'::jsonb;
  v_response jsonb;
  v_due record;
  v_closed_count integer := 0;
  v_revision bigint;
  v_supply_count integer := 0;
  v_progress bigint;
  v_requested_right uuid;
  v_due_at_input boolean;
  v_after_expiry boolean;
  v_prior_action text;
  v_order_code text;
BEGIN
  IF NOT ink_product_engine.ink_s5_phase1_enabled_v1(p_session) OR p_scope<>'player'
   OR p_operation NOT IN('attack','censor','trap_install','lost_link','parry','protect','correction','bookmark_install','undo','search','link_index')
   THEN RAISE EXCEPTION 'INVALID_PHASE1_AUTO_DISPATCH'; END IF;
  IF p_session IS NULL OR p_request IS NULL OR p_actor IS NULL
      OR p_scope IS NULL OR p_scope NOT IN ('player','worker') THEN
    RETURN pg_catalog.jsonb_build_object('ok',false,'code','SESSION_NOT_AVAILABLE');
  END IF;
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RETURN pg_catalog.jsonb_build_object('ok',false,'code','UNSUPPORTED_ISOLATION');
  END IF;

  SELECT s.* INTO v_session FROM ink_product_engine.ink_sessions_v1 s
    WHERE s.session_id=p_session AND ink_product_engine.ink_s4_matches_v1(s)
      AND (p_scope='worker' OR EXISTS (
        SELECT 1 FROM ink_product_engine.ink_members_v1 m WHERE m.session_id=s.session_id
          AND m.user_id=p_actor AND m.member_role='player'))
    FOR UPDATE OF s;
  IF NOT FOUND THEN RETURN pg_catalog.jsonb_build_object('ok',false,'code','SESSION_NOT_AVAILABLE'); END IF;
  v_now := p_parent_at;
  IF p_binding IS DISTINCT FROM ink_product_engine.ink_s4_client_binding_v1() THEN
    RETURN pg_catalog.jsonb_build_object('ok',false,'code','BINDING_MISMATCH');
  END IF;
  IF p_operation IS NULL OR pg_catalog.btrim(p_operation)='' OR pg_catalog.length(p_operation)>32 OR p_payload IS NULL
      OR pg_catalog.octet_length(p_payload::text)>8192 THEN
    RETURN pg_catalog.jsonb_build_object('ok',false,'code','INVALID_INPUT');
  END IF;

  v_payload := pg_catalog.jsonb_build_object('operation',p_operation,'payload',p_payload);
  SELECT * INTO v_previous FROM ink_product_engine.ink_receipts_v1
    WHERE session_id=p_session AND principal_scope=p_scope AND principal_id=p_actor AND request_id=p_request;
  IF FOUND THEN
    IF v_previous.canonical_payload IS DISTINCT FROM v_payload
      OR v_previous.payload_fingerprint IS DISTINCT FROM pg_catalog.sha256(pg_catalog.convert_to(v_payload::text,'UTF8'))
      OR v_previous.binding_digest IS DISTINCT FROM v_session.policy_digest THEN
      RETURN pg_catalog.jsonb_build_object('ok',false,'code','REQUEST_PAYLOAD_CONFLICT');
    END IF;
    RETURN v_previous.private_response;
  END IF;
  IF NOT pg_catalog.isfinite(v_now) OR EXISTS (
    SELECT 1 FROM ink_product_engine.ink_receipts_v1 WHERE session_id=p_session AND authority_received_at>v_now
  ) THEN
    -- Keep the strict server decision. LOG survives transaction rollback.
    -- Never emit actor credentials, request payloads, or article titles.
    RAISE LOG 'S5_AUTHORITY_TIME_REGRESSION fn=% session=% request=% scope=% txid=% pid=% dispatch_at=% last_receipt_at=% wall_at=% statement_at=%',
      'ink_s5_phase1_auto_dispatch_v1', p_session, p_request, p_scope,
      pg_catalog.txid_current_if_assigned(), pg_catalog.pg_backend_pid(), v_now,
      (SELECT max(r.authority_received_at) FROM ink_product_engine.ink_receipts_v1 r WHERE r.session_id=p_session),
      pg_catalog.clock_timestamp(), pg_catalog.statement_timestamp();
    RETURN pg_catalog.jsonb_build_object('ok',false,'code','AUTHORITY_TIME_REGRESSION');
  END IF;

  IF (p_scope='player' AND p_operation NOT IN ('attack','parry','protect','resume','normal_link','bookmark_install','bookmark_return','censor','correction','undo','trap_options','trap_install','lost_link','search','link_index','enhancement','weakening','thunder','thief','roulette','cannon','search_execute','joker_claim'))
      OR (p_scope='worker' AND (p_operation<>'advance' OR p_payload<>'{}'::jsonb)) THEN
    RETURN pg_catalog.jsonb_build_object('ok',false,'code','UNSUPPORTED_OPERATION');
  END IF;

  IF p_operation='resume' AND p_payload IS DISTINCT FROM '{}'::jsonb THEN
    RETURN pg_catalog.jsonb_build_object('ok',false,'code','INVALID_INPUT');
  END IF;

  -- Use due_at for logical resolution even if the worker wakes late. Root order is immutable.
  FOR v_due IN
    SELECT c.child_id,r.due_at FROM ink_product_engine.ink_attack_children_v1 c
      JOIN ink_product_engine.ink_attack_roots_v1 r USING (session_id,root_id)
    WHERE c.session_id=p_session AND c.state='pending' AND r.due_at<=v_now
    ORDER BY r.due_at,r.acceptance_seq,c.target_participant_id
  LOOP
    PERFORM ink_product_engine.ink_s4_resolve_v1(p_session,v_due.child_id,v_due.due_at,false,v_receipt);
    v_closed_count := v_closed_count+1;
  END LOOP;

  PERFORM ink_product_engine.ink_s4_expire_traps_v1(p_session,v_now,v_receipt);

  -- Record the authenticated caller's presence only after identity, replay and due settlement.
  IF v_session.lifecycle_state='playing' THEN
    IF p_scope='player' THEN
      INSERT INTO ink_product_engine.ink_s3_presence_v1(session_id,participant_id,owner_epoch,observed_at)
      SELECT session_id,participant_id,owner_epoch,v_now FROM ink_product_engine.ink_members_v1
        WHERE session_id=p_session AND user_id=p_actor AND member_role='player' AND player_status='playing'
      ON CONFLICT (session_id,participant_id,owner_epoch) DO UPDATE SET observed_at=EXCLUDED.observed_at;
    END IF;
    v_supply_count := ink_product_engine.ink_s3_tick_v1(p_session,v_now,v_receipt,false);
  END IF;

  <<input>>
  BEGIN
    IF p_scope='worker' THEN
      v_code := 'ADVANCED';
      v_detail := pg_catalog.jsonb_build_object('settledCount',v_closed_count,'supplyDecisions',v_supply_count);
      EXIT input;
    END IF;
    SELECT * INTO STRICT v_member FROM ink_product_engine.ink_members_v1
      WHERE session_id=p_session AND user_id=p_actor AND member_role='player';
    IF pg_catalog.jsonb_typeof(p_payload) IS DISTINCT FROM 'object' THEN
      v_code := 'INVALID_INPUT'; EXIT input;
    END IF;

    -- P6 adds only the verified supply boundary to the existing post-expiry allowance.
    SELECT EXISTS (SELECT 1 FROM ink_product_engine.ink_attack_children_v1 c
      JOIN ink_product_engine.ink_attack_roots_v1 r USING(session_id,root_id)
      WHERE c.session_id=p_session AND r.due_at=v_now AND c.resolved_logical_at=v_now) INTO v_due_at_input;
    v_after_expiry := p_operation IN ('parry','protect') OR (
      p_operation IN ('attack','bookmark_install','bookmark_return') AND EXISTS (
        SELECT 1 FROM ink_product_engine.ink_supply_rounds_v1 d WHERE d.session_id=p_session
          AND d.selected_round>0 AND d.logical_due_at=v_now AND d.decision_at=v_now
      ));
    SELECT operation INTO v_prior_action FROM ink_product_engine.ink_receipts_v1
      WHERE session_id=p_session AND principal_scope='player' AND authority_received_at=v_now
        AND outcome_code IN ('ATTACK_ACCEPTED','PARRY_ACCEPTED','PARRY_FAILED','PROTECTION_ACTIVE',
          'PARRY_CLOSED','MOVED','BOOKMARK_INSTALLED','CORRECTION_APPLIED','TRAP_INSTALLED','TRAP_STOPPED')
      ORDER BY committed_at DESC,receipt_id DESC LIMIT 1;
    IF v_prior_action IS NOT NULL AND NOT (v_prior_action IN ('attack','censor') AND p_operation IN ('attack','censor'))
        AND NOT (v_due_at_input AND v_after_expiry) THEN
      v_order_code := 'UNSUPPORTED_SAME_TIMESTAMP_ORDER';
    ELSIF v_due_at_input AND NOT v_after_expiry THEN
      v_order_code := 'UNSUPPORTED_SAME_TIME_NEW_ACTION';
    END IF;

    -- The approved 1-2 effects form one server-owned batch at the parent timestamp.
    -- Keep target, stun, grant, defense and expiry checks; separate manual actions still use R14.
    v_order_code := NULL;
    IF p_operation NOT IN ('correction','resume') AND EXISTS (
      SELECT 1 FROM ink_product_engine.ink_s4_effects_v1 WHERE session_id=p_session AND participant_id=v_member.participant_id
      AND owner_epoch=v_member.owner_epoch AND kind='stun' AND closed_at IS NULL AND starts_at<=v_now AND v_now<expires_at
      AND (progress_version IS NULL OR (progress_version,page_id,revision_id)=
        (v_member.progress_version,v_member.current_page_id,v_member.current_revision_id))
    ) THEN v_code := 'STUNNED'; EXIT input; END IF;
    IF p_operation NOT IN ('normal_link','correction','resume','trap_options')
      AND ink_product_engine.ink_s5_enabled_v1(p_session) AND ink_product_engine.ink_s5_is_sealed_v1(v_member,v_now)
    THEN v_code := 'ITEM_SEALED'; EXIT input; END IF;
    IF p_operation IN ('lost_link','search','link_index','enhancement','weakening','thunder','thief','roulette','cannon','search_execute','joker_claim') THEN
      IF v_session.lifecycle_state<>'playing' OR v_member.player_status<>'playing' THEN v_code := 'PARTICIPANT_READ_ONLY'; EXIT input; END IF;
      IF v_order_code IS NOT NULL THEN v_code := v_order_code; EXIT input; END IF;
      BEGIN
        v_detail := ink_product_engine.ink_s5_apply_v1(v_member,p_operation,p_payload,v_now,v_receipt);
      EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
        v_code := 'INVALID_INPUT'; EXIT input;
      END;
      v_s4_accepted := (v_detail->>'accepted')::boolean;
      v_code := v_detail->>'code'; v_detail := v_detail-ARRAY['accepted','code']; EXIT input;
    END IF;
    IF p_operation IN ('censor','correction','undo','trap_options','trap_install','bookmark_install') THEN
      IF v_session.lifecycle_state<>'playing' OR v_member.player_status<>'playing' THEN v_code := 'PARTICIPANT_READ_ONLY'; EXIT input; END IF;
      IF v_order_code IS NOT NULL THEN v_code := v_order_code; EXIT input; END IF;
      BEGIN
        v_detail := ink_product_engine.ink_s4_apply_v1(p_session,v_member,p_operation,p_payload,v_now,v_receipt);
      EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
        v_code := 'INVALID_INPUT'; EXIT input;
      END;
      v_s4_accepted := coalesce((v_detail->>'accepted')::boolean,false);
      v_code := v_detail->>'code'; v_detail := v_detail-ARRAY['accepted','code']; EXIT input;
    END IF;
    IF p_operation IN ('resume','normal_link','bookmark_return') THEN
      IF v_session.lifecycle_state<>'playing' OR v_member.player_status<>'playing' THEN
        v_code := 'PARTICIPANT_READ_ONLY'; EXIT input;
      END IF;
      IF p_operation='resume' THEN
        v_code := 'RESUMED';
        EXIT input;
      END IF;
      IF v_order_code IS NOT NULL THEN v_code := v_order_code; EXIT input; END IF;

      -- A move names a candidate only. The authoritative current page and revision remain on the member row.
      IF pg_catalog.jsonb_typeof(p_payload->'expectedProgressVersion') IS DISTINCT FROM 'string'
        OR (p_payload->>'expectedProgressVersion') !~ '^(0|[1-9][0-9]{0,18})$' THEN
        v_code := 'INVALID_INPUT'; EXIT input;
      END IF;
      BEGIN
        v_progress := (p_payload->>'expectedProgressVersion')::bigint;
        IF p_operation='normal_link' THEN
          IF p_payload-ARRAY['expectedProgressVersion','expectedPageId','expectedRevisionId','targetPageId']<>'{}'::jsonb
            OR pg_catalog.jsonb_typeof(p_payload->'expectedPageId') IS DISTINCT FROM 'string'
            OR pg_catalog.jsonb_typeof(p_payload->'expectedRevisionId') IS DISTINCT FROM 'string'
            OR pg_catalog.jsonb_typeof(p_payload->'targetPageId') IS DISTINCT FROM 'string' THEN
            v_code := 'INVALID_INPUT'; EXIT input;
          END IF;
          IF (p_payload->>'expectedPageId',p_payload->>'expectedRevisionId') IS DISTINCT FROM
             (v_member.current_page_id,v_member.current_revision_id) THEN
            v_code := 'STALE_DOCUMENT'; EXIT input;
          END IF;
          IF v_progress IS DISTINCT FROM v_member.progress_version THEN v_code := 'STALE_PROGRESS'; EXIT input; END IF;
          IF ((p_payload->>'targetPageId') IN (SELECT ink_product.course_exits(p_session,v_member.current_page_id,v_member.current_revision_id))) IS TRUE THEN
            IF ink_product_engine.ink_s5_trap_sealed_v1(p_session,v_member,p_payload->>'targetPageId',v_now) THEN
              v_code := 'TRAP_SEALED_LINK'; EXIT input;
            END IF;
            IF ink_product_engine.ink_s4_censored_v1(p_session,v_member,p_payload->>'targetPageId',v_now) THEN
              v_code := 'CENSORED_LINK'; EXIT input;
            END IF;
            v_trap := ink_product_engine.ink_s4_trap_hit_v1(p_session,v_member,p_payload->>'targetPageId',v_now,v_receipt);
            IF v_trap='sealed' THEN
              SELECT jsonb_build_object('trapOutcome','sealed','sealEffectId',e.effect_id) INTO STRICT v_detail
              FROM ink_product_engine.ink_s4_effects_v1 e
              WHERE e.session_id=p_session AND e.kind='trap_seal' AND e.opened_receipt_id=v_receipt;
              v_code := 'TRAP_STOPPED'; EXIT input;
            END IF;
            IF v_trap='stopped' THEN v_code := 'TRAP_STOPPED'; EXIT input; END IF;
          END IF;
          v_detail := ink_product_engine.ink_s3_move_v1(p_session,'normal_link',p_payload->>'targetPageId',NULL,
            v_progress,v_now,v_receipt);
          IF v_trap IN ('blocked','arrival') THEN
            IF v_detail->>'code'<>'MOVED' THEN RAISE EXCEPTION 'S4 trap movement must roll back'; END IF;
            v_detail := v_detail || jsonb_build_object('trapOutcome',v_trap);
            IF v_trap='arrival' THEN
              v_detail := v_detail || jsonb_build_object('stunEventSeq',ink_product_engine.ink_s4_trap_arrival_v1(p_session,v_member,v_now,v_receipt)::text);
            END IF;
          END IF;
        ELSIF p_operation='bookmark_return' THEN
          IF p_payload-ARRAY['expectedProgressVersion','rightId']<>'{}'::jsonb
            OR pg_catalog.jsonb_typeof(p_payload->'rightId') IS DISTINCT FROM 'string' THEN
            v_code := 'INVALID_INPUT'; EXIT input;
          END IF;
          v_requested_right := (p_payload->>'rightId')::uuid;
          v_detail := ink_product_engine.ink_s3_move_v1(p_session,'bookmark_return',NULL,v_requested_right,
            v_progress,v_now,v_receipt);
        END IF;
      EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
        v_code := 'INVALID_INPUT'; EXIT input;
      END;
      v_code := v_detail->>'code';
      v_detail := v_detail-'code';
      EXIT input;
    END IF;

    -- Version-scoped combat admission mirrors S2 and shares settlement and debit helpers.
    IF pg_catalog.jsonb_typeof(p_payload) IS DISTINCT FROM 'object'
       OR pg_catalog.jsonb_typeof(p_payload->'grantId') IS DISTINCT FROM 'string' THEN
      v_code := 'INVALID_INPUT'; EXIT input;
    END IF;
    BEGIN
      v_grant_id := (p_payload->>'grantId')::uuid;
      IF p_operation='parry' THEN
        IF p_payload - ARRAY['grantId','childId'] <> '{}'::jsonb
            OR pg_catalog.jsonb_typeof(p_payload->'childId') IS DISTINCT FROM 'string' THEN
          v_code := 'INVALID_INPUT'; EXIT input;
        END IF;
        v_child_id := (p_payload->>'childId')::uuid;
      ELSE
        IF pg_catalog.jsonb_typeof(p_payload->'expectedInventoryVersion') IS DISTINCT FROM 'string'
            OR (p_payload->>'expectedInventoryVersion') !~ '^(0|[1-9][0-9]{0,18})$' THEN
          v_code := 'INVALID_INPUT'; EXIT input;
        END IF;
        v_expected_inventory := (p_payload->>'expectedInventoryVersion')::bigint;
        IF p_operation='attack' THEN
          IF p_payload - ARRAY['grantId','expectedInventoryVersion','targetParticipantIds'] <> '{}'::jsonb
              OR pg_catalog.jsonb_typeof(p_payload->'targetParticipantIds') IS DISTINCT FROM 'array' THEN
            v_code := 'INVALID_INPUT'; EXIT input;
          END IF;
          IF pg_catalog.jsonb_array_length(p_payload->'targetParticipantIds') NOT BETWEEN 1 AND 2
             OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(p_payload->'targetParticipantIds') AS e(value)
                         WHERE pg_catalog.jsonb_typeof(e.value) <> 'string') THEN
            v_code := 'INVALID_TARGETS'; EXIT input;
          END IF;
          SELECT pg_catalog.array_agg(value::uuid ORDER BY position) INTO v_targets
            FROM pg_catalog.jsonb_array_elements_text(p_payload->'targetParticipantIds') WITH ORDINALITY AS e(value,position);
        ELSIF p_payload - ARRAY['grantId','expectedInventoryVersion'] <> '{}'::jsonb THEN
          v_code := 'INVALID_INPUT'; EXIT input;
        END IF;
      END IF;
    EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
      v_code := 'INVALID_INPUT'; EXIT input;
    END;

    IF p_operation='parry' THEN
      SELECT c.* INTO v_child FROM ink_product_engine.ink_attack_children_v1 c
        WHERE c.session_id=p_session AND c.child_id=v_child_id
          AND c.target_participant_id=v_member.participant_id AND c.target_epoch=v_member.owner_epoch;
      IF NOT FOUND THEN v_code := 'WARNING_NOT_OWNED'; EXIT input; END IF;
      IF v_child.state<>'pending' THEN v_code := 'PARRY_CLOSED'; EXIT input; END IF;
      IF v_child.parry_attempt_receipt_id IS NOT NULL THEN v_code := 'PARRY_ALREADY_ATTEMPTED'; EXIT input; END IF;
    END IF;
    IF v_session.lifecycle_state<>'playing' OR v_member.player_status<>'playing' THEN
      v_code := 'PARTICIPANT_READ_ONLY'; EXIT input;
    END IF;

    IF v_order_code IS NOT NULL THEN v_code := v_order_code; EXIT input; END IF;

    IF p_operation<>'parry' AND v_member.inventory_version<>v_expected_inventory THEN
      v_code := 'STALE_INVENTORY'; EXIT input;
    END IF;
    v_item := CASE p_operation WHEN 'attack' THEN 'ink' WHEN 'parry' THEN 'parry' ELSE 'shield' END;
    SELECT * INTO v_grant FROM ink_product_engine.ink_grants_v1
      WHERE session_id=p_session AND grant_id=v_grant_id AND owner_participant_id=v_member.participant_id
        AND owner_epoch=v_member.owner_epoch AND consumed_at IS NULL;
    IF NOT FOUND THEN v_code := 'GRANT_NOT_OWNED'; EXIT input; END IF;
    IF v_grant.item_id<>v_item THEN v_code := 'WRONG_ITEM_KIND'; EXIT input; END IF;

    IF p_operation IN ('parry','protect') AND ink_product_engine.ink_s5_enabled_v1(p_session) THEN
      v_tier := ink_product_engine.ink_s5_grant_tier_v2(p_session,v_grant.grant_id,v_grant.base_tier);
      IF p_operation='parry' AND v_tier='enhanced' AND NOT EXISTS (
        SELECT FROM ink_product_engine.ink_attack_roots_v1 root
        JOIN ink_product_engine.ink_grants_v1 g USING(session_id,grant_id)
        WHERE (root.session_id,root.root_id)=(p_session,v_child.root_id) AND g.item_id IN ('ink','censor','thunder')
      ) THEN v_code := 'S5_REFLECTION_TIER_UNAVAILABLE'; EXIT input; END IF;
    END IF;
    IF p_operation='attack' THEN
      IF (SELECT count(DISTINCT target) FROM pg_catalog.unnest(v_targets) AS a(target)) <> pg_catalog.cardinality(v_targets)
         OR v_member.participant_id=ANY(v_targets)
         OR (SELECT count(*) FROM ink_product_engine.ink_members_v1 WHERE session_id=p_session
             AND participant_id=ANY(v_targets) AND member_role='player' AND player_status='playing') <> pg_catalog.cardinality(v_targets) THEN
        v_code := 'INVALID_TARGETS'; EXIT input;
      END IF;

      SELECT right_id INTO v_enhancement FROM ink_product_engine.ink_rights_v1
        WHERE session_id=p_session AND owner_participant_id=v_member.participant_id AND owner_epoch=v_member.owner_epoch
          AND kind='enhancement' AND closed_at IS NULL AND installed_at<=v_now AND remaining_charges=1;
      SELECT right_id INTO v_weakening FROM ink_product_engine.ink_rights_v1
        WHERE session_id=p_session AND owner_participant_id=v_member.participant_id AND owner_epoch=v_member.owner_epoch
          AND kind='weakening' AND closed_at IS NULL AND installed_at<=v_now AND remaining_charges=1;
      v_tier := CASE WHEN v_enhancement IS NOT NULL AND v_weakening IS NULL THEN 'enhanced'
                     WHEN v_weakening IS NOT NULL AND v_enhancement IS NULL THEN 'weakened'
                     ELSE v_grant.base_tier END;
      IF ink_product_engine.ink_s5_enabled_v1(p_session) THEN
        v_tier := ink_product_engine.ink_s5_grant_tier_v2(p_session,v_grant.grant_id,v_tier);
      END IF;
      v_root := pg_catalog.gen_random_uuid();
      v_due_at := v_now+ink_product_engine.ink_s5_warning_window_v1(p_session);
      INSERT INTO ink_product_engine.ink_attack_roots_v1 (
        session_id,root_id,source_participant_id,source_epoch,grant_id,acceptance_seq,
        accepted_at,due_at,base_tier,effective_tier,acceptance_receipt_id
      ) VALUES (p_session,v_root,v_member.participant_id,v_member.owner_epoch,v_grant_id,
        v_session.next_acceptance_seq,v_now,v_due_at,v_grant.base_tier,v_tier,v_receipt);
      UPDATE ink_product_engine.ink_sessions_v1 SET next_acceptance_seq=next_acceptance_seq+1 WHERE session_id=p_session;
      PERFORM ink_product_engine.ink_s2_spend_grant_v1(v_grant,v_now,v_receipt,v_root);
      IF v_enhancement IS NOT NULL THEN
        PERFORM ink_product_engine.ink_s2_spend_right_v1(p_session,v_enhancement,v_now,v_receipt,v_root);
      END IF;
      IF v_weakening IS NOT NULL THEN
        PERFORM ink_product_engine.ink_s2_spend_right_v1(p_session,v_weakening,v_now,v_receipt,v_root);
      END IF;
      FOREACH v_target IN ARRAY v_targets LOOP
        SELECT owner_epoch INTO STRICT v_target_epoch FROM ink_product_engine.ink_members_v1
          WHERE session_id=p_session AND participant_id=v_target;
        v_child_id := pg_catalog.gen_random_uuid();
        INSERT INTO ink_product_engine.ink_attack_children_v1
          (session_id,child_id,root_id,target_participant_id,target_epoch,state,warning_event_seq)
        VALUES (p_session,v_child_id,v_root,v_target,v_target_epoch,'pending',
          ink_product_engine.ink_s2_next_event_v1(p_session,v_target));
        v_children := v_children || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
          'childId',v_child_id,'targetParticipantId',v_target));
      END LOOP;
      v_code := 'ATTACK_ACCEPTED';
      v_detail := pg_catalog.jsonb_build_object('rootId',v_root,'children',v_children,'dueAt',v_due_at,
        'acceptanceSeq',v_session.next_acceptance_seq::text,'tier',v_tier);
    ELSIF p_operation='parry' THEN
      PERFORM ink_product_engine.ink_s2_spend_grant_v1(v_grant,v_now,v_receipt,v_child.root_id);
      UPDATE ink_product_engine.ink_attack_children_v1 SET parry_attempt_receipt_id=v_receipt,
        reflection_tier=CASE WHEN v_tier='enhanced' THEN 'enhanced' END
        WHERE session_id=p_session AND child_id=v_child_id;
      v_detail := pg_catalog.jsonb_build_object('childId',v_child_id);
      IF v_tier='weakened' THEN
        PERFORM ink_product_engine.ink_s5_parry_block_v1(p_session,v_child,v_now,v_receipt);
        v_code := 'PARRY_ACCEPTED';
        v_detail := v_detail || jsonb_build_object('outcome','blocked','effectiveTier','weakened');
      ELSIF v_session.init_canonical_payload->>'variant'='parry_failure' THEN
        PERFORM ink_product_engine.ink_s2_next_event_v1(p_session,v_member.participant_id);
        v_code := 'PARRY_FAILED';
      ELSE
        v_code := 'PARRY_ACCEPTED';
        v_detail := v_detail || pg_catalog.jsonb_build_object('outcome',
          ink_product_engine.ink_s4_resolve_v1(p_session,v_child_id,v_now,true,v_receipt));
      END IF;
    ELSE
      IF EXISTS (SELECT 1 FROM ink_product_engine.ink_rights_v1 WHERE session_id=p_session
        AND owner_participant_id=v_member.participant_id AND owner_epoch=v_member.owner_epoch
        AND kind='protection' AND closed_at IS NULL AND remaining_charges=1 AND v_now<expires_at) THEN
        v_code := 'UNSUPPORTED_PROTECTION_REPLACEMENT'; EXIT input;
      END IF;
      UPDATE ink_product_engine.ink_rights_v1 SET closed_at=expires_at,close_reason='expired'
        WHERE session_id=p_session AND owner_participant_id=v_member.participant_id
          AND kind='protection' AND closed_at IS NULL AND expires_at<=v_now;
      PERFORM ink_product_engine.ink_s2_spend_grant_v1(v_grant,v_now,v_receipt,NULL);
      INSERT INTO ink_product_engine.ink_rights_v1 (session_id,right_id,owner_participant_id,owner_epoch,kind,
        source_grant_id,right_version,installed_at,expires_at,remaining_charges)
      VALUES (p_session,pg_catalog.gen_random_uuid(),v_member.participant_id,v_member.owner_epoch,'protection',
        v_grant_id,1,v_now,CASE WHEN v_tier='enhanced' THEN 'infinity'::timestamptz
        ELSE v_now+CASE WHEN v_tier='weakened' THEN interval '4 seconds' ELSE interval '8 seconds' END END,1);
      v_code := 'PROTECTION_ACTIVE';
    END IF;
  END input;

  UPDATE ink_product_engine.ink_sessions_v1 SET state_revision=state_revision+1
    WHERE session_id=p_session RETURNING state_revision INTO STRICT v_revision;
  v_response := pg_catalog.jsonb_build_object(
    'ok',v_s4_accepted OR v_code IN ('ATTACK_ACCEPTED','PARRY_ACCEPTED','PARRY_FAILED','PROTECTION_ACTIVE','ADVANCED','RESUMED','MOVED','BOOKMARK_INSTALLED'),
    'code',v_code,'operation',p_operation,'requestId',p_request,'receiptId',v_receipt,
    'authorityReceivedAt',v_now,'stateRevision',v_revision::text) || v_detail;
  PERFORM ink_product_engine.ink_s3_record_v1(p_session,v_receipt,p_scope,p_actor,p_request,p_operation,v_payload,v_now,v_response);
  RETURN v_response;
END;
$function$
$s5_static_definition$;
  EXECUTE $s5_static_definition$CREATE OR REPLACE FUNCTION ink_product_engine.ink_s5_phase1_auto_candidates_v1(p_member ink_product_engine.ink_members_v1, p_parent uuid, p_ordinal integer, p_excluded text[], p_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE item text; target uuid; targets uuid[]; reply jsonb; result jsonb:='[]';
BEGIN
 IF ink_product_engine.ink_s5_phase2_enabled_v1(p_member.session_id)THEN p_excluded:=array_append(p_excluded,'search');END IF;
 FOREACH item IN ARRAY ARRAY['ink','censor','trap','lost_link','parry','shield','correction','bookmark','undo','search','link_index'] LOOP
  IF item=ANY(p_excluded) THEN CONTINUE; END IF;
  IF item IN('ink','censor','trap','lost_link') THEN
   SELECT array_agg(e.participant_id ORDER BY e.participant_id) INTO targets FROM ink_product_engine.ink_members_v1 e
   WHERE e.session_id=p_member.session_id AND e.participant_id<>p_member.participant_id AND e.player_status='playing' AND e.member_role='player';
  ELSE targets:=ARRAY[NULL::uuid]; END IF;
  FOREACH target IN ARRAY coalesce(targets,ARRAY[]::uuid[]) LOOP
   reply:=NULL;
   BEGIN
    reply:=ink_product_engine.ink_s5_phase1_auto_execute_v1(p_member,item,target,p_parent,p_ordinal,p_at);
    RAISE EXCEPTION USING ERRCODE='P1A01',MESSAGE='ROLLBACK_AUTO_ELIGIBILITY_PROBE';
   EXCEPTION WHEN SQLSTATE 'P1A01' THEN NULL;
   END;
   IF reply->>'ok'='true' THEN result:=result||jsonb_build_array(jsonb_build_object('itemId',item,'targetParticipantId',target)); END IF;
  END LOOP;
 END LOOP;
 RETURN result;
END $function$
$s5_static_definition$;
  EXECUTE $s5_static_definition$CREATE OR REPLACE FUNCTION ink_product_engine.ink_s5_enabled_v1(p_session uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT EXISTS (SELECT FROM ink_product.rooms r WHERE r.session_id=p_session
    AND r.binding->>'rulesVersion'='ink-s5-test-v1'
    AND r.binding->>'catalogVersion'='ink-s5-test-v1'
    AND r.binding->>'modePolicyVersion'='wikipedia-s5-test-v1')
$function$
$s5_static_definition$;
  EXECUTE $s5_static_definition$CREATE OR REPLACE FUNCTION ink_product_engine.ink_s5_apply_v1_grant(p_member ink_product_engine.ink_members_v1, p_operation text, p_payload jsonb, p_at timestamp with time zone, p_receipt uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_session uuid := p_member.session_id;
  v_grant ink_product_engine.ink_grants_v1;
  v_target ink_product_engine.ink_members_v1;
  v_base_keys text[] := ARRAY['grantId','expectedInventoryVersion'];
  v_attack boolean := p_operation IN ('lost_link','weakening','thunder');
  v_nav boolean := p_operation IN ('search','link_index','search_execute');
  v_extra boolean := p_operation IN ('search_execute','joker_claim');
  v_tier text;
  v_result jsonb;
BEGIN
 IF ink_product_engine.ink_s5_phase2_enabled_v1(p_member.session_id)AND p_operation IN('search','search_execute')THEN RETURN ink_product_engine.ink_s5_phase2_search_v1(p_member,p_operation,p_payload,p_at,p_receipt);END IF;
  IF NOT ink_product_engine.ink_s5_enabled_v1(v_session) THEN
    RETURN jsonb_build_object('accepted',false,'code','S5_TEST_BINDING_REQUIRED');
  END IF;
  IF NOT v_extra THEN
    IF p_payload - (v_base_keys || CASE
        WHEN p_operation IN ('lost_link','weakening','thunder','thief','cannon') THEN ARRAY['targetParticipantId']
        WHEN p_operation='enhancement' THEN ARRAY['targetGrantIds']
        WHEN v_nav THEN ARRAY['expectedProgressVersion','expectedSnapshotId'] ELSE ARRAY[]::text[] END) <> '{}'::jsonb
      OR jsonb_typeof(p_payload->'grantId') IS DISTINCT FROM 'string'
      OR jsonb_typeof(p_payload->'expectedInventoryVersion') IS DISTINCT FROM 'string'
      OR (p_payload->>'expectedInventoryVersion') !~ '^(0|[1-9][0-9]{0,18})$' THEN
      RETURN jsonb_build_object('accepted',false,'code','INVALID_INPUT');
    END IF;
    IF (p_payload->>'expectedInventoryVersion')::bigint<>p_member.inventory_version THEN
      RETURN jsonb_build_object('accepted',false,'code','STALE_INVENTORY');
    END IF;
    SELECT * INTO v_grant FROM ink_product_engine.ink_grants_v1 g
    WHERE (g.session_id,g.owner_participant_id,g.owner_epoch)=(v_session,p_member.participant_id,p_member.owner_epoch)
      AND g.grant_id=(p_payload->>'grantId')::uuid AND g.consumed_at IS NULL;
    IF NOT FOUND THEN RETURN jsonb_build_object('accepted',false,'code','GRANT_NOT_OWNED'); END IF;
    IF v_grant.item_id<>p_operation THEN RETURN jsonb_build_object('accepted',false,'code','WRONG_ITEM_KIND'); END IF;
    IF p_operation IN ('lost_link','weakening','thunder','thief','cannon') THEN
      IF jsonb_typeof(p_payload->'targetParticipantId') IS DISTINCT FROM 'string' THEN
        RETURN jsonb_build_object('accepted',false,'code','INVALID_INPUT');
      END IF;
      SELECT * INTO v_target FROM ink_product_engine.ink_members_v1 m
      WHERE m.session_id=v_session AND m.participant_id=(p_payload->>'targetParticipantId')::uuid
        AND m.participant_id<>p_member.participant_id AND m.player_status='playing' AND m.member_role='player';
      IF NOT FOUND THEN RETURN jsonb_build_object('accepted',false,'code','TARGET_NOT_AVAILABLE'); END IF;
    END IF;
    v_tier := ink_product_engine.ink_s5_grant_tier_v2(v_session,v_grant.grant_id,v_grant.base_tier);
  END IF;

  IF p_operation='enhancement' THEN
    v_result := ink_product_engine.ink_s5_enhancement_v2(p_member,v_grant.grant_id,p_payload,v_tier,p_at,p_receipt);
  ELSIF v_attack THEN
    v_result := ink_product_engine.ink_s5_attack_v1(v_session,p_member,v_target,p_operation,p_payload,p_at,p_receipt,v_tier,false);
    IF v_result->>'accepted' IS DISTINCT FROM 'true' THEN RETURN v_result; END IF;
    -- The grant debit can reference a root, so create a validated attack root first.
    v_result := ink_product_engine.ink_s5_attack_v1(v_session,p_member,v_target,p_operation,p_payload,p_at,p_receipt,v_tier,true);
  ELSIF v_nav THEN
    v_result := ink_product_engine.ink_s5_navigation_v1(v_session,p_member,v_target,p_operation,p_payload,p_at,p_receipt,v_tier,false);
  ELSE
    v_result := ink_product_engine.ink_s5_joker_v1(v_session,p_member,v_target,p_operation,p_payload,p_at,p_receipt,v_tier,false);
  END IF;
  IF v_result->>'accepted' IS DISTINCT FROM 'true' THEN RETURN v_result; END IF;
  IF NOT v_extra THEN
    PERFORM ink_product_engine.ink_s2_spend_grant_v1(v_grant,p_at,p_receipt,(v_result->>'rootId')::uuid);
  END IF;
  IF v_nav THEN
    v_result := ink_product_engine.ink_s5_navigation_v1(v_session,p_member,v_target,p_operation,p_payload,p_at,p_receipt,v_tier,true);
  ELSIF NOT v_attack AND p_operation<>'enhancement' THEN
    v_result := ink_product_engine.ink_s5_joker_v1(v_session,p_member,v_target,p_operation,p_payload,p_at,p_receipt,v_tier,true);
  END IF;
  IF v_result->>'accepted' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'S5 apply diverged from admission'; END IF;
  RETURN v_result || jsonb_build_object('tier',v_tier,'s5TestOnly',true);
END;
$function$
$s5_static_definition$;
  EXECUTE $s5_static_definition$CREATE OR REPLACE FUNCTION ink_product_engine.ink_s4_dispatch_v1_grant(p_session uuid, p_request uuid, p_binding jsonb, p_scope text, p_actor uuid, p_operation text, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_session ink_product_engine.ink_sessions_v1%ROWTYPE;
  v_member ink_product_engine.ink_members_v1%ROWTYPE;
  v_previous ink_product_engine.ink_receipts_v1%ROWTYPE;
  v_grant ink_product_engine.ink_grants_v1%ROWTYPE;
  v_child ink_product_engine.ink_attack_children_v1%ROWTYPE;
  v_payload jsonb;
  v_receipt uuid := p_request;
  v_now timestamptz;
  v_due_at timestamptz;
  v_item text;
  v_grant_id uuid;
  v_child_id uuid;
  v_targets uuid[];
  v_target uuid;
  v_target_epoch bigint;
  v_expected_inventory bigint;
  v_root uuid;
  v_enhancement uuid;
  v_weakening uuid;
  v_tier text;
  v_code text;
  v_s4_accepted boolean := false;
  v_trap text;
  v_detail jsonb := '{}'::jsonb;
  v_children jsonb := '[]'::jsonb;
  v_response jsonb;
  v_due record;
  v_closed_count integer := 0;
  v_revision bigint;
  v_supply_count integer := 0;
  v_progress bigint;
  v_requested_right uuid;
  v_due_at_input boolean;
  v_after_expiry boolean;
  v_prior_action text;
  v_order_code text;
BEGIN
  IF p_session IS NULL OR p_request IS NULL OR p_actor IS NULL
      OR p_scope IS NULL OR p_scope NOT IN ('player','worker') THEN
    RETURN pg_catalog.jsonb_build_object('ok',false,'code','SESSION_NOT_AVAILABLE');
  END IF;
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RETURN pg_catalog.jsonb_build_object('ok',false,'code','UNSUPPORTED_ISOLATION');
  END IF;

  SELECT s.* INTO v_session FROM ink_product_engine.ink_sessions_v1 s
    WHERE s.session_id=p_session AND ink_product_engine.ink_s4_matches_v1(s)
      AND (p_scope='worker' OR EXISTS (
        SELECT 1 FROM ink_product_engine.ink_members_v1 m WHERE m.session_id=s.session_id
          AND m.user_id=p_actor AND m.member_role='player'))
    FOR UPDATE OF s;
  IF NOT FOUND THEN RETURN pg_catalog.jsonb_build_object('ok',false,'code','SESSION_NOT_AVAILABLE'); END IF;
  v_now := ink_product.dispatch_now_v1(p_session);
  IF p_binding IS DISTINCT FROM ink_product_engine.ink_s4_client_binding_v1() THEN
    RETURN pg_catalog.jsonb_build_object('ok',false,'code','BINDING_MISMATCH');
  END IF;
  IF p_operation IS NULL OR pg_catalog.btrim(p_operation)='' OR pg_catalog.length(p_operation)>32 OR p_payload IS NULL
      OR pg_catalog.octet_length(p_payload::text)>8192 THEN
    RETURN pg_catalog.jsonb_build_object('ok',false,'code','INVALID_INPUT');
  END IF;

  v_payload := pg_catalog.jsonb_build_object('operation',p_operation,'payload',p_payload);
  SELECT * INTO v_previous FROM ink_product_engine.ink_receipts_v1
    WHERE session_id=p_session AND principal_scope=p_scope AND principal_id=p_actor AND request_id=p_request;
  IF FOUND THEN
    IF v_previous.canonical_payload IS DISTINCT FROM v_payload
      OR v_previous.payload_fingerprint IS DISTINCT FROM pg_catalog.sha256(pg_catalog.convert_to(v_payload::text,'UTF8'))
      OR v_previous.binding_digest IS DISTINCT FROM v_session.policy_digest THEN
      RETURN pg_catalog.jsonb_build_object('ok',false,'code','REQUEST_PAYLOAD_CONFLICT');
    END IF;
    RETURN v_previous.private_response;
  END IF;
  IF NOT pg_catalog.isfinite(v_now) OR EXISTS (
    SELECT 1 FROM ink_product_engine.ink_receipts_v1 WHERE session_id=p_session AND authority_received_at>v_now
  ) THEN
    -- Keep the strict server decision. LOG survives transaction rollback.
    -- Never emit actor credentials, request payloads, or article titles.
    RAISE LOG 'S5_AUTHORITY_TIME_REGRESSION fn=% session=% request=% scope=% txid=% pid=% dispatch_at=% last_receipt_at=% wall_at=% statement_at=%',
      'ink_s4_dispatch_v1_grant', p_session, p_request, p_scope,
      pg_catalog.txid_current_if_assigned(), pg_catalog.pg_backend_pid(), v_now,
      (SELECT max(r.authority_received_at) FROM ink_product_engine.ink_receipts_v1 r WHERE r.session_id=p_session),
      pg_catalog.clock_timestamp(), pg_catalog.statement_timestamp();
    RETURN pg_catalog.jsonb_build_object('ok',false,'code','AUTHORITY_TIME_REGRESSION');
  END IF;

  IF (p_scope='player' AND p_operation NOT IN ('attack','parry','protect','resume','normal_link','bookmark_install','bookmark_return','censor','correction','undo','trap_options','trap_install','lost_link','search','link_index','enhancement','weakening','thunder','thief','roulette','cannon','search_execute','joker_claim','reward_claim','reward_discard'))
      OR (p_scope='worker' AND (p_operation<>'advance' OR p_payload<>'{}'::jsonb)) THEN
    RETURN pg_catalog.jsonb_build_object('ok',false,'code','UNSUPPORTED_OPERATION');
  END IF;

  IF p_operation='resume' AND p_payload IS DISTINCT FROM '{}'::jsonb THEN
    RETURN pg_catalog.jsonb_build_object('ok',false,'code','INVALID_INPUT');
  END IF;

  -- Use due_at for logical resolution even if the worker wakes late. Root order is immutable.
  FOR v_due IN
    SELECT c.child_id,r.due_at FROM ink_product_engine.ink_attack_children_v1 c
      JOIN ink_product_engine.ink_attack_roots_v1 r USING (session_id,root_id)
    WHERE c.session_id=p_session AND c.state='pending' AND r.due_at<=v_now
    ORDER BY r.due_at,r.acceptance_seq,c.target_participant_id
  LOOP
    PERFORM ink_product_engine.ink_s4_resolve_v1(p_session,v_due.child_id,v_due.due_at,false,v_receipt);
    v_closed_count := v_closed_count+1;
  END LOOP;

  PERFORM ink_product_engine.ink_s4_expire_traps_v1(p_session,v_now,v_receipt);

  -- Record the authenticated caller's presence only after identity, replay and due settlement.
  IF v_session.lifecycle_state='playing' THEN
    IF p_scope='player' THEN
      INSERT INTO ink_product_engine.ink_s3_presence_v1(session_id,participant_id,owner_epoch,observed_at)
      SELECT session_id,participant_id,owner_epoch,v_now FROM ink_product_engine.ink_members_v1
        WHERE session_id=p_session AND user_id=p_actor AND member_role='player' AND player_status='playing'
      ON CONFLICT (session_id,participant_id,owner_epoch) DO UPDATE SET observed_at=EXCLUDED.observed_at;
    END IF;
    v_supply_count := ink_product_engine.ink_s3_tick_v1(p_session,v_now,v_receipt,false);
  END IF;

  <<input>>
  BEGIN
    IF p_scope='worker' THEN
      v_code := 'ADVANCED';
      v_detail := pg_catalog.jsonb_build_object('settledCount',v_closed_count,'supplyDecisions',v_supply_count);
      EXIT input;
    END IF;
    SELECT * INTO STRICT v_member FROM ink_product_engine.ink_members_v1
      WHERE session_id=p_session AND user_id=p_actor AND member_role='player';
    IF pg_catalog.jsonb_typeof(p_payload) IS DISTINCT FROM 'object' THEN
      v_code := 'INVALID_INPUT'; EXIT input;
    END IF;

    -- P6 adds only the verified supply boundary to the existing post-expiry allowance.
    SELECT EXISTS (SELECT 1 FROM ink_product_engine.ink_attack_children_v1 c
      JOIN ink_product_engine.ink_attack_roots_v1 r USING(session_id,root_id)
      WHERE c.session_id=p_session AND r.due_at=v_now AND c.resolved_logical_at=v_now) INTO v_due_at_input;
    v_after_expiry := p_operation IN ('parry','protect') OR (
      p_operation IN ('attack','bookmark_install','bookmark_return') AND EXISTS (
        SELECT 1 FROM ink_product_engine.ink_supply_rounds_v1 d WHERE d.session_id=p_session
          AND d.selected_round>0 AND d.logical_due_at=v_now AND d.decision_at=v_now
      ));
    SELECT operation INTO v_prior_action FROM ink_product_engine.ink_receipts_v1
      WHERE session_id=p_session AND principal_scope='player' AND authority_received_at=v_now
        AND outcome_code IN ('ATTACK_ACCEPTED','PARRY_ACCEPTED','PARRY_FAILED','PROTECTION_ACTIVE',
          'PARRY_CLOSED','MOVED','BOOKMARK_INSTALLED','CORRECTION_APPLIED','TRAP_INSTALLED','TRAP_STOPPED')
      ORDER BY committed_at DESC,receipt_id DESC LIMIT 1;
    IF v_prior_action IS NOT NULL AND NOT (v_prior_action IN ('attack','censor') AND p_operation IN ('attack','censor'))
        AND NOT (v_due_at_input AND v_after_expiry) THEN
      v_order_code := 'UNSUPPORTED_SAME_TIMESTAMP_ORDER';
    ELSIF v_due_at_input AND NOT v_after_expiry THEN
      v_order_code := 'UNSUPPORTED_SAME_TIME_NEW_ACTION';
    END IF;

    IF p_operation NOT IN ('correction','resume') AND EXISTS (
      SELECT 1 FROM ink_product_engine.ink_s4_effects_v1 WHERE session_id=p_session AND participant_id=v_member.participant_id
      AND owner_epoch=v_member.owner_epoch AND kind='stun' AND closed_at IS NULL AND starts_at<=v_now AND v_now<expires_at
      AND (progress_version IS NULL OR (progress_version,page_id,revision_id)=
        (v_member.progress_version,v_member.current_page_id,v_member.current_revision_id))
    ) THEN v_code := 'STUNNED'; EXIT input; END IF;
    IF p_operation NOT IN ('normal_link','correction','resume','trap_options')
      AND ink_product_engine.ink_s5_enabled_v1(p_session) AND ink_product_engine.ink_s5_is_sealed_v1(v_member,v_now)
    THEN v_code := 'ITEM_SEALED'; EXIT input; END IF;
    IF p_operation IN('reward_claim','reward_discard')AND ink_product_engine.ink_s5_phase2_enabled_v1(p_session)THEN
      v_detail:=ink_product_engine.ink_s5_phase2_reward_v1(v_member,p_operation,p_payload,v_now,v_receipt);
      v_s4_accepted:=(v_detail->>'accepted')::boolean;v_code:=v_detail->>'code';v_detail:=v_detail-ARRAY['accepted','code'];EXIT input;END IF;
    IF p_operation IN ('lost_link','search','link_index','enhancement','weakening','thunder','thief','roulette','cannon','search_execute','joker_claim') THEN
      IF v_session.lifecycle_state<>'playing' OR v_member.player_status<>'playing' THEN v_code := 'PARTICIPANT_READ_ONLY'; EXIT input; END IF;
      IF v_order_code IS NOT NULL THEN v_code := v_order_code; EXIT input; END IF;
      BEGIN
        v_detail := ink_product_engine.ink_s5_apply_v1(v_member,p_operation,p_payload,v_now,v_receipt);
      EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
        v_code := 'INVALID_INPUT'; EXIT input;
      END;
      v_s4_accepted := (v_detail->>'accepted')::boolean;
      v_code := v_detail->>'code'; v_detail := v_detail-ARRAY['accepted','code']; EXIT input;
    END IF;
    IF p_operation IN ('censor','correction','undo','trap_options','trap_install','bookmark_install') THEN
      IF v_session.lifecycle_state<>'playing' OR v_member.player_status<>'playing' THEN v_code := 'PARTICIPANT_READ_ONLY'; EXIT input; END IF;
      IF v_order_code IS NOT NULL THEN v_code := v_order_code; EXIT input; END IF;
      BEGIN
        v_detail := ink_product_engine.ink_s4_apply_v1(p_session,v_member,p_operation,p_payload,v_now,v_receipt);
      EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
        v_code := 'INVALID_INPUT'; EXIT input;
      END;
      v_s4_accepted := coalesce((v_detail->>'accepted')::boolean,false);
      v_code := v_detail->>'code'; v_detail := v_detail-ARRAY['accepted','code']; EXIT input;
    END IF;
    IF p_operation IN ('resume','normal_link','bookmark_return') THEN
      IF v_session.lifecycle_state<>'playing' OR v_member.player_status<>'playing' THEN
        v_code := 'PARTICIPANT_READ_ONLY'; EXIT input;
      END IF;
      IF p_operation='resume' THEN
        v_code := 'RESUMED';
        EXIT input;
      END IF;
      IF v_order_code IS NOT NULL THEN v_code := v_order_code; EXIT input; END IF;

      -- A move names a candidate only. The authoritative current page and revision remain on the member row.
      IF pg_catalog.jsonb_typeof(p_payload->'expectedProgressVersion') IS DISTINCT FROM 'string'
        OR (p_payload->>'expectedProgressVersion') !~ '^(0|[1-9][0-9]{0,18})$' THEN
        v_code := 'INVALID_INPUT'; EXIT input;
      END IF;
      BEGIN
        v_progress := (p_payload->>'expectedProgressVersion')::bigint;
        IF p_operation='normal_link' THEN
          IF p_payload-ARRAY['expectedProgressVersion','expectedPageId','expectedRevisionId','targetPageId']<>'{}'::jsonb
            OR pg_catalog.jsonb_typeof(p_payload->'expectedPageId') IS DISTINCT FROM 'string'
            OR pg_catalog.jsonb_typeof(p_payload->'expectedRevisionId') IS DISTINCT FROM 'string'
            OR pg_catalog.jsonb_typeof(p_payload->'targetPageId') IS DISTINCT FROM 'string' THEN
            v_code := 'INVALID_INPUT'; EXIT input;
          END IF;
          IF (p_payload->>'expectedPageId',p_payload->>'expectedRevisionId') IS DISTINCT FROM
             (v_member.current_page_id,v_member.current_revision_id) THEN
            v_code := 'STALE_DOCUMENT'; EXIT input;
          END IF;
          IF v_progress IS DISTINCT FROM v_member.progress_version THEN v_code := 'STALE_PROGRESS'; EXIT input; END IF;
          IF ((p_payload->>'targetPageId') IN (SELECT ink_product.course_exits(p_session,v_member.current_page_id,v_member.current_revision_id))) IS TRUE THEN
            IF ink_product_engine.ink_s5_trap_sealed_v1(p_session,v_member,p_payload->>'targetPageId',v_now) THEN
              v_code := 'TRAP_SEALED_LINK'; EXIT input;
            END IF;
            IF ink_product_engine.ink_s4_censored_v1(p_session,v_member,p_payload->>'targetPageId',v_now) THEN
              v_code := 'CENSORED_LINK'; EXIT input;
            END IF;
            v_trap := ink_product_engine.ink_s4_trap_hit_v1(p_session,v_member,p_payload->>'targetPageId',v_now,v_receipt);
            IF v_trap='sealed' THEN
              SELECT jsonb_build_object('trapOutcome','sealed','sealEffectId',e.effect_id) INTO STRICT v_detail
              FROM ink_product_engine.ink_s4_effects_v1 e
              WHERE e.session_id=p_session AND e.kind='trap_seal' AND e.opened_receipt_id=v_receipt;
              v_code := 'TRAP_STOPPED'; EXIT input;
            END IF;
            IF v_trap='stopped' THEN v_code := 'TRAP_STOPPED'; EXIT input; END IF;
          END IF;
          v_detail := ink_product_engine.ink_s3_move_v1(p_session,'normal_link',p_payload->>'targetPageId',NULL,
            v_progress,v_now,v_receipt);
          IF v_trap IN ('blocked','arrival') THEN
            IF v_detail->>'code'<>'MOVED' THEN RAISE EXCEPTION 'S4 trap movement must roll back'; END IF;
            v_detail := v_detail || jsonb_build_object('trapOutcome',v_trap);
            IF v_trap='arrival' THEN
              v_detail := v_detail || jsonb_build_object('stunEventSeq',ink_product_engine.ink_s4_trap_arrival_v1(p_session,v_member,v_now,v_receipt)::text);
            END IF;
          END IF;
        ELSIF p_operation='bookmark_return' THEN
          IF p_payload-ARRAY['expectedProgressVersion','rightId']<>'{}'::jsonb
            OR pg_catalog.jsonb_typeof(p_payload->'rightId') IS DISTINCT FROM 'string' THEN
            v_code := 'INVALID_INPUT'; EXIT input;
          END IF;
          v_requested_right := (p_payload->>'rightId')::uuid;
          v_detail := ink_product_engine.ink_s3_move_v1(p_session,'bookmark_return',NULL,v_requested_right,
            v_progress,v_now,v_receipt);
        END IF;
      EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
        v_code := 'INVALID_INPUT'; EXIT input;
      END;
      v_code := v_detail->>'code';
      v_detail := v_detail-'code';
      EXIT input;
    END IF;

    -- Version-scoped combat admission mirrors S2 and shares settlement and debit helpers.
    IF pg_catalog.jsonb_typeof(p_payload) IS DISTINCT FROM 'object'
       OR pg_catalog.jsonb_typeof(p_payload->'grantId') IS DISTINCT FROM 'string' THEN
      v_code := 'INVALID_INPUT'; EXIT input;
    END IF;
    BEGIN
      v_grant_id := (p_payload->>'grantId')::uuid;
      IF p_operation='parry' THEN
        IF p_payload - ARRAY['grantId','childId'] <> '{}'::jsonb
            OR pg_catalog.jsonb_typeof(p_payload->'childId') IS DISTINCT FROM 'string' THEN
          v_code := 'INVALID_INPUT'; EXIT input;
        END IF;
        v_child_id := (p_payload->>'childId')::uuid;
      ELSE
        IF pg_catalog.jsonb_typeof(p_payload->'expectedInventoryVersion') IS DISTINCT FROM 'string'
            OR (p_payload->>'expectedInventoryVersion') !~ '^(0|[1-9][0-9]{0,18})$' THEN
          v_code := 'INVALID_INPUT'; EXIT input;
        END IF;
        v_expected_inventory := (p_payload->>'expectedInventoryVersion')::bigint;
        IF p_operation='attack' THEN
          IF p_payload - ARRAY['grantId','expectedInventoryVersion','targetParticipantIds'] <> '{}'::jsonb
              OR pg_catalog.jsonb_typeof(p_payload->'targetParticipantIds') IS DISTINCT FROM 'array' THEN
            v_code := 'INVALID_INPUT'; EXIT input;
          END IF;
          IF pg_catalog.jsonb_array_length(p_payload->'targetParticipantIds') NOT BETWEEN 1 AND 2
             OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(p_payload->'targetParticipantIds') AS e(value)
                         WHERE pg_catalog.jsonb_typeof(e.value) <> 'string') THEN
            v_code := 'INVALID_TARGETS'; EXIT input;
          END IF;
          SELECT pg_catalog.array_agg(value::uuid ORDER BY position) INTO v_targets
            FROM pg_catalog.jsonb_array_elements_text(p_payload->'targetParticipantIds') WITH ORDINALITY AS e(value,position);
        ELSIF p_payload - ARRAY['grantId','expectedInventoryVersion'] <> '{}'::jsonb THEN
          v_code := 'INVALID_INPUT'; EXIT input;
        END IF;
      END IF;
    EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
      v_code := 'INVALID_INPUT'; EXIT input;
    END;

    IF p_operation='parry' THEN
      SELECT c.* INTO v_child FROM ink_product_engine.ink_attack_children_v1 c
        WHERE c.session_id=p_session AND c.child_id=v_child_id
          AND c.target_participant_id=v_member.participant_id AND c.target_epoch=v_member.owner_epoch;
      IF NOT FOUND THEN v_code := 'WARNING_NOT_OWNED'; EXIT input; END IF;
      IF v_child.state<>'pending' THEN v_code := 'PARRY_CLOSED'; EXIT input; END IF;
      IF v_child.parry_attempt_receipt_id IS NOT NULL THEN v_code := 'PARRY_ALREADY_ATTEMPTED'; EXIT input; END IF;
    END IF;
    IF v_session.lifecycle_state<>'playing' OR v_member.player_status<>'playing' THEN
      v_code := 'PARTICIPANT_READ_ONLY'; EXIT input;
    END IF;

    IF v_order_code IS NOT NULL THEN v_code := v_order_code; EXIT input; END IF;

    IF p_operation<>'parry' AND v_member.inventory_version<>v_expected_inventory THEN
      v_code := 'STALE_INVENTORY'; EXIT input;
    END IF;
    v_item := CASE p_operation WHEN 'attack' THEN 'ink' WHEN 'parry' THEN 'parry' ELSE 'shield' END;
    SELECT * INTO v_grant FROM ink_product_engine.ink_grants_v1
      WHERE session_id=p_session AND grant_id=v_grant_id AND owner_participant_id=v_member.participant_id
        AND owner_epoch=v_member.owner_epoch AND consumed_at IS NULL;
    IF NOT FOUND THEN v_code := 'GRANT_NOT_OWNED'; EXIT input; END IF;
    IF v_grant.item_id<>v_item THEN v_code := 'WRONG_ITEM_KIND'; EXIT input; END IF;

    IF p_operation IN ('parry','protect') AND ink_product_engine.ink_s5_enabled_v1(p_session) THEN
      v_tier := ink_product_engine.ink_s5_grant_tier_v2(p_session,v_grant.grant_id,v_grant.base_tier);
      IF p_operation='parry' AND v_tier='enhanced' AND NOT EXISTS (
        SELECT FROM ink_product_engine.ink_attack_roots_v1 root
        JOIN ink_product_engine.ink_grants_v1 g USING(session_id,grant_id)
        WHERE (root.session_id,root.root_id)=(p_session,v_child.root_id) AND g.item_id IN ('ink','censor','thunder')
      ) THEN v_code := 'S5_REFLECTION_TIER_UNAVAILABLE'; EXIT input; END IF;
    END IF;
    IF p_operation='attack' THEN
      IF (SELECT count(DISTINCT target) FROM pg_catalog.unnest(v_targets) AS a(target)) <> pg_catalog.cardinality(v_targets)
         OR v_member.participant_id=ANY(v_targets)
         OR (SELECT count(*) FROM ink_product_engine.ink_members_v1 WHERE session_id=p_session
             AND participant_id=ANY(v_targets) AND member_role='player' AND player_status='playing') <> pg_catalog.cardinality(v_targets) THEN
        v_code := 'INVALID_TARGETS'; EXIT input;
      END IF;

      SELECT right_id INTO v_enhancement FROM ink_product_engine.ink_rights_v1
        WHERE session_id=p_session AND owner_participant_id=v_member.participant_id AND owner_epoch=v_member.owner_epoch
          AND kind='enhancement' AND closed_at IS NULL AND installed_at<=v_now AND remaining_charges=1;
      SELECT right_id INTO v_weakening FROM ink_product_engine.ink_rights_v1
        WHERE session_id=p_session AND owner_participant_id=v_member.participant_id AND owner_epoch=v_member.owner_epoch
          AND kind='weakening' AND closed_at IS NULL AND installed_at<=v_now AND remaining_charges=1;
      v_tier := CASE WHEN v_enhancement IS NOT NULL AND v_weakening IS NULL THEN 'enhanced'
                     WHEN v_weakening IS NOT NULL AND v_enhancement IS NULL THEN 'weakened'
                     ELSE v_grant.base_tier END;
      IF ink_product_engine.ink_s5_enabled_v1(p_session) THEN
        v_tier := ink_product_engine.ink_s5_grant_tier_v2(p_session,v_grant.grant_id,v_tier);
      END IF;
      v_root := pg_catalog.gen_random_uuid();
      v_due_at := v_now+ink_product_engine.ink_s5_warning_window_v1(p_session);
      INSERT INTO ink_product_engine.ink_attack_roots_v1 (
        session_id,root_id,source_participant_id,source_epoch,grant_id,acceptance_seq,
        accepted_at,due_at,base_tier,effective_tier,acceptance_receipt_id
      ) VALUES (p_session,v_root,v_member.participant_id,v_member.owner_epoch,v_grant_id,
        v_session.next_acceptance_seq,v_now,v_due_at,v_grant.base_tier,v_tier,v_receipt);
      UPDATE ink_product_engine.ink_sessions_v1 SET next_acceptance_seq=next_acceptance_seq+1 WHERE session_id=p_session;
      PERFORM ink_product_engine.ink_s2_spend_grant_v1(v_grant,v_now,v_receipt,v_root);
      IF v_enhancement IS NOT NULL THEN
        PERFORM ink_product_engine.ink_s2_spend_right_v1(p_session,v_enhancement,v_now,v_receipt,v_root);
      END IF;
      IF v_weakening IS NOT NULL THEN
        PERFORM ink_product_engine.ink_s2_spend_right_v1(p_session,v_weakening,v_now,v_receipt,v_root);
      END IF;
      FOREACH v_target IN ARRAY v_targets LOOP
        SELECT owner_epoch INTO STRICT v_target_epoch FROM ink_product_engine.ink_members_v1
          WHERE session_id=p_session AND participant_id=v_target;
        v_child_id := pg_catalog.gen_random_uuid();
        INSERT INTO ink_product_engine.ink_attack_children_v1
          (session_id,child_id,root_id,target_participant_id,target_epoch,state,warning_event_seq)
        VALUES (p_session,v_child_id,v_root,v_target,v_target_epoch,'pending',
          ink_product_engine.ink_s2_next_event_v1(p_session,v_target));
        v_children := v_children || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
          'childId',v_child_id,'targetParticipantId',v_target));
      END LOOP;
      v_code := 'ATTACK_ACCEPTED';
      v_detail := pg_catalog.jsonb_build_object('rootId',v_root,'children',v_children,'dueAt',v_due_at,
        'acceptanceSeq',v_session.next_acceptance_seq::text,'tier',v_tier);
    ELSIF p_operation='parry' THEN
      PERFORM ink_product_engine.ink_s2_spend_grant_v1(v_grant,v_now,v_receipt,v_child.root_id);
      UPDATE ink_product_engine.ink_attack_children_v1 SET parry_attempt_receipt_id=v_receipt,
        reflection_tier=CASE WHEN v_tier='enhanced' THEN 'enhanced' END
        WHERE session_id=p_session AND child_id=v_child_id;
      v_detail := pg_catalog.jsonb_build_object('childId',v_child_id);
      IF v_tier='weakened' THEN
        PERFORM ink_product_engine.ink_s5_parry_block_v1(p_session,v_child,v_now,v_receipt);
        v_code := 'PARRY_ACCEPTED';
        v_detail := v_detail || jsonb_build_object('outcome','blocked','effectiveTier','weakened');
      ELSIF v_session.init_canonical_payload->>'variant'='parry_failure' THEN
        PERFORM ink_product_engine.ink_s2_next_event_v1(p_session,v_member.participant_id);
        v_code := 'PARRY_FAILED';
      ELSE
        v_code := 'PARRY_ACCEPTED';
        v_detail := v_detail || pg_catalog.jsonb_build_object('outcome',
          ink_product_engine.ink_s4_resolve_v1(p_session,v_child_id,v_now,true,v_receipt));
      END IF;
    ELSE
      IF EXISTS (SELECT 1 FROM ink_product_engine.ink_rights_v1 WHERE session_id=p_session
        AND owner_participant_id=v_member.participant_id AND owner_epoch=v_member.owner_epoch
        AND kind='protection' AND closed_at IS NULL AND remaining_charges=1 AND v_now<expires_at) THEN
        v_code := 'UNSUPPORTED_PROTECTION_REPLACEMENT'; EXIT input;
      END IF;
      UPDATE ink_product_engine.ink_rights_v1 SET closed_at=expires_at,close_reason='expired'
        WHERE session_id=p_session AND owner_participant_id=v_member.participant_id
          AND kind='protection' AND closed_at IS NULL AND expires_at<=v_now;
      PERFORM ink_product_engine.ink_s2_spend_grant_v1(v_grant,v_now,v_receipt,NULL);
      INSERT INTO ink_product_engine.ink_rights_v1 (session_id,right_id,owner_participant_id,owner_epoch,kind,
        source_grant_id,right_version,installed_at,expires_at,remaining_charges)
      VALUES (p_session,pg_catalog.gen_random_uuid(),v_member.participant_id,v_member.owner_epoch,'protection',
        v_grant_id,1,v_now,CASE WHEN v_tier='enhanced' THEN 'infinity'::timestamptz
        ELSE v_now+CASE WHEN v_tier='weakened' THEN interval '4 seconds' ELSE interval '8 seconds' END END,1);
      v_code := 'PROTECTION_ACTIVE';
    END IF;
  END input;

  UPDATE ink_product_engine.ink_sessions_v1 SET state_revision=state_revision+1
    WHERE session_id=p_session RETURNING state_revision INTO STRICT v_revision;
  v_response := pg_catalog.jsonb_build_object(
    'ok',v_s4_accepted OR v_code IN ('ATTACK_ACCEPTED','PARRY_ACCEPTED','PARRY_FAILED','PROTECTION_ACTIVE','ADVANCED','RESUMED','MOVED','BOOKMARK_INSTALLED'),
    'code',v_code,'operation',p_operation,'requestId',p_request,'receiptId',v_receipt,
    'authorityReceivedAt',v_now,'stateRevision',v_revision::text) || v_detail;
  PERFORM ink_product_engine.ink_s3_record_v1(p_session,v_receipt,p_scope,p_actor,p_request,p_operation,v_payload,v_now,v_response);
  RETURN v_response;
END;
$function$
$s5_static_definition$;
  EXECUTE 'DROP FUNCTION ink_product_engine.s5_ci_auto_readonly_v1(ink_product_engine.ink_members_v1,uuid,integer,text[],timestamptz)';
  EXECUTE 'DROP FUNCTION ink_product_engine.s5_ci_dispatch_core_v1(boolean,timestamptz,uuid,uuid,jsonb,text,uuid,text,jsonb)';
  EXECUTE 'DROP FUNCTION ink_product_engine.s5_ci_roulette_apply_once_v1(uuid,ink_product_engine.ink_members_v1,jsonb,timestamptz,uuid,text)';
  EXECUTE 'DROP FUNCTION ink_product_engine.s5_ci_first_trap_option_v1(uuid,ink_product_engine.ink_members_v1,uuid,uuid,timestamptz)';
  -- S5_RELEASE_OWNER_RESET: local rehearsal fault-injection anchor only.
  PERFORM set_config('role',v_initial_role,true);
  IF current_user<>'postgres' OR current_setting('role') IS DISTINCT FROM v_initial_role
  THEN RAISE EXCEPTION 'S5_RELEASE_RESET_FAILED'; END IF;
  REVOKE CREATE ON SCHEMA public FROM ink_product_owner;
  REVOKE ink_product_owner FROM postgres GRANTED BY postgres;
  IF (SELECT jsonb_agg(to_jsonb(m) ORDER BY m.oid) FROM pg_auth_members m) IS DISTINCT FROM v_initial_memberships
     OR (SELECT jsonb_agg(to_jsonb(n) ORDER BY n.oid) FROM pg_namespace n WHERE nspname IN ('public','ink_product','ink_product_engine','ink_product_events')) IS DISTINCT FROM v_initial_schemas
     OR (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.oid) FROM pg_roles r) IS DISTINCT FROM v_initial_roles
     OR pg_has_role('postgres','ink_product_owner','USAGE')
     OR pg_has_role('postgres','ink_product_owner','SET')
     OR has_schema_privilege('ink_product_owner','public','CREATE')
  THEN RAISE EXCEPTION 'S5_RELEASE_CAPABILITIES_NOT_RESTORED'; END IF;

  FOR v_expected IN SELECT value FROM jsonb_array_elements('[{"signature":"ink_product_engine.get_group_item_s4_state_v1(uuid,jsonb,bigint)","sha256":"4bb97eb832bca7e9bbbe969e8755253abe81d5a4db8685946508927d54de5f47","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid, p_binding jsonb, p_since bigint","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":true,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\"","row_security=on","TimeZone=UTC"],"argNames":["p_session","p_binding","p_since"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s2_next_event_v1(uuid,uuid)","sha256":"01a99d1a7122a3e26803100af7924e90a5324182d21504898945d58ad7dff8aa","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid, p_participant uuid","result":"bigint","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_participant"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s2_spend_grant_v1(ink_product_engine.ink_grants_v1,timestamptz,uuid,uuid)","sha256":"d4147e6bdc3fc446e4c7352314cc5cad2955fa3930ca7beeb54087f6606193d8","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_grant ink_product_engine.ink_grants_v1, p_at timestamp with time zone, p_receipt uuid, p_root uuid","result":"void","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_grant","p_at","p_receipt","p_root"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s3_assert_supply_v1(uuid,timestamptz,timestamptz)","sha256":"83ed0ce9fc2355fa0d3c99713cd4f5ebe6eb61cd250a691daed8383f2790e1d8","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid, p_started timestamp with time zone, p_at timestamp with time zone","result":"void","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_started","p_at"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s3_binding_v1()","sha256":"ca0d51545b24c3e3143603f2c222fc80e35f1a08fdde5c612cc26cea01ba0758","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"i","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":null,"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s3_lock_v1(uuid,timestamptz)","sha256":"f459fe287b16154704731c0bda047ca7dc3ddea32c6d6b290c91ff7e0fd9ef62","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid, p_authority_at timestamp with time zone","result":"ink_product_engine.ink_sessions_v1","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_authority_at"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s3_record_v1(uuid,uuid,text,uuid,uuid,text,jsonb,timestamptz,jsonb)","sha256":"0bde6012e33a284f243b95e78a6aa2af6240a51819ed9c4bf9e89cea1a0c4c77","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid, p_receipt uuid, p_scope text, p_actor uuid, p_request uuid, p_operation text, p_payload jsonb, p_at timestamp with time zone, p_reply jsonb","result":"void","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_receipt","p_scope","p_actor","p_request","p_operation","p_payload","p_at","p_reply"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s3_tick_v1(uuid,timestamptz,uuid,boolean)","sha256":"7fdcdc8450fb3b204a8e30151bbd5c6df2d77542c33df9645abec16d01ae20b8","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid, p_at timestamp with time zone, p_receipt uuid, p_initial boolean","result":"integer","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_at","p_receipt","p_initial"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s4_apply_v1_grant(uuid,ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid)","sha256":"8e7d49a8ce7f59ea7e5ea480a3b212b390c479727757e1c6a921846ac48e4ab9","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid, p_member ink_product_engine.ink_members_v1, p_operation text, p_payload jsonb, p_at timestamp with time zone, p_receipt uuid","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_member","p_operation","p_payload","p_at","p_receipt"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s4_apply_v1(uuid,ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid)","sha256":"c011a9089b37df55eacf4bafe46ed0ddea35bfe31dc7a9abbaea6c1f4bbcfc2f","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid, p_member ink_product_engine.ink_members_v1, p_operation text, p_payload jsonb, p_at timestamp with time zone, p_receipt uuid","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_member","p_operation","p_payload","p_at","p_receipt"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s4_attack_defense_v1(uuid,ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid,text)","sha256":"a7961336bc5cefb4c36978f5cb180dd175fff6fb6576c9858ffd0fca7431eb9d","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid, p_member ink_product_engine.ink_members_v1, p_operation text, p_payload jsonb, p_at timestamp with time zone, p_receipt uuid, p_tier text","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_member","p_operation","p_payload","p_at","p_receipt","p_tier"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s4_censored_v1(uuid,ink_product_engine.ink_members_v1,text,timestamptz)","sha256":"006d8a4acd4169fd51a65f5e945a0129b71704b2793efca1696c60b39e566f0e","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid, p_member ink_product_engine.ink_members_v1, p_destination text, p_at timestamp with time zone","result":"boolean","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_member","p_destination","p_at"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s4_client_binding_v1()","sha256":"fb54bf41ffde6a52d16d1de22c2ddcf5531321dcb6b6d8f828237c62f518ff05","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"i","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":null,"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s4_dispatch_v1_grant(uuid,uuid,jsonb,text,uuid,text,jsonb)","sha256":"6f73cbdcefd52931aca3119f6e6ace3c5a389e9a2ecd5b9a8ad296e40aaa1ad9","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid, p_request uuid, p_binding jsonb, p_scope text, p_actor uuid, p_operation text, p_payload jsonb","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_request","p_binding","p_scope","p_actor","p_operation","p_payload"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s4_expire_traps_v1(uuid,timestamptz,uuid)","sha256":"b08ba3be16741b81710a721d1d793aa139b7a3d838056f9d041ece99133cd43e","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid, p_at timestamp with time zone, p_receipt uuid","result":"void","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_at","p_receipt"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s4_fixture_id_v1(uuid)","sha256":"cfe71a69d3d653ffb88eceb1fa072bd4de510b315c68c9c5d79b479f619a2700","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid","result":"boolean","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"i","strict":true,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s4_matches_v1(ink_product_engine.ink_sessions_v1)","sha256":"eb0f1b55924c6417e548852fab611cdde25f45e2464ed877b92bbc821f3521e0","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session ink_product_engine.ink_sessions_v1","result":"boolean","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s4_navigation_v1(uuid,ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid,text)","sha256":"3bb40ddeed32c56d8e338601c937d036503fc7e44425080de301ac5880d5f1ac","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid, p_member ink_product_engine.ink_members_v1, p_operation text, p_payload jsonb, p_at timestamp with time zone, p_receipt uuid, p_tier text","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_member","p_operation","p_payload","p_at","p_receipt","p_tier"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s4_trap_choices_v1(uuid,ink_product_engine.ink_members_v1,uuid,uuid,timestamptz)","sha256":"3276286f5db72342ac35d818a2218956a7818cdf5ac79361091263b1640c0ea5","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid, p_member ink_product_engine.ink_members_v1, p_target uuid, p_grant uuid, p_at timestamp with time zone","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_member","p_target","p_grant","p_at"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_apply_v1(ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid)","sha256":"77049c18c9f853d112976014773a47bd6949d0c8caa6fe14a0e8eea7af1e6f6e","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_member ink_product_engine.ink_members_v1, p_operation text, p_payload jsonb, p_at timestamp with time zone, p_receipt uuid","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_member","p_operation","p_payload","p_at","p_receipt"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_attack_v1_grant(uuid,ink_product_engine.ink_members_v1,ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid,text,boolean)","sha256":"cb2f53fb2675d144df1795bcbdceb563ab3785d04869215db1c133afbc424aa8","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid, p_member ink_product_engine.ink_members_v1, p_target ink_product_engine.ink_members_v1, p_operation text, p_payload jsonb, p_at timestamp with time zone, p_receipt uuid, p_tier text, p_apply boolean","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_member","p_target","p_operation","p_payload","p_at","p_receipt","p_tier","p_apply"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_attack_v1(uuid,ink_product_engine.ink_members_v1,ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid,text,boolean)","sha256":"96912384d7b03ed39c9c8dc51d31a8d4e40874337b52c346ea17844f337c3519","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid, p_member ink_product_engine.ink_members_v1, p_target ink_product_engine.ink_members_v1, p_operation text, p_payload jsonb, p_at timestamp with time zone, p_receipt uuid, p_tier text, p_apply boolean","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_member","p_target","p_operation","p_payload","p_at","p_receipt","p_tier","p_apply"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_bind_pending_v2()","sha256":"4c83cde54ee2f6864a6c6985aa8260c4683e3d724dfddeba2914f72041f21778","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"","result":"trigger","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":null,"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_close_modifier_units_v2()","sha256":"22078c31ab0d3a1a5e3d5f26021cdae50950ba1a6e03e97aa3d3cbff262d03d7","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"","result":"trigger","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":null,"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_enabled_v1(uuid)","sha256":"2b663db446e3cf37e836fa09cd3b40e89a7a90275ee162d9098de20a8c692757","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid","result":"boolean","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_grant_modifiers_v2(uuid,uuid)","sha256":"d807d568bb0fde89332afc0672d1274629625ebc1d0cdad549779a452f40f6ff","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid, p_grant uuid","result":"text[]","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_grant"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_grant_tier_v2(uuid,uuid,text)","sha256":"b26bb0965ded877e3c6be8d6fe865954e5eeb0d6860dc03ea94b8b0a519d49d7","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid, p_grant uuid, p_base text","result":"text","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_grant","p_base"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_is_sealed_v1(ink_product_engine.ink_members_v1,timestamptz)","sha256":"87e7648a9eb66df3ae88dd89890037c2898ae4f7c8df8dabc9f68b05c2d2bc4f","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_member ink_product_engine.ink_members_v1, p_at timestamp with time zone","result":"boolean","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_member","p_at"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_joker_free_slots_v1(ink_product_engine.ink_members_v1)","sha256":"499e6f09c0527849309247120f76fce0fbedbf84539a70ef58ad4e0ec4f37cc3","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_member ink_product_engine.ink_members_v1","result":"smallint[]","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_member"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_joker_v1(uuid,ink_product_engine.ink_members_v1,ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid,text,boolean)","sha256":"c173268151a285ebcadf4a76ce8b81b67a4d656d5dad942a4ce4b2827a69718a","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid, p_member ink_product_engine.ink_members_v1, p_target ink_product_engine.ink_members_v1, p_operation text, p_payload jsonb, p_at timestamp with time zone, p_receipt uuid, p_tier text, p_apply boolean","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_member","p_target","p_operation","p_payload","p_at","p_receipt","p_tier","p_apply"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_lost_link_candidates_v1(ink_product_engine.ink_members_v1,timestamptz)","sha256":"c30ea545041f47125b68e4a29487d3172caaf8bd17ffd1b0165c95546f28c6d4","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_member ink_product_engine.ink_members_v1, p_at timestamp with time zone","result":"text[]","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_member","p_at"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_phase1_auto_candidates_v1(ink_product_engine.ink_members_v1,uuid,integer,text[],timestamptz)","sha256":"5b94c9c6e8d730be6d294bf3880e9f6cf4be253ec6c0f14723c591a10ad53ded","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_member ink_product_engine.ink_members_v1, p_parent uuid, p_ordinal integer, p_excluded text[], p_at timestamp with time zone","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_member","p_parent","p_ordinal","p_excluded","p_at"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_phase1_auto_dispatch_v1(timestamptz,uuid,uuid,jsonb,text,uuid,text,jsonb)","sha256":"f0bccb44d33d130788062fec51eb07d2b3cabeaed74c91a8e7f388caff0ea1aa","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_parent_at timestamp with time zone, p_session uuid, p_request uuid, p_binding jsonb, p_scope text, p_actor uuid, p_operation text, p_payload jsonb","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_parent_at","p_session","p_request","p_binding","p_scope","p_actor","p_operation","p_payload"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_phase1_auto_execute_v1(ink_product_engine.ink_members_v1,text,uuid,uuid,integer,timestamptz)","sha256":"00dc7033bc4bc4ff0dd0e54bd15c38f9b6686460c4372940f4588de063787a40","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_member ink_product_engine.ink_members_v1, p_item text, p_target uuid, p_parent uuid, p_ordinal integer, p_at timestamp with time zone","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_member","p_item","p_target","p_parent","p_ordinal","p_at"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_phase1_enabled_v1(uuid)","sha256":"8ccabdf13ccc5b1e6ef33735e50aaed93a68fe38b7e53981704cd70dc329201e","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid","result":"boolean","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_phase1_roulette_v1(uuid,ink_product_engine.ink_members_v1,jsonb,timestamptz,uuid,text,boolean)","sha256":"ab4b22703b7e98ffaa58b29ab7f12cfb2e73f6640ae6be3f5f84efda27f3f2cb","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid, p_member ink_product_engine.ink_members_v1, p_payload jsonb, p_at timestamp with time zone, p_receipt uuid, p_tier text, p_apply boolean","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_member","p_payload","p_at","p_receipt","p_tier","p_apply"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_phase2_due_v1(uuid,timestamptz,timestamptz)","sha256":"d66408f042d5c61b84da62583301c7cfb5bd8306276470ec180510c0703dfdf2","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid, p_started timestamp with time zone, p_at timestamp with time zone","result":"bigint","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_started","p_at"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_phase2_enabled_v1(uuid)","sha256":"9c82b33a21f1f7043acd4a3a5afc6da8b064d5442117be4d04ca2652e884de34","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid","result":"boolean","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_phase2_tick_v1(uuid,timestamptz,uuid,boolean)","sha256":"9b40c7563e4e9b33850b34144b477f55bb6742117d0b85ba5d13bbb09d4b8f5b","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid, p_at timestamp with time zone, p_receipt uuid, p_initial boolean","result":"integer","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_at","p_receipt","p_initial"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_warning_window_v1(uuid)","sha256":"1eab5428347179b6ecd88585f4fbc0a30ebcbb93ac6c54ca7c7846b0cc86a73b","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid","result":"interval","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product.course_document(uuid,text)","sha256":"401138c903da97a58aec437eb5133c18340b45174199bf761e260a7392062f41","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid, p_page text","result":"ink_product.wiki_snapshots","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":true,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_page"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product.course_exits(uuid,text,text)","sha256":"8dd6e0516ebb21484559a8ed86de482fb98cb77084fcfb9e76f97c30817dd535","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid, p_page text, p_revision text","result":"SETOF text","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":true,"leakproof":false,"parallel":"u","cost":100,"rows":1000,"config":["search_path=\"\""],"argNames":["p_session","p_page","p_revision"],"argumentDefaults":0,"variadic":"0","returnsSet":true,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product.course_is_goal(uuid,text,text)","sha256":"d07fe14b6375207d8bceeb64a7684fc49d3e5607e58b2b0ec6347354572041de","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid, p_page text, p_revision text","result":"boolean","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":true,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_page","p_revision"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product.request_actor_v1()","sha256":"41f16478bfd51c7a88ed696c8beae2315c44d3f1f36c9ba634f03dddb2b2e829","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"","result":"uuid","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":null,"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product.s5_room_pages_v1(uuid)","sha256":"79f23a3f33847518f6b5e72592266a2cad2769a1ee4536acd2dd5be4f0ab4496","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_room uuid","result":"TABLE(page_id text, snapshot_id uuid)","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":true,"leakproof":false,"parallel":"u","cost":100,"rows":1000,"config":["search_path=\"\""],"argNames":["p_room","page_id","snapshot_id"],"argumentDefaults":0,"variadic":"0","returnsSet":true,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_apply_v1_grant(ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid)","sha256":"44848d1e45c60094c65d4d405aa68e9c4cfa931c7e353422743d09c80bd875a5","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_member ink_product_engine.ink_members_v1, p_operation text, p_payload jsonb, p_at timestamp with time zone, p_receipt uuid","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_member","p_operation","p_payload","p_at","p_receipt"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_phase2_trap_v1(uuid,ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid,text)","sha256":"8254e13f1eaa4e897dafd8accdb0373c4ca3afa01442a8929631b37bc5d277a5","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_session uuid, p_member ink_product_engine.ink_members_v1, p_operation text, p_payload jsonb, p_at timestamp with time zone, p_receipt uuid, p_tier text","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session","p_member","p_operation","p_payload","p_at","p_receipt","p_tier"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product_engine.ink_s5_phase3_enabled_v1(uuid)","sha256":"20fff0ab136ff63ab9383025150be807ec21539b3c7f9b793413d2792844004f","contract":{"owner":"ink_product_owner","language":"sql","identityArguments":"p_session uuid","result":"boolean","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"s","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_session"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"ink_product.read_match_state_v1_grant(uuid,uuid)","sha256":"f6fe6cc48ff09294bee9ca394dbc0f14509e6a15b914f10b66cc13501ea8d707","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_room uuid, p_actor uuid","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":false,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_room","p_actor"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}},{"signature":"public.get_group_items_product_state_before_followup(uuid,uuid,jsonb)","sha256":"5373eefe337d7e62e2728aed339f921e4e1b71213553cff02d8766d3d5c911fa","contract":{"owner":"ink_product_owner","language":"plpgsql","identityArguments":"p_room uuid, p_session uuid, p_binding jsonb","result":"jsonb","acl":"{ink_product_owner=X/ink_product_owner}","kind":"f","securityDefiner":true,"volatility":"v","strict":false,"leakproof":false,"parallel":"u","cost":100,"rows":0,"config":["search_path=\"\""],"argNames":["p_room","p_session","p_binding"],"argumentDefaults":0,"variadic":"0","returnsSet":false,"clientExecute":{"anon":false,"authenticated":false,"service_role":false}}}]'::jsonb) LOOP
    v_oid := to_regprocedure(v_expected->>'signature');
    IF v_oid IS NULL THEN RAISE EXCEPTION 'S5_RELEASE_AFTER_MISSING: %',v_expected->>'signature'; END IF;
    SELECT encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex'),
      jsonb_build_object(
      'owner',pg_get_userbyid(p.proowner),'language',l.lanname,
      'identityArguments',pg_get_function_identity_arguments(p.oid),
      'result',pg_get_function_result(p.oid),'acl',p.proacl::text,
      'kind',p.prokind,'securityDefiner',p.prosecdef,'volatility',p.provolatile,
      'strict',p.proisstrict,'leakproof',p.proleakproof,'parallel',p.proparallel,
      'cost',p.procost,'rows',p.prorows,'config',to_jsonb(p.proconfig),
      'argNames',to_jsonb(p.proargnames),'argumentDefaults',p.pronargdefaults,
      'variadic',p.provariadic::text,'returnsSet',p.proretset,
      'clientExecute',jsonb_build_object(
        'anon',has_function_privilege('anon',p.oid,'execute'),
        'authenticated',has_function_privilege('authenticated',p.oid,'execute'),
        'service_role',has_function_privilege('service_role',p.oid,'execute')))
      INTO STRICT v_sha,v_contract FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=v_oid;
    IF v_sha IS DISTINCT FROM v_expected->>'sha256'
       OR v_contract IS DISTINCT FROM v_expected->'contract'
    THEN RAISE EXCEPTION 'S5_RELEASE_AFTER_FUNCTION_DRIFT: %',v_expected->>'signature'; END IF;
  END LOOP;

  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace='ink_product_engine'::regnamespace
      AND p.proname=ANY(ARRAY['s5_ci_first_trap_option_v1','s5_ci_roulette_apply_once_v1','s5_ci_dispatch_core_v1','s5_ci_auto_readonly_v1']::text[]))<>0
  THEN RAISE EXCEPTION 'S5_RELEASE_HELPER_RESULT_MISMATCH'; END IF;
  v_after_catalog:=(SELECT jsonb_object_agg(p.oid::text,to_jsonb(p))
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE p.prokind='f' AND n.nspname IN ('public','ink_product','ink_product_engine','ink_product_events'));
  FOR v_pair IN SELECT key,value FROM jsonb_each(v_before_catalog) LOOP
    v_before:=v_pair.value;
    v_after:=v_after_catalog->v_pair.key;
    IF true AND v_pair.key::oid=ANY(v_helper_oids) THEN
      IF v_after IS NOT NULL THEN RAISE EXCEPTION 'S5_RELEASE_HELPER_NOT_REMOVED'; END IF;
    ELSE
      IF v_after IS NULL THEN RAISE EXCEPTION 'S5_RELEASE_EXISTING_FUNCTION_REMOVED'; END IF;
      IF v_pair.key::oid=ANY(v_policy_oids) THEN
        v_before:=v_before-ARRAY['prosrc','prolang']; v_after:=v_after-ARRAY['prosrc','prolang'];
      ELSIF v_pair.key::oid=ANY(v_target_oids) THEN
        v_before:=v_before-'prosrc'; v_after:=v_after-'prosrc';
      END IF;
      IF v_before IS DISTINCT FROM v_after
      THEN RAISE EXCEPTION 'S5_RELEASE_UNEXPECTED_FUNCTION_CHANGE: %',v_pair.key; END IF;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM jsonb_each(v_after_catalog))<>(SELECT count(*) FROM jsonb_each(v_before_catalog))-4
  THEN RAISE EXCEPTION 'S5_RELEASE_UNEXPECTED_FUNCTION_COUNT'; END IF;
  IF (SELECT coalesce(jsonb_agg(jsonb_build_object(
      'schema',n.nspname,'table',c.relname,'name',t.tgname,'enabled',t.tgenabled,
      'definition',pg_get_triggerdef(t.oid)) ORDER BY n.nspname,c.relname,t.tgname),'[]'::jsonb)
    FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
      JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE NOT t.tgisinternal AND n.nspname='ink_product_engine'
      AND c.relname=ANY(ARRAY['ink_grants_v1','ink_members_v1','ink_sessions_v1','ink_attack_roots_v1','ink_attack_children_v1','ink_s5_lost_link_frames_v1','ink_rights_v1','ink_s3_presence_v1','ink_receipts_v1','ink_consumptions_v1','ink_s5_phase1_auto_v1']::text[])) IS DISTINCT FROM '[{"name":"ink_s5_bind_pending_v2","table":"ink_grants_v1","schema":"ink_product_engine","enabled":"O","definition":"CREATE TRIGGER ink_s5_bind_pending_v2 AFTER INSERT ON ink_product_engine.ink_grants_v1 FOR EACH ROW EXECUTE FUNCTION ink_product_engine.ink_s5_bind_pending_v2()"},{"name":"ink_s5_close_modifier_units_v2","table":"ink_grants_v1","schema":"ink_product_engine","enabled":"O","definition":"CREATE TRIGGER ink_s5_close_modifier_units_v2 AFTER UPDATE OF consumed_at ON ink_product_engine.ink_grants_v1 FOR EACH ROW WHEN (((old.consumed_at IS NULL) AND (new.consumed_at IS NOT NULL))) EXECUTE FUNCTION ink_product_engine.ink_s5_close_modifier_units_v2()"}]'::jsonb
     OR (SELECT count(*)=79 AND max(version)='20261216124839'
      AND encode(sha256(convert_to(string_agg(version,E'\n' ORDER BY version),'UTF8')),'hex')='b7097392a761a06ff24247c2b7a24eaf6bd55c31c9d701da79b7844228a58cdd'
      FROM supabase_migrations.schema_migrations) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'S5_RELEASE_HISTORY_OR_TRIGGER_MUTATION'; END IF;
  PERFORM set_config('search_path',v_initial_path,true);
  RAISE NOTICE 'S5_RELEASE_RESTORE_OK definitions=12 memberships_restored=true history_unchanged=true';
END
$s5_release_package$;
