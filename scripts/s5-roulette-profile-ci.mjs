// Focused diagnostic only: fresh disposable DB77; no hosted URLs or migrations.
// Internal fixed-parent profiling and real random-receipt HTTP are separate lanes.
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
import { createRouletteProfileObserver, functionStatsSnapshotSql, functionStatsDelta,
  functionStatsCanarySql, FUNCTION_STATISTICS_NOTES } from './s5-roulette-profile-sql.mjs';
import { createFixtureSnapshot } from './s5-roulette-fixture-snapshot.mjs';
import { createLostLinkCandidate, LOST_LINK_SIGNATURE, LOST_LINK_ORIGINAL_SHA256 } from './s5-roulette-profile-candidate.mjs';
import { runLostLinkEquivalence } from './s5-roulette-profile-equivalence.mjs';

assert.deepEqual(process.argv.slice(2), ['--local-only']);
assert.equal(process.env.CI,'true'); assert.equal(process.env.GITHUB_ACTIONS,'true');
assert.ok(process.env.RUNNER_TEMP);
assert.ok(!process.env.DOCKER_HOST || process.env.DOCKER_HOST==='unix:///var/run/docker.sock');
assert.ok(!process.env.DOCKER_CONTEXT || process.env.DOCKER_CONTEXT==='default');
const runtime=itemRaceBrowserRuntime(false),container='supabase_db_wiki-packet13-r2-clean158';
assert.equal(runtime.container,container); assert.equal(runtime.env.API_URL,'http://127.0.0.1:54321');
const directory=path.join(repoRoot,'test-results/s5-roulette-profile'); fs.mkdirSync(directory,{recursive:true});
const q=value=>"'"+String(value).replaceAll("'","''")+"'";
const qi=value=>'"'+String(value).replaceAll('"','""')+'"';
const hash=value=>createHash('sha256').update(value).digest('hex');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const token=randomUUID().replaceAll('-','').slice(0,10),started=performance.now();
const activeConnections=new Set(),processes=new Set();
const cleanError=error=>String(error?.message??error).replace(/\beyJ[\w-]*\.[\w-]+\.[\w-]+\b/g,'[JWT]')
  .replace(/\bBearer\s+\S+/gi,'Bearer [REDACTED]').replace(/(?:https?|postgres(?:ql)?):\/\/[^\s"'<>]+/g,'[URL]').slice(-2500);
const git=args=>{const r=spawnSync('git',args,{cwd:repoRoot,encoding:'utf8',stdio:['ignore','pipe','pipe']});assert.equal(r.status,0);return r.stdout.trim();};
const report={version:2,mode:'focused-roulette-lost-link-ab-db77',startedAt:new Date().toISOString(),status:'running',
  sourceCommit:git(['rev-parse','HEAD']),sourceTree:git(['rev-parse','HEAD^{tree}']),dirtyPaths:git(['status','--short']),
  scope:'Declared synthetic fixture for cost attribution; not natural-play incidence or exact historical replay.',
  design:{linkCount:870,actors:4,fixedParentProfileSamples:3,httpAttempts:48,httpAttemptsPerVariant:24,httpMoveDelayMs:200,
    HTTP:'First 48 real original public actions, 24 per variant in original/candidate/candidate/original order; no reroll or discarded outcomes. All collect function profiles.',
    direct:'First 3 deterministic receipt candidates with original draw success and two automatic children; paired original/candidate at track_functions all and none, alternating order; explicit internal apply_match_command entry.',
    snapshot:'Restore complete isolated product data between cases; then real STATE calls renew presence. Real wall clock and supply/checkpoint semantics retained.'},
  limitations:[
    'No browser paint/Realtime/Wikipedia/Edge timing is measured in this focused HTTP/DB experiment. Prior actual browser evidence is separate.',
    'One existing held fixture grant is changed to enhanced roulette during untimed setup; this is not naturally drawn item coverage.',
    'Fixed parent receipt does not fix random child/reward UUIDs or every child destination. Full raw JSON equality is not assumed.',
    'Original public action always generates its own receipt. Fixed-parent internal calls do not replace public RPC timing.',
    'Full fixture DELETE/INSERT restoration changes bloat/WAL/cache. Restore times are excluded and retained; no cold-cache claim.',
    'Full action uses real authority time; slower paths can resolve due effects before returning. Semantic time-dependent differences are retained.',
    'DB-only512MiB/2CPU/swap0 does not reproduce hosted plan CPU/disk/network or other rooms.',
  ],statisticsNotes:FUNCTION_STATISTICS_NOTES,setupCalls:[],phases:[],errors:[],collectorErrors:[],cgroupSamples:[]};
const save=()=>fs.writeFileSync(path.join(directory,'report.json'),JSON.stringify(report,null,2)+'\n');
save();
const watchdog=setTimeout(()=>{report.status='budget_exceeded';report.errors.push('900-second focused script budget');save();
  for(const connection of activeConnections)connection.child.kill('SIGTERM');for(const child of processes)child.kill('SIGTERM');process.exit(124);},900000);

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
    this.child.stderr.on('data',c=>{this.stderr=(this.stderr+c).slice(-4000);});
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
const profile={shared_buffers:'224MB',effective_cache_size:'384MB',max_connections:'60',work_mem:'2184kB',maintenance_work_mem:'32MB',
  jit:'off',random_page_cost:'1.1',seq_page_cost:'1',default_statistics_target:'100',plan_cache_mode:'auto',
  autovacuum_analyze_scale_factor:'0.1',autovacuum_analyze_threshold:'50',track_functions:'none'};
const settingsSql=`SELECT jsonb_object_agg(name,jsonb_build_object('value',current_setting(name),'source',source,'pendingRestart',pending_restart))
  FROM pg_settings WHERE name IN(${Object.keys(profile).map(q).join(',')});`;
const catalogSql=`SELECT coalesce(jsonb_agg(jsonb_build_object('oid',p.oid::text,'name',n.nspname||'.'||p.proname,
  'args',pg_get_function_identity_arguments(p.oid),'owner',pg_get_userbyid(p.proowner),'acl',p.proacl::text,
  'sha256',encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex')) ORDER BY n.nspname,p.proname,p.oid),'[]'::jsonb)
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE p.prokind='f' AND n.nspname IN('public','ink_product','ink_product_engine','ink_product_events')
  AND p.proname NOT LIKE 's5_ci_%';`;
let fixtureState,observer,snapshot,snapshotConnection,directConnection,activityConnection,equivalenceConnection,candidate,cgroupPath,profileApplied=false;
let originalRoleSettings,originalSettings,originalCatalog,originalSystemOverrides;
const expectedCandidateSha='c30ea545041f47125b68e4a29487d3172caaf8bd17ffd1b0165c95546f28c6d4';
let rehearsalNeedsRestore=false,rehearsalRollbackSql;
const pendingRolloutWriters=new Set();

// BEGIN owned-rollout adapter: independently exercisable without a database.
async function executeOwnedRollout({prepare,execute,settle}){
  let prepared=false;
  try{
    await prepare();prepared=true;
    const result=await execute();
    await settle(false);
    return result;
  }catch(error){
    if(prepared){
      try{await settle(true);}
      catch(settlementError){throw new AggregateError([error,settlementError],
        'Rollout result uncertain and its own writer could not be confirmed settled');}
    }
    throw error;
  }
}
// END owned-rollout adapter.

async function rolloutSql(label,statement){
  const applicationName='s5-rollout:'+label+':'+randomUUID().replaceAll('-','');
  assert.match(applicationName,/^[A-Za-z0-9:_-]{1,63}$/);
  const writer=new Connection('rollout-'+label,{applicationName,tracked:false});
  processes.add(writer.child);writer.child.once('close',()=>processes.delete(writer.child));
  const event={label,applicationName,startedAt:new Date().toISOString(),mutatingCommandSent:false};
  (report.rolloutWriters??=[]).push(event);
  let identity;
  const localGate=`current_database()='postgres' AND inet_server_addr() IS NULL
    AND current_setting('app.s5_latency_profile',true)='local-only'
    AND current_user=session_user AND session_user=${q(databaseUser)}
    AND EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolsuper)`;
  const ownPredicate=()=>`a.pid=${identity.pid} AND a.backend_start=${q(identity.backendStart)}::timestamptz
    AND a.application_name=${q(applicationName)} AND a.datname='postgres'
    AND a.usename=${q(databaseUser)} AND a.backend_type='client backend' AND a.pid<>pg_backend_pid()`;
  async function settle(uncertain){
    if(event.settled)return;
    if(uncertain){event.uncertainResponse=true;writer.child.kill('SIGTERM');}
    else if(!writer.closed)writer.child.stdin.end('\\q\n');
    // Never infer settlement from the Docker client's exit or a visible old
    // function definition. Terminate only this captured local backend identity.
    const termination=await jsonAsync(`WITH gate AS MATERIALIZED(SELECT (${localGate}) AS allowed),
      owned AS MATERIALIZED(SELECT a.pid FROM pg_stat_activity a CROSS JOIN gate
        WHERE gate.allowed AND ${ownPredicate()})
      SELECT jsonb_build_object('localAllowed',(SELECT allowed FROM gate),
        'matchingBackends',(SELECT count(*) FROM owned),
        'terminated',(SELECT bool_and(pg_terminate_backend(pid,5000)) FROM owned));`);
    event.termination=termination;
    assert.equal(termination.localAllowed,true);assert.ok(termination.matchingBackends<=1);
    // It may exit after the CTE saw it but before the termination call. Only the
    // fresh identity-absence check below establishes settlement.
    const confirmation=await jsonAsync(`SELECT jsonb_build_object('localAllowed',(${localGate}),
      'matchingBackends',(SELECT count(*) FROM pg_stat_activity a WHERE ${ownPredicate()}));`);
    event.settlementConfirmation=confirmation;
    assert.equal(confirmation.localAllowed,true);assert.equal(confirmation.matchingBackends,0,
      'Own rollout writer is still present; no definition read or restoration is safe yet');
    event.settled=true;event.settledAt=new Date().toISOString();pendingRolloutWriters.delete(event);
  }
  try{
    return await executeOwnedRollout({
      prepare:async()=>{
        identity=JSON.parse(await writer.exec(`SELECT jsonb_build_object('pid',a.pid,'backendStart',a.backend_start,
          'applicationName',a.application_name,'database',a.datname,'user',a.usename,
          'backendType',a.backend_type,'localAllowed',(${localGate}))
          FROM pg_stat_activity a WHERE a.pid=pg_backend_pid();`,5000));
        assert.equal(identity.localAllowed,true);assert.equal(identity.applicationName,applicationName);
        assert.equal(identity.database,'postgres');assert.equal(identity.user,databaseUser);
        assert.equal(identity.backendType,'client backend');assert.ok(Number.isSafeInteger(identity.pid)&&identity.pid>0);
        assert.equal(typeof identity.backendStart,'string');event.identity=identity;
      },
      execute:async()=>{
        event.mutatingCommandSent=true;pendingRolloutWriters.add(event);
        const result=await writer.exec(statement,15000);event.commandCompleted=true;return result;
      },settle,
    });
  }catch(error){event.error=cleanError(error);throw error;}
  finally{
    // This dedicated client is not part of activeConnections: do not leave an
    // unbounded close() await in outer cleanup after a killed Docker exec client.
    writer.child.kill('SIGTERM');await Promise.race([writer.done,delay(1000)]);
    if(!writer.closed)writer.child.kill('SIGKILL');
    event.finishedAt=new Date().toISOString();
  }
}
async function restoreRehearsal(){if(!rehearsalNeedsRestore)return;
  assert.equal(pendingRolloutWriters.size,0,'Settle the owned rollout writer before reading helper definitions');
  const actual=await sqlAsync(`SELECT encode(sha256(convert_to(pg_get_functiondef(${q(LOST_LINK_SIGNATURE)}::regprocedure),'UTF8')),'hex');`);
  assert.ok([LOST_LINK_ORIGINAL_SHA256,expectedCandidateSha].includes(actual),'Rehearsal cleanup refuses unknown helper');
  if(actual===expectedCandidateSha)await rolloutSql('cleanup-rollback',rehearsalRollbackSql);
  rehearsalNeedsRestore=false;
}
async function cgroupSample(phase){if(!cgroupPath)return;
  const startedAtEpochMs=Date.now();
  const values={};for(const name of ['memory.current','memory.max','memory.events','memory.pressure','cpu.stat','cpu.pressure','io.stat','io.pressure'])
    values[name]=(await fs.promises.readFile(path.join(cgroupPath,name),'utf8')).trim();
  const value={startedAtEpochMs,atEpochMs:Date.now(),phase,values};report.cgroupSamples.push(value);return value;}
async function stage(name,fn){report.phase=name;save();console.log('roulette-phase '+name);const start=performance.now();await fn();
  report.phases.push({name,elapsedMs:performance.now()-start,completedAt:new Date().toISOString()});save();}

async function createFixture() {
  const f = { users: [], linkCount:870, binding:{ namespace:'ink-s4-product',schemaVersion:'candidate-v3',
    rulesVersion:'ink-s5-test-v1',catalogVersion:'ink-s5-test-v1',modePolicyVersion:'wikipedia-s5-test-v1',policyDigest:hash(token) } };
  const targets = Array.from({length:871}, (_,i) => ({ publicId:randomUUID(), page:String(98610000+i), revision:String(8100+i),
    title:i<2 ? `Realtime loop ${i} ${token}` : `Realtime target ${i} ${token}` }));
  f.candidates = Array.from({length:4}, (_,i) => ({ publicId:randomUUID(), page:String(98600000+i),revision:String(7100+i),title:`Realtime candidate ${i} ${token}` }));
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
  for (let i=0;i<4;i++) {
    const username=`rt_${token}_${i}`,email=username+'@local.test',password='Local-'+randomUUID()+'!';
    const created=await admin.auth.admin.createUser({email,password,email_confirm:true,user_metadata:{username,nickname:'Realtime '+i}});
    assert.equal(created.error,null);
    const client=createClient(runtime.env.API_URL,runtime.env.ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
    let signed;
    for(let attempt=0;attempt<3;attempt++) { signed=await client.auth.signInWithPassword({email,password}); if(!signed.error&&signed.data?.session)break;await delay(500*(attempt+1)); }
    assert.equal(signed.error,null); assert.ok(signed.data?.session);
    f.users.push({id:created.data.user.id,client,session:signed.data.session});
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
  for(let i=0;i<4;i++) {if(i)await roomAction(i,'join',{roomCode:code});await roomAction(i,'candidate',{snapshotId:f.candidates[i].publicId});await roomAction(i,'ready');}
  report.fixture={room:f.room,players:4,linkCount:f.linkCount,candidates:4,
    policies:{phases:[1,2,3,4,5],channel:'review',lifecycle:'group-3-8-20m-third-120s-v1',
      source:'scripts/item-mode-launch.psql: production launch requires all five phase policies',
      scope:'fixture rows only; existing functions and schema are unchanged'},
    documents:f.documents.map(p=>({page:p.page,publicSnapshot:p.publicId,htmlBytes:Buffer.byteLength(p.html),textNodes:p.nodes.length,links:p.links.length,sha256:hash(p.html)})),
    publicCache:json("SELECT jsonb_build_object('pages',(SELECT count(*) FROM public.wiki_pages),'snapshots',(SELECT count(*) FROM public.wiki_page_snapshots),'links',(SELECT count(*) FROM public.wiki_snapshot_links));")};
  return f;
}

const roleNames=['authenticator','authenticated','service_role'];
const roleSettingsSql=`SELECT jsonb_agg(jsonb_build_object('role',rolname,'settings',rolconfig) ORDER BY rolname)
  FROM pg_roles WHERE rolname IN(${roleNames.map(q).join(',')});`;
const autoConfigSql=`SELECT coalesce(jsonb_agg(jsonb_build_object('name',name,'setting',setting) ORDER BY name),'[]'::jsonb)
  FROM pg_file_settings WHERE sourcefile LIKE '%/postgresql.auto.conf' AND name IN(${Object.keys(profile).map(q).join(',')});`;
const inspect=async name=>JSON.parse(await docker(['inspect',name,'--format','{{json .}}']));
const safeContainer=info=>({name:info.Name,id:info.Id,image:info.Config.Image,restartCount:info.RestartCount,
  startedAt:info.State.StartedAt,health:info.State.Health?.Status,
  limits:Object.fromEntries(['Memory','MemorySwap','NanoCpus','CpuQuota','CpuPeriod'].map(key=>[key,info.HostConfig[key]]))});
async function readStates(f,label){
  const frames=[];
  for(let actor=0;actor<4;actor++){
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
function roulettePayload(frame){const grant=frame.inventory.find(g=>g.itemId==='roulette');
  assert.ok(grant);assert.equal(grant.effectiveTier,'enhanced');return {grantId:grant.grantId,expectedInventoryVersion:String(frame.self.inventoryVersion)};}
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
  for(const actor of [0,2,3])await setupMove(f,actor,f.cached[actor]);
  report.fixture.preparedPages=[start.page,...f.cached.map(p=>p.page)];
  report.fixture.preparation='Original public moves and current-frame service preparation; actor1 has six moves, actors0/2/3 one move each.';
  await until(async()=>{
    const frames=await readStates(f,'natural supply wait');
    report.fixture.naturalInventory=frames.map((body,actor)=>({actor,serverObservedAt:body.serverObservedAt,
      supply:body.supply,inventoryVersion:body.self.inventoryVersion,inventory:body.inventory}));
    if(frames.every(body=>body.inventory.length===2))return true;
    await delay(750);return false;
  },'All four inventories naturally contain two grants',60000);
  report.fixture.rouletteInjection=await jsonAsync(`WITH chosen AS MATERIALIZED (
    SELECT g.* FROM ink_product_engine.ink_grants_v1 g JOIN ink_product_engine.ink_members_v1 m
      ON m.session_id=g.session_id AND m.participant_id=g.owner_participant_id AND m.owner_epoch=g.owner_epoch
    WHERE g.session_id=${q(f.session)}::uuid AND m.user_id=${q(f.users[0].id)}::uuid AND g.consumed_at IS NULL
    ORDER BY g.slot_index LIMIT 1), changed AS (
    UPDATE ink_product_engine.ink_grants_v1 g SET item_id='roulette',base_tier='enhanced' FROM chosen c
    WHERE g.session_id=c.session_id AND g.grant_id=c.grant_id RETURNING to_jsonb(g) AS value)
    SELECT jsonb_build_object('before',(SELECT to_jsonb(c) FROM chosen c),'after',(SELECT value FROM changed));`);
  assert.ok(report.fixture.rouletteInjection.after);
  const frames=await readStates(f,'fixture final');roulettePayload(frames[0]);
  report.fixture.session=f.session;report.fixture.frames=frames;
  report.fixture.safeClosure=await jsonAsync(`WITH at AS MATERIALIZED(SELECT clock_timestamp() value),
    pages AS(SELECT s.* FROM ink_product.s5_room_pages_v1(${q(f.room)}::uuid) p
      JOIN ink_product.wiki_snapshots s ON s.id=p.snapshot_id WHERE s.page_id IN(${report.fixture.preparedPages.map(q).join(',')})),
    all_frames AS(SELECT m.participant_id,s.page_id,
      ink_product_engine.ink_s5_lost_link_candidates_v1(jsonb_populate_record(NULL::ink_product_engine.ink_members_v1,
        to_jsonb(m)||jsonb_build_object('current_page_id',s.page_id,'current_revision_id',s.revision_id)),at.value) destinations
      FROM ink_product_engine.ink_members_v1 m CROSS JOIN pages s CROSS JOIN at WHERE m.session_id=${q(f.session)}::uuid)
    SELECT jsonb_agg(to_jsonb(all_frames) ORDER BY participant_id,page_id) FROM all_frames;`);
  assert.equal(report.fixture.safeClosure.length,28);
  for(const frame of report.fixture.safeClosure){assert.ok(frame.destinations.length>=5);
    assert.ok(frame.destinations.every(page=>report.fixture.preparedPages.includes(page)));}
  await sqlAsync('ANALYZE public.wiki_pages; ANALYZE public.wiki_page_snapshots; ANALYZE public.wiki_snapshot_links;');
}
async function restoredFrames(label){await snapshot.restore();const frames=await readStates(fixtureState,label);
  roulettePayload(frames[0]);return frames;}
async function selectVariant(variant){assert.ok(['original','candidate'].includes(variant));
  if(variant==='original')await candidate.restore();else if(!candidate.isInstalled())await candidate.install();}
async function directTrial(receipt,profileEnabled,index,variant,pair){
  await selectVariant(variant);
  const frames=await restoredFrames('direct-'+index);const f=fixtureState,payload=roulettePayload(frames[0]);
  const sample={lane:'fixed-parent-original-internal-apply',index,receipt,profileEnabled,variant,pair,startedAt:new Date().toISOString(),
    payload,actorFrame:frames[0].self,serverObservedAt:frames[0].serverObservedAt};
  report.directSamples.push(sample);save();
  const c=directConnection;
  try{
    await c.exec(`BEGIN; SET LOCAL track_functions=${q(profileEnabled?'all':'none')};`);
    sample.before=JSON.parse(await c.exec(functionStatsSnapshotSql()+';'));
    const raw=await c.exec(`SET LOCAL ROLE ink_product_owner;
      SET LOCAL request.jwt.claims=${q(JSON.stringify({sub:f.users[0].id,role:'authenticated'}))};
      SET LOCAL request.jwt.claim.sub=${q(f.users[0].id)};
      WITH beginning AS MATERIALIZED(SELECT clock_timestamp() AS at),
      body AS MATERIALIZED(SELECT ink_product.apply_match_command_v1(${q(f.room)}::uuid,${q(f.users[0].id)}::uuid,
        ${q(receipt)}::uuid,'roulette',${q(JSON.stringify(payload))}::jsonb,NULL::ink_product.wiki_links) AS value FROM beginning),
      ending AS MATERIALIZED(SELECT clock_timestamp() AS at FROM body)
      SELECT jsonb_build_object('result',body.value,'startedAt',beginning.at,'finishedAt',ending.at,
        'sqlMs',extract(epoch FROM ending.at-beginning.at)*1000,'backendPid',pg_backend_pid(),
        'trackFunctions',current_setting('track_functions'),'currentUser',current_user,
        'statementTimeout',current_setting('statement_timeout'),'workMem',current_setting('work_mem'),'jit',current_setting('jit'))
      FROM beginning CROSS JOIN body CROSS JOIN ending;
      RESET ROLE;`);
    Object.assign(sample,JSON.parse(raw));sample.after=JSON.parse(await c.exec(functionStatsSnapshotSql()+';'));
    if(profileEnabled)sample.functions=functionStatsDelta(sample.before,sample.after);
    await c.exec('ROLLBACK;');sample.rolledBack=true;
    assert.equal(sample.result.code,'ROULETTE_RESOLVED');assert.equal(sample.result.ok,true);
    assert.equal(sample.result.success,true);assert.equal(sample.result.automaticChildren?.length,2,'Declared two-child cohort must actually execute');
  }catch(e){sample.error=cleanError(e);if(!c.closed&&!c.pending)await c.exec('ROLLBACK;').catch(()=>{});throw e;}
  finally{sample.finishedAtLocal=new Date().toISOString();save();}
}
async function httpWave(index,profileEnabled,variant){
  await selectVariant(variant);
  const f=fixtureState,frames=await restoredFrames('http-'+index);
  const sample={index,profileEnabled,variant,startedAt:new Date().toISOString(),frames:frames.map(body=>body.self),actions:[],activity:[]};
  report.httpSamples.push(sample);save();
  let collecting=true;
  const collector=(async()=>{while(collecting){const begin=performance.now();
    try{sample.activity.push(JSON.parse(await activityConnection.exec(observer.activitySql,2000)));await cgroupSample('http-'+index);}
    catch(e){report.collectorErrors.push({index,error:cleanError(e)});collecting=false;break;}
    if(collecting)await delay(Math.max(0,100-(performance.now()-begin)));}})();
  async function action(actor,operation,payload){
    const trace=`wave${index}_a${actor}_${operation}`;
    const row={actor,operation,trace,payload};sample.actions.push(row);
    const value=await callRpc(f.users[actor].client,observer.probeName,{...actionArgs(f,operation,payload),p_trace:trace,p_profile:profileEnabled});
    Object.assign(row,value);
    if(value.data){const {observation,result,functionsBefore,functionsAfter}=value.data;
      assert.equal(observation.trace,trace);assert.equal(observation.actorId,f.users[actor].id);
      assert.equal(observation.profileRequested,profileEnabled);assert.equal(observation.trackFunctions,'all');
      assert.equal(observation.workMem,'2184kB');assert.equal(observation.jit,'off');
      row.result=result;row.observation=observation;
      if(profileEnabled)row.functions=functionStatsDelta(functionsBefore,functionsAfter);
    }
    return row;
  }
  const settled=promise=>promise.then(value=>({status:'fulfilled',value}),reason=>({status:'rejected',reason}));
  const moves=[2,3].map(actor=>{
    const target=f.loops.find(page=>page.page!==String(frames[actor].self.currentPageId));assert.ok(target);
    return {actor,payload:normalPayload(f,frames[actor],target)};});
  try{
    const roulette=settled(action(0,'roulette',roulettePayload(frames[0])));
    await delay(report.design.httpMoveDelayMs);
    const outcomes=await Promise.all([roulette,...moves.map(({actor,payload})=>settled(action(actor,'normal_link',payload)))]);
    const failures=outcomes.filter(value=>value.status==='rejected');
    if(failures.length){sample.observerFailures=failures.map(value=>cleanError(value.reason));throw failures[0].reason;}
  }finally{collecting=false;await collector;sample.finishedAt=new Date().toISOString();save();}
  for(const row of sample.actions)if(row.error)report.errors.push({lane:'HTTP',index,actor:row.actor,error:row.error});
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
    assert.equal(report.migrations.length,77);assert.equal(report.migrations.at(-1),'20261201094219');
    const cronTablePresent=(await sqlAsync("SELECT to_regclass('cron.job') IS NOT NULL;"))==='t';
    report.cron={cronTablePresent,
      jobs:cronTablePresent?await jsonAsync("SELECT coalesce(jsonb_agg(jobname),'[]'::jsonb) FROM cron.job;"):[],
      enabledMaintenance:await jsonAsync("SELECT coalesce(jsonb_agg(job),'[]'::jsonb) FROM ink_product.maintenance_jobs_v1 WHERE enabled;")};
    assert.deepEqual(report.cron.jobs,[]);assert.deepEqual(report.cron.enabledMaintenance,[]);
    originalCatalog=report.originalCatalog=await jsonAsync(catalogSql);
    originalSettings=report.originalSettings=await jsonAsync(settingsSql);
    report.originalSettingsScope='Admin session values include declared PGOPTIONS work_mem/jit; original ALTER SYSTEM entries below are the authoritative configuration restoration source.';
    originalSystemOverrides=report.originalSystemOverrides=await jsonAsync(autoConfigSql);
    assert.equal(new Set(originalSystemOverrides.map(value=>value.name)).size,originalSystemOverrides.length);
    originalRoleSettings=report.originalRoleSettings=await jsonAsync(roleSettingsSql);
    report.runtime={container:safeContainer(info),imageDigest:EXPECTED_IMAGE_ID,node:process.version,hostCpus:os.cpus().length,hostMemory:os.totalmem()};
  });
  await stage('common-resource-profile',async()=>{
    profileApplied=true;
    for(const [name,value] of Object.entries(profile))await sqlAsync('ALTER SYSTEM SET '+qi(name)+'='+q(value)+';');
    for(const role of roleNames)await sqlAsync('ALTER ROLE '+qi(role)+" SET jit='off'; ALTER ROLE "+qi(role)+" SET work_mem='2184kB';");
    await docker(['restart','-t','10',container],undefined,45000);
    await until(async()=>(await inspect(container)).State.Health?.Status==='healthy','Restarted local DB health');
    report.effectiveSettings=await jsonAsync(settingsSql);
    for(const [name,value] of Object.entries(profile)){assert.equal(report.effectiveSettings[name].value,value,name);assert.equal(report.effectiveSettings[name].pendingRestart,false);}
    const running=(await docker(['ps','--format','{{.Names}}'])).split('\n');
    const rest='supabase_rest_wiki-packet13-r2-clean158',realtime=running.filter(name=>['supabase_realtime_wiki-packet13-r2-clean158','realtime-dev.supabase_realtime_wiki-packet13-r2-clean158'].includes(name));
    assert.ok(running.includes(rest));assert.equal(realtime.length,1);
    for(const name of [rest,...realtime]){await docker(['restart','-t','10',name],undefined,45000);
      await until(async()=>{const info=await inspect(name);return info.State.Running&&(!info.State.Health||info.State.Health.Status==='healthy');},'REST/Realtime reconnect');}
    const bytes=512*1024*1024;await docker(['update','--cpus','2','--memory',String(bytes),'--memory-swap',String(bytes),container]);
    const info=await inspect(container);report.limitedContainer=safeContainer(info);
    assert.equal(info.HostConfig.Memory,bytes);assert.equal(info.HostConfig.MemorySwap,bytes);assert.equal(info.HostConfig.NanoCpus,2000000000);
    const membership=await fs.promises.readFile('/proc/'+info.State.Pid+'/cgroup','utf8');
    const relative=membership.split('\n').find(line=>line.startsWith('0::'))?.slice(3);assert.ok(relative?.includes(info.Id));
    cgroupPath=path.resolve('/sys/fs/cgroup','.'+relative);assert.ok(cgroupPath.startsWith('/sys/fs/cgroup/'));
    report.cgroupBefore=await cgroupSample('before-fixture');
  });
  await stage('exact-rollout-files-local-rehearsal',async()=>{
    const folder=path.join(repoRoot,'server-proposals/s5-roulette-profile-20261210');
    const applySql=fs.readFileSync(path.join(folder,'proposed-apply.sql'),'utf8');
    rehearsalRollbackSql=fs.readFileSync(path.join(folder,'proposed-rollback.sql'),'utf8');
    report.rolloutRehearsal={scope:'Exact reviewed files on the already-guarded fresh local DB77; no hosted write.',
      applyFileSha256:hash(applySql),rollbackFileSha256:hash(rehearsalRollbackSql)};
    const parseCaptures=output=>output.split('\n').filter(line=>line.trim()).map(line=>JSON.parse(line));
    rehearsalNeedsRestore=true;
    const apply=report.rolloutRehearsal.apply=parseCaptures(await rolloutSql('apply',applySql));
    assert.equal(apply.length,2);assert.equal(apply[0].stage,'before_apply');assert.equal(apply[1].stage,'after_apply');
    assert.equal(apply[0].definitionSha256,LOST_LINK_ORIGINAL_SHA256);assert.equal(apply[1].definitionSha256,expectedCandidateSha);
    const appliedCatalog=await jsonAsync(catalogSql);
    const changed=appliedCatalog.filter((value,index)=>JSON.stringify(value)!==JSON.stringify(originalCatalog[index]));
    assert.equal(appliedCatalog.length,originalCatalog.length);assert.equal(changed.length,1);
    assert.equal(changed[0].name,'ink_product_engine.ink_s5_lost_link_candidates_v1');assert.equal(changed[0].sha256,expectedCandidateSha);
    report.rolloutRehearsal.changedFunctions=changed;
    const rollback=report.rolloutRehearsal.rollback=parseCaptures(await rolloutSql('rollback',rehearsalRollbackSql));
    assert.equal(rollback.length,2);assert.equal(rollback[0].stage,'before_rollback');assert.equal(rollback[1].stage,'after_rollback');
    assert.equal(rollback[1].definitionSha256,LOST_LINK_ORIGINAL_SHA256);
    for(const key of ['definition','definitionSha256','pgProc'])assert.deepEqual(rollback[1][key],apply[0][key],key);
    assert.deepEqual(await jsonAsync(catalogSql),originalCatalog);
    rehearsalNeedsRestore=false;report.rolloutRehearsal.status='passed';report.rolloutRehearsal.fullCatalogRestored=true;
  });
  await stage('fixture-through-original-rpcs',async()=>{fixtureState=await createFixture();await finishFixture(fixtureState);});
  await stage('snapshot-and-profiler-canary',async()=>{
    snapshotConnection=new Connection('snapshot');directConnection=new Connection('direct');activityConnection=new Connection('activity');
    report.snapshot={};snapshot=createFixtureSnapshot({connection:snapshotConnection,fixture:fixtureState,databaseUser,report:report.snapshot});
    await snapshot.capture();report.statisticsCanary=JSON.parse(await directConnection.exec(functionStatsCanarySql(databaseUser)));
    assert.equal(report.statisticsCanary.deltaCalls,'3');
    const f=fixtureState;
    report.fixedParentSelection=await jsonAsync(`WITH candidates AS MATERIALIZED(SELECT n,md5('s5-roulette-profile-parent/'||n)::uuid receipt FROM generate_series(0,1023)n),
      selected AS(SELECT n,receipt,ink_product_engine.ink_s5_draw_v1(${q(f.session)}::uuid,receipt,'roulette:outcome',10000) outcome,
        1+ink_product_engine.ink_s5_draw_v1(${q(f.session)}::uuid,receipt,'roulette:auto-count',2) children FROM candidates)
      SELECT jsonb_agg(to_jsonb(s) ORDER BY n) FROM(SELECT * FROM selected WHERE outcome<5000 AND children=2 ORDER BY n LIMIT 3)s;`);
    assert.equal(report.fixedParentSelection.length,3);
  });
  await stage('candidate-guard-and-exact-helper-equivalence',async()=>{
    report.candidate={};candidate=createLostLinkCandidate({sqlAsync,jsonAsync,databaseUser,fixture:fixtureState,report:report.candidate});
    await candidate.install();await candidate.restore();
    assert.equal(report.candidate.candidateSha256,expectedCandidateSha);
    equivalenceConnection=new Connection('equivalence');report.equivalence={};
    await runLostLinkEquivalence({connection:equivalenceConnection,fixture:fixtureState,
      originalDefinition:report.candidate.original.definition,candidateDefinition:report.candidate.candidateDefinition,report:report.equivalence});
    await equivalenceConnection.close();
    await snapshot.restore();report.equivalence.completeFixtureRestorationVerified=true;
  });
  await stage('fixed-parent-function-profile',async()=>{
    report.directSamples=[];
    let pair=0;
    for(const [i,parent] of report.fixedParentSelection.entries())for(const enabled of(i%2?[false,true]:[true,false])){
      for(const variant of(pair%2?['candidate','original']:['original','candidate']))
        await directTrial(parent.receipt,enabled,report.directSamples.length,variant,pair);
      pair++;
    }
    await candidate.restore();
  });
  await stage('install-public-observer',async()=>{
    await sqlAsync("ALTER SYSTEM SET track_functions='all'; SELECT pg_reload_conf();");
    await until(async()=>(await sqlAsync('SHOW track_functions;'))==='all','Profiler settings reload');
    report.observer={};observer=createRouletteProfileObserver({fixture:fixtureState,sqlAsync,jsonAsync,databaseUser,apiUrl:runtime.env.API_URL,report:report.observer});
    await observer.install();
    const f=fixtureState,frames=await restoredFrames('observer-preflight');
    const payload={...normalPayload(f,frames[0],f.loops[1]),expectedProgressVersion:'999999999'};
    await until(async()=>{
      const result=await callRpc(f.users[0].client,observer.probeName,{...actionArgs(f,'normal_link',payload),p_trace:'preflight',p_profile:true});
      if(result.error?.code==='PGRST202')return false;
      assert.equal(result.error,null,JSON.stringify(result.error));assert.equal(result.data?.result?.body?.ok,false);
      assert.equal(result.data.observation.trackFunctions,'all');report.observerPreflight=result;return true;
    },'Public observer schema reload',15000);
  });
  await stage('public-random-receipt-contention',async()=>{
    report.httpSamples=[];
    report.design.httpInstrumentation='Global track_functions=all and p_profile=true for every original/candidate HTTP observation. Outcome cohorts remain random and are reported separately. Direct lane has true all/none comparison.';
    for(let i=0;i<report.design.httpAttempts;i++)await httpWave(i,true,[0,3].includes(i%4)?'original':'candidate');
    await candidate.restore();
  });
  report.status=report.errors.length?'completed_with_request_errors':'completed';
}catch(error){report.status='failed';report.errors.push({phase:report.phase,message:cleanError(error)});process.exitCode=1;}
finally{
  report.cleanup={startedAt:new Date().toISOString()};save();
  try{
    assert.equal(pendingRolloutWriters.size,0,'Own rollout writer unsettled; refuse helper restoration until stack disposal');
    if(candidate)await candidate.restore();
    await restoreRehearsal();
    if(observer)await observer.cleanup();
    if(snapshot)await snapshot.cleanup();
    if(originalCatalog){report.finalCatalog=await jsonAsync(catalogSql);assert.deepEqual(report.finalCatalog,originalCatalog);report.cleanup.originalFunctionsPreserved=true;}
    if(profileApplied&&originalSystemOverrides){
      for(const name of Object.keys(profile)){
        const original=originalSystemOverrides.find(value=>value.name===name);
        await sqlAsync(original?'ALTER SYSTEM SET '+qi(name)+'='+q(original.setting)+';':'ALTER SYSTEM RESET '+qi(name)+';');
      }
      for(const original of originalRoleSettings){
        for(const name of ['jit','work_mem']){
          const entry=original.settings?.find(value=>value.startsWith(name+'='));
          await sqlAsync('ALTER ROLE '+qi(original.role)+(entry?' SET '+qi(name)+'='+q(entry.slice(name.length+1)):' RESET '+qi(name))+';');
        }
      }
      await sqlAsync('SELECT pg_reload_conf();');
      const restoredRoles=await jsonAsync(roleSettingsSql);assert.deepEqual(restoredRoles,originalRoleSettings);report.cleanup.roleSettingsRestored=true;
      report.cleanup.systemOverrides=await jsonAsync(autoConfigSql);assert.deepEqual(report.cleanup.systemOverrides,originalSystemOverrides);
      report.cleanup.systemOverrideFileRestored=true;
      report.cleanup.effectiveSettings=await jsonAsync(settingsSql);
      report.cleanup.settingsScope='Original ALTER SYSTEM file entries and role settings restored. Restart-required postmaster settings remain until the always-run workflow removes this disposable stack.';
    }
    report.cleanup.completed=true;
  }catch(e){report.cleanup.error=cleanError(e);report.status='cleanup_failed';process.exitCode=1;}
  for(const connection of [...activeConnections])await connection.close().catch(e=>report.errors.push({cleanup:cleanError(e)}));
  report.cgroupAfter=await cgroupSample('after-experiment').catch(e=>({error:cleanError(e)}));
  clearTimeout(watchdog);report.finishedAt=new Date().toISOString();report.elapsedMs=performance.now()-started;
  if(report.collectorErrors.length){if(report.status.startsWith('completed'))report.status='completed_with_measurement_errors';
    report.measurementErrors=true;process.exitCode=1;}
  save();console.log(JSON.stringify({status:report.status,phase:report.phase,direct:report.directSamples?.length,http:report.httpSamples?.length,errors:report.errors,cleanup:report.cleanup}));
}
