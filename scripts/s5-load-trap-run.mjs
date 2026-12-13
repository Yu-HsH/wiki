// Isolated F follow-up. No remote path, migration, grant to a client or change to the checkout.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { trapProbePlan } from './s5-load-trap-review.mjs';
import { checkTrap } from './s5-load-trap-check.mjs';
import { functionStatsSnapshotSql, functionStatsDelta, functionStatsCanarySql } from './s5-roulette-profile-sql.mjs';

const q = v => "'"+String(v).replaceAll("'","''")+"'";
const names=['ink_s4_trap_choices_v1','ink_s5_phase1_auto_execute_v1','ink_s5_phase2_trap_v1'];
const first='s5_ci_first_trap_option_v1';
const catalogSql=`SELECT jsonb_object_agg(p.oid::text,jsonb_build_object('name',p.proname,
  'signature',p.oid::regprocedure::text,'meta',md5((to_jsonb(p)-'prosrc')::text),
  'body',encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex'),
  'acl',p.proacl::text,'owner',pg_get_userbyid(p.proowner),'definer',p.prosecdef,
  'client',has_function_privilege('anon',p.oid,'execute') OR has_function_privilege('authenticated',p.oid,'execute')
    OR has_function_privilege('service_role',p.oid,'execute')))
  FROM pg_proc p JOIN pg_namespace n ON p.pronamespace=n.oid
  WHERE n.nspname IN('public','ink_product','ink_product_engine','ink_product_events') AND p.prokind='f';`;

export async function reviewHarness({db,databaseUser,sqlAsync,jsonAsync,hash,report,save}) {
  assert.equal(db,78);
  assert.equal(process.env.GITHUB_EVENT_NAME,'push');
  assert.equal(process.env.GITHUB_REPOSITORY,'Yu-HsH/wiki');
  assert.equal(process.env.GITHUB_REF,'refs/heads/investigate/s5-db78-load-20261211');
  assert.equal(process.env.LOAD_CELL,'H');
  assert.equal(await sqlAsync("SELECT inet_server_addr() IS NULL AND current_database()='postgres' AND current_setting('app.s5_latency_profile')='local-only' AND (SELECT count(*) FROM ink_product.rooms)=0;"),'t');
  const base=await jsonAsync(catalogSql);
  const defs=await jsonAsync(`SELECT jsonb_object_agg(p.proname,pg_get_functiondef(p.oid))
    FROM pg_proc p WHERE p.pronamespace='ink_product_engine'::regnamespace AND p.proname IN (${names.map(q)});`);
  assert.ok(Object.values(base).every(e=>e.name!==first));
  for(const name of names){
    const found=Object.values(base).filter(e=>e.name===name);
    assert.equal(found.length,1);
    assert.equal(found[0].body,hash(defs[name]));assert.equal(found[0].owner,'ink_product_owner');
    assert.ok(!found[0].client&&!found[0].definer);
  }
  const plan=trapProbePlan({choices:defs[names[0]],auto:defs[names[1]],phase2:defs[names[2]]});
  if(process.env.S5_INTEGRATED==='1'){
    const dir='server-proposals/s5-integration-20261213/';
    plan.installSql=fs.readFileSync(dir+'02-trap.sql','utf8');
    plan.restoreSql=fs.readFileSync(dir+'92-restore-trap.sql','utf8');
    report.fileBased=true;
  }
  Object.assign(report,{baseCount:Object.keys(base).length,installSha:hash(plan.installSql),restoreSha:hash(plan.restoreSql),
    definitions:Object.values(base).filter(e=>names.includes(e.name)),switches:[],direct:[]});
  let installed=false;
  async function check(){
    const actual=await jsonAsync(catalogSql);
    if(!installed){assert.deepEqual(actual,base);return;}
    const extra=Object.keys(actual).filter(k=>!base[k]);
    assert.equal(extra.length,1);
    const helper=actual[extra[0]];
    assert.equal(helper.name,first);assert.equal(helper.owner,'ink_product_owner');assert.ok(!helper.client&&!helper.definer);
    assert.ok(!/\{=X|,=X/.test(helper.acl??''));
    for(const [k,before] of Object.entries(base)){
      if(names.slice(1).includes(before.name)){
        assert.notEqual(actual[k].body,before.body);
        assert.deepEqual({...actual[k],body:before.body},before);
      }else assert.deepEqual(actual[k],before);
    }
    const updated=Object.values(actual).filter(e=>names.slice(1).includes(e.name));
    if(report.updated)assert.deepEqual(updated.sort((a,b)=>a.name.localeCompare(b.name)),report.updated);
    else report.updated=updated.sort((a,b)=>a.name.localeCompare(b.name));
    report.helper=helper;
  }
  async function select(candidate){
    if(installed===candidate)return;
    await check();
    const change=candidate?plan.installSql:plan.restoreSql;
    await sqlAsync(`BEGIN; SET LOCAL lock_timeout='2s'; SET LOCAL ROLE ink_product_owner;
      ${change}
      RESET ROLE; COMMIT;`);
    installed=candidate;
    await check();
    report.switches.push({candidate,verified:true});save();
  }
  async function suite(){
    await select(true);
    try {
      const p=spawnSync('node_modules/.bin/supabase',['test','db','--local'],{encoding:'utf8',timeout:180000,maxBuffer:16000000});
      const lines=(p.stdout+'\n'+p.stderr).split('\n');
      report.pgTAP={passed:p.status===0&&lines.some(s=>s.includes('Result: PASS')),exit:p.status,
        details:lines.filter(line=>/Files=|Result:|All tests successful|Failed [0-9]|^Failed test|not ok |^# Failed test|^# Looks like/.test(line)).slice(-25).map(s=>s.slice(0,350))};
      console.log('Candidate local regression',report.pgTAP.exit,report.pgTAP.passed);
    }finally{await select(false);}
  }
  async function fixed({f,connection,snapshot,readStates}){
    assert.equal(installed,false);
    const c=connection;
    report.edges=await checkTrap({f,connection:c,plan});
    await check();save();
    const canary=functionStatsCanarySql(databaseUser)
      .replace('schema_migrations)<>77','schema_migrations)<>78').replace('20261201094219','20261210160548');
    report.statsProbe=JSON.parse(await c.exec(canary));
    const parents=await jsonAsync(`WITH parents AS MATERIALIZED(SELECT i,md5('s5-8-load/'||i)::uuid id FROM generate_series(1,1024)i)
      SELECT jsonb_agg(id ORDER BY i) FROM (SELECT * FROM parents WHERE
        ink_product_engine.ink_s5_draw_v1(${q(f.session)}::uuid,id,'roulette:outcome',10000)<5000 AND
        ink_product_engine.ink_s5_draw_v1(${q(f.session)}::uuid,id,'roulette:auto-count',2)=1 ORDER BY i LIMIT 5)p;`);
    assert.equal(parents.length,5);
    const projection=r=>r.automaticChildren.map(({code,itemId,targetParticipantId})=>({code,itemId,targetParticipantId}));
    for(let i=0;i<parents.length;i++){
      const receipt=parents[i];let expected;
      for(const tracked of [false,true]){
        const order=(i+Number(tracked))%2===0?[false,true]:[true,false];
        for(const candidate of order){
          await select(candidate);
          const restore=await snapshot.restore();
          const frame=(await readStates(f,'direct'))[0];
          const payload={grantId:f.held[0].id,expectedInventoryVersion:String(frame.self.inventoryVersion)};
          const record={i,receipt,tracked,candidate,restore:restore.index};
          report.direct.push(record);
          try{
            await c.exec("BEGIN; SET LOCAL track_functions="+q(tracked?'all':'none')+";");
            const stats=async()=>JSON.parse(await c.exec(functionStatsSnapshotSql()+';'));
            const before=await stats();
            const raw=await c.exec(`SET LOCAL ROLE ink_product_owner;
              SET LOCAL request.jwt.claims=${q(JSON.stringify({sub:f.users[0].id,role:'authenticated'}))};
              SET LOCAL request.jwt.claim.sub=${q(f.users[0].id)};
              WITH start AS MATERIALIZED(SELECT clock_timestamp() AS at),
                action AS MATERIALIZED(SELECT ink_product.apply_match_command_v1(${q(f.room)}::uuid,${q(f.users[0].id)}::uuid,
                  ${q(receipt)}::uuid,'roulette',${q(JSON.stringify(payload))}::jsonb,NULL::ink_product.wiki_links) AS result FROM start),
                done AS MATERIALIZED(SELECT clock_timestamp() AS at FROM action)
              SELECT jsonb_build_object('result',result,'ms',extract(epoch FROM done.at-start.at)*1000,
                'timeout',current_setting('statement_timeout')) FROM start CROSS JOIN action CROSS JOIN done;
              RESET ROLE;`);
            const {result,ms,timeout}=JSON.parse(raw);
            assert.equal(result.code,'ROULETTE_RESOLVED');assert.ok(result.ok&&result.success);
            assert.equal(result.automaticChildren.length,2);
            const selected=projection(result);
            expected??=selected;
            Object.assign(record,{ms,timeout,selected});
            if(tracked)record.functions=functionStatsDelta(before,await stats());
            assert.deepEqual(selected,expected);
          }finally{await c.exec('ROLLBACK;');save();}
        }
      }
      console.log('Fixed receipt verified',i);
    }
    await select(false);
  }
  return {suite,fixed,select,close:async()=>{await select(false);await check();report.catalogRestored=true;save();}};
}
