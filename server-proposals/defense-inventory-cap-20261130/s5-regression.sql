-- Disposable database only. Every synthetic user, room, grant and role grant is rolled back.
-- Run with SET app.defense_cap_review='local-only'; after both candidate files.
BEGIN;
DO $guard$ BEGIN
 IF current_setting('app.defense_cap_review',true) IS DISTINCT FROM 'local-only' THEN
  RAISE EXCEPTION 'DISPOSABLE_DEFENSE_REVIEW_REQUIRED';END IF;
END $guard$;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
CREATE TEMP TABLE _s5_defense_checks(id integer GENERATED ALWAYS AS IDENTITY,label text NOT NULL,passed boolean NOT NULL);
GRANT ALL ON TABLE _s5_defense_checks TO ink_product_owner;
GRANT USAGE,SELECT ON SEQUENCE _s5_defense_checks_id_seq TO ink_product_owner;
GRANT ink_product_owner TO postgres WITH INHERIT TRUE;
GRANT ink_product_owner TO postgres WITH SET TRUE;

CREATE FUNCTION pg_temp.s5_cap_snapshot(m ink_product_engine.ink_members_v1) RETURNS jsonb
LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT jsonb_build_object(
 'grants',(SELECT coalesce(jsonb_agg(to_jsonb(g) ORDER BY grant_id),'[]') FROM ink_product_engine.ink_grants_v1 g WHERE g.session_id=(m).session_id),
 'inventory',(SELECT jsonb_agg(jsonb_build_array(participant_id,inventory_version) ORDER BY participant_id) FROM ink_product_engine.ink_members_v1 WHERE session_id=(m).session_id),
 'candidates',(SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY candidate_id),'[]') FROM ink_product_engine.ink_s5_joker_candidates_v1 c WHERE c.session_id=(m).session_id),
 'queue',(SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY sequence),'[]') FROM ink_product_engine.ink_s5_phase2_rewards_v1 q WHERE q.session_id=(m).session_id))
$$;
CREATE FUNCTION pg_temp.s5_cap_grant(m ink_product_engine.ink_members_v1,item text,slot integer,tier text DEFAULT 'normal') RETURNS uuid
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE id uuid:=gen_random_uuid();BEGIN
 INSERT INTO ink_product_engine.ink_grants_v1(session_id,grant_id,owner_participant_id,owner_epoch,item_id,base_tier,slot_index,granted_at)
 VALUES(m.session_id,id,m.participant_id,m.owner_epoch,item,tier,slot,clock_timestamp());
 UPDATE ink_product_engine.ink_members_v1 SET inventory_version=inventory_version+1 WHERE session_id=m.session_id AND participant_id=m.participant_id;
 RETURN id;
END $$;
CREATE FUNCTION pg_temp.s5_cap_offer(m ink_product_engine.ink_members_v1,item text,tier text DEFAULT 'normal',at_time timestamptz DEFAULT clock_timestamp()) RETURNS uuid
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE offer uuid:=gen_random_uuid();candidate uuid:=gen_random_uuid();BEGIN
 PERFORM ink_product_engine.ink_s3_record_v1(m.session_id,offer,'worker','a3500000-0000-4000-9000-000000000007',offer,'defense_review','{}',at_time,
  jsonb_build_object('ok',true,'code','REVIEW','receiptId',offer));
 INSERT INTO ink_product_engine.ink_s5_joker_candidates_v1(session_id,offer_id,candidate_id,ordinal,participant_id,owner_epoch,item_id,base_tier,offered_at)
 VALUES(m.session_id,offer,candidate,1,m.participant_id,m.owner_epoch,item,tier,at_time);
 RETURN candidate;
END $$;
CREATE FUNCTION pg_temp.s5_cap_act(m ink_product_engine.ink_members_v1,operation text,payload jsonb,request uuid DEFAULT gen_random_uuid()) RETURNS jsonb
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE r ink_product.rooms;BEGIN
 SELECT * INTO STRICT r FROM ink_product.rooms WHERE session_id=m.session_id;
 PERFORM set_config('request.jwt.claim.sub',m.user_id::text,true);
 RETURN public.act_group_items_product_v1(r.id,r.session_id,r.binding,request,operation,payload);
END $$;
CREATE FUNCTION pg_temp.s5_cap_claim(m ink_product_engine.ink_members_v1,candidate uuid,replaced uuid DEFAULT NULL,request uuid DEFAULT gen_random_uuid()) RETURNS jsonb
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE payload jsonb;inv bigint;BEGIN
 SELECT inventory_version INTO inv FROM ink_product_engine.ink_members_v1 WHERE session_id=m.session_id AND participant_id=m.participant_id;
 payload:=jsonb_build_object('candidateId',candidate,'expectedInventoryVersion',inv::text);
 IF replaced IS NOT NULL THEN payload:=payload||jsonb_build_object('replaceGrantId',replaced);END IF;
 RETURN pg_temp.s5_cap_act(m,'reward_claim',payload,request);
END $$;

DO $suite$
DECLARE
 binding jsonb:=jsonb_build_object('namespace','ink-s4-product','schemaVersion','candidate-v3','rulesVersion','ink-s5-test-v1',
  'catalogVersion','ink-s5-test-v1','modePolicyVersion','wikipedia-s5-test-v1','policyDigest',repeat('b',64));
 actors uuid[]:=ARRAY[gen_random_uuid(),gen_random_uuid(),gen_random_uuid()];
 start_doc uuid:=gen_random_uuid();goal_doc uuid:=gen_random_uuid();room uuid;sid uuid;code text;version text;
 result jsonb;replay jsonb;payload jsonb;before_state jsonb;before_grant jsonb;request uuid;candidate uuid;second uuid;extra uuid;original uuid;target_grant uuid;
 m ink_product_engine.ink_members_v1;opponent ink_product_engine.ink_members_v1;g ink_product_engine.ink_grants_v1;
 started timestamptz;at_time timestamptz;draw bytea;draw_id uuid;item text;wanted text;tier text;seed bytea;
 found_draw boolean;offer_count bigint;right_id uuid;child_id uuid;root_id uuid;due_at timestamptz;receipt uuid;inv bigint;
BEGIN
 ASSERT NOT has_function_privilege('authenticated','ink_product_engine.ink_s5_defense_held_v1(ink_product_engine.ink_members_v1,uuid)','EXECUTE');
 ASSERT NOT has_function_privilege('anon','ink_product_engine.ink_s5_defense_reward_v1(uuid,ink_product_engine.ink_members_v1,uuid,integer,boolean,text)','EXECUTE');
 ASSERT NOT has_function_privilege('service_role','ink_product_engine.ink_s5_defense_reward_v1(uuid,ink_product_engine.ink_members_v1,uuid,integer,boolean,text)','EXECUTE');
 ASSERT (SELECT pg_get_userbyid(proowner)='ink_product_owner' AND NOT prosecdef AND proconfig=ARRAY['search_path=""']
  FROM pg_proc WHERE oid='ink_product_engine.ink_s5_defense_reward_v1(uuid,ink_product_engine.ink_members_v1,uuid,integer,boolean,text)'::regprocedure);
 INSERT INTO _s5_defense_checks(label,passed) VALUES('D16: new S5 helpers stay owner-only invoker functions',true);
 INSERT INTO auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 SELECT actor,'authenticated','authenticated',actor::text||'@example.invalid','{}','{}',now(),now() FROM unnest(actors)a(actor);
 INSERT INTO public.profiles(id,username,nickname,synthetic_email)
 SELECT actor,'cap_'||substr(replace(actor::text,'-',''),1,12),'Defense review',actor::text||'@example.invalid' FROM unnest(actors)a(actor) ON CONFLICT(id) DO NOTHING;
 SET LOCAL ROLE ink_product_owner;
 INSERT INTO ink_product.wiki_snapshots(id,page_id,revision_id,canonical_title,wiki_snapshot_id)
 VALUES(start_doc,'11','101','시작',gen_random_uuid()),(goal_doc,'22','102','목표',gen_random_uuid());
 INSERT INTO ink_product.wiki_links(snapshot_id,page_id,canonical_title,aliases) VALUES(start_doc,'22','목표','{}'),(goal_doc,'11','시작','{}');
 INSERT INTO ink_product.wiki_documents(snapshot_id,document_html,document_digest)
 SELECT doc,html,encode(sha256(convert_to(html,'UTF8')),'hex') FROM(VALUES(start_doc,'<p>시작</p>'),(goal_doc,'<p>목표</p>'))d(doc,html);
 INSERT INTO ink_product.policies VALUES(binding,3,8,1500,start_doc,goal_doc);
 INSERT INTO ink_product.wiki_course_pages VALUES(binding,'11',start_doc),(binding,'22',goal_doc);
 INSERT INTO ink_product.s5_phase1_policies_v1 VALUES(binding,'s5-phase1-20261113-v1');
 INSERT INTO ink_product.s5_phase2_policies_v1 VALUES(binding);
 INSERT INTO ink_product.s5_phase3_policies_v1 VALUES(binding);
 INSERT INTO ink_product.s5_phase4_policies_v1 VALUES(binding);
 INSERT INTO ink_product.entry_policy_v1 VALUES('review',binding,true,1,'group-3-8-20m-third-120s-v1');
 PERFORM set_config('request.jwt.claim.sub',actors[1]::text,true);
 result:=public.act_group_items_product_room_v1('create',NULL,gen_random_uuid(),NULL,binding,'{}');
 ASSERT result->>'ok'='true','create S5 fixture';room:=(result->>'roomId')::uuid;
 SELECT r.code INTO code FROM ink_product.rooms r WHERE id=room;
 FOR n IN 1..3 LOOP
  PERFORM set_config('request.jwt.claim.sub',actors[n]::text,true);
  IF n>1 THEN result:=public.act_group_items_product_room_v1('join',NULL,gen_random_uuid(),NULL,binding,jsonb_build_object('roomCode',code));ASSERT result->>'ok'='true';END IF;
  SELECT r.version::text INTO version FROM ink_product.rooms r WHERE id=room;
  result:=public.act_group_items_product_room_v1('ready',room,gen_random_uuid(),version,binding,'{}');ASSERT result->>'ok'='true';
 END LOOP;
 PERFORM set_config('request.jwt.claim.sub',actors[1]::text,true);
 SELECT r.version::text INTO version FROM ink_product.rooms r WHERE id=room;
 result:=public.act_group_items_product_room_v1('start',room,gen_random_uuid(),version,binding,'{}');ASSERT result->>'ok'='true';
 SELECT session_id INTO sid FROM ink_product.rooms WHERE id=room;
 SELECT s.started_at INTO started FROM ink_product_engine.ink_sessions_v1 s WHERE session_id=sid;
 SELECT * INTO STRICT m FROM ink_product_engine.ink_members_v1 WHERE session_id=sid AND user_id=actors[1];
 SELECT * INTO STRICT opponent FROM ink_product_engine.ink_members_v1 WHERE session_id=sid AND user_id=actors[2];
 SELECT grant_id INTO STRICT original FROM ink_product_engine.ink_grants_v1 WHERE session_id=sid AND owner_participant_id=m.participant_id AND consumed_at IS NULL;
 SELECT grant_id INTO STRICT target_grant FROM ink_product_engine.ink_grants_v1 WHERE session_id=sid AND owner_participant_id=opponent.participant_id AND consumed_at IS NULL;
 ASSERT (SELECT count(*) FROM ink_product_engine.ink_grants_v1 WHERE session_id=sid AND source_round=0)=3;
 result:=public.get_group_items_product_state_v1(room,sid,binding);
 ASSERT result->'body'->>'inventoryPolicy'='defense-cap-v1';
 INSERT INTO _s5_defense_checks(label,passed) VALUES('D01: public create/join/ready/start supplies all players and projects inventory policy',true);

 -- Each case rolls back to the same active three-player public fixture.
 FOREACH wanted IN ARRAY ARRAY['parry','shield','correction'] LOOP
  BEGIN
   UPDATE ink_product_engine.ink_grants_v1 SET item_id=wanted,base_tier='enhanced' WHERE session_id=sid AND grant_id=original;
   -- Synthetic fixture clock: backdate the session, never submit a future authority time.
   at_time:=clock_timestamp();
   UPDATE ink_product_engine.ink_sessions_v1 SET started_at=at_time-interval '21 seconds' WHERE session_id=sid;
   UPDATE ink_product_engine.ink_supply_rounds_v1 SET logical_due_at=at_time-interval '21 seconds' WHERE session_id=sid AND selected_round=0;
   PERFORM ink_product_engine.ink_s3_tick_v1(sid,clock_timestamp(),gen_random_uuid(),false);
   SELECT * INTO STRICT g FROM ink_product_engine.ink_grants_v1 WHERE session_id=sid AND owner_participant_id=m.participant_id AND source_round=1;
   ASSERT g.item_id NOT IN('parry','shield','correction') AND g.base_tier='normal';
   ASSERT (SELECT count(*) FROM ink_product_engine.ink_grants_v1 WHERE session_id=sid AND owner_participant_id=m.participant_id AND consumed_at IS NULL)=2;
   ASSERT (SELECT count(*) FROM ink_product_engine.ink_supply_rounds_v1 WHERE session_id=sid AND recipient_participant_id=m.participant_id AND selected_round=1 AND outcome='granted')=1;
   RAISE EXCEPTION USING ERRCODE='PDC01';
  EXCEPTION WHEN SQLSTATE 'PDC01' THEN NULL;END;
  INSERT INTO _s5_defense_checks(label,passed) VALUES('D01: natural supply fills remaining slot while holding '||wanted,true);
 END LOOP;

 FOREACH wanted IN ARRAY ARRAY['parry','shield','correction'] LOOP
  BEGIN
   UPDATE ink_product_engine.ink_grants_v1 SET item_id='undo' WHERE session_id=sid AND grant_id=original;
   found_draw:=false;
   FOR n IN 1..512 LOOP
    seed:=sha256(convert_to('s5-defense-natural-fixture/'||wanted||'/'||n,'UTF8'));
    UPDATE ink_product_engine.ink_s3_sessions_v1 SET private_rng_seed=seed WHERE session_id=sid;
    draw:=sha256(seed||convert_to(jsonb_build_array('phase2-natural-defense-cap-v1',sid,m.participant_id,m.owner_epoch,1,false)::text,'UTF8'));
    draw_id:=md5(encode(draw,'hex'))::uuid;
    IF ink_product_engine.ink_s5_defense_reward_v1(sid,m,draw_id,1,false,NULL)=wanted THEN found_draw:=true;EXIT;END IF;
   END LOOP;
   ASSERT found_draw,'deterministic natural defense fixture found';
   -- Synthetic fixture clock: backdate the session, never submit a future authority time.
   at_time:=clock_timestamp();
   UPDATE ink_product_engine.ink_sessions_v1 SET started_at=at_time-interval '21 seconds' WHERE session_id=sid;
   UPDATE ink_product_engine.ink_supply_rounds_v1 SET logical_due_at=at_time-interval '21 seconds' WHERE session_id=sid AND selected_round=0;
   PERFORM ink_product_engine.ink_s3_tick_v1(sid,clock_timestamp(),gen_random_uuid(),false);
   SELECT * INTO STRICT g FROM ink_product_engine.ink_grants_v1 WHERE session_id=sid AND owner_participant_id=m.participant_id AND source_round=1;
   ASSERT g.item_id=wanted;
   ASSERT (SELECT item_id='undo' AND consumed_at IS NULL FROM ink_product_engine.ink_grants_v1 WHERE session_id=sid AND grant_id=original);
   ASSERT (SELECT private_draw_commitment=draw FROM ink_product_engine.ink_supply_rounds_v1 WHERE session_id=sid AND recipient_participant_id=m.participant_id AND selected_round=1);
   RAISE EXCEPTION USING ERRCODE='PDC01';
  EXCEPTION WHEN SQLSTATE 'PDC01' THEN NULL;END;
  INSERT INTO _s5_defense_checks(label,passed) VALUES('D02: deterministic natural '||wanted||' can coexist with undo; commitment matches policy',true);
 END LOOP;

 FOREACH tier IN ARRAY ARRAY['normal','weakened'] LOOP
  BEGIN
   UPDATE ink_product_engine.ink_grants_v1 SET item_id='roulette',base_tier=tier WHERE session_id=sid AND grant_id=original;
   extra:=pg_temp.s5_cap_grant(m,'parry',1);
   SELECT * INTO m FROM ink_product_engine.ink_members_v1 WHERE session_id=sid AND user_id=actors[1];
   found_draw:=false;
   FOR n IN 1..512 LOOP request:=md5('defense-roulette/'||tier||'/'||n)::uuid;
    IF ink_product_engine.ink_s5_draw_v1(sid,request,'roulette:outcome',10000)<5000 THEN found_draw:=true;EXIT;END IF;
   END LOOP;ASSERT found_draw;
   result:=pg_temp.s5_cap_act(m,'roulette',jsonb_build_object('grantId',original,'expectedInventoryVersion',m.inventory_version::text),request);
   ASSERT result->'body'->>'ok'='true','public roulette accepted';
   ASSERT (SELECT count(*)=2 AND count(DISTINCT item_id)=2 AND bool_and(item_id NOT IN('parry','shield','correction'))
    AND bool_and(base_tier=CASE tier WHEN 'weakened' THEN 'normal' ELSE 'enhanced' END)
    FROM ink_product_engine.ink_s5_joker_candidates_v1 WHERE session_id=sid AND offer_id=request);
   replay:=pg_temp.s5_cap_act(m,'roulette',jsonb_build_object('grantId',original,'expectedInventoryVersion',m.inventory_version::text),request);
   ASSERT replay=result;
   RAISE EXCEPTION USING ERRCODE='PDC01';
  EXCEPTION WHEN SQLSTATE 'PDC01' THEN NULL;END;
  SELECT * INTO m FROM ink_product_engine.ink_members_v1 WHERE session_id=sid AND user_id=actors[1];
  INSERT INTO _s5_defense_checks(label,passed) VALUES('D04: public '||tier||' roulette with held defense gives two distinct nondefenses and replays once',true);
 END LOOP;

 BEGIN
  UPDATE ink_product_engine.ink_grants_v1 SET item_id='roulette' WHERE session_id=sid AND grant_id=original;
  found_draw:=false;
  FOR n IN 1..2048 LOOP request:=md5('defense-roulette-first/'||n)::uuid;
   IF ink_product_engine.ink_s5_draw_v1(sid,request,'roulette:outcome',10000)<5000
    AND ink_product_engine.ink_s5_defense_reward_v1(sid,m,request,1,false,NULL) IN('parry','shield','correction') THEN found_draw:=true;EXIT;END IF;
  END LOOP;ASSERT found_draw;
  result:=pg_temp.s5_cap_act(m,'roulette',jsonb_build_object('grantId',original,'expectedInventoryVersion',m.inventory_version::text),request);
  ASSERT result->'body'->>'ok'='true';
  ASSERT (SELECT count(*)=2 AND count(DISTINCT item_id)=2 AND count(*) FILTER(WHERE item_id IN('parry','shield','correction'))=1
   FROM ink_product_engine.ink_s5_joker_candidates_v1 WHERE session_id=sid AND offer_id=request);
  ASSERT (SELECT count(*) FROM ink_product_engine.ink_grants_v1 WHERE session_id=sid AND owner_participant_id=m.participant_id AND consumed_at IS NULL AND item_id IN('parry','shield','correction'))=1;
  RAISE EXCEPTION USING ERRCODE='PDC01';
 EXCEPTION WHEN SQLSTATE 'PDC01' THEN NULL;END;
 INSERT INTO _s5_defense_checks(label,passed) VALUES('D04: roulette first defense excludes the entire defense group from its second reward',true);

 BEGIN
  UPDATE ink_product_engine.ink_grants_v1 SET item_id='parry' WHERE session_id=sid AND grant_id=original;
  candidate:=pg_temp.s5_cap_offer(m,'shield','enhanced');request:=gen_random_uuid();
  before_state:=pg_temp.s5_cap_snapshot(m);
  result:=pg_temp.s5_cap_claim(m,candidate,NULL,request);
  ASSERT result->'body'->>'code'='DEFENSE_LIMIT_REACHED';
  ASSERT pg_temp.s5_cap_snapshot(m)=before_state,'failed claim leaves bag, candidate, queue, versions intact';
  replay:=pg_temp.s5_cap_claim(m,candidate,NULL,request);ASSERT replay=result;
  BEGIN
   PERFORM pg_temp.s5_cap_claim(m,candidate,original,request);
   RAISE EXCEPTION 'Expected conflicting public request to be rejected';
  EXCEPTION WHEN SQLSTATE '22023' THEN ASSERT SQLERRM='PRODUCT_REQUEST_REUSED';END;
  ASSERT pg_temp.s5_cap_snapshot(m)=before_state;
  result:=pg_temp.s5_cap_claim(m,candidate,original);
  ASSERT result->'body'->>'code'='REWARD_CLAIMED';
  ASSERT (SELECT consumed_at IS NOT NULL FROM ink_product_engine.ink_grants_v1 WHERE session_id=sid AND grant_id=original);
  ASSERT (SELECT g.item_id='shield' AND g.base_tier='enhanced' FROM ink_product_engine.ink_s5_joker_candidates_v1 c
   JOIN ink_product_engine.ink_grants_v1 g ON(g.session_id,g.grant_id)=(c.session_id,c.delivered_grant_id) WHERE c.session_id=sid AND c.candidate_id=candidate);
  RAISE EXCEPTION USING ERRCODE='PDC01';
 EXCEPTION WHEN SQLSTATE 'PDC01' THEN NULL;END;
 INSERT INTO _s5_defense_checks(label,passed) VALUES('D09/D14: public claim rejects defense in empty slot without mutation; replay/conflict retained; explicit defense replacement works',true);

 BEGIN
  UPDATE ink_product_engine.ink_grants_v1 SET item_id='parry' WHERE session_id=sid AND grant_id=original;
  extra:=pg_temp.s5_cap_grant(m,'undo',1);
  candidate:=pg_temp.s5_cap_offer(m,'correction');before_state:=pg_temp.s5_cap_snapshot(m);
  result:=pg_temp.s5_cap_claim(m,candidate,extra);
  ASSERT result->'body'->>'code'='DEFENSE_LIMIT_REACHED' AND pg_temp.s5_cap_snapshot(m)=before_state;
  result:=pg_temp.s5_cap_claim(m,candidate,original);ASSERT result->'body'->>'code'='REWARD_CLAIMED';
  ASSERT (SELECT item_id='undo' AND consumed_at IS NULL FROM ink_product_engine.ink_grants_v1 WHERE session_id=sid AND grant_id=extra);
  RAISE EXCEPTION USING ERRCODE='PDC01';
 EXCEPTION WHEN SQLSTATE 'PDC01' THEN NULL;END;
 INSERT INTO _s5_defense_checks(label,passed) VALUES('D10: replacing nondefense with defense is rejected before consumption',true);

 BEGIN
  UPDATE ink_product_engine.ink_grants_v1 SET item_id='parry' WHERE session_id=sid AND grant_id=original;
  extra:=pg_temp.s5_cap_grant(m,'parry',1,'enhanced');candidate:=pg_temp.s5_cap_offer(m,'shield');
  before_state:=pg_temp.s5_cap_snapshot(m);result:=pg_temp.s5_cap_claim(m,candidate,original);
  ASSERT result->'body'->>'code'='DEFENSE_LIMIT_REACHED' AND pg_temp.s5_cap_snapshot(m)=before_state;
  result:=pg_temp.s5_cap_act(m,'reward_discard',jsonb_build_object('candidateId',candidate));ASSERT result->'body'->>'code'='REWARD_DISCARDED';
  second:=pg_temp.s5_cap_offer(m,'undo');result:=pg_temp.s5_cap_claim(m,second,original);
  ASSERT result->'body'->>'code'='REWARD_CLAIMED';
  ASSERT (SELECT count(*) FROM ink_product_engine.ink_grants_v1 WHERE session_id=sid AND owner_participant_id=m.participant_id AND consumed_at IS NULL AND item_id IN('parry','shield','correction'))=1;
  ASSERT (SELECT consumed_at IS NULL AND item_id='parry' AND base_tier='enhanced' FROM ink_product_engine.ink_grants_v1 WHERE session_id=sid AND grant_id=extra);
  RAISE EXCEPTION USING ERRCODE='PDC01';
 EXCEPTION WHEN SQLSTATE 'PDC01' THEN NULL;END;
 INSERT INTO _s5_defense_checks(label,passed) VALUES('D03/D11: legacy duplicate grants survive; new defense cannot prolong excess; nondefense replacement reduces it',true);

 BEGIN
  UPDATE ink_product_engine.ink_grants_v1 SET item_id='parry' WHERE session_id=sid AND grant_id=original;
  candidate:=pg_temp.s5_cap_offer(m,'shield');second:=pg_temp.s5_cap_offer(m,'ink');
  before_state:=pg_temp.s5_cap_snapshot(m);
  result:=ink_product_engine.ink_s5_phase2_deliver_v1(m,2,clock_timestamp(),gen_random_uuid());
  ASSERT result='[]'::jsonb AND pg_temp.s5_cap_snapshot(m)=before_state;
  result:=pg_temp.s5_cap_claim(m,second);ASSERT result->'body'->>'code'='REWARD_FIFO_REQUIRED';
  result:=pg_temp.s5_cap_act(m,'reward_discard',jsonb_build_object('candidateId',candidate));ASSERT result->'body'->>'code'='REWARD_DISCARDED';
  result:=ink_product_engine.ink_s5_phase2_deliver_v1(m,2,clock_timestamp(),gen_random_uuid());
  ASSERT jsonb_array_length(result)=1 AND result->0->>'itemId'='ink';
  RAISE EXCEPTION USING ERRCODE='PDC01';
 EXCEPTION WHEN SQLSTATE 'PDC01' THEN NULL;END;
 INSERT INTO _s5_defense_checks(label,passed) VALUES('D12: blocked automatic FIFO pauses without error; later reward cannot overtake; discard resumes delivery',true);

 FOREACH tier IN ARRAY ARRAY['normal','enhanced','weakened'] LOOP
  BEGIN
   UPDATE ink_product_engine.ink_grants_v1 SET item_id='thief',base_tier=tier WHERE session_id=sid AND grant_id=original;
   UPDATE ink_product_engine.ink_grants_v1 SET item_id='shield',base_tier=tier WHERE session_id=sid AND grant_id=target_grant;
   extra:=pg_temp.s5_cap_grant(m,'parry',1);SELECT * INTO m FROM ink_product_engine.ink_members_v1 WHERE session_id=sid AND user_id=actors[1];
   before_state:=pg_temp.s5_cap_snapshot(m);
   result:=pg_temp.s5_cap_act(m,'thief',jsonb_build_object('grantId',original,'expectedInventoryVersion',m.inventory_version::text,'targetParticipantId',opponent.participant_id));
   ASSERT result->'body'->>'code'='THIEF_NO_TRANSFERABLE_GRANT',result::text;
   ASSERT pg_temp.s5_cap_snapshot(m)=before_state;
   RAISE EXCEPTION USING ERRCODE='PDC01';
  EXCEPTION WHEN SQLSTATE 'PDC01' THEN NULL;END;
  SELECT * INTO m FROM ink_product_engine.ink_members_v1 WHERE session_id=sid AND user_id=actors[1];
  INSERT INTO _s5_defense_checks(label,passed) VALUES('D06: public '||tier||' thief rejects defense-only target before spending either player item',true);
 END LOOP;

 FOREACH tier IN ARRAY ARRAY['normal','enhanced','weakened'] LOOP
  BEGIN
   UPDATE ink_product_engine.ink_grants_v1 SET item_id='thief',base_tier=tier WHERE session_id=sid AND grant_id=original;
   UPDATE ink_product_engine.ink_grants_v1 SET item_id='shield',base_tier=tier WHERE session_id=sid AND grant_id=target_grant;
   extra:=pg_temp.s5_cap_grant(m,'parry',1);second:=pg_temp.s5_cap_grant(opponent,'ink',1,tier);
   SELECT * INTO m FROM ink_product_engine.ink_members_v1 WHERE session_id=sid AND user_id=actors[1];
   found_draw:=false;FOR n IN 1..512 LOOP request:=md5('defense-thief/'||tier||'/'||n)::uuid;
    IF ink_product_engine.ink_s5_draw_v1(sid,request,'thief:outcome',10000)<5000 THEN found_draw:=true;EXIT;END IF;
   END LOOP;ASSERT found_draw;
   payload:=jsonb_build_object('grantId',original,'expectedInventoryVersion',m.inventory_version::text,'targetParticipantId',opponent.participant_id);
   result:=pg_temp.s5_cap_act(m,'thief',payload,request);ASSERT result->'body'->>'ok'='true',result::text;
   ASSERT (SELECT count(*)=1 AND bool_and(item_id='ink' AND base_tier=tier AND source_grant_id=second) FROM ink_product_engine.ink_s5_joker_candidates_v1 WHERE session_id=sid AND offer_id=request);
   ASSERT (SELECT consumed_at IS NULL FROM ink_product_engine.ink_grants_v1 WHERE session_id=sid AND grant_id=target_grant);
   ASSERT (SELECT consumed_at IS NOT NULL FROM ink_product_engine.ink_grants_v1 WHERE session_id=sid AND grant_id=second);
   replay:=pg_temp.s5_cap_act(m,'thief',payload,request);ASSERT replay=result;
   RAISE EXCEPTION USING ERRCODE='PDC01';
  EXCEPTION WHEN SQLSTATE 'PDC01' THEN NULL;END;
  SELECT * INTO m FROM ink_product_engine.ink_members_v1 WHERE session_id=sid AND user_id=actors[1];
  INSERT INTO _s5_defense_checks(label,passed) VALUES('D07: public '||tier||' thief transfers only eligible nondefense, preserves source/tier and replays once',true);
 END LOOP;

 BEGIN
  UPDATE ink_product_engine.ink_grants_v1 SET item_id='thief' WHERE session_id=sid AND grant_id=original;
  UPDATE ink_product_engine.ink_grants_v1 SET item_id='shield',base_tier='enhanced' WHERE session_id=sid AND grant_id=target_grant;
  found_draw:=false;FOR n IN 1..512 LOOP request:=md5('defense-thief-allowed/'||n)::uuid;
   IF ink_product_engine.ink_s5_draw_v1(sid,request,'thief:outcome',10000)<5000 THEN found_draw:=true;EXIT;END IF;
  END LOOP;ASSERT found_draw;
  result:=pg_temp.s5_cap_act(m,'thief',jsonb_build_object('grantId',original,'expectedInventoryVersion',m.inventory_version::text,'targetParticipantId',opponent.participant_id),request);
  ASSERT result->'body'->>'ok'='true';
  ASSERT (SELECT count(*)=1 AND bool_and(item_id='shield' AND base_tier='enhanced' AND source_grant_id=target_grant) FROM ink_product_engine.ink_s5_joker_candidates_v1 WHERE session_id=sid AND offer_id=request);
  RAISE EXCEPTION USING ERRCODE='PDC01';
 EXCEPTION WHEN SQLSTATE 'PDC01' THEN NULL;END;
 INSERT INTO _s5_defense_checks(label,passed) VALUES('D08: a player without defense can still steal the actual defense and effective tier',true);

 BEGIN
  UPDATE ink_product_engine.ink_grants_v1 SET item_id='parry' WHERE session_id=sid AND grant_id=original;
  candidate:=pg_temp.s5_cap_offer(m,'shield');before_state:=pg_temp.s5_cap_snapshot(m);
  result:=pg_temp.s5_cap_act(m,'reward_claim',jsonb_build_object('candidateId',candidate,'expectedInventoryVersion','999999'));
  ASSERT result->'body'->>'code'='STALE_INVENTORY' AND pg_temp.s5_cap_snapshot(m)=before_state;
  result:=pg_temp.s5_cap_claim(m,candidate,target_grant);ASSERT result->'body'->>'code'='GRANT_NOT_OWNED';
  result:=pg_temp.s5_cap_claim(opponent,candidate);ASSERT result->'body'->>'code'='REWARD_UNAVAILABLE';
  ASSERT pg_temp.s5_cap_snapshot(m)=before_state;
  at_time:=clock_timestamp()+interval '16 seconds';
  PERFORM ink_product_engine.ink_s5_phase2_expire_rewards_v1(sid,at_time,gen_random_uuid(),false);
  result:=pg_temp.s5_cap_claim(m,candidate);ASSERT result->'body'->>'code'='REWARD_UNAVAILABLE';
  RAISE EXCEPTION USING ERRCODE='PDC01';
 EXCEPTION WHEN SQLSTATE 'PDC01' THEN NULL;END;
 INSERT INTO _s5_defense_checks(label,passed) VALUES('D14: stale inventory, foreign replacement, foreign candidate and expiry still reject',true);

 BEGIN
  UPDATE ink_product_engine.ink_grants_v1 SET item_id='parry' WHERE session_id=sid AND grant_id=original;
  receipt:=gen_random_uuid();at_time:=clock_timestamp();
  PERFORM ink_product_engine.ink_s3_record_v1(sid,receipt,'worker','a3500000-0000-4000-9000-000000000007',receipt,'defense_review','{}',at_time,jsonb_build_object('ok',true,'code','REVIEW'));
  result:=ink_product_engine.ink_s5_phase1_auto_execute_v1(m,'shield',NULL,receipt,1,at_time);
  ASSERT result->>'ok'='true',result::text;
  ASSERT (SELECT consumed_at IS NULL FROM ink_product_engine.ink_grants_v1 WHERE session_id=sid AND grant_id=original);
  ASSERT (SELECT count(*)=1 AND bool_and(g.consumed_at IS NOT NULL) FROM ink_product_engine.ink_s5_phase1_auto_v1 a
   JOIN ink_product_engine.ink_grants_v1 g ON(g.session_id,g.grant_id)=(a.session_id,a.virtual_grant) WHERE a.session_id=sid AND a.parent_receipt=receipt);
  ASSERT (SELECT count(*) FROM ink_product_engine.ink_grants_v1 WHERE session_id=sid AND owner_participant_id=m.participant_id AND consumed_at IS NULL AND item_id IN('parry','shield','correction'))=1;
  RAISE EXCEPTION USING ERRCODE='PDC01';
 EXCEPTION WHEN SQLSTATE 'PDC01' THEN NULL;END;
 INSERT INTO _s5_defense_checks(label,passed) VALUES('D15: instant roulette protection can execute beside held parry; temporary grant is consumed',true);

 BEGIN
  UPDATE ink_product_engine.ink_grants_v1 SET item_id='shield',base_tier='enhanced' WHERE session_id=sid AND grant_id=original;
  extra:=pg_temp.s5_cap_grant(m,'parry',1);SELECT * INTO m FROM ink_product_engine.ink_members_v1 WHERE session_id=sid AND user_id=actors[1];
  result:=pg_temp.s5_cap_act(m,'protect',jsonb_build_object('grantId',original,'expectedInventoryVersion',m.inventory_version::text));
  ASSERT result->'body'->>'ok'='true',result::text;
  SELECT r.right_id INTO STRICT right_id FROM ink_product_engine.ink_rights_v1 r WHERE session_id=sid AND owner_participant_id=m.participant_id AND kind='protection' AND closed_at IS NULL;
  UPDATE ink_product_engine.ink_grants_v1 SET item_id='ink' WHERE session_id=sid AND grant_id=target_grant;
  SELECT * INTO opponent FROM ink_product_engine.ink_members_v1 WHERE session_id=sid AND user_id=actors[2];
  result:=pg_temp.s5_cap_act(opponent,'attack',jsonb_build_object('grantId',target_grant,'expectedInventoryVersion',opponent.inventory_version::text,'targetParticipantIds',jsonb_build_array(m.participant_id)));
  ASSERT result->'body'->>'ok'='true',result::text;
  SELECT c.child_id,a.root_id,a.due_at INTO STRICT child_id,root_id,due_at FROM ink_product_engine.ink_attack_children_v1 c
   JOIN ink_product_engine.ink_attack_roots_v1 a USING(session_id,root_id) WHERE c.session_id=sid AND c.target_participant_id=m.participant_id AND c.state='pending';
  receipt:=gen_random_uuid();PERFORM ink_product_engine.ink_s3_record_v1(sid,receipt,'worker','a3500000-0000-4000-9000-000000000007',receipt,'defense_review','{}',due_at,jsonb_build_object('ok',true,'code','REVIEW'));
  PERFORM ink_product_engine.ink_s4_resolve_v1(sid,child_id,due_at,false,receipt);
  ASSERT (SELECT count(*)=1 AND bool_and(item_id NOT IN('parry','shield','correction')) FROM ink_product_engine.ink_s5_joker_candidates_v1 WHERE session_id=sid AND participant_id=m.participant_id);
  SELECT count(*) INTO offer_count FROM ink_product_engine.ink_s5_joker_candidates_v1 WHERE session_id=sid;
  PERFORM ink_product_engine.ink_s5_phase3_shield_bonus_v1(sid,right_id,due_at,receipt,root_id);
  ASSERT (SELECT count(*) FROM ink_product_engine.ink_s5_joker_candidates_v1 WHERE session_id=sid)=offer_count;
  ASSERT (SELECT consumed_at IS NULL FROM ink_product_engine.ink_grants_v1 WHERE session_id=sid AND grant_id=extra);
  RAISE EXCEPTION USING ERRCODE='PDC01';
 EXCEPTION WHEN SQLSTATE 'PDC01' THEN NULL;END;
 SELECT * INTO m FROM ink_product_engine.ink_members_v1 WHERE session_id=sid AND user_id=actors[1];
 INSERT INTO _s5_defense_checks(label,passed) VALUES('D03/D05: legacy second defense remains usable; enhanced protection attack bonus excludes held defense and is idempotent',true);

 BEGIN
  UPDATE ink_product_engine.ink_grants_v1 SET item_id='shield',base_tier='enhanced' WHERE session_id=sid AND grant_id=original;
  extra:=pg_temp.s5_cap_grant(m,'parry',1);SELECT * INTO m FROM ink_product_engine.ink_members_v1 WHERE session_id=sid AND user_id=actors[1];
  result:=pg_temp.s5_cap_act(m,'protect',jsonb_build_object('grantId',original,'expectedInventoryVersion',m.inventory_version::text));ASSERT result->'body'->>'ok'='true';
  SELECT r.right_id INTO STRICT right_id FROM ink_product_engine.ink_rights_v1 r WHERE session_id=sid AND owner_participant_id=m.participant_id AND kind='protection' AND closed_at IS NULL;
  UPDATE ink_product_engine.ink_grants_v1 SET item_id='trap' WHERE session_id=sid AND grant_id=target_grant;
  SELECT * INTO opponent FROM ink_product_engine.ink_members_v1 WHERE session_id=sid AND user_id=actors[2];
  result:=ink_product_engine.ink_s4_trap_choices_v1(sid,opponent,m.participant_id,target_grant,clock_timestamp());ASSERT jsonb_array_length(result)>0;
  payload:=jsonb_build_object('grantId',target_grant,'expectedInventoryVersion',opponent.inventory_version::text,'targetParticipantId',m.participant_id,'selectionToken',result->0->>'selectionToken');
  item:=result->0->>'pageId';result:=pg_temp.s5_cap_act(opponent,'trap_install',payload);ASSERT result->'body'->>'ok'='true',result::text;
  SELECT t.trap_id INTO STRICT second FROM ink_product_engine.ink_s4_traps_v1 t WHERE session_id=sid AND participant_id=m.participant_id AND closed_at IS NULL;
  receipt:=gen_random_uuid();at_time:=clock_timestamp();
  PERFORM ink_product_engine.ink_s3_record_v1(sid,receipt,'worker','a3500000-0000-4000-9000-000000000007',receipt,'defense_review','{}',at_time,jsonb_build_object('ok',true,'code','REVIEW'));
  PERFORM ink_product_engine.ink_s4_trap_hit_v1(sid,m,item,at_time,receipt);
  ASSERT (SELECT count(*)=1 AND bool_and(item_id NOT IN('parry','shield','correction')) FROM ink_product_engine.ink_s5_joker_candidates_v1 WHERE session_id=sid AND participant_id=m.participant_id);
  SELECT count(*) INTO offer_count FROM ink_product_engine.ink_s5_joker_candidates_v1 WHERE session_id=sid;
  PERFORM ink_product_engine.ink_s5_phase4_trap_shield_bonus_v1(sid,right_id,second,at_time,receipt);
  ASSERT (SELECT count(*) FROM ink_product_engine.ink_s5_joker_candidates_v1 WHERE session_id=sid)=offer_count;
  RAISE EXCEPTION USING ERRCODE='PDC01';
 EXCEPTION WHEN SQLSTATE 'PDC01' THEN NULL;END;
 SELECT * INTO m FROM ink_product_engine.ink_members_v1 WHERE session_id=sid AND user_id=actors[1];
 INSERT INTO _s5_defense_checks(label,passed) VALUES('D05: public enhanced protection and trap installation produce one eligible trap-block bonus',true);

 BEGIN
  UPDATE ink_product_engine.ink_grants_v1 SET item_id='undo' WHERE session_id=sid AND grant_id=original;
  candidate:=pg_temp.s5_cap_offer(m,'shield');
  extra:=pg_temp.s5_cap_grant(m,'parry',1);
  -- The reward was offered first: claim must consult the current inventory.
  before_state:=pg_temp.s5_cap_snapshot(m);result:=pg_temp.s5_cap_claim(m,candidate,original);
  ASSERT result->'body'->>'code'='DEFENSE_LIMIT_REACHED' AND pg_temp.s5_cap_snapshot(m)=before_state;
  RAISE EXCEPTION USING ERRCODE='PDC01';
 EXCEPTION WHEN SQLSTATE 'PDC01' THEN NULL;END;
 INSERT INTO _s5_defense_checks(label,passed) VALUES('D09: defense acquired after an offer is rechecked at public claim time',true);

 BEGIN
  -- Remove only the test policy row inside a rollback scope: no legacy code was patched.
  DELETE FROM ink_product.s5_phase4_policies_v1 WHERE ink_product.s5_phase4_policies_v1.binding=(SELECT r.binding FROM ink_product.rooms r WHERE r.id=room);
  DELETE FROM ink_product.s5_phase3_policies_v1 WHERE ink_product.s5_phase3_policies_v1.binding=(SELECT r.binding FROM ink_product.rooms r WHERE r.id=room);
  DELETE FROM ink_product.s5_phase2_policies_v1 WHERE ink_product.s5_phase2_policies_v1.binding=(SELECT r.binding FROM ink_product.rooms r WHERE r.id=room);
  UPDATE ink_product_engine.ink_grants_v1 SET item_id='parry' WHERE session_id=sid AND grant_id=original;
  ASSERT NOT ink_product_engine.ink_s5_defense_held_v1(m,NULL);
  FOR n IN 1..24 LOOP request:=md5('legacy-defense/'||n)::uuid;
   ASSERT ink_product_engine.ink_s5_defense_reward_v1(sid,m,request,1,false,NULL)=ink_product_engine.ink_s5_phase1_reward_after_v1(sid,request,1,false,NULL);
   ASSERT ink_product_engine.ink_s5_defense_reward_v1(sid,m,request,2,true,'parry')=ink_product_engine.ink_s5_phase1_reward_after_v1(sid,request,2,true,'parry');
  END LOOP;
  RAISE EXCEPTION USING ERRCODE='PDC01';
 EXCEPTION WHEN SQLSTATE 'PDC01' THEN NULL;END;
 INSERT INTO _s5_defense_checks(label,passed) VALUES('D16: pre-phase2 defense check bypasses cap and reward draws equal exact existing helper',true);
 RESET ROLE;
END $suite$;
SELECT plan(28);
SELECT ok(passed,label) FROM _s5_defense_checks ORDER BY id;
SELECT * FROM finish();
ROLLBACK;
