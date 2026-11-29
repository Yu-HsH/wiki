-- Disposable local pgTAP regression. The caller must apply candidate.sql first and
-- set PGOPTIONS='-c app.duel_rematch_review=local-only'. Everything rolls back.
begin;
do $$ begin
  if current_setting('app.duel_rematch_review',true) is distinct from 'local-only' then
    raise exception 'DUEL_REMATCH_REVIEW_LOCAL_ONLY';
  end if;
end $$;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data)
select ('d7000000-0000-4000-8000-00000000000'||n)::uuid,'authenticated','authenticated',
  'duel-rematch-target-'||n||'@example.com','{}','{}' from generate_series(1,3) n;
insert into public.profiles(id,username,nickname,synthetic_email)
select ('d7000000-0000-4000-8000-00000000000'||n)::uuid,'rematchtarget'||n,'Rematch target '||n,
  'duel-rematch-target-'||n||'@example.com' from generate_series(1,3) n;
insert into duel_v4.admission select id,clock_timestamp()+interval '1 hour'
from public.profiles where username in ('rematchtarget1','rematchtarget2','rematchtarget3');
insert into public.wiki_pages(page_id,canonical_title)
values ('rematch-start','Rematch Start'),('rematch-middle','Rematch New Goal'),('rematch-old-goal','Rematch Old Goal');
insert into public.wiki_page_snapshots(id,page_id,revision_id,canonical_title_snapshot)
values ('d7000000-0000-4000-8000-0000000000a1','rematch-start','1','Rematch Start'),
  ('d7000000-0000-4000-8000-0000000000b1','rematch-middle','1','Rematch New Goal'),
  ('d7000000-0000-4000-8000-0000000000c1','rematch-old-goal','1','Rematch Old Goal');
insert into public.wiki_snapshot_links(snapshot_id,target_page_id,target_revision_id,target_title_snapshot,ordinal)
values ('d7000000-0000-4000-8000-0000000000a1','rematch-middle','1','Rematch New Goal',0),
  ('d7000000-0000-4000-8000-0000000000b1','rematch-old-goal','1','Rematch Old Goal',0);

create function pg_temp.rematch_actor(seat integer) returns text language sql as $$
  select set_config('request.jwt.claim.sub','d7000000-0000-4000-8000-00000000000'||seat,true)
$$;
create temp table rematch_fixture(source_room uuid,next_room uuid,source_before jsonb);
create temp table rematch_replies(label text primary key,result jsonb);
create function pg_temp.rematch_action(room_id uuid,operation text,input jsonb default '{}',request uuid default gen_random_uuid())
returns jsonb language sql as $$ select public.act_duel_v4(room_id,request,operation,input) $$;
create function pg_temp.rematch_source_record() returns jsonb language sql as $$
  select jsonb_build_object(
    'course',jsonb_build_object('target',r.target_id,'start',r.start_id,'resultRoom',r.result_room_id,
      'startedAt',r.started_at,'finishedAt',r.finished_at,'finishReason',r.finish_reason,'winner',r.winner_id),
    'history',(select jsonb_agg(to_jsonb(h) order by h.id) from public.match_history h where h.room_id=r.result_room_id),
    'xp',(select jsonb_agg(to_jsonb(x) order by x.id) from public.xp_ledger x
      where x.source_id in (select id from public.match_history h where h.room_id=r.result_room_id)))
  from duel_v4.rooms r where r.id=(select source_room from rematch_fixture)
$$;

select ok(not (select prosecdef from pg_proc where oid=
  'duel_v4.run_command(duel_v4.rooms,duel_v4.members,uuid,text,jsonb,timestamptz)'::regprocedure),
  'Internal command keeps invoker security');
select ok(not has_function_privilege('authenticated',
  'duel_v4.run_command(duel_v4.rooms,duel_v4.members,uuid,text,jsonb,timestamptz)','EXECUTE'),
  'Internal command is not a new authenticated endpoint');
select pg_temp.rematch_actor(1);
insert into rematch_fixture(source_room) values(public.create_duel_v4_room(gen_random_uuid()));
select is(pg_temp.rematch_action((select source_room from rematch_fixture),'target',
  '{"snapshotId":"d7000000-0000-4000-8000-0000000000c1"}')->>'code','TARGET_SAVED','Source target selected');
select pg_temp.rematch_actor(2);
select is(public.join_duel_v4_room((select code from duel_v4.rooms where id=(select source_room from rematch_fixture))),
  (select source_room from rematch_fixture),'Former guest joins source match');
select pg_temp.rematch_actor(1);
select is(pg_temp.rematch_action((select source_room from rematch_fixture),'start',
  '{"snapshotId":"d7000000-0000-4000-8000-0000000000a1"}')->>'code','STARTED','Source match starts');
select is(pg_temp.rematch_action((select source_room from rematch_fixture),'move',
  '{"snapshotId":"d7000000-0000-4000-8000-0000000000b1","fromSnapshotId":"d7000000-0000-4000-8000-0000000000a1","expectedProgressVersion":0}')->>'code',
  'MOVED','Source first actual verified move');
select is(pg_temp.rematch_action((select source_room from rematch_fixture),'move',
  '{"snapshotId":"d7000000-0000-4000-8000-0000000000c1","fromSnapshotId":"d7000000-0000-4000-8000-0000000000b1","expectedProgressVersion":1}')->>'code',
  'MOVED','Source normal finish through verified goal');
select is(public.get_duel_v4_state((select source_room from rematch_fixture))->>'finishReason','normal_finish','Source result finalized');
update rematch_fixture set source_before=pg_temp.rematch_source_record();
insert into rematch_replies values('created',pg_temp.rematch_action((select source_room from rematch_fixture),'rematch','{}',
  'd7000000-0000-4000-8000-000000000010'));
update rematch_fixture set next_room=(select (result->>'roomId')::uuid from rematch_replies where label='created');
select is((select result->>'code' from rematch_replies where label='created'),'REMATCH_CREATED','Fresh rematch created');
select isnt((select next_room from rematch_fixture),(select source_room from rematch_fixture),'Rematch has a new room identity');
select is((select target_id from duel_v4.rooms where id=(select next_room from rematch_fixture)),null::uuid,'New rematch does not inherit target');
select is(public.get_duel_v4_state((select next_room from rematch_fixture))->'target','null'::jsonb,'Host state exposes target as unselected');
select is((select count(*)::int from duel_v4.members where room_id=(select next_room from rematch_fixture)),1,'Only the creator joins automatically');
select is((select count(*)::int from duel_v4.grants where room_id=(select next_room from rematch_fixture)),0,'No inventory before a new start');
select is(pg_temp.rematch_action((select source_room from rematch_fixture),'rematch','{}',
  'd7000000-0000-4000-8000-000000000010'),(select result from rematch_replies where label='created'),'Same request replays the exact creation receipt');

select pg_temp.rematch_actor(3);
select throws_ok($$select public.join_duel_v4_room((select code from duel_v4.rooms where id=(select next_room from rematch_fixture)))$$,
  '42501','DUEL_V4_ROOM_NOT_AVAILABLE','An admitted outsider cannot join by guessed code');
select throws_ok($$select pg_temp.rematch_action((select source_room from rematch_fixture),'rematch')$$,
  '42501','DUEL_V4_MEMBER_REQUIRED','An outsider cannot request the rematch');
select pg_temp.rematch_actor(2);
select is(pg_temp.rematch_action((select source_room from rematch_fixture),'rematch')->>'roomId',
  (select next_room::text from rematch_fixture),'Former guest joins the same new room');
select is(public.get_duel_v4_state((select next_room from rematch_fixture))->'target','null'::jsonb,'Guest state also exposes no inherited target');
select is(pg_temp.rematch_action((select next_room from rematch_fixture),'target',
  '{"snapshotId":"d7000000-0000-4000-8000-0000000000b1"}')->>'code','DUEL_V4_HOST_ENTRY_REQUIRED','Guest cannot choose a new target');

select pg_temp.rematch_actor(1);
select is(pg_temp.rematch_action((select next_room from rematch_fixture),'start',
  '{"snapshotId":"d7000000-0000-4000-8000-0000000000a1"}')->>'code','DUEL_V4_START_NOT_READY','Direct start requires a newly selected target');
select is(pg_temp.rematch_action((select next_room from rematch_fixture),'start_scheduled',
  '{"snapshotId":"d7000000-0000-4000-8000-0000000000a1"}')->>'code','DUEL_V4_START_NOT_READY','Scheduled start also requires a newly selected target');
select is((select started_at from duel_v4.rooms where id=(select next_room from rematch_fixture)),null::timestamptz,'Rejected starts do not begin the match');
select is(pg_temp.rematch_action((select next_room from rematch_fixture),'target',
  '{"snapshotId":"d7000000-0000-4000-8000-0000000000b1"}')->>'code','TARGET_SAVED','Host selects a fresh target');
select is((select target_id from duel_v4.rooms where id=(select next_room from rematch_fixture)),
  'd7000000-0000-4000-8000-0000000000b1'::uuid,'Fresh target differs from the old match');
select is(pg_temp.rematch_action((select source_room from rematch_fixture),'rematch','{}',
  'd7000000-0000-4000-8000-000000000010'),(select result from rematch_replies where label='created'),'Creation replay stays idempotent after target selection');
select is(pg_temp.rematch_action((select source_room from rematch_fixture),'rematch')->>'roomId',
  (select next_room::text from rematch_fixture),'A repeated rematch action returns the existing room');
select is((select target_id from duel_v4.rooms where id=(select next_room from rematch_fixture)),
  'd7000000-0000-4000-8000-0000000000b1'::uuid,'Replay or rejoin does not clear the newly selected target');
select is((select count(*)::int from duel_v4.rooms where replay_of=(select source_room from rematch_fixture)),1,'Only one rematch room exists');
select is((select count(*)::int from duel_v4.members where room_id=(select next_room from rematch_fixture)),2,'Repeated actions do not duplicate members');
select is(pg_temp.rematch_source_record(),(select source_before from rematch_fixture),'Source course, completed history and XP remain unchanged');
select is(pg_temp.rematch_action((select next_room from rematch_fixture),'start',
  '{"snapshotId":"d7000000-0000-4000-8000-0000000000a1"}')->>'code','STARTED','New match starts after explicit target selection');
select is((select count(*)::int from duel_v4.grants where room_id=(select next_room from rematch_fixture) and consumed_at is null),2,'New match receives fresh initial inventory');
select is(pg_temp.rematch_source_record(),(select source_before from rematch_fixture),'Starting a rematch still preserves the original result and XP');

select * from finish();
rollback;
