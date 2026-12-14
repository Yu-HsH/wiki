import assert from 'node:assert/strict';
import {openBackendReader} from './s5-load-backends.mjs';
import {sample,delta} from './s5-load-path-memory.mjs';

const q=v=>"'"+String(v).replaceAll("'","''")+"'";
const j=v=>q(JSON.stringify(v))+'::jsonb';
const statsSql=`SELECT coalesce(jsonb_object_agg(funcname,calls),'{}'::jsonb)
  FROM pg_catalog.pg_stat_xact_user_functions WHERE schemaname='ink_product_engine'
  AND funcname IN ('ink_s5_phase1_auto_execute_v1','ink_s5_phase1_auto_candidates_v1',
    'ink_s5_phase1_roulette_v1','s5_ci_roulette_apply_once_v1');`;

export async function rouletteMemory({f,snapshot,Connection,container,command,readStates,verifyInventory,jsonAsync,switcher,report,save}){
  assert.equal(process.env.S5_ROULETTE_LIGHT,'memory');
  const counters=await openBackendReader(container,command);
  const parents=await jsonAsync(`WITH p AS MATERIALIZED(SELECT i,md5('s5-memory/'||i)::uuid id FROM generate_series(1,300)i),
    d AS(SELECT *,ink_product_engine.ink_s5_draw_v1(${q(f.session)}::uuid,id,'roulette:outcome',10000)<5000 success,
      1+ink_product_engine.ink_s5_draw_v1(${q(f.session)}::uuid,id,'roulette:auto-count',2) effects FROM p)
    SELECT jsonb_agg(to_jsonb(x) ORDER BY i) FROM (SELECT *,row_number()OVER(PARTITION BY success,effects ORDER BY i) rn FROM d)x WHERE rn<=8;`);
  const wins=parents.filter(x=>x.success),losses=parents.filter(x=>!x.success);
  assert.equal(wins.length,16);assert.equal(losses.length,16);
  const chosen=[...wins.slice(0,12),...losses.slice(0,4)].sort((a,b)=>a.i-b.i);
  report.mode='DB78-roulette-retained-memory';
  report.design={players:8,arms:['original','single','filter','combined'],freshBackendsPerArm:3,
    callsPerBackend:chosen.length+1,matchedParentReceipts:true,deterministicChildIds:false,
    firstCall:'Tracked function call on each fresh socket; subsequent calls untracked. No parity instrumentation.',
    timing:'Database clock around apply_match_command_v1 on authenticated owner socket. Post-COMMIT memory sampling.',
    warmup:'Public authenticated room and state, twice each on every fresh socket.',
    fixture:'Full83-table snapshot restored and8HTTP states checked before each call. Not cumulative gameplay.'};
  report.limitations=['Socket timings omit REST, network and browser; not production latency.',
    'Parent RNG is matched, but child UUID-dependent random navigation remains original. All effects and destinations are retained.',
    'Context/anonymous RSS deltas measure retained allocation, not peak or leak. Observer allocation is common to all arms.',
    'Cold call uses track_functions=all; warm calls use none. These timing populations are kept separate.'];
  const results=report.rouletteMemory={sessions:[],parents:chosen};
  for(let block=0;block<3;block++){
    const arms=block%2?['combined','filter','single','original']:['original','single','filter','combined'];
    for(const arm of arms){
      await switcher.select(arm);
      await snapshot.restore();
      const c=new Connection('roulette-memory-'+block+'-'+arm);
      try{
        const actor=f.users[0].id;
        const auth=`SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claims=${q(JSON.stringify({sub:actor,role:'authenticated'}))}; SET LOCAL request.jwt.claim.sub=${q(actor)};`;
        for(let i=0;i<2;i++)await c.exec(`BEGIN; ${auth}
          SELECT public.get_group_items_product_room_v1(${q(f.room)}::uuid,${j(f.binding)})->>'phase';
          SELECT public.get_group_items_product_state_v1(${q(f.room)}::uuid,${q(f.session)}::uuid,${j(f.binding)})->'body'->>'code'; COMMIT;`);
        const warm=await sample(c,counters),baseline=await sample(c,counters,warm);
        assert.ok(!results.sessions.some(s=>s.baseline.pid===baseline.pid));
        const row={block,arm,baseline,points:[]};results.sessions.push(row);let prev=baseline;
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
        console.log('roulette-memory',arm,block,'rss_anon_kib',row.retained.anonKiB);
      }finally{await c.close();}
    }
  }
  await snapshot.restore();
  assert.equal(results.sessions.length,12);
  save();
}
