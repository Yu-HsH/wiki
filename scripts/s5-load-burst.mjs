// F. Direct authenticated HTTP over a disposable 8-player room, never a hosted service.
// Socket guards, synthetic documents and real startup adapted from s5-roulette-profile-ci.mjs.
// No installation of a probe RPC or helper function. The workflow provisions the DB profile.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createClient } from '@supabase/supabase-js';
import { parse, serialize } from 'parse5';
import { buildSearchDocument } from '../supabase/functions/duel-search/document.mjs';
import { readLinkSections } from '../supabase/functions/duel-search-v4/sections.mjs';
import { EXPECTED_IMAGE, EXPECTED_IMAGE_ID, repoRoot } from './supabase-runtime-common.mjs';
import { itemRaceBrowserRuntime } from './item-race-review-runtime.mjs';
import { createFixtureSnapshot } from './s5-roulette-fixture-snapshot.mjs';
import { LOST_LINK_SIGNATURE, LOST_LINK_ORIGINAL_SHA256, LOST_LINK_CANDIDATE_SHA256 } from './s5-roulette-profile-candidate.mjs';

const db = Number(process.argv[3]?.split('=')[1]);
assert.ok([77,78].includes(db));
const deadlineFirst=process.env.S5_DEADLINE_FIRST || '';
if(deadlineFirst){
  assert.ok(['action','state'].includes(deadlineFirst));
  assert.equal(process.argv.length,4);
  assert.equal(process.env.S5_INTEGRATED,'1');
  assert.equal(process.env.GITHUB_REF,'refs/heads/investigate/s5-db78-load-20261211');
  assert.equal(process.env.GITHUB_REPOSITORY,'Yu-HsH/wiki');
  assert.equal(process.env.LOAD_CELL,'F');assert.equal(db,78);
}
const manual = process.argv[4]==='--manual-check';
const stateCheck = process.argv[4]==='--state-check';
const forcedFrameOnly=process.env.S5_FORCED_FRAME_ONLY==='1';
assert.ok(!process.env.S5_FORCED_FRAME_ONLY||forcedFrameOnly);
if(forcedFrameOnly){
  assert.ok(stateCheck);assert.equal(db,78);
  assert.equal(process.env.S5_INTEGRATED,'1');assert.equal(process.env.LOAD_CELL,'L');
  assert.equal(process.env.GITHUB_REPOSITORY,'Yu-HsH/wiki');
  assert.equal(process.env.GITHUB_REF,'refs/heads/investigate/s5-db78-load-20261211');
}
const review = process.argv[4]==='--trap-review';
assert.deepEqual(process.argv.slice(2), ['--local-only','--db='+db,...(manual?['--manual-check']:review?['--trap-review']:stateCheck?['--state-check']:[])]);
if(review||stateCheck||manual)assert.equal(db,78);
if(manual){
  assert.equal(process.env.S5_INTEGRATED,'1');
  assert.equal(process.env.GITHUB_REF,'refs/heads/investigate/s5-db78-load-20261211');
  assert.equal(process.env.GITHUB_REPOSITORY,'Yu-HsH/wiki');
  assert.equal(process.env.LOAD_CELL,'M');
}
assert.equal(process.env.CI,'true'); assert.equal(process.env.GITHUB_ACTIONS,'true');
assert.ok(process.env.RUNNER_TEMP);
assert.ok(!process.env.DOCKER_HOST || process.env.DOCKER_HOST==='unix:///var/run/docker.sock');
assert.ok(!process.env.DOCKER_CONTEXT || process.env.DOCKER_CONTEXT==='default');
const runtime=itemRaceBrowserRuntime(false),container='supabase_db_wiki-packet13-r2-clean158';
assert.equal(runtime.container,container); assert.equal(runtime.env.API_URL,'http://127.0.0.1:54321');
const directory=path.join(repoRoot,'test-results/s5-load-burst'); fs.mkdirSync(directory,{recursive:true});
const q=value=>"'"+String(value).replaceAll("'","''")+"'";
const hash=value=>createHash('sha256').update(value).digest('hex');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const token=randomUUID().replaceAll('-','').slice(0,10),started=performance.now();
const activeConnections=new Set(),processes=new Set();
const cleanError=error=>String(error?.message??error).replace(/\beyJ[\w-]*\.[\w-]+\.[\w-]+\b/g,'[JWT]')
  .replace(/\bBearer\s+\S+/gi,'Bearer [REDACTED]').replace(/(?:https?|postgres(?:ql)?):\/\/[^\s"'<>]+/g,'[URL]').slice(-2500);
const git=args=>{const r=spawnSync('git',args,{cwd:repoRoot,encoding:'utf8',stdio:['ignore','pipe','pipe']});assert.equal(r.status,0);return r.stdout.trim();};
const plan = review ? Array.from({length:48},(_,i)=>i%8<4?'roulette':'mixed') : Array.from({length: 4}, () =>
  ['moves','roulette','mixed','ink','mixed','roulette','singles','roulette','mixed']).flat();
const report = {
  version:1, mode:'8-player-authenticated-rpc-bursts',db,
  startedAt:new Date().toISOString(),status:'running',
  sourceCommit:git(['rev-parse','HEAD']),sourceTree:git(['rev-parse','HEAD^{tree}']),
  design:{
    plan, players:8, linkCount:870,
    lanes:{
      moves:'8 ordinary links together',
      roulette:'1 enhanced roulette, then 7 simultaneous moves after 200ms',
      mixed:'1 enhanced roulette, then 1 two-target ink and 6 moves together after 200ms',
      ink:'3 two-target ink attacks and 5 moves together',
      singles:'3 single-target ink attacks and 5 moves together',
    },
    sampling:'All public draws retained. Fixed schedule, not fixed RNG. Each wave restores the prepared baseline, then reads 8 STATE frames before measurement.',
    attackResolution:'After accepted attacks, follow up with concurrent STATE calls after the 1500ms warning window. Check each manual child via the engine table.',
    lockSamples:'Active PostgREST action RPCs in this DB sampled around 100ms apart. PID is not mapped to a specific actor. No request tracing wrappers.',
  },
  limitations:[
    'Synthetic grants and restoration between waves test contention, not natural item frequency or accumulated play.',
    'No Chromium rendering, Realtime, hosted IO, Edge or real external network. Different runners and draws are not matched pairs.',
    'Real supply clock continues between waves. Snapshot restoration changes physical bloat and cache. Follow-up STATE is separate from action timings.',
  ],
  setupCalls:[],phases:[],errors:[],waves:[],snapshot:{},
};
if(review){
  report.mode='DB78-trap-review';
  report.review={};
  report.design.review='5 fixed parent IDs, instrumented and uninstrumented. 48 public waves, 24 per arm in ABBA order. Real independent draws and real clocks.';
}
if(stateCheck){
  report.mode='DB78-read-move-interleaving';
  report.design={actors:8,interleaveAfter:'product member snapshot, before heartbeat',clonesOnly:true};
  report.frames={};
}
if(forcedFrameOnly){
  report.mode='DB78-forced-move-state-interleaving';
  report.design={actors:8,forcedMove:'Actual normal lost_link and natural due-time resolution',
    purpose:'Reproduce the private reader old-frame/new-S5-tail race and verify one-snapshot member projection.',
    timing:'Deliberate advisory interleaving only; no performance inference.'};
  report.forcedFrames={};
}
const save=()=>fs.writeFileSync(path.join(directory,'report.json'),JSON.stringify(report,null,2)+'\n');
save();
const budgetMs=process.env.S5_ROULETTE_LIGHT?900000:420000;
const watchdog=setTimeout(()=>{report.status='budget_exceeded';report.errors.push(`${budgetMs/1000}-second burst script budget`);save();
  for(const connection of activeConnections)connection.child.kill('SIGTERM');for(const child of processes)child.kill('SIGTERM');process.exit(124);},budgetMs);

function command(program,args,{input,timeout=15000,maxOutput=24000000}={}){
  return new Promise((resolve,reject)=>{const child=spawn(program,args,{cwd:repoRoot,stdio:[input===undefined?'ignore':'pipe','pipe','pipe']});
    processes.add(child);let out='',err='',settled=false;
    const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);error?reject(error):resolve(value);};
    const timer=setTimeout(()=>{child.kill('SIGTERM');finish(Error(program+' timeout'));},timeout);
    child.stdout.on('data',c=>{out+=c;if(out.length>maxOutput){child.kill('SIGTERM');finish(Error(program+' output limit'));}});
    child.stderr.on('data',c=>{err=(err+c).slice(-6000);});child.on('error',e=>finish(Error(cleanError(e))));
    child.on('close',code=>{processes.delete(child);finish(code===0?null:Error(program+' exit '+code+': '+cleanError(err)),out.trim());});
    if(child.stdin){child.stdin.on('error',e=>finish(Error(cleanError(e))));child.stdin.end(input);}
  });
}
const docker=(args,input,timeout=15000)=>command('docker',args,{input,timeout});
let databaseUser='postgres';
const psqlArgs=(applicationName)=>['exec','-i','--user','postgres',
  ...(applicationName?['--env','PGAPPNAME='+applicationName]:[]),'--env',
  'PGOPTIONS=-c app.s5_latency_profile=local-only -c plpgsql.check_asserts=on -c statement_timeout=8s -c idle_in_transaction_session_timeout=15s -c work_mem=2184kB -c jit=off',
  container,'psql','-Xw','-h','/var/run/postgresql','-p','5432','-U',databaseUser,'-d','postgres','-v','ON_ERROR_STOP=1','-qAt','-f','-'];
const sqlAsync=statement=>docker(psqlArgs(),statement);
const jsonAsync=async statement=>JSON.parse(await sqlAsync(statement));
// Fixture setup inherited from the earlier actual-browser fixture uses short
// synchronous socket calls only outside observation/concurrent phases.
function sql(statement){const r=spawnSync('docker',psqlArgs(),{cwd:repoRoot,input:statement,encoding:'utf8',timeout:15000,maxBuffer:24000000});
  if(r.error||r.status!==0)throw Error('Fixture SQL: '+cleanError(r.error??r.stderr));return r.stdout.trim();}
const json=statement=>JSON.parse(sql(statement));
class Connection{
  constructor(name,{applicationName,tracked=true}={}){this.name=name;this.stderr='';this.closed=false;if(tracked)activeConnections.add(this);
    this.child=spawn('docker',psqlArgs(applicationName),{cwd:repoRoot,stdio:['pipe','pipe','pipe']});
    this.child.stderr.on('data',c=>{
      const incoming=this.stderr+c;
      this.sqlError??=incoming.match(/^.*(?:ERROR|FATAL):[^\n]*(?:\n(?:DETAIL|HINT):[^\n]*)*/m)?.[0]?.slice(0,1600);
      this.stderr=incoming.slice(-4000);
    });
    createInterface({input:this.child.stdout}).on('line',line=>{if(!this.pending)return;
      if(line.trim()!==this.pending.marker){if(line.trim())this.pending.lines.push(line.trim());return;}
      const p=this.pending;this.pending=null;clearTimeout(p.timer);p.resolve(p.lines.join('\n'));});
    this.done=new Promise(resolve=>{this.child.on('error',e=>this.fail(e));this.child.on('close',code=>{this.closed=true;activeConnections.delete(this);this.fail(Error(name+' SQL exit '+code+': '+cleanError(this.stderr)));resolve();});});
    this.child.stdin.on('error',e=>this.fail(e));}
  fail(error){if(this.pending){clearTimeout(this.pending.timer);this.pending.reject(error);this.pending=null;}}
  exec(statement,timeout=12000){assert.ok(!this.closed&&!this.pending,this.name+' must be idle');return new Promise((resolve,reject)=>{
    const marker='roulette_'+randomUUID().replaceAll('-','');const timer=setTimeout(()=>{this.fail(Error(this.name+' marker timeout'));this.child.kill('SIGTERM');},timeout);
    this.pending={marker,timer,resolve,reject,lines:[]};this.child.stdin.write(statement+'\n\\echo '+marker+'\n');});}
  async close(){if(!this.closed)this.child.stdin.end('ROLLBACK;\n\\q\n');await this.done;}
}
async function until(check,label,budget=60000){const end=Date.now()+budget;let last;
  while(Date.now()<end){try{if(await check())return;}catch(e){last=cleanError(e);}await delay(250);}throw Error(label+' timeout '+(last??''));}
const admin=createClient(runtime.env.API_URL,runtime.env.SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
async function callRpc(client,name,args){const begin=performance.now(),startEpochMs=Date.now();
  const {data,error}=await client.rpc(name,args).abortSignal(AbortSignal.timeout(12000));
  return {data,error:error?{code:error.code,message:cleanError(error)}:null,elapsedMs:performance.now()-begin,startEpochMs,endEpochMs:Date.now()};}
async function requiredRpc(client,name,args){const result=await callRpc(client,name,args);assert.equal(result.error,null,name+': '+JSON.stringify(result.error));return result.data;}
const stateArgs=f=>({p_room:f.room,p_session:f.session,p_binding:f.binding});
const actionArgs=(f,operation,payload,request=randomUUID())=>({...stateArgs(f),p_request:request,p_operation:operation,p_payload:payload});
const inspect=async name=>JSON.parse(await docker(['inspect',name,'--format','{{json .}}']));
const safeContainer=info=>({name:info.Name,id:info.Id,image:info.Config.Image,restartCount:info.RestartCount,
  startedAt:info.State.StartedAt,health:info.State.Health?.Status,
  limits:Object.fromEntries(['Memory','MemorySwap','NanoCpus','CpuQuota','CpuPeriod'].map(key=>[key,info.HostConfig[key]]))});
async function stage(name,fn){report.phase=name;save();console.log('burst-phase '+name);const start=performance.now();await fn();
  report.phases.push({name,elapsedMs:performance.now()-start,completedAt:new Date().toISOString()});save();}

async function createFixture() {
  const f = { users: [], linkCount:870, binding:{ namespace:'ink-s4-product',schemaVersion:'candidate-v3',
    rulesVersion:'ink-s5-test-v1',catalogVersion:'ink-s5-test-v1',modePolicyVersion:'wikipedia-s5-test-v1',policyDigest:hash(token) } };
  const targets = Array.from({length:871}, (_,i) => ({ publicId:randomUUID(), page:String(98610000+i), revision:String(8100+i),
    title:i<2 ? `Realtime loop ${i} ${token}` : `Realtime target ${i} ${token}` }));
  f.candidates = Array.from({length:8}, (_,i) => ({ publicId:randomUUID(), page:String(98600000+i),revision:String(7100+i),title:`Realtime candidate ${i} ${token}` }));
  f.loops = targets.slice(0,2); f.cached = targets.slice(0,6); f.documents = [...f.candidates,...f.cached];
  for (const document of f.documents) {
    document.links = targets.filter(target => target.page!==document.page).slice(0,f.linkCount);
    document.html = '<div class="mw-parser-output"><h2>연결 문서</h2>' + document.links.map((link,i) =>
      `<p>지속 관측 본문 ${i} <a href="/wiki/${encodeURIComponent(link.title)}">${link.title}</a> 연결 문서 설명입니다.</p>`).join('') + '</div>';
    const parsed = buildSearchDocument(document.html,{currentTitle:document.title,links:document.links.map(link=>({title:link.title,pageId:link.page}))},{parse,serialize});
    document.nodes = parsed.textNodes;
    const sections = readLinkSections(parsed.documentHtml,parse);
    document.sections = Object.fromEntries(document.links.map(link=>[link.page,sections[link.title]??'본문']));
  }
  for (let i=0;i<8;i++) {
    const username=`rt_${token}_${i}`,email=username+'@local.test',password='Local-'+randomUUID()+'!';
    const created=await admin.auth.admin.createUser({email,password,email_confirm:true,user_metadata:{username,nickname:'Realtime '+i}});
    assert.equal(created.error,null);
    const client=createClient(runtime.env.API_URL,runtime.env.ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
    let signed;
    for(let attempt=0;attempt<3;attempt++) { signed=await client.auth.signInWithPassword({email,password}); if(!signed.error&&signed.data?.session)break;await delay(500*(attempt+1)); }
    assert.equal(signed.error,null); assert.ok(signed.data?.session);
    f.users.push({id:created.data.user.id,client});
    sql(`INSERT INTO public.profiles(id,username,nickname,synthetic_email) VALUES(${q(created.data.user.id)},${q(username)},${q('Realtime '+i)},${q(email)}) ON CONFLICT(id) DO NOTHING;`);
  }
  const b=q(JSON.stringify(f.binding)),fixed=[randomUUID(),randomUUID()];
  sql(`BEGIN;
    INSERT INTO public.wiki_pages(page_id,canonical_title) VALUES ${[...f.candidates,...targets].map(p=>`(${q(p.page)},${q(p.title)})`).join(',')};
    INSERT INTO public.wiki_page_snapshots(id,page_id,revision_id,canonical_title_snapshot) VALUES
      ${[...f.candidates,...f.cached].map(p=>`(${[p.publicId,p.page,p.revision,p.title].map(q).join(',')})`).join(',')};
    INSERT INTO public.wiki_snapshot_links(snapshot_id,target_page_id,target_revision_id,target_title_snapshot,link_text,ordinal) VALUES
      ${f.documents.flatMap(p=>p.links.map((link,i)=>`(${q(p.publicId)},${q(link.page)},NULL,${q(link.title)},${q(link.title)},${i})`)).join(',')};
    SET LOCAL ROLE ink_product_owner;
    INSERT INTO ink_product.wiki_snapshots(id,page_id,revision_id,canonical_title,wiki_snapshot_id) VALUES
      (${q(fixed[0])},'98690000','1','Realtime unused fixed start',${q(randomUUID())}),(${q(fixed[1])},'98690001','1','Realtime unused fixed goal',${q(randomUUID())});
    INSERT INTO ink_product.wiki_documents(snapshot_id,document_html,document_digest) VALUES
      ${fixed.map(id=>`(${q(id)},'<p>Unused fixed policy</p>',${q(hash('<p>Unused fixed policy</p>'))})`).join(',')};
    INSERT INTO ink_product.wiki_links(snapshot_id,page_id,canonical_title,aliases) VALUES(${q(fixed[0])},'98690001','Realtime unused fixed goal','{}');
    INSERT INTO ink_product.policies VALUES(${b}::jsonb,3,8,1500,${q(fixed[0])},${q(fixed[1])});
    INSERT INTO ink_product.wiki_course_pages VALUES(${b}::jsonb,'98690000',${q(fixed[0])}),(${b}::jsonb,'98690001',${q(fixed[1])});
    INSERT INTO ink_product.s5_phase1_policies_v1 VALUES(${b}::jsonb,'s5-phase1-20261113-v1');
    INSERT INTO ink_product.s5_phase2_policies_v1 VALUES(${b}::jsonb);
    INSERT INTO ink_product.s5_phase3_policies_v1 VALUES(${b}::jsonb);
    INSERT INTO ink_product.s5_phase4_policies_v1 VALUES(${b}::jsonb);
    INSERT INTO ink_product.s5_phase5_policies_v1 VALUES(${b}::jsonb);
    INSERT INTO ink_product.entry_policy_v1 VALUES('review',${b}::jsonb,true,1,'group-3-8-20m-third-120s-v1')
      ON CONFLICT(channel) DO UPDATE SET binding=excluded.binding,admission_enabled=true;
    COMMIT;`);
  async function roomAction(index,operation,payload={}) {
    const expected=['create','join'].includes(operation)?null:sql(`SELECT version::text FROM ink_product.rooms WHERE id=${q(f.room)};`);
    const response=await callRpc(f.users[index].client,'act_group_items_product_room_v1',{p_operation:operation,
      p_room:['create','join'].includes(operation)?null:f.room,p_request:randomUUID(),p_expected_version:expected,p_binding:f.binding,p_payload:payload});
    report.setupCalls.push({actor:index,operation,elapsedMs:response.elapsedMs,error:response.error,ok:response.data?.ok,code:response.data?.code});
    assert.equal(response.error,null);assert.equal(response.data?.ok,true,'Setup public room action: '+operation);return response.data;
  }
  f.room=(await roomAction(0,'create',{freeWiki:true})).roomId;
  const code=sql(`SELECT code FROM ink_product.rooms WHERE id=${q(f.room)};`);
  for(let i=0;i<8;i++) {if(i)await roomAction(i,'join',{roomCode:code});await roomAction(i,'candidate',{snapshotId:f.candidates[i].publicId});await roomAction(i,'ready');}
  report.fixture={room:f.room,players:8,linkCount:f.linkCount,candidates:8,
    policies:{phases:[1,2,3,4,5],channel:'review',lifecycle:'group-3-8-20m-third-120s-v1',
      source:'scripts/item-mode-launch.psql: production launch requires all five phase policies',
      scope:'fixture rows only; existing functions and schema are unchanged'},
    documents:f.documents.map(p=>({page:p.page,publicSnapshot:p.publicId,htmlBytes:Buffer.byteLength(p.html),textNodes:p.nodes.length,links:p.links.length,sha256:hash(p.html)})),
    publicCache:json("SELECT jsonb_build_object('pages',(SELECT count(*) FROM public.wiki_pages),'snapshots',(SELECT count(*) FROM public.wiki_page_snapshots),'links',(SELECT count(*) FROM public.wiki_snapshot_links));")};
  return f;
}

async function readStates(f,label){
  const frames=[];
  for(let actor=0;actor<8;actor++){
    const response=await callRpc(f.users[actor].client,'get_group_items_product_state_v1',stateArgs(f));
    assert.equal(response.error,null,label+': '+JSON.stringify(response.error));
    assert.equal(response.data?.body?.code,'STATE',label+': '+JSON.stringify(response.data));
    assert.equal(response.data.scope.actorId,f.users[actor].id);assert.equal(response.data.scope.sessionId,f.session);
    assert.equal(response.data.body.self.status,'playing');frames.push(response.data.body);
  }
  return frames;
}
function normalPayload(f,frame,target){return {expectedProgressVersion:String(frame.self.progressVersion),
  expectedPageId:frame.self.currentPageId,expectedRevisionId:frame.self.currentRevisionId,
  expectedSnapshotId:frame.self.currentSnapshotId,targetPageId:target.page,targetSnapshotId:target.publicId};}
async function setupMove(f,actor,target){
  const state=await requiredRpc(f.users[actor].client,'get_group_items_product_state_v1',stateArgs(f));
  const response=await callRpc(f.users[actor].client,'act_group_items_product_v1',actionArgs(f,'normal_link',normalPayload(f,state.body,target)));
  report.setupCalls.push({actor,operation:'normal_link',targetPage:target.page,...response});
  assert.equal(response.error,null);assert.equal(response.data?.body?.code,'MOVED');assert.equal(response.data?.body?.ok,true);
}
async function prepareCurrent(f,actor,page){
  const response=await callRpc(admin,'prepare_s5_wiki_document_v1',{p_room:f.room,p_actor:f.users[actor].id,
    p_snapshot:page.publicId,p_html:page.html,p_nodes:page.nodes,p_sections:page.sections});
  report.setupCalls.push({actor,operation:'prepare-current-document',page:page.page,...response});
  assert.equal(response.error,null);assert.equal(response.data,true);
  const digest=await jsonAsync(`SELECT jsonb_build_object('document',d.document_digest,'search',x.document_hash)
    FROM ink_product.members m JOIN ink_product.wiki_documents d ON d.snapshot_id=m.snapshot_id
    JOIN ink_product_engine.ink_s5_search_documents_v1 x ON x.snapshot_id=m.snapshot_id
    WHERE m.room_id=${q(f.room)} AND m.actor_id=${q(f.users[actor].id)};`);
  assert.equal(digest.document,hash(page.html));assert.equal(digest.search,hash(page.html));
}
async function finishFixture(f){
  const response=await callRpc(f.users[0].client,'act_group_items_product_room_v1',{
    p_operation:'start_scheduled',p_room:f.room,p_request:randomUUID(),p_binding:f.binding,p_payload:{},
    p_expected_version:await sqlAsync(`SELECT version::text FROM ink_product.rooms WHERE id=${q(f.room)};`)});
  report.setupCalls.push({actor:0,operation:'start_scheduled',...response});assert.equal(response.error,null);assert.equal(response.data?.ok,true);
  await until(async()=>{
    const room=await requiredRpc(f.users[0].client,'get_group_items_product_room_v1',{p_room:f.room,p_binding:f.binding});
    f.session=await sqlAsync(`SELECT session_id FROM ink_product.rooms WHERE id=${q(f.room)};`);
    if(room.phase!=='playing'||!f.session)return false;
    const state=await callRpc(f.users[0].client,'get_group_items_product_state_v1',stateArgs(f));
    return !state.error&&state.data?.body?.code==='STATE'&&state.data.body.self.status==='playing';
  },'Original room start and STATE',45000);
  const initial=await readStates(f,'initial');
  const start=f.documents.find(page=>page.page===String(initial[0].self.currentPageId));assert.ok(start);
  await prepareCurrent(f,0,start);
  // Original preparation only accepts the playing actor's current frame.
  // Genuine actor1 moves prepare all six cached pages; no preparation bypass.
  for(const page of f.cached){await setupMove(f,1,page);await prepareCurrent(f,1,page);}
  for(const actor of [0,2,3,4,5,6,7])await setupMove(f,actor,f.cached[actor % f.cached.length]);
  report.fixture.preparedPages=[start.page,...f.cached.map(p=>p.page)];
  report.fixture.preparation='Original public moves and current-frame service preparation; actor1 has six moves, other actors one move each.';
  if(deadlineFirst)return;
  await until(async()=>{
    const frames=await readStates(f,'natural supply wait');
    report.fixture.naturalInventory=frames.map((body,actor)=>({actor,serverObservedAt:body.serverObservedAt,
      supply:body.supply,inventoryVersion:body.self.inventoryVersion,inventory:body.inventory}));
    if(frames.every(body=>body.inventory.length===2))return true;
    await delay(750);return false;
  },'All eight inventories naturally contain two grants',60000);

  // Use the lowest occupied slot. Never pick by item name alone since duplicates are possible.
  f.held = [];
  for (const [actor,item] of ['roulette','ink','ink','ink'].entries()) {
    const grant = await jsonAsync(`WITH chosen AS MATERIALIZED (
      SELECT g.grant_id,g.item_id,g.base_tier FROM ink_product_engine.ink_grants_v1 g
      JOIN ink_product_engine.ink_members_v1 m ON m.session_id=g.session_id
        AND m.participant_id=g.owner_participant_id AND m.owner_epoch=g.owner_epoch
      WHERE g.session_id=${q(f.session)}::uuid AND m.user_id=${q(f.users[actor].id)}::uuid AND g.consumed_at IS NULL
      ORDER BY g.slot_index LIMIT 1), changed AS (
      UPDATE ink_product_engine.ink_grants_v1 g SET item_id=${q(item)},base_tier='enhanced' FROM chosen c
      WHERE g.session_id=${q(f.session)}::uuid AND g.grant_id=c.grant_id RETURNING g.grant_id)
      SELECT jsonb_build_object('before',(SELECT to_jsonb(c) FROM chosen c),'id',(SELECT grant_id FROM changed));`);
    assert.ok(grant.id);
    f.held.push({...grant,item,actor});
  }
  report.fixture.held = f.held;
  report.fixture.session=f.session;
  verifyInventory(f,await readStates(f,'fixture final'));
  report.fixture.safeClosure=await jsonAsync(`WITH at AS MATERIALIZED(SELECT clock_timestamp() value),
    pages AS(SELECT s.* FROM ink_product.s5_room_pages_v1(${q(f.room)}::uuid) p
      JOIN ink_product.wiki_snapshots s ON s.id=p.snapshot_id WHERE s.page_id IN(${report.fixture.preparedPages.map(q).join(',')})),
    all_frames AS(SELECT m.participant_id,s.page_id,
      ink_product_engine.ink_s5_lost_link_candidates_v1(jsonb_populate_record(NULL::ink_product_engine.ink_members_v1,
        to_jsonb(m)||jsonb_build_object('current_page_id',s.page_id,'current_revision_id',s.revision_id)),at.value) destinations
      FROM ink_product_engine.ink_members_v1 m CROSS JOIN pages s CROSS JOIN at WHERE m.session_id=${q(f.session)}::uuid)
    SELECT jsonb_agg(to_jsonb(all_frames) ORDER BY participant_id,page_id) FROM all_frames;`);
  assert.equal(report.fixture.safeClosure.length,56);
  for(const frame of report.fixture.safeClosure){assert.ok(frame.destinations.length>=5);
    assert.ok(frame.destinations.every(page=>report.fixture.preparedPages.includes(page)));}
  await sqlAsync('ANALYZE public.wiki_pages; ANALYZE public.wiki_page_snapshots; ANALYZE public.wiki_snapshot_links;');
}

function verifyInventory(f, frames) {
  for (const {id,item,actor} of f.held) {
    const grant=frames[actor].inventory.find(g=>g.grantId===id);
    assert.equal(grant?.itemId,item);
    assert.equal(grant.effectiveTier,'enhanced');
  }
}

function requests(f,frames,lane) {
  const hasRoulette=['mixed','roulette'].includes(lane);
  const attackers=['singles','ink'].includes(lane)?[1,2,3]:lane==='mixed'?[1]:[];
  return frames.map((body,actor)=>{
    const grant={grantId:f.held[actor]?.id,expectedInventoryVersion:String(body.self.inventoryVersion)};
    if(actor===0&&hasRoulette) return {actor,operation:'roulette',payload:grant,offsetMs:0};
    const offsetMs=hasRoulette?200:0;
    if(attackers.includes(actor)) {
      const targets=lane==='singles'?[actor+3]:[[4,5],[6,7],[4,6]][actor-1];
      const targetParticipantIds=targets.map(i=>frames[i].self.participantId);
      for(const id of targetParticipantIds)assert.ok(body.targets.some(t=>t.participantId===id&&t.eligible));
      return {actor,operation:'attack',payload:{...grant,targetParticipantIds},offsetMs};
    }
    const target=f.loops.find(p=>p.page!==String(body.self.currentPageId));
    return {actor,operation:'normal_link',payload:normalPayload(f,body,target),offsetMs};
  });
}

const activitySql=`SELECT jsonb_build_object('at',clock_timestamp(),'activity',
  coalesce(jsonb_agg(jsonb_build_object('pid',a.pid,'start',a.backend_start,
    'queryStart',a.query_start,'waitType',a.wait_event_type,'waitEvent',a.wait_event,
    'blockers',pg_blocking_pids(a.pid)) ORDER BY a.pid),'[]'::jsonb))
  FROM pg_stat_activity a WHERE a.datname=current_database() AND a.pid<>pg_backend_pid()
    AND a.backend_type='client backend' AND a.state='active'
    AND a.query ILIKE '%act_group_items_product_v1%';`;
const helperSql=`SELECT encode(sha256(convert_to(pg_get_functiondef(${q(LOST_LINK_SIGNATURE)}::regprocedure),'UTF8')),'hex');`;
let f,snapshot,activity,experiment;
async function wave(index,lane) {
  const restore=await snapshot.restore();
  const frames=await readStates(f,'wave-'+index);
  verifyInventory(f,frames);
  const rows=requests(f,frames,lane);
  const sample={index,lane,...(review?{candidate:[1,2].includes(index%4)}:{}),restoreIndex:restore.index,actions:rows,activity:[],startedAt:new Date().toISOString()};
  report.waves.push(sample);
  let running=true;
  const collector=(async()=>{
    try {
      while(running) {
        const start=performance.now();
        sample.activity.push(JSON.parse(await activity.exec(activitySql,2500)));
        if(running)await delay(Math.max(0,100-(performance.now()-start)));
      }
    }catch(error){report.errors.push({index,collector:cleanError(error)});}
  })();
  const t=performance.now();
  try {
    const outcomes=await Promise.allSettled(rows.map(async row=>{
      if(row.offsetMs)await delay(Math.max(0,row.offsetMs-(performance.now()-t)));
      const args=actionArgs(f,row.operation,row.payload);
      row.requestId=args.p_request;
      row.actualOffsetMs=performance.now()-t;
      const {data,...meta}=await callRpc(f.users[row.actor].client,'act_group_items_product_v1',args);
      Object.assign(row,meta,{result:data?.body});
      if(row.error){report.errors.push({index,actor:row.actor,error:row.error});return;}
      assert.equal(data.scope.actorId,f.users[row.actor].id);
      assert.equal(data.scope.sessionId,f.session);
      assert.equal(row.result.requestId,row.requestId);
      assert.equal(row.result.operation,row.operation);
      assert.equal(typeof row.result.ok,'boolean');
      if(!row.result.ok){
        // Preserve game rejections separately. No filtering of HTTP failures.
        if(lane!=='mixed'&&lane!=='roulette'||row.operation==='roulette'||
           ['INVALID_TARGETS','INVALID_INPUT','WRONG_ITEM_KIND','LINK_NOT_VERIFIED'].includes(row.result.code))
          report.errors.push({index,actor:row.actor,unexpectedRejection:row.result.code});
        return;
      }
      if(row.operation==='roulette') {
        assert.equal(row.result.code,'ROULETTE_RESOLVED');
        assert.equal(typeof row.result.success,'boolean');
        const count=row.result.automaticChildren?.length??0;
        assert.ok(row.result.success?[1,2].includes(count):count===0);
      }else if(row.operation==='attack'){
        assert.equal(row.result.code,'ATTACK_ACCEPTED');
        assert.deepEqual(row.result.children.map(c=>c.targetParticipantId).sort(),[...row.payload.targetParticipantIds].sort());
      }else{
        assert.equal(row.result.code,'MOVED');
        assert.equal(String(row.result.pageId),row.payload.targetPageId);
      }
    }));
    sample.actionWindowMs=performance.now()-t;
    for(const [actor,outcome] of outcomes.entries())if(outcome.status==='rejected')
      report.errors.push({index,actor,validation:cleanError(outcome.reason)});
  }finally{running=false;await collector;save();}
  const manual=rows.filter(r=>r.operation==='attack'&&r.result?.ok).flatMap(r=>r.result.children??[]);
  if(manual.length) {
    await delay(1625);
    sample.followup=await Promise.all(f.users.map(async({client,id},actor)=>{
      const {data,...meta}=await callRpc(client,'get_group_items_product_state_v1',stateArgs(f));
      const valid=data?.scope?.actorId===id&&data?.scope?.sessionId===f.session&&data?.body?.code==='STATE';
      if(!valid)report.errors.push({index,actor,invalidFollowup:meta.error??data?.body?.code??'missing'});
      return {actor,...meta,valid,code:data?.body?.code};
    }));
    sample.settled=await jsonAsync(`SELECT coalesce(jsonb_agg(jsonb_build_object(
      'childId',child_id,'state',state,'targetParticipantId',target_participant_id,
      'resolvedLogicalAt',resolved_logical_at) ORDER BY child_id),'[]'::jsonb)
      FROM ink_product_engine.ink_attack_children_v1 WHERE session_id=${q(f.session)}::uuid
      AND child_id IN (${manual.map(c=>q(c.childId)).join(',')});`);
    for(const child of manual)if(!sample.settled.some(c=>c.childId===child.childId&&
      c.targetParticipantId===child.targetParticipantId&&c.state!=='pending'&&c.resolvedLogicalAt))
      report.errors.push({index,unresolved:child});
  }
  sample.finishedAt=new Date().toISOString();
  save();
  console.log('burst',index,lane,'actions',rows.length,'window_ms',Math.round(sample.actionWindowMs),
    'rpc_errors',rows.filter(r=>r.error).length,'rejections',rows.filter(r=>r.result?.ok===false).length);
}
try{
  await stage('local-guards',async()=>{
    assert.equal(await docker(['context','show']),'default');const info=await inspect(container);
    assert.equal(info.Name,'/'+container);assert.equal(info.State.Health?.Status,'healthy');
    assert.ok([EXPECTED_IMAGE,'ghcr.io/supabase/postgres:17.6.1.158'].includes(info.Config.Image));
    const image=JSON.parse(await docker(['image','inspect',info.Image,'--format','{{json .}}']));
    assert.ok(image.RepoDigests?.includes(info.Config.Image.slice(0,info.Config.Image.lastIndexOf(':'))+'@'+EXPECTED_IMAGE_ID));
    const supers=await jsonAsync("SELECT jsonb_agg(rolname ORDER BY rolname) FROM pg_roles WHERE rolsuper AND rolname IN('postgres','supabase_admin');");
    assert.ok(supers?.length);databaseUser=supers.includes('postgres')?'postgres':'supabase_admin';
    await sqlAsync(`DO $guard$ BEGIN ASSERT current_database()='postgres' AND session_user=${q(databaseUser)} AND current_user=session_user;
      ASSERT inet_server_addr() IS NULL AND current_setting('app.s5_latency_profile',true)='local-only'; END $guard$;`);
    assert.equal(await sqlAsync('SELECT count(*) FROM ink_product.rooms;'),'0');assert.equal(await sqlAsync('SHOW server_version;'),'17.6');
    report.migrations=await jsonAsync('SELECT jsonb_agg(version ORDER BY version) FROM supabase_migrations.schema_migrations;');
    assert.equal(report.migrations.length,db);
    assert.equal(report.migrations.at(-1),db===77?'20261201094219':'20261210160548');
    report.helper=await sqlAsync(helperSql);
    assert.equal(report.helper,db===77?LOST_LINK_ORIGINAL_SHA256:LOST_LINK_CANDIDATE_SHA256);
    report.runtime={container:safeContainer(info),imageDigest:EXPECTED_IMAGE_ID,node:process.version,
      hostCpus:os.cpus().length,hostMemory:os.totalmem()};
    assert.equal(info.HostConfig.Memory,512*1024*1024);
    assert.equal(info.HostConfig.NanoCpus,2000000000);
    report.roleSettings=await jsonAsync(`SELECT jsonb_object_agg(rolname,rolconfig) FROM pg_roles
      WHERE rolname IN ('authenticator','authenticated');`);
  });
  if(review)await stage('isolated-review-regression',async()=>{
    const {reviewHarness}=await import('./s5-load-trap-run.mjs');
    experiment=await reviewHarness({db,databaseUser,sqlAsync,jsonAsync,hash,report:report.review,save});
    await experiment.suite();
    if(!report.review.pgTAP.passed)report.errors.push({phase:'local-regression',error:'pgTAP'});
  });
  await stage('synthetic-fixture',async()=>{
    f=await createFixture();await finishFixture(f);
    if(stateCheck||manual||deadlineFirst)return;
    snapshot=createFixtureSnapshot({connection:new Connection('snapshot'),fixture:f,databaseUser,
      report:report.snapshot,expectedActors:8});
    await snapshot.capture();
    activity=new Connection('burst-activity');
  });
  if(process.env.S5_ROULETTE_LIGHT){
    await stage('roulette-optimization-'+process.env.S5_ROULETTE_LIGHT,async()=>{
      const {measureRoulette}=await import('./s5-load-roulette.mjs');
      await measureRoulette({f,snapshot,Connection,container,command,jsonAsync,sqlAsync,readStates,verifyInventory,requests,report,save,
        databaseUser,callRpc,stateArgs,actionArgs});
    });
    report.status='completed';
  }else if(process.env.S5_PATH_MEMORY==='1'){
    await stage('socket-path-memory',async()=>{
      const {measurePathMemory}=await import('./s5-load-path-memory.mjs');
      await measurePathMemory({f,snapshot,Connection,container,command,jsonAsync,readStates,verifyInventory,requests,report,save});
    });
    report.status=report.pathMemory.traps?'completed':'completed_with_coverage_gaps';
  }else if(deadlineFirst){
    report.mode='DB78-deadline-check';
    report.design={players:8,links:870,first:deadlineFirst};
    report.limitations=['Artificial fixture clock. Ordered real HTTP calls, no browser.'];
    await stage('deadline-regression',async()=>{
      const {checkDeadline}=await import('./s5-load-deadline.mjs');
      if(process.env.S5_END_HTTP){
        const {httpEnd}=await import('./s5-load-end-http.mjs');
        return httpEnd({first:deadlineFirst,f,sqlAsync,jsonAsync,Connection,hash,stateArgs,actionArgs,normalPayload,report,save},checkDeadline);
      }
      const {raceReaders}=await import('./s5-load-deadline-race.mjs');
      await raceReaders({f,Connection,jsonAsync,hash,report,save},()=>
        checkDeadline({first:deadlineFirst,f,sqlAsync,jsonAsync,stateArgs,actionArgs,normalPayload,report,save}));
    });
    report.status='completed';
  }else if(manual){
    report.mode='DB78-manual-trap-review';
    report.design={players:8,links:870,manual:true};
    await stage('manual-choice-regression',async()=>{
      const {measureManual}=await import('./s5-load-trap-manual.mjs');
      const dir='server-proposals/s5-integration-20261213/';
      const plan={firstName:'ink_product_engine.s5_ci_first_trap_option_v1',
        installSql:fs.readFileSync(dir+'02-trap.sql','utf8'),
        restoreSql:fs.readFileSync(dir+'92-restore-trap.sql','utf8')};
      const connection=new Connection('manual');
      try{report.manual=await measureManual({f,connection,plan});}finally{await connection.close();}
    });
    report.status='completed';
  }else if(stateCheck){
    if(forcedFrameOnly){
      await stage('state-read-during-forced-move',async()=>{
        const {checkForcedFrames}=await import('./s5-load-state-forced.mjs');
        await checkForcedFrames({f,Connection,hash,jsonAsync,sqlAsync,callRpc,stateArgs,actionArgs,
          normalPayload,setupMove,readStates,databaseUser,report:report.forcedFrames,save});
      });
      await stage('state-normal-move-regression-with-forced-fix',async()=>{
        const ref="'ink_product.read_match_state_v1_grant(uuid,uuid)'::regprocedure";
        const definition=()=>jsonAsync('SELECT to_jsonb(pg_get_functiondef('+ref+'));');
        const original=await definition();
        assert.equal(hash(original),'d06bbc460ca67af5b692f33af6a2ebecbd254defa6765bad52890c8e3bff2b8c');
        const source=fs.readFileSync('server-proposals/s5-integration-20261213/03-state-forced-frame.sql','utf8');
        report.forcedFrameRegression={proposalSha256:hash(source),installed:false,restored:false};
        try{
          await sqlAsync("BEGIN; SET LOCAL lock_timeout='2s'; SET LOCAL statement_timeout='10s';\n"+source+'\nCOMMIT;');
          report.forcedFrameRegression.installed=true;save();
          const {checkFrames}=await import('./s5-load-state-check.mjs');
          await checkFrames({f,Connection,hash,jsonAsync,callRpc,stateArgs,setupMove,report:report.frames,save});
        }finally{
          if(report.forcedFrameRegression.installed){
            assert.equal(hash(await definition()),'f5ef9506f8e29ebcf1baede8dadd9e169807358095b50a61ddfe0000ea556011');
            await sqlAsync("BEGIN; SET LOCAL lock_timeout='2s';\n"+original+';\nCOMMIT;');
          }
          assert.equal(await definition(),original);report.forcedFrameRegression.restored=true;save();
        }
      });
    }
    else await stage('state-read-during-move',async()=>{
      const {checkFrames}=await import('./s5-load-state-check.mjs');
      await checkFrames({f,Connection,hash,jsonAsync,callRpc,stateArgs,setupMove,report:report.frames,save});
    });
    report.status='completed';
  }else{
  if(review)await stage('fixed-8-player-trap-comparison',async()=>{
    const connection=new Connection('fixed');
    try{await experiment.fixed({f,connection,snapshot,readStates});}
    finally{await connection.close();}
  });
  await stage('public-http',async()=>{
    for(const [index,lane] of plan.entries()){
      if(review)await experiment.select([1,2].includes(index%4));
      await wave(index,lane);
    }
    report.helperAfter=await sqlAsync(helperSql);
    assert.equal(report.helperAfter,report.helper);
    assert.equal(report.waves.length,plan.length);
    assert.equal(report.snapshot.restores.length,plan.length+(review?20:0));
    const actions=report.waves.flatMap(w=>w.actions);
    const draws=actions.filter(row=>row.operation==='roulette'&&row.result?.ok);
    const attacks=actions.filter(row=>row.operation==='attack'&&row.result?.ok);
    report.coverage={
      attempts:actions.length,
      roulette:draws.length,
      drawMiss:draws.filter(r=>!r.result.success).length,
      one:draws.filter(r=>r.result.automaticChildren?.length===1).length,
      two:draws.filter(r=>r.result.automaticChildren?.length===2).length,
      attacks:attacks.length,
      twoTargets:attacks.filter(r=>r.result.children?.length===2).length,
      moved:actions.filter(r=>r.result?.code==='MOVED').length,
      rpcErrors:actions.filter(r=>r.error).length,
      gameRejections:actions.filter(r=>r.result?.ok===false).length,
      lockSamples:report.waves.flatMap(w=>w.activity).filter(a=>a.activity.some(x=>x.blockers.length)).length,
    };
    console.log('burst-coverage',JSON.stringify(report.coverage));
  });
  report.status=report.errors.length?'completed_with_errors':
    report.coverage.one&&report.coverage.two&&report.coverage.drawMiss&&report.coverage.twoTargets?'completed':'completed_with_coverage_gaps';
  if(report.errors.length)process.exitCode=1;
  }
}catch(error){
  report.errors.push({phase:report.phase,error:cleanError(error),source:error.stack?.match(/s5-load-[a-z-]+\.mjs:\d+:\d+/)?.[0]});
  console.error('local diagnostic',report.errors.at(-1).source,cleanError(error).slice(-600));
  report.status='failed';process.exitCode=1;
}finally{
  try{if(experiment)await experiment.close();}
  catch(error){report.errors.push({restore:cleanError(error)});report.status='restore_failed';process.exitCode=1;}
  try{if(snapshot)await snapshot.cleanup();}
  catch(error){report.errors.push({cleanup:cleanError(error)});report.status='cleanup_failed';process.exitCode=1;}
  await Promise.allSettled([...activeConnections].map(c=>c.close()));
  report.elapsedMs=performance.now()-started;
  report.finishedAt=new Date().toISOString();
  clearTimeout(watchdog);
  save();
  console.log('burst-result',report.status,'errors',report.errors.length);
}

