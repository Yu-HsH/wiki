BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT extensions.plan(11);

SELECT extensions.ok(
  to_regprocedure('ink_product.touch_match_presence_v1(uuid,uuid,bigint)') IS NOT NULL,
  'S5 phase2 best-effort presence helper exists');
SELECT extensions.ok(
  NOT has_function_privilege('anon','ink_product.touch_match_presence_v1(uuid,uuid,bigint)','EXECUTE'),
  'anon cannot execute the internal presence helper');
SELECT extensions.ok(
  NOT has_function_privilege('authenticated','ink_product.touch_match_presence_v1(uuid,uuid,bigint)','EXECUTE'),
  'authenticated cannot directly execute the internal presence helper');
SELECT extensions.ok(
  NOT has_function_privilege('service_role','ink_product.touch_match_presence_v1(uuid,uuid,bigint)','EXECUTE'),
  'service role cannot directly bypass the internal presence boundary');
SELECT extensions.ok(
  NOT has_schema_privilege('ink_product_owner','public','CREATE'),
  'temporary CREATE permission in public is fully restored after migration');
SELECT extensions.is(
  (SELECT pg_get_userbyid(proowner) FROM pg_proc
    WHERE oid='public.get_group_items_product_state_before_followup(uuid,uuid,jsonb)'::regprocedure),
  'ink_product_owner','state wrapper retains exact original function owner');
SELECT extensions.ok(
  (SELECT prosecdef AND proconfig @> ARRAY['search_path=""'] AND
     proacl::text='{ink_product_owner=X/ink_product_owner}'
   FROM pg_proc
   WHERE oid='public.get_group_items_product_state_before_followup(uuid,uuid,jsonb)'::regprocedure),
  'state wrapper retains SECURITY DEFINER, restricted ACL and blank search_path');
SELECT extensions.ok(
  position('for update skip locked' in lower(pg_get_functiondef('ink_product.touch_match_presence_v1(uuid,uuid,bigint)'::regprocedure)))>0,
  'stale presence updates skip locked rows rather than wait');
SELECT extensions.ok(
  position('IF v_phase2 THEN' in pg_get_functiondef('public.get_group_items_product_state_before_followup(uuid,uuid,jsonb)'::regprocedure))>0
  AND position('IF ink_product.advance_due_room_v1(r.id) THEN' in pg_get_functiondef('public.get_group_items_product_state_before_followup(uuid,uuid,jsonb)'::regprocedure))>0,
  'S5 phase2 settles due work before reading state');
SELECT extensions.ok(
  position('IF ink_product.advance_due_room_v1(r.id) THEN' in pg_get_functiondef('public.get_group_items_product_state_before_followup(uuid,uuid,jsonb)'::regprocedure))>0
  AND position('v_phase2 := ink_product_engine.ink_s5_phase2_enabled_v1' in pg_get_functiondef('public.get_group_items_product_state_before_followup(uuid,uuid,jsonb)'::regprocedure))>0,
  'legacy presence-first path and S5-only condition remain');
SELECT extensions.ok(
  position('touch_match_presence_v1' in pg_get_functiondef('ink_product.read_match_state_v1_grant(uuid,uuid)'::regprocedure))>0
  AND position('touch_match_presence_v1' in pg_get_functiondef('ink_product.read_match_state_v1_legacy(uuid,uuid)'::regprocedure))=0,
  'S5 grant reader uses helper while legacy remains unchanged');

SELECT * FROM extensions.finish();
ROLLBACK;
