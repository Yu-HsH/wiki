-- Isolated rehearsal candidate. Requires separate approval before any hosted use.
-- Stage only one direction. The pinned CLI owns the transaction and history INSERT.
-- No explicit COMMIT, manual history DML, schema ACL change, or application-row write.
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='30s';
SET LOCAL idle_in_transaction_session_timeout='30s';
SET LOCAL search_path='';
DO $s5_lost_link_proposed_apply$
DECLARE
  memberships jsonb;
  target regprocedure:=to_regprocedure('ink_product_engine.ink_s5_lost_link_candidates_v1(ink_product_engine.ink_members_v1,timestamp with time zone)');
  original_sha constant text:='f804f02aa1c38567fb649ad1dcc70ebc4e49d607dd3547214084f51bbe2eed72';
  candidate_sha constant text:='c30ea545041f47125b68e4a29487d3172caaf8bd17ffd1b0165c95546f28c6d4';
  candidate_source constant text:=$s5_candidate_body$
-- Local-only review body for ink_s5_lost_link_candidates_v1; not a migration.
-- Installed only by scripts/s5-roulette-profile-candidate.mjs after its DB77,
-- socket, superuser, source-hash, metadata and uniqueness guards pass.
-- This file is a function body, not a standalone CREATE/installation script.
--
-- Materialize exactly the relation used by course_document, once per call.
-- "Room destinations" means pinned/course snapshots, not prepared HTML:
-- intentionally do not join wiki_documents or ink_s5_search_documents_v1.
-- Keep the original course_exits authority, goal/censor tests, DISTINCT and sort.
-- V2 also materializes the eligible join before goal/censor evaluation so those
-- predicates cannot be pushed onto every exit before destination existence.
WITH room_destinations AS MATERIALIZED (
  SELECT s.id,s.page_id,s.revision_id
  FROM ink_product.rooms r
  CROSS JOIN LATERAL ink_product.s5_room_pages_v1(r.id) p
  JOIN ink_product.wiki_snapshots s ON s.id=p.snapshot_id AND s.page_id=p.page_id
  WHERE r.session_id=(p_member).session_id
),
eligible_exits AS MATERIALIZED (
  SELECT x.page_id,dest.page_id AS destination_page_id,dest.revision_id AS destination_revision_id
  FROM ink_product.course_exits((p_member).session_id,(p_member).current_page_id,(p_member).current_revision_id) AS x(page_id)
  JOIN room_destinations AS dest ON dest.page_id=x.page_id
  WHERE x.page_id<>(p_member).current_page_id AND dest.id IS NOT NULL
)
SELECT coalesce(array_agg(DISTINCT x.page_id ORDER BY x.page_id),ARRAY[]::text[])
FROM eligible_exits AS x
WHERE NOT ink_product.course_is_goal((p_member).session_id,x.destination_page_id,x.destination_revision_id)
  AND NOT ink_product_engine.ink_s4_censored_v1((p_member).session_id,p_member,x.page_id,p_at)
$s5_candidate_body$;
  before_catalog jsonb; after_catalog jsonb;
  before_definition text; candidate_definition text;
  helper record; key_spec record;
BEGIN

  IF current_database()<>'postgres' OR current_setting('server_version')<>'17.6'
    OR current_setting('standard_conforming_strings')<>'on'
    OR (SELECT count(*) FROM supabase_migrations.schema_migrations)<>77
    OR (SELECT max(version) FROM supabase_migrations.schema_migrations)<>'20261201094219'
    OR (SELECT encode(sha256(convert_to(string_agg(version,E'\n' ORDER BY version),'UTF8')),'hex')
        FROM supabase_migrations.schema_migrations) IS DISTINCT FROM 'b1389ed04e986a92cf23389d45c8d60b310b8ebca981735a47a3aca9221de642'
    OR target IS NULL
  THEN RAISE EXCEPTION 'S5_LOST_LINK_PROPOSAL_EXPECTED_DB77'; END IF;


  -- The migration executor reads migration history. The owner has no history access.
  -- Only the pre-existing, admin-only grant is accepted. No new persistent authority.
  IF current_user<>'postgres' OR session_user<>'postgres' OR
     (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) OR
     pg_has_role(current_user,'ink_product_owner','USAGE') OR
     pg_has_role(current_user,'ink_product_owner','SET') OR
     has_schema_privilege(current_user,'ink_product_engine','CREATE') OR
     NOT has_schema_privilege('ink_product_owner','ink_product_engine','CREATE') OR
     NOT EXISTS(SELECT FROM pg_auth_members WHERE roleid='ink_product_owner'::regrole
        AND member=current_user::regrole AND admin_option AND NOT inherit_option AND NOT set_option
        AND grantor='supabase_admin'::regrole) OR
     (SELECT count(*) FROM pg_auth_members WHERE roleid='ink_product_owner'::regrole AND member=current_user::regrole)<>1
  THEN RAISE EXCEPTION 'S5_ROLE_BASELINE_MISMATCH'; END IF;
  memberships:=(SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY m.grantor,m.member),'[]'::jsonb)
       FROM pg_auth_members m WHERE m.roleid='ink_product_owner'::regrole);
  GRANT ink_product_owner TO postgres WITH SET FALSE GRANTED BY postgres;
  GRANT ink_product_owner TO postgres WITH INHERIT TRUE GRANTED BY postgres;
  IF pg_has_role(current_user,'ink_product_owner','SET') OR
     NOT has_schema_privilege(current_user,'ink_product_engine','CREATE')
  THEN RAISE EXCEPTION 'S5_INHERIT_CONTRACT_MISMATCH'; END IF;

  -- Preserve the exact owner, ACL and execution contract reviewed for DB77.
  SELECT to_jsonb(p),pg_get_functiondef(p.oid)
    INTO before_catalog,before_definition
  FROM pg_proc p
  WHERE p.oid=target AND pg_get_userbyid(p.proowner)='ink_product_owner'
    AND p.proacl::text='{ink_product_owner=X/ink_product_owner}'
    AND p.proconfig=ARRAY['search_path=""']
    AND NOT p.prosecdef AND NOT p.proisstrict AND NOT p.proleakproof
    AND p.provolatile='s' AND p.proparallel='u'
    AND p.prolang=(SELECT oid FROM pg_language WHERE lanname='sql');
  IF before_catalog IS NULL OR NOT pg_has_role(current_user,(before_catalog->>'proowner')::oid,'USAGE')
  THEN RAISE EXCEPTION 'S5_LOST_LINK_PROPOSAL_METADATA_OR_OWNERSHIP_CHANGED'; END IF;

  FOR helper IN SELECT * FROM (VALUES
      ('ink_product.course_document(uuid,text)','401138c903da97a58aec437eb5133c18340b45174199bf761e260a7392062f41'),
      ('ink_product.course_exits(uuid,text,text)','8dd6e0516ebb21484559a8ed86de482fb98cb77084fcfb9e76f97c30817dd535'),
      ('ink_product.course_is_goal(uuid,text,text)','d07fe14b6375207d8bceeb64a7684fc49d3e5607e58b2b0ec6347354572041de'),
      ('ink_product.s5_room_pages_v1(uuid)','79f23a3f33847518f6b5e72592266a2cad2769a1ee4536acd2dd5be4f0ab4496'),
      ('ink_product_engine.ink_s4_censored_v1(uuid,ink_product_engine.ink_members_v1,text,timestamp with time zone)','006d8a4acd4169fd51a65f5e945a0129b71704b2793efca1696c60b39e566f0e')
    ) AS d(signature,sha256)
  LOOP
    IF to_regprocedure(helper.signature) IS NULL OR
      encode(sha256(convert_to(pg_get_functiondef(to_regprocedure(helper.signature)),'UTF8')),'hex')
        IS DISTINCT FROM helper.sha256
    THEN RAISE EXCEPTION 'S5_LOST_LINK_PROPOSAL_DEPENDENCY_CHANGED: %',helper.signature; END IF;
  END LOOP;

  -- A scalar course_document result and a set join are interchangeable only
  -- under these immediate, validated, live and usable uniqueness constraints.
  FOR key_spec IN SELECT * FROM (VALUES
      ('ink_product.rooms','rooms_pkey','p',ARRAY['id']::text[]),
      ('ink_product.rooms','rooms_session_id_key','u',ARRAY['session_id']::text[]),
      ('ink_product.wiki_course_pages','wiki_course_pages_pkey','p',ARRAY['binding','page_id']::text[]),
      ('ink_product.free_wiki_pages_v1','free_wiki_pages_v1_pkey','p',ARRAY['room_id','page_id']::text[]),
      ('ink_product.wiki_snapshots','wiki_snapshots_pkey','p',ARRAY['id']::text[])
    ) AS k(relation_name,constraint_name,kind,column_names)
  LOOP
    IF NOT EXISTS(
      SELECT FROM pg_constraint c JOIN pg_index i ON i.indexrelid=c.conindid
      WHERE c.conrelid=to_regclass(key_spec.relation_name) AND c.conname=key_spec.constraint_name
        AND c.contype::text=key_spec.kind AND c.convalidated AND NOT c.condeferrable AND NOT c.condeferred
        AND i.indisunique AND i.indisvalid AND i.indisready AND i.indislive
        AND i.indpred IS NULL AND i.indexprs IS NULL AND i.indnkeyatts=cardinality(key_spec.column_names)
        AND (SELECT array_agg(a.attname::text ORDER BY u.ordinality)
          FROM unnest(c.conkey) WITH ORDINALITY u(attnum,ordinality)
          JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=u.attnum
          WHERE NOT a.attisdropped)=key_spec.column_names)
    THEN RAISE EXCEPTION 'S5_LOST_LINK_PROPOSAL_UNIQUENESS_CHANGED: %',key_spec.constraint_name; END IF;
  END LOOP;
  IF NOT EXISTS(SELECT FROM pg_attribute WHERE attrelid='ink_product.rooms'::regclass
    AND attname='free_wiki' AND atttypid='boolean'::regtype AND attnotnull AND NOT attisdropped)
  THEN RAISE EXCEPTION 'S5_LOST_LINK_PROPOSAL_ROOM_BRANCH_CHANGED'; END IF;

  IF encode(sha256(convert_to(before_definition,'UTF8')),'hex') IS DISTINCT FROM original_sha
  THEN RAISE EXCEPTION 'S5_LOST_LINK_PROPOSAL_APPLY_REQUIRES_EXACT_ORIGINAL'; END IF;
  IF length(before_definition)-length(replace(before_definition,before_catalog->>'prosrc',''))
      <>length(before_catalog->>'prosrc')
  THEN RAISE EXCEPTION 'S5_LOST_LINK_PROPOSAL_SOURCE_ANCHOR_CHANGED'; END IF;
  candidate_definition:=replace(before_definition,before_catalog->>'prosrc',candidate_source);
  IF encode(sha256(convert_to(candidate_definition,'UTF8')),'hex') IS DISTINCT FROM candidate_sha
  THEN RAISE EXCEPTION 'S5_LOST_LINK_PROPOSAL_CANDIDATE_BYTES_CHANGED'; END IF;

  EXECUTE candidate_definition;
  SELECT to_jsonb(p) INTO after_catalog FROM pg_proc p WHERE p.oid=target;
  IF (after_catalog-'prosrc') IS DISTINCT FROM (before_catalog-'prosrc')
    OR pg_get_functiondef(target) IS DISTINCT FROM candidate_definition
    OR encode(sha256(convert_to(pg_get_functiondef(target),'UTF8')),'hex') IS DISTINCT FROM candidate_sha
  THEN RAISE EXCEPTION 'S5_LOST_LINK_PROPOSAL_APPLY_METADATA_OR_DEFINITION_CHANGED'; END IF;

  -- Only our uncommitted grant can be revoked. Check the complete original membership rows.
  REVOKE ink_product_owner FROM postgres GRANTED BY postgres;
  IF memberships IS DISTINCT FROM (SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY m.grantor,m.member),'[]'::jsonb)
       FROM pg_auth_members m WHERE m.roleid='ink_product_owner'::regrole) OR
     pg_has_role(current_user,'ink_product_owner','USAGE') OR
     pg_has_role(current_user,'ink_product_owner','SET') OR
     has_schema_privilege(current_user,'ink_product_engine','CREATE')
  THEN RAISE EXCEPTION 'S5_ROLE_RESTORATION_FAILED'; END IF;
  RAISE NOTICE 'S5_LOST_LINK_PROPOSAL_APPLIED oid=% original_sha256=% candidate_sha256=% metadata_except_prosrc_preserved=true',
    target::oid,original_sha,candidate_sha;
END
$s5_lost_link_proposed_apply$;
