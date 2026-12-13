// Runs only inside the DB78 two-room synthetic fixture, never with the lock exercise.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';

export async function pairedInk({fixtures,report,save,until,callRpc,jsonAsync,q,args,job,move}){
  const env=process.env;
  assert.deepEqual([env.GITHUB_ACTIONS,env.GITHUB_EVENT_NAME,env.GITHUB_REPOSITORY,env.GITHUB_REF,
    env.S5_INTEGRATED,env.LOAD_CELL,env.LOAD_DB,env.S5_TOPOLOGY,env.S5_WAIT_ROOMS,env.S5_PAIRED_INK],
    ['true','push','Yu-HsH/wiki','refs/heads/investigate/s5-db78-load-20261211','1','C','78','4x2','1','1']);
  assert.deepEqual(process.argv.slice(2),['--local-only','--load=C','--db=78']);
  assert.equal(report.sourceCommit,env.GITHUB_SHA);
  assert.ok(['4','6'].includes(env.S5_REST_POOL));
  const roster=fixtures.flatMap(f=>f.users.map(({id},i)=>({f,i,id})));
  assert.equal(new Set(roster.map(a=>a.id)).size,8);
  const frames=()=>Promise.all(roster.map(async({f,i,id})=>{
    const {data,error}=await callRpc(f.users[i].client,'get_group_items_product_state_v1',args(f));
    assert.equal(error,null);assert.equal(data.scope.sessionId,f.session);assert.equal(data.scope.actorId,id);
    assert.equal(data.body.code,'STATE');assert.equal(data.body.self.status,'playing');return data.body;
  }));
  report.mode='DB78-cross-room-paired-ink';
  report.workload={clients:8,rooms:2,pool:Number(env.S5_REST_POOL),faultInjection:false,passes:4,
    conditions:['moves','left','moves','right','both'],targetCount:2,restMs:250};
  report.limitations=['Authenticated local HTTP only. No held locks, browser, Realtime measurement or forced clock.',
    'Replace only two existing unconsumed synthetic grants per actor at setup. Same schedule and targets, cumulative sessions, no RNG reset.',
    'No defense requests. Attack acceptance does not assert a subsequent hit.'];
  const waves=report.pairedInk=[];
  const granted=await until(async()=>{
    const rows=await frames();
    if(rows.every(x=>x.inventory.length===2))return rows;
    await sleep(750);return false;
  },'both rooms fully supplied',65000);
  const chosen=roster.flatMap(({f,id},k)=>granted[k].inventory.map(g=>[f.room,f.session,id,g.grantId]));
  assert.equal(new Set(chosen.map(v=>v[3])).size,16);
  const count=await jsonAsync(`WITH selected(room,session,actor,grant_id) AS (VALUES
      ${chosen.map(row=>'('+row.map(v=>q(v)+'::uuid').join(',')+')').join(',')}),
    updated AS (UPDATE ink_product_engine.ink_grants_v1 g SET item_id='ink',base_tier='enhanced'
      FROM selected s,ink_product_engine.ink_members_v1 m,ink_product.rooms r
      WHERE g.session_id=s.session AND g.grant_id=s.grant_id AND g.consumed_at IS NULL
        AND m.session_id=s.session AND m.user_id=s.actor AND m.participant_id=g.owner_participant_id
        AND g.owner_epoch=m.owner_epoch AND r.id=s.room AND r.session_id=s.session AND r.phase='playing'
        AND current_setting('app.s5_latency_profile')='local-only' AND inet_server_addr() IS NULL
        AND current_database()='postgres' AND (SELECT count(*) FROM ink_product.rooms)=2
      RETURNING g.grant_id) SELECT to_jsonb(count(*)) FROM updated;`);
  assert.equal(count,16);
  const initial=await frames();
  assert.ok(initial.every(x=>x.inventory.length===2&&x.inventory.every(g=>g.itemId==='ink'&&g.effectiveTier==='enhanced')));
  const spent=new Set();
  for(let round=0;round<4;round++){
    for(let j=0;j<5;j++){
      const mode=report.workload.conditions[(j+round)%5];
      const sides={moves:[],left:[0],right:[1],both:[0,1]}[mode];
      const current=await frames();
      const calls=roster.map(({f,i,id},k)=>{
        const b=current[k],actor=(round+(mode==='both'?2:0))%4;
        if(!sides.includes(f.group)||i!==actor){
          const x=job(f,i,b.self);
          return async clock=>({...await move(x,clock),operation:'move'});
        }
        const g=initial[k].inventory.find(x=>!spent.has(x.grantId));
        assert.ok(g&&b.inventory.some(x=>x.grantId===g.grantId&&x.effectiveTier==='enhanced'));
        const targets=[1,2].map(offset=>current[4*f.group+(i+offset)%4].self.participantId);
        assert.ok(targets.every(t=>b.targets.some(x=>x.participantId===t&&x.eligible)));
        spent.add(g.grantId);
        const p_request=randomUUID(),params={...args(f),p_request,p_operation:'attack',
          p_payload:{grantId:g.grantId,expectedInventoryVersion:String(b.self.inventoryVersion),targetParticipantIds:targets}};
        return async clock=>{
          const startMs=performance.now()-clock;
          const {data,error,elapsedMs}=await callRpc(f.users[i].client,'act_group_items_product_v1',params);
          const endMs=performance.now()-clock,children=data?.body?.children??[];
          return {group:f.group,actor:i,operation:'attack',startMs,endMs,elapsedMs,code:error?.code??data?.body?.code,
            valid:!error&&data?.body?.ok===true&&data.body.requestId===p_request&&data.body.code==='ATTACK_ACCEPTED'
              &&data.scope?.actorId===id&&data.scope.sessionId===f.session&&children.length===2&&
              targets.every(t=>children.some(c=>c.targetParticipantId===t))};
        };
      });
      const offset=(round*3+j)%8,order=[...calls.slice(offset),...calls.slice(0,offset)];
      const clock=performance.now();
      const responses=await Promise.all(order.map(begin=>begin(clock)));
      const observation={round,mode,offset,sides,responses};
      waves.push(observation);save();
      const info=x=>({version:String(x.self.inventoryVersion),round:x.supply?.round,grants:x.inventory.length});
      if(responses.some(r=>!r.valid)){
        const after=await frames();
        observation.inventoryOnRejection=responses.filter(r=>!r.valid).map(r=>{
          const k=4*r.group+r.actor;
          return {group:r.group,actor:r.actor,before:info(current[k]),after:info(after[k])};
        });
        save();
      }
      assert.ok(responses.every(x=>x.valid),'validate movement, attack, identity and both recipients');
      await sleep(report.workload.restMs);
    }
  }
  assert.equal(spent.size,16);
}
