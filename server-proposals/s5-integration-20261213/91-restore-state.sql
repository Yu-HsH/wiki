-- Private, disposable DB78 trial only. The caller owns the transaction.
-- Source SHA-256 from the DB78 L fixture (run 48714624981).
-- No persistent grant, history edit, replacement of public RPCs or data update.
DO $s5_aligned_frame$
DECLARE
  target constant regprocedure := 'ink_product.read_match_state_v1_grant(uuid,uuid)'::regprocedure;
  expected_sha constant text := 'd06bbc460ca67af5b692f33af6a2ebecbd254defa6765bad52890c8e3bff2b8c';
  result_sha constant text := 'f6fe6cc48ff09294bee9ca394dbc0f14509e6a15b914f10b66cc13501ea8d707';
  old_decl constant text := 'DECLARE r ink_product.rooms;';
  new_decl constant text := 'DECLARE aligned record; r ink_product.rooms;';
  old_read constant text := $read0$  b := ink_product_engine.get_group_item_s4_state_v1(r.session_id,ink_product_engine.ink_s4_client_binding_v1(),0);$read0$;
  new_read constant text := $read1$  -- S5_ALIGNED_FRAME_V1. Revalidate the same room and membership while the
  -- STABLE engine reader and the document projection share one MVCC snapshot.
  SELECT ws AS wiki, current_member.progress_version AS progress,
    ink_product_engine.get_group_item_s4_state_v1(
      r.session_id,ink_product_engine.ink_s4_client_binding_v1(),0) AS frame
    INTO aligned
    FROM ink_product.members current_member
    JOIN ink_product.rooms active_room ON active_room.id=current_member.room_id
    JOIN ink_product.wiki_snapshots ws ON ws.id=current_member.snapshot_id
    WHERE current_member.room_id=r.id AND current_member.actor_id=p_actor
      AND current_member.status='playing' AND current_member.owner_epoch=m.owner_epoch
      AND current_member.participant_id=m.participant_id
      AND active_room.session_id=r.session_id AND active_room.phase='playing'
      AND active_room.binding=r.binding;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PRODUCT_MATCH_UNAVAILABLE' USING ERRCODE='42501';
  END IF;
  s:=aligned.wiki;
  b:=aligned.frame;
  IF b->>'code' IS DISTINCT FROM 'STATE'
    OR b#>>'{self,participantId}' IS DISTINCT FROM m.participant_id::text
    OR b#>>'{self,ownerEpoch}' IS DISTINCT FROM m.owner_epoch::text
    OR b#>>'{self,progressVersion}' IS DISTINCT FROM aligned.progress::text
    OR b#>>'{self,currentPageId}' IS DISTINCT FROM s.page_id
    OR b#>>'{self,currentRevisionId}' IS DISTINCT FROM s.revision_id
  THEN RAISE EXCEPTION 'PRODUCT_INVALID_ENGINE_STATE'; END IF;$read1$;
  original_catalog jsonb;
  replaced_catalog jsonb;
  original_definition text;
  replacement text;
BEGIN
  IF inet_server_addr() IS NOT NULL OR current_database()<>'postgres'
    OR current_setting('server_version')<>'17.6' OR current_user<>session_user
    OR NOT EXISTS(SELECT FROM pg_catalog.pg_roles WHERE rolname=current_user AND rolsuper)
    OR (SELECT encode(sha256(convert_to(string_agg(version,E'\n' ORDER BY version),'UTF8')),'hex')
        FROM supabase_migrations.schema_migrations)
       IS DISTINCT FROM '949489aefd53b986f83e0ad3196f10244f0a5295e1a886fa6de481842d0a0ac5'
  THEN RAISE EXCEPTION 'S5_ALIGNED_FRAME_EXPECTED_ISOLATED_DB78'; END IF;

  -- A STABLE function called in the SELECT below uses its statement snapshot.
  IF NOT EXISTS(SELECT FROM pg_catalog.pg_proc
        WHERE oid='ink_product_engine.get_group_item_s4_state_v1(uuid,jsonb,bigint)'::regprocedure
          AND provolatile='s' AND prosecdef)
  THEN RAISE EXCEPTION 'S5_ALIGNED_FRAME_ENGINE_CONTRACT_CHANGED'; END IF;

  SELECT to_jsonb(p),pg_get_functiondef(p.oid)
    INTO STRICT original_catalog,original_definition
    FROM pg_catalog.pg_proc p
    WHERE p.oid=target AND p.proowner='ink_product_owner'::regrole
      AND p.proconfig=ARRAY['search_path=""']
      AND NOT p.prosecdef AND p.provolatile='v'
      AND p.proacl IS NOT NULL
      AND NOT EXISTS (SELECT FROM aclexplode(p.proacl) a WHERE a.grantee<>p.proowner);
  IF encode(sha256(convert_to(original_definition,'UTF8')),'hex') IS DISTINCT FROM expected_sha
  THEN RAISE EXCEPTION 'S5_ALIGNED_FRAME_ORIGINAL_MISMATCH'; END IF;

  -- Only the declaration and the engine read are changed. Preserve the exact
  -- remaining text including the original line endings for a bytewise restore.
  replacement:=replace(replace(original_definition,new_decl,old_decl),
                       new_read,old_read);
  IF encode(sha256(convert_to(replacement,'UTF8')),'hex') IS DISTINCT FROM result_sha
  THEN RAISE EXCEPTION 'S5_ALIGNED_FRAME_REPLACEMENT_MISMATCH'; END IF;

  EXECUTE replacement;
  SELECT to_jsonb(p) INTO STRICT replaced_catalog FROM pg_catalog.pg_proc p WHERE p.oid=target;
  IF (original_catalog-'prosrc') IS DISTINCT FROM (replaced_catalog-'prosrc')
     OR pg_get_functiondef(target) IS DISTINCT FROM replacement
  THEN RAISE EXCEPTION 'S5_ALIGNED_FRAME_DEFINITION_OR_METADATA_CHANGED'; END IF;
  RAISE NOTICE 'S5_ALIGNED_FRAME_RESTORED oid=% sha256=%',target::oid,result_sha;
END
$s5_aligned_frame$;
