-- Disposable regression only. All synthetic accounts and games roll back.
begin;
do $$ begin
  if current_setting('app.defense_cap_review',true) is distinct from 'local-only' then
    raise exception 'DEFENSE_CAP_REVIEW_LOCAL_ONLY';
  end if;
end $$;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data)
select ('d8000000-0000-4000-8000-00000000000'||n)::uuid,'authenticated','authenticated',
  'defense-cap-v4-'||n||'@example.com','{}','{}' from generate_series(1,3)n;
insert into public.profiles(id,username,nickname,synthetic_email)
select ('d8000000-0000-4000-8000-00000000000'||n)::uuid,'defensecapv4'||n,'Defense '||n,
  'defense-cap-v4-'||n||'@example.com' from generate_series(1,3)n;
insert into duel_v4.admission select id,clock_timestamp()+interval '1 hour'
from public.profiles where username in ('defensecapv41','defensecapv42','defensecapv43');
insert into public.wiki_pages(page_id,canonical_title)
values ('defcap-a','Defense Start'),('defcap-b','Defense Middle'),('defcap-c','Defense Goal');
insert into public.wiki_page_snapshots(id,page_id,revision_id,canonical_title_snapshot)
values ('d8000000-0000-4000-8000-0000000000a1','defcap-a','1','Defense Start'),
 ('d8000000-0000-4000-8000-0000000000b1','defcap-b','1','Defense Middle'),
 ('d8000000-0000-4000-8000-0000000000c1','defcap-c','1','Defense Goal');
insert into public.wiki_snapshot_links(snapshot_id,target_page_id,target_revision_id,target_title_snapshot,ordinal)
values ('d8000000-0000-4000-8000-0000000000a1','defcap-b','1','Defense Middle',0),
 ('d8000000-0000-4000-8000-0000000000b1','defcap-c','1','Defense Goal',0);

create temp table fixture(room uuid,offer uuid,request uuid,reply jsonb,saved jsonb);
insert into fixture default values;
create function pg_temp.actor(seat integer) returns text language sql as $$
 select set_config('request.jwt.claim.sub','d8000000-0000-4000-8000-00000000000'||seat,true)
$$;
create function pg_temp.action(operation text,input jsonb default '{}',request uuid default gen_random_uuid())
returns jsonb language sql as $$select public.act_duel_v4((select room from fixture),request,operation,input)$$;
create function pg_temp.state() returns jsonb language sql as $$select public.get_duel_v4_state((select room from fixture))$$;
create function pg_temp.new_room() returns void language plpgsql as $$
declare fresh uuid;code text;
begin
 perform pg_temp.actor(1);fresh:=public.create_duel_v4_room(gen_random_uuid());
 code:=public.get_duel_v4_state(fresh)->>'code';
 perform pg_temp.actor(2);perform public.join_duel_v4_room(code);perform pg_temp.actor(1);
 update fixture set room=fresh,offer=null,request=null,reply=null,saved=null;
 perform pg_temp.action('target','{"snapshotId":"d8000000-0000-4000-8000-0000000000c1"}');
 perform pg_temp.action('start','{"snapshotId":"d8000000-0000-4000-8000-0000000000a1"}');
end $$;
create function pg_temp.bag(seat integer,items text[],tier text default 'normal') returns void language plpgsql as $$
declare who uuid:=('d8000000-0000-4000-8000-00000000000'||seat)::uuid;
begin
 update duel_v4.grants set consumed_at=clock_timestamp(),consumed_request=gen_random_uuid()
 where room_id=(select room from fixture) and user_id=who and consumed_at is null;
 insert into duel_v4.grants(room_id,user_id,slot,item_id,base_tier,granted_at)
 select room,who,ordinal::smallint,item,tier,clock_timestamp()
 from fixture,unnest(items) with ordinality as choices(item,ordinal);
end $$;
create function pg_temp.grant_at(seat integer,position smallint) returns uuid language sql as $$
 select id from duel_v4.grants where room_id=(select room from fixture)
 and user_id=('d8000000-0000-4000-8000-00000000000'||seat)::uuid and slot=position and consumed_at is null
$$;
create function pg_temp.pending(item text,tier text default 'enhanced') returns uuid language plpgsql as $$
declare id uuid;
begin
 insert into duel_v4.reward_candidates(room_id,user_id,origin,ordinal,item_id,tier,offered_at)
 select room,auth.uid(),gen_random_uuid(),1,item,tier,clock_timestamp() from fixture returning reward_candidates.id into id;
 update fixture set offer=id;return id;
end $$;
create function pg_temp.claim(replace_id uuid default null,request_id uuid default gen_random_uuid()) returns jsonb language sql as $$
 select public.resolve_duel_v4_reward(room,offer,request_id,true,replace_id,duel_v4.reward_inventory_token(room,auth.uid())) from fixture
$$;
create function pg_temp.bag_record() returns jsonb language sql as $$
 select jsonb_build_object(
 'grants',(select jsonb_agg(to_jsonb(g) order by g.id) from duel_v4.grants g where g.room_id=f.room),
 'rewards',(select jsonb_agg(to_jsonb(c) order by c.id) from duel_v4.reward_candidates c where c.room_id=f.room),
 'members',(select jsonb_agg(jsonb_build_object('id',m.user_id,'enhance',m.pending_enhance,'weaken',m.pending_weaken) order by m.user_id)
 from duel_v4.members m where m.room_id=f.room)) from fixture f
$$;
create function pg_temp.seed_success(first_defense boolean default false) returns void language plpgsql as $$
declare seed double precision;good boolean;category double precision;
begin
 for i in 0..1000 loop
  seed:=i::double precision/1000;perform setseed(seed);good:=random()<0.5;category:=random();
  if good and (not first_defense or category>=0.25 and category<0.5) then perform setseed(seed);return;end if;
 end loop;raise exception 'NO_FIXTURE_SEED';
end $$;

-- D01/D02: initial draws admit every defense, later supplies skip the category.
create function pg_temp.supply_checks() returns setof text language plpgsql as $$
declare item text;begin
 foreach item in array array['parry','shield','correction'] loop
  update duel_v4.catalog set review_enabled=item_id=item;
  perform pg_temp.new_room();
  return next extensions.is(pg_temp.state()#>>'{inventory,0,itemId}',item,'D02 initial defense draw: '||item);
  update duel_v4.catalog set review_enabled=item_id in ('parry','shield','correction','undo');
  update duel_v4.rooms set started_at=clock_timestamp()-interval '20 seconds' where id=(select room from fixture);
  perform pg_temp.state();
  return next extensions.is((select item_id from duel_v4.grants where room_id=(select room from fixture) and user_id=auth.uid() and supply_round=1),'undo','D01 defense held supplies exploration: '||item);
  return next extensions.is((select supply_round from duel_v4.rooms where id=(select room from fixture)),1::bigint,'D01 supply round advances once');
  perform pg_temp.state();
  return next extensions.is((select count(*)::integer from duel_v4.grants where room_id=(select room from fixture) and user_id=auth.uid() and supply_round=1),1,'D01 repeated state cannot duplicate supply');
 end loop;
 update duel_v4.catalog set review_enabled=true;
end $$;
select * from pg_temp.supply_checks();

select pg_temp.new_room();
select is(pg_temp.state()->>'inventoryPolicy','defense-cap-v1','D16 server declares installed policy');
select ok(not has_function_privilege('authenticated','duel_v4.defense_held(uuid,uuid,uuid)','execute'),'D16 held-state helper stays private');
select ok(not has_function_privilege('anon','duel_v4.reward_draw_for(uuid,uuid,boolean,text)','execute'),'D16 draw helper stays private');
select pg_temp.bag(1,array['parry','shield']);
update fixture set saved=pg_temp.bag_record();
select is(jsonb_array_length(pg_temp.state()->'inventory'),2,'D03 existing excess remains visible');
select is(pg_temp.bag_record(),saved,'D03 state does not delete or convert existing defense') from fixture;
select is(pg_temp.action('item',jsonb_build_object('grantId',pg_temp.grant_at(1,2::smallint)))->>'code','SHIELD_ACTIVE','D03 existing shield remains usable');
update duel_v4.rooms set started_at=clock_timestamp()-interval '20 seconds' where id=(select room from fixture);
select pg_temp.state()->>'version';
select ok((select item_id not in ('parry','shield','correction') from duel_v4.grants where room_id=(select room from fixture) and user_id=auth.uid() and supply_round=1),'D03 remaining parry blocks new defense after consuming old shield');

-- D04: first defense reward removes the whole category from the second draw.
select pg_temp.new_room();select pg_temp.bag(1,array['roulette']);select pg_temp.seed_success(true);
select is(pg_temp.action('item',jsonb_build_object('grantId',pg_temp.grant_at(1,1::smallint)))->>'code','ROULETTE_WON','D04 successful roulette uses public command');
select is((select count(*)::integer from duel_v4.reward_candidates where room_id=(select room from fixture)),2,'D04 roulette still offers two rewards');
select is((select count(distinct item_id)::integer from duel_v4.reward_candidates where room_id=(select room from fixture)),2,'D04 rewards retain distinct IDs');
select is((select count(*)::integer from duel_v4.reward_candidates where room_id=(select room from fixture) and item_id in ('parry','shield','correction')),1,'D04 first defense excludes all defense from second reward');
select pg_temp.new_room();select pg_temp.bag(1,array['roulette','correction']);select pg_temp.seed_success();
select is(pg_temp.action('item',jsonb_build_object('grantId',pg_temp.grant_at(1,1::smallint)))->>'code','ROULETTE_WON','D04 roulette succeeds with held defense');
select ok((select count(*)=2 and bool_and(item_id not in ('parry','shield','correction') and tier='enhanced') from duel_v4.reward_candidates where room_id=(select room from fixture)),'D04 both rewards exclude held defense and keep enhanced tier');
select pg_temp.new_room();select pg_temp.bag(1,array['roulette','parry'],'weakened');select pg_temp.seed_success();
select is(pg_temp.action('item',jsonb_build_object('grantId',pg_temp.grant_at(1,1::smallint)))->>'code','ROULETTE_WON','D04 weakened roulette succeeds with held defense');
select ok((select count(*)=2 and count(distinct item_id)=2 and bool_and(item_id in ('ink','censor','trap','lost_link','bookmark','undo','search','link_index') and tier='normal')
 from duel_v4.reward_candidates where room_id=(select room from fixture)),'D04 weakened rewards retain normal tier and only eligible attack/exploration items');

-- D06-D08: transfer eligibility is checked before the thief is consumed.
select pg_temp.new_room();select pg_temp.bag(1,array['thief','parry']);select pg_temp.bag(2,array['shield','correction']);
update fixture set saved=pg_temp.bag_record(),request=gen_random_uuid();
update fixture set reply=pg_temp.action('item',jsonb_build_object('grantId',pg_temp.grant_at(1,1::smallint)),request);
select is(reply->>'code','THIEF_NO_TRANSFERABLE_GRANT','D06 defense-only target rejects thief before spend') from fixture;
select is(pg_temp.bag_record(),saved,'D06 rejected thief preserves both bags and modifiers') from fixture;
select is(pg_temp.action('item',jsonb_build_object('grantId',pg_temp.grant_at(1,1::smallint)),request),reply,'D06 rejected request replay is identical') from fixture;
select pg_temp.bag(2,array['shield','ink']);select pg_temp.seed_success();
update fixture set saved=jsonb_build_object('source',pg_temp.grant_at(2,2::smallint));
select is(pg_temp.action('item',jsonb_build_object('grantId',pg_temp.grant_at(1,1::smallint)))->>'code','THIEF_STOLEN','D07 mixed target permits eligible nondefense');
select ok((select item_id='ink' and stolen_from=(saved->>'source')::uuid from duel_v4.grants,fixture where grants.id=pg_temp.grant_at(1,1::smallint)),'D07 exact stolen card and source preserved');
select pg_temp.new_room();select pg_temp.bag(1,array['thief']);select pg_temp.bag(2,array['shield']);select pg_temp.seed_success();
select is(pg_temp.action('item',jsonb_build_object('grantId',pg_temp.grant_at(1,1::smallint)))->>'code','THIEF_STOLEN','D08 defense can be stolen into a defense-free bag');
select is((select item_id from duel_v4.grants where id=pg_temp.grant_at(1,1::smallint)),'shield','D08 stolen defense stays shield');

create function pg_temp.thief_tier_checks() returns setof text language plpgsql as $$
declare thief_tier text;source_tier text;thief_id uuid;source_id uuid;request_id uuid;result jsonb;saved_record jsonb;
begin
 foreach thief_tier in array array['normal','enhanced','weakened'] loop
  perform pg_temp.new_room();
  perform pg_temp.bag(1,array['thief','parry'],thief_tier);
  perform pg_temp.bag(2,array['shield','ink'],thief_tier);
  thief_id:=pg_temp.grant_at(1,1::smallint);source_id:=pg_temp.grant_at(2,2::smallint);
  if thief_tier<>'normal' then
   update duel_v4.grants set base_tier=case thief_tier when 'enhanced' then 'weakened' else 'enhanced' end where id=source_id;
   saved_record:=pg_temp.bag_record();
   result:=pg_temp.action('item',jsonb_build_object('grantId',thief_id));
   return next extensions.is(result->>'code','THIEF_NO_TRANSFERABLE_GRANT','D07 '||thief_tier||' thief excludes both held-defense conflict and wrong-tier nondefense');
   return next extensions.is(pg_temp.bag_record(),saved_record,'D07 '||thief_tier||' ineligible transfer preserves bags and modifiers');
  end if;
  source_tier:=case thief_tier when 'normal' then 'weakened' else thief_tier end;
  update duel_v4.grants set base_tier=source_tier where id=source_id;
  perform pg_temp.seed_success();request_id:=gen_random_uuid();
  result:=pg_temp.action('item',jsonb_build_object('grantId',thief_id),request_id);
  return next extensions.is(result->>'code','THIEF_STOLEN','D07 '||thief_tier||' thief transfers eligible nondefense');
  return next extensions.ok((select g.item_id='ink' and duel_v4.tier(g)=source_tier and g.stolen_from=source_id
   from duel_v4.grants g where g.id=pg_temp.grant_at(1,1::smallint)),'D07 '||thief_tier||' preserves exact source card and effective tier');
  saved_record:=pg_temp.bag_record();
  return next extensions.is(pg_temp.action('item',jsonb_build_object('grantId',thief_id),request_id),result,'D07 '||thief_tier||' success receipt replays identically');
  return next extensions.is(pg_temp.bag_record(),saved_record,'D07 '||thief_tier||' replay does not consume or transfer again');
 end loop;
end $$;
select * from pg_temp.thief_tier_checks();

-- D09-D11/D14: pending cards remain stable; validate before any replacement debit.
select pg_temp.new_room();select pg_temp.bag(1,array['parry']);select pg_temp.pending('shield');
update fixture set saved=pg_temp.bag_record(),request=gen_random_uuid();
update fixture set reply=pg_temp.claim(null,request);
select is(reply->>'code','DEFENSE_LIMIT_REACHED','D09 empty slot cannot accept a second defense') from fixture;
select is(pg_temp.bag_record(),saved,'D09 conflict preserves disclosed card, tier and held grant') from fixture;
select is(pg_temp.claim(null,request),reply,'D14 defense rejection replays without mutation') from fixture;
select throws_ok($$select pg_temp.claim(pg_temp.grant_at(1,1::smallint),request) from fixture$$,
 '22023','REQUEST_ID_REUSED','D14 reused reward request cannot change the replacement payload');
select is(pg_temp.bag_record(),saved,'D14 request-ID reuse rejection leaves grants and reward unchanged') from fixture;
select is(public.resolve_duel_v4_reward(room,offer,gen_random_uuid(),true,null,repeat('0',32))->>'code','STALE_INVENTORY','D14 stale inventory retains established error') from fixture;
select is(pg_temp.claim(pg_temp.grant_at(1,1::smallint))->>'code','REWARD_CLAIMED','D09 explicit existing-defense replacement works with empty slot');
select ok((select item_id='shield' and base_tier='enhanced' from duel_v4.grants where id=pg_temp.grant_at(1,1::smallint)),'D09 received card retains disclosed ID and tier');
select pg_temp.new_room();select pg_temp.bag(1,array['parry','ink']);select pg_temp.pending('correction');
update fixture set saved=pg_temp.bag_record();
select is(pg_temp.claim(pg_temp.grant_at(1,2::smallint))->>'code','DEFENSE_LIMIT_REACHED','D10 replacing nondefense cannot bypass cap');
select is(pg_temp.bag_record(),saved,'D10 invalid replacement debits nothing') from fixture;
select is(pg_temp.claim(gen_random_uuid())->>'code','ITEM_NOT_AVAILABLE','D14 invalid replacement still validates ownership');
select pg_temp.actor(2);
select is(public.resolve_duel_v4_reward(room,offer,gen_random_uuid(),false)->>'code','REWARD_UNAVAILABLE','D14 other player cannot resolve private offer') from fixture;
select pg_temp.actor(1);
select is(pg_temp.claim(pg_temp.grant_at(1,1::smallint))->>'code','REWARD_CLAIMED','D10 replacing defense succeeds');
select pg_temp.new_room();select pg_temp.bag(1,array['parry','parry']);select pg_temp.pending('shield');
update fixture set saved=pg_temp.bag_record();
select is(pg_temp.claim(pg_temp.grant_at(1,1::smallint))->>'code','DEFENSE_LIMIT_REACHED','D11 replacing one of legacy two defenses cannot perpetuate excess');
select is(pg_temp.bag_record(),saved,'D11 legacy cards remain intact after rejection') from fixture;
select is(public.resolve_duel_v4_reward(room,offer,gen_random_uuid(),false)->>'code','REWARD_DISCARDED','D11 conflicting reward may be declined') from fixture;
select pg_temp.pending('ink');
select is(pg_temp.claim(pg_temp.grant_at(1,1::smallint))->>'code','REWARD_CLAIMED','D11 replacing excess defense with nondefense is allowed');

-- D12: automatic delivery pauses at the original conflicting FIFO head.
select pg_temp.new_room();select pg_temp.bag(1,array['parry']);
select lives_ok($$select duel_v4.offer_rewards(room,auth.uid(),gen_random_uuid(),array['shield','ink'],'normal',clock_timestamp()) from fixture$$,'D12 conflict does not throw an automatic-delivery failure');
select is((select count(*)::integer from duel_v4.reward_candidates where room_id=(select room from fixture) and resolved_at is null),2,'D12 both disclosed cards remain pending');
select is(pg_temp.state()#>>'{reward,itemId}','shield','D12 nondefense cannot overtake the blocked FIFO head');
update fixture set offer=(pg_temp.state()#>>'{reward,id}')::uuid;
select is(public.resolve_duel_v4_reward(room,offer,gen_random_uuid(),false)->>'code','REWARD_DISCARDED','D12 explicit discard advances FIFO') from fixture;
update fixture set offer=(pg_temp.state()#>>'{reward,id}')::uuid;
select is(pg_temp.state()#>>'{reward,itemId}','ink','D12 next disclosed card keeps its identity');
select is(pg_temp.claim()->>'code','REWARD_CLAIMED','D12 next nondefense can enter the empty slot');

-- D05: a used enhanced protection is not counted, but a held defense is.
select pg_temp.new_room();select pg_temp.bag(1,array['shield'],'enhanced');
select pg_temp.action('item',jsonb_build_object('grantId',pg_temp.grant_at(1,1::smallint)));
select pg_temp.bag(1,array['parry']);select pg_temp.bag(2,array['ink']);select pg_temp.actor(2);
select pg_temp.action('item',jsonb_build_object('grantId',pg_temp.grant_at(2,1::smallint)));
update duel_v4.attacks set due_at=clock_timestamp()-interval '1 millisecond' where room_id=(select room from fixture) and resolved_at is null;
select pg_temp.actor(1);select pg_temp.state()->>'version';
select ok((select count(*)=1 and bool_and(item_id not in ('parry','shield','correction') and tier='normal') from duel_v4.reward_candidates where room_id=(select room from fixture)),'D05 enhanced shield attack reward avoids held defense');
select pg_temp.state()->>'version';
select is((select count(*)::integer from duel_v4.reward_candidates where room_id=(select room from fixture)),1,'D05 repeated state cannot duplicate block reward');
select pg_temp.new_room();select pg_temp.bag(1,array['shield'],'enhanced');
select pg_temp.action('item',jsonb_build_object('grantId',pg_temp.grant_at(1,1::smallint)));
select pg_temp.bag(1,array['correction']);select pg_temp.bag(2,array['trap']);select pg_temp.actor(2);
select pg_temp.action('item',jsonb_build_object('grantId',pg_temp.grant_at(2,1::smallint),'destinationPageId','defcap-b','expectedTargetSnapshotId','d8000000-0000-4000-8000-0000000000a1','expectedTargetProgressVersion',0));
select pg_temp.actor(1);
select is(pg_temp.action('move','{"snapshotId":"d8000000-0000-4000-8000-0000000000b1","fromSnapshotId":"d8000000-0000-4000-8000-0000000000a1","expectedProgressVersion":0}')->>'code','MOVED','D05 protected player passes trap');
select ok((select count(*)=1 and bool_and(item_id not in ('parry','shield','correction')) from duel_v4.reward_candidates where room_id=(select room from fixture)),'D05 enhanced shield trap reward also avoids held defense');

-- D15: immediate automatic effects may create and consume a temporary defense.
select pg_temp.new_room();select pg_temp.bag(1,array['parry']);
select lives_ok($$select * from duel_v4.automatic_effect((select r from duel_v4.rooms r where id=(select room from fixture)),auth.uid(),'d8000000-0000-4000-8000-000000000002','shield',clock_timestamp())$$,'D15 automatic shield effect is not blocked by held parry');
select is((select count(*)::integer from duel_v4.grants where room_id=(select room from fixture) and user_id=auth.uid() and consumed_at is null),1,'D15 temporary defense is consumed in the same transaction');
select ok((select exists(select from duel_v4.effects where room_id=(select room from fixture) and user_id=auth.uid() and kind='shield' and ended_at is null)),'D15 automatic shield effect actually applies');

-- Run the real enhanced-roulette eligibility probes, then distinguish committed
-- children/rewards from every temporary grant created by a rolled-back probe.
select pg_temp.new_room();select pg_temp.bag(1,array['roulette','parry'],'enhanced');
update fixture set saved=pg_temp.bag_record();select pg_temp.seed_success();
select is(pg_temp.action('item',jsonb_build_object('grantId',pg_temp.grant_at(1,1::smallint)))->>'code','ROULETTE_BOOSTED','D15 enhanced roulette executes real eligibility probes with a held defense');
select ok((select count(*) between 1 and 2 from duel_v4.roulette_automatic_effects where room_id=(select room from fixture)),'D15 enhanced roulette commits only its one or two selected automatic effects');
select ok((select bool_and(g.consumed_at is not null) from duel_v4.roulette_automatic_effects a
 join duel_v4.grants g on g.id=a.grant_id where a.room_id=(select room from fixture)),'D15 selected automatic-effect grants are consumed in their transaction');
select is((select count(*)::integer from duel_v4.grants g,fixture f where g.room_id=f.room
 and not exists(select from jsonb_array_elements(f.saved->'grants') prior where prior->>'id'=g.id::text)
 and not exists(select from duel_v4.roulette_automatic_effects a where a.grant_id=g.id)
 and not exists(select from duel_v4.reward_candidates c where c.delivered_grant=g.id)),0,'D15 rolled-back eligibility probes leave no unrecorded temporary grant');
select ok((select count(*)=2 and bool_and(item_id not in ('parry','shield','correction') and tier='enhanced')
 from duel_v4.reward_candidates where room_id=(select room from fixture)),'D04 enhanced roulette keeps two enhanced rewards and excludes held defense');
select is((select count(*)::integer from duel_v4.grants where room_id=(select room from fixture) and user_id=auth.uid()
 and consumed_at is null and item_id in ('parry','shield','correction')),1,'D15 automatic probes and effects do not add held defense');

select pg_temp.new_room();select pg_temp.bag(1,array['parry']);select pg_temp.pending('shield');
update duel_v4.reward_candidates set offered_at=clock_timestamp()-interval '16 seconds' where id=(select offer from fixture);
update fixture set saved=pg_temp.bag_record();
select is(pg_temp.claim(pg_temp.grant_at(1,1::smallint))->>'code','REWARD_UNAVAILABLE','D14 expired reward rejects before replacing held defense');
select is(pg_temp.bag_record(),saved,'D14 expired reward claim preserves both held grant and disclosed candidate') from fixture;

-- D14 terminal state and source ownership protections remain intact.
select pg_temp.pending('shield');select pg_temp.action('forfeit');
select is(pg_temp.claim(pg_temp.grant_at(1,1::smallint))->>'code','REWARD_UNAVAILABLE','D14 ended match cannot claim reward');
select * from finish();
rollback;
