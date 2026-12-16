// Exact DB78 release package rehearsal. Every mutating entry point is restricted
// to the unlinked local CI container. The exported verifier is read-only.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {TARGET_PROJECT_ID} from './supabase-runtime-common.mjs';

const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
export const RELEASE_MANIFEST='server-proposals/s5-memory-latency-release-20261216/manifest.json';
const DB='supabase_db_'+TARGET_PROJECT_ID;
const PACKAGE_DIR=path.dirname(path.join(ROOT,RELEASE_MANIFEST));
const sha=s=>createHash('sha256').update(s).digest('hex');
const q=s=>"'"+String(s).replaceAll("'","''")+"'";
const stable=x=>Array.isArray(x)?'['+x.map(stable).join(',')+']':x&&typeof x==='object'
  ?'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+stable(x[k])).join(',')+'}':JSON.stringify(x);
const run=(file,args,input)=>execFileSync(file,args,{cwd:ROOT,input,encoding:'utf8',timeout:45000,maxBuffer:12e6}).trim();
const docker=(args,input)=>run('docker',args,input);
const pgArgs=(container,user='supabase_admin')=>['exec','-i','--user','postgres',container,'psql','-XwqAt','-h','/var/run/postgresql','-U',user,'-d','postgres','-v','ON_ERROR_STOP=1','-f','-'];
const sql=(container,text,user)=>docker(pgArgs(container,user),text);

export function loadReleasePackage(){
  if(process.env.S5_RELEASE_PACKAGE_MANIFEST)assert.equal(process.env.S5_RELEASE_PACKAGE_MANIFEST,RELEASE_MANIFEST);
  const raw=fs.readFileSync(path.join(ROOT,RELEASE_MANIFEST));
  const manifest=JSON.parse(raw);
  assert.equal(manifest.version,1);assert.equal(manifest.packageId,'s5-memory-latency-release-v1');
  const {packageSha256,...payload}=manifest;
  assert.match(packageSha256,/^[0-9a-f]{64}$/);
  assert.equal(sha(stable(payload)),packageSha256,'Release manifest content identity');
  assert.equal(manifest.functions.length,12);assert.equal(manifest.helpers.length,4);assert.equal(manifest.dependencies.length,45);
  assert.deepEqual(Object.keys(manifest.history).sort(),['baseline','installed','restored']);
  for(const [state,h] of Object.entries(manifest.history)){
    assert.deepEqual(h.versions,[...h.versions].sort());
    assert.equal(new Set(h.versions).size,h.versions.length);
    assert.equal(h.count,h.versions.length);assert.equal(h.last,h.versions.at(-1));assert.equal(h.sha256,sha(h.versions.join('\n')));
    assert.equal(h.count,{baseline:78,installed:79,restored:80}[state]);
  }
  const sources={};
  for(const [name,artifact] of Object.entries(manifest.artifacts)){
    assert.ok(!path.isAbsolute(artifact.path)&&!artifact.path.split('/').includes('..'));
    const bytes=fs.readFileSync(path.join(PACKAGE_DIR,artifact.path));
    assert.equal(bytes.length,artifact.bytes,name+' bytes');assert.equal(sha(bytes),artifact.sha256,name+' SHA256');
    sources[name]=bytes.toString('utf8');
  }
  assert.equal(sha(fs.readFileSync(path.join(PACKAGE_DIR,'source-baseline.json'))),manifest.baselineSourceSha256);
  for(const source of manifest.sourceFiles)assert.equal(sha(fs.readFileSync(path.join(ROOT,source.path))),source.sha256,source.path);
  return {manifest,sources,manifestSha256:sha(raw)};
}

function localGuard(container){
  assert.equal(container,DB);assert.equal(DB,'supabase_db_wiki-packet13-r2-clean158');
  assert.equal(process.env.GITHUB_REPOSITORY,'Yu-HsH/wiki');
  assert.equal(process.env.GITHUB_REF,'refs/heads/investigate/s5-db78-load-20261211');
  assert.equal(process.env.GITHUB_EVENT_NAME,'push');assert.equal(process.env.GITHUB_ACTIONS,'true');
  for(const name of ['SUPABASE_ACCESS_TOKEN','SUPABASE_DB_PASSWORD','DATABASE_URL','PGHOST','DOCKER_HOST','DOCKER_CONTEXT'])assert.ok(!process.env[name],name+' must be absent');
  assert.ok(!fs.existsSync(path.join(ROOT,'supabase/.temp/project-ref')),'Unlinked local project required');
  assert.equal(docker(['context','show']),'default');
  assert.equal(JSON.parse(docker(['context','inspect','--format','{{json .Endpoints.docker.Host}}'])),'unix:///var/run/docker.sock');
}

function expectedFor(manifest,state){
  const expected=new Map(manifest.dependencies.map(x=>[x.signature,x]));
  for(const x of manifest.functions)expected.set(x.signature,state==='installed'?x.after:x.before);
  if(state==='installed')for(const x of manifest.helpers)expected.set(x.signature,x);
  return expected;
}

function triggerQuery(manifest){
  return `(SELECT coalesce(jsonb_agg(jsonb_build_object('schema',n.nspname,'table',c.relname,'name',t.tgname,
    'enabled',t.tgenabled,'definition',pg_get_triggerdef(t.oid)) ORDER BY n.nspname,c.relname,t.tgname),'[]'::jsonb)
    FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE NOT t.tgisinternal AND n.nspname='ink_product_engine' AND c.relname=ANY(ARRAY[${manifest.triggerTables.map(q).join(',')}]::text[]))`;
}

function verifyState(container,state,pkg){
  const {manifest,sources,manifestSha256}=pkg;
  assert.ok(['baseline','installed','restored'].includes(state));
  const expected=expectedFor(manifest,state);
  const helperNames=manifest.helpers.map(x=>x.signature.split('(')[0].split('.')[1]);
  const actual=JSON.parse(sql(container,`BEGIN READ ONLY; SET LOCAL search_path='';
    SELECT jsonb_build_object(
      'local',inet_server_addr() IS NULL,'database',current_database(),'version',current_setting('server_version_num'),
      'planCacheMode',current_setting('plan_cache_mode'),
      'history',(SELECT jsonb_agg(version ORDER BY version) FROM supabase_migrations.schema_migrations),
      'functions',(SELECT jsonb_agg(jsonb_build_object('signature',s.sig,'sha256',
        encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex'),'contract',${sources.contractQuery.trim()}) ORDER BY s.sig)
        FROM unnest(ARRAY[${[...expected.keys()].map(q).join(',')}]::text[]) s(sig)
        LEFT JOIN pg_proc p ON p.oid=to_regprocedure(s.sig) LEFT JOIN pg_language l ON l.oid=p.prolang),
      'helpers',(SELECT coalesce(jsonb_agg(p.proname ORDER BY p.proname),'[]'::jsonb) FROM pg_proc p
        WHERE p.pronamespace='ink_product_engine'::regnamespace AND p.proname=ANY(ARRAY[${helperNames.map(q).join(',')}]::text[])),
      'ownerMemberships',(SELECT coalesce(jsonb_agg(jsonb_build_object('role',pg_get_userbyid(roleid),
        'member',pg_get_userbyid(member),'grantor',pg_get_userbyid(grantor),'admin',admin_option,'inherit',inherit_option,'set',set_option)
        ORDER BY roleid,member,grantor),'[]'::jsonb) FROM pg_auth_members
        WHERE roleid='ink_product_owner'::regrole AND member='postgres'::regrole),
      'capabilities',jsonb_build_object('postgresSuper',(SELECT rolsuper FROM pg_roles WHERE rolname='postgres'),
        'ownerSuper',(SELECT rolsuper FROM pg_roles WHERE rolname='ink_product_owner'),
        'ownerLogin',(SELECT rolcanlogin FROM pg_roles WHERE rolname='ink_product_owner'),
        'ownerBypassRls',(SELECT rolbypassrls FROM pg_roles WHERE rolname='ink_product_owner'),
        'inherit',pg_has_role('postgres','ink_product_owner','USAGE'),'set',pg_has_role('postgres','ink_product_owner','SET'),
        'createProduct',has_schema_privilege('postgres','ink_product','CREATE'),'createEngine',has_schema_privilege('postgres','ink_product_engine','CREATE'),
        'ownerPublicUsage',has_schema_privilege('ink_product_owner','public','USAGE'),
        'ownerPublicCreate',has_schema_privilege('ink_product_owner','public','CREATE'),
        'postgresPublicCreateGrant',has_schema_privilege('postgres','public','CREATE WITH GRANT OPTION')),
      'triggers',${triggerQuery(manifest)});
    ROLLBACK;`));
  assert.equal(actual.local,true);assert.equal(actual.database,'postgres');assert.equal(actual.version,'170006');assert.equal(actual.planCacheMode,'auto');
  assert.deepEqual(actual.history,manifest.history[state].versions,'Exact cumulative migration history '+state);
  assert.deepEqual(actual.ownerMemberships,manifest.ownerMemberships,'Owner capability memberships unchanged');
  assert.deepEqual(actual.capabilities,{postgresSuper:false,ownerSuper:false,ownerLogin:false,ownerBypassRls:false,inherit:false,set:false,createProduct:false,createEngine:false,
    ownerPublicUsage:true,ownerPublicCreate:false,postgresPublicCreateGrant:true});
  assert.deepEqual(actual.triggers,manifest.triggers,'Reviewed trigger definitions');
  assert.deepEqual(actual.helpers,state==='installed'?[...helperNames].sort():[],'Exact helper names/count');
  assert.equal(actual.functions.length,expected.size);
  for(const x of actual.functions){
    assert.ok(expected.has(x.signature),x.signature);
    const e=expected.get(x.signature);
    assert.equal(x.sha256,e.sha256,x.signature+' body');assert.deepEqual(x.contract,e.contract,x.signature+' metadata/ACL');
  }
  return {version:1,packageSha256:manifest.packageSha256,manifestSha256,state,
    baselineHistorySha256:manifest.history.baseline.sha256,migrationCount:actual.history.length,lastMigration:actual.history.at(-1),
    verifiedFunctionCount:manifest.functions.length+(state==='installed'?manifest.helpers.length:0),
    verifiedDependencyCount:manifest.dependencies.length,metadataVerified:true};
}

export function assertInstalledReleasePackage(container){
  localGuard(container);
  return verifyState(container,'installed',loadReleasePackage());
}

function fingerprint(container){
  return JSON.parse(sql(container,`BEGIN READ ONLY; SET LOCAL search_path='';
    SELECT jsonb_build_object(
      'functions',(SELECT jsonb_object_agg(p.oid::text,jsonb_build_object('name',p.proname,
        'signature',p.oid::regprocedure::text,'meta',to_jsonb(p)-'prosrc',
        'body',encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex')))
        FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE p.prokind='f' AND n.nspname IN ('public','ink_product','ink_product_engine','ink_product_events')),
      'memberships',(SELECT jsonb_agg(to_jsonb(m) ORDER BY m.oid) FROM pg_auth_members m),
      'schemas',(SELECT jsonb_agg(to_jsonb(n) ORDER BY n.oid) FROM pg_namespace n
        WHERE nspname IN ('public','ink_product','ink_product_engine','ink_product_events')),
      'roles',(SELECT jsonb_agg(to_jsonb(r) ORDER BY r.oid) FROM pg_roles r),
      'history',(SELECT encode(sha256(convert_to(jsonb_agg(to_jsonb(h) ORDER BY version)::text,'UTF8')),'hex')
        FROM supabase_migrations.schema_migrations h));
    ROLLBACK;`));
}

function compareApplied(before,after,manifest){
  const changedNames=new Set(manifest.functions.map(x=>x.signature.split('(')[0].split('.')[1]));
  const policyNames=new Set(manifest.functions.filter(x=>x.before.contract.language!==x.after.contract.language)
    .map(x=>x.signature.split('(')[0].split('.')[1]));
  for(const [oid,a] of Object.entries(before.functions)){
    const b=structuredClone(after.functions[oid]);assert.ok(b,a.name);
    if(changedNames.has(a.name))b.body=a.body;
    if(policyNames.has(a.name))b.meta.prolang=a.meta.prolang;
    assert.deepEqual(b,a,'Only selected body/language changes '+a.name);
  }
  const extras=Object.entries(after.functions).filter(([id])=>!before.functions[id]).map(([,v])=>v.name).sort();
  assert.deepEqual(extras,manifest.helpers.map(x=>x.signature.split('(')[0].split('.')[1]).sort());
  for(const k of ['memberships','schemas','roles'])assert.deepEqual(after[k],before[k],k+' unchanged');
}

function verifyWorkspaceMigrations(versions){
  const dir=path.join(ROOT,'supabase/migrations');
  const found=fs.readdirSync(dir).filter(x=>/^\d{14}_.+\.sql$/.test(x)).map(x=>x.slice(0,14)).sort();
  assert.deepEqual(found,versions,'Only the expected migration files may be pending');
}

function cliMigration(pkg,which,report){
  const artifact=pkg.manifest.artifacts[which];
  const name=path.basename(artifact.path),target=path.join(ROOT,'supabase/migrations',name);
  assert.equal(name.slice(0,14),pkg.manifest.history[which==='forward'?'installed':'restored'].last);
  fs.writeFileSync(target,pkg.sources[which],{flag:'wx'});
  const r=spawnSync(path.join(ROOT,'node_modules/.bin/supabase'),['migration','up','--local'],
    {cwd:ROOT,encoding:'utf8',timeout:180000,maxBuffer:12e6});
  const logfile=path.join(ROOT,'test-results/s5-release-package',which+'-migration.log');
  fs.writeFileSync(logfile,(r.stdout??'')+'\n'+(r.stderr??''));
  report.cli={command:['supabase','migration','up','--local'],migration:name,status:r.status,log:path.relative(ROOT,logfile)};
  assert.equal(r.status,0,'Local CLI migration '+which+'; see '+report.cli.log);
}

async function main(){
  const action=process.argv[2];assert.ok(['apply','verify','restore'].includes(action));
  assert.deepEqual(process.argv.slice(2),[action,'--local-only']);localGuard(DB);
  const pkg=loadReleasePackage();
  if(action==='verify'){
    const proof=verifyState(DB,'installed',pkg);
    const dir=path.join(ROOT,'test-results/s5-release-package');fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'installed-proof.json'),JSON.stringify(proof,null,2)+'\n');
    console.log(JSON.stringify(proof));return;
  }
  assert.ok(process.env.RUNNER_TEMP&&path.isAbsolute(process.env.RUNNER_TEMP));
  const beforePath=path.join(process.env.RUNNER_TEMP,'s5-release-package-before.json');
  const dir=path.join(ROOT,'test-results/s5-release-package');fs.mkdirSync(dir,{recursive:true});
  const reportPath=path.join(dir,action+'.json');
  const report={version:1,action,commit:process.env.GITHUB_SHA,packageSha256:pkg.manifest.packageSha256,
    manifestSha256:pkg.manifestSha256,status:'running',guards:[]};
  const save=()=>fs.writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n');save();
  const state=action==='apply'?'baseline':'installed';
  const which=action==='apply'?'forward':'reverse';
  const source=pkg.sources[which];
  const txn=(text,tail='')=>"BEGIN; SET LOCAL lock_timeout='2s'; SET LOCAL statement_timeout='30s';\n"+text+'\n'+tail+'\nCOMMIT;\n';
  const negative=(tag,input,expected)=>{
    const before=fingerprint(DB);
    const r=spawnSync('docker',pgArgs(DB,'postgres'),{input,encoding:'utf8',timeout:45000,maxBuffer:12e6});
    assert.deepEqual(fingerprint(DB),before,tag+' exact transaction rollback');
    const matched=expected.test(r.stderr??'');
    report.guards.push({name:tag,passed:r.status===3&&matched,exitStatus:r.status,expectedErrorMatched:matched,
      error:(r.stderr??'').split('\n').find(line=>/ERROR:|FATAL:/.test(line))?.slice(0,300)??null,
      catalogRolesSchemasHistoryUnchanged:true});save();
    assert.equal(r.status,3,tag+' must fail in psql');assert.match(r.stderr,expected,tag+' expected rejection');
  };
  try{
    report.before=verifyState(DB,state,pkg);verifyWorkspaceMigrations(pkg.manifest.history[state].versions);save();
    let original;
    if(action==='apply'){
      original=fingerprint(DB);
      fs.writeFileSync(beforePath,JSON.stringify({version:1,manifestSha256:pkg.manifestSha256,original}),{flag:'wx',mode:0o600});
    }else{
      const stored=JSON.parse(fs.readFileSync(beforePath,'utf8'));
      assert.equal(stored.version,1);assert.equal(stored.manifestSha256,pkg.manifestSha256);original=stored.original;
      compareApplied(original,fingerprint(DB),pkg.manifest);
    }
    assert.ok(!process.env.S5_PACKAGE_NEGATIVE_PROBES||process.env.S5_PACKAGE_NEGATIVE_PROBES==='1');
    if(process.env.S5_PACKAGE_NEGATIVE_PROBES==='1'){
      const publicAnchor='  -- S5_RELEASE_PUBLIC_CREATE_READY: local rehearsal fault-injection anchor only.';
      assert.equal(source.split(publicAnchor).length,2);
      negative(action+'-public-create',txn(source.replace(publicAnchor,"  RAISE EXCEPTION 'S5_PACKAGE_REHEARSAL_PUBLIC_CREATE_ABORT';\n"+publicAnchor)),/S5_PACKAGE_REHEARSAL_PUBLIC_CREATE_ABORT/);
      const anchor='  -- S5_RELEASE_OWNER_RESET: local rehearsal fault-injection anchor only.';
      assert.equal(source.split(anchor).length,2);
      negative(action+'-owner-stage',txn(source.replace(anchor,"  RAISE EXCEPTION 'S5_PACKAGE_REHEARSAL_OWNER_ABORT';\n"+anchor)),/S5_PACKAGE_REHEARSAL_OWNER_ABORT/);
      negative(action+'-before-commit',txn(source,"DO $abort$ BEGIN RAISE EXCEPTION 'S5_PACKAGE_REHEARSAL_COMMIT_ABORT'; END $abort$;"),/S5_PACKAGE_REHEARSAL_COMMIT_ABORT/);
    }
    const cliReport={};
    try{cliMigration(pkg,which,cliReport);}finally{report.cli=cliReport.cli;save();}
    report.after=verifyState(DB,action==='apply'?'installed':'restored',pkg);
    const after=fingerprint(DB);
    if(action==='apply')compareApplied(original,after,pkg.manifest);
    else for(const k of ['functions','memberships','schemas','roles'])assert.deepEqual(after[k],original[k],'Restore exact '+k);
    report.catalogAndPrivilegesVerified=true;
    report.originalFunctionCount=Object.keys(original.functions).length;
    report.finalFunctionCount=Object.keys(after.functions).length;
    report.finalCatalogSha256=sha(stable(after.functions));
    if(process.env.S5_PACKAGE_NEGATIVE_PROBES==='1')negative(action+'-repeat',txn(source),/S5_RELEASE_HISTORY_MISMATCH/);
    report.status='passed';save();
    console.log(JSON.stringify({action,status:report.status,...report.after,guards:report.guards.map(x=>x.name)}));
  }catch(error){report.status='failed';report.error=String(error?.stack??error).slice(0,10000);save();throw error;}
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))await main();
