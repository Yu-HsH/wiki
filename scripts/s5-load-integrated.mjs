// Install and reverse the review scripts only in the local, isolated CI stack.
// Keep the existing migration history. Real releases require a separate review.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {EXPECTED_IMAGE_ID,TARGET_PROJECT_ID} from './supabase-runtime-common.mjs';

const action=process.argv[2],cell=process.env.LOAD_CELL;
assert.ok(['install','restore'].includes(action));
assert.deepEqual(process.argv.slice(2),[action,'--local-only']);
assert.equal(process.env.S5_INTEGRATED,'1');
assert.equal(process.env.GITHUB_REPOSITORY,'Yu-HsH/wiki');
assert.equal(process.env.GITHUB_EVENT_NAME,'push');
assert.equal(process.env.GITHUB_REF,'refs/heads/investigate/s5-db78-load-20261211');
assert.equal(process.env.GITHUB_ACTIONS,'true');
assert.equal(process.env.LOAD_DB,'78');
assert.ok(/^[ABCDEFGHJKLMP]$/.test(cell));
for(const e of ['SUPABASE_ACCESS_TOKEN','SUPABASE_DB_PASSWORD','DATABASE_URL','PGHOST','DOCKER_HOST','DOCKER_CONTEXT'])assert.ok(!process.env[e],e);
assert.ok(!fs.existsSync('supabase/.temp/project-ref'));
const dir='test-results/s5-load-stack',file=dir+'/integration.json';
const proof=JSON.parse(fs.readFileSync(dir+'/proof.json'));
assert.equal(proof.commit,process.env.GITHUB_SHA);
assert.equal(proof.version,78);
assert.equal(proof.imageDigest,EXPECTED_IMAGE_ID);
const digest=s=>createHash('sha256').update(s).digest('hex');
const docker=(args,input)=>execFileSync('docker',args,{input,encoding:'utf8',timeout:45000,maxBuffer:4e6}).trim();
assert.equal(JSON.parse(docker(['context','inspect','--format','{{json .Endpoints.docker.Host}}'])),'unix:///var/run/docker.sock');
const db='supabase_db_'+TARGET_PROJECT_ID;
assert.equal(db,'supabase_db_wiki-packet13-r2-clean158');
const sql=input=>docker(['exec','-i','--user','postgres',db,'psql','-XwqAt','-h','/var/run/postgresql','-U','supabase_admin','-d','postgres','-v','ON_ERROR_STOP=1','-f','-'],input);
const guard=()=>{assert.equal(sql("SELECT inet_server_addr() IS NULL AND current_database()='postgres' AND current_user='supabase_admin' AND current_setting('server_version')='17.6';"),'t');
  assert.equal(digest(sql('SELECT version FROM supabase_migrations.schema_migrations ORDER BY version;')),proof.versionsSha256);};
guard();
const catalog=()=>JSON.parse(sql(`SELECT jsonb_object_agg(p.oid::text,jsonb_build_object(
   'name',p.proname,'meta',md5((to_jsonb(p)-'prosrc')::text),
   'body',encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex'),
   'owner',pg_get_userbyid(p.proowner),'acl',p.proacl::text,'definer',p.prosecdef,
   'client',has_function_privilege('anon',p.oid,'execute') OR has_function_privilege('authenticated',p.oid,'execute')
     OR has_function_privilege('service_role',p.oid,'execute')))
 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE p.prokind='f'
 AND n.nspname IN ('ink_product','ink_product_engine','ink_product_events','public');`));
const files=['01-state','02-trap','92-restore-trap','91-restore-state'];
const scripts=files.map(f=>fs.readFileSync('server-proposals/s5-integration-20261213/'+f+'.sql','utf8'));
const work=path.join(process.env.RUNNER_TEMP,'s5-guarded-function-catalog.json');
const original=path.join(process.env.RUNNER_TEMP,'s5-before-state.json');
const names={read_match_state_v1_grant:'d06bbc460ca67af5b692f33af6a2ebecbd254defa6765bad52890c8e3bff2b8c',
  ink_s5_phase1_auto_execute_v1:'dc03ac0b778787b1784e812dc91eeb4ad24faece4547128e877f4acc7069f044',
  ink_s5_phase2_trap_v1:'3685feedc61f2ea1e7e0d75619a1a7fd06688b42268d351478e578ab8c746855',
  s5_ci_first_trap_option_v1:'b2a8ece60f40a73e0108a71415818fa35bbb6bae3229c2312bfadb4ae7695043'};
const full=!['H','M'].includes(cell); // H and M alternate trap SQL over the new state reader.
const alter=which=>sql("BEGIN; SET LOCAL lock_timeout='2s'; SET LOCAL statement_timeout='10s'; SET LOCAL plpgsql.check_asserts=on;\n"+scripts[which]+"\nCOMMIT;");
function verify(before,level){
  const after=catalog(),changed=[];
  for(const [oid,fn] of Object.entries(before)){
    assert.ok(after[oid],fn.name);
    if(fn.body!==after[oid].body){
      assert.equal(after[oid].body,names[fn.name],fn.name);
      changed.push(fn.name);
    }
    assert.deepEqual({...after[oid],body:fn.body},fn);
  }
  assert.deepEqual(changed.sort(),Object.keys(names).slice(0,level===2?3:level).sort());
  const extra=Object.keys(after).filter(id=>!before[id]).map(id=>after[id]);
  assert.equal(extra.length,Number(level===2));
  if(extra.length){
    const [helper]=extra;
    assert.equal(helper.name,'s5_ci_first_trap_option_v1');
    assert.equal(helper.owner,'ink_product_owner');
    assert.ok(!helper.definer&&!helper.client&&!/\{=X|,=X/.test(helper.acl??''));
    assert.equal(helper.body,names[helper.name]);
  }
  return {count:Object.keys(after).length,changed,extra,identical:level===0};
}
// Apply only the byte-for-byte HTTP candidate from 3bab286. Do not install
// the advisory barriers or fault injections used in the short interleavings.
const roomTrial=!!process.env.S5_TOPOLOGY;
const restorePath=path.join(process.env.RUNNER_TEMP,'s5-multi-before.json');
const forcedFrame=process.env.S5_FORCED_FRAME==='1';
assert.ok(!process.env.S5_FORCED_FRAME||forcedFrame,'Explicit S5_FORCED_FRAME=1 required');
if(forcedFrame)assert.ok(cell==='C'&&full&&roomTrial,'Forced-frame trial requires the existing C room integration');
const forcedRestorePath=path.join(process.env.RUNNER_TEMP,'s5-forced-before.json');
async function switchTerminal(install){
  guard();
  assert.ok(cell==='C' && full && ['8x1','4x2','8x2','4x4'].includes(process.env.S5_TOPOLOGY));
  const {candidate}=await import('./s5-load-end-http.mjs');
  const refs=['ink_product.read_match_state_v1_grant(uuid,uuid)','public.get_group_items_product_state_before_followup(uuid,uuid,jsonb)'];
  const definitions=()=>refs.map(ref=>JSON.parse(sql("SELECT to_jsonb(pg_get_functiondef('"+ref+"'::regprocedure));")));
  const beforeDefs=install?definitions():JSON.parse(fs.readFileSync(restorePath,'utf8'));
  const afterDefs=candidate(...beforeDefs);
  assert.deepEqual(beforeDefs.map(digest),['d06bbc460ca67af5b692f33af6a2ebecbd254defa6765bad52890c8e3bff2b8c','5373eefe337d7e62e2728aed339f921e4e1b71213553cff02d8766d3d5c911fa']);
  assert.deepEqual(afterDefs.map(digest),['8abbd55b486879ea81f27d6695403fc59f21c83972b0c5bdae52414aed994979','2185dee26057dd577cc3e53d329f6da7ed1e9b4178251ded475bb1f986ff6e59']);
  assert.deepEqual(definitions(),install?beforeDefs:afterDefs);
  if(install)fs.writeFileSync(restorePath,JSON.stringify(beforeDefs),{mode:0o600,flag:'wx'});
  const old=catalog(),target=install?afterDefs:beforeDefs;
  sql("BEGIN; SET LOCAL lock_timeout='2s'; SET LOCAL statement_timeout='10s';\n"+target.join(';\n')+';\nCOMMIT;');
  assert.deepEqual(definitions(),target);
  const now=catalog(),changed=[];
  for(const [oid,x] of Object.entries(old))if(x.body!==now[oid].body){
    changed.push(x.name);assert.deepEqual({...now[oid],body:x.body},x);
  }
  assert.deepEqual(changed.sort(),['get_group_items_product_state_before_followup','read_match_state_v1_grant']);
  if(!install)fs.unlinkSync(restorePath);
  return {hashes:target.map(digest),changed,metadataPreserved:true};
}
// Optional frame-consistency candidate, installed after the terminal reader.
// Restore this exact previous reader before switchTerminal(false) checks its
// own original/candidate pair. No probe barrier or fixture mutation is installed.
function switchForcedFrame(install){
  guard();
  assert.ok(forcedFrame&&cell==='C'&&full&&roomTrial);
  const ref='ink_product.read_match_state_v1_grant(uuid,uuid)';
  const sourcePath='server-proposals/s5-integration-20261213/03-state-forced-frame.sql';
  const source=fs.readFileSync(sourcePath,'utf8'),sourceSha256=digest(source);
  assert.equal(sourceSha256,'a887b898c7c52c156f5f3a0eb16a43b3276c051e3ad6904d9bc39bb062c8d1db');
  const previousSha='8abbd55b486879ea81f27d6695403fc59f21c83972b0c5bdae52414aed994979';
  const candidateSha='0f229c06585779212620ab0fe9490e818a9f03e2eee92d23ff87a9e453c7365f';
  const definition=()=>JSON.parse(sql("SELECT to_jsonb(pg_get_functiondef('"+ref+"'::regprocedure));"));
  const oid=sql("SELECT '"+ref+"'::regprocedure::oid::text;");assert.match(oid,/^[0-9]+$/);
  const beforeDef=definition(),beforeCatalog=catalog();
  assert.equal(beforeCatalog[oid]?.name,'read_match_state_v1_grant');
  assert.equal(beforeCatalog[oid].body,digest(beforeDef));
  const stored=install?{version:1,commit:proof.commit,cell,ref,oid,sourcePath,sourceSha256,
    previousSha,candidateSha,definition:beforeDef,catalog:beforeCatalog}:
    JSON.parse(fs.readFileSync(forcedRestorePath,'utf8'));
  assert.deepEqual({version:stored.version,commit:stored.commit,cell:stored.cell,ref:stored.ref,oid:stored.oid,
    sourcePath:stored.sourcePath,sourceSha256:stored.sourceSha256,previousSha:stored.previousSha,candidateSha:stored.candidateSha},
    {version:1,commit:proof.commit,cell,ref,oid,sourcePath,sourceSha256,previousSha,candidateSha});
  assert.equal(digest(stored.definition),previousSha);
  assert.equal(stored.catalog[oid].body,previousSha);
  assert.equal(digest(beforeDef),install?previousSha:candidateSha);
  const expectedBefore=structuredClone(stored.catalog);
  expectedBefore[oid].body=install?previousSha:candidateSha;
  assert.deepEqual(beforeCatalog,expectedBefore,'Only the reviewed frame body may differ at restore entry');
  if(install)fs.writeFileSync(forcedRestorePath,JSON.stringify(stored),{mode:0o600,flag:'wx'});
  sql("BEGIN; SET LOCAL lock_timeout='2s'; SET LOCAL statement_timeout='10s'; SET LOCAL plpgsql.check_asserts=on; "+
    "SET LOCAL app.s5_latency_profile='local-only';\n"+(install?source:stored.definition+';')+'\nCOMMIT;');
  const afterDef=definition(),afterCatalog=catalog(),afterSha256=digest(afterDef);
  assert.equal(afterSha256,install?candidateSha:previousSha);
  if(!install)assert.equal(afterDef,stored.definition,'Byte-for-byte previous reader restoration');
  const expectedAfter=structuredClone(stored.catalog);expectedAfter[oid].body=afterSha256;
  assert.deepEqual(afterCatalog,expectedAfter,'All function OIDs, metadata and other bodies remain exact');
  const changed=Object.keys(beforeCatalog).filter(id=>beforeCatalog[id].body!==afterCatalog[id].body)
    .map(id=>({oid:id,name:beforeCatalog[id].name,beforeSha256:beforeCatalog[id].body,afterSha256:afterCatalog[id].body}));
  assert.deepEqual(changed.map(x=>x.name),['read_match_state_v1_grant']);
  const metadataHash=values=>digest(JSON.stringify(Object.fromEntries(Object.entries(values).map(([id,{body,...meta}])=>[id,meta]))));
  assert.equal(metadataHash(beforeCatalog),metadataHash(afterCatalog));
  if(!install)fs.unlinkSync(forcedRestorePath);
  return {enabled:true,signature:ref,oid,sourcePath,sourceSha256,
    beforeSha256:digest(beforeDef),afterSha256,changed,metadataPreserved:true,
    catalogCount:Object.keys(afterCatalog).length,catalogMetadataSha256:metadataHash(afterCatalog),
    beforeCatalogSha256:digest(JSON.stringify(beforeCatalog)),afterCatalogSha256:digest(JSON.stringify(afterCatalog)),
    previousDefinitionSha256:digest(stored.definition),restored:!install,byteRestore:!install};
}
const result=action==='install'?{commit:proof.commit,cell,full,hashes:Object.fromEntries(scripts.map((s,i)=>[files[i],digest(s)]))}:JSON.parse(fs.readFileSync(file));
const save=()=>fs.writeFileSync(file,JSON.stringify(result,null,2)+'\n');
if(cell==='P'){
  assert.equal(action,'install');
  const {roleTest}=await import('./s5-load-role-test.mjs');
  roleTest({db,sql,catalog,verify,guard,result,save,digest});
}else if(action==='install'){
  assert.equal(sql("SELECT count(*) FROM ink_product.rooms;"),'0');
  const before=catalog();assert.equal(Object.keys(before).length,285);
  fs.writeFileSync(work,JSON.stringify(before),{mode:0o600,flag:'wx'});
  if(cell==='L')fs.writeFileSync(original,sql("SELECT to_jsonb(pg_get_functiondef('ink_product.read_match_state_v1_grant(uuid,uuid)'::regprocedure));"),{mode:0o600,flag:'wx'});
  alter(0);result.state=verify(before,1);save();
  if(full){alter(1);result.integrated=verify(before,2);save();}
  if(roomTrial){result.terminal=await switchTerminal(true);save();}
  if(forcedFrame){result.forcedFrame=switchForcedFrame(true);save();}
  guard();
}else{
  assert.equal(result.commit,proof.commit);
  assert.equal(result.cell,cell);
  const before=JSON.parse(fs.readFileSync(work));
  if(forcedFrame){result.undoForcedFrame=switchForcedFrame(false);save();}
  else assert.ok(!result.forcedFrame?.enabled&&!fs.existsSync(forcedRestorePath),'Forced-frame restoration requires its original flag');
  if(roomTrial){result.undoTerminal=await switchTerminal(false);save();}
  result.afterTest=verify(before,full?2:1);save();
  if(full){alter(2);result.stateOnly=verify(before,1);save();}
  alter(3);result.restored=verify(before,0);guard();save();
  fs.unlinkSync(work);
  if(cell==='L')fs.unlinkSync(original);
}
console.log('Isolated DB78',cell,action,'OK');

