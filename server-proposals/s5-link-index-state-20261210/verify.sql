-- DISPOSABLE LOCAL DB77 ONLY. Invoke through the existing pinned CI/container guard.
-- Required GUCs: app.s5_latency_profile=local-only, app.s5_link_index_review=local-only.
-- psql variables: s5_review_room=<50-link fixture room UUID>; optional s5_review_actor=<UUID>.
-- The original alias remains in this psql session for paired A/B; candidate remains installed.
-- All verification fixture writes roll back. The caller must restore the original or destroy the stack.
-- For stdin execution, inline review.sql at the single include line below (no path override).
\set ON_ERROR_STOP on

DO $guard$
BEGIN
  IF current_setting('app.s5_latency_profile',true) IS DISTINCT FROM 'local-only'
    OR current_setting('app.s5_link_index_review',true) IS DISTINCT FROM 'local-only'
    OR inet_server_addr() IS NOT NULL OR current_database()<>'postgres'
    OR session_user NOT IN ('postgres','supabase_admin')
    OR current_setting('server_version')<>'17.6'
    OR NOT coalesce((SELECT rolsuper FROM pg_roles WHERE rolname=current_user),false)
    OR (SELECT count(*) FROM supabase_migrations.schema_migrations)<>77
    OR (SELECT max(version) FROM supabase_migrations.schema_migrations)<>'20261201094219'
  THEN RAISE EXCEPTION 'S5_LINK_INDEX_VERIFY_LOCAL_DB77_GUARD'; END IF;
END
$guard$;

SELECT set_config('app.s5_review_room', :'s5_review_room', false) AS review_room_setting \gset
\if :{?s5_review_actor}
SELECT set_config('app.s5_review_actor', :'s5_review_actor', false) AS review_actor_setting \gset
\else
SELECT set_config('app.s5_review_actor',
  (SELECT host_actor::text FROM ink_product.rooms WHERE id=current_setting('app.s5_review_room')::uuid),
  false) AS review_actor_setting \gset
\endif

CREATE TEMP TABLE s5_link_index_review_source (
  original_definition text NOT NULL, original_metadata jsonb NOT NULL,
  baseline_sha256 text NOT NULL
);

DO $copy_baseline$
DECLARE
  target regprocedure := 'ink_product_engine.ink_s5_navigation_state_v1(uuid,ink_product_engine.ink_members_v1,timestamptz)'::regprocedure;
  original_definition text := pg_get_functiondef(target);
  original_metadata jsonb;
  copied_metadata jsonb;
  temporary_schema text;
  old_header constant text := 'CREATE OR REPLACE FUNCTION ink_product_engine.ink_s5_navigation_state_v1(';
  new_header constant text := 'CREATE OR REPLACE FUNCTION pg_temp.s5_navigation_state_baseline_v1(';
  baseline_sha constant text := '5e784bfd1247b15d08bd384284f2289de968aa3a5e0d296292d6804de49d524c';
BEGIN
  IF encode(sha256(convert_to(original_definition,'UTF8')),'hex')<>baseline_sha
    OR length(original_definition)-length(replace(original_definition,old_header,''))<>length(old_header)
    OR to_regprocedure('pg_temp.s5_navigation_state_baseline_v1(uuid,ink_product_engine.ink_members_v1,timestamptz)') IS NOT NULL
  THEN RAISE EXCEPTION 'S5_LINK_INDEX_VERIFY_EXPECTED_UNMODIFIED_BASELINE'; END IF;
  SELECT to_jsonb(p) INTO original_metadata FROM pg_proc p WHERE p.oid=target;
  INSERT INTO pg_temp.s5_link_index_review_source VALUES(original_definition,original_metadata,baseline_sha);
  EXECUTE replace(original_definition,old_header,new_header);
  ALTER FUNCTION pg_temp.s5_navigation_state_baseline_v1(uuid,ink_product_engine.ink_members_v1,timestamptz)
    OWNER TO ink_product_owner;
  REVOKE ALL ON FUNCTION pg_temp.s5_navigation_state_baseline_v1(uuid,ink_product_engine.ink_members_v1,timestamptz)
    FROM PUBLIC,anon,authenticated,service_role;
  GRANT EXECUTE ON FUNCTION pg_temp.s5_navigation_state_baseline_v1(uuid,ink_product_engine.ink_members_v1,timestamptz)
    TO ink_product_owner;
  SELECT nspname INTO temporary_schema FROM pg_namespace WHERE oid=pg_my_temp_schema();
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO ink_product_owner',temporary_schema);
  SELECT to_jsonb(p) INTO copied_metadata FROM pg_proc p WHERE p.oid=
    'pg_temp.s5_navigation_state_baseline_v1(uuid,ink_product_engine.ink_members_v1,timestamptz)'::regprocedure;
  IF (copied_metadata-ARRAY['oid','proname','pronamespace'])
    IS DISTINCT FROM (original_metadata-ARRAY['oid','proname','pronamespace'])
  THEN RAISE EXCEPTION 'S5_LINK_INDEX_VERIFY_BASELINE_COPY_METADATA_CHANGED'; END IF;
END
$copy_baseline$;

\ir review.sql

BEGIN;
SET LOCAL statement_timeout='60s';
SET CONSTRAINTS ALL IMMEDIATE;
CREATE TEMP TABLE s5_link_index_equivalence_results (
  name text PRIMARY KEY, passed boolean NOT NULL, entries integer NOT NULL,
  blocked integer NOT NULL, input_time timestamptz NOT NULL,
  baseline_json_sha256 text NOT NULL, candidate_json_sha256 text NOT NULL
);

DO $equivalence$
DECLARE
  room_id uuid := current_setting('app.s5_review_room')::uuid;
  actor_id uuid := current_setting('app.s5_review_actor')::uuid;
  room ink_product.rooms;
  member ink_product_engine.ink_members_v1;
  other_member ink_product_engine.ink_members_v1;
  read_member ink_product_engine.ink_members_v1;
  effect_member ink_product_engine.ink_members_v1;
  current_snapshot ink_product.wiki_snapshots;
  other_snapshot uuid;
  receipts uuid[];
  link_ids text[];
  input_time timestamptz := date_trunc('milliseconds',clock_timestamp());
  test jsonb;
  case_list constant jsonb := $cases$[{"name":"normal-no-effects","b1":false,"b2":false},{"name":"enhanced-sections-and-fallback","tier":"enhanced","b1":false,"b2":false},{"name":"weakened-hidden-link","tier":"weakened","hideFirst":true,"b2":false},{"name":"no-window","noLink":true,"expectedLink":false},{"name":"window-before-start","windowStart":1,"windowEnd":21,"expectedLink":false},{"name":"window-at-start","windowStart":0,"windowEnd":20,"b1":false},{"name":"window-at-expiry","windowStart":-20,"windowEnd":0,"expectedLink":false},{"name":"window-after-expiry","windowStart":-21,"windowEnd":-1,"expectedLink":false},{"name":"window-wrong-snapshot","windowSnapshotWrong":true,"expectedLink":false},{"name":"window-wrong-progress","windowProgressWrong":true,"expectedLink":false},{"name":"wrong-request-actor","wrongActor":true,"expectedLink":false},{"name":"wrong-session-argument","wrongSession":true,"expectedLink":false},{"name":"member-not-playing","memberStatus":"retired","expectedLink":false},{"name":"member-wrong-owner-epoch","memberEpochWrong":true,"expectedLink":false},{"name":"member-wrong-progress","memberProgressWrong":true,"expectedLink":false},{"name":"member-wrong-page","memberPageWrong":true,"expectedLink":false},{"name":"member-wrong-revision","memberRevisionWrong":true,"expectedLink":false},{"name":"search-only-before-availability","noLink":true,"withSearch":true,"expectedLink":false,"expectedSearch":true},{"name":"search-and-link-before-availability","withSearch":true,"expectedSearch":true,"b1":false},{"name":"search-and-link-after-availability","withSearch":true,"searchAvailable":-1,"expectedSearch":true,"b1":false},{"name":"censor-phase-before","effect":"censor","phase":"before","b1":true,"b2":false},{"name":"censor-phase-at","effect":"censor","phase":"at","b1":false,"b2":true},{"name":"censor-phase-after","effect":"censor","phase":"after","b1":false,"b2":true},{"name":"censor-phase-null","effect":"censor","phase":"null","b1":true,"b2":false},{"name":"censor-phase-missing","effect":"censor","phase":"missing","b1":true,"b2":false},{"name":"censor-array-mask","effect":"censor","mask":"array","b1":true,"b2":false},{"name":"censor-object-mask","effect":"censor","mask":"object","b1":true,"b2":false},{"name":"censor-string-mask","effect":"censor","mask":"string","b1":true,"b2":false},{"name":"censor-null-mask","effect":"censor","mask":"null","b1":false,"b2":false},{"name":"censor-missing-mask","effect":"censor","mask":"missing","b1":false,"b2":false},{"name":"censor-before-start","effect":"censor","effectStart":1,"b1":false},{"name":"censor-at-start","effect":"censor","effectStart":0,"b1":true},{"name":"censor-at-expiry","effect":"censor","effectEnd":0,"b1":false},{"name":"censor-after-expiry","effect":"censor","effectEnd":-1,"b1":false},{"name":"censor-closed-future","effect":"censor","closed":1,"b1":true},{"name":"censor-closed-at","effect":"censor","closed":0,"b1":false},{"name":"censor-closed-past","effect":"censor","closed":-1,"b1":false},{"name":"censor-wrong-participant","effect":"censor","effectParticipantWrong":true,"b1":false},{"name":"censor-wrong-progress","effect":"censor","effectProgressWrong":true,"b1":false},{"name":"censor-wrong-page","effect":"censor","effectPageWrong":true,"b1":false},{"name":"censor-wrong-revision","effect":"censor","effectRevisionWrong":true,"b1":false},{"name":"censor-multiple-masks","effect":"censor","secondCensor":true,"b1":true,"b2":true},{"name":"trap-active","effect":"trap_seal","b1":true,"b2":false},{"name":"trap-before-start","effect":"trap_seal","effectStart":1,"b1":false},{"name":"trap-at-start","effect":"trap_seal","effectStart":0,"b1":true},{"name":"trap-expired-but-open","effect":"trap_seal","effectEnd":-1,"b1":true},{"name":"trap-closed-future","effect":"trap_seal","closed":1,"b1":false},{"name":"trap-closed-at","effect":"trap_seal","closed":0,"b1":false},{"name":"trap-closed-past","effect":"trap_seal","closed":-1,"b1":false},{"name":"trap-wrong-participant","effect":"trap_seal","effectParticipantWrong":true,"b1":false},{"name":"trap-wrong-progress","effect":"trap_seal","effectProgressWrong":true,"b1":false},{"name":"trap-wrong-page","effect":"trap_seal","effectPageWrong":true,"b1":false},{"name":"trap-wrong-revision","effect":"trap_seal","effectRevisionWrong":true,"b1":false},{"name":"censor-and-trap-or","effect":"both","b1":true,"b2":true}]$cases$::jsonb;
  case_name text;
  tier text;
  claim_actor uuid;
  call_session uuid;
  effect_kind text;
  effect_payload jsonb;
  phase_mask jsonb;
  effect_start timestamptz;
  effect_end timestamptz;
  effect_closed timestamptz;
  before_json jsonb;
  after_json jsonb;
  witness boolean;
  link_expected boolean;
  search_expected boolean;
  expected_count integer;
  actual_count integer;
  actual_blocked integer;
BEGIN
  SELECT * INTO STRICT room FROM ink_product.rooms WHERE id=room_id AND phase='playing';
  IF NOT room.free_wiki OR room.binding->>'rulesVersion'<>'ink-s5-test-v1' THEN
    RAISE EXCEPTION 'S5_LINK_INDEX_VERIFY_EXPECTED_SYNTHETIC_FREE_WIKI_ROOM';
  END IF;
  SELECT * INTO STRICT member FROM ink_product_engine.ink_members_v1
    WHERE session_id=room.session_id AND user_id=actor_id AND player_status='playing';
  SELECT * INTO STRICT other_member FROM ink_product_engine.ink_members_v1
    WHERE session_id=room.session_id AND participant_id<>member.participant_id
    ORDER BY participant_id LIMIT 1;
  current_snapshot := ink_product.course_document(room.session_id,member.current_page_id);
  IF current_snapshot.id IS NULL OR current_snapshot.revision_id<>member.current_revision_id THEN
    RAISE EXCEPTION 'S5_LINK_INDEX_VERIFY_CURRENT_FRAME_MISSING';
  END IF;
  SELECT snapshot_id INTO STRICT other_snapshot FROM ink_product.s5_room_pages_v1(room_id)
    WHERE snapshot_id<>current_snapshot.id ORDER BY snapshot_id LIMIT 1;
  SELECT array_agg(l.page_id ORDER BY l.page_id) INTO link_ids
    FROM ink_product.s5_document_links_v1(room_id,current_snapshot.id) l
    WHERE l.page_id IN (SELECT ink_product.course_exits(room.session_id,current_snapshot.page_id,current_snapshot.revision_id));
  IF cardinality(link_ids) IS DISTINCT FROM 50 THEN
    RAISE EXCEPTION 'S5_LINK_INDEX_VERIFY_REQUIRES_50_LINK_FIXTURE: %',cardinality(link_ids);
  END IF;
  -- Source and window/effect fixtures belong to this synthetic actor only.
  -- All modifications are in the transaction that is rolled back below.
  DELETE FROM ink_product_engine.ink_s5_navigation_windows_v1
    WHERE session_id=room.session_id AND participant_id=member.participant_id;
  SELECT array_agg(receipt_id ORDER BY receipt_id) INTO receipts FROM (
    SELECT r.receipt_id FROM ink_product_engine.ink_receipts_v1 r
    WHERE r.session_id=room.session_id AND NOT EXISTS (
      SELECT FROM ink_product_engine.ink_s5_navigation_windows_v1 w
      WHERE w.session_id=r.session_id AND w.window_id=r.receipt_id)
    ORDER BY r.receipt_id LIMIT 2
  ) available_receipts;
  IF cardinality(receipts) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'S5_LINK_INDEX_VERIFY_REQUIRES_TWO_EXISTING_RECEIPTS';
  END IF;
  INSERT INTO ink_product_engine.ink_s5_search_documents_v1(snapshot_id,document_hash,text_nodes,link_sections)
    VALUES(current_snapshot.id,encode(sha256(convert_to('local-equivalence-document','UTF8')),'hex'),
      ARRAY['local equivalence search text'],jsonb_build_object(link_ids[1],'검증 절'))
    ON CONFLICT(snapshot_id) DO UPDATE SET document_hash=excluded.document_hash,
      text_nodes=excluded.text_nodes,link_sections=excluded.link_sections;

  FOR test IN SELECT value FROM jsonb_array_elements(case_list)
  LOOP
    case_name := test->>'name';
    tier := coalesce(test->>'tier','normal');
    link_expected := coalesce((test->>'expectedLink')::boolean,true);
    search_expected := coalesce((test->>'expectedSearch')::boolean,false);
    read_member := member;
    IF coalesce((test->>'memberEpochWrong')::boolean,false) THEN read_member.owner_epoch:=read_member.owner_epoch+1; END IF;
    IF coalesce((test->>'memberProgressWrong')::boolean,false) THEN read_member.progress_version:=read_member.progress_version+1; END IF;
    IF coalesce((test->>'memberPageWrong')::boolean,false) THEN read_member.current_page_id:='999999999999999991'; END IF;
    IF coalesce((test->>'memberRevisionWrong')::boolean,false) THEN read_member.current_revision_id:='999999999999999992'; END IF;
    IF test ? 'memberStatus' THEN read_member.player_status:=test->>'memberStatus'; END IF;
    claim_actor := CASE WHEN coalesce((test->>'wrongActor')::boolean,false) THEN other_member.user_id ELSE actor_id END;
    call_session := CASE WHEN coalesce((test->>'wrongSession')::boolean,false) THEN gen_random_uuid() ELSE room.session_id END;

    DELETE FROM ink_product_engine.ink_s5_navigation_windows_v1
      WHERE session_id=room.session_id AND participant_id=member.participant_id;
    DELETE FROM ink_product_engine.ink_s4_effects_v1
      WHERE session_id=room.session_id AND participant_id IN(member.participant_id,other_member.participant_id)
        AND kind IN('censor','trap_seal');

    IF NOT coalesce((test->>'noLink')::boolean,false) THEN
      INSERT INTO ink_product_engine.ink_s5_navigation_windows_v1(
        session_id,participant_id,owner_epoch,window_id,kind,tier,snapshot_id,progress_version,
        starts_at,expires_at,success_limit,used_successes,hidden_page_ids)
      VALUES(room.session_id,member.participant_id,member.owner_epoch,receipts[1],'link_index',tier,
        CASE WHEN coalesce((test->>'windowSnapshotWrong')::boolean,false) THEN other_snapshot ELSE current_snapshot.id END,
        member.progress_version+CASE WHEN coalesce((test->>'windowProgressWrong')::boolean,false) THEN 1 ELSE 0 END,
        input_time+make_interval(secs=>coalesce((test->>'windowStart')::double precision,-1)),
        input_time+make_interval(secs=>coalesce((test->>'windowEnd')::double precision,20)),0,0,
        CASE WHEN coalesce((test->>'hideFirst')::boolean,false) THEN ARRAY[link_ids[1]] ELSE ARRAY[]::text[] END);
    END IF;
    IF coalesce((test->>'withSearch')::boolean,false) THEN
      INSERT INTO ink_product_engine.ink_s5_navigation_windows_v1(
        session_id,participant_id,owner_epoch,window_id,kind,tier,snapshot_id,progress_version,
        starts_at,expires_at,success_limit,used_successes,last_query,last_count,available_at)
      VALUES(room.session_id,member.participant_id,member.owner_epoch,receipts[2],'search','enhanced',current_snapshot.id,
        member.progress_version,input_time-interval '1 second',input_time+interval '15 seconds',3,1,'검증',7,
        input_time+make_interval(secs=>coalesce((test->>'searchAvailable')::double precision,1)));
    END IF;

    IF test ? 'effect' THEN
      effect_member := CASE WHEN coalesce((test->>'effectParticipantWrong')::boolean,false) THEN other_member ELSE member END;
      effect_start := input_time+make_interval(secs=>coalesce((test->>'effectStart')::double precision,-30));
      effect_end := input_time+make_interval(secs=>coalesce((test->>'effectEnd')::double precision,30));
      effect_closed := CASE WHEN test ? 'closed' THEN input_time+make_interval(secs=>(test->>'closed')::double precision) END;
      FOR effect_kind IN SELECT value FROM jsonb_array_elements_text(
        CASE WHEN test->>'effect'='both' THEN '["censor","trap_seal"]'::jsonb ELSE jsonb_build_array(test->>'effect') END)
      LOOP
        IF effect_kind='censor' THEN
          phase_mask := CASE coalesce(test->>'mask','array')
            WHEN 'object' THEN jsonb_build_object(link_ids[1],true)
            WHEN 'string' THEN to_jsonb(link_ids[1])
            WHEN 'null' THEN 'null'::jsonb
            ELSE jsonb_build_array(link_ids[1]) END;
          effect_payload := jsonb_build_object('phase1',phase_mask,'phase2',jsonb_build_array(link_ids[2]));
          IF test->>'mask'='missing' THEN effect_payload:=effect_payload-'phase1'; END IF;
          CASE coalesce(test->>'phase','missing')
            WHEN 'before' THEN effect_payload:=effect_payload||jsonb_build_object('phase2At',input_time+interval '1 second');
            WHEN 'at' THEN effect_payload:=effect_payload||jsonb_build_object('phase2At',input_time);
            WHEN 'after' THEN effect_payload:=effect_payload||jsonb_build_object('phase2At',input_time-interval '1 second');
            WHEN 'null' THEN effect_payload:=effect_payload||jsonb_build_object('phase2At',NULL);
            ELSE NULL;
          END CASE;
        ELSE
          effect_payload:=jsonb_build_object('destinationPageId',
            CASE WHEN test->>'effect'='both' THEN link_ids[2] ELSE link_ids[1] END);
        END IF;
        INSERT INTO ink_product_engine.ink_s4_effects_v1(
          session_id,effect_id,participant_id,owner_epoch,kind,starts_at,expires_at,
          progress_version,page_id,revision_id,payload,opened_receipt_id,closed_at,closed_receipt_id)
        VALUES(room.session_id,gen_random_uuid(),effect_member.participant_id,effect_member.owner_epoch,effect_kind,effect_start,effect_end,
          member.progress_version+CASE WHEN coalesce((test->>'effectProgressWrong')::boolean,false) THEN 1 ELSE 0 END,
          CASE WHEN coalesce((test->>'effectPageWrong')::boolean,false) THEN '999999999999999991' ELSE member.current_page_id END,
          CASE WHEN coalesce((test->>'effectRevisionWrong')::boolean,false) THEN '999999999999999992' ELSE member.current_revision_id END,
          effect_payload,receipts[1],effect_closed,CASE WHEN effect_closed IS NOT NULL THEN receipts[1] END);
        IF coalesce((test->>'secondCensor')::boolean,false) AND effect_kind='censor' THEN
          INSERT INTO ink_product_engine.ink_s4_effects_v1(
            session_id,effect_id,participant_id,owner_epoch,kind,starts_at,expires_at,
            progress_version,page_id,revision_id,payload,opened_receipt_id)
          VALUES(room.session_id,gen_random_uuid(),member.participant_id,member.owner_epoch,'censor',effect_start,effect_end,
            member.progress_version,member.current_page_id,member.current_revision_id,
            jsonb_build_object('phase1',jsonb_build_array(link_ids[2])),receipts[1]);
        END IF;
      END LOOP;
    END IF;

    PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',claim_actor,'role','authenticated')::text,true);
    PERFORM set_config('request.jwt.claim.sub',claim_actor::text,true);
    -- Match the original invoker security/RLS context of the public owner wrapper.
    EXECUTE 'SET LOCAL ROLE ink_product_owner';
    before_json := pg_temp.s5_navigation_state_baseline_v1(call_session,read_member,input_time);
    after_json := ink_product_engine.ink_s5_navigation_state_v1(call_session,read_member,input_time);
    EXECUTE 'RESET ROLE';
    IF before_json IS DISTINCT FROM after_json THEN
      RAISE EXCEPTION 'S5_LINK_INDEX_EQUIVALENCE_MISMATCH: % baseline=% candidate=%',case_name,before_json,after_json;
    END IF;
    IF (jsonb_typeof(after_json->'linkIndex')='object') IS DISTINCT FROM link_expected
      OR (jsonb_typeof(after_json->'search')='object') IS DISTINCT FROM search_expected
    THEN RAISE EXCEPTION 'S5_LINK_INDEX_EQUIVALENCE_BRANCH_WITNESS: %',case_name; END IF;
    actual_count:=jsonb_array_length(coalesce(after_json#>'{linkIndex,entries}','[]'::jsonb));
    IF link_expected THEN
      expected_count:=cardinality(link_ids)-CASE WHEN coalesce((test->>'hideFirst')::boolean,false) THEN 1 ELSE 0 END;
      IF after_json#>>'{linkIndex,windowId}' IS DISTINCT FROM receipts[1]::text
        OR after_json#>>'{linkIndex,tier}' IS DISTINCT FROM tier
        OR after_json#>>'{linkIndex,snapshotId}' IS DISTINCT FROM current_snapshot.id::text
        OR after_json#>>'{linkIndex,progressVersion}' IS DISTINCT FROM member.progress_version::text
        OR actual_count<>expected_count
      THEN RAISE EXCEPTION 'S5_LINK_INDEX_EQUIVALENCE_FRAME_CARDINALITY_WITNESS: %',case_name; END IF;
      IF test ? 'b1' THEN
        SELECT (entry->>'blocked')::boolean INTO witness
          FROM jsonb_array_elements(after_json#>'{linkIndex,entries}') entry WHERE entry->>'pageId'=link_ids[1];
        IF witness IS DISTINCT FROM (test->>'b1')::boolean THEN
          RAISE EXCEPTION 'S5_LINK_INDEX_EQUIVALENCE_BLOCKED_WITNESS_A: % actual=% expected=%',case_name,witness,test->>'b1';
        END IF;
      END IF;
      IF test ? 'b2' THEN
        SELECT (entry->>'blocked')::boolean INTO witness
          FROM jsonb_array_elements(after_json#>'{linkIndex,entries}') entry WHERE entry->>'pageId'=link_ids[2];
        IF witness IS DISTINCT FROM (test->>'b2')::boolean THEN
          RAISE EXCEPTION 'S5_LINK_INDEX_EQUIVALENCE_BLOCKED_WITNESS_B: % actual=% expected=%',case_name,witness,test->>'b2';
        END IF;
      END IF;
      IF tier='enhanced' AND (
        (SELECT entry->>'section' FROM jsonb_array_elements(after_json#>'{linkIndex,entries}') entry WHERE entry->>'pageId'=link_ids[1]) IS DISTINCT FROM '검증 절'
        OR (SELECT entry->>'section' FROM jsonb_array_elements(after_json#>'{linkIndex,entries}') entry WHERE entry->>'pageId'=link_ids[2]) IS DISTINCT FROM '기타')
      THEN RAISE EXCEPTION 'S5_LINK_INDEX_EQUIVALENCE_SECTION_WITNESS: %',case_name; END IF;
      IF coalesce((test->>'hideFirst')::boolean,false) AND EXISTS(
        SELECT FROM jsonb_array_elements(after_json#>'{linkIndex,entries}') entry WHERE entry->>'pageId'=link_ids[1])
      THEN RAISE EXCEPTION 'S5_LINK_INDEX_EQUIVALENCE_HIDDEN_WITNESS: %',case_name; END IF;
    END IF;
    IF search_expected THEN
      IF after_json#>>'{search,windowId}' IS DISTINCT FROM receipts[2]::text
        OR after_json#>>'{search,snapshotId}' IS DISTINCT FROM current_snapshot.id::text
        OR after_json#>>'{search,lastResult,query}' IS DISTINCT FROM '검증'
        OR after_json#>'{search,lastResult,count}' IS DISTINCT FROM
          (CASE WHEN coalesce((test->>'searchAvailable')::double precision,1)<=0 THEN '7'::jsonb ELSE 'null'::jsonb END)
      THEN RAISE EXCEPTION 'S5_LINK_INDEX_EQUIVALENCE_SEARCH_WITNESS: %',case_name; END IF;
    END IF;
    SELECT count(*) INTO actual_blocked FROM jsonb_array_elements(coalesce(after_json#>'{linkIndex,entries}','[]'::jsonb)) entry
      WHERE (entry->>'blocked')::boolean;
    INSERT INTO pg_temp.s5_link_index_equivalence_results VALUES(
      case_name,true,actual_count,actual_blocked,input_time,
      encode(sha256(convert_to(before_json::text,'UTF8')),'hex'),
      encode(sha256(convert_to(after_json::text,'UTF8')),'hex'));
  END LOOP;
  IF (SELECT count(*) FROM pg_temp.s5_link_index_equivalence_results)<>jsonb_array_length(case_list) THEN
    RAISE EXCEPTION 'S5_LINK_INDEX_EQUIVALENCE_CASES_INCOMPLETE';
  END IF;
END
$equivalence$;

SELECT jsonb_build_object(
  'type','s5-link-index-equivalence','allPassed',bool_and(passed),'caseCount',count(*),
  'baselineAlias','pg_temp.s5_navigation_state_baseline_v1(uuid,ink_product_engine.ink_members_v1,timestamptz)',
  'fixedAt',min(input_time),'room',current_setting('app.s5_review_room'),
  'baselineDefinitionSha256',(SELECT baseline_sha256 FROM pg_temp.s5_link_index_review_source),
  'candidateDefinitionSha256',encode(sha256(convert_to(pg_get_functiondef(
    'ink_product_engine.ink_s5_navigation_state_v1(uuid,ink_product_engine.ink_members_v1,timestamptz)'::regprocedure),'UTF8')),'hex'),
  'results',jsonb_agg(to_jsonb(r) ORDER BY name)
) FROM pg_temp.s5_link_index_equivalence_results r;
ROLLBACK;
