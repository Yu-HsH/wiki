// Cell G. Fresh GitHub Actions Docker DB78 only. No hosted actors or credentials.
// Adapted from verify-s5-duel-v4-browser-ci and s5-mixed-profile-ci. The local
// Wiki fixture replaces Wikipedia and the wiki-snapshot Edge transport only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from '@playwright/test';
import { parse, serialize } from 'parse5';
import { createClient } from '@supabase/supabase-js';
import { buildSearchDocument } from '../supabase/functions/duel-search/document.mjs';
import { readLinkSections } from '../supabase/functions/duel-search-v4/sections.mjs';
import { repoRoot } from './supabase-runtime-common.mjs';
import { itemRaceBrowserRuntime } from './item-race-review-runtime.mjs';
import { installS5SustainedTransport } from './verify-s5-sustained-play-check.mjs';

assert.deepEqual(process.argv.slice(2), ['--local-only']);
for (const key of ['DOCKER_HOST','DOCKER_CONTEXT','SUPABASE_ACCESS_TOKEN','SUPABASE_DB_PASSWORD','DATABASE_URL']) {
  assert.ok(!process.env[key], 'CI lifecycle runner does not accept external connections');
}
const { container, env, evidenceRoot } = itemRaceBrowserRuntime(false);
const directory = path.join(evidenceRoot, 's5-load-lifecycle');
fs.mkdirSync(directory, {recursive:true});
const report = { status:'running', commit:process.env.GITHUB_SHA, run:process.env.GITHUB_RUN_ID,
  date:new Date().toISOString(), cells:[], scope:'Auth, product RPCs, Realtime and Chromium on loopback. Synthetic two-article course and simulated HTTP 503 plus socket interruption on separate players. No live wiki or physical network.' };
const save = () => fs.writeFileSync(path.join(directory,'report.json'), JSON.stringify(report,null,2)+'\n');
const hash = text => createHash('sha256').update(text).digest('hex');
const q = value => "'"+String(value).replaceAll("'","''")+"'";
const url = 'http://127.0.0.1:5187';
const clients = {auth:{persistSession:false,autoRefreshToken:false}};
const admin = createClient(env.API_URL,env.SERVICE_ROLE_KEY,clients);
const token = randomUUID().slice(0,8);
const binding = {namespace:'ink-s4-product',schemaVersion:'candidate-v3',rulesVersion:'ink-s5-test-v1',
  catalogVersion:'ink-s5-test-v1',modePolicyVersion:'wikipedia-s5-test-v1',policyDigest:hash(token)};
let browser, preview, dbUser='postgres';
const sql = input => execFileSync('docker',['exec','-i','--user','postgres',container,
  'psql','-Xw','-h','/var/run/postgresql','-U',dbUser,'-d','postgres','-v','ON_ERROR_STOP=1','-qAt','-f','-'],
  {cwd:repoRoot,input,encoding:'utf8',timeout:15000,stdio:'pipe'}).trim();
const docs = ['First','Second'].map((name,i)=>({title:`Life ${name} ${token}`,
  pageId:String(98201100+i),revisionId:String(111+i),snapshotId:randomUUID()}));
function seed() {
  const supers = JSON.parse(sql("SELECT jsonb_agg(rolname) FROM pg_roles WHERE rolsuper AND rolname IN ('postgres','supabase_admin')"));
  assert.ok(supers?.length);
  dbUser=supers.includes('postgres')?'postgres':'supabase_admin';
  assert.equal(sql('SELECT inet_server_addr() IS NULL'), 't');
  assert.equal(sql('SELECT count(*) FROM ink_product.rooms'), '0');
  report.db = sql("SELECT count(*)||'/'||max(version) FROM supabase_migrations.schema_migrations");
  assert.equal(report.db,'78/20261210160548');
  const b=q(JSON.stringify(binding)), [a,z]=[q(randomUUID()),q(randomUUID())];
  for(const [i,d] of docs.entries()){
    const other=docs[1-i];
    d.html=`<div class="mw-parser-output"><h2>테스트 문서</h2><p><a href="/wiki/${encodeURIComponent(other.title)}">${other.title}</a></p></div>`;
    const indexed=buildSearchDocument(d.html,{currentTitle:d.title,links:[{pageId:other.pageId,title:other.title}]},{parse,serialize});
    d.nodes=indexed.textNodes;
    d.sections={[other.pageId]:readLinkSections(indexed.documentHtml,parse)[other.title]??'본문'};
  }
  sql(`BEGIN;
    INSERT INTO public.wiki_pages(page_id,canonical_title) VALUES ${docs.map(d=>`(${q(d.pageId)},${q(d.title)})`)};
    INSERT INTO public.wiki_page_snapshots(id,page_id,revision_id,canonical_title_snapshot) VALUES
      ${docs.map(d=>`(${[d.snapshotId,d.pageId,d.revisionId,d.title].map(q)})`)};
    INSERT INTO public.wiki_snapshot_links(snapshot_id,target_page_id,target_revision_id,target_title_snapshot,link_text,ordinal) VALUES
      ${docs.map((d,i)=>{const to=docs[1-i]; return `(${[d.snapshotId,to.pageId,to.revisionId,to.title,to.title].map(q)},0)`;})};
    SET LOCAL ROLE ink_product_owner;
    INSERT INTO ink_product.wiki_snapshots(id,page_id,revision_id,canonical_title,wiki_snapshot_id)
      VALUES (${a},'98201201','101','Unused start',gen_random_uuid()),(${z},'98201202','102','Unused goal',gen_random_uuid());
    INSERT INTO ink_product.wiki_documents(snapshot_id,document_html,document_digest) VALUES
      ${[a,z].map(id=>`(${id},'<p>Unused</p>',${q(hash('<p>Unused</p>'))})`)};
    INSERT INTO ink_product.wiki_links(snapshot_id,page_id,canonical_title,aliases) VALUES (${a},'98201202','Unused goal','{}');
    INSERT INTO ink_product.policies VALUES (${b}::jsonb,3,8,1500,${a},${z});
    INSERT INTO ink_product.wiki_course_pages VALUES (${b}::jsonb,'98201201',${a}),(${b}::jsonb,'98201202',${z});
    INSERT INTO ink_product.s5_phase1_policies_v1 VALUES (${b}::jsonb,'s5-phase1-20261113-v1');
    ${[2,3,4,5].map(n=>`INSERT INTO ink_product.s5_phase${n}_policies_v1 VALUES (${b}::jsonb);`).join('\n')}
    INSERT INTO ink_product.entry_policy_v1 VALUES ('review',${b}::jsonb,true,1,'group-3-8-20m-third-120s-v1')
      ON CONFLICT(channel) DO UPDATE SET binding=excluded.binding,admission_enabled=true;
    COMMIT;`);
}

async function wait(check,label,ms=30000){
  const deadline=Date.now()+ms;
  while(Date.now()<deadline){ if(await check())return; await delay(200); }
  throw Error(label);
}
async function serve(build){
  const vite=path.join(repoRoot,'node_modules','vite','bin','vite.js');
  const settings={...process.env,VITE_SUPABASE_URL:env.API_URL,VITE_SUPABASE_ANON_KEY:env.ANON_KEY,
    VITE_DUEL_ITEMS_V4_ENTRY:'1',VITE_GROUP_ITEMS_S5_ENTRY:'1',VITE_ENABLE_MODE_SERVER_FOLLOWUP:'1',VITE_MAINTENANCE:''};
  const args=['--mode','s4-product-candidate','--outDir',build];
  execFileSync(process.execPath,[vite,'build',...args],{cwd:repoRoot,env:settings,timeout:120000,stdio:'pipe'});
  const html=fs.readFileSync(path.join(build,'index.html'),'utf8');
  assert.ok(!html.includes('/@vite/client'));
  report.indexSha256=hash(html);
  preview=spawn(process.execPath,[vite,'preview',...args,'--host','127.0.0.1','--port','5187','--strictPort'],
    {cwd:repoRoot,env:settings,stdio:'ignore'});
  await wait(async()=>{try{return await (await fetch(url+'/login')).text()===html;}catch{return false;}},'Vite preview');
  browser=await chromium.launch({headless:true});
}
async function actor(cell,i){
  const username=`gl_${token}_${cell.count}_${i}`, email=username+'@local.test', password='Local-'+randomUUID()+'!';
  const nickname='QA '+cell.count+' '+i;
  const created=await admin.auth.admin.createUser({email,password,email_confirm:true,user_metadata:{username,nickname}});
  assert.ok(created.data?.user?.id,'local auth');
  const id=created.data.user.id;
  sql(`INSERT INTO public.profiles(id,username,nickname,synthetic_email) VALUES (${[id,username,nickname,email].map(q)}) ON CONFLICT(id) DO NOTHING;`);
  const client=createClient(env.API_URL,env.ANON_KEY,clients);
  let signed;
  for(let n=1;n<=3;n++){
    signed=await client.auth.signInWithPassword({email,password});
    if(signed.data?.session)break;
    await delay(700*n);
  }
  assert.ok(signed.data?.session,'local signin');
  const context=await browser.newContext({viewport:{width:i?1280:390,height:844},reducedMotion:'reduce',serviceWorkers:'block'});
  await context.addInitScript(({session,origin})=>{
    if(location.origin===origin)localStorage.setItem('sb-127-auth-token',JSON.stringify(session));
  },{session:signed.data.session,origin:url});
  await context.route(address=>![url,env.API_URL].includes(address.origin),route=>{
    if(['fonts.googleapis.com','cdn.jsdelivr.net'].includes(new URL(route.request().url()).hostname))
      return route.fulfill({status:200,contentType:'text/css',body:'/* local fallback */'});
    return route.abort('blockedbyclient');
  });
  await context.route('https://ko.wikipedia.org/**',route=>{
    const address=new URL(route.request().url());
    const title=decodeURIComponent(address.pathname.split('/').at(-1)).replaceAll('_',' ');
    const d=docs.find(p=>p.title===title);
    return d && address.pathname.includes('/page/summary/') ?
      route.fulfill({status:200,json:{title,pageid:d.pageId,revision:d.revisionId,extract:'Synthetic course'},headers:{'access-control-allow-origin':'*'}})
      : route.fulfill({status:404,json:{code:'UNKNOWN_WIKI_PAGE'}});
  });
  await context.route(env.API_URL+'/functions/v1/wiki-snapshot',async route=>{
    const body=route.request().postDataJSON();
    const d=docs.find(p=>p.pageId===String(body.pageId)&&p.revisionId===String(body.revisionId));
    if(!d)return route.fulfill({status:409,json:{code:'UNKNOWN_FIXTURE'}});
    if(body.includeDocument && body.s5RoomId){
      const result=await admin.rpc('prepare_s5_wiki_document_v1',{p_room:body.s5RoomId,p_actor:id,p_snapshot:d.snapshotId,
        p_html:d.html,p_nodes:d.nodes,p_sections:d.sections});
      if(result.error||result.data!==true)return route.fulfill({status:503,json:{code:'DOCUMENT_PREPARE_FAILED'}});
    }
    return route.fulfill({status:200,json:{snapshotId:d.snapshotId,pageId:d.pageId,revisionId:d.revisionId,
      canonicalTitle:d.title,documentHtml:body.includeDocument?d.html:'',links:[]}});
  });
  const socket=i===1?await installS5SustainedTransport(context,{apiUrl:env.API_URL}):null;
  const page=await context.newPage();
  page.on('pageerror',()=>cell.pageErrors++);
  return {client,id,page,context,socket};
}
async function rpc(actor,name,args){
  const {data,error}=await actor.client.rpc(name,args).abortSignal(AbortSignal.timeout(15000));
  assert.ok(!error,name);
  return data;
}
async function roomCommand(actor,operation,room=null,payload={}){
  const result=await rpc(actor,'act_group_items_product_room_v1',{p_operation:operation,p_room:room,p_request:randomUUID(),
    p_expected_version:room?sql(`SELECT version FROM ink_product.rooms WHERE id=${q(room)}`):null,p_binding:binding,p_payload:payload});
  assert.equal(result?.ok,true,operation);
  return result;
}
const roomState=(actor,room)=>rpc(actor,'get_group_items_product_room_v1',{p_room:room,p_binding:null});
const documentSelector='.gip-document article.article-content';
async function start(actors,room){
  for(const [i,a] of actors.entries()){
    await roomCommand(a,'candidate',room,{snapshotId:docs[i%2].snapshotId});
    await roomCommand(a,'ready',room);
  }
  await roomCommand(actors[0],'start_scheduled',room);
  await Promise.all(actors.map(async ({page})=>{
    await page.goto(url+'/multiplayer/group-items/'+room,{waitUntil:'domcontentloaded'});
    await page.locator(documentSelector+' a[data-wiki-title]').waitFor({state:'visible',timeout:45000});
    await page.waitForFunction(selector=>{
      const d=document.querySelector(selector);
      return d&&!d.closest('.wr-readonly');
    },documentSelector);
  }));
  const started=await roomState(actors[0],room);
  assert.equal(started.phase,'playing'); assert.equal(started.freeWiki,true);
  assert.equal(started.players.length,actors.length);
  assert.ok(started.sessionId && docs.some(d=>d.title===started.target?.title));
  return started;
}

async function recover(cell,actors,room,session){
  // Two isolated faults on different players in one live game. Require automatic
  // recovery before any F5, online event, manual retry or new navigation.
  const {socket,page:ws}=actors[1], victim=actors[2], page=victim.page;
  const stateUrl=env.API_URL+'/rest/v1/rpc/get_group_items_product_state_v1';
  const kion=p=>p.getByRole('button',{name:'키온 보내기'});
  await wait(async()=>socket.snapshot().activeConnections>0&&socket.snapshot().serverMessages>0&&
    await kion(ws).isEnabled()&&await kion(actors[0].page).isEnabled(),'real local Realtime subscription');
  const observe=async p=>p.evaluate(selector=>{
    const text=()=>document.querySelector(selector)?.textContent.trim();
    const initial=text();
    if(!initial)throw Error('expected nonempty article');
    const counts={missing:0,changed:0,observations:0};
    const observer=new MutationObserver(()=>{
      counts.observations++;
      const now=text();
      if(!now)counts.missing++;
      else if(now!==initial)counts.changed++;
    });
    observer.observe(document.body,{childList:true,subtree:true});
    window.__lifeCheck=()=>{observer.disconnect();return {...counts,same:text()===initial};};
  },documentSelector);
  await Promise.all([observe(page),observe(ws)]);
  socket.begin();
  const t0=performance.now(), now=()=>Math.round(performance.now()-t0);
  const outage=cell.outage={statePlayer:3,wsPlayer:2,injected503:0,routeErrors:0,wsBefore:socket.snapshot()};
  let fail=true, active=0;
  const handler=async route=>{
    const req=route.request();
    if(req.method()!=='POST'||!fail)return route.continue();
    const args=req.postDataJSON();
    if(args?.p_room!==room||args?.p_session!==session)return route.continue();
    active++;
    try{
      await route.fulfill({status:503,headers:{'access-control-allow-origin':url},json:{code:'PGRST003',message:'Isolated test'}});
      outage.injected503++;
    }catch{outage.routeErrors++;}
    finally{active--;}
  };
  const reconnect=page.locator('.item-race-status[role="status"]').filter({hasText:'경기 연결을 다시 확인'});
  const scopedState=async (p,target)=>{
    const fresh=new WeakSet();
    const capture=req=>{if(req.url()===stateUrl&&req.method()==='POST')fresh.add(req);};
    p.on('request',capture);
    const response=await p.waitForResponse(r=>fresh.has(r.request())&&r.ok(),{timeout:50000})
      .finally(()=>p.off('request',capture));
    const state=await response.json();
    assert.equal(state.scope?.sessionId,session);
    assert.equal(state.scope?.actorId,target.id);
    assert.equal(state.body?.code,'STATE');
    assert.equal(state.body.readOnly,false);
    return now();
  };
  await page.route(stateUrl,handler);
  try {
    await socket.setBlocked(true);
    const [fallback]=await Promise.all([
      scopedState(ws,actors[1]),
      wait(async()=>outage.injected503>=2&&!active&&await reconnect.isVisible()&&
        await page.locator('.wr-readonly article.article-content').isVisible()&&
        socket.snapshot().blockedAttempts>0&&now()>=12000,'state read-only and socket disconnect',45000)
    ]);
    outage.wsFallbackStateMs=fallback;
    outage.wsDuring=socket.snapshot();
    outage.readOnlySeen=true;
    outage.releasedAtMs=now();
    fail=false;
    await Promise.all([
      (async()=>{
        outage.stateHealthyAtMs=await scopedState(page,victim);
        await wait(async()=>!await reconnect.isVisible()&&await page.evaluate(sel=>{
          const article=document.querySelector(sel);
          return article&&!article.closest('.wr-readonly');
        },documentSelector),'automatic state recovery');
        outage.stateUiRecoveredMs=now()-outage.releasedAtMs;
      })(),
      (async()=>{
        await socket.setBlocked(false);
        await wait(async()=>{
          const after=socket.snapshot();
          return after.activeConnections>0&&after.accepted>outage.wsDuring.accepted&&
            after.serverMessages>outage.wsDuring.serverMessages&&await kion(ws).isEnabled();
        },'automatic WebSocket recovery',55000);
        outage.wsRecoveredMs=now()-outage.releasedAtMs;
      })()
    ]);
    const messages=socket.snapshot().emoteMessages;
    const sender=actors[0].page;
    await kion(sender).click();
    await sender.getByRole('button',{name:/감정표현 보내기:/}).first().click();
    await ws.locator('.s5-kion-floating .s5-kion-reaction').first().waitFor({state:'visible',timeout:15000});
    await wait(()=>socket.snapshot().emoteMessages>messages,'Kion subscription delivery',15000);
    outage.wsAfter=socket.snapshot();
    outage.kionDelivered=true;
    outage.articles=await Promise.all([page,ws].map(p=>p.evaluate(()=>window.__lifeCheck())));
    for(const d of outage.articles)assert.ok(d.same&&d.missing===0&&d.changed===0&&d.observations>0,'article retention');
    assert.equal(outage.routeErrors,0);
  } finally {
    outage.wsLast=socket.snapshot();
    fail=false;
    await page.unroute(stateUrl,handler);
    if(socket.snapshot().blocked)await socket.setBlocked(false);
  }
}
function results(room){
  return JSON.parse(sql(`WITH scores AS (SELECT * FROM ink_product.results WHERE room_id=${q(room)}),
      projected AS (SELECT * FROM ink_product.result_projection_v1 WHERE room_id=${q(room)}),
      ledger AS (SELECT * FROM public.xp_ledger WHERE source_id IN (SELECT participant_id FROM scores))
    SELECT jsonb_build_object(
      'results',(SELECT count(*) FROM scores),
      'projected',(SELECT count(*) FROM projected),
      'xpRows',(SELECT count(*) FROM ledger),
      'xpPlayers',(SELECT count(DISTINCT source_id) FROM ledger),
      'rankXp',(SELECT jsonb_agg(xp ORDER BY rank) FROM scores),
      'fingerprint',encode(sha256(convert_to(jsonb_build_array(
        (SELECT jsonb_agg(to_jsonb(s) ORDER BY s.participant_id) FROM scores s),
        (SELECT jsonb_agg(to_jsonb(p) ORDER BY to_jsonb(p)::text) FROM projected p),
        (SELECT jsonb_agg(to_jsonb(l) ORDER BY to_jsonb(l)::text) FROM ledger l)
      )::text,'UTF8')),'hex'));`));
}
async function runCell(cell,actors){
  const {count}=cell;
  const t0=performance.now();
  const phase=name=>{
    cell.stage=name;
    cell.steps.push({name,atMs:Math.round(performance.now()-t0)});
    save(); console.log('G',count,name);
  };
  phase('auth');
  for(let i=0;i<count;i++)actors.push(await actor(cell,i));
  assert.equal(new Set(actors.map(a=>a.id)).size,count);
  const host=actors[0].page;
  phase('scheduled-start');
  const room=(await roomCommand(actors[0],'create',null,{freeWiki:true})).roomId;
  const roomCode=sql(`SELECT code FROM ink_product.rooms WHERE id=${q(room)}`);
  for(const a of actors.slice(1))await roomCommand(a,'join',null,{roomCode});
  const started=await start(actors,room);
  phase('state-and-socket-faults');
  await recover(cell,actors,room,started.sessionId);
  phase('goal-links');
  for(const [i,a] of actors.entries()){
    const link=a.page.locator(`article.article-content a[data-wiki-title="${started.target.title}"]`);
    await link.waitFor({state:'visible'});
    const t=performance.now();
    const [movement]=await Promise.all([
      a.page.waitForResponse(r=>r.url()===env.API_URL+'/rest/v1/rpc/act_group_items_product_v1'&&
        r.request().method()==='POST'&&r.request().postDataJSON()?.p_operation==='normal_link'),
      link.click()
    ]);
    const move=await movement.json();
    assert.equal(move.scope?.actorId,a.id);
    assert.equal(move.scope?.sessionId,started.sessionId);
    assert.equal(move.body?.code,'MOVED');
    cell.goals.push({player:i+1,clickToResponseMs:Math.round(performance.now()-t)});
    await wait(()=>sql(`SELECT status FROM ink_product.members WHERE room_id=${q(room)} AND actor_id=${q(a.id)}`)==='finished','server finish');
    if(i===0){
      phase('spectator');
      await host.getByRole('button',{name:/관전하기/}).click();
      const watch=host.getByRole('region',{name:'상대 문서 관전'});
      const check=async()=>{
        await watch.getByRole('heading',{name:'경로 비교'}).waitFor({state:'visible'});
        await watch.locator('.s5-spectator-document__body').filter({hasText:started.startDocument.title}).waitFor({state:'visible'});
        assert.equal(await host.locator('.item-race-slots').count(),0);
      };
      await check();
      await host.reload({waitUntil:'domcontentloaded'});
      await check();
      const progress=await roomState(actors[0],room);
      assert.equal(progress.role,'spectator');
      const playing=progress.players.filter(p=>p.status==='playing');
      assert.equal(playing.length,count-1);
      assert.ok(playing.every(p=>p.pathTitles==null));
      cell.spectator={afterReload:true,activePathsHidden:playing.length,itemSlots:0};
      phase('remaining-goals');
    }
    if(i===2){
      cell.grace=JSON.parse(sql(`SELECT jsonb_build_object('open',closed_at IS NULL,'seconds',extract(epoch FROM grace_ends_at-third_finished_at))
        FROM ink_product.group_lifecycle_v1 WHERE room_id=${q(room)}`));
      assert.deepEqual(cell.grace,{open:true,seconds:120});
    }
  }
  phase('results');
  const finalSection=p=>p.locator('section[aria-label="아이템 그룹 결과"]').waitFor({state:'visible',timeout:40000});
  const xp=Array.from({length:count},(_,i)=>[70,55,45][i]??35);
  await Promise.all(actors.map(async (a,i)=>{
    await finalSection(a.page);
    const final=await roomState(a,room);
    assert.equal(final.phase,'finished');
    assert.equal(final.results.length,count);
    const own=final.results.find(r=>r.participantId===final.participantId);
    assert.equal(own.rank,i+1);
    assert.equal(own.xp,xp[i]);
    assert.ok(final.players.every(p=>p.status==='finished'&&p.moveCount===1&&p.pathTitles?.at(-1)===started.target.title));
  }));
  cell.before=results(room);
  assert.equal(cell.before.results,count);
  assert.equal(cell.before.projected,count);
  assert.equal(cell.before.xpPlayers,count);
  assert.equal(cell.before.xpRows,count);
  assert.deepEqual(cell.before.rankXp,xp);
  await host.reload({waitUntil:'domcontentloaded'});
  await finalSection(host);
  phase('rematch-UI');
  await host.getByRole('button',{name:'같은 멤버로 다시 준비하기'}).click();
  await host.waitForURL(next=>/\/multiplayer\/group-items\/[a-f0-9-]{36}$/.test(next.pathname)&&next.pathname!=='/multiplayer/group-items/'+room);
  const next=host.url().split('/').at(-1);
  const waiting=await roomState(actors[0],next);
  assert.equal(waiting.players.length,1);
  assert.equal(waiting.phase,'waiting');
  assert.equal(sql(`SELECT previous_room_id FROM ink_product.rooms WHERE id=${q(next)}`),room);
  for(const a of actors.slice(1)){
    await a.page.getByRole('button',{name:'재경기 준비방 참가',exact:true}).click({timeout:30000});
    await a.page.waitForURL('**/multiplayer/group-items/'+next);
  }
  assert.equal(sql(`SELECT count(*) FROM ink_product.members WHERE room_id=${q(next)} AND (ready OR target_candidate_id IS NOT NULL)`),'0');
  phase('fresh-rematch-start');
  const restarted=await start(actors,next);
  assert.notEqual(restarted.sessionId,started.sessionId);
  assert.equal(restarted.players.filter(p=>p.status==='playing'&&p.moveCount===0).length,count);
  cell.after=results(room);
  assert.deepEqual(cell.after,cell.before);
  assert.equal(cell.pageErrors,0);
  cell.freshSession=true;
  phase('passed');
}

const build=fs.mkdtempSync(path.join(os.tmpdir(),'s5-lifecycle-'));
try{
  report.stage='seed';save();seed();
  report.stage='build';save();await serve(build);
  report.stage='browser';
  for(const count of [4,6,8]){
    const cell={count,status:'running',steps:[],pageErrors:0,goals:[]}, actors=[];
    report.cells.push(cell);
    try{
      await runCell(cell,actors);
      cell.status='passed';
    }catch(error){
      cell.status='failed';
      cell.error={type:error.name,source:error.stack?.match(/s5-load-lifecycle\.mjs:\d+:\d+/)?.[0]};
      cell.dom=await Promise.all(actors.map(a=>a.page.evaluate(()=>({
        phase:document.querySelector('[data-product-group-phase]')?.dataset.productGroupPhase,
        article:Boolean(document.querySelector('.gip-document article.article-content')),
        spectator:Boolean(document.querySelector('.s5-spectator-document__body')),
        final:Boolean(document.querySelector('section[aria-label="아이템 그룹 결과"]'))
      })).catch(()=>null)));
      console.error('G failure',count,cell.stage,cell.error);
      process.exitCode=1;
    }finally{
      await Promise.allSettled(actors.map(a=>a.context.close()));
      save();
    }
  }
  report.status=report.cells.every(c=>c.status==='passed')?'passed':'failed';
}catch(error){
  report.status='failed';
  report.error={type:error.name,source:error.stack?.match(/s5-load-lifecycle\.mjs:\d+:\d+/)?.[0]};
  console.error('G setup failure',report.stage,report.error);
  process.exitCode=1;
}finally{
  report.finishedAt=new Date().toISOString();
  save();
  await browser?.close().catch(()=>{});
  preview?.kill('SIGTERM');
  fs.rmSync(build,{recursive:true,force:true,maxRetries:3,retryDelay:100});
}
