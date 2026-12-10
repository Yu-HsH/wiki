// Single-use GitHub Actions job. Does not accept URLs, credentials or remote targets.
import { execFileSync,spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {EXPECTED_CLI_VERSION,EXPECTED_IMAGE,EXPECTED_IMAGE_ID,TARGET_PROJECT_ID} from './supabase-runtime-common.mjs';

const sha=s=>createHash('sha256').update(s).digest('hex');
const read=p=>fs.readFileSync(p,'utf8');
const dir='server-proposals/s5-roulette-db78-20261210/';
const migrations='supabase/migrations/';
const original='f804f02aa1c38567fb649ad1dcc70ebc4e49d607dd3547214084f51bbe2eed72';
const optimized='c30ea545041f47125b68e4a29487d3172caaf8bd17ffd1b0165c95546f28c6d4';
const target='ink_product_engine.ink_s5_lost_link_candidates_v1(ink_product_engine.ink_members_v1,timestamp with time zone)';
const input=(stage,hash)=>{
  const folder=dir+(stage==='apply'?'hosted':'recovery');
  const files=fs.readdirSync(folder);
  assert.equal(files.length,1);
  const name=files[0], content=read(folder+'/'+name);
  if(stage==='rollback') assert.equal(name,'restore_s5_roulette_lost_link_v1.sql');
  else assert.match(name,/^\d{14}_[a-z0-9_]+\.sql$/);
  assert.equal(sha(content),hash);
  assert.ok(!/^\s*(BEGIN;|COMMIT;|ROLLBACK;|SET ROLE|SET LOCAL ROLE)/im.test(content));
  return {stage,name,version:stage==='apply'?name.slice(0,14):null,hash,content};
};
const apply=input('apply','2674730582e9e931ff5e2d0a3908fa5c51770fe7966a60072f32f82222ccdc9d');
const revert=input('rollback','8afe40abd54d8a5cbe5e96e9f1213846a42ce5e5634c4a3a7eb186bbfa5ceaf1');
const base=fs.readdirSync(migrations).filter(s=>s.endsWith('.sql')).sort().map(s=>s.slice(0,14));
assert.equal(base.length,77);
assert.equal(sha(base.join('\n')),'b1389ed04e986a92cf23389d45c8d60b310b8ebca981735a47a3aca9221de642');
assert.equal(apply.version,'20261210160548');
assert.ok(base.at(-1)<apply.version);
const latestSha=sha([...base,apply.version].join('\n'));
assert.equal(latestSha,'949489aefd53b986f83e0ad3196f10244f0a5295e1a886fa6de481842d0a0ac5');
assert.equal(revert.content.split(apply.version).length,3);
assert.equal(revert.content.split(latestSha).length,2);
assert.equal(sha(revert.content.replaceAll(apply.version,'20261210115325').replace(latestSha,
  '9278cc45bc3f4b32a93dc90ce09d3cb22e0d91e774c366ce560c1e3ff5558ce4')),
  '21668508cea9391069be26cc1b8aaf91eeee0301caa3a797a87adeb43c0fb722');
const edgeSql=execFileSync(process.execPath,['scripts/s5-roulette-db78-edge.mjs'],{encoding:'utf8'});
if(process.argv[2]==='--check-only'){console.log('DB77 history, 78/79 file hashes, order and edge fixture OK');process.exit(0);}
assert.equal(process.argv[2],'--local-only');
assert.equal(process.env.GITHUB_ACTIONS,'true');assert.equal(process.env.GITHUB_REPOSITORY,'Yu-HsH/wiki');
assert.equal(process.env.GITHUB_REF,'refs/heads/investigate/s5-roulette-db78-rehearsal-20261210');
for(const name of ['SUPABASE_ACCESS_TOKEN','SUPABASE_DB_PASSWORD','PGHOST','DATABASE_URL','DOCKER_HOST'])assert.ok(!process.env[name],name);
assert.ok(!fs.existsSync('supabase/.temp/project-ref'));
const run=(bin,args,stdin)=>execFileSync(bin,args,{input:stdin,encoding:'utf8',maxBuffer:16e6,timeout:180000}).trim();
const cli='node_modules/.bin/supabase';
const db='supabase_db_'+TARGET_PROJECT_ID;
const cmd=['exec','-i','--user','postgres',db,'psql','-XwqAt','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1'];
const sql=s=>run('docker',cmd,s);
const output='test-results/s5-roulette-db78';
fs.mkdirSync(output,{recursive:true});
const report={commit:run('git',['rev-parse','HEAD']),tree:run('git',['rev-parse','HEAD^{tree}']),status:'running',events:[],files:[apply,revert].map(({name,hash})=>({name,hash}))};
const mark=(stage,data={})=>{report.events.push({stage,at:new Date().toISOString(),...data});
 fs.writeFileSync(output+'/report.json',JSON.stringify(report,null,2)+'\n');console.log('S5_DB78',stage);};
const snapshot=()=>JSON.parse(sql("BEGIN READ ONLY; SET LOCAL search_path=''; SET LOCAL statement_timeout='10s'; SELECT jsonb_build_object("+
 "'executor',current_user,'login',session_user,'database',current_database(),'socket',inet_server_addr() IS NULL,'version',current_setting('server_version'),"+
 "'super',(SELECT rolsuper FROM pg_roles WHERE rolname=current_user),'inherits',pg_has_role(current_user,'ink_product_owner','USAGE'),"+
 "'canSet',pg_has_role(current_user,'ink_product_owner','SET'),'canCreate',has_schema_privilege(current_user,'ink_product_engine','CREATE'),"+
 "'ownerGrants',(SELECT jsonb_agg(jsonb_build_array(pg_get_userbyid(grantor),admin_option,inherit_option,set_option) ORDER BY grantor) FROM pg_auth_members WHERE roleid='ink_product_owner'::regrole AND member=current_user::regrole),"+
 "'memberships',(SELECT md5(jsonb_agg(to_jsonb(m) ORDER BY oid)::text) FROM pg_auth_members m),"+
 "'schemas',(SELECT md5(jsonb_agg(to_jsonb(n) ORDER BY oid)::text) FROM pg_namespace n WHERE nspname IN ('ink_product','ink_product_engine','ink_product_events','public')),"+
 "'catalog',(SELECT jsonb_object_agg(p.oid::text,encode(sha256(convert_to(to_jsonb(p)::text,'UTF8')),'hex')) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('ink_product','ink_product_engine','ink_product_events','public') AND p.prokind='f'),"+
 "'entry',(SELECT entry_open FROM private.pr63_drain_gate WHERE singleton),'rooms',(SELECT count(*) FROM ink_product.rooms),"+
 "'versions',(SELECT jsonb_agg(version ORDER BY version) FROM supabase_migrations.schema_migrations),"+
 "'history',(SELECT jsonb_agg(encode(sha256(convert_to(to_jsonb(h)::text,'UTF8')),'hex') ORDER BY version) FROM supabase_migrations.schema_migrations h),"+
 "'meta',to_jsonb(p)-'prosrc','definition',pg_get_functiondef(p.oid)) FROM pg_proc p WHERE p.oid=to_regprocedure('"+target+"'); ROLLBACK;"));
function same(a,b){assert.equal(JSON.stringify(a),JSON.stringify(b),'unexpected catalog or privilege change');}
function reject(label,content,expected){
 const before=snapshot();
 const probe=spawnSync('docker',cmd,{input:'BEGIN;\n'+content+'\nROLLBACK;\n',encoding:'utf8',timeout:45000});
 if(probe.status!==3 || !probe.stderr.includes('ERROR:  '+expected)){
   console.error(label,probe.status,probe.stderr.slice(0,900));throw Error('wrong negative result: '+label);
 }
 same(before,snapshot());mark(label,{expected,restored:true});
}
function inject(file,variable){
 const anchor='EXECUTE '+variable+';';
 assert.equal(file.content.split(anchor).length,2);
 reject(file.stage+'-forced-error-after-replace',file.content.replace(anchor,anchor+" RAISE EXCEPTION 'S5_EXPECTED_INJECTED_FAILURE';"),'S5_EXPECTED_INJECTED_FAILURE');
}
function stage(file){
 if (file===revert) {
   // Generate a fresh chronological recovery version on the disposable runner only.
   const before=fs.readdirSync(migrations);
   run(cli,['migration','new','restore_s5_roulette_lost_link_v1']);
   const created=fs.readdirSync(migrations).filter(p=>!before.includes(p));
   assert.equal(created.length,1);
   assert.match(created[0],/^\d{14}_restore_s5_roulette_lost_link_v1\.sql$/);
   assert.equal(read(migrations+created[0]).trim(),'');
   file.name=created[0];file.version=file.name.slice(0,14);
   assert.ok(file.version>apply.version);
   report.files[1].name=file.name;
 }
 const dest=migrations+file.name;
 fs.writeFileSync(dest,file.content,{flag:file===revert?'w':'wx'});
 assert.equal(sha(fs.readFileSync(dest)),file.hash);
 run(cli,['migration','up','--local']);
}
function check(level,first,previous){
 const data=snapshot(),{definition,catalog,versions,history,...fixed}=data;
 const want=[...base,...[apply,revert].slice(0,level-77).map(x=>x.version)];
 same(versions,want);
 if(level===78)assert.equal(sha(versions.join('\n')),latestSha);
 assert.equal(sha(definition),level===78?optimized:original);
 assert.equal(data.executor,'postgres');assert.equal(data.login,'postgres');
 assert.equal(data.version,'17.6');assert.equal(data.database,'postgres');assert.ok(data.socket);
 assert.equal(data.rooms,0);
 for(const k of ['super','inherits','canSet','canCreate'])assert.equal(data[k],false,k);
 same(data.ownerGrants,[['supabase_admin',true,false,false]]);
 assert.equal(history.length,level);
 if(first){
   same(fixed,first.fixed);same(history.slice(0,level-1),previous.history);
   const differences=Object.keys(catalog).filter(k=>catalog[k]!==first.catalog[k]);
   same(Object.keys(catalog),Object.keys(first.catalog));
   same(differences,level===78?[String(data.meta.oid)]:[]);
   if(level===79)assert.equal(definition,first.definition);
 }
 mark('db'+level,{...fixed,definitionSha:sha(definition),catalogCount:Object.keys(catalog).length,
     versionsSha:sha(versions.join('\n')),historySha:sha(history.join('\n')),latest:versions.at(-1),changedFromOriginal:level===78?1:0});
 return {fixed,catalog,definition,history};
}
function edge(level){
 const before=snapshot(), result=sql(edgeSql);
 assert.ok(result.endsWith('S5_ROULETTE_EDGE_ROLLBACK_OK') && result.includes('ok 1') && !result.includes('not ok'));
 same(snapshot(),before);mark('db'+level+'-destination-revision-pin-duplicate-and-cold',{rolledBack:true});
}
const failures=[];
function testGame(level){
 const before=snapshot();
 try{edge(level);}catch(e){failures.push('edge-'+level);mark('edge-failed-'+level,{error:String(e.message).slice(0,550)});}
 same(before,snapshot());
 if(level===78) {
   const tests=spawnSync(cli,['test','db','--local'],{encoding:'utf8',timeout:210000,maxBuffer:16e6});
   const log=[tests.stdout,tests.stderr].join('\n');
   const summary=log.split('\n').filter(x=>/Files=|Result:|All tests successful|Failed [0-9]|^Failed test|^.*\.sql .*\. (?:ok|Failed)/.test(x));
   console.log(log.slice(-2700));
   const pass=tests.status===0 && /Result: PASS/.test(log);
   if(!pass)failures.push('pgTAP');
   mark('db78-pgTAP',{pass,exit:tests.status,summary});
   same(before,snapshot());
 }
}
try {
 assert.equal(run('docker',['context','show']),'default');
 assert.equal(run(cli,['--version']),EXPECTED_CLI_VERSION);
 const info=JSON.parse(run('docker',['inspect',db]))[0];
 assert.equal(info.State.Health.Status,'healthy');
 assert.ok([EXPECTED_IMAGE,'ghcr.io/supabase/postgres:17.6.1.158'].includes(info.Config.Image));
 const digests=JSON.parse(run('docker',['image','inspect',info.Image]))[0].RepoDigests;
 assert.ok(digests.includes(info.Config.Image.split(':')[0]+'@'+EXPECTED_IMAGE_ID));
 mark('local-guards',{image:info.Config.Image,digest:EXPECTED_IMAGE_ID,cli:EXPECTED_CLI_VERSION});
 const first=check(77);testGame(77);
 reject('no-early-revert',revert.content,'S5_LOST_LINK_PROPOSAL_EXPECTED_DB78');
 reject('no-drifted-apply',apply.content.replace(original,'0'.repeat(64)),'S5_LOST_LINK_PROPOSAL_APPLY_REQUIRES_EXACT_ORIGINAL');
 inject(apply,'candidate_definition');
 stage(apply);const live=check(78,first,first);testGame(78);
 reject('no-repeat-apply',apply.content,'S5_LOST_LINK_PROPOSAL_EXPECTED_DB77');
 reject('no-drifted-revert',revert.content.replace(optimized,'0'.repeat(64)),'S5_LOST_LINK_PROPOSAL_ROLLBACK_REQUIRES_EXACT_CANDIDATE');
 inject(revert,'original_definition');
 stage(revert);check(79,first,live);testGame(79);
 reject('no-repeat-revert',revert.content,'S5_LOST_LINK_PROPOSAL_EXPECTED_DB78');
 assert.deepEqual(failures,[]);
 report.status='passed';mark('complete');
} catch(e){report.status='failed';mark('failure',{reason:String(e.message).slice(0,320)});throw e;}
