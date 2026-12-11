// Four real DOM clients, local Supabase auth, Realtime and apply_group_move_v2.
// Disposable paired CI only. Wikipedia and wiki-snapshot are deterministic fixtures.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {execFileSync, spawn} from 'node:child_process';
import {setTimeout as wait} from 'node:timers/promises';
import {chromium} from '@playwright/test';
import {createClient} from '@supabase/supabase-js';
import {itemRaceBrowserRuntime} from './item-race-review-runtime.mjs';
import {repoRoot, runDocker} from './supabase-runtime-common.mjs';

function requireThat(ok, code) { if (!ok) throw new Error(code); }
const E=process.env;
requireThat(process.argv.length===3 && process.argv[2]==='--local-only' &&
 E.GITHUB_REF==='refs/heads/investigate/qa-pair-20261211' && E.GITHUB_REPOSITORY==='Yu-HsH/wiki' &&
 E.GITHUB_EVENT_NAME==='push' && E.GITHUB_WORKFLOW==='Wiki Race paired navigation QA' && E.CI==='true' && E.GITHUB_ACTIONS==='true' && E.RUNNER_TEMP &&
 !['SUPABASE_ACCESS_TOKEN','SUPABASE_DB_PASSWORD','DATABASE_URL','PGHOST','DOCKER_HOST','DOCKER_CONTEXT',
   'SUPABASE_DB_CONTAINER','WIKI_VALIDATION_WORKDIR'].some(k=>E[k]) &&
 !fs.existsSync(path.join(repoRoot,'supabase/.temp/project-ref')), 'REFUSED: disposable CI only');
const local=(cmd,args)=>execFileSync(cmd,args,{encoding:'utf8',timeout:15000,stdio:['ignore','pipe','ignore']}).trim();
requireThat(local('docker',['context','show'])==='default' &&
 JSON.parse(local('docker',['context','inspect','--format','{{json .Endpoints.docker.Host}}']))==='unix:///var/run/docker.sock','REFUSED Docker host');
const api='http://127.0.0.1:54321', origin='http://127.0.0.1:5178';
const runtime=itemRaceBrowserRuntime(false);
requireThat(runtime.container==='supabase_db_wiki-packet13-r2-clean158' && runtime.env.API_URL===api,'REFUSED local stack');
const q=v=>"'"+String(v).replaceAll("'","''")+"'";
function sql(statement) {
 const r=runDocker(['exec','-i','--user','postgres',runtime.container,'psql','-XwqAt','-h','/var/run/postgresql',
   '-U','supabase_admin','-d','postgres','-v','ON_ERROR_STOP=1','-f','-'],{input:statement,timeout:30000});
 requireThat(r.status===0,'SQL');
 return r.stdout.trim();
}
requireThat(sql("select current_database()='postgres' and inet_server_addr() is null and not exists(select 1 from public.game_rooms);")==='t','Fresh local DB required');
const history=sql('select version from supabase_migrations.schema_migrations order by version;');
requireThat(createHash('sha256').update(history).digest('hex')==='949489aefd53b986f83e0ad3196f10244f0a5295e1a886fa6de481842d0a0ac5','DB78 only');
const dir=path.join(repoRoot,'test-results/qa-pair');
fs.mkdirSync(dir,{recursive:true});
const out=path.join(dir,'normal.json');
const duration=180000, report={
 mode:'normal', status:'running',sourceCommit:local('git',['rev-parse','HEAD']),dbLevel:78,
 workloadEpochMs:null,sessionStartedAt:null,actions:[],observers:[],errors:[],observedWorkloadMs:0,
 plannedWorkloadMs:duration,plannedClicks:[23,23,22,22],linksPerDocument:870
};
requireThat(report.sourceCommit===E.GITHUB_SHA,'Unexpected source');
const save=()=>{fs.writeFileSync(out+'.tmp',JSON.stringify(report));fs.renameSync(out+'.tmp',out);};
const auth={auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}};
const admin=createClient(api,runtime.env.SERVICE_ROLE_KEY,auth);
const token=randomUUID().slice(0,8);
const people=[], contexts=[];
let stage='setup',server,browser,buildDir,collect=true,roomId;
const err=(reason,i)=>report.errors.push(i===undefined?reason:reason+' actor '+i);
const make=(base,n,kind)=>Array.from({length:n},(_,i)=>({
 id:String(base+i),rev:String(base+1000+i),title:'Realtime '+kind+' '+i+' '+token,snap:randomUUID()
}));
const candidates=make(98600000,4,'candidate'), targets=make(98610000,871,'target');
const loops=targets.slice(0,2), docs=candidates.concat(targets.slice(0,6));
loops.forEach((p,i)=>p.title='Realtime loop '+i+' '+token);
function seed(){
 for(const p of docs){
   p.links=targets.filter(v=>v.id!==p.id).slice(0,870);
   p.html='<div class="mw-parser-output"><h2>연결 문서</h2>'+p.links.map((v,i)=>
    '<p>지속 관측 본문 '+i+' <a href="/wiki/'+encodeURIComponent(v.title)+'">'+v.title+'</a> 연결 문서 설명입니다.</p>').join('')+'</div>';
 }
 const tuple=row=>'('+row.map(q).join(',')+')';
 sql('BEGIN; INSERT INTO public.wiki_pages(page_id,canonical_title) VALUES '+
   candidates.concat(targets).map(p=>tuple([p.id,p.title])).join(',')+
   '; INSERT INTO public.wiki_page_snapshots(id,page_id,revision_id,canonical_title_snapshot) VALUES '+
   docs.map(p=>tuple([p.snap,p.id,p.rev,p.title])).join(',')+
   '; INSERT INTO public.wiki_snapshot_links(snapshot_id,target_page_id,target_revision_id,target_title_snapshot,link_text,ordinal) VALUES '+
   docs.flatMap(p=>p.links.map((v,i)=>tuple([p.snap,v.id,v.rev,v.title,v.title,i]))).join(',')+
   '; COMMIT; ANALYZE public.wiki_pages; ANALYZE public.wiki_page_snapshots; ANALYZE public.wiki_snapshot_links;');
}
async function addUser(i) {
 const username='qa_'+token+'_'+i,email=username+'@local.test',password='QA-'+randomUUID()+'!';
 const nickname='Realtime '+i;
 const {data,error}=await admin.auth.admin.createUser({email,password,email_confirm:true,user_metadata:{username,nickname}});
 requireThat(!error && data.user?.id,'AUTH');
 const id=data.user.id;
 sql('INSERT INTO public.profiles(id,username,nickname,synthetic_email) VALUES ('+[id,username,nickname,email].map(q).join(',')+') ON CONFLICT(id) DO NOTHING;');
 const client=createClient(api,runtime.env.ANON_KEY,auth);
 for(let attempt=0;attempt<3;attempt++) {
   const signed=await client.auth.signInWithPassword({email,password});
   if(!signed.error && signed.data.session){people.push({id,client,session:signed.data.session});return;}
   await wait(500*(1+attempt));
 }
 throw Error('AUTH');
}
async function rpc(i,name,params) {
 stage=name;
 const {data,error}=await people[i].client.rpc(name,params);
 requireThat(!error,'RPC');
 return Array.isArray(data)?data[0]:data;
}
function room(){
 return JSON.parse(sql('SELECT json_build_object(\'status\',status,\'t\',coalesce(to_jsonb(g)->>\'game_starts_at\',to_jsonb(g)->>\'started_at\'),\'start\',group_start_title,\'goal\',group_target_title) FROM public.game_rooms g WHERE id='+q(roomId)+';'));
}
async function prepare(){
 const r=await rpc(0,'create_discoverable_group_room_v1',{p_max_players:4,p_min_players:3,p_finish_rank_limit:3,p_is_public:false});
 requireThat(r?.id,'ROOM'); roomId=r.id;
 const base={p_room_id:roomId};
 for(let i=1;i<4;i++)await rpc(i,'join_group_room',base);
 for(const [i,p] of candidates.entries()){
  await rpc(i,'submit_group_target_v2',{...base,p_submitted_keyword:p.title,p_submitted_target_title:p.title,
     p_submitted_target_page_id:p.id,p_submitted_target_revision_id:p.rev});
  await rpc(i,'set_group_ready',{...base,p_is_ready:true});
 }
 await rpc(0,'start_group_room_game_v2',base);
 const first=room();
 if(first.status==='starting') {
   await wait(Math.max(0,Math.min(12000,(Date.parse(first.t)||Date.now())-Date.now()+100)));
   await rpc(0,'activate_group_room_game',base);
 }
 const live=room();
 requireThat(live.status==='playing' && candidates.some(p=>p.title===live.start) &&
     candidates.some(p=>p.title===live.goal) && live.start!==live.goal,'COURSE');
 if(Number.isFinite(Date.parse(live.t)))report.sessionStartedAt=new Date(live.t).toISOString();
 return live.start;
}
async function serve(){
 buildDir=fs.mkdtempSync(path.join(os.tmpdir(),'wiki-normal-'));
 const vite=path.join(repoRoot,'node_modules/vite/bin/vite.js');
 const env={...E,VITE_SUPABASE_URL:api,VITE_SUPABASE_ANON_KEY:runtime.env.ANON_KEY,VITE_DUEL_ITEMS_V4_ENTRY:'1',
   VITE_GROUP_ITEMS_S5_ENTRY:'1',VITE_ENABLE_MODE_SERVER_FOLLOWUP:'1',VITE_MAINTENANCE:''};
 const args=['--mode','s4-product-candidate','--outDir',buildDir];
 execFileSync(process.execPath,[vite,'build',...args,'--emptyOutDir'],{cwd:repoRoot,env,timeout:120000,stdio:'ignore'});
 server=spawn(process.execPath,[vite,'preview',...args,'--host','127.0.0.1','--port','5178','--strictPort'],{cwd:repoRoot,env,stdio:'ignore'});
 server.on('error',()=>err('preview failed'));
 const html=fs.readFileSync(path.join(buildDir,'index.html'),'utf8');
 for(let i=0;i<100;i++){
  requireThat(server.exitCode===null,'PREVIEW');
  try{if((await (await fetch(origin+'/login',{redirect:'error',signal:AbortSignal.timeout(1000)})).text())===html)return;}catch{}
  await wait(200);
 }
 throw Error('PREVIEW');
}
async function routeRequest(route) {
 const req=route.request(),url=new URL(req.url());
 const json=(data,status=200)=>route.fulfill({json:data,status,headers:{'access-control-allow-origin':'*'}});
 if(url.origin===api && url.pathname==='/functions/v1/wiki-snapshot'){
  let body;try{body=req.postDataJSON();}catch{return json({},400);}
  const p=docs.find(x=>x.id===String(body?.pageId)&&x.rev===String(body?.revisionId));
  return p?json({snapshotId:p.snap,pageId:p.id,revisionId:p.rev,canonicalTitle:p.title,documentHtml:p.html,
      links:p.links.map(x=>({title:x.title,pageId:x.id}))}):json({},409);
 }
 if([api,origin].includes(url.origin))return route.continue();
 if(url.origin!=='https://ko.wikipedia.org'){
  if(req.resourceType()==='stylesheet')return route.fulfill({contentType:'text/css',body:'/* local */'});
  return route.abort('blockedbyclient');
 }
 const params=url.searchParams;
 const title=(params.get('page')||params.get('titles')||decodeURIComponent(url.pathname.split('/').at(-1))).replaceAll('_',' ');
 const p=docs.find(x=>x.title===title);
 if(!p)return json({},404);
 if(url.pathname.includes('/page/summary/'))return json({pageid:p.id,title:p.title,revision:p.rev,extract:'Isolated synthetic document'});
 if(params.get('prop')==='links')return json({query:{pages:{[p.id]:{pageid:p.id,title:p.title,links:p.links.map(x=>({ns:0,title:x.title}))}}}});
 if(params.get('action')==='parse')return json({parse:{title:p.title,pageid:p.id,revid:p.rev,text:{'*':p.html}}});
 return json({},404);
}
const isMove=req=>req.url()===api+'/rest/v1/rpc/apply_group_move_v2' && req.method()==='POST';
async function actor(i){
 const context=await browser.newContext({viewport:{width:i===0?390:1280,height:844},serviceWorkers:'block',reducedMotion:'reduce'});
 contexts.push(context);
 await context.route('**/*',routeRequest);
 await context.addInitScript(session=>{
   if(location.hostname==='127.0.0.1')localStorage.setItem('sb-127-auth-token',JSON.stringify(session));
   const Native=window.WebSocket;
   window.WebSocket=class extends Native {
    constructor(url,...args){
     if(new URL(url,location.href).origin!=='ws://127.0.0.1:54321')throw Error('External websocket disabled');
     super(url,...args);
    }
   };
 },people[i].session);
 const page=await context.newPage();
 const obs={actorIndex:i,http:[],webSockets:[]},pending=new Map();
 report.observers.push(obs);
 let opened=0;
 page.on('pageerror',()=>{if(collect)err('page_error',i);});
 page.on('websocket',ws=>{
  if(!collect || new URL(ws.url()).origin!=='ws://127.0.0.1:54321')return;
  const connectionIndex=++opened;
  const log=event=>{if(collect)obs.webSockets.push({atEpochMs:Date.now(),event,connectionIndex});};
  log('socket_open'); ws.on('close',()=>log('socket_close'));
 });
 page.on('request',req=>{
   if(collect && isMove(req)){
    const row={startedAtEpochMs:Date.now(),operation:'normal_link',status:null,elapsedMs:null,phase:'mixed'};
    obs.http.push(row);pending.set(req,{row,start:performance.now()});
   }
 });
 page.on('response',resp=>{const entry=pending.get(resp.request());if(entry)entry.row.status=resp.status();});
 const finish=(req,failed)=>{
  const entry=pending.get(req);if(!entry)return;
  entry.row.elapsedMs=performance.now()-entry.start;
  if(failed){entry.row.failed=true;err('request_failed',i);}
  pending.delete(req);
 };
 page.on('requestfinished',req=>finish(req,false));page.on('requestfailed',req=>finish(req,true));
 return page;
}
async function play(page,i){
 const epoch=report.workloadEpochMs;
 for(let due=epoch+1000+2000*i;due<epoch+duration;due+=8000){
  while(Date.now()<due)await wait(due-Date.now());
  if(Date.now()-due>1500){err('missed_slot',i);continue;}
  const row={atMs:Date.now(),actor:i,operation:'normal_link',success:false,elapsedMs:null};
  report.actions.push(row);
  try{
   const before=await page.locator('#wr-article-title').innerText({timeout:1200});
   const target=loops.find(p=>p.title!==before.trim());
   const anchor=page.locator('article.article-content a[data-wiki-title='+JSON.stringify(target.title)+']').first();
   row.atMs=Date.now();
   const [response]=await Promise.all([
     page.waitForResponse(res=>isMove(res.request()),{timeout:7000}),
     anchor.click({timeout:3000})
   ]);
   if(!response.ok())throw Error('RPC');
   await page.waitForFunction(t=>document.getElementById('wr-article-title')?.textContent?.trim()===t,target.title,{timeout:6000});
   row.success=true;row.uiElapsedMs=Date.now()-row.atMs;
  }catch{err('ui_move_failed',i);}
  row.elapsedMs=Date.now()-row.atMs;
 }
}
async function stop(){
 collect=false;
 if(browser)await browser.close().catch(()=>err('browser_cleanup'));
 if(server && server.exitCode===null && server.signalCode===null){
   server.kill('SIGTERM');
   for(let t=0;t<60 && server.exitCode===null && server.signalCode===null;t++)await wait(50);
   if(server.exitCode===null && server.signalCode===null)server.kill('SIGKILL');
 }
 if(buildDir)fs.rmSync(buildDir,{recursive:true,force:true});
}
try{
 save();
 stage='build';await serve();
 stage='seed';seed();
 stage='users';for(let i=0;i<4;i++)await addUser(i);
 stage='browser';
 browser=await chromium.launch({headless:true,args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
 const pages=[];
 for(let i=0;i<4;i++)pages.push(await actor(i));
 const first=await prepare();
 stage='document';
 await Promise.all(pages.map(async page=>{
   await page.goto(origin+'/multiplayer/group/game/'+roomId,{waitUntil:'domcontentloaded',timeout:60000});
   await page.waitForFunction(title=>document.querySelector('#wr-article-title')?.textContent?.trim()===title &&
      document.querySelectorAll('article.article-content a[data-wiki-title]').length===870,first,{timeout:60000});
 }));
 await wait(1500);
 stage='moves';report.workloadEpochMs=Date.now();
 const tick=setInterval(()=>{report.observedWorkloadMs=Math.min(duration,Date.now()-report.workloadEpochMs);save();},15000);
 try{
   await Promise.all(pages.map(play));
   const end=report.workloadEpochMs+duration;
   while(Date.now()<end)await wait(end-Date.now());
 }finally{clearInterval(tick);report.observedWorkloadMs=Math.min(duration,Date.now()-report.workloadEpochMs);}
 collect=false;
 stage='verify';
 report.serverMoveCounts=people.map(user=>Number.parseInt(sql('select move_count from public.room_players where room_id='+q(roomId)+' and user_id='+q(user.id)+';'),10));
 for(const [i,observer] of report.observers.entries()){
   const n=report.plannedClicks[i];
   if(report.serverMoveCounts[i]!==n || report.actions.filter(x=>x.actor===i && x.success).length!==n)err('move_count_mismatch',i);
   if(observer.http.length!==n || observer.http.some(x=>x.status!==200||x.elapsedMs===null||x.failed))err('http_coverage',i);
   if(!observer.webSockets.some(x=>x.event==='socket_open'))err('no_socket',i);
 }
 if(room().status!=='playing')err('unexpected_phase');
 report.status=report.errors.length?'completed_with_measurement_errors':'completed';
}catch{
 err('failed_stage_'+stage);report.status='diagnostic_failed';
}finally{
 try{await stop();}catch{err('cleanup');}
 if(report.errors.length){process.exitCode=1;if(report.status==='completed')report.status='cleanup_failed';}
 save(); console.log(JSON.stringify({mode:report.mode,status:report.status,count:report.actions.length,errors:report.errors.slice(0,8)}));
}

