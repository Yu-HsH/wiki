-- 2026-12-16. Disposable PostgreSQL 17.6 DB78 only; caller owns transaction.
-- F: push one target into the existing course-exit authority query. Preserve
-- all three checks, their order, locks, clocks, trap/censor handling and writes.
-- Install after A+C(+D)(+E). Do not alter course_exits or any historical migration.
-- Capture/restore lock_verified_link and ink_s3_move_v1; restore/drop the shared
-- dispatcher through C's normal reversal, then drop s5_ci_has_course_exit_v1.
-- The SQL helper avoids a new retained PL/pgSQL body. Both memory and latency
-- remain measured hypotheses; PG17 still plans non-inlined SQL functions.
DO $s5_targeted_link_membership_apply$
DECLARE
  prior_role text := current_setting('role');
  helper_sig constant text := 'ink_product.s5_ci_has_course_exit_v1(uuid,text,text,text)';
  helper_body constant text := $targeted_body$
SELECT CASE
  -- A STRICT set-returning course_exits yields an empty set for NULL source
  -- arguments. IN(empty set) is false, including when the target is NULL.
  WHEN $1 IS NULL OR $2 IS NULL OR $3 IS NULL THEN false
  -- Keep exact three-valued IN semantics, not merely its IS TRUE projection.
  -- This exceptional path retains the original oracle; normal targets do not
  -- enumerate course_exits, s5_room_pages or s5_document_links.
  WHEN $4 IS NULL THEN CASE
    WHEN EXISTS (SELECT FROM ink_product.course_exits($1,$2,$3)) THEN NULL::boolean
    ELSE false END
  ELSE EXISTS (
    SELECT 1
    FROM ink_product.rooms r
    JOIN ink_product.free_wiki_pages_v1 source
      ON source.room_id=r.id AND source.page_id=$2
    JOIN ink_product.wiki_snapshots s
      ON s.id=source.snapshot_id AND s.page_id=source.page_id AND s.revision_id=$3
    JOIN public.wiki_snapshot_links l
      ON l.snapshot_id=ink_product.s5_wiki_public_id_v1(s.id)
      AND l.target_page_id=$4
    WHERE r.session_id=$1 AND r.free_wiki AND l.target_page_id<>$2
    -- Free-wiki exit membership does not require an imported/pinned target or
    -- a prepared target document. lock_verified_link validates and pins later.
    UNION ALL
    SELECT 1
    FROM ink_product.rooms r
    JOIN ink_product.wiki_course_pages source
      ON source.binding=r.binding AND source.page_id=$2
    JOIN ink_product.wiki_snapshots s
      ON s.id=source.snapshot_id AND s.page_id=source.page_id AND s.revision_id=$3
    JOIN ink_product.wiki_links l ON l.snapshot_id=s.id AND l.page_id=$4
    WHERE r.session_id=$1 AND NOT r.free_wiki AND l.page_id<>$2
      AND EXISTS (
        SELECT FROM ink_product.wiki_course_pages destination
        JOIN ink_product.wiki_snapshots target ON target.id=destination.snapshot_id
        WHERE destination.binding=r.binding
          AND (target.page_id,target.canonical_title)=(l.page_id,l.canonical_title)
      )
  )
END
$targeted_body$;
  dependency record;
  patch record;
  function_id oid;
  original_body text;
  original_def text;
  replacement_body text;
  replacement_def text;
  actual_hash text;
  metadata jsonb;
  before_meta jsonb := '{}'::jsonb;
  replacements jsonb := '{}'::jsonb;
  dependency_before jsonb := '{}'::jsonb;
  dependency_after jsonb;
  after_meta jsonb;
BEGIN
  IF inet_server_addr() IS NOT NULL OR current_database()<>'postgres'
     OR current_setting('server_version')<>'17.6'
     OR current_setting('app.s5_latency_profile',true) IS DISTINCT FROM 'local-only'
     OR current_setting('session_replication_role')<>'origin'
     OR (SELECT count(*) FROM supabase_migrations.schema_migrations)<>78
     OR encode(sha256(convert_to(pg_get_functiondef(
       'ink_product_engine.ink_s5_lost_link_candidates_v1(ink_product_engine.ink_members_v1,timestamptz)'::regprocedure),
       'UTF8')),'hex') IS DISTINCT FROM 'c30ea545041f47125b68e4a29487d3172caaf8bd17ffd1b0165c95546f28c6d4'
  THEN RAISE EXCEPTION 'LOCAL_DB78_REQUIRED'; END IF;
  IF EXISTS (SELECT FROM pg_proc WHERE pronamespace='ink_product'::regnamespace
      AND proname='s5_ci_has_course_exit_v1')
  THEN RAISE EXCEPTION 'TARGETED_LINK_HELPER_NOT_ABSENT'; END IF;

  -- The direct queries are an expansion of these exact immutable dependencies.
  -- Retain s5_wiki_public_id_v1's page/revision/title mapping, not the historical
  -- wiki_snapshot_id pointer or an unconstrained join to public snapshots.
  FOR dependency IN SELECT * FROM (VALUES
    ('ink_product.course_exits(uuid,text,text)',
      '3864ec1a09b024ed9c3bbda25a6ea41cdcc2f71d82fce0be1475b97ff81a19c1'),
    ('ink_product.s5_room_pages_v1(uuid)',
      'f008f366d5a306fc65bde946c57c9d187d686496f359492357bcdee7b82db2ad'),
    ('ink_product.s5_document_links_v1(uuid,uuid)',
      '38306b2d48a5a1016bc852f08b41ee9446cc6eb25378bb8b577234a390e37e37'),
    ('ink_product.s5_wiki_public_id_v1(uuid)',
      '86ec1de7f4f90eb3b542a29b41d39f3cc504eeca6aac127a8943125b0372e86b')
  ) AS d(signature,expected_hash)
  LOOP
    function_id:=to_regprocedure(dependency.signature);
    SELECT p.prosrc,to_jsonb(p) INTO original_body,metadata FROM pg_proc p
      WHERE p.oid=function_id AND p.proowner='ink_product_owner'::regrole
        AND p.prolang=(SELECT oid FROM pg_language WHERE lanname='sql')
        AND p.prokind='f' AND p.provolatile='s' AND p.proisstrict
        AND NOT p.prosecdef AND NOT p.proleakproof AND p.proparallel='u'
        AND p.proconfig=ARRAY['search_path=""']::text[]
        AND p.proacl::text='{ink_product_owner=X/ink_product_owner}';
    IF NOT FOUND THEN RAISE EXCEPTION 'TARGETED_LINK_DEPENDENCY_CONTRACT: %',dependency.signature; END IF;
    actual_hash:=encode(sha256(convert_to(replace(original_body,chr(13)||chr(10),chr(10)),'UTF8')),'hex');
    IF actual_hash IS DISTINCT FROM dependency.expected_hash THEN
      RAISE EXCEPTION USING MESSAGE='TARGETED_LINK_DEPENDENCY_SOURCE_DRIFT',
        DETAIL=jsonb_build_object('signature',dependency.signature,'actual',actual_hash,'expected',dependency.expected_hash)::text;
    END IF;
    dependency_before:=dependency_before||jsonb_build_object(function_id::text,metadata);
  END LOOP;

  FOR patch IN SELECT * FROM (VALUES
    ('ink_product.lock_verified_link(uuid,uuid,uuid,jsonb,jsonb)',
      '33466a91110f08ac3c08d72fbcbbb200a0bd1cd43425d6f7f751bb50f9cb3566',
      $lock_old$edge.page_id not in(select ink_product.course_exits(r.session_id,s.page_id,s.revision_id))$lock_old$,
      $lock_new$not ink_product.s5_ci_has_course_exit_v1(r.session_id,s.page_id,s.revision_id,edge.page_id)$lock_new$),
    ('ink_product_engine.s5_ci_dispatch_core_v1(boolean,timestamptz,uuid,uuid,jsonb,text,uuid,text,jsonb)',
      'd960e71ab7c85e5c8853874ecbe8cf81d8422da0d87ed3f81dd20402b6ec9719',
      $core_old$((p_payload->>'targetPageId') IN (SELECT ink_product.course_exits(p_session,v_member.current_page_id,v_member.current_revision_id)))$core_old$,
      $core_new$ink_product.s5_ci_has_course_exit_v1(p_session,v_member.current_page_id,v_member.current_revision_id,p_payload->>'targetPageId')$core_new$),
    ('ink_product_engine.ink_s3_move_v1(uuid,text,text,uuid,bigint,timestamptz,uuid)',
      '7d57d5ef923d7ef47a67ed52117c78d8ef0b1135868305f51273a103a0717767',
      $move_old$(p_target_page IN (SELECT ink_product.course_exits(p_session,v_member.current_page_id,v_member.current_revision_id)))$move_old$,
      $move_new$ink_product.s5_ci_has_course_exit_v1(p_session,v_member.current_page_id,v_member.current_revision_id,p_target_page)$move_new$)
  ) AS p(signature,expected_hash,old_expression,new_expression)
  LOOP
    function_id:=to_regprocedure(patch.signature);
    SELECT p.prosrc,to_jsonb(p)-'prosrc' INTO original_body,metadata FROM pg_proc p
      WHERE p.oid=function_id AND p.proowner='ink_product_owner'::regrole
        AND p.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
        AND p.prokind='f' AND p.provolatile='v' AND NOT p.proisstrict
        AND NOT p.proretset AND NOT p.prosecdef AND NOT p.proleakproof AND p.proparallel='u'
        AND p.proconfig=ARRAY['search_path=""']::text[]
        AND p.proacl::text='{ink_product_owner=X/ink_product_owner}'
        AND NOT has_function_privilege('anon',p.oid,'execute')
        AND NOT has_function_privilege('authenticated',p.oid,'execute')
        AND NOT has_function_privilege('service_role',p.oid,'execute');
    IF NOT FOUND THEN RAISE EXCEPTION 'TARGETED_LINK_CALLER_CONTRACT: %',patch.signature; END IF;
    actual_hash:=encode(sha256(convert_to(replace(original_body,chr(13)||chr(10),chr(10)),'UTF8')),'hex');
    IF actual_hash IS DISTINCT FROM patch.expected_hash THEN
      RAISE EXCEPTION USING MESSAGE='TARGETED_LINK_CALLER_SOURCE_DRIFT',
        DETAIL=jsonb_build_object('signature',patch.signature,'actual',actual_hash,'expected',patch.expected_hash)::text;
    END IF;
    IF length(original_body)-length(replace(original_body,patch.old_expression,''))<>length(patch.old_expression)
    THEN RAISE EXCEPTION 'TARGETED_LINK_CALLER_ANCHOR: %',patch.signature; END IF;
    original_def:=pg_get_functiondef(function_id);
    IF length(original_def)-length(replace(original_def,original_body,''))<>length(original_body)
    THEN RAISE EXCEPTION 'TARGETED_LINK_DEFINITION_DRIFT: %',patch.signature; END IF;
    replacement_body:=replace(original_body,patch.old_expression,patch.new_expression);
    replacement_def:=replace(original_def,original_body,replacement_body);
    before_meta:=before_meta||jsonb_build_object(function_id::text,metadata);
    replacements:=replacements||jsonb_build_object(function_id::text,replacement_def);
  END LOOP;

  IF current_user<>'ink_product_owner' THEN PERFORM set_config('role','ink_product_owner',true); END IF;
  EXECUTE 'CREATE FUNCTION ink_product.s5_ci_has_course_exit_v1(p_session uuid,p_page text,p_revision text,p_target text)'
    ||' RETURNS boolean LANGUAGE sql STABLE CALLED ON NULL INPUT SECURITY INVOKER PARALLEL UNSAFE COST 100'
    ||' SET search_path TO '||quote_literal('')||' AS '||quote_literal(helper_body);
  EXECUTE 'REVOKE ALL ON FUNCTION '||helper_sig||' FROM PUBLIC,anon,authenticated,service_role';
  FOR patch IN SELECT key,value FROM jsonb_each_text(replacements) LOOP EXECUTE patch.value; END LOOP;

  SELECT jsonb_object_agg(p.oid::text,to_jsonb(p)-'prosrc') INTO after_meta FROM pg_proc p
    WHERE before_meta ? p.oid::text;
  SELECT jsonb_object_agg(p.oid::text,to_jsonb(p)) INTO dependency_after FROM pg_proc p
    WHERE dependency_before ? p.oid::text;
  IF before_meta IS DISTINCT FROM after_meta OR dependency_before IS DISTINCT FROM dependency_after
  THEN RAISE EXCEPTION 'TARGETED_LINK_METADATA_OR_DEPENDENCY_CHANGED'; END IF;
  FOR patch IN SELECT key,value FROM jsonb_each_text(replacements) LOOP
    IF pg_get_functiondef(patch.key::oid) IS DISTINCT FROM patch.value
    THEN RAISE EXCEPTION 'TARGETED_LINK_CALLER_RESULT_DRIFT'; END IF;
  END LOOP;
  IF NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid=to_regprocedure(helper_sig)
      AND p.proowner='ink_product_owner'::regrole AND p.proacl::text='{ink_product_owner=X/ink_product_owner}'
      AND p.prolang=(SELECT oid FROM pg_language WHERE lanname='sql')
      AND p.prokind='f' AND p.prorettype='boolean'::regtype AND NOT p.proretset
      AND p.pronargs=4 AND p.proargtypes[0]='uuid'::regtype
      AND p.proargtypes[1]='text'::regtype AND p.proargtypes[2]='text'::regtype AND p.proargtypes[3]='text'::regtype
      AND p.proargnames=ARRAY['p_session','p_page','p_revision','p_target']::text[]
      AND p.provolatile='s' AND NOT p.proisstrict AND NOT p.prosecdef AND NOT p.proleakproof
      AND p.proparallel='u' AND p.procost=100 AND p.proconfig=ARRAY['search_path=""']::text[]
      AND p.prosrc=helper_body
      AND NOT has_function_privilege('anon',p.oid,'execute')
      AND NOT has_function_privilege('authenticated',p.oid,'execute')
      AND NOT has_function_privilege('service_role',p.oid,'execute'))
  THEN RAISE EXCEPTION 'TARGETED_LINK_HELPER_RESULT_DRIFT'; END IF;
  IF current_setting('role')<>prior_role THEN PERFORM set_config('role',prior_role,true); END IF;
END
$s5_targeted_link_membership_apply$;
