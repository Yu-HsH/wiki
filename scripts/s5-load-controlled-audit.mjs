// Recompute the controlled traffic gate from raw commands, immutable grant
// witnesses and final ledgers. This does not certify natural roulette coverage.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const checkHash=p=>{const{sha256,...body}=p;return createHash('sha256').update(JSON.stringify(body)).digest('hex')===sha256;};
const canonical=x=>JSON.stringify(x,Object.keys(x).sort());
const equalMap=(a,b)=>canonical(a)===canonical(b);
const countBy=(rows,key)=>{const r={};for(const x of rows){const k=key(x);r[k]=(r[k]??0)+1;}return r;};
const summary=values=>{const x=values.filter(Number.isFinite).sort((a,b)=>a-b);return {n:x.length,
  median:x.length?(x[Math.floor((x.length-1)/2)]+x[Math.floor(x.length/2)])/2:null,
  p95:x.length?x[Math.ceil(x.length*.95)-1]:null,max:x.at(-1)??null};};
const invariantKeys=['session_id','grant_id','owner_participant_id','owner_epoch','slot_index','granted_at',
  'consumed_at','consumed_receipt_id','source_round'];

export function auditControlledReport(report){
  const failures=[];
  const check=(name,ok,detail)=>{if(!ok)failures.push({name,...(detail===undefined?{}:{detail})});};
  const d=report.dualRooms,c=d?.controlledMix,p=c?.plan;
  if(!d||!c||!p)return {passed:false,failures:[{name:'controlled report missing'}]};
  const smoke=report.workload.seconds===60,rounds=smoke?3:48,expectedItems=rounds*16;
  check('registered duration',[60,1200].includes(report.workload.seconds));
  check('fixed topology',report.workload.topology==='8x2'&&report.workload.clients===16&&report.workload.rooms===2&&report.workload.players===8);
  check('selected package',report.releasePackage?.state==='installed'&&report.releasePackage?.verifiedFunctionCount===16&&report.releasePackage?.metadataVerified===true);
  check('package exact before/after',JSON.stringify(report.dualIntegration?.packageBefore)===JSON.stringify(report.dualIntegration?.packageAfter)&&report.dualIntegration?.packageUnchanged===true);
  check('scope does not claim natural success',d.naturalSelectionEligible===false&&c.naturalQualification===false&&report.workload.naturalItemsOnly===false);
  check('registered plan digest',checkHash(p)&&p.scenario==='natural-cadence-fixed-attack-defense-v1'&&p.rounds===rounds);
  check('assigned once counts',c.assignments.length===expectedItems&&new Set(c.assignments.map(x=>x.after.grant_id)).size===expectedItems);
  const tuples=new Set();
  for(const a of c.assignments){
    const tuple=[a.grp,a.actor,a.round].join(':');check('unique actor/source-round',!tuples.has(tuple),tuple);tuples.add(tuple);
    const attacker=(a.actor<4)===(Math.floor(a.round/2)%2===0),op=attacker?'attack':a.round%2===0?'parry':'correction';
    check('assignment tuple range',[0,1].includes(a.grp)&&Number.isInteger(a.actor)&&a.actor>=0&&a.actor<8&&Number.isInteger(a.round)&&a.round>=0&&a.round<rounds);
    check('unchanged grant identity/cadence/debit',invariantKeys.every(k=>a.before[k]===a.after[k]),tuple);
    check('source grant was unconsumed and held',a.before.consumed_at===null&&a.before.consumed_receipt_id===null&&[0,1].includes(a.before.slot_index));
    check('fixed source and item',a.before.source_round===a.round&&a.after.item_id===(attacker?'ink':op)&&a.after.base_tier==='normal'&&a.operation===op,tuple);
  }
  const parryDiagnostic=c.parryDiagnostic??null,parryResponseMode=c.parryResponseMode??'global';
  const parryTimings=c.rounds.filter(r=>r.round%2===0).flatMap(r=>(r.pairTimings??[]).map(t=>({round:r.round,barrierAtMs:r.attackCompletedAtMs,...t})));
  if(parryDiagnostic!==null){
    check('explicit diagnostic-only response mode',smoke&&['global','pair'].includes(parryDiagnostic)&&
      parryResponseMode===parryDiagnostic&&report.workload.parryDiagnostic===parryDiagnostic&&
      report.workload.parryResponseMode===parryResponseMode&&!d.selectionEligible);
    check('one pair timing per parry target',parryTimings.length===Math.ceil(rounds/2)*8&&
      new Set(parryTimings.map(t=>[t.round,t.group,t.targetActor].join(':'))).size===Math.ceil(rounds/2)*8);
    for(const t of parryTimings){
      const tuple=[t.round,t.group,t.targetActor].join(':');
      check('pair timing identity and ordering',t.targetActor===(t.sourceActor+4)%8&&
        [t.attackStartedAtMs,t.attackCompletedAtMs,t.barrierAtMs,t.defenseReadStartedAtMs,t.defenseReadCompletedAtMs,
          t.warningObservedAtMs,t.defenseSubmittedAtMs,t.defenseCompletedAtMs,t.dueAtMs,t.warningDueAtMs].every(Number.isFinite)&&
        t.attackStartedAtMs<=t.attackCompletedAtMs&&t.attackCompletedAtMs<=t.defenseReadStartedAtMs&&
        t.defenseReadStartedAtMs<=t.defenseReadCompletedAtMs&&t.defenseReadCompletedAtMs<=t.warningObservedAtMs&&
        t.warningObservedAtMs<=t.defenseSubmittedAtMs&&t.defenseSubmittedAtMs<=t.defenseCompletedAtMs&&
        t.attackCompletedAtMs<=t.barrierAtMs&&(parryResponseMode!=='global'||t.barrierAtMs<=t.defenseReadStartedAtMs)&&
        t.warningPresent===true&&t.canParry===true&&t.childId&&t.resultCode==='PARRY_ACCEPTED'&&
        t.warningDueAtMs===t.dueAtMs,tuple);
    }
  }
  const actions=d.commands.filter(x=>x.phase==='active'&&x.controlled);
  check('one command per assigned grant',actions.length===expectedItems&&new Set(actions.map(x=>x.controlled.grant)).size===expectedItems);
  check('one receipt per item action',new Set(actions.map(x=>x.receiptId)).size===expectedItems&&actions.every(x=>x.receiptId&&x.requestId));
  const expectedCodes={attack:'ATTACK_ACCEPTED',parry:'PARRY_ACCEPTED',correction:'CORRECTION_APPLIED'};
  const strata=countBy(actions,x=>[x.group,x.operation,x.tier].join(':'));
  const expectedStrata={};
  for(let group=0;group<2;group++)Object.assign(expectedStrata,{[group+':attack:normal']:rounds*4,
    [group+':parry:normal']:Math.ceil(rounds/2)*4,[group+':correction:normal']:Math.floor(rounds/2)*4});
  check('exact accepted item strata',equalMap(strata,expectedStrata),{strata,expectedStrata});
  check('accepted codes/no retries',actions.every(x=>x.ok===true&&x.code===expectedCodes[x.operation]&&!x.error&&
    x.controlled.scenario===p.scenario&&x.grantId===x.controlled.grant));
  const ledger=c.finalGrantLedger??[],consumed=ledger.filter(g=>g.consumed_at!==null);
  check('ledger debit counts',consumed.length===expectedItems&&new Set(consumed.map(g=>g.grant_id)).size===expectedItems);
  for(const g of consumed){
    const a=c.assignments.find(x=>x.after.grant_id===g.grant_id),cmd=actions.find(x=>x.controlled.grant===g.grant_id);
    check('ledger debit joins assigned grant and actual receipt',!!a&&!!cmd&&g.consumed_receipt_id===cmd.receiptId&&g.slot_index===null&&
      g.source_round===a?.round&&g.item_id===a?.after.item_id&&g.base_tier==='normal'&&g.owner_participant_id===a?.after.owner_participant_id&&
      g.owner_epoch===a?.after.owner_epoch&&g.granted_at===a?.after.granted_at&&Date.parse(g.consumed_at)>=Date.parse(a?.at));
  }
  check('round ledger complete',c.rounds.length===rounds&&c.rounds.every((r,i)=>r.round===i&&r.status==='completed'&&r.ledger?.length===16));
  check('natural grant origins only',ledger.every(g=>Number.isInteger(g.source_round)&&g.source_round>=0&&g.source_round<=48));
  if(!smoke){
    check('natural final supply retained',ledger.length===784&&ledger.filter(g=>g.source_round===48).length===16&&
      ledger.filter(g=>g.source_round===48).every(g=>g.consumed_at===null));
    const identities=new Set(ledger.map(g=>g.session_id+':'+g.owner_participant_id+':'+g.owner_epoch));
    check('all 16 actors have all 49 actual natural supply rounds',identities.size===16&&[...identities].every(id=>{
      const r=ledger.filter(g=>[g.session_id,g.owner_participant_id,g.owner_epoch].join(':')===id);
      return r.length===49&&new Set(r.map(g=>g.source_round)).size===49;
    }));
  }
  const moves=d.commands.filter(x=>x.phase==='active'&&x.operation==='normal_link'),expectedMoveN=smoke?7:146;
  const goodMoves=moves.filter(x=>x.code==='MOVED'&&x.ok&&!x.error&&!x.documentStale&&!x.targetSuperseded);
  const moveStrata=countBy(goodMoves,x=>[x.group,x.actor].join(':'));
  check('fixed completed move counts',moves.length===16*expectedMoveN&&goodMoves.length===moves.length&&
    Object.keys(moveStrata).length===16&&Object.values(moveStrata).every(n=>n===expectedMoveN));
  check('no active HTTP errors',d.http.filter(x=>x.phase==='active').every(x=>x.status===200&&!x.error));
  check('no driver/collector errors',d.errors.length===0&&d.collectorErrors.length===0&&c.errors.length===0);
  check('outer driver and cleanup passed',report.status===(smoke?'controlled_smoke_completed':'controlled_completed')&&
    report.errors.length===0&&report.collectorErrors.length===0&&report.catalogUnchanged===true&&report.schemaUnchanged===true&&
    report.originalNavigationUnchanged===true&&report.temporaryHttpProbe?.removed===true&&report.collectorsStopped===true&&
    report.childProcessesRemaining===0);
  check('no full-minute work gaps',d.coverageGaps.length===0);
  check('Realtime delivered without reconnect errors',d.realtime?.actors?.length===16&&d.realtime.actors.every(x=>x.validSignals>0&&x.activeChannelErrors===0));
  check('accepted Kion delivered to all recipients',d.realtime.kionDeliveries.every(x=>x.recipients.every(r=>r.received)));
  const first=d.memory[0]?.events,last=d.memory.at(-1)?.events;
  check('no memory limit or OOM event',!!first&&!!last&&['oom','oom_kill','max'].every(k=>last[k]===first[k]));
  check('no PostgreSQL restart',new Set(d.backends.map(x=>x.db.postmaster)).size===1);
  if(!smoke)check('all rooms completed once and retained terminal invariants',d.terminal.length===2&&d.terminal.every(t=>t.audit?.verified===true&&
    t.audit.after.phase==='finished'&&t.audit.after.results.rows===8&&t.audit.after.results.people===8&&t.audit.after.results.foreign===0&&
    JSON.stringify(t.audit.before.members)===JSON.stringify(t.audit.after.members)&&t.audit.before.receipts===t.audit.after.receipts));
  const memory=d.memory.filter(x=>x.phase==='active').map(x=>x.current/1048576);
  check('sufficient active memory observations',memory.length>=(smoke?200:5000));
  check('controlled gate status matches scope',smoke?d.status==='controlled_smoke_completed'&&!d.selectionEligible:
    d.status==='controlled_completed'&&d.controlledSelectionEligible===true&&d.selectionScope==='fixed-normal-ink-parry-correction-only');
  return {passed:!failures.length,smoke,naturalQualified:false,scope:'Fixed normal ink/parry/correction traffic only',
    sourceCommit:report.sourceCommit,packageSha256:report.releasePackage?.packageSha256,
    planSha256:p.sha256,pool:report.workload.pool,parryDiagnostic,parryResponseMode,
    parryTiming:{pairs:parryTimings.length,warningMissing:parryTimings.filter(t=>t.warningPresent===false).length,
      warningClosed:parryTimings.filter(t=>t.warningPresent===true&&t.canParry===false).length,
      defenseBeforeOtherAttacksComplete:parryTimings.filter(t=>Number.isFinite(t.barrierAtMs)&&t.defenseReadStartedAtMs<t.barrierAtMs).length,
      ownAttackToDefenseReadMs:summary(parryTimings.map(t=>t.defenseReadStartedAtMs-t.attackCompletedAtMs)),
      defenseReadMs:summary(parryTimings.map(t=>t.defenseReadCompletedAtMs-t.defenseReadStartedAtMs)),
      dueSlackAtDefenseSubmitMs:summary(parryTimings.map(t=>t.dueAtMs-t.defenseSubmittedAtMs)),
      parryClosedCommands:actions.filter(x=>x.operation==='parry'&&x.code==='PARRY_CLOSED').length},
    failures,counts:{assignments:c.assignments.length,items:actions.length,moves:goodMoves.length,
      allGrants:ledger.length,itemStrata:strata,moveStrata},metrics:{peakMemoryMiB:memory.length?Math.max(...memory):null,
      movementActionMs:summary(goodMoves.map(x=>x.actionMs)),movementDocumentReadyMs:summary(goodMoves.map(x=>x.documentReadyMs)),
      itemActionMs:Object.fromEntries(Object.keys(expectedCodes).map(k=>[k,summary(actions.filter(x=>x.operation===k).map(x=>x.actionMs))])),
      assignmentLagMs:summary(c.rounds.map(r=>r.assignmentCompletedAtMs-r.assignmentAtMs))}};
}

export function compareControlledReports(reports){
  assert.equal(reports.length,2);const audits=reports.map(auditControlledReport).sort((a,b)=>a.pool-b.pool);
  const failures=[];const check=(name,ok)=>{if(!ok)failures.push(name);};
  check('both independently pass',audits.every(x=>x.passed&&!x.smoke));
  check('pool4 and pool6',audits[0].pool===4&&audits[1].pool===6);
  check('non-diagnostic registered response mode',audits.every(x=>x.parryDiagnostic===null&&x.parryResponseMode==='global'));
  check('same source/package/plan',audits[0].sourceCommit===audits[1].sourceCommit&&audits[0].packageSha256===audits[1].packageSha256&&audits[0].planSha256===audits[1].planSha256);
  check('same actual item strata',equalMap(audits[0].counts.itemStrata,audits[1].counts.itemStrata));
  check('same actual movement strata',equalMap(audits[0].counts.moveStrata,audits[1].counts.moveStrata));
  return {passed:failures.length===0,scope:'Matched fixed normal ink/parry/correction pool comparison; no natural/enhanced-roulette qualification',
    naturalQualified:false,failures,audits};
}

if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]){
  assert.ok([1,2].includes(process.argv.length-2),'Usage: node scripts/s5-load-controlled-audit.mjs report.json [paired-report.json]');
  const reports=process.argv.slice(2).map(p=>JSON.parse(fs.readFileSync(p,'utf8')));
  const result=reports.length===1?auditControlledReport(reports[0]):compareControlledReports(reports);
  process.stdout.write(JSON.stringify(result,null,2)+'\n');if(!result.passed)process.exitCode=1;
}
