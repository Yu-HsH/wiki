// Isolate real local HTTP traffic from sixteen co-resident Chromium contexts.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import os from 'node:os';
export async function movementOnly({fixtures,report,callRpc,admin,until,q,sqlAsync,jsonAsync,save}){
  const e=process.env;
  assert.deepEqual([e.GITHUB_ACTIONS,e.GITHUB_EVENT_NAME,e.GITHUB_REPOSITORY,e.GITHUB_REF,
    e.S5_INTEGRATED,e.LOAD_CELL,e.LOAD_DB,e.S5_ROOMS_HTTP],['true','push','Yu-HsH/wiki',
    'refs/heads/investigate/s5-db78-load-20261211','1','C','78','1']);
  assert.deepEqual(process.argv.slice(2),['--local-only','--load=C','--db=78']);
  assert.equal(report.sourceCommit,e.GITHUB_SHA);
  assert.ok(['8x2','4x4'].includes(e.S5_TOPOLOGY)&&['4','6'].includes(e.S5_REST_POOL));
  const roster=fixtures.flatMap(f=>f.users.map((user,i)=>({user,f,i})));
  assert.equal(new Set(roster.map(r=>r.user.id)).size,16);
  assert.equal(await jsonAsync(`SELECT to_jsonb(inet_server_addr() IS NULL AND current_database()='postgres'
    AND current_setting('app.s5_latency_profile')='local-only' AND current_setting('server_version')='17.6'
    AND (SELECT count(*) FROM supabase_migrations.schema_migrations)=78
    AND (SELECT count(*) FROM ink_product.rooms)=${fixtures.length}
    AND (SELECT count(*) FROM ink_product.rooms WHERE id IN (${fixtures.map(f=>q(f.room)).join(',')})
       AND phase='waiting' AND ink_product.is_next_v1(id))=${fixtures.length});`),true);
  report.mode='DB78-multi-http-only';
  report.workload={clients:16,rooms:fixtures.length,pool:Number(e.S5_REST_POOL),players:fixtures[0].users.length,
    rounds:12,spreadMs:100,links:870};
  report.limitations=['Authenticated local HTTP only, no browser, subscriptions, items, Kion, periodic refresh, or profile-based fault.',
    'Timed path is move then state then document. One untimed warm-up. This is not the browser play schedule or expected production delay.'];
  const args=f=>({p_room:f.room,p_session:f.session,p_binding:f.binding});
  const rpc=async(u,name,params)=>{
    const {data,error,elapsedMs}=await callRpc(u,name,params);
    assert.equal(error,null,name+' '+error?.code);return {data,elapsedMs};
  };
  const identity=(data,f,user)=>{
    assert.equal(data.scope.sessionId,f.session);assert.equal(data.scope.actorId,user.id);
  };
  const read=async(f,user)=>{
    const r=await rpc(user.client,'get_group_items_product_state_v1',args(f));
    identity(r.data,f,user);assert.equal(r.data.body.code,'STATE');assert.equal(r.data.body.self.status,'playing');
    return {s:r.data.body.self,ms:r.elapsedMs};
  };
  const move=async(f,user,s,t)=>{
    const p_request=randomUUID();
    const r=await rpc(user.client,'act_group_items_product_v1',{...args(f),p_request,p_operation:'normal_link',
      p_payload:{expectedProgressVersion:String(s.progressVersion),expectedPageId:s.currentPageId,
      expectedRevisionId:s.currentRevisionId,expectedSnapshotId:s.currentSnapshotId,targetPageId:t.page,targetSnapshotId:t.publicId}});
    identity(r.data,f,user);assert.equal(r.data.body.requestId,p_request);assert.equal(r.data.body.code,'MOVED');
    assert.equal(r.data.body.ok,true);assert.equal(String(r.data.body.pageId),t.page);return r.elapsedMs;
  };
  const prepare=async(f,t)=>{
    const r=await rpc(admin,'prepare_s5_wiki_document_v1',{p_room:f.room,p_actor:f.users[0].id,
      p_snapshot:t.publicId,p_html:t.html,p_nodes:t.nodes,p_sections:t.sections});
    assert.equal(r.data,true);
  };
  await Promise.all(fixtures.map(async f=>{
    const u=f.users[0];
    const r=await rpc(u.client,'act_group_items_product_room_v1',{p_operation:'start_scheduled',
      p_room:f.room,p_request:randomUUID(),p_binding:f.binding,p_payload:{},
      p_expected_version:await sqlAsync(`SELECT version::text FROM ink_product.rooms WHERE id=${q(f.room)};`)});
    assert.equal(r.data.ok,true);
    await until(async()=>{
      const room=await rpc(u.client,'get_group_items_product_room_v1',{p_room:f.room,p_binding:f.binding});
      if(room.data.phase!=='playing')return false;
      f.session=await sqlAsync(`SELECT session_id FROM ink_product.rooms WHERE id=${q(f.room)};`);
      return f.session&&await read(f,u);
    },'all rooms playing',45000);
  }));
  assert.equal(new Set(fixtures.map(f=>f.session)).size,fixtures.length);
  for(const f of fixtures){
    const u=f.users[0],initial=(await read(f,u)).s;
    await prepare(f,f.documents.find(p=>p.page===String(initial.currentPageId)));
    for(const t of f.loops){
      await move(f,u,(await read(f,u)).s,t);
      await prepare(f,t);
    }
  }
  for(const a of roster)a.state=(await read(a.f,a.user)).s;
  const cpu=()=>os.cpus().reduce((acc,c)=>({idle:acc.idle+c.times.idle,total:acc.total+
    Object.values(c.times).reduce((sum,y)=>sum+y,0)}),{idle:0,total:0});
  report.httpRounds=[];
  for(let round=-1;round<report.workload.rounds;round++){
    const batch=round<0?'warm':round%2?'spread':'together',prior=cpu(),clock=performance.now();
    const result=await Promise.all(roster.map(async(a,index)=>{
      const {f,user,i,state}=a;
      const desired=batch==='spread'?((index*5+round)%16)*report.workload.spreadMs:0;
      if(desired)await sleep(Math.max(0,desired-(performance.now()-clock)));
      const target=f.loops.find(t=>t.page!==String(state.currentPageId)),start=performance.now();
      const action=await move(f,user,state,target);
      const {s,ms}=await read(f,user);
      assert.equal(String(s.currentPageId),target.page);assert.equal(String(s.progressVersion),String(BigInt(state.progressVersion)+1n));
      const p_frame={pageId:s.currentPageId,revisionId:s.currentRevisionId,snapshotId:s.currentSnapshotId,progressVersion:String(s.progressVersion)};
      const doc=await rpc(user.client,'get_group_items_product_document_v1',{...args(f),p_frame});
      const total=performance.now()-start;
      identity(doc.data,f,user);
      for(const [key,v] of Object.entries(p_frame))assert.equal(doc.data.body[key],v);
      assert.ok(doc.data.body.documentHtml?.length);assert.equal(doc.data.body.links.length,870);
      a.state=s;
      return {group:f.group,actor:i,desired,start:start-clock,action,state:ms,document:doc.elapsedMs,total};
    }));
    const after=cpu();
    report.httpRounds.push({batch,round,hostBusy:100*(1-(after.idle-prior.idle)/(after.total-prior.total)),result});save();
    await sleep(500);
  }
}
