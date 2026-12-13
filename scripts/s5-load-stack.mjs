// Ephemeral setup for the exact push-only load workflow, never accept a remote target.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { itemRaceBrowserRuntime } from './item-race-review-runtime.mjs';
import { EXPECTED_IMAGE, EXPECTED_IMAGE_ID, TARGET_PROJECT_ID } from './supabase-runtime-common.mjs';

const level = Number(process.argv[3]);
assert.deepEqual(process.argv.slice(2), ['--local-only',String(level)]);
assert.ok([77,78].includes(level));
assert.equal(process.env.GITHUB_REPOSITORY,'Yu-HsH/wiki');
assert.equal(process.env.GITHUB_REF,'refs/heads/investigate/s5-db78-load-20261211');
assert.equal(process.env.GITHUB_EVENT_NAME,'push');
for(const env of ['SUPABASE_ACCESS_TOKEN','SUPABASE_DB_PASSWORD','DATABASE_URL','PGHOST','DOCKER_HOST','DOCKER_CONTEXT'])
  assert.ok(!process.env[env],env);
assert.ok(!fs.existsSync('supabase/.temp/project-ref'));
const sha = data => createHash('sha256').update(data).digest('hex');
const run = (file,args,input) => execFileSync(file,args,{input,encoding:'utf8',timeout:120000}).trim();
const docker = (...args) => run('docker',args);
assert.equal(docker('context','show'),'default');
assert.equal(JSON.parse(docker('context','inspect','--format','{{json .Endpoints.docker.Host}}')),'unix:///var/run/docker.sock');
const db = itemRaceBrowserRuntime(false).container;
const inspect = name => JSON.parse(docker('inspect',name))[0];
const before = inspect(db);
assert.ok([EXPECTED_IMAGE,'ghcr.io/supabase/postgres:17.6.1.158'].includes(before.Config.Image));
assert.ok(JSON.parse(docker('image','inspect',before.Image))[0].RepoDigests.includes(before.Config.Image.split(':')[0]+'@'+EXPECTED_IMAGE_ID));
const sql = input => run('docker',['exec','-i','--user','postgres',db,'psql','-XwqAt','-U','supabase_admin','-d','postgres','-v','ON_ERROR_STOP=1'],input);
assert.equal(sql("SELECT current_database()='postgres' AND inet_server_addr() IS NULL AND (SELECT count(*) FROM ink_product.rooms)=0;"),'t');
const check = version => {
  const history = sql('SELECT version FROM supabase_migrations.schema_migrations ORDER BY version;');
  assert.equal(sha(history),version===77?'b1389ed04e986a92cf23389d45c8d60b310b8ebca981735a47a3aca9221de642':'949489aefd53b986f83e0ad3196f10244f0a5295e1a886fa6de481842d0a0ac5');
  const definition = sql("SELECT encode(sha256(convert_to(pg_get_functiondef('ink_product_engine.ink_s5_lost_link_candidates_v1(ink_product_engine.ink_members_v1,timestamp with time zone)'::regprocedure),'UTF8')),'hex');");
  assert.equal(definition,version===77?'f804f02aa1c38567fb649ad1dcc70ebc4e49d607dd3547214084f51bbe2eed72':'c30ea545041f47125b68e4a29487d3172caaf8bd17ffd1b0165c95546f28c6d4');
  return {version,versionsSha256:sha(history),definition};
};
check(77);
if(level===78){
  const name = '20261210160548_s5_roulette_lost_link_v2.sql';
  const body = fs.readFileSync('server-proposals/s5-roulette-db78-20261210/hosted/'+name);
  assert.equal(sha(body),'2674730582e9e931ff5e2d0a3908fa5c51770fe7966a60072f32f82222ccdc9d');
  fs.writeFileSync('supabase/migrations/'+name,body,{flag:'wx'});
  run('node_modules/.bin/supabase',['migration','up','--local']);
}
const small = process.env.S5_BUFFER_TRIAL==='128';
if(small) {
  assert.equal(process.env.LOAD_CELL,'C');
  assert.equal(process.env.S5_INTEGRATED,'1');
  assert.equal(level,78);
}
const profile = {
  shared_buffers:small?'128MB':'224MB', effective_cache_size:'384MB', max_connections:'60',
  work_mem:'2184kB', maintenance_work_mem:'32MB', jit:'off', random_page_cost:'1.1',
  seq_page_cost:'1', default_statistics_target:'100', plan_cache_mode:'auto',
  autovacuum_analyze_scale_factor:'0.1', autovacuum_analyze_threshold:'50'
};
const realtime = docker('ps','--format','{{.Names}}').split('\n').filter(n=>
  ['supabase_realtime_'+TARGET_PROJECT_ID,'realtime-dev.supabase_realtime_'+TARGET_PROJECT_ID].includes(n));
assert.equal(realtime.length,1);
const services=['supabase_rest_'+TARGET_PROJECT_ID,...realtime];
sql(Object.entries(profile).map(([k,v])=>"ALTER SYSTEM SET "+k+" = '"+v+"';").join('\n'));
for(const role of ['authenticator','authenticated','service_role'])
  sql("ALTER ROLE "+role+" SET jit='off'; ALTER ROLE "+role+" SET work_mem='2184kB';");
async function restart(name){
  docker('restart','-t','10',name);
  for(let i=0;i<60;i++){
    const s=inspect(name).State;
    if(s.Running&&(!s.Health||s.Health.Status==='healthy'))return;
    await sleep(1000);
  }
  throw Error('Local restart failed: '+name);
}
await restart(db);
const restPool=process.env.S5_REST_POOL
  ? await (await import('./s5-load-rest-pool.mjs')).configureRestPool({docker,inspect,db,pool:Number(process.env.S5_REST_POOL)})
  : null;
for(const service of services)await restart(service);
docker('update','--cpus','2','--memory','536870912','--memory-swap','536870912',db);
const {Memory,MemorySwap,NanoCpus}=inspect(db).HostConfig;
assert.deepEqual([Memory,MemorySwap,NanoCpus],[536870912,536870912,2000000000]);
const actual=JSON.parse(sql("SELECT jsonb_object_agg(name,current_setting(name)) FROM pg_settings WHERE name IN ("+
  Object.keys(profile).map(k=>"'"+k+"'").join(',')+");"));
assert.deepEqual(actual,profile);
const proof={restPool,commit:run('git',['rev-parse','HEAD']),tree:run('git',['rev-parse','HEAD^{tree}']),
  frontend:run('git',['hash-object','components/group-items-jungle/GroupItemsJungle.jsx']),
  ...check(level),imageDigest:EXPECTED_IMAGE_ID,Memory,MemorySwap,NanoCpus,profile:actual};
assert.equal(proof.frontend,(process.env.LOAD_CELL==='K'||(process.env.S5_INTEGRATED==='1'&&process.env.LOAD_CELL!=='J'))?'89725060d76e9d2bb0d27add1343a5086bf6eba6':'55b5d6f6b6f9a19a1a29e44c65a2838d40332c3d');
fs.mkdirSync('test-results/s5-load-stack',{recursive:true});
fs.writeFileSync('test-results/s5-load-stack/proof.json',JSON.stringify(proof,null,2));
console.log(JSON.stringify(proof));
