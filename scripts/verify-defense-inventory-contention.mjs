// Two genuinely separate PostgreSQL connections against the pinned disposable DB.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { itemRaceBrowserRuntime } from "./item-race-review-runtime.mjs";
import { repoRoot,runPsql } from "./supabase-runtime-common.mjs";
assert.equal(process.env.CI,"true");assert.equal(process.env.GITHUB_ACTIONS,"true");
const {container}=itemRaceBrowserRuntime(false);
const directory=path.join(repoRoot,"test-results/defense-inventory");fs.mkdirSync(directory,{recursive:true});
const q=value=>"'"+String(value).replaceAll("'","''")+"'";
const actor="d8cc0000-0000-4000-8000-000000000001";
const guest="d8cc0000-0000-4000-8000-000000000002";
function sql(statement){const r=runPsql(container,statement);assert.equal(r.status,0,r.stderr);return r.stdout.trim();}
function json(statement){return JSON.parse(sql(statement).split("\n").find(line=>line.startsWith("{")));}
sql(`insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data)
 values(${q(actor)},'authenticated','authenticated','defense-contention-1@example.com','{}','{}'),
 (${q(guest)},'authenticated','authenticated','defense-contention-2@example.com','{}','{}');
 insert into public.profiles(id,username,nickname,synthetic_email)
 values(${q(actor)},'defcapcontention1','Contention 1','defense-contention-1@example.com'),
 (${q(guest)},'defcapcontention2','Contention 2','defense-contention-2@example.com');
 insert into duel_v4.admission(user_id,expires_at) values(${q(actor)},clock_timestamp()+interval '1 hour'),(${q(guest)},clock_timestamp()+interval '1 hour');
 insert into public.wiki_pages(page_id,canonical_title) values('defcap-contention-a','Contention Start'),('defcap-contention-b','Contention Goal');
 insert into public.wiki_page_snapshots(id,page_id,revision_id,canonical_title_snapshot)
 values('d8cc0000-0000-4000-8000-0000000000a1','defcap-contention-a','1','Contention Start'),
 ('d8cc0000-0000-4000-8000-0000000000b1','defcap-contention-b','1','Contention Goal');`);
function setup(){return json(`begin;create temp table contention_fixture(room uuid,candidate uuid) on commit drop;
 do $$declare fresh_room uuid;code text;candidate_id uuid;begin
 perform set_config('request.jwt.claim.sub',${q(actor)},true);
 fresh_room:=public.create_duel_v4_room(gen_random_uuid());code:=public.get_duel_v4_state(fresh_room)->>'code';
 perform set_config('request.jwt.claim.sub',${q(guest)},true);perform public.join_duel_v4_room(code);
 perform set_config('request.jwt.claim.sub',${q(actor)},true);
 perform public.act_duel_v4(fresh_room,gen_random_uuid(),'target','{"snapshotId":"d8cc0000-0000-4000-8000-0000000000b1"}');
 perform public.act_duel_v4(fresh_room,gen_random_uuid(),'start','{"snapshotId":"d8cc0000-0000-4000-8000-0000000000a1"}');
 update duel_v4.grants set consumed_at=clock_timestamp(),consumed_request=gen_random_uuid() where room_id=fresh_room and consumed_at is null;
 insert into duel_v4.reward_candidates(room_id,user_id,origin,ordinal,item_id,tier,offered_at)
 values(fresh_room,${q(actor)},gen_random_uuid(),1,'shield','enhanced',clock_timestamp()) returning id into candidate_id;
 insert into contention_fixture values(fresh_room,candidate_id);end $$;
 select json_build_object('room',room,'candidate',candidate,'token',duel_v4.reward_inventory_token(room,${q(actor)})) from contention_fixture;
 commit;`);}
function connection(label){
 const app="defense-review-"+label+"-"+randomUUID();
 const child=spawn("docker",["exec","-i","--env","PGAPPNAME="+app,container,"psql","-U","postgres","-d","postgres","-X","-At","-v","ON_ERROR_STOP=1"],{cwd:repoRoot,stdio:["pipe","pipe","pipe"]});
 let output="",stderr="";child.stdout.on("data",chunk=>{output+=chunk});child.stderr.on("data",chunk=>{stderr+=chunk});
 const done=new Promise((resolve,reject)=>{child.on("error",reject);child.on("close",code=>code===0?resolve(output):reject(Error(stderr)));});
 return {app,child,done,write:text=>child.stdin.write(text+"\n"),finish:text=>child.stdin.end(text+"\n"),output:()=>output};
}
async function until(check,label){const end=Date.now()+10_000;while(Date.now()<end){if(check())return;await new Promise(r=>setTimeout(r,30));}throw Error("Timeout: "+label);}
const evidence=[];
async function contention(order){
 const f=setup(),a=connection("a"),b=connection("b"),request=randomUUID();
 let released=false;
 try{
  a.write(`begin;set local statement_timeout='15s';set local request.jwt.claim.sub=${q(actor)};select id from duel_v4.rooms where id=${q(f.room)} for update;`);
  if(order==="claim-before-supply"){
   sql("update duel_v4.catalog set review_enabled=item_id in ('parry','undo');");
   a.write(`select public.resolve_duel_v4_reward(${q(f.room)},${q(f.candidate)},${q(request)},true,null,${q(f.token)});
    update duel_v4.rooms set started_at=clock_timestamp()-interval '20 seconds' where id=${q(f.room)};select 'LOCK_HELD';`);
   await until(()=>a.output().includes("LOCK_HELD"),"A claimed under room lock");
   b.finish(`set statement_timeout='15s';set request.jwt.claim.sub=${q(actor)};select public.get_duel_v4_state(${q(f.room)});`);
  }else{
   sql("update duel_v4.catalog set review_enabled=item_id='parry';");
   a.write(`update duel_v4.rooms set started_at=clock_timestamp()-interval '20 seconds' where id=${q(f.room)};
    select public.get_duel_v4_state(${q(f.room)});select 'LOCK_HELD';`);
   await until(()=>a.output().includes("LOCK_HELD"),"A supplied under room lock");
   b.finish(`set statement_timeout='15s';set request.jwt.claim.sub=${q(actor)};
    select public.resolve_duel_v4_reward(${q(f.room)},${q(f.candidate)},${q(request)},true,null,${q(f.token)});`);
  }
  await until(()=>Number(sql(`select count(*) from pg_stat_activity where application_name=${q(b.app)} and wait_event_type='Lock';`))===1,"Independent B connection waits on authoritative room lock");
  a.finish("commit;");released=true;
  const outputs=await Promise.all([a.done,b.done]);
  const bag=json(`select json_build_object('defenses',count(*) filter(where item_id in ('parry','shield','correction')),
    'items',json_agg(item_id order by slot),'roundOne',count(*) filter(where supply_round=1)) from duel_v4.grants
    where room_id=${q(f.room)} and user_id=${q(actor)} and consumed_at is null;`);
  assert.equal(bag.defenses,1,"Concurrent acquisition retains one unused defense");
  assert.equal(bag.roundOne,1,"Natural supply still gives one eligible card");
  const replies=outputs.map(output=>output.split("\n").filter(line=>line.startsWith("{")).map(line=>JSON.parse(line)));
  if(order==="claim-before-supply"){
   assert.equal(replies[0][0].code,"REWARD_CLAIMED");assert.deepEqual(bag.items,["shield","undo"]);
  }else{
   assert.equal(replies[1][0].code,"STALE_INVENTORY");
   const retry=json(`set request.jwt.claim.sub=${q(actor)};select public.resolve_duel_v4_reward(${q(f.room)},${q(f.candidate)},${q(randomUUID())},true,null,duel_v4.reward_inventory_token(${q(f.room)},${q(actor)}));`);
   assert.equal(retry.code,"DEFENSE_LIMIT_REACHED");
  }
  evidence.push({order,independentWaitObserved:true,items:bag.items,defenses:bag.defenses,naturalSupplyCount:bag.roundOne});
 }finally{
  if(!released)a.finish("rollback;");
  if(!b.child.stdin.writableEnded)b.finish("");
  await Promise.allSettled([a.done,b.done]);
  sql("update duel_v4.catalog set review_enabled=true;");
 }
}
await contention("claim-before-supply");await contention("supply-before-claim");
fs.writeFileSync(path.join(directory,"v4-defense-contention.json"),JSON.stringify({status:"passed",completedAt:new Date().toISOString(),cases:evidence},null,2)+"\n");
console.log("PASS v4 defense acquisition: two independent connections, both acquisition orders, observed room-lock wait");

const s5Setup=fs.readFileSync(path.join(repoRoot,"server-proposals/defense-inventory-cap-20261130/s5-contention-setup.sql"),"utf8");
const s5Evidence=[];
const ownerBegin="begin;grant ink_product_owner to postgres with set true;set local role ink_product_owner;";
const ownerCommit="reset role;revoke ink_product_owner from postgres granted by current_user;commit;";
const ownerJson=statement=>json(ownerBegin+statement+ownerCommit);
assert.equal(sql("select count(*) from pg_auth_members where roleid='ink_product_owner'::regrole and member='postgres'::regrole and grantor='postgres'::regrole;"),"0","Contention fixture starts without persistent owner membership");
async function s5Contention(order){
 const f=json("set app.defense_cap_review='local-only';\n"+s5Setup),a=connection("s5-a"),b=connection("s5-b"),request=randomUUID();
 const binding=q(JSON.stringify(f.binding))+"::jsonb";
 const state=`public.get_group_items_product_state_v1(${q(f.room)},${q(f.session)},${binding})`;
 const claim=(version,req=request)=>`public.act_group_items_product_v1(${q(f.room)},${q(f.session)},${binding},${q(req)},'reward_claim',jsonb_build_object('candidateId',${q(f.candidate)},'expectedInventoryVersion',${q(version)}))`;
 const due=`update ink_product_engine.ink_sessions_v1 set started_at=clock_timestamp()-interval '21 seconds' where session_id=${q(f.session)};
  update ink_product_engine.ink_supply_rounds_v1 set logical_due_at=(select started_at from ink_product_engine.ink_sessions_v1 where session_id=${q(f.session)}) where session_id=${q(f.session)} and selected_round=0;`;
 let released=false;
 try{
  a.write(ownerBegin+`set local statement_timeout='15s';set local request.jwt.claim.sub=${q(f.actor)};`);
  if(order==="claim-before-supply"){
   a.write(`select ${claim(f.inventoryVersion)};${due}select 'LOCK_HELD';`);
   await until(()=>a.output().includes("LOCK_HELD"),"S5 A claimed and retains public room/session locks");
   b.finish(`set statement_timeout='15s';set role authenticated;set request.jwt.claim.sub=${q(f.actor)};select ${state};`);
  }else{
   a.write(`${due}select ${state};select 'LOCK_HELD';`);
   await until(()=>a.output().includes("LOCK_HELD"),"S5 A supplied and retains public room/session locks");
   b.finish(`set statement_timeout='15s';set role authenticated;set request.jwt.claim.sub=${q(f.actor)};select ${claim(f.inventoryVersion)};`);
  }
  await until(()=>Number(sql(`select count(*) from pg_stat_activity where application_name=${q(b.app)} and wait_event_type='Lock';`))===1,"Independent S5 B connection waits on authority lock");
  a.finish(ownerCommit);released=true;const outputs=await Promise.all([a.done,b.done]);
  const result=ownerJson(`select json_build_object('defenses',count(*) filter(where item_id in ('parry','shield','correction')),
    'items',json_agg(item_id order by slot_index),'roundOne',count(*) filter(where source_round=1),
    'inventoryVersion',(select inventory_version::text from ink_product_engine.ink_members_v1 where session_id=${q(f.session)} and participant_id=${q(f.participant)}))
    from ink_product_engine.ink_grants_v1 where session_id=${q(f.session)} and owner_participant_id=${q(f.participant)} and consumed_at is null;`);
  assert.equal(result.defenses,1);assert.equal(result.roundOne,1);
  const replies=outputs.map(output=>output.split("\n").filter(line=>line.startsWith("{")).map(line=>JSON.parse(line)));
  if(order==="claim-before-supply"){
   assert.equal(replies[0][0].body.code,"REWARD_CLAIMED");
   assert.equal(result.items[0],"shield");assert.ok(!["parry","shield","correction"].includes(result.items[1]));
  }else{
   assert.equal(replies[1][0].body.code,"STALE_INVENTORY");assert.deepEqual(result.items,["parry"]);
   const retry=json(`set role authenticated;set request.jwt.claim.sub=${q(f.actor)};select ${claim(result.inventoryVersion,randomUUID())};`);
   assert.equal(retry.body.code,"DEFENSE_LIMIT_REACHED");
  }
  s5Evidence.push({order,independentWaitObserved:true,items:result.items,defenses:result.defenses,naturalSupplyCount:result.roundOne});
 }finally{
  if(!released)a.finish("rollback;");
  if(!b.child.stdin.writableEnded)b.finish("");
  await Promise.allSettled([a.done,b.done]);
 }
}
await s5Contention("claim-before-supply");await s5Contention("supply-before-claim");
assert.equal(sql("select count(*) from pg_auth_members where roleid='ink_product_owner'::regrole and member='postgres'::regrole and grantor='postgres'::regrole;"),"0");
fs.writeFileSync(path.join(directory,"s5-defense-contention.json"),JSON.stringify({status:"passed",completedAt:new Date().toISOString(),cases:s5Evidence},null,2)+"\n");
console.log("PASS S5 defense acquisition: two independent connections, both acquisition orders, observed public-authority lock wait");
