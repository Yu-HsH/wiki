// Disposable DB78 qualification only. Real authenticated HTTP and Realtime;
// no browser timing claim, endpoint override, clock/grant mutation or RNG replay.
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import {randomUUID, createHash} from 'node:crypto';
import {monitorEventLoopDelay} from 'node:perf_hooks';
import {setTimeout as sleep} from 'node:timers/promises';
import {createGroupItemsSession, sameGroupItemsScope, s4CensoredPageIds} from '../components/group-items-jungle/authoritySession.js';
import {PRODUCT_PROTOCOL, readProductRoom} from '../components/group-items-jungle/productContract.js';
import {createItemRaceReader} from '../services/itemRaceRecovery.js';
import {prepareMixedMaintenance} from './s5-mixed-maintenance.mjs';
import {monitorMemory} from './s5-load-memory.mjs';
import {openBackendReader} from './s5-load-backends.mjs';

const stateRpc='get_group_items_product_state_v1',roomRpc='get_group_items_product_room_v1';
const actionRpc='act_group_items_product_v1',documentRpc='get_group_items_product_document_v1';
const terminalCodes=new Set(['PRODUCT_MATCH_READ_ONLY','PRODUCT_MATCH_UNAVAILABLE','PRODUCT_MATCH_ENGINE_UNAVAILABLE',
  'PARTICIPANT_READ_ONLY','SESSION_TERMINAL','MATCH_FINISHED']);
const localRaceCodes=new Set(['STALE_DOCUMENT','ITEM_NOT_AVAILABLE','INVALID_TARGET','PARRY_NOT_AVAILABLE',
  'REQUEST_IN_FLIGHT','SESSION_READ_ONLY','REWARD_FIFO_REQUIRED','INVALID_MODIFIER_SELECTION']);
const stateEvidenceLimits=Object.freeze({recentResponsesPerActor:2,maxCaptures:16,maxCapturedJsonBytes:8*1024*1024});
const clean=error=>String(error?.message??error).replace(/\beyJ[\w-]*\.[\w-]+\.[\w-]+\b/g,'[JWT]')
  .replace(/https?:\/\/[^\s"'<>]+/g,'[URL]').replace(/\bBearer\s+\S+/gi,'Bearer [REDACTED]').slice(-1600);
const codeOf=(data,error)=>data?.body?.code??data?.code??
  (/^[A-Z][A-Z0-9_]+$/.test(error?.message??'')?error.message:error?.code??null);
const percentile=(values,p)=>{const v=values.filter(Number.isFinite).sort((a,b)=>a-b);return v.length?v[Math.max(0,Math.ceil(p*v.length)-1)]:null;};
const distribution=values=>({n:values.length,median:percentile(values,.5),p95:percentile(values,.95),p99:percentile(values,.99),max:values.length?Math.max(...values):null});
const cpu=()=>os.cpus().reduce((a,c)=>({idle:a.idle+c.times.idle,total:a.total+Object.values(c.times).reduce((s,v)=>s+v,0)}),{idle:0,total:0});
const frameOf=s=>({pageId:s.currentPageId,revisionId:s.currentRevisionId,snapshotId:s.currentSnapshotId,progressVersion:String(s.progressVersion)});
const frameKey=s=>JSON.stringify(frameOf(s));
const journal=()=>{const entries=new Map();return {
  add:(key,id)=>{if(!entries.has(key))entries.set(key,new Set());entries.get(key).add(id);},
  remove:(key,id)=>entries.get(key)?.delete(id),list:key=>[...(entries.get(key)??[])],
};};

export async function dualRooms({fixtures,report,callRpc,admin,until,q,sqlAsync,jsonAsync,save,Connection,container,command}){
  const e=process.env;
  assert.deepEqual([e.GITHUB_ACTIONS,e.GITHUB_EVENT_NAME,e.GITHUB_REPOSITORY,e.GITHUB_REF,e.S5_INTEGRATED,e.LOAD_CELL,e.LOAD_DB,e.S5_DUAL_ROOMS],
    ['true','push','Yu-HsH/wiki','refs/heads/investigate/s5-db78-load-20261211','1','C','78','1']);
  assert.deepEqual(process.argv.slice(2),['--local-only','--load=C','--db=78']);
  assert.ok(['8x2','4x4'].includes(e.S5_TOPOLOGY));
  assert.ok(['4','6'].includes(e.S5_REST_POOL));
  assert.ok(!e.S5_WAIT_ROOMS&&!e.S5_ROOMS_HTTP&&!e.S5_PAIRED_INK&&!e.S5_ROOM_REUSE);
  assert.equal(report.sourceCommit,e.GITHUB_SHA);assert.equal(typeof callRpc,'function');
  assert.equal(container,'supabase_db_wiki-packet13-r2-clean158');
  const seconds=Number(e.S5_DUAL_SECONDS||1200);assert.ok([60,1200].includes(seconds));
  const smoke=seconds===60,players=Number(e.S5_TOPOLOGY[0]),rooms=Number(e.S5_TOPOLOGY[2]);
  const controlledMode=e.S5_DUAL_CONTROLLED==='1';
  assert.ok(!e.S5_DUAL_CONTROLLED||controlledMode);
  assert.ok(!e.S5_CONTROLLED_PARRY_DIAGNOSTIC||controlledMode&&smoke);
  if(controlledMode){
    assert.equal(e.S5_TOPOLOGY,'8x2');assert.equal(e.S5_DUAL_ARM,'readonly_sql');
    assert.equal(report.releasePackage?.state,'installed');
    assert.equal(report.releasePackage.metadataVerified,true);
    assert.equal(report.releasePackage.verifiedFunctionCount,16);
  }
  const expectedHistoryCount=report.releasePackage?.migrationCount??78;
  assert.equal(fixtures.length,rooms);assert.ok(fixtures.every(f=>f.users.length===players));
  assert.equal(new Set(fixtures.flatMap(f=>f.users.map(u=>u.id))).size,16);
  assert.equal(await jsonAsync(`SELECT to_jsonb(inet_server_addr() IS NULL AND current_database()='postgres'
    AND current_setting('app.s5_latency_profile')='local-only' AND current_setting('server_version')='17.6'
    AND (SELECT count(*) FROM supabase_migrations.schema_migrations)=${expectedHistoryCount}
    AND (SELECT count(*) FROM ink_product.rooms)=${rooms}
    AND (SELECT count(*) FROM ink_product.rooms WHERE id IN (${fixtures.map(f=>q(f.room)).join(',')})
      AND phase='waiting' AND ink_product.is_next_v1(id))=${rooms});`),true);
  const out=report.dualRooms={version:2,status:'preparing',smoke,selectionEligible:false,startedAtMs:Date.now(),
    http:[],commands:[],offers:[],signals:[],channels:[],kion:[],kionFrames:[],states:[],documents:[],
    memory:[],backends:[],host:[],errors:[],collectorErrors:[],coverage:[],terminal:[],runtime:{},readTriggers:{},
    stateFailureEvidence:{version:1,limits:{...stateEvidenceLimits},captureAttempts:0,capturedJsonBytes:0,
      droppedCaptures:0,droppedResponses:0,droppedByReason:{captureLimit:0,byteLimit:0,serializationError:0},captures:[],
      association:'Recent STATE response ring only; concurrent session reads mean these are not guaranteed to be the exact rejected envelope. Re-run the unchanged production parser offline.',
      byteAccounting:'Sum of UTF-8 bytes of each compact JSON capture; omitted envelopes are marked, never partially truncated. Request headers are not captured.'}};
  report.mode='DB78-sustained-multiroom-http-realtime';
  report.workload={clients:16,rooms,players,topology:e.S5_TOPOLOGY,pool:Number(e.S5_REST_POOL),
    arm:e.S5_DUAL_ARM??e.S5_ROULETTE_ROOMS??'recorded-function-hashes',seconds,smoke,naturalItemsOnly:true,forcedFrame:e.S5_FORCED_FRAME==='1',
    heartbeatMs:4500,fallbackMs:3000,moveIntervalMs:8000,itemAttemptIntervalMs:5000,kionPerRoomMs:30000,
    reader:'production createItemRaceReader and createGroupItemsSession',memorySampleMs:200,backendSampleMs:5000};
  report.limitations=[
    'Authenticated HTTP and real recipient-scoped Realtime on one isolated runner. No browser, DOM, paint, external Wikipedia latency or human reaction-time claim.',
    'The driver imports the production authority payload builder, scope parser and singleflight/trailing reader. It approximates paired ROOM+STATE invalidation, heartbeat, due boundaries and post-action refresh.',
    'All accounts remain visible and connected unless an actual channel error occurs. No hidden-tab, intentional outage, reconnect fault or client-device benchmark.',
    'Natural grants, RNG, rules and 20-minute session clocks are unchanged. No grants are converted/refilled or hands cleared. Reactive inventories can create reported item-coverage gaps.',
    'Ordinary movement, item and Kion offers use one bounded scheduled-action lane per actor; production reaction actions may overlap. This is a conservative bot schedule, not exact UI concurrency. Busy/unavailable offers remain recorded.',
    'Document responses are prepared local 870-link fixtures. They are fetched for changed authority frames; no HTML rendering cost is measured.',
    'Initial preparation uses public host moves to prepare the same safe cached closure. Startup memory is retained; active-workload timings identify their later epoch explicitly.',
    'Different jobs have independent natural random outcomes. Compare item/tier/outcome strata and actual accepted work; this is not paired RNG.',
    'Cgroup memory samples are lower bounds on instantaneous peaks. Per-backend anonymous RSS is attributed by PID and start identity; RssAnon is not proven unique/private memory and is not summed as such.',
    'Unexpected STATE reader failures retain bounded recent response evidence, not an assertion that a particular saved envelope caused the error. Capture omissions remain counted and the original failure still blocks selection.',
    smoke?'60-second smoke only: does not cross the prior 19.5-minute failure horizon or natural terminal settlement.':'The active schedule ends at the natural 20-minute server deadline; terminal reads and a fixed idle tail are retained separately.'
  ];
  if(controlledMode){
    report.mode='packaged-controlled-multiroom-http-realtime';
    Object.assign(report.workload,{naturalItemsOnly:false,controlledFixture:true,
      itemCatalog:['ink','parry','correction'],selectionScope:'fixed-normal-ink-parry-correction-only'});
    report.limitations=report.limitations.filter(x=>!x.startsWith('Natural grants, RNG, rules')&&!x.startsWith('Different jobs have independent natural')
      &&!x.startsWith('Ordinary movement, item and Kion offers use one bounded'));
    report.limitations.push('Controlled fixture selected: item/tier may be assigned once to each naturally supplied unconsumed grant. This is not a natural-grant or enhanced-roulette qualification.');
  }
  let phase='setup',stopped=false,quiescing=false,collectorsStopped=false,maintenance,observer,controlled,controlledTask;
  const actors=[],tasks=new Set(),collectorTasks=[];
  const loopLag=monitorEventLoopDelay({resolution:20});loopLag.enable();
  const track=promise=>{tasks.add(promise);promise.finally(()=>tasks.delete(promise)).catch(()=>{});return promise;};
  const fail=(kind,error,extra={})=>{out.errors.push({atMs:Date.now(),phase,kind,error:clean(error),...extra});};
  const bound=f=>({p_room:f.room,p_session:f.session,p_binding:f.binding});
  const terminalWindow=f=>Boolean(f.endAtMs&&Date.now()>=f.endAtMs);

  function captureStateFailure(a,error){
    const evidence=out.stateFailureEvidence,ring=a.stateResponseRing??[],limits=evidence.limits;
    evidence.captureAttempts++;
    const drop=reason=>{evidence.droppedCaptures++;evidence.droppedResponses+=ring.length;evidence.droppedByReason[reason]++;
      return {status:'dropped',reason,captureAttempt:evidence.captureAttempts,recentResponseCount:ring.length};};
    if(evidence.captures.length>=limits.maxCaptures)return drop('captureLimit');
    if(evidence.capturedJsonBytes>=limits.maxCapturedJsonBytes)return drop('byteLimit');
    try{
      const capture={captureAttempt:evidence.captureAttempts,atMs:Date.now(),phase,group:a.f.group,actor:a.i,
        error:clean(error),stack:clean(error?.stack??error),association:'recent-responses-not-guaranteed-offending',
        readerAttempt:a.lastStateReadAttempt??null,originalRecentResponseCount:ring.length,
        recentResponses:ring.map(item=>({...item,http:{...item.http}})),omittedEnvelopes:0};
      let serialized,bytes;
      for(;;){
        serialized=JSON.stringify(capture);bytes=Buffer.byteLength(serialized);
        if(evidence.capturedJsonBytes+bytes<=limits.maxCapturedJsonBytes)break;
        // Keep whole envelopes only. If needed, omit the older response first;
        // the remaining recent response is still not asserted to be offending.
        const oldest=capture.recentResponses.find(item=>Object.hasOwn(item,'envelope'));
        if(!oldest)return drop('byteLimit');
        oldest.envelopeOmitted={reason:'capture-byte-limit',jsonBytes:Buffer.byteLength(JSON.stringify(oldest.envelope))};
        delete oldest.envelope;capture.omittedEnvelopes++;
      }
      // Serialization/cloning happens on failures only. The reviewed production
      // reader does not mutate the transport envelope; normal reads keep only
      // the two existing response object references without a second parse.
      const index=evidence.captures.length;
      evidence.captures.push(JSON.parse(serialized));evidence.capturedJsonBytes+=bytes;
      evidence.droppedResponses+=capture.omittedEnvelopes;
      return {status:'captured',index,captureAttempt:evidence.captureAttempts,bytes,
        savedEnvelopes:ring.length-capture.omittedEnvelopes,omittedEnvelopes:capture.omittedEnvelopes};
    }catch(captureError){const result=drop('serializationError');return {...result,error:clean(captureError)};}
  }

  async function rpc(a,name,args,{signal,source='driver',allowError=false}={}){
    const client=a?.user?.client??a,started=performance.now(),atMs=Date.now();
    let r;
    try{r=await client.rpc(name,args).abortSignal(signal?AbortSignal.any([signal,AbortSignal.timeout(8000)]):AbortSignal.timeout(8000));}
    catch(error){r={data:null,error:{code:error.name??'FETCH_ERROR',message:clean(error)},status:0};}
    const code=codeOf(r.data,r.error);
    const row={atMs,endAtMs:Date.now(),elapsedMs:performance.now()-started,phase,group:a?.f?.group??null,
      actor:a?.i??null,name,source,status:r.status??null,code,ok:r.data?.body?.ok??r.data?.ok??r.data?.accepted??!r.error};
    if(r.error)row.error={code:r.error.code??null,message:clean(r.error)};
    if(args.p_operation)row.operation=args.p_operation;
    if(args.p_request)row.requestId=args.p_request;
    row.terminalWindow=a?.f?terminalWindow(a.f):false;
    const httpIndex=out.http.push(row)-1;
    if(r.error){
      const expectedTerminal=row.terminalWindow&&(terminalCodes.has(code)||(name===documentRpc&&code==='PRODUCT_DOCUMENT_UNAVAILABLE'));
      row.expectedTerminal=expectedTerminal;
      if(!allowError&&!expectedTerminal&&!stopped)fail('rpc',r.error,{group:row.group,actor:row.actor,name,status:row.status,code});
      const err=new Error(code??clean(r.error));err.code=code;err.status=r.status;err.expectedTerminal=expectedTerminal;err.rpcRecorded=true;throw err;
    }
    return {data:r.data,row,httpIndex};
  }
  async function readRoom(a,source='room'){
    const {data}=await rpc(a,roomRpc,{p_room:a.f.room,p_binding:a.f.binding},{source});
    a.room=readProductRoom(data,{roomId:a.f.room,actorId:a.user.id,binding:a.f.binding},a.room??null);
    return a.room;
  }
  function bump(a,type){const key=[a.f.group,a.i,type].join(':');out.readTriggers[key]=(out.readTriggers[key]??0)+1;}
  function background(a,promise,kind){track(Promise.resolve(promise).catch(error=>{
    if(!stopped&&!error.rpcRecorded&&!error.expectedTerminal)fail(kind,error,{group:a.f.group,actor:a.i});
  }));}
  function nowFor(a){const state=a.session?.snapshot();return state?.presentation?.serverObservedAt==null?Date.now():
    state.presentation.serverObservedAt+Math.max(0,performance.now()-(a.stateObservedAt??performance.now()));}
  function activeEffects(a){const s=a.session.snapshot(),at=nowFor(a);return [...(s?.itemEffects??[]),...(s?.presentation?.projection?.effects??[])]
    .filter(x=>x.startsAt<=at&&at<x.expiresAt);}
  function unavailable(a,operation){
    const s=a.session?.snapshot();if(!s||s.terminal||a.room?.phase!=='playing')return 'not-playing';
    if(!a.connected)return 'signal-disconnected';
    const effects=activeEffects(a);
    if(operation!=='correction'&&effects.some(x=>x.kind==='stun'))return 'stunned';
    if(!['normal_link','correction'].includes(operation)&&effects.some(x=>x.kind==='thunder_seal'))return 'item-sealed';
    return null;
  }
  async function document(a,state){
    if(!state||state.terminal)return null;
    const key=frameKey(state.self);if(a.document?.key===key)return a.document;
    if(a.documentPending.has(key))return a.documentPending.get(key);
    const job=(async()=>{
      const frame=frameOf(state.self),start=performance.now();
      const {data,row}=await rpc(a,documentRpc,{...bound(a.f),p_frame:frame},{source:'changed-frame',allowError:true});
      assert.ok(sameGroupItemsScope(data.scope,a.scope),'document scope');
      for(const [k,v]of Object.entries(frame))assert.equal(data.body[k],v,'document '+k);
      assert.ok(data.body.documentHtml?.length,'prepared document HTML');assert.equal(data.body.links.length,870);
      const result={key,frame,atMs:row.endAtMs,elapsedMs:performance.now()-start,bytes:Buffer.byteLength(data.body.documentHtml)};
      out.documents.push({group:a.f.group,actor:a.i,...result});
      // A late response for an obsolete frame never replaces the current document.
      if(a.session.snapshot()?.self&&frameKey(a.session.snapshot().self)===key)a.document=result;
      return result;
    })().catch(error=>{
      if(error.code==='STALE_DOCUMENT'||error.message==='STALE_DOCUMENT')return {key,stale:true};
      if(!stopped&&!error.expectedTerminal)fail('document',error,{group:a.f.group,actor:a.i});
      throw error;
    }).finally(()=>a.documentPending.delete(key));
    a.documentPending.set(key,job);return job;
  }
  function dueTimer(a){
    clearTimeout(a.dueTimer);if(stopped||quiescing||!a.connected)return;
    const s=a.session.snapshot();if(!s||s.terminal)return;
    const nextRound=s.supply?Number(s.supply.lastClosedRound)+1:0;
    const supplyAt=nextRound===0?a.f.startAtMs:a.f.startAtMs+(20+(nextRound-1)*25)*1000;
    const at=s.presentation.serverObservedAt;
    const dates=s.warnings.map(x=>x.dueAt);if(supplyAt<a.f.endAtMs)dates.push(supplyAt);
    const next=Math.min(...dates.filter(x=>x>at));
    if(Number.isFinite(next))a.dueTimer=setTimeout(()=>{
      bump(a,'due');background(a,a.readState({trailing:true}),'due-read');
    },Math.max(0,next-nowFor(a)+80));
  }
  function initializeActor(a){
    const room=a.room;a.scope={mode:'group_items',protocol:PRODUCT_PROTOCOL,sessionId:a.f.session,
      binding:a.f.binding,actorId:a.user.id,participantId:room.participantId,ownerEpoch:room.ownerEpoch};
    a.abort=new AbortController();a.documentPending=new Map();a.needsRecovery=true;a.pending=false;a.reactionPending=false;
    a.seenWarnings=new Set();a.normalMoves=0;a.itemCursor=0;a.itemAttempts=0;a.kionSeen=new Set();a.connected=false;a.kionConnected=false;a.commandRows=new Map();
    a.stateResponseRing=[];a.stateReadSequence=0;a.lastStateReadAttempt=null;
    const transport={
      state:async(_scope,signal)=>{
        const self=a.session?.snapshot()?.self,priorAcceptedSelf=self?{...self}:null;
        const {data,row,httpIndex}=await rpc(a,stateRpc,bound(a.f),{signal,source:a.stateSource??'state'});
        a.stateResponseRing.push({httpIndex,http:row,envelope:data,priorAcceptedSelf,
          readerAttemptSequenceObserved:a.lastStateReadAttempt?.sequence??null});
        if(a.stateResponseRing.length>stateEvidenceLimits.recentResponsesPerActor)a.stateResponseRing.shift();
        a.lastStateHttp=row;return data;
      },
      act:async(_scope,c)=>{
        a.lastCommand=c;
        const row=a.commandRows.get(c.operation);if(row)Object.assign(row,{requestId:c.requestId,grantId:c.payload.grantId??null});
        return (await rpc(a,actionRpc,{...bound(a.f),p_request:c.requestId,p_operation:c.operation,p_payload:c.payload},{source:'action'})).data;
      },
      receipt:async(_scope,requestId,signal)=>(await rpc(a,'get_group_items_product_receipt_v1',{...bound(a.f),p_request:requestId},{signal,source:'recovery'})).data,
    };
    a.session=createGroupItemsSession({scope:a.scope,transport,journal:journal(),makeRequestId:randomUUID});
    a.readRoom=createItemRaceReader(()=>readRoom(a,a.roomSource??'reader'),a.abort.signal,{timeoutMs:0,
      onError:error=>{if(!error.rpcRecorded&&!error.expectedTerminal&&!stopped)fail('room-reader',error,{group:a.f.group,actor:a.i});}});
    a.readState=createItemRaceReader(async signal=>{
      const recovering=a.needsRecovery;a.needsRecovery=false;
      const priorSelf=a.session.snapshot()?.self;
      a.lastStateReadAttempt={sequence:++a.stateReadSequence,startedAtMs:Date.now(),recovering,
        priorAcceptedSelf:priorSelf?{...priorSelf}:null};
      if(recovering)await a.session.recover({signal});else await a.session.refresh({signal});
      const s=a.session.snapshot();a.stateObservedAt=performance.now();
      if(s&&!s.terminal){
        out.states.push({atMs:Date.now(),group:a.f.group,actor:a.i,progressVersion:s.self.progressVersion,
          inventoryVersion:s.self.inventoryVersion,stateRevision:String(s.presentation.stateRevision),
          recipientEventSeq:String(s.presentation.recipientEventSeq),inventory:s.inventory.map(g=>({grantId:g.grantId,itemId:g.itemId,tier:g.effectiveTier})),
          warnings:s.warnings.length,round:s.supply?.lastClosedRound??null});
        background(a,document(a,s),'state-document');dueTimer(a);
      }
      return s;
    },a.abort.signal,{timeoutMs:0,onError:error=>{
      a.needsRecovery=true;
      if(!error.rpcRecorded&&!error.expectedTerminal&&!stopped)fail('state-reader',error,
        {group:a.f.group,actor:a.i,stateFailureEvidence:captureStateFailure(a,error)});
    }});
    a.invalidate=(source,recovering=false)=>{
      if(stopped||quiescing||a.abort.signal.aborted)return;
      bump(a,source);a.roomSource=source;a.stateSource=source;a.needsRecovery||=recovering;
      const trailing=['websocket','resume','subscribed'].includes(source);
      background(a,a.readRoom({trailing}),'room-refresh');
      if(a.connected||source==='polling')background(a,a.readState({trailing}),'state-refresh');
    };
    a.channel=a.user.client.channel('dual-signals:'+a.f.room+':'+a.user.id)
      .on('postgres_changes',{event:'*',schema:'ink_product_events',table:'signals_v1',filter:'recipient_id=eq.'+a.user.id},change=>{
        if(stopped||!change.new)return;
        const row=change.new,valid=row.room_id===a.f.room&&row.recipient_id===a.user.id;
        out.signals.push({atMs:Date.now(),group:a.f.group,actor:a.i,valid,version:row.version??null});
        if(!valid){fail('signal-scope','cross-room or recipient signal',{group:a.f.group,actor:a.i});return;}
        a.invalidate('websocket');
      }).subscribe(status=>{
        if(stopped)return;out.channels.push({atMs:Date.now(),phase,group:a.f.group,actor:a.i,kind:'signal',status});
        const connected=status==='SUBSCRIBED';if(a.connected===connected)return;
        a.connected=connected;a.invalidate(connected?'subscribed':'polling',true);
      });
    const backfill=()=>background(a,rpc(a,'get_group_items_kion_v1',{p_room:a.f.room},{source:'kion-backfill'}),'kion-backfill');
    a.kionChannel=a.user.client.channel('dual-kion:'+a.f.room+':'+a.user.id)
      .on('postgres_changes',{event:'*',schema:'ink_product_events',table:'emotes_v1',filter:'recipient_id=eq.'+a.user.id},change=>{
        if(stopped||!change.new)return;const row=change.new;
        const valid=row.room_id===a.f.room&&row.recipient_id===a.user.id;
        out.kionFrames.push({atMs:Date.now(),group:a.f.group,actor:a.i,valid,sender:row.sender_participant_id??null,
          emoteId:row.emote_id??null,sentAt:row.sent_at??null});
        if(!valid)fail('kion-scope','cross-room or recipient emote',{group:a.f.group,actor:a.i});
      }).subscribe(status=>{
        if(stopped)return;out.channels.push({atMs:Date.now(),phase,group:a.f.group,actor:a.i,kind:'kion',status});
        a.kionConnected=status==='SUBSCRIBED';
        clearTimeout(a.kionTimer);if(status==='SUBSCRIBED'&&!quiescing){backfill();a.kionTimer=setTimeout(backfill,4000);}
      });
    a.heartbeat=setInterval(()=>{if(a.connected&&a.room?.phase!=='finished')a.invalidate('heartbeat');},4500);
    a.fallback=setInterval(()=>{if(!a.connected&&a.room?.phase!=='finished')a.invalidate('polling');},3000);
    background(a,a.readState(),'initial-state');
  }
  async function perform(a,operation,input,offer={}){
    const started=performance.now(),atMs=Date.now(),before=a.session.snapshot();
    const row={group:a.f.group,actor:a.i,phase,operation,atMs,scheduledAtMs:offer.scheduledAtMs??atMs,
      scheduleLagMs:atMs-(offer.scheduledAtMs??atMs),itemId:offer.itemId??null,tier:offer.tier??null};
    if(offer.controlled)row.controlled={...offer.controlled};
    out.commands.push(row);a.commandRows.set(operation,row);
    try{
      const receipt=await a.session.dispatch(operation,input);row.actionMs=performance.now()-started;
      row.requestId=receipt?.requestId??a.lastCommand?.requestId;row.code=receipt?.code??null;row.ok=receipt?.ok??false;
      row.receiptId=receipt?.receiptId??null;
      if(receipt?.code==='MOVED')a.normalMoves++;
      a.stateSource='post-action';bump(a,'post-action');
      await a.readState({trailing:true});row.stateReadyMs=performance.now()-started;
      const latest=a.session.snapshot();
      if(latest&&!latest.terminal){
        const doc=await document(a,latest);row.documentReadyMs=performance.now()-started;
        row.documentStale=doc?.stale??false;row.finalProgressVersion=latest.self.progressVersion;
        if(operation==='normal_link'&&row.code==='MOVED'&&before?.self){
          assert.ok(BigInt(latest.self.progressVersion)>BigInt(before.self.progressVersion),'successful move appears in refreshed authority');
          row.targetSuperseded=String(latest.self.currentPageId)!==String(input.targetPageId);
        }
      }
      row.totalMs=performance.now()-started;row.offeredToCompleteMs=Date.now()-row.scheduledAtMs;
      return receipt;
    }catch(error){
      row.error=clean(error);row.code=error.code??error.message;row.totalMs=performance.now()-started;
      row.localRejection=!error.rpcRecorded&&localRaceCodes.has(row.code);
      row.expectedTerminal=Boolean(error.expectedTerminal||terminalWindow(a.f)&&terminalCodes.has(row.code));
      if(!row.localRejection&&!row.expectedTerminal&&!error.rpcRecorded&&!stopped)fail('command',error,{group:a.f.group,actor:a.i,operation});
      if(error.rpcRecorded&&!row.expectedTerminal){a.needsRecovery=true;background(a,a.readState({trailing:true}),'uncertain-recovery');}
      return null;
    }finally{row.endedAtMs=Date.now();if(a.commandRows.get(operation)===row)a.commandRows.delete(operation);}
  }
  function offer(a,kind,scheduledAtMs){const row={group:a.f.group,actor:a.i,kind,scheduledAtMs,observedAtMs:Date.now(),phase};out.offers.push(row);return row;}
  async function move(a,row){
    const unavailableReason=unavailable(a,'normal_link');if(unavailableReason){row.skipped=unavailableReason;return;}
    const s=a.session.snapshot(),blocked=new Set(s4CensoredPageIds(s.itemEffects,nowFor(a)));
    const target=[...a.f.loops,...a.f.cached].find(t=>t.page!==String(s.self.currentPageId)&&!blocked.has(t.page));
    if(!target){row.skipped='no-enabled-prepared-link';return;}
    row.submitted=true;
    await perform(a,'normal_link',{pageId:s.self.currentPageId,revisionId:s.self.currentRevisionId,
      snapshotId:s.self.currentSnapshotId,targetPageId:target.page,targetSnapshotId:target.publicId},row);
  }
  async function claimReward(a,row){
    const s=a.session.snapshot();if(!s||s.terminal||s.inventory.length>=2)return false;
    const head=s.s5.jokerOffers.flatMap(o=>o.candidates).sort((x,y)=>x.sequence-y.sequence)[0];
    if(!head)return false;row.submitted=true;row.reward=true;
    await perform(a,'reward_claim',{candidateId:head.candidateId},row);return true;
  }
  async function item(a,row){
    const s=a.session.snapshot();if(!s||s.terminal){row.skipped='no-state';return;}
    row.hand=s.inventory.map(g=>({itemId:g.itemId,tier:g.effectiveTier}));
    const candidates=s.inventory.map((_,n)=>s.inventory[(a.itemCursor+n)%s.inventory.length]);
    const reasons=[];
    for(const grant of candidates){
      const operation=grant.action;
      if(operation==='parry'){reasons.push('parry-awaits-warning');continue;}
      const blocked=unavailable(a,operation);if(blocked){reasons.push(blocked);continue;}
      if(operation==='correction'&&!activeEffects(a).some(x=>x.kind!=='correction_protection')){reasons.push('correction-awaits-effect');continue;}
      if(operation==='undo'&&!a.normalMoves){reasons.push('undo-awaits-observed-move');continue;}
      if((operation==='lost_link'||operation==='roulette'&&grant.effectiveTier==='enhanced')&&!a.f.closureVerified){reasons.push('unverified-navigation-closure');continue;}
      const targets=s.targets.filter(t=>t.eligible).sort((x,y)=>x.participantId.localeCompare(y.participantId));
      const otherStates=actors.filter(x=>x.f===a.f&&x!==a).map(x=>x.session.snapshot()).filter(x=>x&&!x.terminal);
      if(operation==='cannon'){
        const allowed=new Set(otherStates.filter(x=>x.self.currentPageId!==s.self.currentPageId).map(x=>x.self.participantId));
        for(let i=targets.length-1;i>=0;i--)if(!allowed.has(targets[i].participantId))targets.splice(i,1);
      }
      const target=targets[a.itemAttempts%Math.max(1,targets.length)];
      const needsTarget=['attack','censor','trap_options','lost_link','weakening','thunder','thief','cannon'].includes(operation);
      if(needsTarget&&!target){reasons.push('no-eligible-target');continue;}
      const input={grantId:grant.grantId};if(needsTarget)input.targetIds=[target.participantId];
      if(operation==='enhancement'){
        const eligible=s.inventory.filter(g=>g.grantId!==grant.grantId&&!g.modifierKinds.includes('enhancement'));
        input.targetGrantIds=eligible.slice(0,grant.effectiveTier==='enhanced'?2:1).map(g=>g.grantId);
      }
      a.itemAttempts++;a.itemCursor=(s.inventory.indexOf(grant)+1)%Math.max(1,s.inventory.length);
      Object.assign(row,{submitted:true,itemId:grant.itemId,tier:grant.effectiveTier});
      const receipt=await perform(a,operation,input,row);
      if(operation==='trap_options'&&receipt?.code==='TRAP_OPTIONS'){
        const option=receipt.options?.[0];
        if(option)await perform(a,'trap_install',{...input,selectionToken:option.selectionToken},{...row,scheduledAtMs:Date.now()});
      }
      if(operation==='search'){
        const latest=a.session.snapshot();
        if(latest?.s5?.search?.remainingSuccesses)await perform(a,'search_execute',{
          windowId:latest.s5.search.windowId,query:'연결 문서'},{...row,scheduledAtMs:Date.now()});
      }
      await claimReward(a,{...row,scheduledAtMs:Date.now()});return;
    }
    if(!await claimReward(a,row))row.skipped=reasons.length?[...new Set(reasons)].join(','):'empty-hand';
  }
  async function reaction(a){
    if(a.reactionPending||unavailable(a,'parry'))return;
    const s=a.session.snapshot(),warning=s.warnings.find(w=>w.canParry&&w.dueAt>nowFor(a)&&!a.seenWarnings.has(w.childId));
    if(!warning)return;
    a.seenWarnings.add(warning.childId);a.reactionPending=true;
    const row=offer(a,'reaction',Date.now());row.submitted=true;row.warningDueAt=warning.dueAt;
    try{await perform(a,'parry',{childId:warning.childId},row);}finally{a.reactionPending=false;}
  }
  async function sendKion(a,row){
    if(unavailable(a,'normal_link')){row.skipped='not-active';return;}
    const {data,rpcRow}=await rpc(a,'send_group_items_kion_v1',{p_room:a.f.room,p_emote_id:'hello'},{source:'scheduled-kion'}).then(x=>({data:x.data,rpcRow:x.row}));
    if(data.accepted){assert.equal(data.event?.room_id,a.f.room);assert.equal(data.event?.recipient_id,a.user.id);
      assert.equal(data.event?.sender_participant_id,a.scope.participantId);}
    row.submitted=true;out.kion.push({group:a.f.group,actor:a.i,atMs:rpcRow.atMs,scheduledAtMs:row.scheduledAtMs,
      accepted:data.accepted===true,code:data.code??null,event:data.event??null,elapsedMs:rpcRow.elapsedMs});
  }
  async function audit(f){return jsonAsync(`SELECT jsonb_build_object('at',clock_timestamp(),'phase',r.phase,
    'session',r.session_id,'roomVersion',r.version,
    'results',(SELECT jsonb_build_object('rows',count(*),'people',count(DISTINCT participant_id),
      'foreign',count(*) FILTER(WHERE NOT EXISTS(SELECT FROM ink_product.members m WHERE m.room_id=r.id
        AND m.participant_id=x.participant_id AND m.actor_id IN (${f.users.map(u=>q(u.id)).join(',')}))))
      FROM ink_product.results x WHERE x.room_id=r.id),
    'members',(SELECT jsonb_agg(jsonb_build_object('actor',m.actor_id,'participant',m.participant_id,'status',m.status,
      'progress',m.progress_version,'snapshot',m.snapshot_id) ORDER BY m.actor_id) FROM ink_product.members m WHERE m.room_id=r.id),
    'receipts',(SELECT count(*) FROM ink_product.match_receipts WHERE room_id=r.id),
    'consumption',(SELECT coalesce(jsonb_agg(jsonb_build_object('grant',g.grant_id,'item',g.item_id,'at',g.consumed_at,
      'receipt',g.consumed_receipt_id,'automatic',EXISTS(SELECT FROM ink_product_engine.ink_s5_phase1_auto_v1 v
        WHERE v.session_id=g.session_id AND v.virtual_grant=g.grant_id)) ORDER BY g.consumed_at),'[]')
      FROM ink_product_engine.ink_grants_v1 g WHERE session_id=r.session_id AND consumed_at IS NOT NULL))
    FROM ink_product.rooms r WHERE r.id=${q(f.room)};`);}
  async function collectors(){
    const memory=await monitorMemory(container,command),backend=await openBackendReader(container,command);
    observer=new Connection('dual-observer');
    await observer.exec("SET application_name='s5_dual_readonly_observer'; SET default_transaction_read_only=on;");
    let priorCpu=cpu(),previous=Date.now();
    collectorTasks.push((async()=>{while(!collectorsStopped){const start=performance.now();try{out.memory.push({...await memory(),phase});}
      catch(error){out.collectorErrors.push({kind:'memory',atMs:Date.now(),error:clean(error)});}await sleep(Math.max(1,200-(performance.now()-start)));}})());
    collectorTasks.push((async()=>{while(!collectorsStopped){const start=performance.now();try{
      const processRows=await backend();
      const db=JSON.parse(await observer.exec(`SELECT jsonb_build_object('at',clock_timestamp(),'postmaster',pg_postmaster_start_time(),
        'backends',(SELECT coalesce(jsonb_agg(jsonb_build_object('pid',pid,'role',usename,'application',application_name,
          'type',backend_type,'state',state,'waitType',wait_event_type,'wait',wait_event,'start',backend_start)),'[]')
          FROM pg_stat_activity WHERE datname=current_database()));`));
      out.backends.push({phase,processes:processRows,db});
      const currentCpu=cpu(),atMs=Date.now();out.host.push({atMs,phase,intervalMs:atMs-previous,
        cpuBusyPct:100*(1-(currentCpu.idle-priorCpu.idle)/(currentCpu.total-priorCpu.total)),freeMemory:os.freemem(),
        driver:process.memoryUsage(),eventLoopP95Ms:loopLag.percentile(95)/1e6,eventLoopMaxMs:loopLag.max/1e6});
      loopLag.reset();priorCpu=currentCpu;previous=atMs;
    }catch(error){out.collectorErrors.push({kind:'backend',atMs:Date.now(),error:clean(error)});}await sleep(Math.max(1,5000-(performance.now()-start)));}})());
  }
  async function runtimeProof(){
    const rest='supabase_rest_wiki-packet13-r2-clean158';
    const info=JSON.parse(await command('docker',['inspect','--format','{{json .}}',rest]));
    assert.equal(info.Name,'/'+rest);
    const stack=JSON.parse(fs.readFileSync(new URL('../test-results/s5-load-stack/proof.json',import.meta.url),'utf8'));
    assert.equal(stack.commit,report.sourceCommit);assert.equal(stack.commit,e.GITHUB_SHA);
    assert.equal(stack.restPool?.pool,Number(e.S5_REST_POOL));assert.equal(stack.restPool?.verified,true);
    assert.equal(stack.restPool?.isolated,true);assert.equal(stack.restPool?.onlyPoolChanged,true);
    const expectedImage=stack.restPool.image;
    assert.match(expectedImage,/^(public\.ecr\.aws|ghcr\.io)\/supabase\/postgrest:v16\.1$/);
    assert.match(info.Image,/^sha256:[0-9a-f]{64}$/);
    // The guarded pool recreator deliberately uses the original immutable image
    // ID in Config.Image. Resolve both that ID and the independently proved tag;
    // accepting an arbitrary sha256-looking configuration would not be a proof.
    const [actualImage,taggedImage]=await Promise.all([
      command('docker',['image','inspect','--format','{{json .}}',info.Image]).then(JSON.parse),
      command('docker',['image','inspect','--format','{{json .}}',expectedImage]).then(JSON.parse),
    ]);
    assert.equal(actualImage.Id,info.Image);assert.equal(taggedImage.Id,info.Image);
    assert.ok(actualImage.RepoTags?.includes(expectedImage));assert.ok(taggedImage.RepoTags?.includes(expectedImage));
    assert.ok([info.Image,expectedImage].includes(info.Config.Image),'container retains the proved PostgREST image');
    const prefixes=['PGRST_DB_POOL=','PGRST_DB_POOL_ACQUISITION_TIMEOUT=','PGRST_DB_POOL_MAX_IDLETIME=',
      'PGRST_DB_POOL_MAX_LIFETIME=','PGRST_DB_PREPARED_STATEMENTS=','PGRST_SERVER_TIMING_ENABLED=','PGRST_ADMIN_SERVER_PORT='];
    out.runtime.postgrest={image:expectedImage,configuredImage:info.Config.Image,imageId:info.Image,
      imageIdentityVerified:true,imageProof:{stackCommit:stack.commit,tagImageId:taggedImage.Id,
        resolvedImageId:actualImage.Id,repoTag:expectedImage,onlyPoolChanged:stack.restPool.onlyPoolChanged},
      configuredEnvironment:(info.Config.Env??[]).filter(v=>prefixes.some(k=>v.startsWith(k))),effectiveConfig:null};
    assert.ok(out.runtime.postgrest.configuredEnvironment.includes('PGRST_DB_POOL='+e.S5_REST_POOL));
    const safeEntries=['postgrest','/bin/postgrest','/usr/local/bin/postgrest'];
    const entry=[info.Config.Entrypoint?.[0],actualImage.Config?.Entrypoint?.[0]].find(x=>safeEntries.includes(x));
    if(entry){
      try{
        const raw=await command('docker',['exec',rest,entry,'--dump-config']);
        const keys=new Set(['db-pool','db-pool-acquisition-timeout','db-pool-max-idletime','db-pool-max-lifetime',
          'db-prepared-statements','server-timing-enabled','admin-server-port']);
        const config={};for(const line of raw.split('\n')){const m=/^([a-z-]+)\s*=\s*(.*)$/.exec(line);if(m&&keys.has(m[1]))config[m[1]]=m[2];}
        out.runtime.postgrest.effectiveConfig=config;
        out.runtime.postgrest.effectiveConfigScope='Fresh --dump-config process with same container environment; does not prove any live database-role override.';
      }catch(error){out.runtime.postgrest.configReadbackError=clean(error);}
      let version;
      try{version=(await command('docker',['exec',rest,entry,'--version'])).trim();}catch(error){out.runtime.postgrest.versionReadbackError=clean(error);}
      if(version!==undefined){
        out.runtime.postgrest.version=version.slice(0,120);
        assert.match(version,/^(?:PostgREST\s+)?v?16\.1(?:\.[0-9]+)?(?:\s|$)/i,'observed PostgREST binary version');
        out.runtime.postgrest.versionVerified=true;
      }
    }else out.runtime.postgrest.versionReadbackError='No allowlisted PostgREST binary entry point in the verified image/container';
    out.runtime.functions=await jsonAsync(`SELECT jsonb_agg(jsonb_build_object('name',n.nspname||'.'||p.proname,
      'args',pg_get_function_identity_arguments(p.oid),'bytes',octet_length(p.prosrc),
      'sha256',encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex')) ORDER BY n.nspname,p.proname)
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE p.prokind='f'
      AND n.nspname IN('public','ink_product','ink_product_engine') AND (p.proname LIKE 's5_ci_%'
      OR p.proname IN('get_group_items_product_state_v1','get_group_items_product_room_v1','act_group_items_product_v1',
        'read_match_state_v1_grant','ink_s5_apply_v1_grant','ink_s4_dispatch_v1_grant','ink_s5_phase1_auto_candidates_v1','ink_s5_phase1_auto_execute_v1'));`);
    out.runtime.driverSha256=createHash('sha256').update(fs.readFileSync(new URL(import.meta.url))).digest('hex');
    if(controlledMode)out.runtime.controlledDriverSha256=createHash('sha256')
      .update(fs.readFileSync(new URL('./s5-load-controlled-mix.mjs',import.meta.url))).digest('hex');
    out.runtime.readerHashes=Object.fromEntries(['../services/itemRaceRecovery.js','../components/group-items-jungle/authoritySession.js',
      '../components/group-items-jungle/s5UiContract.js','../components/group-items-jungle/productContract.js'].map(p=>[p,
      createHash('sha256').update(fs.readFileSync(new URL(p,import.meta.url))).digest('hex')]));
  }
  async function setup(){
    await runtimeProof();await collectors();
    for(const f of fixtures)for(let i=0;i<f.users.length;i++)actors.push({f,i,user:f.users[i]});
    await Promise.all(fixtures.map(async f=>{
      const host=actors.find(a=>a.f===f&&a.i===0),version=await sqlAsync(`SELECT version::text FROM ink_product.rooms WHERE id=${q(f.room)};`);
      const {data}=await rpc(host,'act_group_items_product_room_v1',{p_operation:'start_scheduled',p_room:f.room,p_request:randomUUID(),
        p_expected_version:version,p_binding:f.binding,p_payload:{}},{source:'start'});assert.equal(data.ok,true);
      await until(async()=>{await readRoom(host,'start-poll');return host.room.phase==='playing';},'natural scheduled room start',45000);
      f.session=host.room.sessionId;
      const timing=await jsonAsync(`SELECT jsonb_build_object('start',s.started_at,'now',clock_timestamp())
        FROM ink_product_engine.ink_sessions_v1 s WHERE session_id=${q(f.session)};`);
      f.startAtMs=Date.parse(timing.start);f.endAtMs=f.startAtMs+1200000;
      assert.ok(Number.isFinite(f.startAtMs)&&Math.abs(Date.now()-Date.parse(timing.now))<5000);
      out.terminal.push({group:f.group,startAtMs:f.startAtMs,endAtMs:f.endAtMs});
    }));
    await Promise.all(actors.map(a=>readRoom(a,'initial-room')));
    // Prepare the same safe closure through public moves and the trusted document RPC.
    // No inventory mutation and no private engine action calls are used.
    for(const f of fixtures){
      const a=actors.find(x=>x.f===f&&x.i===0);
      let state=(await rpc(a,stateRpc,bound(f),{source:'prepare-state'})).data.body;
      const initial=f.documents.find(d=>d.page===String(state.self.currentPageId));assert.ok(initial);
      async function prepare(doc){assert.equal((await rpc(admin,'prepare_s5_wiki_document_v1',{p_room:f.room,p_actor:a.user.id,
        p_snapshot:doc.publicId,p_html:doc.html,p_nodes:doc.nodes,p_sections:doc.sections},{source:'prepare-document'})).data,true);}
      await prepare(initial);
      for(const doc of f.cached){
        if(String(state.self.currentPageId)!==doc.page){
          const s=state.self,{data}=await rpc(a,actionRpc,{...bound(f),p_request:randomUUID(),p_operation:'normal_link',
            p_payload:{expectedProgressVersion:String(s.progressVersion),expectedPageId:s.currentPageId,expectedRevisionId:s.currentRevisionId,
              expectedSnapshotId:s.currentSnapshotId,targetPageId:doc.page,targetSnapshotId:doc.publicId}},{source:'prepare-move'});
          assert.equal(data.body.code,'MOVED');assert.equal(data.body.ok,true);
        }
        await prepare(doc);state=(await rpc(a,stateRpc,bound(f),{source:'prepare-state'})).data.body;
      }
      f.safeNavigationPages=[initial.page,...f.cached.map(d=>d.page)];
      const proof=await jsonAsync(`BEGIN READ ONLY;
        WITH observed AS MATERIALIZED(SELECT clock_timestamp() AS at),
        safe AS(SELECT s.* FROM ink_product.s5_room_pages_v1(${q(f.room)}::uuid) p
          JOIN ink_product.wiki_snapshots s ON s.id=p.snapshot_id WHERE s.page_id IN(${f.safeNavigationPages.map(q).join(',')})),
        frames AS(SELECT s.page_id,ink_product_engine.ink_s5_lost_link_candidates_v1(
          jsonb_populate_record(NULL::ink_product_engine.ink_members_v1,to_jsonb(m)||jsonb_build_object(
            'current_page_id',s.page_id,'current_revision_id',s.revision_id)),o.at) AS candidates
          FROM ink_product_engine.ink_members_v1 m CROSS JOIN safe s CROSS JOIN observed o WHERE m.session_id=${q(f.session)}::uuid)
        SELECT jsonb_build_object('readOnly',current_setting('transaction_read_only'),
          'safe',(SELECT jsonb_agg(jsonb_build_object('page',page_id,'goal',ink_product.course_is_goal(${q(f.session)}::uuid,page_id,revision_id))) FROM safe),
          'frames',(SELECT jsonb_agg(jsonb_build_object('page',page_id,'candidates',candidates)) FROM frames));ROLLBACK;`);
      assert.equal(proof.readOnly,'on');assert.equal(proof.safe.length,f.safeNavigationPages.length);
      assert.ok(proof.safe.every(s=>s.goal===false));assert.equal(proof.frames.length,players*f.safeNavigationPages.length);
      assert.ok(proof.frames.every(s=>s.candidates.length>0&&s.candidates.every(p=>f.safeNavigationPages.includes(p))));
      f.closureVerified=true;out.runtime.navigationProof??=[];out.runtime.navigationProof.push({group:f.group,...proof});
    }
    actors.forEach(initializeActor);
    await until(()=>actors.every(a=>a.connected&&a.kionConnected&&a.session.snapshot()&&!a.session.snapshot().terminal),'all real signal/Kion subscriptions and authority frames',30000);
    await Promise.all(actors.map(a=>document(a,a.session.snapshot())));
    out.maintenance={};maintenance=await prepareMixedMaintenance({fixture:fixtures[0],fixtures,dbLevel:78,sqlAsync,report:out.maintenance,save,
      releasePackage:report.releasePackage??null});
    await maintenance.start();
  }
  function summarize(){
    const start=out.epochMs,end=out.workloadEndedAtMs;
    const minuteCount=Math.ceil(Math.max(0,(end??start)-start)/60000);
    for(const f of fixtures)for(let minute=0;minute<minuteCount;minute++){
      const inside=x=>x.group===f.group&&x.atMs>=start+minute*60000&&x.atMs<start+(minute+1)*60000&&x.phase==='active';
      const commands=out.commands.filter(inside),offers=out.offers.filter(x=>x.group===f.group&&x.scheduledAtMs>=start+minute*60000&&x.scheduledAtMs<start+(minute+1)*60000);
      const byOperation={};for(const row of commands){const key=[row.operation,row.tier??'',row.code??''].join(':');byOperation[key]=(byOperation[key]??0)+1;}
      const auditRow=out.terminal.find(x=>x.group===f.group),ledger=auditRow?.audit?.after?.consumption??auditRow?.smokeAudit?.consumption??[];
      const consumed=ledger.filter(x=>Date.parse(x.at)>=start+minute*60000&&Date.parse(x.at)<start+(minute+1)*60000);
      const durationMs=Math.max(0,Math.min(end,f.endAtMs,start+(minute+1)*60000)-(start+minute*60000));
      out.coverage.push({group:f.group,minute,durationMs,fullMinute:durationMs>=59900,offeredMoves:offers.filter(x=>x.kind==='move').length,
        offeredItems:offers.filter(x=>x.kind==='item').length,busyOffers:offers.filter(x=>x.skipped==='lane-busy').length,
        skippedItems:offers.filter(x=>x.kind==='item'&&!x.submitted).map(x=>({actor:x.actor,reason:x.skipped,hand:x.hand})),
        acceptedMoves:commands.filter(x=>x.code==='MOVED').length,
        acceptedItemCommands:commands.filter(x=>x.operation!=='normal_link'&&x.ok).length,
        consumedItems:consumed.filter(x=>!x.automatic).length,automaticConsumedItems:consumed.filter(x=>x.automatic).length,
        consumedByItem:Object.fromEntries([...new Set(consumed.map(x=>x.item))].map(item=>[item,consumed.filter(x=>x.item===item).length])),byOperation,
        reads:out.http.filter(x=>inside(x)&&[stateRpc,roomRpc].includes(x.name)).length});
    }
    const active=out.commands.filter(x=>x.phase==='active'),moves=active.filter(x=>x.code==='MOVED');
    out.summary={moveActionMs:distribution(moves.map(x=>x.actionMs)),moveCompleteMs:distribution(moves.filter(x=>!x.documentStale).map(x=>x.totalMs)),
      moveOfferedToCompleteMs:distribution(moves.map(x=>x.offeredToCompleteMs)),scheduleLagMs:distribution(active.map(x=>x.scheduleLagMs)),
      memoryBytes:distribution(out.memory.filter(x=>x.phase==='active').map(x=>x.current)),
      hostCpuBusyPct:distribution(out.host.filter(x=>x.phase==='active').map(x=>x.cpuBusyPct)),
      eventLoopP95Ms:distribution(out.host.filter(x=>x.phase==='active').map(x=>x.eventLoopP95Ms)),
      perRoom:fixtures.map(f=>({group:f.group,moveCompleteMs:distribution(moves.filter(x=>x.group===f.group&&!x.documentStale).map(x=>x.totalMs))})),
      rpcErrors:out.http.filter(x=>x.error&&!x.expectedTerminal&&x.phase==='active').length,
      terminalRpcErrors:out.http.filter(x=>x.error&&x.terminalWindow).map(x=>({name:x.name,status:x.status,code:x.code,atMs:x.atMs})),
      allHttp:out.http.length,commands:active.length,offered:out.offers.length};
    if(out.memory.length){const first=out.memory[0].events,last=out.memory.at(-1).events;
      out.memoryDelta={oom:last.oom-first.oom,oomKill:last.oom_kill-first.oom_kill,max:last.max-first.max};
      if(out.memoryDelta.oomKill||out.memoryDelta.oom)fail('memory','DB cgroup memory/OOM event observed',out.memoryDelta);}
    const starts=new Set(out.backends.map(x=>x.db.postmaster));if(starts.size>1)fail('restart','Postgres postmaster start changed');
    out.realtime={actors:actors.map(a=>({group:a.f.group,actor:a.i,
      validSignals:out.signals.filter(x=>x.group===a.f.group&&x.actor===a.i&&x.valid).length,
      signalJoins:out.channels.filter(x=>x.group===a.f.group&&x.actor===a.i&&x.kind==='signal'&&x.status==='SUBSCRIBED').length,
      activeChannelErrors:out.channels.filter(x=>x.group===a.f.group&&x.actor===a.i&&x.phase==='active'&&['CHANNEL_ERROR','TIMED_OUT'].includes(x.status)).length})),
      kionDeliveries:out.kion.filter(x=>x.accepted&&x.event).map(x=>({group:x.group,actor:x.actor,atMs:x.atMs,
        recipients:actors.filter(a=>a.f.group===x.group&&a.i!==x.actor).map(a=>{
          const found=out.kionFrames.find(f=>f.group===x.group&&f.actor===a.i&&f.valid&&f.sender===x.event.sender_participant_id
            &&f.emoteId===x.event.emote_id&&Date.parse(f.sentAt)===Date.parse(x.event.sent_at));
          return {actor:a.i,received:Boolean(found),elapsedMs:found?found.atMs-x.atMs:null};
        })}))};
    if(out.epochMs&&out.realtime.actors.some(x=>!x.validSignals))fail('realtime','An actor received no valid room signal');
    if(out.realtime.actors.some(x=>x.activeChannelErrors))fail('realtime','An active signal or Kion channel reported an error');
    if(out.realtime.kionDeliveries.some(x=>x.recipients.some(r=>!r.received)))fail('realtime','Accepted Kion missing a recipient WebSocket delivery');
    out.coverageGaps=out.coverage.filter(x=>x.fullMinute&&(!x.acceptedMoves||!x.consumedItems))
      .map(x=>({group:x.group,minute:x.minute,durationMs:x.durationMs,moves:x.acceptedMoves,items:x.consumedItems}));
    out.partialMinutes=out.coverage.filter(x=>!x.fullMinute).map(x=>({group:x.group,minute:x.minute,durationMs:x.durationMs,
      moves:x.acceptedMoves,items:x.consumedItems}));
    out.coverageGate='Complete observed minutes require actual movement and manual grant consumption; partial final minutes are retained separately, not silently treated as full-minute failures.';
    // Smoke is never selection evidence. Coverage gaps remain visible and block a sustained-item claim.
    out.selectionEligible=!smoke&&!out.errors.length&&!out.collectorErrors.length&&!out.coverageGaps.length;
    out.status=out.errors.length?'completed_with_errors':out.collectorErrors.length?'completed_with_measurement_errors':
      smoke?'smoke_completed':out.coverageGaps.length?'completed_with_coverage_gaps':'completed';
    if(controlledMode){
      out.selectionScope='fixed-normal-ink-parry-correction-only';out.naturalSelectionEligible=false;
      out.controlledSelectionEligible=out.selectionEligible&&controlled?.evidence.qualified===true;
      out.selectionEligible=out.controlledSelectionEligible;
      if(!out.errors.length&&!out.collectorErrors.length&&!out.coverageGaps.length)
        out.status=smoke?'controlled_smoke_completed':out.controlledSelectionEligible?'controlled_completed':'controlled_not_qualified';
    }
  }
  try{
    await setup();phase='active';out.status='running';out.epochMs=Date.now();
    out.endAtMs=smoke?out.epochMs+60000:Math.max(...fixtures.map(f=>f.endAtMs));
    out.startOffsets=fixtures.map(f=>({group:f.group,ms:out.epochMs-f.startAtMs}));
    assert.ok(smoke||out.startOffsets.every(x=>x.ms<90000),'preparation leaves at least 18.5 minutes of full offered workload');
    if(controlledMode){
      const {prepareControlledMix}=await import('./s5-load-controlled-mix.mjs');
      controlled=prepareControlledMix({fixtures,actors,out,report,Connection,q,perform,save});
      report.mode='packaged-controlled-multiroom-http-realtime';
      Object.assign(report.workload,{naturalItemsOnly:false,controlledScenario:controlled.plan.scenario,
        controlledPlanSha256:controlled.plan.sha256,parryDiagnostic:controlled.evidence.parryDiagnostic,
        parryResponseMode:controlled.evidence.parryResponseMode,itemCatalog:['ink','parry','correction'],
        itemAttemptIntervalMs:null,controlledSupplyIntervalMs:25000,
        movesPerActor:controlled.plan.movesPerActor,selectionScope:controlled.plan.scope});
      report.limitations.push(...controlled.evidence.limitations);
      report.limitations.push('Fixed attack/defense scripts use the production item/reaction lanes while ordinary movement uses its distinct movement lane. Additional STATE refreshes around each controlled assignment are identical planned traffic in both conditions; this is not an exact human UI schedule.');
      controlledTask=track(controlled.run().catch(error=>{fail('controlled-mix',error);return {failed:true};}));
    }
    for(const a of actors){a.nextMove=out.epochMs+1000+a.i*Math.floor(8000/players);
      a.nextItem=out.epochMs+4000+a.i*Math.floor(5000/players);a.nextKion=out.epochMs+10000+a.i*30000;a.controlledMoveOffers=0;}
    let lastSave=0,lastProgress=0;
    while(Date.now()<out.endAtMs){
      const now=Date.now();
      if(controlled?.failed)throw controlled.failed;
      for(const a of actors){
        if(now>=a.f.endAtMs)continue;
        if(!controlledMode)background(a,reaction(a),'reaction');
        const schedule=[['nextMove',8000,'move',move],...(!controlledMode?[['nextItem',5000,'item',item]]:[]),['nextKion',players*30000,'kion',sendKion]];
        for(const [field,period,kind,action]of schedule){
          if(controlled&&kind==='move'&&a.controlledMoveOffers>=controlled.plan.movesPerActor)continue;
          if(now<a[field])continue;const scheduled=a[field];a[field]+=period;
          if(controlled&&kind==='move')a.controlledMoveOffers++;
          const row=offer(a,kind,scheduled);
          if(a.pending){row.skipped='lane-busy';continue;}
          a.pending=true;
          background(a,action(a,row).finally(()=>{a.pending=false;}),kind);
        }
      }
      if(now-lastSave>15000){save();lastSave=now;}
      if(now-lastProgress>60000){console.log(JSON.stringify({dualRooms:'progress',smoke,elapsedSeconds:Math.floor((now-out.epochMs)/1000),
        http:out.http.length,commands:out.commands.length,errors:out.errors.length,memoryMiB:out.memory.at(-1)?.current/1048576}));lastProgress=now;}
      await sleep(80);
    }
    if(controlledTask)await controlledTask;
    if(controlled?.failed)throw controlled.failed;
    out.workloadEndedAtMs=Date.now();phase=smoke?'smoke-tail':'terminal';
    if(!smoke){
      await until(async()=>{await Promise.all(actors.map(a=>readRoom(a,'terminal')));return actors.every(a=>a.room.phase==='finished');},'all rooms naturally finish',25000);
      for(const f of fixtures){
        const before=await audit(f);assert.equal(before.phase,'finished');assert.deepEqual(before.results,{rows:players,people:players,foreign:0});
        assert.equal(before.members.length,players);
        await Promise.all(actors.filter(a=>a.f===f).map(async a=>{
          try{await rpc(a,stateRpc,bound(f),{source:'terminal-repeat'});}catch(error){if(!error.expectedTerminal)throw error;}
          await readRoom(a,'terminal-repeat');
        }));
        const after=await audit(f);assert.deepEqual(after.members,before.members,'terminal reads keep document/progress stable');
        assert.deepEqual(after.results,before.results,'terminal results remain once per participant');
        assert.equal(after.receipts,before.receipts,'terminal reads do not create action receipts');
        out.terminal.find(x=>x.group===f.group).audit={before,after,verified:true};
      }
    }else for(const f of fixtures)out.terminal.find(x=>x.group===f.group).smokeAudit=await audit(f);
  }catch(error){fail('driver',error);out.status='failed';throw error;}
  finally{
    quiescing=true;
    controlled?.cancel();
    for(const a of actors){for(const id of [a.heartbeat,a.fallback])clearInterval(id);for(const id of [a.dueTimer,a.kionTimer])clearTimeout(id);}
    // Stop new invalidations, but retain received frames while already accepted
    // commands/readers complete. Otherwise a last Kion can look undelivered.
    const drainDeadline=Date.now()+30000;
    while(tasks.size&&Date.now()<drainDeadline)await Promise.race([Promise.allSettled([...tasks]),sleep(500)]);
    if(tasks.size)fail('drain','In-flight work exceeded the 30-second bounded drain',{remaining:tasks.size});
    await sleep(3000);
    stopped=true;for(const a of actors)a.abort?.abort();
    await Promise.allSettled([...tasks]);
    if(controlled){
      try{await controlled.finalize();}catch(error){fail('controlled-final-audit',error);}
      finally{try{await controlled.close();}catch(error){fail('controlled-fixture-close',error);}}
    }
    await Promise.allSettled(actors.flatMap(a=>[a.channel,a.kionChannel].filter(Boolean).map(c=>a.user.client.removeChannel(c))));
    if(maintenance)try{await maintenance.stop();}catch(error){fail('maintenance-cleanup',error);}
    phase='idle-tail';await sleep(smoke?3000:10000);
    collectorsStopped=true;await Promise.allSettled(collectorTasks);if(observer)await observer.close();loopLag.disable();
    out.endedAtMs=Date.now();summarize();save();
  }
  return {status:out.status,failures:out.errors.length+out.collectorErrors.length,coverage:out.coverage,selectionEligible:out.selectionEligible,
    ...(controlledMode?{qualificationScope:out.selectionScope,naturalSelectionEligible:false,controlledSelectionEligible:out.controlledSelectionEligible}:{})};
}
