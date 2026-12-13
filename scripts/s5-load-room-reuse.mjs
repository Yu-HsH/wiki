// Two room identities on one backend. Each RPC is rolled back on the isolated socket.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {openBackendReader} from './s5-load-backends.mjs';
import {sample,delta} from './s5-load-path-memory.mjs';

export async function reuse({fixtures,report,save,until,callRpc,jsonAsync,q,args,Connection,container,command}){
  const e=process.env;
  assert.deepEqual([e.GITHUB_ACTIONS,e.GITHUB_EVENT_NAME,e.GITHUB_REPOSITORY,e.GITHUB_REF,
    e.S5_INTEGRATED,e.LOAD_CELL,e.LOAD_DB,e.S5_TOPOLOGY,e.S5_WAIT_ROOMS,e.S5_ROOM_REUSE,e.S5_REST_POOL],
    ['true','push','Yu-HsH/wiki','refs/heads/investigate/s5-db78-load-20261211','1','C','78','4x2','1','1','4']);
  assert.deepEqual(process.argv.slice(2),['--local-only','--load=C','--db=78']);
  assert.equal(report.sourceCommit,e.GITHUB_SHA);assert.equal(container,'supabase_db_wiki-packet13-r2-clean158');
  assert.equal(new Set(fixtures.map(f=>f.session)).size,2);
  const get=async f=>{
    const {data,error}=await callRpc(f.users[0].client,'get_group_items_product_state_v1',args(f));
    assert.equal(error,null);assert.equal(data.scope.sessionId,f.session);
    assert.equal(data.scope.actorId,f.users[0].id);assert.equal(data.body.code,'STATE');
    return data.body;
  };
  report.mode='DB78-room-reuse';
  report.workload={clients:8,rooms:2,actorsPerRoom:1,sockets:8,drawsPerRoom:8,faultInjection:false};
  report.limitations=['Serial socket diagnostic, not a REST pool or simultaneous load test. Each public action rolls back.',
    'Set one held synthetic grant per room to enhanced roulette. No forced outcomes. Four PIDs in each order.',
    'Function counts, when present, are in-transaction samples. Memory includes observation and initial SQL setup.'];
  report.reuse=[];
  const counters=await openBackendReader(container,command);
  const json=v=>q(JSON.stringify(v))+'::jsonb';
  for(const f of fixtures){
    const ready=await until(async()=>{
      const frame=await get(f);
      if(frame.inventory.length===2)return frame;
      await sleep(500);return false;
    },'two occupied slots',65000);
    const grant=ready.inventory[0].grantId;
    const changed=await jsonAsync(`WITH u AS (
      UPDATE ink_product_engine.ink_grants_v1 g SET item_id='roulette',base_tier='enhanced'
      FROM ink_product_engine.ink_members_v1 m,ink_product.rooms r
      WHERE g.session_id=${q(f.session)} AND g.grant_id=${q(grant)} AND g.consumed_at IS NULL
        AND m.session_id=g.session_id AND m.user_id=${q(f.users[0].id)} AND m.participant_id=g.owner_participant_id
        AND g.owner_epoch=m.owner_epoch AND r.id=${q(f.room)} AND r.session_id=g.session_id AND r.phase='playing'
        AND current_setting('app.s5_latency_profile')='local-only' AND inet_server_addr() IS NULL
        AND current_database()='postgres' AND (SELECT count(*) FROM ink_product.rooms)=2
      RETURNING g.grant_id) SELECT to_jsonb(count(*)) FROM u;`);
    assert.equal(changed,1);f.grant=grant;
  }
  const receipts=()=>jsonAsync(`SELECT jsonb_agg(n ORDER BY rid) FROM (SELECT room_id rid,count(*) n FROM ink_product.match_receipts
    WHERE room_id IN (${fixtures.map(f=>q(f.room)).join(',')}) GROUP BY room_id) v;`);
  const before=await receipts();
  const stats=await jsonAsync("SELECT to_jsonb(to_regclass('pg_catalog.pg_stat_xact_user_functions') IS NOT NULL);");
  const counts=stats?`SELECT coalesce(jsonb_object_agg(funcname,calls),'{}'::jsonb) FROM pg_catalog.pg_stat_xact_user_functions
    WHERE schemaname='ink_product_engine' AND funcname IN
    ('ink_s5_phase1_auto_execute_v1','ink_s5_phase1_auto_candidates_v1','ink_s5_phase1_roulette_v1');`:"SELECT '{}'::json;";
  for(let index=0;index<report.workload.sockets;index++){
    const socket=new Connection('two-rooms-'+index);
    try{
      await socket.exec("SET track_functions='all';");
      await socket.exec(counts);
      const warm=await sample(socket,counters);
      const baseline=await sample(socket,counters,warm);
      assert.ok(!report.reuse.some(s=>s.baseline.pid===baseline.pid));
      const row={baseline,blocks:[]};report.reuse.push(row);
      let prev=baseline;
      for(const f of index%2?[...fixtures].reverse():fixtures){
        const block={group:f.group,points:[]},start=prev;
        row.blocks.push(block);
        const actor=f.users[0].id;
        for(let j=0;j<report.workload.drawsPerRoom;j++){
          const state=await get(f);
          assert.ok(state.inventory.some(g=>g.grantId===f.grant&&g.itemId==='roulette'&&g.effectiveTier==='enhanced'));
          const request=randomUUID(),payload={grantId:f.grant,expectedInventoryVersion:String(state.self.inventoryVersion)};
          const sql=`BEGIN;
            SET LOCAL ROLE authenticated;
            SET LOCAL request.jwt.claims=${q(JSON.stringify({role:'authenticated',sub:actor}))};
            SET LOCAL request.jwt.claim.sub=${q(actor)};
            SELECT public.act_group_items_product_v1(${q(f.room)}::uuid,${q(f.session)}::uuid,${json(f.binding)},
              ${q(request)}::uuid,'roulette'::text,${json(payload)});
            RESET ROLE;
            ${counts}
            ROLLBACK;`;
          const raw=await socket.exec(sql);
          const [answer,calls]=raw.split('\n').map(v=>JSON.parse(v));
          assert.equal(answer.scope.actorId,actor);assert.equal(answer.scope.sessionId,f.session);
          const b=answer.body;
          assert.equal(b.requestId,request);assert.equal(b.operation,'roulette');assert.equal(b.code,'ROULETTE_RESOLVED');
          assert.equal(b.ok,true);assert.equal(typeof b.success,'boolean');
          const effects=(b.automaticChildren??[]).map(x=>x.itemId);
          assert.ok(b.success?[1,2].includes(effects.length):effects.length===0);
          const point=await sample(socket,counters,prev);
          block.points.push({...point,delta:delta(point,prev),success:b.success,effects,calls});prev=point;
        }
        block.delta=delta(prev,start);save();
      }
    }finally{await socket.close();}
  }
  assert.deepEqual(await receipts(),before);
  report.receiptsUnchanged=true;
}
