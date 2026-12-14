-- 2026-12-15. Opt-in isolated DB78 experiment. Caller supplies BEGIN/COMMIT.
-- Restore with the captured pg_get_functiondef of auto_candidates_v1.
-- No positive admission shortcut: every retained candidate executes the original probe.
DO $s5_filter_apply$
DECLARE
  target_id oid := 'ink_product_engine.ink_s5_phase1_auto_candidates_v1(ink_product_engine.ink_members_v1,uuid,integer,text[],timestamptz)'::regprocedure;
  prior_role text := current_setting('role');
  old_definition text := pg_get_functiondef(target_id);
  old_body text;
  normalized_body text;
  newline text;
  before_meta jsonb;
  after_meta jsonb;
  dependency record;
  dependencies jsonb := '{
    "ink_product_engine.ink_s5_phase1_auto_candidates_v1(ink_product_engine.ink_members_v1,uuid,integer,text[],timestamptz)":"8cf2161536d2736c6136ba95e7f3a3deff32335ca6470992381b98995dfd1bda",
    "ink_product_engine.ink_s5_phase1_auto_execute_v1(ink_product_engine.ink_members_v1,text,uuid,uuid,integer,timestamptz)":"7344b4fbe31523b8cc07f6bdd9a42017d04d21a805b02daef228320a49ac5fa6",
    "ink_product_engine.ink_s5_phase1_auto_dispatch_v1(timestamptz,uuid,uuid,jsonb,text,uuid,text,jsonb)":"930cf825a9aa181c36e8eec2d18a305831af17970e4a6d6da33576fbda6f2b65",
    "ink_product_engine.ink_s4_attack_defense_v1(uuid,ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid,text)":"b5d844450dfc8839bd78f326d248d09d9da23b7171eb479364142984d12ba686",
    "ink_product_engine.ink_s4_navigation_v1(uuid,ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid,text)":"6b57f7e132e8480c9f2327d778afbbadd95d6e628879b239c96db9f27e48413d",
    "ink_product_engine.ink_s3_tick_v1(uuid,timestamptz,uuid,boolean)":"7680d5c357d644f0b973a2a4056798c166d786b3fb22ac7388905aab86a2f70a",
    "ink_product_engine.ink_s5_phase2_tick_v1(uuid,timestamptz,uuid,boolean)":"2f91a403e5008c96c5a6566ace627277270bbde50d88652d8582d006f65ba5cd",
    "ink_product_engine.ink_s4_expire_traps_v1(uuid,timestamptz,uuid)":"1d1acbff3bb654e0de9f04857ffd5f2ee699e9ba23bc4dd898b2e6be813673aa",
    "ink_product_engine.ink_s3_supply_latest_v1(uuid,uuid,timestamptz,bigint,bigint[],bigint,text,bytea,bytea,uuid)":"dfea0e47cb3fd0a55b37550dd8ecc2a9dba16d88c16c3b016bcef7194ed715b7"
  }';
  new_body text := $s5_filter_body$
DECLARE item text; target uuid; targets uuid[]; reply jsonb; result jsonb:='[]';
 s5_ci_targets uuid[]; s5_ci_targets_read boolean:=false;
 s5_ci_actor ink_product_engine.ink_members_v1;
 s5_ci_can_filter boolean:=false; s5_ci_no_due boolean:=false;
BEGIN
 IF ink_product_engine.ink_s5_phase2_enabled_v1(p_member.session_id)THEN p_excluded:=array_append(p_excluded,'search');END IF;
 -- The batch holds the session row lock. Each probe rolls back all its writes.
 -- Refresh at every ordinal: a real first effect may change the second's state.
 SELECT * INTO s5_ci_actor FROM ink_product_engine.ink_members_v1 e
 WHERE (e.session_id,e.participant_id,e.owner_epoch)=
  (p_member.session_id,p_member.participant_id,p_member.owner_epoch) AND e.player_status='playing';
 IF FOUND AND ink_product_engine.ink_s5_phase1_enabled_v1(p_member.session_id)
  AND p_at IS NOT NULL AND isfinite(p_at) THEN
  s5_ci_can_filter:=true;
  -- If settlement could change effects/history/protection, keep every full probe.
  SELECT NOT EXISTS (
   SELECT FROM ink_product_engine.ink_attack_children_v1 c
   JOIN ink_product_engine.ink_attack_roots_v1 a USING(session_id,root_id)
   WHERE c.session_id=p_member.session_id AND c.state='pending' AND a.due_at<=p_at
  ) INTO s5_ci_no_due;
 END IF;
 FOREACH item IN ARRAY ARRAY['ink','censor','trap','lost_link','parry','shield','correction','bookmark','undo','search','link_index'] LOOP
  IF item=ANY(p_excluded) THEN CONTINUE; END IF;
  IF s5_ci_can_filter THEN
   -- Exact pre-dispatch condition from auto_execute; no virtual grant is needed.
   IF item='parry' AND NOT EXISTS (
    SELECT FROM ink_product_engine.ink_attack_children_v1 c
    JOIN ink_product_engine.ink_attack_roots_v1 a USING(session_id,root_id)
    WHERE c.session_id=s5_ci_actor.session_id
     AND c.target_participant_id=s5_ci_actor.participant_id AND c.target_epoch=s5_ci_actor.owner_epoch
     AND c.state='pending' AND c.parry_attempt_receipt_id IS NULL
     AND a.accepted_at<=p_at AND a.due_at>p_at
   ) THEN CONTINUE; END IF;
   IF s5_ci_no_due THEN
    -- Broader than the correction eligibility set: uncertain cases still probe.
    IF item='correction' AND s5_ci_actor.current_ink_effect_id IS NULL AND NOT EXISTS (
     SELECT FROM ink_product_engine.ink_s4_effects_v1 e
     WHERE e.session_id=s5_ci_actor.session_id AND e.participant_id=s5_ci_actor.participant_id
      AND e.owner_epoch=s5_ci_actor.owner_epoch AND e.closed_at IS NULL
      AND e.starts_at<=p_at AND p_at<e.expires_at
    ) THEN CONTINUE; END IF;
    -- With no due attack, an active protection charge cannot be consumed first.
    IF item='shield' AND EXISTS (
     SELECT FROM ink_product_engine.ink_rights_v1 r
     WHERE r.session_id=s5_ci_actor.session_id AND r.owner_participant_id=s5_ci_actor.participant_id
      AND r.owner_epoch=s5_ci_actor.owner_epoch AND r.kind='protection'
      AND r.closed_at IS NULL AND r.remaining_charges=1 AND p_at<r.expires_at
    ) THEN CONTINUE; END IF;
    -- Only absence is conclusive; head, tier and destination checks stay original.
    IF item='undo' AND NOT EXISTS (
     SELECT FROM ink_product_engine.ink_moves_v1 m
     WHERE m.session_id=s5_ci_actor.session_id AND m.actor_participant_id=s5_ci_actor.participant_id
      AND m.actor_epoch=s5_ci_actor.owner_epoch
    ) THEN CONTINUE; END IF;
   END IF;
  END IF;
  IF item IN('ink','censor','trap','lost_link') THEN
   IF NOT s5_ci_targets_read THEN
    SELECT array_agg(e.participant_id ORDER BY e.participant_id) INTO s5_ci_targets FROM ink_product_engine.ink_members_v1 e
    WHERE e.session_id=p_member.session_id AND e.participant_id<>p_member.participant_id AND e.player_status='playing' AND e.member_role='player';
    s5_ci_targets_read:=true;
   END IF;
   targets:=s5_ci_targets;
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
END $s5_filter_body$;
BEGIN
  IF inet_server_addr() IS NOT NULL OR current_database()<>'postgres'
     OR encode(sha256(convert_to(pg_get_functiondef(
       'ink_product_engine.ink_s5_lost_link_candidates_v1(ink_product_engine.ink_members_v1,timestamptz)'::regprocedure),
       'UTF8')),'hex') IS DISTINCT FROM 'c30ea545041f47125b68e4a29487d3172caaf8bd17ffd1b0165c95546f28c6d4'
  THEN RAISE EXCEPTION 'LOCAL_DB78_REQUIRED'; END IF;
  FOR dependency IN SELECT * FROM jsonb_each_text(dependencies) LOOP
    SELECT replace(p.prosrc,chr(13)||chr(10),chr(10)) INTO normalized_body
      FROM pg_proc p WHERE p.oid=to_regprocedure(dependency.key);
    IF encode(sha256(convert_to(normalized_body,'UTF8')),'hex') IS DISTINCT FROM dependency.value
    THEN RAISE EXCEPTION 'ROULETTE_FILTER_SOURCE_DRIFT %',dependency.key; END IF;
  END LOOP;
  SELECT p.prosrc,to_jsonb(p)-'prosrc' INTO old_body,before_meta
    FROM pg_proc p WHERE p.oid=target_id
      AND p.proowner='ink_product_owner'::regrole AND NOT p.prosecdef
      AND p.proacl::text='{ink_product_owner=X/ink_product_owner}';
  IF before_meta IS NULL THEN RAISE EXCEPTION 'ROULETTE_FILTER_PERMISSIONS'; END IF;
  newline:=CASE WHEN position(chr(13)||chr(10) in old_body)>0 THEN chr(13)||chr(10) ELSE chr(10) END;
  IF length(old_definition)-length(replace(old_definition,old_body,''))<>length(old_body)
  THEN RAISE EXCEPTION 'ROULETTE_FILTER_DEFINITION_DRIFT'; END IF;
  IF current_user<>'ink_product_owner' THEN PERFORM set_config('role','ink_product_owner',true); END IF;
  EXECUTE replace(old_definition,old_body,replace(new_body,chr(10),newline));
  SELECT to_jsonb(p)-'prosrc' INTO after_meta FROM pg_proc p WHERE p.oid=target_id;
  IF before_meta IS DISTINCT FROM after_meta OR (
      SELECT replace(p.prosrc,chr(13)||chr(10),chr(10)) FROM pg_proc p WHERE p.oid=target_id
     ) IS DISTINCT FROM new_body
  THEN RAISE EXCEPTION 'ROULETTE_FILTER_RESULT_DRIFT'; END IF;
  IF current_setting('role')<>prior_role THEN PERFORM set_config('role',prior_role,true); END IF;
END
$s5_filter_apply$;
