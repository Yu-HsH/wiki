// Isolated semantic gates for sharing the manual and automatic dispatch body.
// Fixed clock instrumentation lives inside each comparison transaction and is
// rolled back before real lock timing, role checks, public RPCs or performance.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {captureRouletteSnapshot,compareRouletteSnapshots} from './s5-load-roulette-compare.mjs';
import {scenarioSetup} from './s5-load-roulette-cases.mjs';

const q=v=>"'"+String(v).replaceAll("'","''")+"'";
const j=v=>q(JSON.stringify(v))+'::jsonb';
const hash=s=>createHash('sha256').update(s).digest('hex');
const clockRef='ink_product.authority_now_v1(uuid)';
const coreRef='ink_product_engine.s5_ci_dispatch_core_v1(boolean,timestamptz,uuid,uuid,jsonb,text,uuid,text,jsonb)';
const manualName='ink_product_engine.ink_s4_dispatch_v1_grant';
const automaticName='ink_product_engine.ink_s5_phase1_auto_dispatch_v1';
const nullable=(v,type)=>v===null?'NULL::'+type:q(v)+'::'+type;
const auth=f=>`SET LOCAL ROLE ink_product_owner;
  SET LOCAL request.jwt.claims=${q(JSON.stringify({sub:f.users[0].id,role:'authenticated'}))};
  SET LOCAL request.jwt.claim.sub=${q(f.users[0].id)};`;

function invocation(f,test,request,payload,at){
  const inputs=[nullable(test.nullSession?null:f.session,'uuid'),nullable(test.nullRequest?null:request,'uuid'),
    test.badBinding?"'{}'::jsonb":'ink_product_engine.ink_s4_client_binding_v1()',
    nullable(test.scope===undefined?'player':test.scope,'text'),nullable(test.nullActor?null:f.users[0].id,'uuid'),
    nullable(test.operation,'text'),test.nullPayload?'NULL::jsonb':j(payload)];
  if(test.entry==='automatic')inputs.unshift(q(test.nonfinite?'infinity':at)+'::timestamptz');
  return (test.entry==='automatic'?automaticName:manualName)+'('+inputs.join(',')+')';
}

async function call(c,f,test,request,payload,at){
  const raw=await c.exec(`${auth(f)}
    DO $dispatch_case$
    DECLARE result jsonb;err jsonb;started timestamptz;ended timestamptz;
    BEGIN
      started:=clock_timestamp();
      BEGIN result:=${invocation(f,test,request,payload,at)};
      EXCEPTION WHEN OTHERS THEN err:=jsonb_build_object('state',SQLSTATE,'message',SQLERRM);END;
      ended:=clock_timestamp();
      PERFORM set_config('app.s5_dispatch_result',jsonb_build_object('result',result,'error',err,
        'start',started,'end',ended,'elapsedMs',extract(epoch FROM ended-started)*1000)::text,true);
    END $dispatch_case$;
    RESET ROLE;SELECT current_setting('app.s5_dispatch_result');`);
  return JSON.parse(raw);
}

async function fixedClock(c,at){
  const clock=JSON.parse(await c.exec(`SELECT jsonb_build_object('definition',pg_get_functiondef(p.oid),
    'source',p.prosrc,'owner',pg_get_userbyid(p.proowner),'language',l.lanname,'definer',p.prosecdef)
    FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=${q(clockRef)}::regprocedure;`));
  assert.equal(clock.source.replace(/\s/g,''),'SELECTclock_timestamp()','Reviewed real clock body');
  assert.equal(clock.owner,'ink_product_owner');assert.equal(clock.language,'sql');assert.equal(clock.definer,false);
  assert.equal(clock.definition.split('SELECT clock_timestamp()').length,2);
  const definition=clock.definition.replace('SELECT clock_timestamp()',"SELECT current_setting('app.s5_dispatch_fixed_at')::timestamptz");
  await c.exec(`DO $set_clock$ BEGIN PERFORM set_config('app.s5_dispatch_fixed_at',${q(at)},true); END $set_clock$;
    ${definition};`);
  return {original:clock.definition,originalSha256:hash(clock.definition),instrumentedSha256:hash(definition)};
}

function seedReceipt(f,id,atExpression,operation='normal_link',code='MOVED'){
  return `INSERT INTO ink_product_engine.ink_receipts_v1(session_id,receipt_id,principal_scope,principal_id,request_id,
      operation,canonical_payload,payload_fingerprint,binding_digest,authority_received_at,outcome_code,private_response,committed_at)
    SELECT s.session_id,${q(id)}::uuid,'player',${q(f.users[0].id)}::uuid,${q(id)}::uuid,${q(operation)},
      p.value,sha256(convert_to(p.value::text,'UTF8')),s.policy_digest,${atExpression},${q(code)},
      jsonb_build_object('ok',true,'code',${q(code)},'fixtureOnly',true),${atExpression}
    FROM ink_product_engine.ink_sessions_v1 s CROSS JOIN LATERAL(
      SELECT jsonb_build_object('operation',${q(operation)},'payload',jsonb_build_object('fixtureOnly',true))value)p
    WHERE s.session_id=${q(f.session)}::uuid;`;
}

async function prepare(c,f,test,at,ids){
  await c.exec(scenarioSetup({f,at,kind:test.kind??'baseline'}));
  if(test.item)await c.exec(`UPDATE ink_product_engine.ink_grants_v1 SET item_id=${q(test.item)},base_tier='normal'
    WHERE session_id=${q(f.session)}::uuid AND grant_id=${q(f.held[0].id)}::uuid;`);
  if(test.prior)await c.exec(seedReceipt(f,ids.prior,`${q(at)}::timestamptz${test.prior==='future'?"+interval '1 microsecond'":''}`));
  if(test.reward){
    const offered=`${q(at)}::timestamptz-interval '${test.reward==='expired'?20:1} seconds'`;
    await c.exec(seedReceipt(f,ids.offer,offered,'roulette','FIXTURE_PREPARED')+`
      INSERT INTO ink_product_engine.ink_s5_joker_candidates_v1(session_id,offer_id,candidate_id,ordinal,
        participant_id,owner_epoch,item_id,base_tier,offered_at)
      SELECT m.session_id,${q(ids.offer)}::uuid,${q(ids.candidate)}::uuid,1,m.participant_id,m.owner_epoch,'shield','normal',${offered}
      FROM ink_product_engine.ink_members_v1 m WHERE m.session_id=${q(f.session)}::uuid AND m.user_id=${q(f.users[0].id)}::uuid;`);
    if(test.reward==='fifo')await c.exec(`INSERT INTO ink_product_engine.ink_s5_joker_candidates_v1(session_id,offer_id,candidate_id,ordinal,
        participant_id,owner_epoch,item_id,base_tier,offered_at)
      SELECT m.session_id,${q(ids.offer)}::uuid,${q(ids.second)}::uuid,2,m.participant_id,m.owner_epoch,'ink','normal',${offered}
      FROM ink_product_engine.ink_members_v1 m WHERE m.session_id=${q(f.session)}::uuid AND m.user_id=${q(f.users[0].id)}::uuid;`);
    assert.equal(await c.exec(`SELECT count(*)::text FROM ink_product_engine.ink_s5_phase2_rewards_v1
      WHERE session_id=${q(f.session)}::uuid AND offer_id=${q(ids.offer)}::uuid;`),test.reward==='fifo'?'2':'1','Original reward trigger stays enabled');
  }
  if(test.phaseOff)await c.exec(`DELETE FROM ink_product.s5_phase1_policies_v1 p USING ink_product.rooms r
    WHERE p.binding=r.binding AND r.id=${q(f.room)}::uuid;`);
  const frame=JSON.parse(await c.exec(`SELECT jsonb_build_object('member',to_jsonb(m),
    'snapshot',(ink_product.course_document(m.session_id,m.current_page_id)).id,
    'target',(SELECT participant_id FROM ink_product_engine.ink_members_v1 WHERE session_id=m.session_id AND user_id=${q(f.users[1].id)}::uuid),
    'child',(SELECT c.child_id FROM ink_product_engine.ink_attack_children_v1 c
      WHERE c.session_id=m.session_id AND c.target_participant_id=m.participant_id AND c.state='pending' ORDER BY c.child_id LIMIT 1))
    FROM ink_product_engine.ink_members_v1 m WHERE m.session_id=${q(f.session)}::uuid AND m.user_id=${q(f.users[0].id)}::uuid;`));
  let payload={grantId:f.held[0].id,expectedInventoryVersion:String(frame.member.inventory_version)};
  if(test.operation==='attack')payload.targetParticipantIds=[frame.target];
  if(test.operation==='bookmark_install')payload.expectedProgressVersion=String(frame.member.progress_version);
  if(test.operation==='link_index')Object.assign(payload,{expectedProgressVersion:String(frame.member.progress_version),expectedSnapshotId:frame.snapshot});
  if(test.operation==='normal_link'){
    const target=f.cached.find(x=>x.page!==frame.member.current_page_id);assert.ok(target);
    payload={expectedProgressVersion:String(frame.member.progress_version),expectedPageId:frame.member.current_page_id,
      expectedRevisionId:frame.member.current_revision_id,targetPageId:target.page};
  }
  if(test.operation==='parry'){assert.ok(frame.child);payload={grantId:f.held[0].id,childId:frame.child};}
  if(['resume','advance','not_a_command'].includes(test.operation))payload={};
  if(test.operation?.startsWith('reward_')){
    payload={candidateId:test.reward==='fifo'?ids.second:ids.candidate};
    if(test.operation==='reward_claim')Object.assign(payload,{replaceGrantId:f.held[0].id,expectedInventoryVersion:String(frame.member.inventory_version)});
  }
  if(test.bad==='stale')payload.expectedInventoryVersion=String(frame.member.inventory_version+1);
  if(test.bad==='foreign')payload.grantId=f.held[1].id;
  if(test.bad==='uuid')payload.grantId='not-a-uuid';
  if(test.bad==='extra')payload.unexpected=true;
  if(test.bad==='array')payload=[];
  return payload;
}

const cases=()=>[
  {name:'manual-protect',entry:'manual',operation:'protect',item:'shield',code:'PROTECTION_ACTIVE'},
  {name:'manual-attack',entry:'manual',operation:'attack',item:'ink',code:'ATTACK_ACCEPTED'},
  {name:'manual-move',entry:'manual',operation:'normal_link',code:'MOVED'},
  {name:'manual-resume',entry:'manual',operation:'resume',code:'RESUMED'},
  {name:'manual-bookmark',entry:'manual',operation:'bookmark_install',item:'bookmark',code:'BOOKMARK_INSTALLED'},
  {name:'manual-link-index',entry:'manual',operation:'link_index',item:'link_index',code:'LINK_INDEX_ACTIVE'},
  {name:'manual-parry',entry:'manual',operation:'parry',item:'parry',kind:'pending-future-ink',code:'PARRY_ACCEPTED'},
  {name:'manual-correction',entry:'manual',operation:'correction',item:'correction',kind:'active-stun',code:'CORRECTION_APPLIED'},
  {name:'manual-stunned',entry:'manual',operation:'protect',item:'shield',kind:'active-stun',code:'STUNNED',ok:false},
  {name:'manual-due-attack',entry:'manual',operation:'protect',item:'shield',kind:'pending-due-ink',code:'PROTECTION_ACTIVE'},
  {name:'manual-stale',entry:'manual',operation:'protect',item:'shield',bad:'stale',code:'STALE_INVENTORY',ok:false},
  {name:'manual-foreign',entry:'manual',operation:'protect',bad:'foreign',code:'GRANT_NOT_OWNED',ok:false},
  {name:'manual-wrong-kind',entry:'manual',operation:'protect',code:'WRONG_ITEM_KIND',ok:false},
  {name:'manual-bad-uuid',entry:'manual',operation:'protect',bad:'uuid',code:'INVALID_INPUT',ok:false},
  {name:'manual-extra-input',entry:'manual',operation:'protect',bad:'extra',code:'INVALID_INPUT',ok:false},
  {name:'manual-array-input',entry:'manual',operation:'protect',bad:'array',code:'INVALID_INPUT',ok:false},
  {name:'manual-binding',entry:'manual',operation:'protect',badBinding:true,code:'BINDING_MISMATCH',ok:false,unchanged:true},
  {name:'manual-no-actor',entry:'manual',operation:'protect',nullActor:true,code:'SESSION_NOT_AVAILABLE',ok:false,unchanged:true},
  {name:'manual-operation',entry:'manual',operation:'not_a_command',code:'UNSUPPORTED_OPERATION',ok:false,unchanged:true},
  {name:'manual-isolation',entry:'manual',operation:'protect',isolation:'REPEATABLE READ',code:'UNSUPPORTED_ISOLATION',ok:false,unchanged:true},
  {name:'manual-worker',entry:'manual',operation:'advance',scope:'worker',code:'ADVANCED'},
  {name:'manual-worker-payload',entry:'manual',operation:'advance',scope:'worker',bad:'extra',code:'UNSUPPORTED_OPERATION',ok:false,unchanged:true},
  {name:'manual-resume-payload',entry:'manual',operation:'resume',bad:'extra',code:'INVALID_INPUT',ok:false,unchanged:true},
  {name:'manual-r14',entry:'manual',operation:'protect',item:'shield',prior:'same',code:'UNSUPPORTED_SAME_TIMESTAMP_ORDER',ok:false},
  {name:'manual-regression',entry:'manual',operation:'protect',prior:'future',code:'AUTHORITY_TIME_REGRESSION',ok:false,unchanged:true},
  {name:'manual-replay',entry:'manual',operation:'protect',item:'shield',replay:true,code:'PROTECTION_ACTIVE'},
  {name:'manual-reward-claim',entry:'manual',operation:'reward_claim',reward:'open',code:'REWARD_CLAIMED'},
  {name:'manual-reward-discard',entry:'manual',operation:'reward_discard',reward:'open',code:'REWARD_DISCARDED'},
  {name:'manual-reward-fifo',entry:'manual',operation:'reward_claim',reward:'fifo',code:'REWARD_FIFO_REQUIRED',ok:false},
  {name:'manual-reward-expired',entry:'manual',operation:'reward_discard',reward:'expired',code:'REWARD_UNAVAILABLE',ok:false},
  {name:'auto-protect',entry:'automatic',operation:'protect',item:'shield',code:'PROTECTION_ACTIVE'},
  {name:'auto-r14-batch',entry:'automatic',operation:'protect',item:'shield',prior:'same',code:'PROTECTION_ACTIVE'},
  {name:'auto-regression',entry:'automatic',operation:'protect',prior:'future',code:'AUTHORITY_TIME_REGRESSION',ok:false,unchanged:true},
  {name:'auto-nonfinite',entry:'automatic',operation:'protect',nonfinite:true,code:'AUTHORITY_TIME_REGRESSION',ok:false,unchanged:true},
  {name:'auto-null-operation',entry:'automatic',operation:null,code:'INVALID_INPUT',ok:false,unchanged:true},
  {name:'auto-null-scope',entry:'automatic',operation:'protect',scope:null,code:'SESSION_NOT_AVAILABLE',ok:false,unchanged:true},
  {name:'auto-null-actor',entry:'automatic',operation:'protect',nullActor:true,code:'SESSION_NOT_AVAILABLE',ok:false,unchanged:true},
  {name:'auto-manual-move',entry:'automatic',operation:'normal_link',exception:'INVALID_PHASE1_AUTO_DISPATCH',unchanged:true},
  {name:'auto-worker',entry:'automatic',operation:'advance',scope:'worker',exception:'INVALID_PHASE1_AUTO_DISPATCH',unchanged:true},
  {name:'auto-reward-claim',entry:'automatic',operation:'reward_claim',reward:'open',exception:'INVALID_PHASE1_AUTO_DISPATCH',unchanged:true},
  {name:'auto-reward-discard',entry:'automatic',operation:'reward_discard',reward:'open',exception:'INVALID_PHASE1_AUTO_DISPATCH',unchanged:true},
  {name:'auto-phase-disabled',entry:'automatic',operation:'protect',phaseOff:true,exception:'INVALID_PHASE1_AUTO_DISPATCH',unchanged:true},
  {name:'auto-replay',entry:'automatic',operation:'protect',item:'shield',replay:true,code:'PROTECTION_ACTIVE'},
];

async function compareCases({f,snapshot,Connection,switcher,jsonAsync,report,save,arms},data,folder){
  for(const [index,test]of cases().entries()){
    const at=await jsonAsync('SELECT to_jsonb(clock_timestamp());');
    const ids={request:randomUUID(),prior:randomUUID(),offer:randomUUID(),candidate:randomUUID(),second:randomUUID()};
    const c=new Connection('dispatch-parity-'+index);
    const row={index,...test,at,request:ids.request,arms:[]};data.cases.push(row);
    let before,baseAfter,baseWindow,primaryError;
    try{
      for(const arm of arms){
        await switcher.select(arm);
        await snapshot.restore();
        await c.exec('BEGIN'+(test.isolation?' ISOLATION LEVEL '+test.isolation:'')+';');
        const payload=await prepare(c,f,test,at,ids);
        const clock=await fixedClock(c,at);
        if(!before){
          before=await captureRouletteSnapshot({connection:c});
          fs.writeFileSync(path.join(folder,index+'-before.json'),JSON.stringify(before));
        }else{
          const start=await captureRouletteSnapshot({connection:c,baseline:before});
          assert.deepEqual(start.fingerprints,before.fingerprints,'Same fixture for '+test.name);assert.deepEqual(start.sequences,before.sequences);
        }
        const first=await call(c,f,test,ids.request,payload,at);
        if(test.exception){assert.equal(first.result,null);assert.deepEqual(first.error,{state:'P0001',message:test.exception});}
        else{
          assert.equal(first.error,null,test.name+' '+arm+' '+JSON.stringify(first.error));
          assert.equal(first.result.code,test.code,test.name+' '+arm);assert.equal(first.result.ok,test.ok??true);
          if(first.result.authorityReceivedAt)assert.equal(JSON.parse(await c.exec(
            `SELECT to_jsonb(${q(first.result.authorityReceivedAt)}::timestamptz=${q(at)}::timestamptz);`)),true,
            'Preserve the complete authority timestamp, including microseconds');
        }
        let replay,conflict,regressedReplay;
        let end=first.end;
        if(test.replay){
          const accepted=await captureRouletteSnapshot({connection:c});
          replay=await call(c,f,test,ids.request,payload,at);assert.equal(replay.error,null);assert.deepEqual(replay.result,first.result);
          conflict=await call(c,f,test,ids.request,{...payload,unexpected:true},at);
          assert.equal(conflict.error,null);assert.deepEqual(conflict.result,{ok:false,code:'REQUEST_PAYLOAD_CONFLICT'});
          const regressed=JSON.parse(await c.exec(`SELECT to_jsonb(${q(at)}::timestamptz-interval '1 second');`));
          await c.exec(`DO $regress$ BEGIN PERFORM set_config('app.s5_dispatch_fixed_at',${q(regressed)},true); END $regress$;`);
          regressedReplay=await call(c,f,test,ids.request,payload,regressed);
          assert.equal(regressedReplay.error,null);assert.deepEqual(regressedReplay.result,first.result,'Replay must precede clock regression guard');
          const replayAfter=await captureRouletteSnapshot({connection:c,baseline:accepted});
          assert.deepEqual(replayAfter.fingerprints,accepted.fingerprints);assert.deepEqual(replayAfter.sequences,accepted.sequences);
          end=regressedReplay.end;
        }
        const outcome={result:first.result,error:first.error,
          ...(test.replay?{replay:replay.result,conflict:conflict.result,regressedReplay:regressedReplay.result}:{})};
        const after=await captureRouletteSnapshot({connection:c,response:outcome,baseline:before});
        const window={start:first.start,end};
        let comparison;
        if(arm===arms[0]){baseAfter=after;baseWindow=window;}
        else comparison=compareRouletteSnapshots({before,baseline:baseAfter,candidate:after,fixedUuids:[ids.request],
          auditWindows:{baseline:baseWindow,candidate:window}});
        if(comparison)assert.equal(comparison.equal,true,JSON.stringify(comparison));
        if(test.unchanged){assert.deepEqual(after.fingerprints,before.fingerprints);assert.deepEqual(after.sequences,before.sequences);}
        await c.exec('SET CONSTRAINTS ALL IMMEDIATE;');
        const item={arm,outcome,window,elapsedMs:first.elapsedMs,comparison,deferredConstraintsChecked:true,
          ...(test.replay?{replayRowsUnchanged:true}:{}),clock:{originalSha256:clock.originalSha256,instrumentedSha256:clock.instrumentedSha256}};
        row.arms.push(item);save();
        fs.writeFileSync(path.join(folder,index+'-'+arm+'.json'),JSON.stringify({...item,snapshot:after}));
        await c.exec('ROLLBACK;');
        assert.equal(JSON.parse(await c.exec(`SELECT to_jsonb(pg_get_functiondef(${q(clockRef)}::regprocedure));`)),clock.original,'Clock definition rolled back before next arm');
      }
      console.log('dispatch-parity',index,test.name,arms.length+'_arms_passed');
    }catch(error){primaryError=error;row.error={message:String(error?.message??error),sqlError:c.sqlError,sqlDiagnostic:c.stderr?.slice(-3000)};save();throw error;}
    finally{
      try{if(!c.closed)await c.exec('ROLLBACK;');}
      catch(error){row.cleanupError=String(error?.message??error);save();if(!primaryError)throw error;}
      finally{await c.close();}
    }
  }
}

async function checkLockClock({f,snapshot,Connection,switcher,save},data,arm,entry){
  await switcher.select(arm);await snapshot.restore();
  const holder=new Connection('dispatch-lock-holder-'+arm+'-'+entry);
  const actor=new Connection('dispatch-lock-actor-'+arm+'-'+entry);
  const observer=new Connection('dispatch-lock-observer-'+arm+'-'+entry);
  const row={arm,entry,instrumentation:false};data.lockClock.push(row);let pending,primaryError;
  try{
    await holder.exec(`UPDATE ink_product_engine.ink_grants_v1 SET item_id='shield',base_tier='normal'
      WHERE session_id=${q(f.session)}::uuid AND grant_id=${q(f.held[0].id)}::uuid;`);
    const version=await holder.exec(`SELECT inventory_version::text FROM ink_product_engine.ink_members_v1
      WHERE session_id=${q(f.session)}::uuid AND user_id=${q(f.users[0].id)}::uuid;`);
    row.holderPid=Number(await holder.exec('SELECT pg_backend_pid();'));row.actorPid=Number(await actor.exec('SELECT pg_backend_pid();'));
    assert.notEqual(row.holderPid,row.actorPid);
    const clockSource=await observer.exec(`SELECT regexp_replace(prosrc,'[[:space:]]','','g') FROM pg_proc WHERE oid=${q(clockRef)}::regprocedure;`);
    assert.equal(clockSource,'SELECTclock_timestamp()','Real clock restored for ordering test');
    await holder.exec(`BEGIN;SELECT 1 FROM ink_product_engine.ink_sessions_v1 WHERE session_id=${q(f.session)}::uuid FOR UPDATE;`);
    row.parentAt=JSON.parse(await observer.exec('SELECT to_jsonb(clock_timestamp());'));
    const request=randomUUID(),payload={grantId:f.held[0].id,expectedInventoryVersion:version};
    pending=actor.exec(`BEGIN;${auth(f)}
      WITH started AS MATERIALIZED(SELECT clock_timestamp()at),
      applied AS MATERIALIZED(SELECT ${invocation(f,{entry,operation:'protect'},request,payload,row.parentAt)} response FROM started),
      finished AS MATERIALIZED(SELECT clock_timestamp()at FROM applied)
      SELECT jsonb_build_object('requestAt',started.at,'response',applied.response,'finishedAt',finished.at)
      FROM started CROSS JOIN applied CROSS JOIN finished;
      RESET ROLE;SET CONSTRAINTS ALL IMMEDIATE;COMMIT;`,20000).then(value=>({value}),error=>({error}));
    const until=Date.now()+5000;
    do{
      row.blockedObserved=JSON.parse(await observer.exec(`SELECT to_jsonb(coalesce((SELECT wait_event_type='Lock'
        AND ${row.holderPid}=ANY(pg_blocking_pids(pid)) FROM pg_stat_activity WHERE pid=${row.actorPid}),false));`));
      if(row.blockedObserved)break;
      await delay(25);
    }while(Date.now()<until);
    assert.equal(row.blockedObserved,true,'Actual session-row lock blocking must be observed');
    row.releaseFloor=JSON.parse(await holder.exec('SELECT to_jsonb(clock_timestamp());COMMIT;'));
    const result=await pending;if(result.error)throw result.error;
    Object.assign(row,JSON.parse(result.value));
    assert.equal(row.response.code,'PROTECTION_ACTIVE');assert.equal(row.response.ok,true);
    const checks=JSON.parse(await observer.exec(`SELECT jsonb_build_object(
      'requestBeforeRelease',${q(row.requestAt)}::timestamptz<${q(row.releaseFloor)}::timestamptz,
      'parentBeforeRelease',${q(row.parentAt)}::timestamptz<${q(row.releaseFloor)}::timestamptz,
      'manualClockAfterLock',${q(row.response.authorityReceivedAt)}::timestamptz>=${q(row.releaseFloor)}::timestamptz,
      'autoParentTimeExact',${q(row.response.authorityReceivedAt)}::timestamptz=${q(row.parentAt)}::timestamptz,
      'clockBeforeFinish',${q(row.response.authorityReceivedAt)}::timestamptz<=${q(row.finishedAt)}::timestamptz);`));
    assert.equal(checks.requestBeforeRelease,true);assert.equal(checks.parentBeforeRelease,true);assert.equal(checks.clockBeforeFinish,true);
    assert.equal(checks[entry==='manual'?'manualClockAfterLock':'autoParentTimeExact'],true);
    if(entry==='automatic')assert.equal(checks.manualClockAfterLock,false);
    row.checks=checks;row.deferredConstraintsChecked=true;save();
  }catch(error){primaryError=error;row.error={message:String(error?.message??error),sqlError:actor.sqlError,sqlDiagnostic:actor.stderr?.slice(-3000)};save();throw error;}
  finally{
    try{await holder.close();if(pending)await pending;}
    catch(error){if(!primaryError)throw error;}
    finally{await actor.close();await observer.close();}
  }
}

async function checkRoles({f,snapshot,Connection,switcher,save},data){
  await switcher.select('shared');await snapshot.restore();
  const c=new Connection('dispatch-core-role-check');
  try{
    data.corePrivileges=JSON.parse(await c.exec(`SELECT jsonb_build_object('owner',pg_get_userbyid(p.proowner),'definer',p.prosecdef,
      'acl',p.proacl::text,'anon',has_function_privilege('anon',p.oid,'EXECUTE'),
      'authenticated',has_function_privilege('authenticated',p.oid,'EXECUTE'),
      'service_role',has_function_privilege('service_role',p.oid,'EXECUTE')) FROM pg_proc p WHERE p.oid=${q(coreRef)}::regprocedure;`));
    assert.deepEqual(data.corePrivileges,{owner:'ink_product_owner',definer:false,acl:'{ink_product_owner=X/ink_product_owner}',
      anon:false,authenticated:false,service_role:false});
    for(const role of ['anon','authenticated','service_role']){
      await c.exec('BEGIN;');
      const raw=await c.exec(`SET LOCAL ROLE ${role};
        DO $role$ DECLARE denied boolean:=false;err text;BEGIN
          BEGIN EXECUTE 'SELECT ink_product_engine.s5_ci_dispatch_core_v1(false,NULL::timestamptz,NULL::uuid,NULL::uuid,NULL::jsonb,NULL::text,NULL::uuid,NULL::text,NULL::jsonb)';
          EXCEPTION WHEN insufficient_privilege THEN denied:=true;err:=SQLSTATE;END;
          PERFORM set_config('app.s5_dispatch_denied',jsonb_build_object('role',current_user,'denied',denied,'sqlstate',err)::text,true);
        END $role$;RESET ROLE;SELECT current_setting('app.s5_dispatch_denied');`);
      const result=JSON.parse(raw);assert.deepEqual(result,{role,denied:true,sqlstate:'42501'});
      data.roleChecks.push(result);await c.exec('ROLLBACK;');save();
    }
  }finally{await c.close();}
}

export async function dispatchParity(context){
  const {report,save,snapshot,switcher,arms}=context;
  assert.equal(process.env.S5_DISPATCH_CORE,'1');assert.equal(process.env.S5_ROULETTE_LIGHT,'parity');
  assert.deepEqual(arms,process.env.S5_SHARED_SQL==='1'?['single','shared','readonly','shared_sql','readonly_sql']:process.env.S5_ROULETTE_READONLY==='1'?['single','shared','readonly']:['single','combined','shared']);
  const folder='test-results/s5-load-dispatch-parity';fs.mkdirSync(folder,{recursive:true});
  const data=report.dispatchParity={design:{baseline:'single',arms,
    entrypoints:[manualName,automaticName],
    controlledClock:'Only authority_now_v1 is replaced in the local comparison transaction, under exact source/owner/language guards. Transaction rollback restores it before every next arm.',
    timing:'Case elapsedMs records validation calls only; controlled-clock and synthetic-state cases are excluded from performance conclusions.',
    clockOrdering:'Separately, unchanged real clocks and an observed session row lock prove manual clock acquisition after the lock and exact automatic parent time.',
    fixture:'Eight original synthetic players. Full snapshot reset each arm; existing grant kinds and valid reward offers are explicit branch fixtures. No triggers or constraints disabled.',
    comparison:'83 full table fingerprints, changed rows, all UUID relationships, global sequence and only validated wall-clock audit normalization.'},
    cases:[],lockClock:[],roleChecks:[]};save();
  await compareCases(context,data,folder);
  for(const arm of arms)for(const entry of ['manual','automatic'])await checkLockClock(context,data,arm,entry);
  await checkRoles(context,data);
  await switcher.restore();await snapshot.restore();
  data.coverage={cases:data.cases.length,executions:data.cases.length*arms.length,
    comparisons:data.cases.length*(arms.length-1),deferredConstraints:data.cases.reduce((n,c)=>n+c.arms.filter(a=>a.deferredConstraintsChecked).length,0),
    lockClockChecks:data.lockClock.length,roleDenials:data.roleChecks.length,
    replayCases:data.cases.filter(c=>c.replay).length*arms.length};save();
}
