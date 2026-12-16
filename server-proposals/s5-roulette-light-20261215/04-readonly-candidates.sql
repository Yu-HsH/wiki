-- 2026-12-16. Disposable PostgreSQL 17.6 DB78 only; caller owns transaction.
-- D applies after A+C and state/trap integration. B is not included.
-- Caller already owns the session row lock. Restore the original candidates
-- definition and drop s5_ci_auto_readonly_v1 to undo. No game rules change.
DO $s5_readonly_candidates_apply$
DECLARE
  prior_role text := current_setting('role');
  candidate_id oid := 'ink_product_engine.ink_s5_phase1_auto_candidates_v1(ink_product_engine.ink_members_v1,uuid,integer,text[],timestamptz)'::regprocedure;
  helper_sig constant text := 'ink_product_engine.s5_ci_auto_readonly_v1(ink_product_engine.ink_members_v1,uuid,integer,text[],timestamptz)';
  before_def text := pg_get_functiondef(candidate_id);
  before_body text; before_meta jsonb; after_meta jsonb;
  dependency record; actual_hash text; newline text; patched text;
  helper_body text := $readonly_body$
DECLARE
  m ink_product_engine.ink_members_v1;
  s ink_product_engine.ink_sessions_v1;
  t ink_product_engine.ink_members_v1;
  due_round bigint; window_ms integer; blocked boolean; eligible boolean; item text;
  decisions jsonb := '{}'::jsonb;
BEGIN
  -- Missing keys mean fallback, never rejection. Only phase2 is covered.
  IF p_parent IS NULL OR p_ordinal IS NULL OR p_ordinal NOT IN (1,2)
     OR p_at IS NULL OR NOT isfinite(p_at) OR p_at>clock_timestamp()
     OR current_setting('transaction_isolation')<>'read committed'
  THEN RETURN decisions; END IF;
  -- The supplied composite may be stale after the parent debit/first effect.
  SELECT e.* INTO m FROM ink_product_engine.ink_members_v1 e
    WHERE (e.session_id,e.participant_id,e.owner_epoch)=
      (p_member.session_id,p_member.participant_id,p_member.owner_epoch)
      AND e.member_role='player' AND e.player_status='playing';
  IF NOT FOUND OR m.user_id IS DISTINCT FROM ink_product.request_actor_v1()
     OR NOT ink_product_engine.ink_s5_phase1_enabled_v1(m.session_id)
     OR NOT ink_product_engine.ink_s5_phase2_enabled_v1(m.session_id)
     OR NOT ink_product_engine.ink_s5_enabled_v1(m.session_id)
  THEN RETURN decisions; END IF;
  SELECT e.* INTO s FROM ink_product_engine.ink_sessions_v1 e
    WHERE e.session_id=m.session_id AND ink_product_engine.ink_s4_matches_v1(e)
      AND e.lifecycle_state='playing' AND e.started_at<=p_at;
  IF NOT FOUND THEN RETURN decisions; END IF;
  SELECT p.warning_window_ms INTO window_ms
    FROM ink_product.rooms r JOIN ink_product.policies p USING(binding)
    WHERE r.session_id=m.session_id;
  IF NOT FOUND OR window_ms IS NULL OR window_ms NOT IN (1500,2000)
  THEN RETURN decisions; END IF;
  -- Parent receipt FK is deferred: do not require its row before children.
  IF EXISTS (SELECT FROM ink_product_engine.ink_s5_phase1_auto_v1 a
      WHERE a.session_id=m.session_id AND a.parent_receipt=p_parent AND a.ordinal=p_ordinal)
     OR EXISTS (SELECT FROM ink_product_engine.ink_receipts_v1 r
      WHERE r.session_id=m.session_id AND r.authority_received_at>p_at)
     OR EXISTS (SELECT FROM ink_product_engine.ink_attack_children_v1 c
      JOIN ink_product_engine.ink_attack_roots_v1 r USING(session_id,root_id)
      WHERE c.session_id=m.session_id AND c.state='pending' AND r.due_at<=p_at)
     OR EXISTS (SELECT FROM ink_product_engine.ink_s4_traps_v1 tr
      WHERE tr.session_id=m.session_id AND tr.closed_at IS NULL
        AND ((NOT tr.phase2_contract AND tr.expires_at<=p_at) OR NOT EXISTS (
          SELECT FROM ink_product_engine.ink_members_v1 e
          WHERE e.session_id=m.session_id AND e.participant_id=tr.participant_id
            AND e.owner_epoch=tr.owner_epoch AND (tr.phase2_contract OR e.progress_version=tr.progress_version)
            AND e.player_status='playing')))
  THEN RETURN decisions; END IF;
  -- Virtual grant occupies a slot BEFORE tick. Phase2 ticks every player,
  -- regardless of presence, so all their supply rounds must already be closed.
  due_round := ink_product_engine.ink_s5_phase2_due_v1(m.session_id,s.started_at,p_at);
  IF EXISTS (SELECT FROM ink_product_engine.ink_members_v1 e
      WHERE e.session_id=m.session_id AND e.member_role='player' AND e.player_status='playing'
        AND coalesce((SELECT max(r.closed_through_round) FROM ink_product_engine.ink_supply_rounds_v1 r
          WHERE r.session_id=e.session_id AND r.recipient_participant_id=e.participant_id
            AND r.recipient_epoch=e.owner_epoch),-1)<due_round)
  THEN RETURN decisions; END IF;
  -- source_round=NULL makes bind_pending_v2 return without attaching units.
  -- Legacy enhancement/weakening rights use another route and fall back.
  IF EXISTS (SELECT FROM ink_product_engine.ink_rights_v1 r
      WHERE r.session_id=m.session_id AND r.owner_participant_id=m.participant_id
        AND r.owner_epoch=m.owner_epoch AND r.kind IN ('enhancement','weakening')
        AND r.closed_at IS NULL AND r.remaining_charges=1 AND r.installed_at<=p_at)
     OR EXISTS (SELECT FROM ink_product_engine.ink_grants_v1 g
      WHERE g.session_id=m.session_id AND g.owner_participant_id=m.participant_id
        AND g.owner_epoch<>m.owner_epoch AND g.consumed_at IS NULL)
     OR cardinality(ink_product_engine.ink_s5_joker_free_slots_v1(m))=0
  THEN RETURN decisions; END IF;
  -- Preserve overflow and immediate uniqueness failures through old probes.
  IF m.inventory_version>9223372036854775791
     OR s.state_revision>9223372036854775791 OR s.next_acceptance_seq>9223372036854775791
     OR EXISTS (SELECT FROM ink_product_engine.ink_members_v1 e
      WHERE e.session_id=m.session_id AND e.recipient_event_seq>9223372036854775791)
     OR EXISTS (SELECT FROM ink_product_engine.ink_attack_roots_v1 r
      WHERE r.session_id=m.session_id AND r.acceptance_seq=s.next_acceptance_seq)
  THEN RETURN decisions; END IF;
  -- Preserve stun-before-seal order; do not inspect documents after rejection.
  SELECT EXISTS (SELECT FROM ink_product_engine.ink_s4_effects_v1 e
    WHERE e.session_id=m.session_id AND e.participant_id=m.participant_id AND e.owner_epoch=m.owner_epoch
      AND e.kind='stun' AND e.closed_at IS NULL AND e.starts_at<=p_at AND p_at<e.expires_at
      AND (e.progress_version IS NULL OR (e.progress_version,e.page_id,e.revision_id)=
        (m.progress_version,m.current_page_id,m.current_revision_id))) INTO blocked;
  IF NOT blocked THEN blocked := ink_product_engine.ink_s5_is_sealed_v1(m,p_at); END IF;
  FOREACH item IN ARRAY ARRAY['ink','censor','lost_link'] LOOP
    IF item=ANY(p_excluded) THEN CONTINUE; END IF;
    FOR t IN SELECT e.* FROM ink_product_engine.ink_members_v1 e
      WHERE e.session_id=m.session_id AND e.participant_id<>m.participant_id
        AND e.player_status='playing' AND e.member_role='player'
      ORDER BY e.participant_id
    LOOP
      IF blocked THEN eligible := false;
      ELSIF item='ink' THEN eligible := true;
      ELSIF item='censor' THEN
        eligible := (ink_product.course_document(m.session_id,t.current_page_id)).revision_id
          IS NOT DISTINCT FROM t.current_revision_id;
      ELSE
        -- A normal virtual grant cannot acquire enhanced two-hop/weak chance.
        eligible := cardinality(ink_product_engine.ink_s5_lost_link_candidates_v1(t,p_at)) IS DISTINCT FROM 0;
      END IF;
      decisions := decisions || jsonb_build_object(item||':'||t.participant_id::text,eligible);
    END LOOP;
  END LOOP;
  IF NOT coalesce('shield'=ANY(p_excluded),false) THEN
    IF blocked OR EXISTS (SELECT FROM ink_product_engine.ink_rights_v1 r
      WHERE r.session_id=m.session_id AND r.owner_participant_id=m.participant_id
        AND r.owner_epoch=m.owner_epoch AND r.kind='protection' AND r.closed_at IS NULL
        AND r.remaining_charges=1 AND p_at<r.expires_at)
    THEN decisions := decisions || jsonb_build_object('shield:self',false);
    ELSIF NOT EXISTS (SELECT FROM ink_product_engine.ink_rights_v1 r
      WHERE r.session_id=m.session_id AND r.owner_participant_id=m.participant_id
        AND r.kind='protection' AND r.closed_at IS NULL AND p_at<r.expires_at)
    THEN
      -- Active-kind uniqueness ignores epoch. Foreign-epoch open rights must
      -- fall back; expired rights are closed by the original shield path.
      decisions := decisions || jsonb_build_object('shield:self',true);
    END IF;
  END IF;
  IF NOT coalesce('parry'=ANY(p_excluded),false)
     AND (blocked OR NOT EXISTS (SELECT FROM ink_product_engine.ink_attack_children_v1 c
      JOIN ink_product_engine.ink_attack_roots_v1 r USING(session_id,root_id)
      WHERE c.session_id=m.session_id AND c.target_participant_id=m.participant_id
        AND c.target_epoch=m.owner_epoch AND c.state='pending' AND c.parry_attempt_receipt_id IS NULL
        AND r.accepted_at<=p_at AND r.due_at>p_at))
  THEN decisions := decisions || jsonb_build_object('parry:self',false); END IF;
  IF NOT coalesce('correction'=ANY(p_excluded),false) AND m.current_ink_effect_id IS NULL
     AND NOT EXISTS (SELECT FROM ink_product_engine.ink_s4_effects_v1 e
      WHERE e.session_id=m.session_id AND e.participant_id=m.participant_id AND e.owner_epoch=m.owner_epoch
        AND e.closed_at IS NULL AND e.starts_at<=p_at AND p_at<e.expires_at)
  THEN decisions := decisions || jsonb_build_object('correction:self',false); END IF;
  IF NOT coalesce('undo'=ANY(p_excluded),false) THEN
    IF blocked THEN decisions := decisions || jsonb_build_object('undo:self',false);
    ELSIF NOT EXISTS (SELECT FROM ink_product_engine.ink_moves_v1 h
      WHERE h.session_id=m.session_id AND h.actor_participant_id=m.participant_id AND h.actor_epoch=m.owner_epoch)
      AND (ink_product.course_document(m.session_id,m.current_page_id)).revision_id IS NOT DISTINCT FROM m.current_revision_id
      AND NOT ink_product.course_is_goal(m.session_id,m.current_page_id,m.current_revision_id)
    THEN decisions := decisions || jsonb_build_object('undo:self',false);
    END IF;
  END IF;
  RETURN decisions;
EXCEPTION WHEN OTHERS THEN
  -- One read-only subtransaction per enumeration remains. Discard the WHOLE map
  -- if eager reading fails; the unchanged original loop reproduces error/order.
  -- This cannot catch original probes or actual effects. query_canceled and
  -- assert_failure are not included in PL/pgSQL OTHERS.
  RETURN '{}'::jsonb;
END;
$readonly_body$;
  candidate_body text := $candidate_body$
DECLARE item text; target uuid; targets uuid[]; reply jsonb; result jsonb:='[]';
 decisions jsonb; decision_key text;
BEGIN
 IF ink_product_engine.ink_s5_phase2_enabled_v1(p_member.session_id)THEN p_excluded:=array_append(p_excluded,'search');END IF;
 decisions:=ink_product_engine.s5_ci_auto_readonly_v1(p_member,p_parent,p_ordinal,p_excluded,p_at);
 FOREACH item IN ARRAY ARRAY['ink','censor','trap','lost_link','parry','shield','correction','bookmark','undo','search','link_index'] LOOP
  IF item=ANY(p_excluded) THEN CONTINUE; END IF;
  IF item IN('ink','censor','trap','lost_link') THEN
   SELECT array_agg(e.participant_id ORDER BY e.participant_id) INTO targets FROM ink_product_engine.ink_members_v1 e
   WHERE e.session_id=p_member.session_id AND e.participant_id<>p_member.participant_id AND e.player_status='playing' AND e.member_role='player';
  ELSE targets:=ARRAY[NULL::uuid]; END IF;
  FOREACH target IN ARRAY coalesce(targets,ARRAY[]::uuid[]) LOOP
   decision_key:=item||':'||coalesce(target::text,'self');
   IF decisions ? decision_key THEN
    IF decisions->>decision_key='true' THEN result:=result||jsonb_build_array(jsonb_build_object('itemId',item,'targetParticipantId',target)); END IF;
    CONTINUE;
   END IF;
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
END
$candidate_body$;
BEGIN
  IF inet_server_addr() IS NOT NULL OR current_database()<>'postgres'
     OR current_setting('server_version')<>'17.6'
     OR encode(sha256(convert_to(pg_get_functiondef(
       'ink_product_engine.ink_s5_lost_link_candidates_v1(ink_product_engine.ink_members_v1,timestamptz)'::regprocedure),
       'UTF8')),'hex') IS DISTINCT FROM 'c30ea545041f47125b68e4a29487d3172caaf8bd17ffd1b0165c95546f28c6d4'
  THEN RAISE EXCEPTION 'LOCAL_DB78_REQUIRED'; END IF;
  -- Reviewed prosrc bodies normalized to LF. Wrapper/core hashes require C.
  FOR dependency IN SELECT * FROM (VALUES
    ('ink_product_engine.ink_s5_phase1_auto_candidates_v1(ink_product_engine.ink_members_v1,uuid,integer,text[],timestamptz)','8cf2161536d2736c6136ba95e7f3a3deff32335ca6470992381b98995dfd1bda'),
    ('ink_product_engine.ink_s5_phase1_auto_execute_v1(ink_product_engine.ink_members_v1,text,uuid,uuid,integer,timestamptz)','7344b4fbe31523b8cc07f6bdd9a42017d04d21a805b02daef228320a49ac5fa6'),
    ('ink_product_engine.ink_s4_apply_v1(uuid,ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid)','f8662580671a44b9a4aa4c883f467b2b92b9d2d3e8ed11a62a23caa0eec0e5db'),
    ('ink_product_engine.ink_s4_apply_v1_grant(uuid,ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid)','611fe1c264cd83f59262ff5ec1f7a1cf624a3621ec5d2308020eec622fc0d47b'),
    ('ink_product_engine.ink_s4_attack_defense_v1(uuid,ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid,text)','b5d844450dfc8839bd78f326d248d09d9da23b7171eb479364142984d12ba686'),
    ('ink_product_engine.ink_s4_navigation_v1(uuid,ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid,text)','6b57f7e132e8480c9f2327d778afbbadd95d6e628879b239c96db9f27e48413d'),
    ('ink_product_engine.ink_s3_assert_supply_v1(uuid,timestamptz,timestamptz)','b6f5ac7ebf41c88564793c55f49ae279550af43ee7291c361947feb22036f603'),
    ('ink_product_engine.ink_s3_tick_v1(uuid,timestamptz,uuid,boolean)','7680d5c357d644f0b973a2a4056798c166d786b3fb22ac7388905aab86a2f70a'),
    ('ink_product_engine.ink_s5_phase2_tick_v1(uuid,timestamptz,uuid,boolean)','2f91a403e5008c96c5a6566ace627277270bbde50d88652d8582d006f65ba5cd'),
    ('ink_product_engine.ink_s5_phase2_due_v1(uuid,timestamptz,timestamptz)','df86b6dff9d5eb5ec32fd312cc891f6acef7383fcdea02cf709de353a456c05c'),
    ('ink_product_engine.ink_s5_phase2_enabled_v1(uuid)','45315e2c110a922ea047a3a297263a986c5e0bcbfa71b3fc9a3476b2e31896f8'),
    ('ink_product_engine.ink_s5_phase1_enabled_v1(uuid)','d51f54ed14cb7e96d8e1b09c471242dcbf2433904990967b9db846d29a201833'),
    ('ink_product_engine.ink_s4_matches_v1(ink_product_engine.ink_sessions_v1)','23ebffe32b6f0d7d416a2768883597c4d69f1430b3f464aca92c27d7f6fa63fe'),
    ('ink_product_engine.ink_s4_fixture_id_v1(uuid)','c13debaffae4dbc63e5710a761353fd7ccccdf5f9cbfc17ba833d4503d76091f'),
    ('ink_product_engine.ink_s4_client_binding_v1()','e779fafe729ff5d4f6a5bf1e7ddb74aff6e24c749058fc8eff4051e5218a0b42'),
    ('ink_product_engine.ink_s3_binding_v1()','f07d071b480751086e01ee5c17b9b64e46c0fde092824904c30af00561fc0d63'),
    ('ink_product_engine.ink_s3_lock_v1(uuid,timestamptz)','e38b6f9cf669ee24e06ea2b4474cbf2632135f4da2e5e7f7e870c8e822981707'),
    ('ink_product_engine.ink_s5_enabled_v1(uuid)','7b758a1dcbbcf7e73731006273746872558af2e35a236094ca38959c96998499'),
    ('ink_product_engine.ink_s5_joker_free_slots_v1(ink_product_engine.ink_members_v1)','3251f639cd4c80e5df4f7b3364f19a1e760ecfed636c8d7cb26b394d7afd6b88'),
    ('ink_product_engine.ink_s5_bind_pending_v2()','639d1160de8a098cf229a9b3fe97fa45931392f1e34293afac0d799e529155ab'),
    ('ink_product_engine.ink_s5_close_modifier_units_v2()','876f9ad26f0b34a5a7367357ed2357a6d4f9a9614fc56d635d7c0fa9a79bd1eb'),
    ('ink_product_engine.ink_s5_grant_tier_v2(uuid,uuid,text)','c039bf150ded6c2cef5e63b705cd600bcd65f3032dab4690a2c04da7ff92000b'),
    ('ink_product_engine.ink_s5_grant_modifiers_v2(uuid,uuid)','e3c7a979ba2a55c9dd1360b0fd5a01c5c10ae21722682ebf4c4f1419f9ed6e9b'),
    ('ink_product_engine.ink_s5_apply_v1(ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid)','14ec3266bc7e321ca5ff018aedcb9f52b3abd2c612b139b10d82d4c0bfdbc72f'),
    ('ink_product_engine.ink_s5_attack_v1(uuid,ink_product_engine.ink_members_v1,ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid,text,boolean)','e7af004bdf4ac5f77776d61501288bc2a24eaa93fc53d7f700a1a075ec1a366f'),
    ('ink_product_engine.ink_s5_attack_v1_grant(uuid,ink_product_engine.ink_members_v1,ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid,text,boolean)','8ed1993c643f3add1aa8b144c7bd83d3a622b3ac240b50caeaa0e7410e5ca6b1'),
    ('ink_product_engine.ink_s4_expire_traps_v1(uuid,timestamptz,uuid)','1d1acbff3bb654e0de9f04857ffd5f2ee699e9ba23bc4dd898b2e6be813673aa'),
    ('ink_product_engine.ink_s5_is_sealed_v1(ink_product_engine.ink_members_v1,timestamptz)','fcbf45fdb18ecfe9d55202594b912cc443e5143ca8928dc1ca1aa4143067c035'),
    ('ink_product_engine.ink_s5_warning_window_v1(uuid)','38a105044a38bc7264c4e54dfae1471bddf0e755d62aaac77e0b4f1f5139dfa8'),
    ('ink_product_engine.ink_s2_spend_grant_v1(ink_product_engine.ink_grants_v1,timestamptz,uuid,uuid)','83f441a7de0c686f9ce35df333d42439311ed2528a155a596242297763d0d871'),
    ('ink_product_engine.ink_s2_next_event_v1(uuid,uuid)','0e6b70a7d9a6378716787647b1e360a81dbd2a5ad4cf5424400d50d031d8ed40'),
    ('ink_product_engine.ink_s3_record_v1(uuid,uuid,text,uuid,uuid,text,jsonb,timestamptz,jsonb)','f40663bf688efbf0632b0f051104349de074f58c679c61ecef16c0b6e42f573c'),
    ('ink_product.request_actor_v1()','549d012e4f98bba5b681d72cb451d05a794790db1861b4099f3d6420b9c88fe2'),
    ('ink_product_engine.ink_s4_dispatch_v1_grant(uuid,uuid,jsonb,text,uuid,text,jsonb)','46e7587fc8e0bf1e5a87dc362ee57775b8b1305d89660ff33f994e53e6ded5de'),
    ('ink_product_engine.ink_s5_phase1_auto_dispatch_v1(timestamptz,uuid,uuid,jsonb,text,uuid,text,jsonb)','148273748e576f43d9398f0dad0a3720f52a84fb702b0e7d0a369200789da6d5'),
    ('ink_product_engine.s5_ci_dispatch_core_v1(boolean,timestamptz,uuid,uuid,jsonb,text,uuid,text,jsonb)','d960e71ab7c85e5c8853874ecbe8cf81d8422da0d87ed3f81dd20402b6ec9719')
  ) AS d(signature,expected_hash)
  LOOP
    SELECT encode(sha256(convert_to(replace(p.prosrc,chr(13)||chr(10),chr(10)),'UTF8')),'hex')
      INTO actual_hash FROM pg_proc p WHERE p.oid=to_regprocedure(dependency.signature);
    IF actual_hash IS DISTINCT FROM dependency.expected_hash
    THEN RAISE EXCEPTION USING MESSAGE='READONLY_CANDIDATES_SOURCE_DRIFT',
      DETAIL=jsonb_build_object('signature',dependency.signature,'actual',actual_hash,'expected',dependency.expected_hash)::text;
    END IF;
  END LOOP;
  IF encode(sha256(convert_to(pg_get_functiondef(
      'ink_product_engine.ink_s5_apply_v1_grant(ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid)'::regprocedure),'UTF8')),'hex')
      IS DISTINCT FROM 'a2b92cce72eeab34da423492e64346c93e5c45354e7d7f1c1c853db930050ac5'
  THEN RAISE EXCEPTION 'READONLY_CANDIDATES_REQUIRES_SINGLE_PASS'; END IF;
  FOR dependency IN SELECT * FROM (VALUES
    ('ink_product.course_document(uuid,text)','401138c903da97a58aec437eb5133c18340b45174199bf761e260a7392062f41'),
    ('ink_product.course_exits(uuid,text,text)','8dd6e0516ebb21484559a8ed86de482fb98cb77084fcfb9e76f97c30817dd535'),
    ('ink_product.course_is_goal(uuid,text,text)','d07fe14b6375207d8bceeb64a7684fc49d3e5607e58b2b0ec6347354572041de'),
    ('ink_product.s5_room_pages_v1(uuid)','79f23a3f33847518f6b5e72592266a2cad2769a1ee4536acd2dd5be4f0ab4496'),
    ('ink_product_engine.ink_s4_censored_v1(uuid,ink_product_engine.ink_members_v1,text,timestamptz)','006d8a4acd4169fd51a65f5e945a0129b71704b2793efca1696c60b39e566f0e')
  ) AS d(signature,expected_hash)
  LOOP
    IF encode(sha256(convert_to(pg_get_functiondef(to_regprocedure(dependency.signature)),'UTF8')),'hex')
      IS DISTINCT FROM dependency.expected_hash
    THEN RAISE EXCEPTION 'READONLY_CANDIDATES_DOCUMENT_SOURCE_DRIFT: %',dependency.signature; END IF;
  END LOOP;
  -- Refuse new application triggers on relations a covered probe would write.
  IF EXISTS (SELECT FROM pg_trigger t WHERE NOT t.tgisinternal
      AND t.tgrelid IN ('ink_product_engine.ink_grants_v1'::regclass,'ink_product_engine.ink_members_v1'::regclass,
        'ink_product_engine.ink_sessions_v1'::regclass,'ink_product_engine.ink_attack_roots_v1'::regclass,
        'ink_product_engine.ink_attack_children_v1'::regclass,'ink_product_engine.ink_s5_lost_link_frames_v1'::regclass,
        'ink_product_engine.ink_rights_v1'::regclass,'ink_product_engine.ink_s3_presence_v1'::regclass,
        'ink_product_engine.ink_receipts_v1'::regclass,'ink_product_engine.ink_consumptions_v1'::regclass,
        'ink_product_engine.ink_s5_phase1_auto_v1'::regclass)
      AND NOT (t.tgrelid='ink_product_engine.ink_grants_v1'::regclass
        AND t.tgname IN ('ink_s5_bind_pending_v2','ink_s5_close_modifier_units_v2')))
     OR (SELECT count(*) FROM pg_trigger t WHERE t.tgrelid='ink_product_engine.ink_grants_v1'::regclass
       AND NOT t.tgisinternal AND t.tgenabled='O' AND (
         (t.tgname='ink_s5_bind_pending_v2' AND pg_get_triggerdef(t.oid)='CREATE TRIGGER ink_s5_bind_pending_v2 AFTER INSERT ON ink_product_engine.ink_grants_v1 FOR EACH ROW EXECUTE FUNCTION ink_product_engine.ink_s5_bind_pending_v2()')
         OR (t.tgname='ink_s5_close_modifier_units_v2' AND pg_get_triggerdef(t.oid)='CREATE TRIGGER ink_s5_close_modifier_units_v2 AFTER UPDATE OF consumed_at ON ink_product_engine.ink_grants_v1 FOR EACH ROW WHEN (((old.consumed_at IS NULL) AND (new.consumed_at IS NOT NULL))) EXECUTE FUNCTION ink_product_engine.ink_s5_close_modifier_units_v2()')) )<>2
  THEN RAISE EXCEPTION 'READONLY_CANDIDATES_TRIGGER_DRIFT'; END IF;
  SELECT p.prosrc,to_jsonb(p)-'prosrc' INTO before_body,before_meta
    FROM pg_proc p WHERE p.oid=candidate_id AND p.proowner='ink_product_owner'::regrole
      AND NOT p.prosecdef AND p.proacl::text='{ink_product_owner=X/ink_product_owner}'
      AND p.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
      AND p.provolatile='v' AND NOT p.proisstrict AND p.proparallel='u'
      AND p.proconfig=ARRAY['search_path=""']::text[];
  IF before_meta IS NULL THEN RAISE EXCEPTION 'READONLY_CANDIDATES_PERMISSIONS'; END IF;
  IF EXISTS (SELECT FROM pg_proc p WHERE p.pronamespace='ink_product_engine'::regnamespace
      AND p.proname='s5_ci_auto_readonly_v1')
  THEN RAISE EXCEPTION 'READONLY_CANDIDATES_HELPER_NOT_ABSENT'; END IF;
  IF length(before_def)-length(replace(before_def,before_body,''))<>length(before_body)
  THEN RAISE EXCEPTION 'READONLY_CANDIDATES_DEFINITION_DRIFT'; END IF;
  IF encode(sha256(convert_to(helper_body,'UTF8')),'hex') IS DISTINCT FROM '1703d6e98c3e64132afc066cb1e7cdc7c1c06ec62207315baa0d14c2876cfc29'
     OR encode(sha256(convert_to(candidate_body,'UTF8')),'hex') IS DISTINCT FROM 'ad4fa4f25c73931cbbf2154f151297450a32189a8284cfb1d22c6de185212f96'
  THEN RAISE EXCEPTION 'READONLY_CANDIDATES_REWRITE_DRIFT'; END IF;
  newline := CASE WHEN position(chr(13)||chr(10) in before_body)>0 THEN chr(13)||chr(10) ELSE chr(10) END;
  patched := replace(before_def,before_body,replace(candidate_body,chr(10),newline));
  IF current_user<>'ink_product_owner' THEN PERFORM set_config('role','ink_product_owner',true); END IF;
  EXECUTE 'CREATE FUNCTION ink_product_engine.s5_ci_auto_readonly_v1('
    ||'p_member ink_product_engine.ink_members_v1,p_parent uuid,p_ordinal integer,p_excluded text[],p_at timestamptz) '
    ||'RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path TO '''' AS '
    ||quote_literal(helper_body);
  EXECUTE 'REVOKE ALL ON FUNCTION '||helper_sig||' FROM PUBLIC, anon, authenticated, service_role';
  EXECUTE patched;
  SELECT to_jsonb(p)-'prosrc' INTO after_meta FROM pg_proc p WHERE p.oid=candidate_id;
  IF before_meta IS DISTINCT FROM after_meta OR pg_get_functiondef(candidate_id) IS DISTINCT FROM patched
  THEN RAISE EXCEPTION 'READONLY_CANDIDATES_RESULT_DRIFT'; END IF;
  IF NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid=to_regprocedure(helper_sig)
      AND p.proowner='ink_product_owner'::regrole AND NOT p.prosecdef
      AND p.proacl::text='{ink_product_owner=X/ink_product_owner}'
      AND p.provolatile='v' AND NOT p.proisstrict AND p.proparallel='u'
      AND p.proconfig=ARRAY['search_path=""']::text[] AND p.prosrc=helper_body
      AND NOT has_function_privilege('anon',p.oid,'execute')
      AND NOT has_function_privilege('authenticated',p.oid,'execute')
      AND NOT has_function_privilege('service_role',p.oid,'execute'))
  THEN RAISE EXCEPTION 'READONLY_CANDIDATES_HELPER_DRIFT'; END IF;
  IF current_setting('role')<>prior_role THEN PERFORM set_config('role',prior_role,true); END IF;
END
$s5_readonly_candidates_apply$;
