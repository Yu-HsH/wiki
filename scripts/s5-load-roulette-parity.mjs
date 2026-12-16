import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {captureRouletteSnapshot,compareRouletteSnapshots,selfTestRouletteComparator} from './s5-load-roulette-compare.mjs';
import {scenarios,scenarioSetup} from './s5-load-roulette-cases.mjs';

const q=v=>"'"+String(v).replaceAll("'","''")+"'";
const j=v=>q(JSON.stringify(v))+'::jsonb';

export async function rouletteParity({f,snapshot,Connection,switcher,jsonAsync,report,save,callRpc,readStates,verifyInventory,actionArgs}){
  assert.equal(process.env.S5_ROULETTE_LIGHT,'parity');
  const coreMode=process.env.S5_DISPATCH_CORE==='1';
  const readonlyMode=process.env.S5_ROULETTE_READONLY==='1';
  const sharedSql=process.env.S5_SHARED_SQL==='1';
  if(sharedSql)assert.ok(coreMode&&readonlyMode);
  const arms=sharedSql?['single','shared','readonly','shared_sql','readonly_sql']:readonlyMode?['single','shared','readonly']:coreMode?['single','combined','shared']:['original','single','filter','combined'];
  const folder='test-results/s5-load-roulette-parity';fs.mkdirSync(folder,{recursive:true});
  report.mode='DB78-roulette-semantic-parity';
  report.comparator=selfTestRouletteComparator();
  report.design={players:8,arms,entrypoint:coreMode?'Roulette inner grant handler plus direct manual and automatic dispatcher gates':'ink_s5_apply_v1_grant with fixed authority time and parent receipt',
    tableComparison:'All83table fingerprints, complete changed-table rows, sequence values and UUID reference bijection.',
    parityOnlyInstrumentation:'auto_execute virtual-grant/request initializers become deterministic from parent, ordinal, item, target. Original definitions restored before public replay tests and all performance measurements.',
    auditPolicy:'Only changed committed_at and signal changed_at may differ, after validation within each DB call time window.',
    fixedRules:'Same sorted item/target draws, effect times, state versions, rewards, queue positions, rejected responses and rollback state.'};
  report.limitations=['Controlled child IDs compare logic under identical child traces; public traffic keeps original entropy.',
    coreMode?'Roulette cases start at the inner grant handler. Direct dispatcher comparisons use a rollback-scoped fixed clock; separate observed-lock checks and public replay use the real clock.':
      'Direct fixed-time cases start at the existing inner grant handler. Public authorization/replay is separately exercised.',
    'Fault cases intentionally suppress candidates or throw an unexpected error to verify transaction boundaries; no fault is measured for performance.'];
  const data=report.rouletteParity={cases:[],publicReplay:[]};
  const parents=await jsonAsync(`WITH p AS MATERIALIZED(SELECT i,md5('s5-parity-parent/'||i)::uuid id FROM generate_series(1,400)i),
    d AS(SELECT *,ink_product_engine.ink_s5_draw_v1(${q(f.session)}::uuid,id,'roulette:outcome',10000)<5000 success,
      1+ink_product_engine.ink_s5_draw_v1(${q(f.session)}::uuid,id,'roulette:auto-count',2) effects FROM p)
    SELECT jsonb_agg(to_jsonb(x) ORDER BY i) FROM (SELECT *,row_number()OVER(PARTITION BY success,effects ORDER BY i) rn FROM d)x WHERE rn<=12;`);
  const two=parents.filter(p=>p.success&&p.effects===2),one=parents.filter(p=>p.success&&p.effects===1),failed=parents.filter(p=>!p.success);
  assert.equal(two.length,12);assert.equal(one.length,12);
  const cases=[
    ...two.map(p=>({name:'two-'+p.i,parent:p,kind:'baseline'})),
    ...one.slice(0,6).map(p=>({name:'one-'+p.i,parent:p,kind:'baseline'})),
    ...failed.slice(0,6).map(p=>({name:'miss-'+p.i,parent:p,kind:'baseline'})),
    ...scenarios.filter(s=>s.kind!=='baseline').map((s,i)=>({name:s.kind,parent:two[i%two.length],kind:s.kind,expected:s.expected,checkCandidates:true})),
    ...['normal','weakened'].flatMap((tier,i)=>[two[i],failed[i]].map(p=>({name:tier+'-'+p.i,parent:p,kind:'baseline',tier}))),
    ...['stale','wrong-kind','foreign-grant','extra-key'].map(reject=>({name:reject,parent:two[0],kind:'baseline',reject})),
    ...['empty-first','empty-second','unexpected-second'].map(fault=>({name:fault,parent:two[0],kind:'baseline',fault})),
  ];
  for(const [index,test]of cases.entries()){
    const at=await jsonAsync('SELECT to_jsonb(clock_timestamp());');
    const c=new Connection('roulette-parity-'+index);
    let before,baseAfter,baseWindow,expectedCandidates,primaryError;
    const row={index,...test,at,arms:[]};data.cases.push(row);
    try{
      for(const arm of arms){
        await switcher.select(arm,{deterministic:true,fault:test.fault??null});
        await snapshot.restore();
        await c.exec('BEGIN;\n'+scenarioSetup({f,at,kind:test.kind}));
        if(test.tier)await c.exec(`UPDATE ink_product_engine.ink_grants_v1 SET base_tier=${q(test.tier)} WHERE session_id=${q(f.session)} AND grant_id=${q(f.held[0].id)};`);
        if(test.reject==='wrong-kind')await c.exec(`UPDATE ink_product_engine.ink_grants_v1 SET item_id='ink' WHERE session_id=${q(f.session)} AND grant_id=${q(f.held[0].id)};`);
        // A preceding parent change must survive a handled admission rejection.
        if(test.fault)await c.exec(`UPDATE ink_product_engine.ink_s3_presence_v1 SET observed_at=${q(at)}::timestamptz
          WHERE session_id=${q(f.session)} AND participant_id=(SELECT participant_id FROM ink_product_engine.ink_members_v1 WHERE session_id=${q(f.session)} AND user_id=${q(f.users[0].id)});`);
        if(!before){
          before=await captureRouletteSnapshot({connection:c});
          fs.writeFileSync(path.join(folder,index+'-before.json'),JSON.stringify(before));
        }else{
          const starting=await captureRouletteSnapshot({connection:c,baseline:before});
          assert.deepEqual(starting.fingerprints,before.fingerprints,'Identical starting rows for '+test.name);
          assert.deepEqual(starting.sequences,before.sequences);
        }
        let payload=`jsonb_build_object('grantId',${q(test.reject==='foreign-grant'?f.held[1].id:f.held[0].id)},'expectedInventoryVersion',m.inventory_version::text)`;
        if(test.reject==='stale')payload+=`||jsonb_build_object('expectedInventoryVersion',(m.inventory_version+1)::text)`;
        if(test.reject==='extra-key')payload+=`||'{"unexpected":true}'::jsonb`;
        const candidateBlock=test.checkCandidates?`
          BEGIN
            SELECT * INTO STRICT g FROM ink_product_engine.ink_grants_v1 WHERE session_id=m.session_id AND grant_id=${q(f.held[0].id)}::uuid;
            PERFORM ink_product_engine.ink_s2_spend_grant_v1(g,${q(at)}::timestamptz,${q(test.parent.id)}::uuid,NULL);
            options:=ink_product_engine.ink_s5_phase1_auto_candidates_v1(m,${q(test.parent.id)}::uuid,1,ARRAY[]::text[],${q(at)}::timestamptz);
            RAISE EXCEPTION USING ERRCODE='P1T01',MESSAGE='S5_TEST_ROLLBACK_CANDIDATES';
          EXCEPTION WHEN SQLSTATE 'P1T01' THEN NULL; END;`:'';
        const raw=await c.exec(`SET LOCAL ROLE ink_product_owner;
          SET LOCAL request.jwt.claims=${q(JSON.stringify({sub:f.users[0].id,role:'authenticated'}))};
          SET LOCAL request.jwt.claim.sub=${q(f.users[0].id)};
          DO $case$
          DECLARE m ink_product_engine.ink_members_v1;g ink_product_engine.ink_grants_v1;result jsonb;err jsonb;options jsonb;
            started timestamptz;ended timestamptz;
          BEGIN
            SELECT * INTO STRICT m FROM ink_product_engine.ink_members_v1 WHERE session_id=${q(f.session)}::uuid AND user_id=${q(f.users[0].id)}::uuid;
            ${candidateBlock}
            started:=clock_timestamp();
            BEGIN
              result:=ink_product_engine.ink_s5_apply_v1_grant(m,'roulette',${payload},${q(at)}::timestamptz,${q(test.parent.id)}::uuid);
            EXCEPTION WHEN OTHERS THEN err:=jsonb_build_object('state',SQLSTATE,'message',SQLERRM);END;
            ended:=clock_timestamp();
            PERFORM set_config('app.s5_parity_result',jsonb_build_object('result',result,'error',err,'candidates',options,'start',started,'end',ended)::text,true);
          END $case$;
          RESET ROLE;
          SELECT current_setting('app.s5_parity_result');`);
        const outcome=JSON.parse(raw);
        if(test.fault==='unexpected-second')assert.deepEqual(outcome.error,{state:'XX000',message:'S5_TEST_UNEXPECTED'});
        else{
          assert.equal(outcome.error,null,test.name+' '+arm+' '+JSON.stringify(outcome.error));
          const expectedCode=test.fault?'ROULETTE_AUTO_UNAVAILABLE':({stale:'STALE_INVENTORY','wrong-kind':'WRONG_ITEM_KIND','foreign-grant':'GRANT_NOT_OWNED','extra-key':'INVALID_INPUT'}[test.reject]);
          if(expectedCode){assert.equal(outcome.result.code,expectedCode);assert.equal(outcome.result.accepted,false);}
          else{
            assert.equal(outcome.result.code,'ROULETTE_RESOLVED');assert.equal(outcome.result.accepted,true);
            assert.equal(outcome.result.success,test.parent.success);
            assert.equal((outcome.result.automaticChildren??[]).length,test.parent.success&&!test.tier?test.parent.effects:0);
          }
        }
        if(test.checkCandidates){
          expectedCandidates??=outcome.candidates;
          assert.deepEqual(outcome.candidates,expectedCandidates,'Candidate item-target pairs must be identical');
          const available=new Set(outcome.candidates.map(x=>x.itemId));
          for(const item of test.expected?.present??[])assert.ok(available.has(item),test.name+' must include '+item);
          for(const item of test.expected?.absent??[])assert.ok(!available.has(item),test.name+' must exclude '+item);
        }
        const after=await captureRouletteSnapshot({connection:c,response:{result:outcome.result,error:outcome.error},baseline:before});
        const window={start:outcome.start,end:outcome.end};
        let comparison;
        if(arm===arms[0]){baseAfter=after;baseWindow=window;}
        else{
          comparison=compareRouletteSnapshots({before,baseline:baseAfter,candidate:after,fixedUuids:[test.parent.id],
            auditWindows:{baseline:baseWindow,candidate:window}});
        }
        fs.writeFileSync(path.join(folder,index+'-'+arm+'.json'),JSON.stringify({outcome,snapshot:after,comparison}));
        row.arms.push({arm,outcome,comparison});save();
        if(comparison)assert.equal(comparison.equal,true,JSON.stringify(comparison));
        if(test.fault){
          assert.deepEqual(after.fingerprints,before.fingerprints,'Handled/unexpected rejection must preserve all preceding state');
          assert.deepEqual(after.sequences,before.sequences);
        }
        // The outer public dispatcher normally records this parent receipt.
        // Validate deferred FKs with that receipt, then undo only this check.
        await c.exec('SAVEPOINT s5_constraints;');
        if(outcome.result)await c.exec(`SET LOCAL ROLE ink_product_owner;
          SELECT ink_product_engine.ink_s3_record_v1(${q(f.session)}::uuid,${q(test.parent.id)}::uuid,
            'player',${q(f.users[0].id)}::uuid,${q(test.parent.id)}::uuid,'roulette',
            jsonb_build_object('operation','roulette','payload',jsonb_build_object('grantId',${q(f.held[0].id)},'fixtureOnly',true)),
            ${q(at)}::timestamptz,${j(outcome.result)});
          RESET ROLE;`);
        await c.exec('SET CONSTRAINTS ALL IMMEDIATE; ROLLBACK TO SAVEPOINT s5_constraints; RELEASE SAVEPOINT s5_constraints;');
        row.arms.at(-1).deferredConstraintsChecked=true;save();
        await c.exec('ROLLBACK;');
      }
      console.log('roulette-parity',index,test.name,arms.length+'_arms_passed');
    }catch(error){
      primaryError=error;row.error={message:String(error?.message??error),sqlError:c.sqlError,sqlDiagnostic:c.stderr?.slice(-3000)};save();throw error;
    }finally{
      try{if(!c.closed)await c.exec('ROLLBACK;');}
      catch(error){row.cleanupError=String(error?.message??error);save();if(!primaryError)throw error;}
      finally{await c.close();}
    }
  }
  // Real public authority, entropy, client ownership and replay. No probe substitutions.
  data.publicReplayCoverage=[];
  for(const arm of arms){
    await switcher.select(arm);
    const covered=new Set();
    for(let attempt=0;attempt<32&&covered.size<3;attempt++){
    await snapshot.restore();
    const frames=await readStates(f,'public-replay-'+arm+'-'+attempt);verifyInventory(f,frames);
    const payload={grantId:f.held[0].id,expectedInventoryVersion:String(frames[0].self.inventoryVersion)};
    const args=actionArgs(f,'roulette',payload,randomUUID());
    const first=await callRpc(f.users[0].client,'act_group_items_product_v1',args);
    assert.equal(first.error,null);assert.equal(first.data.body.ok,true);
    assert.equal(first.data.body.code,'ROULETTE_RESOLVED');assert.equal(first.data.body.tier,'enhanced');
    const count=(first.data.body.automaticChildren??[]).length;
    assert.equal(typeof first.data.body.success,'boolean');
    assert.ok(first.data.body.success?[1,2].includes(count):count===0);
    const outcome=first.data.body.success?'success-'+count:'miss';
    const c=new Connection('public-replay-check-'+arm);
    try{
      const before=await captureRouletteSnapshot({connection:c});
      const replay=await callRpc(f.users[0].client,'act_group_items_product_v1',args);
      assert.equal(replay.error,null);assert.deepEqual(replay.data,first.data);
      const conflict=await callRpc(f.users[0].client,'act_group_items_product_v1',{...args,p_payload:{...payload,unexpected:true}});
      assert.equal(conflict.error?.code,'22023');assert.match(conflict.error?.message??'',/PRODUCT_REQUEST_REUSED/);
      const after=await captureRouletteSnapshot({connection:c,baseline:before});
      assert.deepEqual(after.fingerprints,before.fingerprints);assert.deepEqual(after.sequences,before.sequences);
      data.publicReplay.push({arm,attempt,outcome,first:first.data.body,replayIdentical:true,conflict:conflict.error,rowsUnchanged:true});
      covered.add(outcome);save();
    }finally{await c.close();}
    }
    assert.deepEqual([...covered].sort(),['miss','success-1','success-2'],arm+' public replay coverage');
    data.publicReplayCoverage.push({arm,outcomes:[...covered].sort(),attempts:data.publicReplay.filter(x=>x.arm===arm).length});
  }
  await snapshot.restore();
  data.coverage={cases:cases.length,executions:cases.length*arms.length,comparisons:cases.length*(arms.length-1),baselineArm:arms[0],
    effects:[...new Set(data.cases.flatMap(c=>c.arms[0].outcome.result?.automaticChildren?.map(x=>x.itemId)??[]))].sort(),
    candidateScenarios:cases.filter(c=>c.checkCandidates).length,publicReplay:data.publicReplay.length,
    publicReplayStrata:data.publicReplayCoverage.length*3};
  save();
  if(coreMode){
    const {dispatchParity}=await import('./s5-load-dispatch-parity.mjs');
    await dispatchParity({f,snapshot,Connection,switcher,jsonAsync,report,save,arms});
  }
  if(readonlyMode){
    const {readonlyParity}=await import('./s5-load-readonly-parity.mjs');
    await readonlyParity({f,snapshot,Connection,switcher,jsonAsync,report,save,arms:['shared','readonly']});
  }
  if(sharedSql){
    const {sharedSqlParity}=await import('./s5-load-shared-sql-parity.mjs');
    await sharedSqlParity({f,snapshot,Connection,switcher,jsonAsync,report,save,arms:['shared','shared_sql']});
  }
}
