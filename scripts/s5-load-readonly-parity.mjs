// Isolated oracle gates for D's partial, read-only roulette eligibility map.
// The authoritative comparison is the unchanged execute-and-rollback candidate
// enumerator in A+C (shared). Expected booleans are never reimplemented here.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {captureRouletteSnapshot,compareRouletteSnapshots} from './s5-load-roulette-compare.mjs';
import {scenarios,scenarioSetup} from './s5-load-roulette-cases.mjs';

const q=value=>"'"+String(value).replaceAll("'","''")+"'";
const a=values=>values===null?'NULL::text[]':`ARRAY[${values.map(value=>value===null?'NULL::text':q(value)).join(',')}]::text[]`;
const sha=value=>createHash('sha256').update(value).digest('hex');
const items=Object.freeze(['ink','censor','trap','lost_link','parry','shield','correction','bookmark','undo','search','link_index']);
const targeted=new Set(['ink','censor','trap','lost_link']);
const helperRef='ink_product_engine.s5_ci_auto_readonly_v1(ink_product_engine.ink_members_v1,uuid,integer,text[],timestamptz)';
const helper='ink_product_engine.s5_ci_auto_readonly_v1';
const enumerator='ink_product_engine.ink_s5_phase1_auto_candidates_v1';
const executor='ink_product_engine.ink_s5_phase1_auto_execute_v1';
const pairKey=pair=>pair.itemId+':'+(pair.targetParticipantId??'self');
const statsSql=`SELECT coalesce(jsonb_object_agg(funcname,calls),'{}'::jsonb)
  FROM pg_catalog.pg_stat_xact_user_functions WHERE schemaname='ink_product_engine'
  AND funcname IN ('ink_s5_phase1_auto_execute_v1','ink_s5_phase1_auto_candidates_v1','s5_ci_auto_readonly_v1');`;

async function counters(c){return JSON.parse(await c.exec(statsSql));}
function counterDelta(before,after){
  return Object.fromEntries([...new Set([...Object.keys(before),...Object.keys(after)])].sort().map(name=>{
    const old=before[name]??0,current=after[name]??0;
    assert.ok(Number.isSafeInteger(old)&&old>=0&&Number.isSafeInteger(current)&&current>=old,
      'Function counters must be monotonic within one observed invocation: '+name);
    return [name,current-old];
  }));
}

const auth=(f,test={})=>{
  const user=f.users[test.authActor??0].id;
  return `SET LOCAL ROLE ink_product_owner;
    SET LOCAL request.jwt.claims=${q(JSON.stringify({sub:user,role:'authenticated'}))};
    SET LOCAL request.jwt.claim.sub=${q(user)};`;
};

// A fixture receipt with a real digest/FK target permits committing setup before
// BEGIN READ ONLY. Its marker is explicit; it is not a claimed public RPC trace.
function receipt(f,id,at,operation='roulette'){
  return `INSERT INTO ink_product_engine.ink_receipts_v1(session_id,receipt_id,principal_scope,principal_id,request_id,
      operation,canonical_payload,payload_fingerprint,binding_digest,authority_received_at,outcome_code,private_response,committed_at)
    SELECT s.session_id,${q(id)}::uuid,'player',${q(f.users[0].id)}::uuid,${q(id)}::uuid,${q(operation)},
      payload,sha256(convert_to(payload::text,'UTF8')),s.policy_digest,${at},'FIXTURE_PREPARED',
      jsonb_build_object('ok',true,'code','FIXTURE_PREPARED','fixtureOnly',true),${at}
    FROM ink_product_engine.ink_sessions_v1 s CROSS JOIN LATERAL (
      SELECT jsonb_build_object('operation',${q(operation)},'payload',
        jsonb_build_object('fixtureOnly',true,'case','readonly-candidates'))payload)p
    WHERE s.session_id=${q(f.session)}::uuid;`;
}

function cases(){
  return [
    ...scenarios.map(s=>({name:s.kind,kind:s.kind,expected:s.expected,
      requireFallback:['pending-due-ink','protection-due-ink'].includes(s.kind),
      positiveItems:s.kind==='baseline'?['ink','censor','shield']:s.kind==='protection-expired'?['shield']:[]})),
    {name:'protection-expiry-exact',kind:'protection-active',protectionExpiry:'exact',positiveItems:['shield']},
    {name:'protection-expiry-one-microsecond-later',kind:'protection-active',protectionExpiry:'later'},
    {name:'stun-expiry-exact',kind:'active-stun',effectExpiry:true,positiveItems:['ink','shield']},
    {name:'stun-not-yet-active',kind:'active-stun',effectFuture:true,positiveItems:['ink','shield']},
    {name:'seal-active',kind:'active-stun',seal:'active'},
    {name:'seal-not-yet-active',kind:'active-stun',seal:'future'},
    {name:'seal-expiry-exact',kind:'active-stun',seal:'expired'},
    {name:'attack-one-microsecond-before-due',kind:'pending-future-ink',attackBoundary:'before',positiveItems:['ink','shield']},
    {name:'attack-exactly-due',kind:'pending-future-ink',attackBoundary:'exact',requireFallback:true},
    {name:'attack-one-microsecond-after-due',kind:'pending-future-ink',attackBoundary:'after',requireFallback:true},
    {name:'parry-already-attempted',kind:'pending-future-ink',parryAttempt:true},
    {name:'no-temporary-slot',noSlot:true},
    {name:'target-finished',targetStatus:'finished'},
    {name:'target-retired',targetStatus:'retired'},
    {name:'target-revision-unavailable',targetRevision:true},
    {name:'legacy-enhancement',legacyModifier:'enhancement',requireFallback:true},
    {name:'legacy-weakening',legacyModifier:'weakening',requireFallback:true},
    {name:'v2-pending-enhancement',pendingModifier:'enhancement',positiveItems:['ink','shield']},
    {name:'v2-pending-weakening',pendingModifier:'weakening',positiveItems:['ink','shield']},
    {name:'supply-one-microsecond-before-boundary',supplyBoundary:'before',positiveItems:['ink','shield']},
    {name:'supply-exact-boundary-all-due',supplyBoundary:'all',requireFallback:true},
    {name:'supply-actor-current-other-players-due',supplyBoundary:'others',requireFallback:true},
    {name:'different-request-actor',authActor:1,requireFallback:true},
    {name:'stale-member-owner-epoch',staleOwner:true,requireFallback:true,expectedError:'P0002'},
    {name:'stale-member-inventory-view',staleInventory:true},
    {name:'authority-before-existing-receipt',futureReceipt:true,requireFallback:true},
    {name:'repeatable-read-isolation',isolation:'REPEATABLE READ',requireFallback:true},
    {name:'null-parent',nullParent:true,requireFallback:true,expectedError:'23502'},
    {name:'invalid-ordinal',ordinal:0,requireFallback:true,expectedError:'23514'},
    {name:'duplicate-parent-ordinal',duplicateOrdinal:true,requireFallback:true,expectedError:'23505'},
    {name:'attack-acceptance-sequence-collision',kind:'pending-future-ink',acceptanceCollision:true,requireFallback:true,expectedError:'23505'},
    {name:'exclude-first-attack-and-shield',excluded:['ink','shield']},
    {name:'exclude-every-item',excluded:[...items]},
    {name:'duplicate-and-unknown-exclusions',excluded:['censor','censor','unknown_item']},
    {name:'null-exclusions',excluded:null},
    {name:'exclusions-containing-null',excluded:['ink',null]},
  ];
}

async function waitForAuthorityTime(c,at){
  const started=performance.now();
  for(;;){
    const wait=Number(await c.exec(`SELECT greatest(0,extract(epoch FROM ${q(at)}::timestamptz-clock_timestamp())*1000);`));
    assert.ok(Number.isFinite(wait));
    if(wait===0)return {waitedMs:performance.now()-started,authorityAtNotFuture:true};
    assert.ok(wait<=30_000&&performance.now()-started<35_000,'Unexpected future fixture time; never alter the game clock to bypass D guard');
    await delay(Math.min(1000,Math.max(1,Math.ceil(wait))));
  }
}

async function prepare(c,f,test,baseAt,ids){
  const session=q(f.session)+'::uuid',base=q(baseAt)+'::timestamptz';
  const actor=`session_id=${session} AND user_id=${q(f.users[0].id)}::uuid`;
  const target=`session_id=${session} AND user_id=${q(f.users[1].id)}::uuid`;
  await c.exec('BEGIN;\n'+scenarioSetup({f,at:baseAt,kind:'baseline'}));
  // Natural inventories are full. Close overdue rounds using the original
  // supply routine before freeing the parent roulette slot. This is essential
  // to exercise a useful fast path rather than accepting an always-empty map.
  let at=baseAt;
  if(test.attackBoundary){
    const offset={before:"-interval '1 microsecond'",exact:'',after:"+interval '1 microsecond'"}[test.attackBoundary];
    // This is the documented pending-future-ink fixture timestamp. Its real
    // inserted root is checked below before it becomes an oracle input.
    at=JSON.parse(await c.exec(`SELECT to_jsonb(${base}+ink_product_engine.ink_s5_warning_window_v1(${session})/2${offset});`));
  }
  if(test.supplyBoundary){
    at=JSON.parse(await c.exec(`SELECT to_jsonb(started_at+interval '20 seconds'+
      ink_product_engine.ink_s5_phase2_due_v1(session_id,started_at,${base})*interval '25 seconds'
      ${test.supplyBoundary==='before'?"-interval '1 microsecond'":''})
      FROM ink_product_engine.ink_sessions_v1 WHERE session_id=${session};`));
  }
  const time=q(at)+'::timestamptz';
  const wallClock=await waitForAuthorityTime(c,at);
  const supplyAt=test.supplyBoundary?base:time;
  // Supply must run on the clean fixture BEFORE pending attacks are inserted:
  // s3_lock correctly refuses NEED_SETTLEMENT when a due child already exists.
  // Its receipt is recorded below, following the engine's deferred-FK pattern.
  await c.exec(`SELECT ink_product_engine.ink_s5_phase2_tick_v1(${session},${supplyAt},${q(ids.setup)}::uuid,false);`);
  if((test.kind??'baseline')!=='baseline')await c.exec(scenarioSetup({f,at:baseAt,kind:test.kind}));
  if(test.attackBoundary){
    const offset={before:"-interval '1 microsecond'",exact:'',after:"+interval '1 microsecond'"}[test.attackBoundary];
    const actual=JSON.parse(await c.exec(`SELECT to_jsonb(due_at${offset}) FROM ink_product_engine.ink_attack_roots_v1 WHERE session_id=${session};`));
    assert.equal(actual,at,'Use the inserted attack root exact microsecond boundary');
  }
  await c.exec(receipt(f,ids.setup,supplyAt)+receipt(f,ids.parent,time));
  if(test.supplyBoundary==='others'){
    await c.exec(`DO $supply_actor$
      DECLARE m ink_product_engine.ink_members_v1;s ink_product_engine.ink_sessions_v1;cfg ink_product_engine.ink_s3_sessions_v1;due bigint;
      BEGIN
        SELECT * INTO STRICT m FROM ink_product_engine.ink_members_v1 WHERE ${actor};
        SELECT * INTO STRICT s FROM ink_product_engine.ink_sessions_v1 WHERE session_id=m.session_id;
        SELECT * INTO STRICT cfg FROM ink_product_engine.ink_s3_sessions_v1 WHERE session_id=m.session_id;
        IF cardinality(ink_product_engine.ink_s5_joker_free_slots_v1(m))<>0 THEN RAISE EXCEPTION 'READONLY_CASE_EXPECTED_FULL_INVENTORY'; END IF;
        due:=ink_product_engine.ink_s5_phase2_due_v1(s.session_id,s.started_at,${time});
        PERFORM ink_product_engine.ink_s3_supply_latest_v1(s.session_id,m.participant_id,${time},due,ARRAY[due],due,NULL,cfg.pool_digest,NULL,${q(ids.parent)}::uuid);
      END $supply_actor$;`);
  }
  if(!test.noSlot)await c.exec(`DO $free_slot$
    DECLARE g ink_product_engine.ink_grants_v1;
    BEGIN
      SELECT * INTO STRICT g FROM ink_product_engine.ink_grants_v1 WHERE session_id=${session} AND grant_id=${q(f.held[0].id)}::uuid;
      PERFORM ink_product_engine.ink_s2_spend_grant_v1(g,${time},${q(ids.parent)}::uuid,NULL);
    END $free_slot$;`);
  if(test.protectionExpiry)await c.exec(`UPDATE ink_product_engine.ink_rights_v1 SET expires_at=${time}${test.protectionExpiry==='later'?"+interval '1 microsecond'":''}
    WHERE session_id=${session} AND kind='protection';`);
  if(test.effectExpiry)await c.exec(`UPDATE ink_product_engine.ink_s4_effects_v1 SET expires_at=${time} WHERE session_id=${session};`);
  if(test.effectFuture)await c.exec(`UPDATE ink_product_engine.ink_s4_effects_v1 SET starts_at=${time}+interval '1 microsecond' WHERE session_id=${session};`);
  if(test.seal)await c.exec(`UPDATE ink_product_engine.ink_s4_effects_v1 SET kind='thunder_seal',
    payload=jsonb_build_object('source','fixture_only','sealStartsAt',${time}${test.seal==='future'?"+interval '1 microsecond'":"-interval '500 milliseconds'"})
    ${test.seal==='expired'?`,expires_at=${time}`:''} WHERE session_id=${session};`);
  if(test.parryAttempt){
    await c.exec(receipt(f,ids.extra,time,'parry')+`
      UPDATE ink_product_engine.ink_attack_children_v1 SET parry_attempt_receipt_id=${q(ids.extra)}::uuid WHERE session_id=${session};`);
  }
  if(test.targetStatus)await c.exec(`UPDATE ink_product_engine.ink_members_v1 SET player_status=${q(test.targetStatus)},
    finished_at=${test.targetStatus==='finished'?time:'NULL'} WHERE ${target};`);
  if(test.targetRevision)await c.exec(`UPDATE ink_product_engine.ink_members_v1 SET current_revision_id=current_revision_id||'-readonly-missing' WHERE ${target};`);
  if(test.legacyModifier)await c.exec(`INSERT INTO ink_product_engine.ink_rights_v1(session_id,right_id,owner_participant_id,owner_epoch,
    kind,source_grant_id,right_version,installed_at,expires_at,remaining_charges)
    SELECT session_id,${q(ids.extra)}::uuid,participant_id,owner_epoch,${q(test.legacyModifier)},NULL,1,${time}-interval '1 second',NULL,1
    FROM ink_product_engine.ink_members_v1 WHERE ${actor};`);
  if(test.pendingModifier){
    await c.exec(`INSERT INTO ink_product_engine.ink_s5_modifiers_v1(session_id,right_id,participant_id,owner_epoch,kind,
      installed_at,expires_at,source_receipt,quantity)
      SELECT session_id,${q(ids.extra)}::uuid,participant_id,owner_epoch,${q(test.pendingModifier)},${time}-interval '1 second',
        ${time}+interval '10 seconds',${q(ids.parent)}::uuid,2 FROM ink_product_engine.ink_members_v1 WHERE ${actor};
      INSERT INTO ink_product_engine.ink_s5_modifier_units_v1(session_id,right_id,kind,unit,grant_id,bound_at)
      SELECT ${session},${q(ids.extra)}::uuid,${q(test.pendingModifier)},unit,NULL,NULL FROM generate_series(1,2)unit;`);
  }
  if(test.futureReceipt)await c.exec(receipt(f,ids.extra,`${time}+interval '1 microsecond'`));
  if(test.acceptanceCollision)await c.exec(`UPDATE ink_product_engine.ink_sessions_v1 SET next_acceptance_seq=(
    SELECT min(acceptance_seq) FROM ink_product_engine.ink_attack_roots_v1 WHERE session_id=${session}) WHERE session_id=${session};`);
  if(test.duplicateOrdinal){
    const reply=JSON.parse(await c.exec(`${auth(f)}
      SELECT ${executor}(m,'shield',NULL,${q(ids.parent)}::uuid,1,${time})
      FROM ink_product_engine.ink_members_v1 m WHERE ${actor};
      RESET ROLE;`));
    assert.equal(reply.ok,true,'Prepare duplicate ordinal through the original real automatic execution');
  }
  await c.exec('SET CONSTRAINTS ALL IMMEDIATE; COMMIT;');
  const scope=JSON.parse(await c.exec(`SELECT jsonb_build_object(
    'member',to_jsonb(m),'targets',(SELECT coalesce(jsonb_agg(participant_id ORDER BY participant_id),'[]'::jsonb)
      FROM ink_product_engine.ink_members_v1 WHERE session_id=m.session_id AND member_role='player'
      AND player_status='playing' AND participant_id<>m.participant_id),
    'phase2',ink_product_engine.ink_s5_phase2_enabled_v1(m.session_id),
    'freeSlots',ink_product_engine.ink_s5_joker_free_slots_v1(m),
    'supplyDue',(SELECT coalesce(jsonb_agg(jsonb_build_object('participant',p.participant_id,'isActor',p.participant_id=m.participant_id)
      ORDER BY p.participant_id),'[]'::jsonb) FROM ink_product_engine.ink_members_v1 p
      JOIN ink_product_engine.ink_sessions_v1 s USING(session_id)
      WHERE p.session_id=m.session_id AND p.member_role='player' AND p.player_status='playing'
        AND coalesce((SELECT max(r.closed_through_round) FROM ink_product_engine.ink_supply_rounds_v1 r
          WHERE (r.session_id,r.recipient_participant_id,r.recipient_epoch)=(p.session_id,p.participant_id,p.owner_epoch)),-1)
        <ink_product_engine.ink_s5_phase2_due_v1(s.session_id,s.started_at,${time})))
    FROM ink_product_engine.ink_members_v1 m WHERE ${actor};`));
  assert.equal(scope.phase2,true,'The fixture must exercise phase2 search exclusion');
  assert.equal(scope.freeSlots.length,test.noSlot?0:1,'One freed roulette slot, or explicit full-inventory control');
  if(test.supplyBoundary==='all')assert.equal(scope.supplyDue.length,8);
  else if(test.supplyBoundary==='others'){
    assert.equal(scope.supplyDue.length,7);assert.ok(scope.supplyDue.every(p=>!p.isActor));
  }else assert.equal(scope.supplyDue.length,0,'Non-supply case must not silently fall back on supply debt');
  return {at,scope,wallClock};
}

function invocation(f,test,ids,at,name,excluded=test.excluded??[]){
  // A literal NULL exclusions array is intentionally distinct from the default.
  if(arguments.length<6&&Object.hasOwn(test,'excluded'))excluded=test.excluded;
  const parent=test.nullParent?'NULL::uuid':q(ids.parent)+'::uuid';
  return `${name}(m,${parent},${test.ordinal??1},${a(excluded)},${q(at)}::timestamptz)`;
}

async function invoke(c,f,test,ids,at,name,excluded){
  const args=[f,test,ids,at,name];if(excluded!==undefined)args.push(excluded);
  const sql=invocation(...args);
  // pg_stat_xact_user_functions can retain calls from earlier rolled-back
  // transactions on this persistent backend. Compare samples around this
  // invocation; zero means no new calls, not an empty historical counter.
  const before=await counters(c);
  const result=JSON.parse(await c.exec(`${auth(f,test)}
    DO $readonly_observe$
    DECLARE m ink_product_engine.ink_members_v1;result jsonb;err jsonb;
    BEGIN
      SELECT * INTO STRICT m FROM ink_product_engine.ink_members_v1 WHERE session_id=${q(f.session)}::uuid AND user_id=${q(f.users[0].id)}::uuid;
      ${test.staleOwner?'m.owner_epoch:=m.owner_epoch+1;':''}
      ${test.staleInventory?'m.inventory_version:=m.inventory_version+100;':''}
      BEGIN result:=${sql};
      EXCEPTION WHEN OTHERS THEN err:=jsonb_build_object('state',SQLSTATE,'message',SQLERRM); END;
      PERFORM set_config('app.s5_readonly_result',jsonb_build_object('result',result,'error',err)::text,true);
    END $readonly_observe$;
    RESET ROLE;SELECT current_setting('app.s5_readonly_result');`,120_000));
  const after=await counters(c);
  return {...result,calls:counterDelta(before,after),callCounters:{mode:'per-invocation-delta',before,after}};
}

function assertUnchanged(before,after,label){
  assert.deepEqual(after.fingerprints,before.fingerprints,label+' all83 table fingerprints');
  assert.deepEqual(after.sequences,before.sequences,label+' sequence state');
  assert.deepEqual(after.tables,{},label+' no changed table rows');
}

function domain(scope,test){
  const excluded=new Set((test.excluded??[]).filter(value=>value!==null));
  if(scope.phase2)excluded.add('search');
  return items.filter(item=>!excluded.has(item)).flatMap(item=>(targeted.has(item)?scope.targets:[null])
    .map(target=>({itemId:item,targetParticipantId:target})));
}

async function sameStatementAndRoles({f,snapshot,Connection,switcher,data,save,folder,baseAt}){
  const c=new Connection('readonly-same-statement'),ids={setup:randomUUID(),parent:randomUUID(),extra:randomUUID()};
  const row=data.sameStatement={name:'stale-member-first-shield-second-ordinal',ids,arms:[]};let primaryError;
  try{
    await switcher.select('shared',{deterministic:true});await snapshot.restore();
    const prepared=await prepare(c,f,{name:'same-statement'},baseAt,ids);Object.assign(row,prepared);
    const before=await captureRouletteSnapshot({connection:c});
    fs.writeFileSync(path.join(folder,'same-statement-before.json'),JSON.stringify(before));
    let oracle,oracleAfter;
    for(const arm of ['shared','readonly']){
      if(arm==='readonly')await switcher.select(arm,{deterministic:true});
      await c.exec(`BEGIN;SET LOCAL track_functions='all';
        SELECT session_id FROM ink_product_engine.ink_sessions_v1 WHERE session_id=${q(f.session)}::uuid FOR UPDATE;`);
      const call=(name,ordinal)=>`${name}(m,${q(ids.parent)}::uuid,${ordinal},ARRAY[]::text[],${q(prepared.at)}::timestamptz)`;
      // Deliberately one top-level SQL statement, and m is NOT reloaded after
      // the successful first effect. A STABLE visibility mistake must fail.
      const outcome=JSON.parse(await c.exec(`${auth(f)}
        DO $same_statement$
        DECLARE m ink_product_engine.ink_members_v1;before_options jsonb;after_options jsonb;
          before_map jsonb;after_map jsonb;actual jsonb;started timestamptz;ended timestamptz;
        BEGIN
          SELECT * INTO STRICT m FROM ink_product_engine.ink_members_v1
            WHERE session_id=${q(f.session)}::uuid AND user_id=${q(f.users[0].id)}::uuid;
          started:=clock_timestamp();
          ${arm==='readonly'?`before_map:=${call(helper,1)};`:''}
          before_options:=${call(enumerator,1)};
          actual:=${executor}(m,'shield',NULL,${q(ids.parent)}::uuid,1,${q(prepared.at)}::timestamptz);
          ${arm==='readonly'?`after_map:=${call(helper,2)};`:''}
          after_options:=${call(enumerator,2)};
          ended:=clock_timestamp();
          PERFORM set_config('app.s5_readonly_same_statement',jsonb_build_object('before',before_options,
            'after',after_options,'actual',actual,'beforeMap',before_map,'afterMap',after_map,
            'start',started,'end',ended)::text,true);
        END $same_statement$;
        RESET ROLE;SELECT current_setting('app.s5_readonly_same_statement');`,120_000));
      assert.equal(outcome.actual.ok,true);assert.equal(outcome.actual.code,'PROTECTION_ACTIVE');
      assert.ok(outcome.before.some(pair=>pair.itemId==='shield'));
      assert.ok(!outcome.after.some(pair=>pair.itemId==='shield'));
      if(arm==='readonly'){
        assert.equal(outcome.beforeMap['shield:self'],true,'First ordinal sees the empty protection slot');
        assert.equal(outcome.afterMap['shield:self'],false,'Second ordinal sees first-effect writes despite stale member argument');
        for(const [position,options]of [['before',outcome.before],['after',outcome.after]]){
          const accepted=new Set(options.map(pairKey));
          for(const [key,value]of Object.entries(outcome[position+'Map']))assert.equal(value,accepted.has(key),position+' predicate agrees with candidate result');
        }
      }
      const response={before:outcome.before,actual:outcome.actual,after:outcome.after};
      const after=await captureRouletteSnapshot({connection:c,baseline:before,response});
      await c.exec('SET CONSTRAINTS ALL IMMEDIATE;');
      let comparison;
      if(arm==='shared'){oracle=outcome;oracleAfter=after;}
      else{
        assert.deepEqual(outcome.before,oracle.before,'Same-statement first ordered candidates');
        assert.deepEqual(outcome.after,oracle.after,'Same-statement second ordered candidates');
        comparison=compareRouletteSnapshots({before,baseline:oracleAfter,candidate:after,fixedUuids:[ids.parent],
          auditWindows:{baseline:{start:oracle.start,end:oracle.end},candidate:{start:outcome.start,end:outcome.end}}});
        assert.equal(comparison.equal,true,JSON.stringify(comparison));
      }
      row.arms.push({arm,outcome,comparison,deferredConstraintsChecked:true});
      fs.writeFileSync(path.join(folder,'same-statement-'+arm+'.json'),JSON.stringify({outcome,snapshot:after,comparison}));
      await c.exec('ROLLBACK;');
      const restored=await captureRouletteSnapshot({connection:c,baseline:before});
      assertUnchanged(before,restored,'Same-statement rollback '+arm);save();
    }
    row.passed=true;
    data.directHelperRoles=[];
    for(const role of ['anon','authenticated','service_role']){
      await c.exec(`BEGIN READ ONLY;SET LOCAL track_functions='all';`);
      const beforeCalls=await counters(c);
      await c.exec(`SET LOCAL ROLE ${role};`);
      const denied=JSON.parse(await c.exec(`DO $role_denial$
        DECLARE result jsonb;err jsonb;
        BEGIN
          BEGIN result:=${helper}(NULL::ink_product_engine.ink_members_v1,${q(ids.parent)}::uuid,1,ARRAY[]::text[],${q(prepared.at)}::timestamptz);
          EXCEPTION WHEN OTHERS THEN err:=jsonb_build_object('state',SQLSTATE,'message',SQLERRM); END;
          PERFORM set_config('app.s5_readonly_role_result',jsonb_build_object('result',result,'error',err)::text,true);
        END $role_denial$;
        RESET ROLE;SELECT current_setting('app.s5_readonly_role_result');`));
      assert.equal(denied.error?.state,'42501',role+' must not invoke the owner-only helper');
      const afterCalls=await counters(c),calls=counterDelta(beforeCalls,afterCalls);
      assert.equal(calls.s5_ci_auto_readonly_v1??0,0,role+' must be denied before helper execution');
      const after=await captureRouletteSnapshot({connection:c,baseline:before,response:denied});
      assertUnchanged(before,after,'Direct helper denied '+role);await c.exec('ROLLBACK;');
      data.directHelperRoles.push({role,...denied,calls,
        callCounters:{mode:'per-invocation-delta',before:beforeCalls,after:afterCalls},unchanged:true});save();
    }
    console.log('readonly-parity','same-statement-and-client-roles','passed');
  }catch(error){
    primaryError=error;row.error={message:String(error?.message??error),sqlError:c.sqlError,sqlDiagnostic:c.stderr?.slice(-3000)};save();throw error;
  }finally{
    try{if(!c.closed)await c.exec('ROLLBACK;');}
    catch(error){row.cleanupError=String(error?.message??error);save();if(!primaryError)throw error;}
    finally{await c.close();}
  }
}

export async function readonlyParity({f,snapshot,Connection,switcher,jsonAsync,report,save,arms=['shared','readonly']}){
  assert.equal(process.env.S5_ROULETTE_LIGHT,'parity');
  assert.equal(process.env.S5_ROULETTE_READONLY,'1');
  assert.deepEqual(arms,['shared','readonly'],'Read-only oracle is shared dispatch with original probes');
  const folder='test-results/s5-load-roulette-parity/readonly';fs.mkdirSync(folder,{recursive:true});
  const data=report.readonlyParity={version:1,arms,cases:[],coverage:{},
    design:{oracle:'Unchanged ordered execute-and-rollback enumeration in A+C, same committed rows and authority time.',
      readOnly:'Dedicated READ ONLY transaction, owner invoker, helper call and fully covered item enumeration.',
      counters:'Per-invocation before/after deltas on the persistent backend; raw samples retained because rollback does not guarantee a zero view.',
      nonVacuity:'Require positive ink/censor/shield decisions, fewer actual auto_execute calls, and zero calls in covered READ ONLY enumeration.',
      state:'83 table fingerprints, complete changed rows and the sequence before/after each RW and READ ONLY call.',
      fixtures:'Original guarded scenario setup, original supply/spend routines, valid receipts, triggers enabled, deferred constraints checked before COMMIT.',
      concurrency:'RW direct calls take the session row lock. READ ONLY helper proof runs alone on the isolated fixture; it tests purity, not concurrent serializability.'},
    limitations:['Synthetic branch-coverage states are marked fixtureOnly and are distinct from real public replay and measured matches.',
      'These candidate-only checks do not replace the existing complete roulette, dispatcher, and real authenticated replay gates.']};
  let positives=0,negatives=0,fallbackCases=0,readOnlyEnumerations=0,originalCalls=0,newCalls=0;
  await snapshot.restore();
  const baseAt=await jsonAsync(`SELECT to_jsonb(greatest(s.started_at+interval '11 seconds',
    coalesce((SELECT max(r.authority_received_at)+interval '1 second' FROM ink_product_engine.ink_receipts_v1 r
      WHERE r.session_id=s.session_id),s.started_at+interval '11 seconds')))
    FROM ink_product_engine.ink_sessions_v1 s WHERE session_id=${q(f.session)}::uuid;`);
  for(const [index,test]of cases().entries()){
    const c=new Connection('readonly-parity-'+index),ids={setup:randomUUID(),parent:randomUUID(),extra:randomUUID()};
    const row={index,...test,ids,arms:[]};data.cases.push(row);let primaryError;
    try{
      await switcher.select('shared',{deterministic:true});await snapshot.restore();
      const prepared=await prepare(c,f,test,baseAt,ids);Object.assign(row,prepared);
      const before=await captureRouletteSnapshot({connection:c});
      fs.writeFileSync(path.join(folder,index+'-before.json'),JSON.stringify(before));
      let oracle;
      for(const arm of arms){
        if(arm!=='shared')await switcher.select(arm,{deterministic:true});
        await c.exec(`BEGIN ISOLATION LEVEL ${test.isolation??'READ COMMITTED'};SET LOCAL track_functions='all';
          SELECT session_id FROM ink_product_engine.ink_sessions_v1 WHERE session_id=${q(f.session)}::uuid FOR UPDATE;`);
        const outcome=await invoke(c,f,test,ids,prepared.at,enumerator);
        const after=await captureRouletteSnapshot({connection:c,baseline:before,response:outcome});
        assertUnchanged(before,after,test.name+' '+arm);
        await c.exec('ROLLBACK;');
        if(!oracle)oracle=outcome;
        else assert.deepEqual({result:outcome.result,error:outcome.error},{result:oracle.result,error:oracle.error},test.name+' ordered oracle equivalence');
        if(test.expectedError)assert.equal(outcome.error?.state,test.expectedError,test.name+' preserves original SQL error');
        else assert.equal(outcome.error,null,test.name+' '+JSON.stringify(outcome.error));
        const count=outcome.calls.ink_s5_phase1_auto_execute_v1??0;
        if(arm==='shared')originalCalls+=count;else newCalls+=count;
        row.arms.push({arm,outcome,unchanged:true});
        fs.writeFileSync(path.join(folder,index+'-'+arm+'.json'),JSON.stringify({outcome,snapshot:after}));save();
      }
      const meta=JSON.parse(await c.exec(`SELECT jsonb_build_object('definition',pg_get_functiondef(p.oid),
        'volatility',p.provolatile,'securityDefiner',p.prosecdef,'owner',pg_get_userbyid(p.proowner))
        FROM pg_proc p WHERE p.oid=${q(helperRef)}::regprocedure;`));
      assert.equal(meta.volatility,'v','Predicate must see earlier ordinal writes in the same statement');
      assert.equal(meta.securityDefiner,false);assert.equal(meta.owner,'ink_product_owner');
      data.helperSha256??=sha(meta.definition);assert.equal(sha(meta.definition),data.helperSha256);
      await c.exec(`BEGIN ISOLATION LEVEL ${test.isolation??'READ COMMITTED'} READ ONLY;SET LOCAL track_functions='all';`);
      assert.equal(await c.exec('SHOW transaction_read_only;'),'on');
      const prediction=await invoke(c,f,test,ids,prepared.at,helper);
      assert.equal(prediction.error,null,'Pure helper must remain callable in READ ONLY: '+test.name);
      assert.ok(prediction.result&&typeof prediction.result==='object'&&!Array.isArray(prediction.result));
      assert.equal(prediction.calls.ink_s5_phase1_auto_execute_v1??0,0,'Helper must never call the writing executor');
      const pairs=domain(prepared.scope,test),keys=new Set(pairs.map(pairKey));
      if(oracle.error)assert.deepEqual(prediction.result,{},'Preserve errors by using the authoritative probe');
      const accepted=new Set((oracle.result??[]).map(pairKey));
      if(!oracle.error){
        assert.ok(oracle.result.every(pair=>pair.itemId!=='search'),'Phase2 must omit search from the real candidate sequence');
        if(test.noSlot)assert.deepEqual(oracle.result,[],'Full inventory makes every temporary virtual grant unavailable');
      }
      for(const [key,value]of Object.entries(prediction.result)){
        assert.equal(typeof value,'boolean','Map entries are explicit booleans');
        assert.ok(keys.has(key),'Helper predicted outside the actually enumerated item/target domain: '+key);
        assert.equal(value,accepted.has(key),test.name+' original per-pair truth: '+key);
        if(value)positives++;else negatives++;
      }
      if(test.expected&&!oracle.error){
        const present=new Set(oracle.result.map(pair=>pair.itemId));
        for(const item of test.expected.present??[])assert.ok(present.has(item),test.name+' original expected '+item);
        for(const item of test.expected.absent??[])assert.ok(!present.has(item),test.name+' original unexpected '+item);
      }
      if(test.requireFallback){
        assert.deepEqual(prediction.result,{},test.name+' must deliberately use the original fallback');
        // For an error, the preserved original SQLSTATE is the evidence. Do not
        // assume PostgreSQL counts a function invocation that exits by ERROR.
        if(!oracle.error)assert.ok((row.arms[1].outcome.calls.ink_s5_phase1_auto_execute_v1??0)>0,test.name+' actual fallback call observed');
        fallbackCases++;
      }
      const covered=items.filter(item=>{
        const itemPairs=pairs.filter(pair=>pair.itemId===item);
        return itemPairs.length>0&&itemPairs.every(pair=>Object.hasOwn(prediction.result,pairKey(pair)));
      });
      let readonlyEnumeration;
      if(covered.length&&!oracle.error){
        const excluded=items.filter(item=>!covered.includes(item));
        readonlyEnumeration=await invoke(c,f,{...test,excluded},ids,prepared.at,enumerator,excluded);
        assert.equal(readonlyEnumeration.error,null,'Covered enumerator must be genuinely read-only');
        assert.deepEqual(readonlyEnumeration.result,oracle.result.filter(pair=>covered.includes(pair.itemId)),'Covered ordered enumeration matches the original oracle');
        assert.equal(readonlyEnumeration.calls.ink_s5_phase1_auto_execute_v1??0,0,'No fallback hidden inside successful READ ONLY enumeration');
        readOnlyEnumerations++;
      }
      if(test.positiveItems?.length){
        for(const item of test.positiveItems)assert.ok(Object.entries(prediction.result).some(([key,value])=>key.startsWith(item+':')&&value),test.name+' non-vacuous '+item+' positive shortcut');
        assert.ok(readonlyEnumeration?.result.length>0,'READ ONLY must produce real accepted candidates');
        assert.ok((row.arms[1].outcome.calls.ink_s5_phase1_auto_execute_v1??0)<(oracle.calls.ink_s5_phase1_auto_execute_v1??0),'D must actually skip writing probes');
      }
      const after=await captureRouletteSnapshot({connection:c,baseline:before,response:{prediction,readonlyEnumeration}});
      assertUnchanged(before,after,test.name+' read-only');await c.exec('ROLLBACK;');
      row.predicate={...prediction,coveredItems:covered,readonlyEnumeration,unchanged:true};
      fs.writeFileSync(path.join(folder,index+'-read-only.json'),JSON.stringify({prediction,readonlyEnumeration,snapshot:after}));
      row.passed=true;save();console.log('readonly-parity',index,test.name,'passed');
    }catch(error){
      primaryError=error;row.error={message:String(error?.message??error),sqlError:c.sqlError,sqlDiagnostic:c.stderr?.slice(-3000)};save();throw error;
    }finally{
      try{if(!c.closed)await c.exec('ROLLBACK;');}
      catch(error){row.cleanupError=String(error?.message??error);save();if(!primaryError)throw error;}
      finally{await c.close();}
    }
  }
  await sameStatementAndRoles({f,snapshot,Connection,switcher,data,save,folder,baseAt});
  assert.ok(positives>0&&negatives>0&&fallbackCases>0&&readOnlyEnumerations>0);
  assert.ok(newCalls<originalCalls,'Positive decisions must measurably remove executor calls');
  data.coverage={cases:data.cases.length,positiveDecisions:positives,negativeDecisions:negatives,
    deliberateFallbackCases:fallbackCases,readOnlyEnumerations,originalExecuteCalls:originalCalls,candidateExecuteCalls:newCalls,
    sameStatementVisibility:data.sameStatement.passed,clientRoleDenials:data.directHelperRoles.length};
  data.passed=true;save();await switcher.restore();await snapshot.restore();
  return data;
}
