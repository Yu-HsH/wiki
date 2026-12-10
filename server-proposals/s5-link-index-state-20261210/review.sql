-- REVIEW PROPOSAL ONLY: not a migration and not an authorized production change.
-- DB77 baseline: 77 migrations, last 20261201094219, PostgreSQL 17.6.
-- Apply only through the pinned disposable CI container guard, over its Unix socket.
-- Required PGOPTIONS flags:
--   -c app.s5_latency_profile=local-only -c app.s5_link_index_review=local-only
-- Run psql with -X -v ON_ERROR_STOP=1. This file is atomic and deliberately not idempotent.
-- Performance benefit remains unproven until the active-window A/B and equivalence checks pass.

BEGIN;

DO $s5_link_index_review$
DECLARE
  target regprocedure := to_regprocedure(
    'ink_product_engine.ink_s5_navigation_state_v1(uuid,ink_product_engine.ink_members_v1,timestamp with time zone)');
  definition text;
  original_definition text;
  original_metadata jsonb;
  changed_metadata jsonb;
  expected_definition_sha256 constant text :=
    '5e784bfd1247b15d08bd384284f2289de968aa3a5e0d296292d6804de49d524c';
  helper record;
  before_query constant text := $before_query$        ELSE
          SELECT jsonb_build_object('windowId',v_window.window_id,'tier',v_window.tier,$before_query$;
  after_query constant text := $after_query$        ELSE
          -- The member/frame/time predicates are identical to the two helpers.
          -- Preserve JSONB masks; the ? operator also defines object/string/null behavior.
          WITH effect_gates AS MATERIALIZED (
            SELECT ink_product_engine.ink_s4_fixture_id_v1(p_session) AS censor_enabled,
              ink_product_engine.ink_s5_enabled_v1(p_session) AS trap_enabled
          ),
          frame_effects AS MATERIALIZED (
            SELECT e.kind,e.payload,e.expires_at,e.closed_at
            FROM ink_product_engine.ink_s4_effects_v1 e
            WHERE e.session_id=p_session AND p_member.session_id=p_session
              AND e.participant_id=p_member.participant_id AND e.owner_epoch=p_member.owner_epoch
              AND e.progress_version=p_member.progress_version AND e.page_id=p_member.current_page_id
              AND e.revision_id=p_member.current_revision_id AND e.starts_at<=p_at
              AND e.kind IN ('censor','trap_seal')
          ),
          censor_masks AS MATERIALIZED (
            SELECT CASE WHEN p_at<(e.payload->>'phase2At')::timestamptz OR e.payload->>'phase2At' IS NULL
              THEN e.payload->'phase1' ELSE e.payload->'phase2' END AS mask
            FROM frame_effects e CROSS JOIN effect_gates g
            WHERE e.kind='censor' AND g.censor_enabled
              AND p_at<e.expires_at AND (e.closed_at IS NULL OR p_at<e.closed_at)
          ),
          trap_destinations AS MATERIALIZED (
            SELECT e.payload->>'destinationPageId' AS destination
            FROM frame_effects e CROSS JOIN effect_gates g
            WHERE e.kind='trap_seal' AND g.trap_enabled
              AND p_member.player_status='playing' AND e.closed_at IS NULL
            -- The original trap_sealed helper has no expires_at comparison.
          )
          SELECT jsonb_build_object('windowId',v_window.window_id,'tier',v_window.tier,$after_query$;
  before_blocked constant text := $before_blocked$              'blocked',ink_product_engine.ink_s4_censored_v1(p_session,p_member,l.page_id,p_at)
                OR ink_product_engine.ink_s5_trap_sealed_v1(p_session,p_member,l.page_id,p_at),$before_blocked$;
  after_blocked constant text := $after_blocked$              'blocked',EXISTS (SELECT FROM censor_masks c WHERE c.mask ? l.page_id)
                OR EXISTS (SELECT FROM trap_destinations t WHERE t.destination=l.page_id),$after_blocked$;
BEGIN
  IF current_setting('app.s5_latency_profile',true) IS DISTINCT FROM 'local-only'
    OR current_setting('app.s5_link_index_review',true) IS DISTINCT FROM 'local-only'
    OR inet_server_addr() IS NOT NULL
    OR current_database()<>'postgres'
    OR session_user NOT IN ('postgres','supabase_admin')
    OR current_setting('server_version')<>'17.6'
    OR NOT coalesce((SELECT rolsuper FROM pg_roles WHERE rolname=current_user),false)
  THEN
    RAISE EXCEPTION 'S5_LINK_INDEX_REVIEW_LOCAL_SOCKET_GUARD';
  END IF;

  IF (SELECT count(*) FROM supabase_migrations.schema_migrations)<>77
    OR (SELECT max(version) FROM supabase_migrations.schema_migrations)<>'20261201094219'
    OR target IS NULL
  THEN
    RAISE EXCEPTION 'S5_LINK_INDEX_REVIEW_EXPECTED_DB77';
  END IF;

  SELECT pg_get_functiondef(p.oid),to_jsonb(p)-'prosrc'
    INTO original_definition,original_metadata
  FROM pg_proc p
  WHERE p.oid=target
    AND pg_get_userbyid(p.proowner)='ink_product_owner'
    AND p.proacl::text='{ink_product_owner=X/ink_product_owner}'
    AND p.proconfig=ARRAY['search_path=""']
    AND NOT p.prosecdef AND NOT p.proisstrict AND NOT p.proleakproof
    AND p.provolatile='s' AND p.proparallel='u'
    AND p.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql');
  IF original_definition IS NULL OR
    encode(sha256(convert_to(original_definition,'UTF8')),'hex')<>expected_definition_sha256
  THEN
    RAISE EXCEPTION 'S5_LINK_INDEX_REVIEW_BASELINE_DEFINITION_OR_METADATA_CHANGED';
  END IF;

  -- Copying a predicate is safe only while its source helper is the reviewed DB77 definition.
  FOR helper IN
    SELECT * FROM (VALUES
      ('ink_product_engine.ink_s4_censored_v1(uuid,ink_product_engine.ink_members_v1,text,timestamp with time zone)',
       '006d8a4acd4169fd51a65f5e945a0129b71704b2793efca1696c60b39e566f0e'),
      ('ink_product_engine.ink_s5_trap_sealed_v1(uuid,ink_product_engine.ink_members_v1,text,timestamp with time zone)',
       'dc9e4ac561386bc91926f4de9bab3e26179c16e8203b76c48bfc1810a94c70f3')
    ) AS source(signature,definition_sha256)
  LOOP
    IF to_regprocedure(helper.signature) IS NULL OR
      encode(sha256(convert_to(pg_get_functiondef(to_regprocedure(helper.signature)),'UTF8')),'hex')
        IS DISTINCT FROM helper.definition_sha256
    THEN
      RAISE EXCEPTION 'S5_LINK_INDEX_REVIEW_HELPER_CHANGED: %',helper.signature;
    END IF;
  END LOOP;

  IF length(original_definition)-length(replace(original_definition,before_query,''))<>length(before_query)
    OR length(original_definition)-length(replace(original_definition,before_blocked,''))<>length(before_blocked)
  THEN
    RAISE EXCEPTION 'S5_LINK_INDEX_REVIEW_ANCHOR_CHANGED';
  END IF;
  definition := replace(replace(original_definition,before_query,after_query),before_blocked,after_blocked);
  EXECUTE definition;

  -- CREATE OR REPLACE must alter prosrc only: preserve OID, owner, ACL, signature,
  -- security mode, search_path, volatility, parallel mode, costs and every other pg_proc field.
  SELECT to_jsonb(p)-'prosrc' INTO changed_metadata FROM pg_proc p WHERE p.oid=target;
  IF changed_metadata IS DISTINCT FROM original_metadata THEN
    RAISE EXCEPTION 'S5_LINK_INDEX_REVIEW_FUNCTION_METADATA_CHANGED';
  END IF;
  IF pg_get_functiondef(target) IS DISTINCT FROM definition THEN
    RAISE EXCEPTION 'S5_LINK_INDEX_REVIEW_UNEXPECTED_RECREATED_DEFINITION';
  END IF;

  RAISE NOTICE 'S5_LINK_INDEX_REVIEW_APPLIED_LOCAL_ONLY baseline_sha256=% candidate_sha256=%',
    expected_definition_sha256,
    encode(sha256(convert_to(pg_get_functiondef(target),'UTF8')),'hex');
END
$s5_link_index_review$;

COMMIT;
