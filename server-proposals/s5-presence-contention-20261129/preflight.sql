-- Read-only capture. Run only against the independently selected/authorized
-- database. No role grants, RPC calls, game advancement or schema writes.
BEGIN READ ONLY;
SELECT current_database() AS database_name, version() AS database_version;
SELECT count(*) AS migration_count, max(version) AS last_migration
FROM supabase_migrations.schema_migrations;
SELECT to_regprocedure('ink_product.touch_match_presence_v1(uuid,uuid,bigint)') AS existing_helper;
SELECT n.nspname AS schema_name,p.proname AS function_name,
  pg_get_function_identity_arguments(p.oid) AS identity_arguments,
  encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex') AS sha256_exact,
  encode(sha256(convert_to(replace(pg_get_functiondef(p.oid),E'\r\n',E'\n'),'UTF8')),'hex') AS sha256_lf,
  pg_get_userbyid(p.proowner) AS owner,p.proacl,p.prosecdef,p.proconfig,
  pg_get_functiondef(p.oid) AS complete_definition
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE p.oid IN(
  to_regprocedure('ink_product.read_match_state_v1_grant(uuid,uuid)'),
  to_regprocedure('ink_product.read_match_state_v1_legacy(uuid,uuid)'),
  to_regprocedure('ink_product.touch_match_presence_v1(uuid,uuid,bigint)'),
  to_regprocedure('public.get_group_items_product_state_v1(uuid,uuid,jsonb)'),
  to_regprocedure('public.act_group_items_product_v1(uuid,uuid,jsonb,uuid,text,jsonb)'),
  to_regprocedure('public.get_group_items_product_receipt_v1(uuid,uuid,jsonb,uuid)'))
ORDER BY n.nspname,p.proname;
SELECT pg_get_userbyid(roleid) AS granted_role,pg_get_userbyid(member) AS member,
  pg_get_userbyid(grantor) AS grantor,admin_option,inherit_option,set_option
FROM pg_auth_members
WHERE roleid='ink_product_owner'::regrole AND member='postgres'::regrole;
SELECT n.nspname,c.relname,pg_get_userbyid(c.relowner) AS owner,c.relacl,c.relrowsecurity,c.relforcerowsecurity
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname IN('ink_product','ink_product_engine','ink_product_events')
ORDER BY n.nspname,c.relname;
SELECT * FROM pg_policies WHERE schemaname IN('ink_product','ink_product_engine','ink_product_events')
ORDER BY schemaname,tablename,policyname;
COMMIT;
