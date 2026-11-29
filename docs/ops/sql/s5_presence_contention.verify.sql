-- LOCAL-ONLY regression candidate; not executed in this investigation.
-- Apply s5_presence_contention.review.sql in one transaction to a disposable,
-- fully migrated local database before running this file.
-- The caller must explicitly set app.s5_presence_review=local-only, e.g.:
--   PGOPTIONS='-c app.s5_presence_review=local-only' psql ... -X \
--     -v ON_ERROR_STOP=1 -f docs/ops/sql/s5_presence_contention.verify.sql
-- All fixture data and temporary role membership roll back at the end.

begin;
do $local_guard$
begin
  if current_setting('app.s5_presence_review',true) is distinct from 'local-only' then
    raise exception 'LOCAL_ONLY: set app.s5_presence_review explicitly';
  end if;
  if exists(select from ink_product.rooms)
    or exists(select from ink_product_engine.ink_sessions_v1)
    or exists(select from ink_product.entry_policy_v1) then
    raise exception 'LOCAL_ONLY: requires an empty, freshly migrated disposable database';
  end if;
  if to_regprocedure('ink_product.touch_match_presence_v1(uuid,uuid,bigint)') is null then
    raise exception 'Apply the review candidate locally before this regression';
  end if;
end $local_guard$;

create extension if not exists pgtap with schema extensions;
select extensions.plan(1);

do $regression$
declare
  binding jsonb := jsonb_build_object(
    'namespace','ink-s4-product','schemaVersion','candidate-v3',
    'rulesVersion','ink-s5-test-v1','catalogVersion','ink-s5-test-v1',
    'modePolicyVersion','wikipedia-s5-test-v1','policyDigest',repeat('b',64));
  actors uuid[] := array[gen_random_uuid(),gen_random_uuid(),gen_random_uuid()];
  outsider uuid := gen_random_uuid();
  start_doc uuid := gen_random_uuid();
  goal_doc uuid := gen_random_uuid();
  room uuid;
  match_id uuid;
  room_code text;
  room_version text;
  response jsonb;
  member ink_product_engine.ink_members_v1;
  observed_before timestamptz;
  observed_after timestamptz;
  stale_at timestamptz;
  receipts_before bigint;
  revision_before bigint;
  presence_before bigint;
  legacy_definition text := pg_get_functiondef('ink_product.read_match_state_v1_legacy(uuid,uuid)'::regprocedure);
  helper_definition text := pg_get_functiondef('ink_product.touch_match_presence_v1(uuid,uuid,bigint)'::regprocedure);
  v2_binding jsonb;
  v2_room uuid;
  v2_match uuid;
  v2_member ink_product_engine.ink_members_v1;
  rejected boolean;
  caller_lock_timeout text;
  idx integer;
begin
  assert not has_function_privilege('anon',
    'ink_product.touch_match_presence_v1(uuid,uuid,bigint)','EXECUTE'),
    'anonymous callers cannot invoke presence helper';
  assert not has_function_privilege('authenticated',
    'ink_product.touch_match_presence_v1(uuid,uuid,bigint)','EXECUTE'),
    'browser callers cannot invoke presence helper directly';
  assert not has_function_privilege('service_role',
    'ink_product.touch_match_presence_v1(uuid,uuid,bigint)','EXECUTE'),
    'helper is limited to the owning S5 role';
  assert position('ink_product.touch_match_presence_v1(' in legacy_definition)=0,
    'legacy reader retains its original heartbeat and does not call the helper';

  insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
  select actor,'authenticated','authenticated',actor::text||'@example.invalid','{}','{}',now(),now()
  from unnest(actors) a(actor);
  insert into public.profiles(id,username,nickname,synthetic_email)
  select actor,'presence_'||substr(replace(actor::text,'-',''),1,12),
    'Presence regression '||ordinal,actor::text||'@example.invalid'
  from unnest(actors) with ordinality a(actor,ordinal)
  on conflict(id) do nothing;

  execute format('GRANT ink_product_owner TO %I WITH INHERIT FALSE',session_user);
  execute format('GRANT ink_product_owner TO %I WITH SET TRUE',session_user);
  set local role ink_product_owner;

  insert into ink_product.wiki_snapshots(id,page_id,revision_id,canonical_title,wiki_snapshot_id)
  values(start_doc,'11','101','회귀 출발',gen_random_uuid()),
    (goal_doc,'22','102','회귀 목표',gen_random_uuid());
  insert into ink_product.wiki_links(snapshot_id,page_id,canonical_title,aliases)
  values(start_doc,'22','회귀 목표','{}'),(goal_doc,'11','회귀 출발','{}');
  insert into ink_product.wiki_documents(snapshot_id,document_html,document_digest)
  select id,html,encode(sha256(convert_to(html,'UTF8')),'hex')
  from(values(start_doc,'<p>출발</p>'),(goal_doc,'<p>목표</p>')) d(id,html);
  insert into ink_product.policies values(binding,3,8,1500,start_doc,goal_doc);
  insert into ink_product.wiki_course_pages values(binding,'11',start_doc),(binding,'22',goal_doc);
  insert into ink_product.s5_phase1_policies_v1 values(binding,'s5-phase1-20261113-v1');
  insert into ink_product.s5_phase2_policies_v1 values(binding);
  insert into ink_product.s5_phase3_policies_v1 values(binding);
  insert into ink_product.entry_policy_v1
  values('review',binding,true,1,'group-3-8-20m-third-120s-v1');

  perform set_config('request.jwt.claim.sub',actors[1]::text,true);
  response := public.act_group_items_product_room_v1('create',null,gen_random_uuid(),null,binding,'{}');
  assert response->>'ok'='true','fixture room created';
  room := (response->>'roomId')::uuid;
  select code into room_code from ink_product.rooms where id=room;
  for idx in 1..3 loop
    perform set_config('request.jwt.claim.sub',actors[idx]::text,true);
    if idx>1 then
      response := public.act_group_items_product_room_v1('join',null,gen_random_uuid(),null,
        binding,jsonb_build_object('roomCode',room_code));
      assert response->>'ok'='true','fixture player joined';
    end if;
    select version::text into room_version from ink_product.rooms where id=room;
    response := public.act_group_items_product_room_v1('ready',room,gen_random_uuid(),room_version,binding,'{}');
    assert response->>'ok'='true','fixture player ready';
  end loop;
  perform set_config('request.jwt.claim.sub',actors[1]::text,true);
  select version::text into room_version from ink_product.rooms where id=room;
  response := public.act_group_items_product_room_v1('start',room,gen_random_uuid(),room_version,binding,'{}');
  assert response->>'ok'='true','fixture match started';
  select session_id into strict match_id from ink_product.rooms where id=room;
  select * into strict member from ink_product_engine.ink_members_v1
  where session_id=match_id and user_id=actors[1];
  assert not exists(select from ink_product_engine.ink_s3_presence_v1 where session_id=match_id),
    'start currently leaves presence creation to the first read or action';

  set local role authenticated;
  response := public.get_group_items_product_state_v1(room,match_id,binding);
  assert response->'body'->>'code'='STATE','first authorized state read still returns STATE';
  set local role ink_product_owner;
  select observed_at into strict observed_before from ink_product_engine.ink_s3_presence_v1
  where(session_id,participant_id,owner_epoch)=(match_id,member.participant_id,member.owner_epoch);

  perform set_config('lock_timeout','137ms',true);
  caller_lock_timeout := current_setting('lock_timeout');
  select count(*) into receipts_before from ink_product_engine.ink_receipts_v1 where session_id=match_id;
  select state_revision into revision_before from ink_product_engine.ink_sessions_v1 where session_id=match_id;
  perform ink_product.touch_match_presence_v1(match_id,member.participant_id,member.owner_epoch);
  select observed_at into strict observed_after from ink_product_engine.ink_s3_presence_v1
  where(session_id,participant_id,owner_epoch)=(match_id,member.participant_id,member.owner_epoch);
  assert observed_after=observed_before,'fresh heartbeat does not rewrite the presence row';
  assert current_setting('lock_timeout')=caller_lock_timeout,'helper restores caller lock_timeout';

  stale_at := clock_timestamp()-interval '4 seconds';
  update ink_product_engine.ink_s3_presence_v1 set observed_at=stale_at
  where(session_id,participant_id,owner_epoch)=(match_id,member.participant_id,member.owner_epoch);
  perform ink_product.touch_match_presence_v1(match_id,member.participant_id,member.owner_epoch);
  select observed_at into strict observed_after from ink_product_engine.ink_s3_presence_v1
  where(session_id,participant_id,owner_epoch)=(match_id,member.participant_id,member.owner_epoch);
  assert observed_after>stale_at and observed_after>=observed_before,'stale heartbeat advances monotonically';
  assert (select count(*) from ink_product_engine.ink_receipts_v1 where session_id=match_id)=receipts_before,
    'presence alone does not create gameplay receipts';
  assert (select state_revision from ink_product_engine.ink_sessions_v1 where session_id=match_id)=revision_before,
    'presence alone does not advance gameplay state';

  -- Preserve the no-row path for a second player; UPDATE-only would fail it.
  select * into strict member from ink_product_engine.ink_members_v1
  where session_id=match_id and user_id=actors[2];
  perform ink_product.touch_match_presence_v1(match_id,member.participant_id,member.owner_epoch);
  assert exists(select from ink_product_engine.ink_s3_presence_v1
    where(session_id,participant_id,owner_epoch)=(match_id,member.participant_id,member.owner_epoch)),
    'missing presence row is initialized';

  select count(*) into presence_before from ink_product_engine.ink_s3_presence_v1 where session_id=match_id;
  perform set_config('request.jwt.claim.sub',outsider::text,true);
  set local role authenticated;
  rejected := false;
  begin
    perform public.get_group_items_product_state_v1(room,match_id,binding);
  exception when insufficient_privilege then rejected:=true;
  end;
  assert rejected,'outsider state request is rejected before presence work';
  perform set_config('request.jwt.claim.sub',actors[1]::text,true);
  rejected := false;
  begin
    perform public.get_group_items_product_state_v1(room,gen_random_uuid(),binding);
  exception when insufficient_privilege then rejected:=true;
  end;
  assert rejected,'wrong session remains rejected';
  rejected := false;
  begin
    perform public.get_group_items_product_state_v1(room,match_id,binding||'{"policyDigest":"wrong"}');
  exception when insufficient_privilege then rejected:=true;
  end;
  assert rejected,'wrong binding remains rejected';
  set local role ink_product_owner;
  assert (select count(*) from ink_product_engine.ink_s3_presence_v1 where session_id=match_id)=presence_before,
    'denied requests do not create presence rows';

  -- candidate-v2 also selects the grant reader, but its supply eligibility
  -- depends on presence. Build a real non-phase2 engine with the existing
  -- owner initializer; do not change the public rollout/admission gates.
  v2_binding := binding||jsonb_build_object('schemaVersion','candidate-v2','policyDigest',repeat('d',64));
  insert into ink_product.policies values(v2_binding,3,3,1500,start_doc,goal_doc);
  insert into ink_product.wiki_course_pages values(v2_binding,'11',start_doc),(v2_binding,'22',goal_doc);
  insert into ink_product.rooms(binding,host_actor) values(v2_binding,actors[1]) returning id into v2_room;
  insert into ink_product.members(room_id,actor_id,name,ready)
  select v2_room,actor,'참가자 '||ordinal,true
  from unnest(actors) with ordinality a(actor,ordinal);
  perform ink_product.start_match_v1(v2_room);
  select session_id into strict v2_match from ink_product.rooms where id=v2_room;
  select * into strict v2_member from ink_product_engine.ink_members_v1
  where session_id=v2_match and user_id=actors[1];
  assert not ink_product_engine.ink_s5_phase2_enabled_v1(v2_match),'v2 fixture must be non-phase2';
  assert ink_product_engine.ink_s5_phase2_enabled_v1(match_id),'main fixture must remain phase2';
  stale_at := clock_timestamp()-interval '10 seconds';
  insert into ink_product_engine.ink_s3_presence_v1
  values(v2_match,v2_member.participant_id,v2_member.owner_epoch,stale_at);

  -- A failing helper probe distinguishes the two real public read paths.
  -- The deliberate exception rolls back the probe definition and its reads;
  -- neither the helper stub nor any fixture survives this regression file.
  begin
    execute $probe$create or replace function ink_product.touch_match_presence_v1(
      p_session uuid,p_participant uuid,p_epoch bigint)
    returns void language plpgsql set search_path='' set lock_timeout='25ms' as $body$
    begin raise exception 'S5_PRESENCE_HELPER_PROBE' using errcode='P5001'; end; $body$;$probe$;
    set local role authenticated;
    response := public.get_group_items_product_state_v1(v2_room,v2_match,v2_binding);
    assert response->'body'->>'code'='STATE','non-phase2 grant read bypasses the failing helper';
    set local role ink_product_owner;
    select observed_at into strict observed_after from ink_product_engine.ink_s3_presence_v1
    where(session_id,participant_id,owner_epoch)=(v2_match,v2_member.participant_id,v2_member.owner_epoch);
    assert observed_after>stale_at,'non-phase2 fallback still refreshes stale presence';
    set local role authenticated;
    rejected := false;
    begin
      perform public.get_group_items_product_state_v1(room,match_id,binding);
    exception when sqlstate 'P5001' then rejected:=true;
    end;
    assert rejected,'phase2 grant read actually invokes the selected helper';
    raise exception 'ROLLBACK_PRESENCE_HELPER_PROBE' using errcode='P5002';
  exception when sqlstate 'P5002' then null;
  end;
  set local role ink_product_owner;
  assert pg_get_functiondef('ink_product.touch_match_presence_v1(uuid,uuid,bigint)'::regprocedure)=helper_definition,
    'helper probe definition is completely rolled back';
  assert pg_get_functiondef('ink_product.read_match_state_v1_legacy(uuid,uuid)'::regprocedure)=legacy_definition,
    'legacy reader definition remains unchanged throughout verification';

  -- This same contract is covered by group_items_s5.sql: an authorized state
  -- read must still settle its room's due supplies after the heartbeat change.
  update ink_product_engine.ink_sessions_v1 set started_at=started_at-interval '96 seconds'
  where session_id=match_id;
  set local role authenticated;
  response := public.get_group_items_product_state_v1(room,match_id,binding);
  assert response->'body'->>'code'='STATE','authorized read remains usable at a due boundary';
  set local role ink_product_owner;
  assert (select max(closed_through_round)>=4 from ink_product_engine.ink_supply_rounds_v1
    where session_id=match_id),'due supply advancement remains active';
  assert current_setting('lock_timeout')=caller_lock_timeout,'state read does not leak helper lock_timeout';
  reset role;
end $regression$;

select extensions.pass('S5 phase2 presence, non-phase2 fallback, legacy preservation, authority and due-work regression');
select * from extensions.finish();
rollback;
