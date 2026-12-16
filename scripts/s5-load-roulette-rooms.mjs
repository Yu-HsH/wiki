// Two disposable four-player rooms share one REST pool. Real authenticated HTTP,
// natural RNG and cumulative state; no held locks, replay, reset, browser or socket timing.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {monitorMemory} from './s5-load-memory.mjs';
import {openBackendReader} from './s5-load-backends.mjs';

const concurrentCodes=new Set(['STALE_INVENTORY','STALE_PROGRESS','STALE_DOCUMENT',
  'UNSUPPORTED_SAME_TIMESTAMP_ORDER','UNSUPPORTED_SAME_TIME_NEW_ACTION']);
const ruleCodes={move:new Set(['STUNNED','ITEM_SEALED','CENSORED_LINK','TRAP_SEALED_LINK','TRAP_STOPPED']),
  roulette:new Set(['STUNNED','ITEM_SEALED','ROULETTE_AUTO_UNAVAILABLE'])};
const automaticItems=new Set(['ink','censor','trap','lost_link','parry','shield','correction','bookmark','undo','search','link_index']);
const latency=rows=>{
  const a=rows.map(r=>r.elapsedMs).sort((x,y)=>x-y);
  const rank=p=>a.length?a[Math.max(0,Math.ceil(p*a.length)-1)]:null;
  const median=a.length?(a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2:null;
  return {count:a.length,medianMs:median,p95Ms:rank(.95),maxMs:a.at(-1)??null};
};

export async function rouletteRooms({fixtures,report,save,until,callRpc,jsonAsync,q,args,job,
  Connection,container,command}){
  const e=process.env,started=performance.now(),deadline=started+240000;
  assert.deepEqual([e.GITHUB_ACTIONS,e.GITHUB_EVENT_NAME,e.GITHUB_REPOSITORY,e.GITHUB_REF,
    e.S5_INTEGRATED,e.LOAD_CELL,e.LOAD_DB,e.S5_TOPOLOGY,e.S5_WAIT_ROOMS],
    ['true','push','Yu-HsH/wiki','refs/heads/investigate/s5-db78-load-20261211','1','C','78','4x2','1']);
  assert.deepEqual(process.argv.slice(2),['--local-only','--load=C','--db=78']);
  assert.ok((e.S5_ROULETTE_READONLY==='1'?['shared','readonly']:e.S5_DISPATCH_CORE==='1'?['single','combined','shared']:['original','single','combined']).includes(e.S5_ROULETTE_ROOMS));
  assert.ok(['4','6'].includes(e.S5_REST_POOL));
  assert.ok(!e.S5_PAIRED_INK&&!e.S5_ROOM_REUSE&&!e.S5_ROOMS_HTTP);
  assert.equal(report.sourceCommit,e.GITHUB_SHA);
  assert.equal(container,'supabase_db_wiki-packet13-r2-clean158');
  assert.deepEqual(fixtures.map(f=>[f.group,f.users.length]),[[0,4],[1,4]]);
  const roster=fixtures.flatMap(f=>f.users.map(({id},i)=>({f,i,id})));
  assert.equal(new Set(roster.map(a=>a.id)).size,8);
  assert.equal(new Set(fixtures.map(f=>f.session)).size,2);
  assert.equal(await jsonAsync(`SELECT to_jsonb(inet_server_addr() IS NULL AND current_database()='postgres'
    AND current_setting('server_version')='17.6' AND current_setting('app.s5_latency_profile')='local-only'
    AND (SELECT count(*) FROM supabase_migrations.schema_migrations)=78
    AND (SELECT count(*) FROM ink_product.rooms)=2
    AND (SELECT count(*) FROM ink_product.rooms WHERE id IN (${fixtures.map(f=>q(f.room)).join(',')})
      AND phase='playing' AND ink_product.is_next_v1(id))=2);`),true);
  report.mode='DB78-cross-room-roulette-http';
  report.workload={clients:8,rooms:2,pool:Number(e.S5_REST_POOL),arm:e.S5_ROULETTE_ROOMS,
    conditions:['moves','left','moves','right','both'],passes:4,plannedWaves:20,
    plannedRouletteSubmissions:16,plannedMoveSubmissions:144,restMs:250,
    maximumActorReadinessWaitMs:6000,maximumModuleMs:240000,faultInjection:false};
  report.limitations=[
    'Authenticated HTTP on one disposable runner. No browser, Realtime observation, held lock or forced clock.',
    'Only the first two naturally supplied, unconsumed grants per actor are changed to enhanced roulette once at setup.',
    'Each of these 16 grants is submitted once. Rejected requests are retained and never replayed; submissions are not necessarily resolved draws.',
    'Natural losses can weaken the second original grant. Later effective tiers, effects, rewards and queue fill remain natural.',
    'Different runners use independent rooms, IDs and RNG. Report latency by actual tier, outcome and automatic effect count; no paired-seed claim.',
    'Eight state reads precede each wave and run outside its dispatch barrier. They still contribute to DB memory and may settle due work.',
    'DB cgroup memory is sampled approximately every 200 ms. Process counters and backend metadata are read before and after waves, outside latency timing. Peaks are sampled lower bounds.',
    'Anonymous process RSS is attributed to sampled backend roles and process start identities. Shared RSS is not summed.',
    'callRpc supplies an error/code, not the HTTP status. RPC/transport errors are separate from valid game or concurrency rejections.'
  ];
  const out=report.rouletteRooms={stateReads:[],waves:[],memory:[],backends:[],collectorErrors:[],grantChecks:[]};
  const selection=await jsonAsync(`SELECT jsonb_build_object(
    'grantHash',encode(sha256(convert_to(pg_get_functiondef(
      'ink_product_engine.ink_s5_apply_v1_grant(ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid)'::regprocedure),'UTF8')),'hex'),
    'candidateHash',encode(sha256(convert_to(pg_get_functiondef(
      'ink_product_engine.ink_s5_phase1_auto_candidates_v1(ink_product_engine.ink_members_v1,uuid,integer,text[],timestamptz)'::regprocedure),'UTF8')),'hex'),
    'once',EXISTS(SELECT FROM pg_proc WHERE oid='ink_product_engine.ink_s5_apply_v1_grant(ink_product_engine.ink_members_v1,text,jsonb,timestamptz,uuid)'::regprocedure
      AND position('s5_ci_roulette_apply_once_v1' in prosrc)>0),
    'filtered',EXISTS(SELECT FROM pg_proc WHERE oid='ink_product_engine.ink_s5_phase1_auto_candidates_v1(ink_product_engine.ink_members_v1,uuid,integer,text[],timestamptz)'::regprocedure
      AND position('s5_ci_can_filter' in prosrc)>0),
    'shared',EXISTS(SELECT FROM pg_proc WHERE oid='ink_product_engine.ink_s4_dispatch_v1_grant(uuid,uuid,jsonb,text,uuid,text,jsonb)'::regprocedure
      AND position('s5_ci_dispatch_core_v1' in prosrc)>0),
    'readonly',EXISTS(SELECT FROM pg_proc WHERE oid='ink_product_engine.ink_s5_phase1_auto_candidates_v1(ink_product_engine.ink_members_v1,uuid,integer,text[],timestamptz)'::regprocedure
      AND position('s5_ci_auto_readonly_v1' in prosrc)>0));`);
  assert.equal(selection.once,e.S5_ROULETTE_ROOMS!=='original');
  assert.equal(selection.filtered,e.S5_ROULETTE_ROOMS==='combined');out.selection=selection;
  assert.equal(selection.shared,['shared','readonly'].includes(e.S5_ROULETTE_ROOMS));
  assert.equal(selection.readonly,e.S5_ROULETTE_ROOMS==='readonly');

  async function frames(label){
    const replies=await Promise.all(roster.map(({f,i})=>callRpc(f.users[i].client,'get_group_items_product_state_v1',args(f))));
    replies.forEach(({data,error,elapsedMs},k)=>{
      const {f,i,id}=roster[k];
      const valid=!error&&data?.scope?.sessionId===f.session&&data.scope.actorId===id
        &&data.body?.code==='STATE'&&data.body.self?.status==='playing';
      out.stateReads.push({label,group:f.group,actor:i,elapsedMs,code:error?.code??data?.body?.code,error,valid});
    });
    save();assert.ok(out.stateReads.slice(-8).every(r=>r.valid),'state transport and identity');
    return replies.map(r=>r.data.body);
  }
  const supplied=await until(async()=>{
    const rows=await frames('natural-supply');
    if(rows.every(x=>x.inventory.length===2))return rows;
    await sleep(500);return false;
  },'two original natural grants for every actor',65000);
  const chosen=roster.flatMap(({f,i,id},k)=>supplied[k].inventory.map(g=>({
    group:f.group,actor:i,room:f.room,session:f.session,user:id,grant:g.grantId,originalItem:g.itemId})));
  assert.equal(chosen.length,16);assert.equal(new Set(chosen.map(x=>x.grant)).size,16);
  const values=chosen.map(x=>'('+[x.room,x.session,x.user,x.grant].map(v=>q(v)+'::uuid').join(',')+')').join(',');
  const updated=await jsonAsync(`WITH selected(room,session,actor,grant_id) AS (VALUES ${values}),
    changed AS (UPDATE ink_product_engine.ink_grants_v1 g SET item_id='roulette',base_tier='enhanced'
      FROM selected s,ink_product_engine.ink_members_v1 m,ink_product.rooms r
      WHERE g.session_id=s.session AND g.grant_id=s.grant_id AND g.consumed_at IS NULL AND g.source_round IS NOT NULL
        AND m.session_id=s.session AND m.user_id=s.actor AND m.participant_id=g.owner_participant_id
        AND g.owner_epoch=m.owner_epoch AND r.id=s.room AND r.session_id=s.session AND r.phase='playing'
        AND current_setting('app.s5_latency_profile')='local-only' AND inet_server_addr() IS NULL
        AND current_database()='postgres' AND (SELECT count(*) FROM ink_product.rooms)=2
      RETURNING g.grant_id) SELECT to_jsonb(count(*)) FROM changed;`);
  assert.equal(updated,16);
  out.originalGrants=chosen;
  const initial=await frames('converted-once');
  assert.ok(initial.every(x=>x.inventory.length===2&&x.inventory.every(g=>g.itemId==='roulette'&&g.effectiveTier==='enhanced')));
  const members=initial.map(x=>x.self.participantId);
  assert.equal(new Set(members).size,8);
  const ledger=async ids=>{
    const rows=await jsonAsync(`SELECT coalesce(jsonb_agg(jsonb_build_object('grant',g.grant_id,
      'session',g.session_id,'participant',g.owner_participant_id,'epoch',g.owner_epoch::text,
      'user',m.user_id,'item',g.item_id,'baseTier',g.base_tier,'sourceRound',g.source_round,
      'consumedAt',g.consumed_at,'receipt',g.consumed_receipt_id) ORDER BY g.grant_id),'[]')
      FROM ink_product_engine.ink_grants_v1 g JOIN ink_product_engine.ink_members_v1 m
        ON (m.session_id,m.participant_id,m.owner_epoch)=(g.session_id,g.owner_participant_id,g.owner_epoch)
      WHERE g.grant_id IN (${ids.map(q).join(',')});`);
    assert.equal(rows.length,ids.length);
    for(const row of rows){
      const expected=chosen.find(c=>c.grant===row.grant);
      assert.ok(expected);assert.equal(row.session,expected.session);assert.equal(row.user,expected.user);
      assert.equal(row.participant,members[4*expected.group+expected.actor]);
      assert.equal(row.item,'roulette');assert.equal(row.baseTier,'enhanced');assert.notEqual(row.sourceRound,null);
    }
    return rows;
  };
  const blocked=b=>(b.itemEffects??[]).some(x=>x.kind==='stun'||(x.kind==='thunder_seal'
    &&(!x.payload?.sealStartsAt||Date.parse(x.payload.sealStartsAt)<=Date.parse(b.serverObservedAt))));
  const observe=new Connection('roulette-rooms-read-only');
  let stopping=false,collector;
  const memory=await monitorMemory(container,command),backend=await openBackendReader(container,command);
  let phase='ready';
  const collect=async()=>{out.memory.push({...await memory(),phase});};
  const collectBackends=async()=>{
      const meta=JSON.parse(await observe.exec(`SELECT pg_stat_clear_snapshot();
        SELECT jsonb_build_object('at',clock_timestamp(),'postmasterStart',pg_postmaster_start_time(),
        'rows',(SELECT jsonb_agg(jsonb_build_object('pid',pid,'since',backend_start,'role',usename,
          'backendType',backend_type,'state',state,'waitType',wait_event_type,'waitEvent',wait_event,
          'observer',pid=pg_backend_pid(),'listener',coalesce(query ~* '^[[:space:]]*LISTEN[[:space:]]',false)))
          FROM pg_stat_activity WHERE datname=current_database()));`));
      out.backends.push({...await backend(),phase,dbAt:meta.at,postmasterStart:meta.postmasterStart,backendRows:meta.rows});
  };
  const attempted=new Set();
  try{
    await observe.exec("SET application_name='s5-roulette-rooms-observer'; SET default_transaction_read_only=on;");
    await collectBackends();await collect();
    collector=(async()=>{
      while(!stopping){
        await sleep(200);if(stopping)break;
        try{await collect();}catch(error){out.collectorErrors.push({atMs:Date.now(),phase,error:String(error.message).slice(0,220)});}
      }
    })();
    for(let round=0;round<4;round++)for(let j=0;j<5;j++){
      assert.ok(performance.now()<deadline,'bounded multiroom workload');
      const mode=report.workload.conditions[(j+round)%5],sides={moves:[],left:[0],right:[1],both:[0,1]}[mode];
      const actor=(round+(mode==='both'?2:0))%4,selected=roster.filter(a=>sides.includes(a.f.group)&&a.i===actor);
      let current=await frames('wave-'+round+'-'+j),waitAt=performance.now();
      while(selected.some(a=>blocked(current[4*a.f.group+a.i]))&&performance.now()-waitAt<6000&&performance.now()<deadline){
        await sleep(250);current=await frames('readiness-'+round+'-'+j);
      }
      const readinessWaitMs=performance.now()-waitAt;
      const pending=selected.map(({f,i})=>{
        const x=chosen.find(c=>c.group===f.group&&c.actor===i&&!attempted.has(c.grant));
        assert.ok(x,'one unused original grant per selected actor');
        const held=current[4*f.group+i].inventory.find(g=>g.grantId===x.grant);
        assert.ok(held&&held.itemId==='roulette','original grant remains held before its single attempt');
        return {...x,effectiveTier:held.effectiveTier};
      });
      if(pending.length){
        const check=await ledger(pending.map(x=>x.grant));
        assert.ok(check.every(x=>x.consumedAt===null&&x.receipt===null));
        out.grantChecks.push({round,mode,stage:'before',rows:check});
      }
      const calls=roster.map(({f,i,id},k)=>{
        const draw=pending.find(x=>x.group===f.group&&x.actor===i),b=current[k];
        const request=draw?{params:{...args(f),p_request:randomUUID(),p_operation:'roulette',
          p_payload:{grantId:draw.grant,expectedInventoryVersion:String(b.self.inventoryVersion)}}}:job(f,i,b.self);
        if(draw){assert.ok(!attempted.has(draw.grant));attempted.add(draw.grant);}
        return async clock=>{
          const begin=performance.now(),operation=draw?'roulette':'move';
          const row={group:f.group,actor:i,operation,request:request.params.p_request,
            queueGroup:!sides.length?'moves-only':sides.includes(f.group)?'same-room':'other-room',
            grant:draw?.grant,tierBefore:draw?.effectiveTier,startMs:begin-clock,
            progressBefore:String(b.self.progressVersion),inventoryBefore:String(b.self.inventoryVersion)};
          let response;
          try{response=await callRpc(f.users[i].client,'act_group_items_product_v1',request.params);}
          catch(error){return {...row,endMs:performance.now()-clock,elapsedMs:performance.now()-begin,
            classification:'transport_error',error:{name:error.name,message:String(error.message).slice(0,220)}};}
          const {data,error,elapsedMs}=response,body=data?.body;
          Object.assign(row,{endMs:performance.now()-clock,elapsedMs,code:error?.code??body?.code,ok:body?.ok,
            classification:error?'rpc_error':'identity_error',error});
          if(error)return row;
          if(data?.scope?.actorId!==id||data.scope.sessionId!==f.session||body?.requestId!==request.params.p_request
             ||body.operation!==request.params.p_operation)return row;
          if(body.ok!==true){
            row.classification=body.ok!==false?'invalid_result':concurrentCodes.has(body.code)?'concurrency_rejection'
              :ruleCodes[operation].has(body.code)?'rule_rejection':'unexpected_rejection';return row;
          }
          row.classification='invalid_result';
          if(!draw){
            if(body.code==='MOVED'&&String(body.pageId)===request.t.page)row.classification='accepted';
            return row;
          }
          const children=body.automaticChildren??[],roomMembers=members.slice(4*f.group,4*f.group+4);
          Object.assign(row,{success:body.success,tier:body.tier,delivery:body.delivery,receipt:body.receiptId,
            effects:children.map(x=>({item:x.itemId,target:x.targetParticipantId??null,code:x.code,receipt:x.childId}))});
          const countOK=body.success?(body.tier==='enhanced'?[1,2].includes(children.length):children.length===0):children.length===0;
          const effectsOK=children.every(x=>automaticItems.has(x.itemId)&&(!x.targetParticipantId||roomMembers.includes(x.targetParticipantId)))
            &&new Set(children.map(x=>x.itemId)).size===children.length;
          if(body.code==='ROULETTE_RESOLVED'&&typeof body.success==='boolean'
             &&['normal','enhanced','weakened'].includes(body.tier)&&countOK&&effectsOK)row.classification='accepted';
          return row;
        };
      });
      const offset=(round*3+j)%8,ordered=[...calls.slice(offset),...calls.slice(0,offset)];
      phase='wave-'+round+'-'+mode;
      const clock=performance.now(),wave={round,mode,sides,actor,offset,atMs:Date.now(),readinessWaitMs,
        readinessTimedOut:selected.some(a=>blocked(current[4*a.f.group+a.i])),responses:[]};
      out.waves.push(wave);
      wave.responses=await Promise.all(ordered.map(begin=>begin(clock)));
      wave.dispatchSpreadMs=Math.max(...wave.responses.map(x=>x.startMs))-Math.min(...wave.responses.map(x=>x.startMs));
      save();
      if(pending.length){
        const check=await ledger(pending.map(x=>x.grant));
        out.grantChecks.push({round,mode,stage:'after',rows:check});
        for(const grant of check){
          const response=wave.responses.find(r=>r.grant===grant.grant);
          if(response.classification==='accepted')assert.ok(grant.consumedAt!==null&&grant.receipt===response.receipt,'accepted original grant consumed exactly by the server receipt');
          if(['rule_rejection','concurrency_rejection'].includes(response.classification))assert.ok(grant.consumedAt===null&&grant.receipt===null,'rejected original grant remains unconsumed');
        }
      }
      save();
      assert.ok(wave.responses.every(r=>['accepted','rule_rejection','concurrency_rejection'].includes(r.classification)),
        'HTTP, identity and expected game response validation');
      phase='between-waves';await sleep(report.workload.restMs);
    }
    assert.equal(attempted.size,16);
    out.finalLedger=await ledger(chosen.map(x=>x.grant));
    await frames('final');
  }finally{
    stopping=true;if(collector)await collector;
    try{phase='final';await collect();await collectBackends();}finally{await observe.close();save();}
  }
  const responses=out.waves.flatMap(w=>w.responses),roulettes=responses.filter(r=>r.operation==='roulette');
  const first=out.memory[0],last=out.memory.at(-1);
  out.summary={elapsedMs:performance.now()-started,waves:out.waves.length,submissions:responses.length,
    rouletteSubmissions:roulettes.length,resolvedDraws:roulettes.filter(r=>r.classification==='accepted').length,
    acceptedMoves:responses.filter(r=>r.operation==='move'&&r.classification==='accepted').length,
    classifications:Object.fromEntries([...new Set(responses.map(r=>r.classification))].map(k=>[k,responses.filter(r=>r.classification===k).length])),
    rejections:responses.filter(r=>r.classification!=='accepted').map(({group,actor,operation,code,classification})=>({group,actor,operation,code,classification})),
    rouletteByOutcome:Object.fromEntries([...new Set(roulettes.filter(r=>r.classification==='accepted').map(r=>r.tier+'/'+r.success+'/'+r.effects.length))]
      .map(k=>[k,latency(roulettes.filter(r=>r.classification==='accepted'&&r.tier+'/'+r.success+'/'+r.effects.length===k))])),
    moveByWave:Object.fromEntries(['moves','left','right','both'].flatMap(mode=>['moves-only','same-room','other-room'].map(group=>[
      mode+'/'+group,latency(out.waves.filter(w=>w.mode===mode).flatMap(w=>w.responses)
        .filter(r=>r.operation==='move'&&r.classification==='accepted'&&r.queueGroup===group))]))),
    quantiles:'Median averages the middle pair; p95 uses nearest-rank ceil(.95*n). Accepted responses only; empty populations are null.',
    memory:{samples:out.memory.length,baselineBytes:first.current,finalBytes:last.current,
      sampledPeakBytes:Math.max(...out.memory.map(m=>m.current)),anonBaselineBytes:first.anon,anonFinalBytes:last.anon,
      oomDelta:last.events.oom-first.events.oom,oomKillDelta:last.events.oom_kill-first.events.oom_kill,
      maxEventsDelta:last.events.max-first.events.max,backendSamples:out.backends.length,
      postmasterStarts:[...new Set(out.backends.map(b=>b.postmasterStart))]}};
  save();
  assert.equal(out.waves.length,20);assert.equal(responses.length,160);assert.equal(roulettes.length,16);
  assert.equal(out.collectorErrors.length,0,'complete memory observation');
  assert.equal(out.summary.memory.oomKillDelta,0,'no DB OOM kill during observation');
  assert.equal(out.summary.memory.postmasterStarts.length,1,'no DB restart during observation');
}
