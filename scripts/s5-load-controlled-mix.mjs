// A controlled DATA fixture, not a natural-grant qualification. The production
// action/read/Realtime paths, supply times, session clock and effect rules stay
// unchanged. Exactly one naturally issued grant per actor/round is assigned
// once, then consumed by a real authenticated action. No refill or replay.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';

export const CONTROLLED_SCENARIO='natural-cadence-fixed-attack-defense-v1';
export const CONTROLLED_MANIFEST='server-proposals/s5-memory-latency-release-20261216/manifest.json';
const countBy=(rows,key)=>Object.fromEntries([...new Set(rows.map(key))].sort().map(k=>[k,rows.filter(x=>key(x)===k).length]));
const immutableGrant=g=>Object.fromEntries(Object.entries(g).filter(([k])=>!['item_id','base_tier'].includes(k)));
const boundedError=e=>String(e?.message??e).slice(0,1400);
export const naturalRoundOffsetMs=round=>round===0?0:20000+(round-1)*25000;

export function controlledPlan(seconds){
  assert.ok([60,1200].includes(seconds));
  const rounds=seconds===60?3:48;
  const assignments=[];
  for(let round=0;round<rounds;round++)for(let group=0;group<2;group++)for(let actor=0;actor<8;actor++){
    const firstHalfAttacks=Math.floor(round/2)%2===0;
    const attacker=(actor<4)===firstHalfAttacks;
    const operation=attacker?'attack':round%2===0?'parry':'correction';
    assignments.push({round,group,actor,partner:(actor+4)%8,operation,
      item:attacker?'ink':operation,tier:'normal',sourceRound:round});
  }
  const plan={scenario:CONTROLLED_SCENARIO,version:1,seconds,rounds,players:8,rooms:2,
    scope:'Fixed normal ink/parry/correction traffic only; excludes enhanced roulette, traps, random rewards and natural-grant coverage.',
    supplyOffsetMs:Array.from({length:rounds},(_,r)=>naturalRoundOffsetMs(r)),
    finalSupplyRoundUntouched:seconds===1200?48:null,
    assignments,movesPerActor:seconds===60?7:146,moveIntervalMs:8000,
    moveFirstOffsetMs:1000,moveActorOffsetMs:1000,
    expectedItemStrata:countBy(assignments,x=>[x.group,x.operation,x.tier].join(':'))};
  plan.sha256=createHash('sha256').update(JSON.stringify(plan)).digest('hex');
  return plan;
}

// Both arms issue the same attacks concurrently. Only the earliest point at
// which a target may request its own STATE differs. Attack acceptance plus
// the attacker's normal post-action refresh are unchanged in both arms.
// Pair mode drains in-flight work on failure before propagating the failure.
export async function runControlledParryWave({mode,attacks,attack,defend,onAllAttacks}){
  assert.ok(['global','pair'].includes(mode));
  const pending=attacks.map(async assignment=>attack(assignment));
  const barrier=Promise.all(pending).then(receipts=>{onAllAttacks();return receipts;});
  if(mode==='global'){
    const receipts=await barrier;
    await Promise.all(receipts.map(defend));
  }else{
    const reactions=pending.map(receipt=>receipt.then(defend));
    const settled=await Promise.allSettled([barrier,...reactions]);
    const failed=settled.find(x=>x.status==='rejected');
    if(failed)throw failed.reason;
  }
}

export function prepareControlledMix({fixtures,actors,out,report,Connection,q,perform,save}){
  const e=process.env;
  assert.deepEqual([e.GITHUB_ACTIONS,e.GITHUB_EVENT_NAME,e.GITHUB_REPOSITORY,e.GITHUB_REF,
    e.S5_INTEGRATED,e.LOAD_CELL,e.LOAD_DB,e.S5_DUAL_ROOMS,e.S5_DUAL_CONTROLLED,e.S5_TOPOLOGY,
    e.S5_DUAL_ARM,e.S5_FORCED_FRAME,e.S5_RELEASE_PACKAGE_MANIFEST],
  ['true','push','Yu-HsH/wiki','refs/heads/investigate/s5-db78-load-20261211',
    '1','C','78','1','1','8x2','readonly_sql','1',CONTROLLED_MANIFEST]);
  assert.ok(['4','6'].includes(e.S5_REST_POOL));
  assert.equal(report.releasePackage?.state,'installed');
  assert.equal(report.releasePackage.metadataVerified,true);
  assert.equal(report.releasePackage.verifiedFunctionCount,16);
  assert.equal(fixtures.length,2);assert.equal(actors.length,16);
  assert.ok(fixtures.every(f=>f.users.length===8));
  const plan=controlledPlan(Number(e.S5_DUAL_SECONDS));
  const parryDiagnostic=e.S5_CONTROLLED_PARRY_DIAGNOSTIC||null;
  assert.ok(parryDiagnostic===null||['global','pair'].includes(parryDiagnostic));
  assert.ok(parryDiagnostic===null||plan.seconds===60,'Paired diagnostic must stay within pre-registered smoke duration');
  const parryResponseMode=parryDiagnostic??'global';
  const evidence=out.controlledMix={version:1,scenario:CONTROLLED_SCENARIO,plan,
    naturalQualification:false,scope:plan.scope,parryDiagnostic,parryResponseMode,status:'prepared',rounds:[],assignments:[],
    actionReceipts:[],errors:[],finalChecks:null,qualified:false,
    changes:{columns:['ink_product_engine.ink_grants_v1.item_id','ink_product_engine.ink_grants_v1.base_tier'],
      oncePerNaturallyIssuedGrant:true,insertedGrants:0,deletedGrants:0,clearedHands:0,reusedGrants:0,
      clockChanges:0,supplyCadenceChanges:0,functionChanges:0,rngChanges:0},
    limitations:[plan.scope,
      'Assignment replaces item/tier on still-unconsumed synthetic grants. It intentionally controls fixture data and cannot turn a previous natural mixed-load failure into a pass.',
      'One extra persistent local SQL connection performs the bounded fixture assignment and ledger reads; its overhead and memory remain in both conditions.',
      'The ordinary movement schedule has a fixed count per actor. Last natural supply remains untouched; natural terminal settlement still runs at the original 20-minute deadline.',
      'The script never retries an action or rerolls a grant. Any missing supply, failed command, missed parry window, unmatched item stratum or full-minute gap blocks this controlled gate.',
      ...(parryDiagnostic?['Diagnostic-only 60s: global waits for every attack (including post-action refresh), pair reads STATE after its own accepted attack and refresh, corrections unchanged. No release or pool selection qualification. Client clocks/receipts do not identify exact server receive/lock timing.']:[])]};
  const connection=new Connection('controlled-grant-fixture');
  const used=new Set(),attempted=new Set(),abort=new AbortController();
  const sessions=fixtures.map(f=>q(f.session)+'::uuid').join(',');
  let failure=null;
  const actorFor=(group,actor)=>actors.find(a=>a.f.group===group&&a.i===actor);
  const waitUntil=async at=>{while(Date.now()<at&&!abort.signal.aborted)await sleep(Math.min(250,Math.max(1,at-Date.now())));
    if(abort.signal.aborted)throw Object.assign(new Error('CONTROLLED_CANCELLED'),{controlledCancelled:true});};
  const json=async sql=>JSON.parse(await connection.exec(sql));

  async function assignRound(round){
    const entries=plan.assignments.filter(x=>x.round===round);
    await Promise.all(actors.map(a=>{a.stateSource='controlled-before-assignment';return a.readState({trailing:true});}));
    const values=entries.map(x=>{
      const a=actorFor(x.group,x.actor);
      return '('+[q(a.f.room)+'::uuid',q(a.f.session)+'::uuid',q(a.user.id)+'::uuid',x.group,x.actor,
        q(x.item),q(x.operation),x.round].join(',')+')';
    }).join(',');
    const selected=`SELECT p.*,g.grant_id,to_jsonb(g) AS before FROM plan p
      JOIN ink_product.rooms r ON r.id=p.room AND r.session_id=p.session AND r.phase='playing'
      JOIN ink_product_engine.ink_members_v1 m ON m.session_id=p.session AND m.user_id=p.actor_id
        AND m.member_role='player' AND m.player_status='playing'
      JOIN ink_product_engine.ink_grants_v1 g ON g.session_id=p.session
        AND g.owner_participant_id=m.participant_id AND g.owner_epoch=m.owner_epoch
        AND g.source_round=p.round AND g.consumed_at IS NULL AND g.consumed_receipt_id IS NULL
        AND g.slot_index IN(0,1)`;
    const rows=await json(`BEGIN;
      DO $guard$ BEGIN
        ASSERT current_setting('app.s5_latency_profile',true)='local-only';
        ASSERT inet_server_addr() IS NULL AND current_database()='postgres';
        ASSERT current_setting('server_version')='17.6';
        ASSERT EXISTS(SELECT FROM pg_roles WHERE rolname=current_user AND rolsuper);
        ASSERT (SELECT count(*) FROM ink_product.rooms)=2;
        ASSERT (SELECT count(*) FROM ink_product.rooms WHERE session_id IN(${sessions}) AND phase='playing')=2;
        ASSERT (SELECT count(*) FROM supabase_migrations.schema_migrations)=${report.releasePackage.migrationCount};
        ASSERT (SELECT max(version) FROM supabase_migrations.schema_migrations)=${q(report.releasePackage.lastMigration)};
        PERFORM 1 FROM ink_product_engine.ink_sessions_v1 WHERE session_id IN(${sessions}) ORDER BY session_id FOR UPDATE;
        ASSERT (WITH plan(room,session,actor_id,grp,actor,item,operation,round) AS(VALUES ${values})
          SELECT count(*) FROM (${selected}) s)=16, 'CONTROLLED_NATURAL_GRANT_MISSING';
      END $guard$;
      WITH plan(room,session,actor_id,grp,actor,item,operation,round) AS(VALUES ${values}),
      selected AS MATERIALIZED(${selected}),
      changed AS(UPDATE ink_product_engine.ink_grants_v1 g SET item_id=s.item,base_tier='normal'
        FROM selected s WHERE (g.session_id,g.grant_id)=(s.session,s.grant_id)
        RETURNING s.grp,s.actor,s.round,s.operation,s.before,to_jsonb(g) AS after)
      SELECT jsonb_build_object('at',clock_timestamp(),'rows',jsonb_agg(to_jsonb(changed) ORDER BY grp,actor)) FROM changed;
      COMMIT;`);
    assert.equal(rows.rows.length,16);
    for(const row of rows.rows){
      const expected=entries.find(x=>x.group===row.grp&&x.actor===row.actor);
      assert.ok(expected);assert.equal(row.round,round);assert.equal(row.operation,expected.operation);
      assert.equal(row.before.source_round,round);assert.equal(row.before.consumed_at,null);
      assert.equal(row.before.consumed_receipt_id,null);
      assert.equal(row.after.item_id,expected.item);assert.equal(row.after.base_tier,'normal');
      assert.deepEqual(immutableGrant(row.after),immutableGrant(row.before),'Only item/tier fixture columns may change');
      assert.ok(!used.has(row.after.grant_id),'Grant assignment may occur only once');used.add(row.after.grant_id);
      evidence.assignments.push({at:rows.at,...row});
    }
    await Promise.all(actors.map(a=>{a.stateSource='controlled-after-assignment';return a.readState({trailing:true});}));
    for(const row of rows.rows){
      const grant=actorFor(row.grp,row.actor).session.snapshot().inventory.find(x=>x.grantId===row.after.grant_id);
      assert.ok(grant,'Assigned natural grant appears through production STATE');
      assert.equal(grant.itemId,row.after.item_id);assert.equal(grant.effectiveTier,'normal');
      assert.equal(grant.action,row.operation);
    }
    return rows.rows;
  }
  async function act(assignment,input,scheduledAtMs,extra={}){
    const a=actorFor(assignment.grp,assignment.actor),grant=assignment.after.grant_id;
    assert.ok(used.has(grant)&&!attempted.has(grant),'One submitted action per assigned grant');attempted.add(grant);
    const receipt=await perform(a,assignment.operation,input,{scheduledAtMs,itemId:assignment.after.item_id,tier:'normal',
      controlled:{scenario:CONTROLLED_SCENARIO,round:assignment.round,grant,role:assignment.operation,...extra}});
    const record={round:assignment.round,group:assignment.grp,actor:assignment.actor,grant,
      operation:assignment.operation,tier:'normal',scheduledAtMs,completedAtMs:Date.now(),receipt};
    evidence.actionReceipts.push(record);save();
    assert.ok(receipt?.ok,'Controlled public action must be accepted');
    const expected={attack:'ATTACK_ACCEPTED',parry:'PARRY_ACCEPTED',correction:'CORRECTION_APPLIED'}[assignment.operation];
    assert.equal(receipt.code,expected,'Fixed normal item stratum');
    assert.ok(receipt.receiptId&&receipt.requestId);
    return receipt;
  }
  async function ledger(assignments){
    const ids=assignments.map(x=>q(x.after.grant_id)+'::uuid').join(',');
    const rows=await json(`SELECT jsonb_agg(to_jsonb(g) ORDER BY g.session_id,g.owner_participant_id,g.source_round)
      FROM ink_product_engine.ink_grants_v1 g WHERE g.session_id IN(${sessions}) AND g.grant_id IN(${ids});`);
    assert.equal(rows.length,assignments.length);
    for(const row of rows){
      const assigned=assignments.find(x=>x.after.grant_id===row.grant_id);
      const accepted=evidence.actionReceipts.find(x=>x.grant===row.grant_id);
      assert.ok(accepted?.receipt?.ok);assert.equal(row.item_id,assigned.after.item_id);assert.equal(row.base_tier,'normal');
      for(const k of ['session_id','owner_participant_id','owner_epoch','granted_at','source_round'])assert.equal(row[k],assigned.after[k]);
      assert.equal(row.consumed_receipt_id,accepted.receipt.receiptId);assert.ok(row.consumed_at);assert.equal(row.slot_index,null);
    }
    return rows;
  }
  async function run(){
    evidence.status='running';
    try{
      await connection.exec("SET application_name='s5_controlled_grant_fixture';");
      assert.ok(out.epochMs-Math.min(...fixtures.map(f=>f.startAtMs))<15000,
        'Controlled initial fixture must start before the first 20-second supply boundary');
      const anchor=Math.max(...fixtures.map(f=>f.startAtMs));evidence.anchorMs=anchor;
      for(let round=0;round<plan.rounds;round++){
        const plannedSupplyAtMs=anchor+naturalRoundOffsetMs(round);
        const assignmentAtMs=round===0?out.epochMs+500:plannedSupplyAtMs+500;
        const attackAtMs=round===0?out.epochMs+4000:plannedSupplyAtMs+5000;
        await waitUntil(assignmentAtMs);
        const entry={round,plannedSupplyAtMs,assignmentAtMs,attackAtMs,startedAtMs:Date.now(),status:'preparing'};
        evidence.rounds.push(entry);save();
        const assignments=await assignRound(round);entry.assignmentCompletedAtMs=Date.now();
        assert.ok(Date.now()<=attackAtMs+1500,'No accumulated catch-up burst after a slow fixture assignment');
        await waitUntil(attackAtMs);entry.status='actions';
        const attacks=assignments.filter(x=>x.operation==='attack');
        const defenses=assignments.filter(x=>x.operation!=='attack');
        const timings=entry.pairTimings=attacks.map(x=>({group:x.grp,sourceActor:x.actor,targetActor:(x.actor+4)%8}));
        const attack=async x=>{
          const source=actorFor(x.grp,x.actor),target=actorFor(x.grp,(x.actor+4)%8);
          const timing=timings.find(t=>t.group===x.grp&&t.sourceActor===x.actor);
          timing.attackStartedAtMs=Date.now();
          const targetId=target.session.snapshot().self.participantId;
          const result=await act(x,{grantId:x.after.grant_id,targetIds:[targetId]},attackAtMs);
          assert.equal(result.children?.length,1);assert.equal(result.children[0].targetParticipantId,targetId);
          assert.equal(result.tier,'normal');assert.ok(Number.isFinite(Date.parse(result.dueAt)));
          Object.assign(timing,{attackCompletedAtMs:Date.now(),dueAtMs:Date.parse(result.dueAt),childId:result.children[0].childId});
          return {source,target,assignment:x,receipt:result,timing};
        };
        const onAllAttacks=()=>{entry.attackCompletedAtMs=Date.now();};
        const defend=async attack=>{
          const {target:a,timing}=attack;
          const x=defenses.find(y=>y.grp===a.f.group&&y.actor===a.i);assert.ok(x);
          timing.defenseReadStartedAtMs=Date.now();
          a.stateSource='controlled-defense';await a.readState({trailing:true});
          timing.defenseReadCompletedAtMs=Date.now();
          if(x.operation==='parry'){
            const childId=attack.receipt.children[0].childId;
            const warning=a.session.snapshot().warnings.find(w=>w.childId===childId);
            Object.assign(timing,{warningPresent:!!warning,canParry:warning?.canParry??false,
              warningDueAtMs:warning?.dueAt??null,warningObservedAtMs:Date.now()});
            assert.ok(warning?.canParry,'Real pending attack warning must admit parry');
            assert.equal(warning.parryGrantId,x.after.grant_id);
            const warningObservedAtMs=timing.warningObservedAtMs;
            timing.defenseSubmittedAtMs=Date.now();
            const result=await act(x,{childId},warningObservedAtMs,{childId,warningObservedAtMs,warningDueAtMs:warning.dueAt});
            timing.defenseCompletedAtMs=Date.now();timing.resultCode=result.code;
            assert.equal(result.childId,childId);
          }else await act(x,{grantId:x.after.grant_id},Date.parse(attack.receipt.dueAt)+100,
            {childId:attack.receipt.children[0].childId});
        };
        if(round%2===0){
          await runControlledParryWave({mode:parryResponseMode,attacks,attack,defend,onAllAttacks});
        }else{
          const attackReceipts=await Promise.all(attacks.map(attack));onAllAttacks();
          await waitUntil(Math.max(...attackReceipts.map(x=>Date.parse(x.receipt.dueAt)))+100);
          await Promise.all(attackReceipts.map(defend));
        }
        entry.ledger=await ledger(assignments);entry.status='completed';entry.completedAtMs=Date.now();save();
      }
      evidence.status='actions_completed';
    }catch(error){
      if(error.controlledCancelled){evidence.status='cancelled';return;}
      failure=error;evidence.status='failed';evidence.errors.push({atMs:Date.now(),error:boundedError(error)});save();throw error;
    }
  }
  async function finalize(){
    const all=await json(`SELECT coalesce(jsonb_agg(to_jsonb(g) ORDER BY g.session_id,g.owner_participant_id,g.source_round),'[]')
      FROM ink_product_engine.ink_grants_v1 g WHERE g.session_id IN(${sessions});`);
    evidence.finalGrantLedger=all;
    const consumed=all.filter(g=>g.consumed_at!==null),itemStrata=countBy(evidence.actionReceipts,
      x=>[x.group,x.operation,x.tier].join(':'));
    const moves=out.commands.filter(x=>x.phase==='active'&&x.operation==='normal_link');
    const moveStrata=countBy(moves.filter(x=>x.code==='MOVED'&&!x.documentStale&&!x.targetSuperseded),x=>[x.group,x.actor].join(':'));
    const expectedMoves=Object.fromEntries(actors.map(a=>[[a.f.group,a.i].join(':'),plan.movesPerActor]));
    const checks={roundsComplete:evidence.rounds.length===plan.rounds&&evidence.rounds.every(x=>x.status==='completed'),
      assignmentsUnique:used.size===plan.assignments.length&&evidence.assignments.length===plan.assignments.length,
      submissionsUnique:attempted.size===plan.assignments.length&&evidence.actionReceipts.length===plan.assignments.length,
      onlyAssignedConsumed:consumed.length===plan.assignments.length&&consumed.every(g=>attempted.has(g.grant_id)),
      noSyntheticGrantSources:all.every(g=>Number.isInteger(g.source_round)&&g.source_round>=0&&g.source_round<=48),
      itemStrataMatch:JSON.stringify(itemStrata)===JSON.stringify(plan.expectedItemStrata),
      moveStrataMatch:JSON.stringify(Object.entries(moveStrata).sort())===JSON.stringify(Object.entries(expectedMoves).sort()),
      noCommandErrors:evidence.actionReceipts.every(x=>x.receipt?.ok),
      finalSupplyUnconsumed:plan.seconds!==1200||all.filter(g=>g.source_round===48).length===16&&all.filter(g=>g.source_round===48).every(g=>g.consumed_at===null)};
    evidence.finalChecks={checks,allPassed:Object.values(checks).every(Boolean),itemStrata,moveStrata,expectedMoves,
      allGrants:all.length,consumed:consumed.length,assigned:used.size,submitted:attempted.size};
    evidence.qualified=!failure&&evidence.finalChecks.allPassed;
    save();assert.ok(evidence.qualified,'Controlled work, grant ledger and item/movement strata must all match the registered plan');
  }
  return {plan,evidence,run,finalize,get failed(){return failure;},
    cancel(){abort.abort();},async close(){await connection.close();evidence.connectionClosed=connection.closed;save();}};
}
