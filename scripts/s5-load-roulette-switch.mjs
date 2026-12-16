// Local CI-only proposal switching. Original definitions and all metadata are restored.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';

const q = v => "'"+String(v).replaceAll("'","''")+"'";
const hash = s => createHash('sha256').update(s).digest('hex');
const refs = [
  'ink_product_engine.ink_s5_apply_v1_grant(ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid)',
  'ink_product_engine.ink_s5_phase1_auto_candidates_v1(ink_product_engine.ink_members_v1,uuid,integer,text[],timestamptz)',
  'ink_product_engine.ink_s5_phase1_auto_execute_v1(ink_product_engine.ink_members_v1,text,uuid,uuid,integer,timestamptz)',
  'ink_product_engine.ink_s4_dispatch_v1_grant(uuid,uuid,jsonb,text,uuid,text,jsonb)',
  'ink_product_engine.ink_s5_phase1_auto_dispatch_v1(timestamptz,uuid,uuid,jsonb,text,uuid,text,jsonb)',
];
const helper = 'ink_product_engine.s5_ci_roulette_apply_once_v1(uuid,ink_product_engine.ink_members_v1,jsonb,timestamptz,uuid,text)';
const coreHelper = 'ink_product_engine.s5_ci_dispatch_core_v1(boolean,timestamptz,uuid,uuid,jsonb,text,uuid,text,jsonb)';
const readonlyHelper = 'ink_product_engine.s5_ci_auto_readonly_v1(ink_product_engine.ink_members_v1,uuid,integer,text[],timestamptz)';
const catalogSql = `SELECT jsonb_object_agg(p.oid::text,jsonb_build_object('name',p.proname,
  'meta',md5((to_jsonb(p)-'prosrc')::text),'body',encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex'),
  'owner',pg_get_userbyid(p.proowner),'acl',p.proacl::text,'definer',p.prosecdef,
  'client',has_function_privilege('anon',p.oid,'execute') OR has_function_privilege('authenticated',p.oid,'execute') OR has_function_privilege('service_role',p.oid,'execute')))
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE p.prokind='f'
  AND n.nspname IN ('ink_product','ink_product_engine','ink_product_events','public');`;

export async function rouletteSwitch({connection,Connection,report,save}) {
  const initialConnection=connection;
  const e=process.env;
  const rooms=!!e.S5_ROULETTE_ROOMS;
  const core=e.S5_DISPATCH_CORE==='1';
  const readonly=e.S5_ROULETTE_READONLY==='1';
  assert.ok(!e.S5_DISPATCH_CORE||core);
  assert.ok(!e.S5_ROULETTE_READONLY||(readonly&&core));
  assert.deepEqual([e.GITHUB_ACTIONS,e.GITHUB_EVENT_NAME,e.GITHUB_REPOSITORY,e.GITHUB_REF,e.S5_INTEGRATED,e.LOAD_CELL,e.LOAD_DB],
    ['true','push','Yu-HsH/wiki','refs/heads/investigate/s5-db78-load-20261211','1',rooms?'C':'F','78']);
  if(rooms){
    assert.ok((readonly?['shared','readonly']:core?['single','combined','shared']:['original','single','combined']).includes(e.S5_ROULETTE_ROOMS));
    assert.equal(e.S5_TOPOLOGY,'4x2');assert.equal(e.S5_WAIT_ROOMS,'1');
    assert.ok(['4','6'].includes(e.S5_REST_POOL));assert.ok(!e.S5_ROULETTE_LIGHT);
  }else{
    assert.ok(['parity','memory','http'].includes(e.S5_ROULETTE_LIGHT));assert.ok(!e.S5_TOPOLOGY);
  }
  assert.ok(!e.S5_PATH_MEMORY && !e.S5_DEADLINE_FIRST);
  assert.equal(JSON.parse(await connection.exec(`SELECT to_jsonb(inet_server_addr() IS NULL AND current_database()='postgres'
    AND current_setting('server_version')='17.6' AND current_setting('app.s5_latency_profile')='local-only'
    AND (SELECT count(*) FROM supabase_migrations.schema_migrations)=78);`)),true);
  const read=async()=>JSON.parse(await connection.exec(catalogSql));
  const original=await read();
  assert.equal(Object.keys(original).length,rooms?287:286,'DB78 with reviewed state/trap proposals and optional settings observer');
  if(rooms){
    const probes=Object.values(original).filter(x=>x.name==='s5_ci_runtime_settings_v1');
    assert.equal(probes.length,1);assert.equal(probes[0].definer,false);
    assert.equal(await connection.exec("SELECT p.prorettype='jsonb'::regtype AND p.pronargs=0 AND p.provolatile='s' AND NOT p.prosecdef FROM pg_proc p WHERE p.oid='public.s5_ci_runtime_settings_v1()'::regprocedure;"),'t');
  }
  assert.equal(await connection.exec(`SELECT to_regprocedure(${q(helper)}) IS NULL;`),'t');
  assert.equal(await connection.exec(`SELECT to_regprocedure(${q(coreHelper)}) IS NULL;`),'t');
  assert.equal(await connection.exec(`SELECT to_regprocedure(${q(readonlyHelper)}) IS NULL;`),'t');
  const definitions=[];
  // One psql stream cannot execute concurrently.
  for(let i=0;i<refs.length;i++) definitions[i]=JSON.parse(await connection.exec(`SELECT to_jsonb(pg_get_functiondef(${q(refs[i])}::regprocedure));`));
  const scripts=['01-single-pass','02-filter',...(core?['03-shared-dispatch']:[]),...(readonly?['04-readonly-candidates']:[])].map(name=>fs.readFileSync('server-proposals/s5-roulette-light-20261215/'+name+'.sql','utf8'));
  report.switch={originalCount:Object.keys(original).length,sourceHashes:Object.fromEntries(refs.map((r,i)=>[r,hash(definitions[i])])),
    scriptHashes:scripts.map(hash),arms:[],restored:false};
  const ddl=sql=>connection.exec("BEGIN; SET LOCAL lock_timeout='2s'; SET LOCAL statement_timeout='10s';\n"+sql+'\n;\nCOMMIT;');
  async function restore() {
    if(connection.closed){
      assert.ok(Connection,'Need a new local observer after a failed psql statement');
      connection=new Connection('roulette-proposal-recovery');
    }
    await ddl(definitions.join(';\n')+`;\nDROP FUNCTION IF EXISTS ${helper};\nDROP FUNCTION IF EXISTS ${coreHelper};\nDROP FUNCTION IF EXISTS ${readonlyHelper};`);
    assert.deepEqual(await read(),original,'All function definitions and metadata must match the starting catalog');
  }
  async function select(arm,{deterministic=false,fault=null}={}) {
    assert.ok(['original','single','filter','combined',...(core?['shared']:[]),...(readonly?['readonly']:[])].includes(arm));
    await restore();
    if(['single','combined','shared','readonly'].includes(arm))await ddl(scripts[0]);
    if(arm==='filter'||arm==='combined')await ddl(scripts[1]);
    if(['shared','readonly'].includes(arm))await ddl(scripts[2]);
    if(arm==='readonly')await ddl(scripts[3]);
    const beforeProbe=await read();
    for(const [oid,b] of Object.entries(original)){
      const a=beforeProbe[oid];assert.ok(a);
      assert.deepEqual({...a,body:b.body},b,'Function metadata is immutable');
      if(a.body!==b.body)assert.ok(['ink_s5_apply_v1_grant','ink_s5_phase1_auto_candidates_v1',...(['shared','readonly'].includes(arm)?['ink_s4_dispatch_v1_grant','ink_s5_phase1_auto_dispatch_v1']:[])].includes(b.name));
    }
    const extras=Object.keys(beforeProbe).filter(k=>!original[k]).map(k=>beforeProbe[k]);
    assert.equal(extras.length,Number(['single','combined','shared','readonly'].includes(arm))+Number(['shared','readonly'].includes(arm))+Number(arm==='readonly'));
    for(const x of extras)assert.ok(['s5_ci_roulette_apply_once_v1',...(['shared','readonly'].includes(arm)?['s5_ci_dispatch_core_v1']:[]),...(arm==='readonly'?['s5_ci_auto_readonly_v1']:[])].includes(x.name) && x.owner==='ink_product_owner' && !x.definer && !x.client && x.acl==='{ink_product_owner=X/ink_product_owner}');
    if(deterministic){
      assert.equal(e.S5_ROULETTE_LIGHT,'parity');
      let auto=definitions[2];
      for(const name of ['v_virtual_grant','request']){
        const needle=name+' uuid:=gen_random_uuid()';
        assert.equal(auto.split(needle).length,2);
        auto=auto.replace(needle,name+` uuid:=md5('s5-parity-${name}/'||p_parent::text||'/'||p_ordinal::text||'/'||p_item||'/'||coalesce(p_target::text,''))::uuid`);
      }
      await ddl(auto);
      report.switch.deterministicAutoHash=hash(auto);
    }
    if(fault){
      assert.ok(deterministic && ['empty-first','empty-second','unexpected-second'].includes(fault));
      if(fault==='unexpected-second'){
        let auto=JSON.parse(await connection.exec(`SELECT to_jsonb(pg_get_functiondef(${q(refs[2])}::regprocedure));`));
        const needle='BEGIN\r\n';assert.ok(auto.includes(needle));
        auto=auto.replace(needle,needle+" IF p_ordinal=2 THEN RAISE EXCEPTION USING ERRCODE='XX000',MESSAGE='S5_TEST_UNEXPECTED'; END IF;\r\n");
        await ddl(auto);
      }else{
        let candidates=JSON.parse(await connection.exec(`SELECT to_jsonb(pg_get_functiondef(${q(refs[1])}::regprocedure));`));
        const re=/\bBEGIN\r?\n/;assert.ok(re.test(candidates));
        candidates=candidates.replace(re,m=>m+` IF p_ordinal=${fault==='empty-first'?1:2} THEN RETURN '[]'::jsonb; END IF;\n`);
        await ddl(candidates);
      }
    }
    const current=await read();
    report.switch.arms.push({arm,deterministic,fault,hashes:Object.fromEntries(Object.entries(current).filter(([oid,a])=>!original[oid]||a.body!==original[oid].body).map(([,a])=>[a.name,a.body]))});
    save();
  }
  return {select,restore,close:async()=>{
    try{await restore();report.switch.restored=true;save();}
    finally{if(connection!==initialConnection)await connection.close();}
  }};
}
