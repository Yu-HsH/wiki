-- Disposable PostgreSQL 17.6 / DB78 trial only; the caller owns the transaction.
-- Apply after 01-state.sql, and after the terminal reader candidate if present.
-- The product self/document and the S5 member frame must use one statement
-- snapshot. Later forced-move/history reads remain scoped to that captured frame.
-- No new object, public signature, grant, rule, clock or stored match row changes.
DO $s5_forced_frame$
DECLARE
  target constant regprocedure := 'ink_product.read_match_state_v1_grant(uuid,uuid)'::regprocedure;
  original_catalog jsonb;
  replaced_catalog jsonb;
  original_definition text;
  original_sha text;
  result_sha text;
  replacement text;
  old_select constant text := '  SELECT ws AS wiki, current_member.progress_version AS progress,';
  new_select constant text := E'  SELECT ws AS wiki, current_member.progress_version AS progress,\n    engine_member AS member,';
  old_join constant text := '    JOIN ink_product.wiki_snapshots ws ON ws.id=current_member.snapshot_id';
  new_join constant text := $join$    JOIN ink_product.wiki_snapshots ws ON ws.id=current_member.snapshot_id
    JOIN ink_product_engine.ink_members_v1 engine_member
      ON engine_member.session_id=r.session_id AND engine_member.user_id=p_actor$join$;
  old_assign constant text := '  s:=aligned.wiki;';
  new_assign constant text := E'  s:=aligned.wiki;\n  e:=aligned.member;';
  old_guard constant text := $guard$    OR b#>>'{self,currentRevisionId}' IS DISTINCT FROM s.revision_id$guard$;
  new_guard constant text := $guard$    OR b#>>'{self,currentRevisionId}' IS DISTINCT FROM s.revision_id
    OR e.participant_id IS DISTINCT FROM m.participant_id
    OR e.owner_epoch IS DISTINCT FROM m.owner_epoch
    OR e.progress_version IS DISTINCT FROM aligned.progress
    OR e.current_page_id IS DISTINCT FROM s.page_id
    OR e.current_revision_id IS DISTINCT FROM s.revision_id$guard$;
  old_refresh constant text := '    SELECT * INTO STRICT e FROM ink_product_engine.ink_members_v1 WHERE session_id=r.session_id AND user_id=p_actor;';
  new_refresh constant text := '    -- S5_FORCED_FRAME_V1: keep the member captured with b and wiki.';
  anchor text;
BEGIN
  IF inet_server_addr() IS NOT NULL OR current_database()<>'postgres'
    OR current_setting('server_version')<>'17.6'
    OR current_setting('app.s5_latency_profile',true) IS DISTINCT FROM 'local-only'
    OR current_user<>session_user
    OR NOT EXISTS(SELECT FROM pg_catalog.pg_roles WHERE rolname=current_user AND rolsuper)
    OR (SELECT count(*) FROM supabase_migrations.schema_migrations)<>78
    OR (SELECT encode(sha256(convert_to(string_agg(version,E'\n' ORDER BY version),'UTF8')),'hex')
        FROM supabase_migrations.schema_migrations)
      IS DISTINCT FROM '949489aefd53b986f83e0ad3196f10244f0a5295e1a886fa6de481842d0a0ac5'
  THEN RAISE EXCEPTION 'S5_FORCED_FRAME_EXPECTED_ISOLATED_DB78'; END IF;

  IF NOT EXISTS(SELECT FROM pg_catalog.pg_proc
      WHERE oid='ink_product_engine.get_group_item_s4_state_v1(uuid,jsonb,bigint)'::regprocedure
        AND provolatile='s' AND prosecdef)
  THEN RAISE EXCEPTION 'S5_FORCED_FRAME_ENGINE_CONTRACT_CHANGED'; END IF;

  SELECT to_jsonb(p),pg_get_functiondef(p.oid)
    INTO STRICT original_catalog,original_definition
    FROM pg_catalog.pg_proc p
    WHERE p.oid=target AND p.proowner='ink_product_owner'::regrole
      AND p.proconfig=ARRAY['search_path=""'] AND NOT p.prosecdef AND p.provolatile='v'
      AND p.proacl IS NOT NULL
      AND NOT EXISTS(SELECT FROM aclexplode(p.proacl) a WHERE a.grantee<>p.proowner);
  original_sha:=encode(sha256(convert_to(original_definition,'UTF8')),'hex');
  CASE original_sha
    WHEN 'd06bbc460ca67af5b692f33af6a2ebecbd254defa6765bad52890c8e3bff2b8c'
      THEN result_sha:='f5ef9506f8e29ebcf1baede8dadd9e169807358095b50a61ddfe0000ea556011';
    WHEN '8abbd55b486879ea81f27d6695403fc59f21c83972b0c5bdae52414aed994979'
      THEN result_sha:='0f229c06585779212620ab0fe9490e818a9f03e2eee92d23ff87a9e453c7365f';
    ELSE RAISE EXCEPTION 'S5_FORCED_FRAME_ORIGINAL_MISMATCH';
  END CASE;
  FOREACH anchor IN ARRAY ARRAY[old_select,old_join,old_assign,old_guard,old_refresh] LOOP
    IF length(original_definition)-length(replace(original_definition,anchor,''))<>length(anchor)
    THEN RAISE EXCEPTION 'S5_FORCED_FRAME_ANCHOR_MISMATCH'; END IF;
  END LOOP;
  replacement:=replace(replace(replace(replace(replace(original_definition,
    old_select,new_select),old_join,new_join),old_assign,new_assign),old_guard,new_guard),old_refresh,new_refresh);
  IF encode(sha256(convert_to(replacement,'UTF8')),'hex') IS DISTINCT FROM result_sha
  THEN RAISE EXCEPTION 'S5_FORCED_FRAME_REPLACEMENT_MISMATCH'; END IF;
  EXECUTE replacement;
  SELECT to_jsonb(p) INTO STRICT replaced_catalog FROM pg_catalog.pg_proc p WHERE p.oid=target;
  IF (original_catalog-'prosrc') IS DISTINCT FROM (replaced_catalog-'prosrc')
    OR pg_get_functiondef(target) IS DISTINCT FROM replacement
  THEN RAISE EXCEPTION 'S5_FORCED_FRAME_DEFINITION_OR_METADATA_CHANGED'; END IF;
  RAISE NOTICE 'S5_FORCED_FRAME_APPLIED oid=% before=% after=%',target::oid,original_sha,result_sha;
END
$s5_forced_frame$;
