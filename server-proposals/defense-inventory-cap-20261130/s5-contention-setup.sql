-- Committed synthetic fixture for two-connection CI only; NEVER run on linked/hosted DB.
-- Caller must already set app.defense_cap_review='local-only'.
BEGIN;
DO $guard$ BEGIN
 IF current_setting('app.defense_cap_review',true) IS DISTINCT FROM 'local-only' THEN RAISE EXCEPTION 'DISPOSABLE_DEFENSE_REVIEW_REQUIRED';END IF;
END $guard$;
CREATE TEMP TABLE _s5_defense_race_meta(value jsonb);
GRANT ALL ON TABLE _s5_defense_race_meta TO ink_product_owner;
CREATE TEMP TABLE _s5_defense_race_roles ON COMMIT DROP AS SELECT inherit_option,set_option FROM pg_auth_members
 WHERE roleid='ink_product_owner'::regrole AND member='postgres'::regrole AND grantor='postgres'::regrole;
GRANT ink_product_owner TO postgres WITH INHERIT TRUE;
GRANT ink_product_owner TO postgres WITH SET TRUE;
DO $suite$
DECLARE
 binding jsonb:=jsonb_build_object('namespace','ink-s4-product','schemaVersion','candidate-v3','rulesVersion','ink-s5-test-v1',
  'catalogVersion','ink-s5-test-v1','modePolicyVersion','wikipedia-s5-test-v1','policyDigest',encode(sha256(convert_to(gen_random_uuid()::text,'UTF8')),'hex'));
 actors uuid[]:=ARRAY[gen_random_uuid(),gen_random_uuid(),gen_random_uuid()];
 start_doc uuid:=gen_random_uuid();goal_doc uuid:=gen_random_uuid();room uuid;sid uuid;code text;version text;
 start_page text:=(1000000000000+('x'||substr(replace(start_doc::text,'-',''),1,12))::bit(48)::bigint)::text;
 goal_page text:=(1000000000000+('x'||substr(replace(goal_doc::text,'-',''),1,12))::bit(48)::bigint)::text;
 result jsonb;replay jsonb;payload jsonb;before_state jsonb;before_grant jsonb;request uuid;candidate uuid;second uuid;extra uuid;original uuid;target_grant uuid;
 m ink_product_engine.ink_members_v1;opponent ink_product_engine.ink_members_v1;g ink_product_engine.ink_grants_v1;
 started timestamptz;at_time timestamptz;draw bytea;draw_id uuid;item text;wanted text;tier text;seed bytea;
 found_draw boolean;offer_count bigint;right_id uuid;child_id uuid;root_id uuid;due_at timestamptz;receipt uuid;inv bigint;
BEGIN
 INSERT INTO auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 SELECT actor,'authenticated','authenticated',actor::text||'@example.invalid','{}','{}',now(),now() FROM unnest(actors)a(actor);
 INSERT INTO public.profiles(id,username,nickname,synthetic_email)
 SELECT actor,'cap_'||substr(replace(actor::text,'-',''),1,12),'Defense review',actor::text||'@example.invalid' FROM unnest(actors)a(actor) ON CONFLICT(id) DO NOTHING;
 SET LOCAL ROLE ink_product_owner;
 INSERT INTO ink_product.wiki_snapshots(id,page_id,revision_id,canonical_title,wiki_snapshot_id)
 VALUES(start_doc,start_page,'1','시작',gen_random_uuid()),(goal_doc,goal_page,'1','목표',gen_random_uuid());
 INSERT INTO ink_product.wiki_links(snapshot_id,page_id,canonical_title,aliases) VALUES(start_doc,goal_page,'목표','{}'),(goal_doc,start_page,'시작','{}');
 INSERT INTO ink_product.wiki_documents(snapshot_id,document_html,document_digest)
 SELECT doc,html,encode(sha256(convert_to(html,'UTF8')),'hex') FROM(VALUES(start_doc,'<p>시작</p>'),(goal_doc,'<p>목표</p>'))d(doc,html);
 INSERT INTO ink_product.policies VALUES(binding,3,8,1500,start_doc,goal_doc);
 INSERT INTO ink_product.wiki_course_pages VALUES(binding,start_page,start_doc),(binding,goal_page,goal_doc);
 INSERT INTO ink_product.s5_phase1_policies_v1 VALUES(binding,'s5-phase1-20261113-v1');
 INSERT INTO ink_product.s5_phase2_policies_v1 VALUES(binding);
 INSERT INTO ink_product.s5_phase3_policies_v1 VALUES(binding);
 INSERT INTO ink_product.s5_phase4_policies_v1 VALUES(binding);
 INSERT INTO ink_product.entry_policy_v1 VALUES('review',binding,true,1,'group-3-8-20m-third-120s-v1') ON CONFLICT(channel) DO UPDATE SET binding=EXCLUDED.binding,admission_enabled=true,revision=ink_product.entry_policy_v1.revision+1;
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

 -- Consume the initial card through the public command. An active shield is not a held defense.
 UPDATE ink_product_engine.ink_grants_v1 SET item_id='shield',base_tier='normal' WHERE session_id=sid AND grant_id=original;
 result:=public.act_group_items_product_v1(room,sid,binding,gen_random_uuid(),'protect',jsonb_build_object('grantId',original,'expectedInventoryVersion',m.inventory_version::text));
 ASSERT result->'body'->>'ok'='true';
 SELECT * INTO m FROM ink_product_engine.ink_members_v1 WHERE session_id=sid AND user_id=actors[1];
 ASSERT NOT EXISTS(SELECT FROM ink_product_engine.ink_grants_v1 WHERE session_id=sid AND owner_participant_id=m.participant_id AND consumed_at IS NULL);
 -- Fix a seed whose empty-bag round1 natural draw is parry. The claim-first case
 -- changes the eligible pool and therefore gets a nondefense from this same seed.
 found_draw:=false;
 FOR n IN 1..1024 LOOP
  seed:=sha256(convert_to('s5-cap-contention-fixture/'||sid::text||'/'||n,'UTF8'));
  UPDATE ink_product_engine.ink_s3_sessions_v1 SET private_rng_seed=seed WHERE session_id=sid;
  draw:=sha256(seed||convert_to(jsonb_build_array('phase2-natural-defense-cap-v1',sid,m.participant_id,m.owner_epoch,1,false)::text,'UTF8'));
  draw_id:=md5(encode(draw,'hex'))::uuid;
  IF ink_product_engine.ink_s5_defense_reward_v1(sid,m,draw_id,1,false,NULL)='parry' THEN found_draw:=true;EXIT;END IF;
 END LOOP;ASSERT found_draw;
 receipt:=gen_random_uuid();candidate:=gen_random_uuid();at_time:=clock_timestamp();
 PERFORM ink_product_engine.ink_s3_record_v1(sid,receipt,'worker','a3500000-0000-4000-9000-000000000007',receipt,'defense_race_fixture','{}',at_time,
  jsonb_build_object('ok',true,'code','REVIEW','receiptId',receipt));
 INSERT INTO ink_product_engine.ink_s5_joker_candidates_v1(session_id,offer_id,candidate_id,ordinal,participant_id,owner_epoch,item_id,base_tier,offered_at)
 VALUES(sid,receipt,candidate,1,m.participant_id,m.owner_epoch,'shield','enhanced',at_time);
 INSERT INTO pg_temp._s5_defense_race_meta VALUES(jsonb_build_object('mode','s5','room',room,'session',sid,'actor',actors[1],
  'participant',m.participant_id,'ownerEpoch',m.owner_epoch,'binding',binding,'candidate',candidate,'inventoryVersion',m.inventory_version::text,
  'offeredAt',at_time,'expiresAt',at_time+interval '15 seconds','naturalItemWhenEmpty','parry'));
 RESET ROLE;
END $suite$;
DO $restore$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_temp._s5_defense_race_roles) THEN REVOKE ink_product_owner FROM postgres;
 ELSE
  IF NOT(SELECT inherit_option FROM pg_temp._s5_defense_race_roles) THEN GRANT ink_product_owner TO postgres WITH INHERIT FALSE;END IF;
  IF NOT(SELECT set_option FROM pg_temp._s5_defense_race_roles) THEN GRANT ink_product_owner TO postgres WITH SET FALSE;END IF;
 END IF;
END $restore$;
COMMIT;
SELECT value FROM pg_temp._s5_defense_race_meta;
