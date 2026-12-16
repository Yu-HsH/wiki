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
const sqlHelperRefs = ['ink_s5_enabled_v1','ink_s5_phase1_enabled_v1','ink_s5_phase2_enabled_v1','ink_s5_phase3_enabled_v1']
  .map(name=>'ink_product_engine.'+name+'(uuid)');
const linkHelper='ink_product.s5_ci_has_course_exit_v1(uuid,text,text,text)';
const linkRefs=['ink_product.lock_verified_link(uuid,uuid,uuid,jsonb,jsonb)',
  'ink_product_engine.ink_s3_move_v1(uuid,text,text,uuid,bigint,timestamptz,uuid)'];
const catalogSql = `SELECT jsonb_object_agg(p.oid::text,jsonb_build_object('name',p.proname,
  'meta',md5((to_jsonb(p)-'prosrc')::text),'body',encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex'),
  'metaWithoutLanguage',md5((to_jsonb(p)-ARRAY['prosrc','prolang'])::text),'language',(SELECT lanname FROM pg_language WHERE oid=p.prolang),
  'owner',pg_get_userbyid(p.proowner),'acl',p.proacl::text,'definer',p.prosecdef,
  'client',has_function_privilege('anon',p.oid,'execute') OR has_function_privilege('authenticated',p.oid,'execute') OR has_function_privilege('service_role',p.oid,'execute')))
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE p.prokind='f'
  AND n.nspname IN ('ink_product','ink_product_engine','ink_product_events','public');`;

export async function rouletteSwitch({connection,Connection,report,save}) {
  const initialConnection=connection;
  const e=process.env;
  const rooms=!!e.S5_ROULETTE_ROOMS;
  const dual=e.S5_DUAL_ROOMS==='1';
  assert.ok(!e.S5_DUAL_ROOMS||dual,'S5_DUAL_ROOMS must be 1 when present');
  assert.ok(!(dual&&rooms),'Dual rooms and the previous roulette-room mode are separate');
  if(!dual)assert.ok(!e.S5_DUAL_ARM&&!e.S5_DUAL_SECONDS,'Dual arm/duration requires S5_DUAL_ROOMS=1');
  const roomMode=rooms||dual;
  const core=e.S5_DISPATCH_CORE==='1';
  const readonly=e.S5_ROULETTE_READONLY==='1';
  const sharedSql=e.S5_SHARED_SQL==='1';
  const targetedLink=e.S5_TARGETED_LINK==='1';
  assert.ok(!e.S5_DISPATCH_CORE||core);
  assert.ok(!e.S5_ROULETTE_READONLY||(readonly&&core));
  assert.ok(!e.S5_SHARED_SQL||(sharedSql&&readonly&&core));
  assert.ok(!e.S5_TARGETED_LINK||(targetedLink&&sharedSql&&readonly&&core));
  assert.deepEqual([e.GITHUB_ACTIONS,e.GITHUB_EVENT_NAME,e.GITHUB_REPOSITORY,e.GITHUB_REF,e.S5_INTEGRATED,e.LOAD_CELL,e.LOAD_DB],
    ['true','push','Yu-HsH/wiki','refs/heads/investigate/s5-db78-load-20261211','1',roomMode?'C':'F','78']);
  if(dual){
    assert.deepEqual(process.argv.slice(2),['--local-only','--load=C','--db=78']);
    assert.equal(core,true);
    assert.ok(['shared',...(readonly?['readonly']:[]),...(sharedSql?['shared_sql','readonly_sql']:[]),...(targetedLink?['readonly_sql_link']:[])].includes(e.S5_DUAL_ARM));
    assert.ok(['8x2','4x4'].includes(e.S5_TOPOLOGY));
    assert.ok(['4','6'].includes(e.S5_REST_POOL));
    assert.ok(['60','1200'].includes(e.S5_DUAL_SECONDS||'1200'));
    for(const name of ['S5_WAIT_ROOMS','S5_ROOMS_HTTP','S5_ROULETTE_ROOMS','S5_PAIRED_INK','S5_ROOM_REUSE',
      'S5_ROULETTE_LIGHT'])assert.ok(!e[name],name+' is incompatible with dual rooms');
  }else if(rooms){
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
  assert.equal(Object.keys(original).length,roomMode?287:286,'DB78 with reviewed state/trap proposals and optional settings observer');
  if(roomMode){
    const probes=Object.values(original).filter(x=>x.name==='s5_ci_runtime_settings_v1');
    assert.equal(probes.length,1);assert.equal(probes[0].definer,false);
    assert.equal(await connection.exec("SELECT p.prorettype='jsonb'::regtype AND p.pronargs=0 AND p.provolatile='s' AND NOT p.prosecdef FROM pg_proc p WHERE p.oid='public.s5_ci_runtime_settings_v1()'::regprocedure;"),'t');
  }
  assert.equal(await connection.exec(`SELECT to_regprocedure(${q(helper)}) IS NULL;`),'t');
  assert.equal(await connection.exec(`SELECT to_regprocedure(${q(coreHelper)}) IS NULL;`),'t');
  assert.equal(await connection.exec(`SELECT to_regprocedure(${q(readonlyHelper)}) IS NULL;`),'t');
  if(targetedLink)assert.equal(await connection.exec(`SELECT to_regprocedure(${q(linkHelper)}) IS NULL;`),'t');
  const capturedRefs=[...refs,...(sharedSql?sqlHelperRefs:[]),...(targetedLink?linkRefs:[])];
  const definitions=[];
  // One psql stream cannot execute concurrently.
  for(let i=0;i<capturedRefs.length;i++) definitions[i]=JSON.parse(await connection.exec(`SELECT to_jsonb(pg_get_functiondef(${q(capturedRefs[i])}::regprocedure));`));
  const scripts=['01-single-pass','02-filter',...(core?['03-shared-dispatch']:[]),...(readonly?['04-readonly-candidates']:[]),...(sharedSql?['05-shared-sql-helpers']:[]),...(targetedLink?['06-targeted-link-membership']:[])].map(name=>fs.readFileSync('server-proposals/s5-roulette-light-20261215/'+name+'.sql','utf8'));
  report.switch={mode:dual?'dual-rooms':rooms?'roulette-rooms':'roulette',originalCount:Object.keys(original).length,sourceHashes:Object.fromEntries(capturedRefs.map((r,i)=>[r,hash(definitions[i])])),
    scriptHashes:scripts.map(hash),arms:[],restored:false};
  const ddl=sql=>connection.exec("BEGIN; SET LOCAL lock_timeout='2s'; SET LOCAL statement_timeout='10s';\n"+sql+'\n;\nCOMMIT;');
  async function restore() {
    if(connection.closed){
      assert.ok(Connection,'Need a new local observer after a failed psql statement');
      connection=new Connection('roulette-proposal-recovery');
    }
    await ddl(definitions.join(';\n')+`;\nDROP FUNCTION IF EXISTS ${helper};\nDROP FUNCTION IF EXISTS ${coreHelper};\nDROP FUNCTION IF EXISTS ${readonlyHelper};`+
      (targetedLink?`\nDROP FUNCTION IF EXISTS ${linkHelper};`:''));
    assert.deepEqual(await read(),original,'All function definitions and metadata must match the starting catalog');
  }
  async function select(arm,{deterministic=false,fault=null}={}) {
    assert.ok(['original','single','filter','combined',...(core?['shared']:[]),...(readonly?['readonly']:[]),...(sharedSql?['shared_sql','readonly_sql']:[]),...(targetedLink?['readonly_sql_link']:[])].includes(arm));
    if(dual){assert.equal(arm,e.S5_DUAL_ARM);assert.equal(deterministic,false);assert.equal(fault,null);}
    const usesCore=['shared','readonly','shared_sql','readonly_sql','readonly_sql_link'].includes(arm);
    const usesReadonly=['readonly','readonly_sql','readonly_sql_link'].includes(arm);
    const usesSharedSql=['shared_sql','readonly_sql','readonly_sql_link'].includes(arm);
    const usesLink=arm==='readonly_sql_link';
    await restore();
    if(['single','combined'].includes(arm)||usesCore)await ddl(scripts[0]);
    if(arm==='filter'||arm==='combined')await ddl(scripts[1]);
    if(usesCore)await ddl(scripts[2]);
    if(usesReadonly)await ddl(scripts[3]);
    if(usesSharedSql)await ddl(scripts[4]);
    if(usesLink)await ddl(scripts[5]);
    const beforeProbe=await read();
    for(const [oid,b] of Object.entries(original)){
      const a=beforeProbe[oid];assert.ok(a);
      const converted=usesSharedSql&&sqlHelperRefs.includes('ink_product_engine.'+b.name+'(uuid)');
      if(converted){
        assert.notEqual(a.language,b.language,'SQL helper language must change');
        assert.equal(a.metaWithoutLanguage,b.metaWithoutLanguage,'Only language/body may change');
        assert.deepEqual({...a,body:b.body,meta:b.meta,language:b.language},b,'All other helper metadata is immutable');
      }else assert.deepEqual({...a,body:b.body},b,'Function metadata is immutable');
      if(a.body!==b.body)assert.ok(['ink_s5_apply_v1_grant','ink_s5_phase1_auto_candidates_v1',...(usesCore?['ink_s4_dispatch_v1_grant','ink_s5_phase1_auto_dispatch_v1']:[]),...(converted?[b.name]:[]),...(usesLink?['lock_verified_link','ink_s3_move_v1']:[])].includes(b.name));
    }
    const extras=Object.keys(beforeProbe).filter(k=>!original[k]).map(k=>beforeProbe[k]);
    assert.equal(extras.length,Number(['single','combined'].includes(arm)||usesCore)+Number(usesCore)+Number(usesReadonly)+Number(usesLink));
    for(const x of extras)assert.ok(['s5_ci_roulette_apply_once_v1',...(usesCore?['s5_ci_dispatch_core_v1']:[]),...(usesReadonly?['s5_ci_auto_readonly_v1']:[]),...(usesLink?['s5_ci_has_course_exit_v1']:[])].includes(x.name) && x.owner==='ink_product_owner' && !x.definer && !x.client && x.acl==='{ink_product_owner=X/ink_product_owner}');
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
