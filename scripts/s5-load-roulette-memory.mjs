import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {openBackendReader} from './s5-load-backends.mjs';
import {sample,delta} from './s5-load-path-memory.mjs';

const q=v=>"'"+String(v).replaceAll("'","''")+"'";
const j=v=>q(JSON.stringify(v))+'::jsonb';
const statsSql=`SELECT coalesce(jsonb_object_agg(funcname,calls),'{}'::jsonb)
  FROM pg_catalog.pg_stat_xact_user_functions WHERE schemaname='ink_product_engine'
  AND funcname IN ('ink_s5_phase1_auto_execute_v1','ink_s5_phase1_auto_candidates_v1',
    'ink_s5_phase1_roulette_v1','s5_ci_roulette_apply_once_v1',
    'ink_s4_dispatch_v1_grant','ink_s5_phase1_auto_dispatch_v1','s5_ci_dispatch_core_v1','s5_ci_auto_readonly_v1');`;

// Only whitelisted function signatures, never SQL text from CachedPlanSource identifiers.
const functionContextSql=`SELECT coalesce(jsonb_agg(jsonb_build_object('ident',ident,'used',used_bytes,
  'reserved',total_bytes) ORDER BY ident),'[]'::jsonb) FROM pg_catalog.pg_backend_memory_contexts
  WHERE name='PL/pgSQL function' AND (position('ink_s4_dispatch_v1_grant(' in coalesce(ident,''))>0
    OR position('ink_s5_phase1_auto_dispatch_v1(' in coalesce(ident,''))>0
    OR position('s5_ci_dispatch_core_v1(' in coalesce(ident,''))>0
    OR position('s5_ci_auto_readonly_v1(' in coalesce(ident,''))>0
    OR position('s5_ci_roulette_apply_once_v1(' in coalesce(ident,''))>0);`;

// Project signatures only; cached query text is represented only by a digest.
// PostgreSQL truncates context identifiers, so equal hashes are a diagnostic
// grouping of visible identifiers, not proof of identical complete SQL.
const projectContextSql=`SELECT jsonb_build_object('projectFunctions',(SELECT coalesce(jsonb_agg(jsonb_build_object(
  'ident',c.ident,'used',c.used_bytes,'reserved',c.total_bytes) ORDER BY c.ident),'[]'::jsonb)
  FROM pg_backend_memory_contexts c WHERE c.name='PL/pgSQL function' AND EXISTS(
    SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname IN('ink_product','ink_product_engine','ink_product_events','public')
    AND position(n.nspname||'.'||p.proname||'(' in coalesce(c.ident,''))=1)),
  'cachedSourceGroups',(SELECT coalesce(jsonb_agg(to_jsonb(g) ORDER BY g.used DESC),'[]'::jsonb) FROM(
    SELECT md5(coalesce(ident,'')) AS visible_ident_md5,octet_length(coalesce(ident,'')) AS visible_ident_bytes,
      count(*) AS count,sum(used_bytes) AS used,sum(total_bytes) AS reserved
    FROM pg_backend_memory_contexts WHERE name='CachedPlanSource' GROUP BY 1,2)g));`;

async function manualPath(c,f,frames,path,requests){
  const action=requests(f,frames,path)[path==='ink'?1:0],request=randomUUID();
  assert.equal(action.operation,{moves:'normal_link',ink:'attack'}[path]);
  const actor=f.users[action.actor].id;
  const rpc=`public.act_group_items_product_v1(${q(f.room)}::uuid,${q(f.session)}::uuid,${j(f.binding)},
    ${q(request)}::uuid,${q(action.operation)}::text,${j(action.payload)})`;
  const sql=`BEGIN; SET LOCAL track_functions='none'; SET LOCAL ROLE authenticated;
    SET LOCAL request.jwt.claims=${q(JSON.stringify({sub:actor,role:'authenticated'}))};
    SET LOCAL request.jwt.claim.sub=${q(actor)};
    WITH start AS MATERIALIZED(SELECT clock_timestamp() at),
    action AS MATERIALIZED(SELECT ${rpc} response FROM start),
    done AS MATERIALIZED(SELECT clock_timestamp() at FROM action)
    SELECT jsonb_build_object('response',response,'ms',extract(epoch FROM done.at-start.at)*1000)
    FROM start CROSS JOIN action CROSS JOIN done; COMMIT;`;
  const result=JSON.parse(await c.exec(sql)),{scope,body}=result.response;
  assert.equal(scope.actorId,actor);assert.equal(scope.sessionId,f.session);
  assert.equal(body.requestId,request);assert.equal(body.operation,action.operation);assert.equal(body.ok,true);
  if(path==='moves'){
    assert.equal(body.code,'MOVED');assert.equal(String(body.pageId),action.payload.targetPageId);
  }else{
    assert.equal(body.code,'ATTACK_ACCEPTED');
    assert.deepEqual(body.children.map(x=>x.targetParticipantId).sort(),[...action.payload.targetParticipantIds].sort());
  }
  return {request,path,...result};
}

export async function rouletteMemory({f,snapshot,Connection,container,command,readStates,verifyInventory,jsonAsync,requests,switcher,report,save}){
  assert.equal(process.env.S5_ROULETTE_LIGHT,'memory');
  const core=process.env.S5_DISPATCH_CORE==='1';
  const readonly=process.env.S5_ROULETTE_READONLY==='1';
  const screen=process.env.S5_MEMORY_SCREEN||'';
  assert.ok(['','plans','helpers','confirm','links'].includes(screen));
  const planScreen=screen==='plans';
  const helperScreen=screen==='helpers';
  const confirmScreen=screen==='confirm';
  const linkScreen=screen==='links';
  if(planScreen)assert.ok(core&&readonly);
  if(helperScreen||confirmScreen||linkScreen)assert.ok(core&&readonly&&process.env.S5_SHARED_SQL==='1');
  if(linkScreen)assert.equal(process.env.S5_TARGETED_LINK,'1');
  const options=linkScreen?['shared','readonly_sql','readonly_sql_link']:confirmScreen?['shared','readonly','readonly_custom','readonly_sql','readonly_sql_custom']:helperScreen?['shared','readonly','shared_sql','readonly_sql','readonly_custom']:planScreen?['auto','force_generic_plan','force_custom_plan']:readonly?['single','shared','readonly']:core?['single','combined','shared']:['original','single','filter','combined'];
  const blocks=helperScreen||confirmScreen||linkScreen?options.length:3;
  const counters=await openBackendReader(container,command);
  const parents=await jsonAsync(`WITH p AS MATERIALIZED(SELECT i,md5('s5-memory/'||i)::uuid id FROM generate_series(1,300)i),
    d AS(SELECT *,ink_product_engine.ink_s5_draw_v1(${q(f.session)}::uuid,id,'roulette:outcome',10000)<5000 success,
      1+ink_product_engine.ink_s5_draw_v1(${q(f.session)}::uuid,id,'roulette:auto-count',2) effects FROM p)
    SELECT jsonb_agg(to_jsonb(x) ORDER BY i) FROM (SELECT *,row_number()OVER(PARTITION BY success,effects ORDER BY i) rn FROM d)x WHERE rn<=8;`);
  const wins=parents.filter(x=>x.success),losses=parents.filter(x=>!x.success);
  assert.equal(wins.length,16);assert.equal(losses.length,16);
  const chosen=[...(core?[...wins.filter(x=>x.effects===1).slice(0,6),...wins.filter(x=>x.effects===2).slice(0,6)]:wins.slice(0,12)),...losses.slice(0,4)].sort((a,b)=>a.i-b.i);
  assert.equal(chosen.length,16);
  report.mode=linkScreen?'DB78-targeted-link-memory-screen':confirmScreen?'DB78-memory-latency-confirmation':helperScreen?'DB78-shared-sql-helper-screen':planScreen?'DB78-plan-cache-screen':readonly?'DB78-readonly-candidates-retained-memory':core?'DB78-dispatch-core-retained-memory':'DB78-roulette-retained-memory';
  report.design={players:8,arms:options,freshBackendsPerArm:blocks,
    callsPerBackend:chosen.length+1+(core?12:0),matchedParentReceipts:true,deterministicChildIds:false,
    firstCall:'Tracked function call on each fresh socket; subsequent calls untracked. No parity instrumentation.',
    timing:'Roulette: DB clock around apply_match_command_v1 on owner socket with authenticated claims. Manual paths: DB clock around public.act_group_items_product_v1 on authenticated socket. Separate timing populations; post-COMMIT memory sampling.',
    warmup:'Public authenticated room and state, twice each on every fresh socket.',
    manualPaths:core?'After17roulette COMMITs,6normal_link then6enhanced ink public RPCs on SAME PID. Snapshot restored percall. Not all item paths.':null,
    order:core?blocks+' Latin rotations of '+options.join('/')+'; every arm appears in every position once.':'Forward/reverse/forward',
    fixture:'Full83-table snapshot restored and8HTTP states checked before each call. Not cumulative gameplay.'};
  if(planScreen)report.design.planCacheScreen={proposal:'A+C+D',settings:options,
    scope:'SET on each fresh measured local socket only, before identical public warmup. No role or HTTP pool setting changed.',
    diagnostic:'After the final measured point only: DISCARD PLANS, sample, one public normal_link after fixture restore, sample. Diagnostic action excluded from primary timing/memory endpoints.'};
  if(helperScreen)report.design.sharedSqlScreen={shared:'A+C',readonly:'A+C+D',shared_sql:'A+C+E',readonly_sql:'A+C+D+E',readonly_custom:'A+C+D / force_custom_plan',
    proposal:'Four scalar SQL policy predicates retain shared PL/pgSQL statement plans; predicates themselves unchanged.',
    settings:'readonly_custom uses force_custom_plan; all other arms use auto. Checked on every fresh socket before warmup.',
    profile:'Project PL/pgSQL function signatures and hashed visible CachedPlanSource identifiers. Never SQL text; visible identifiers may be truncated.'};
  if(confirmScreen)report.design.confirmation={shared:'A+C',readonly:'A+C+D',readonly_custom:'A+C+D / force_custom_plan',
    readonly_sql:'A+C+D+E',readonly_sql_custom:'A+C+D+E / force_custom_plan',
    purpose:'Repeat without detailed project/source profiling and test whether E recovers the custom-plan CPU cost.',
    settings:'Arms ending _custom use force_custom_plan; other arms use auto. Checked on each fresh socket before warmup.',
    profile:'Same standard samples and function-context check as earlier memory tests; no projectContextSql executed.'};
  if(linkScreen)report.design.targetedLinkScreen={shared:'A+C',readonly_sql:'A+C+D+E',readonly_sql_link:'A+C+D+E+F',
    purpose:'Targeted membership query at all three original authority checks; no skipped checks or changed game rules.',
    settings:'All fresh measured sockets use verified plan_cache_mode=auto; no detailed projectContextSql profile.'};
  report.limitations=['Socket timings omit REST, network and browser; not production latency.',
    'Parent RNG is matched, but child UUID-dependent random navigation remains original. All effects and destinations are retained.',
    'Context/anonymous RSS deltas measure retained allocation, not peak or leak. Observer allocation is common to all arms.',
    'Cold call uses track_functions=all; warm calls use none. These timing populations are kept separate.',
    ...(core?['After-manual memory covers navigation and enhanced ink, not every manual item or natural long-match evolution.',
      'Whitelisted PL/pgSQL context identifiers identify compiled function bodies only; SPI/CachedPlan allocations cannot be fully attributed to a caller by this view.']:[])];
  const results=report.rouletteMemory={sessions:[],parents:chosen};
  if(readonly){
    // Wait for one real supply boundary beyond the captured fixture before
    // ALL socket warmups so their public state call follows the same due-work path.
    // No game timestamp or supply setting is changed by this wait.
    const capturedRound=await jsonAsync(`SELECT to_jsonb(max(closed_through_round))
      FROM ink_product_engine.ink_supply_rounds_v1 WHERE session_id=${q(f.session)}::uuid;`);
    assert.ok(Number.isInteger(capturedRound)&&capturedRound>=1&&capturedRound<48,'Captured supply round leaves a natural warmup boundary');
    const requiredDue=capturedRound+1;
    const started=performance.now();let observed;
    do{
      observed=await jsonAsync(`SELECT jsonb_build_object('at',clock_timestamp(),'startedAt',started_at,
        'due',ink_product_engine.ink_s5_phase2_due_v1(session_id,started_at,clock_timestamp()))
        FROM ink_product_engine.ink_sessions_v1 WHERE session_id=${q(f.session)}::uuid;`);
      if(observed.due>=requiredDue)break;
      assert.ok(performance.now()-started<60000,'Natural next-supply warmup boundary');
      await sleep(500);
    }while(true);
    report.design.commonWarmupBoundary={...observed,capturedRound,requiredDue,waitMs:performance.now()-started,
      purpose:'All restored fixtures have natural supply due before public-state warmup. Source 20s then 25s rounds; no clock override.'};
    save();
  }
  for(let block=0;block<blocks;block++){
    const arms=core?[...options.slice(block),...options.slice(0,block)]:(block%2?['combined','filter','single','original']:['original','single','filter','combined']);
    for(const arm of arms){
      const proposal=planScreen?'readonly':arm.endsWith('_custom')?arm.slice(0,-7):arm;
      const coreProposal=['shared','readonly','shared_sql','readonly_sql','readonly_sql_link'].includes(proposal);
      await switcher.select(proposal);
      await snapshot.restore();
      const c=new Connection('roulette-memory-'+block+'-'+arm);
      try{
        let settings;
        if(planScreen||helperScreen||confirmScreen||linkScreen){
          const planMode=planScreen?arm:arm.endsWith('_custom')?'force_custom_plan':'auto';
          await c.exec(`SET plan_cache_mode=${q(planMode)};`);
          settings=JSON.parse(await c.exec(`SELECT jsonb_build_object('plan_cache_mode',current_setting('plan_cache_mode'),
            'jit',current_setting('jit'),'work_mem',current_setting('work_mem'),'version',current_setting('server_version'));`));
          assert.deepEqual(settings,{plan_cache_mode:planMode,jit:'off',work_mem:'2184kB',version:'17.6'});
        }
        const actor=f.users[0].id;
        const auth=`SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claims=${q(JSON.stringify({sub:actor,role:'authenticated'}))}; SET LOCAL request.jwt.claim.sub=${q(actor)};`;
        const warmupReplies=[];
        for(let i=0;i<2;i++)warmupReplies.push(await c.exec(`BEGIN; ${auth}
          SELECT public.get_group_items_product_room_v1(${q(f.room)}::uuid,${j(f.binding)})->>'phase';
          SELECT public.get_group_items_product_state_v1(${q(f.room)}::uuid,${q(f.session)}::uuid,${j(f.binding)})->'body'->>'code'; COMMIT;`));
        if(core)await c.exec(functionContextSql);
        if(helperScreen)await c.exec(projectContextSql);
        const warm=await sample(c,counters),baseline=await sample(c,counters,warm);
        if(core)baseline.functionContexts=JSON.parse(await c.exec(functionContextSql));
        if(helperScreen)baseline.projectProfile=JSON.parse(await c.exec(projectContextSql));
        assert.ok(!results.sessions.some(s=>s.baseline.pid===baseline.pid));
        const row={block,arm,...(planScreen||helperScreen||confirmScreen||linkScreen?{proposal,settings}:{}),warmupReplies,baseline,points:[]};results.sessions.push(row);let prev=baseline;
        if(readonly)assert.ok(baseline.functionContexts.some(x=>x.ident.includes(coreProposal?'s5_ci_dispatch_core_v1(':'ink_s4_dispatch_v1_grant(')),arm+' warmup loaded its dispatcher');
        const first=wins.filter(x=>x.effects===(block%2?1:2))[block];assert.ok(first);
        for(const [i,parent]of [first,...chosen].entries()){
          const restored=await snapshot.restore();
          const frames=await readStates(f,'roulette-memory-'+restored.index);verifyInventory(f,frames);
          const payload={grantId:f.held[0].id,expectedInventoryVersion:String(frames[0].self.inventoryVersion)};
          const tracked=i===0;
          const sql=`BEGIN; SET LOCAL track_functions=${q(tracked?'all':'none')};
            ${tracked?statsSql:''}
            SET LOCAL ROLE ink_product_owner;
            SET LOCAL request.jwt.claims=${q(JSON.stringify({sub:actor,role:'authenticated'}))}; SET LOCAL request.jwt.claim.sub=${q(actor)};
            WITH start AS MATERIALIZED(SELECT clock_timestamp() at),
            action AS MATERIALIZED(SELECT ink_product.apply_match_command_v1(${q(f.room)}::uuid,${q(actor)}::uuid,
              ${q(parent.id)}::uuid,'roulette',${j(payload)},NULL::ink_product.wiki_links) result FROM start),
            done AS MATERIALIZED(SELECT clock_timestamp() at FROM action)
            SELECT jsonb_build_object('response',result,'ms',extract(epoch FROM done.at-start.at)*1000)
            FROM start CROSS JOIN action CROSS JOIN done;
            RESET ROLE; ${tracked?statsSql:''} COMMIT;`;
          const raw=(await c.exec(sql)).split('\n').map(JSON.parse);
          const answer=raw[tracked?1:0];
          const r=answer.response;
          assert.equal(r.ok,true);assert.equal(r.code,'ROULETTE_RESOLVED');assert.equal(r.success,parent.success);
          assert.equal((r.automaticChildren??[]).length,parent.success?parent.effects:0);
          const after=await sample(c,counters,prev);
          const point={restoreIndex:restored.index,parent,tracked,...answer,...after,delta:delta(after,prev)};
          if(tracked)point.calls=Object.fromEntries(Object.entries(raw[2]).map(([k,v])=>[k,v-(raw[0][k]??0)]));
          row.points.push(point);prev=after;save();
        }
        row.retained=delta(prev,baseline);
        if(core){
          row.afterRoulette={...prev,functionContexts:JSON.parse(await c.exec(functionContextSql))};
          if(helperScreen)row.afterRoulette.projectProfile=JSON.parse(await c.exec(projectContextSql));
          row.manualBlocks=[];
          for(const path of ['moves','ink']){
            const start=prev,block={path,points:[]};row.manualBlocks.push(block);
            for(let i=0;i<6;i++){
              const restored=await snapshot.restore();
              const frames=await readStates(f,'dispatch-manual-'+restored.index);verifyInventory(f,frames);
              const response=await manualPath(c,f,frames,path,requests);
              const point=await sample(c,counters,prev);
              block.points.push({restoreIndex:restored.index,...response,...point,delta:delta(point,prev)});
              prev=point;save();
            }
            block.delta=delta(prev,start);block.functionContexts=JSON.parse(await c.exec(functionContextSql));
          }
          row.afterManual={...prev,functionContexts:JSON.parse(await c.exec(functionContextSql))};
          if(helperScreen)row.afterManual.projectProfile=JSON.parse(await c.exec(projectContextSql));
          row.totalRetained=delta(prev,baseline);
          assert.ok(row.afterManual.functionContexts.some(x=>x.ident.includes(coreProposal?'s5_ci_dispatch_core_v1(':'ink_s4_dispatch_v1_grant(')));
          if(planScreen){
            await c.exec('DISCARD PLANS;');
            const afterDiscard=await sample(c,counters,prev);
            const restored=await snapshot.restore();
            const frames=await readStates(f,'plan-discard-'+restored.index);verifyInventory(f,frames);
            const response=await manualPath(c,f,frames,'moves',requests);
            const afterRecompile=await sample(c,counters,afterDiscard);
            row.retentionDiagnostics={afterDiscard,discardDelta:delta(afterDiscard,prev),
              restoreIndex:restored.index,recompileMove:response,afterRecompile,
              recompileDelta:delta(afterRecompile,afterDiscard)};
          }
        }
        console.log('roulette-memory',arm,block,'rss_anon_kib',row.retained.anonKiB);
      }finally{await c.close();}
    }
  }
  await snapshot.restore();
  assert.equal(results.sessions.length,options.length*blocks);
  save();
}
