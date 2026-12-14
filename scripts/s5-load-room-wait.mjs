// Two disposable rooms sharing one REST pool. The independent socket never writes data.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';

export async function measureRoomWait({fixtures,report,Connection,sqlAsync,jsonAsync,admin,callRpc,save,until,q,container,command}){
  const env=process.env;
  assert.deepEqual([env.GITHUB_ACTIONS,env.GITHUB_EVENT_NAME,env.GITHUB_REPOSITORY,env.GITHUB_REF,
    env.S5_INTEGRATED,env.LOAD_CELL,env.LOAD_DB,env.S5_TOPOLOGY,env.S5_WAIT_ROOMS],
    ['true','push','Yu-HsH/wiki','refs/heads/investigate/s5-db78-load-20261211','1','C','78','4x2','1']);
  assert.deepEqual(process.argv.slice(2),['--local-only','--load=C','--db=78']);
  assert.equal(report.sourceCommit,env.GITHUB_SHA);
  assert.deepEqual(fixtures.map(f=>f.users.length),[4,4]);
  assert.ok(['4','6','10'].includes(env.S5_REST_POOL));
  assert.equal(await jsonAsync(`SELECT to_jsonb(inet_server_addr() IS NULL AND current_database()='postgres'
    AND current_setting('app.s5_latency_profile')='local-only' AND current_setting('server_version')='17.6'
    AND (SELECT count(*) FROM supabase_migrations.schema_migrations)=78
    AND (SELECT count(*) FROM ink_product.rooms)=2
    AND (SELECT count(*) FROM ink_product.rooms WHERE id IN (${fixtures.map(f=>q(f.room)).join(',')})
       AND phase='waiting' AND ink_product.is_next_v1(id))=2);`),true);
  report.mode='DB78-cross-room-http-waits';
  report.workload={clients:8,rooms:2,pool:Number(env.S5_REST_POOL),faultInjection:true,holdMs:600,
    leadMs:80,passes:6,conditions:['open4','hold0','hold1','hold3','hold4']};
  report.limitations=['Authenticated local HTTP movements only. Independent socket holds one disposable room row until rollback, except open4.',
    'Intentional 600 ms gate. Client wall time includes transport. A sampled wait count does not measure time inside the REST pool.',
    'No browser, sustained load or Realtime observer. Both directions tested.'];
  const rows=report.crossRoom=[];
  const args=f=>({p_room:f.room,p_session:f.session,p_binding:f.binding});
  async function state(f,i){
    const {data,error}=await callRpc(f.users[i].client,'get_group_items_product_state_v1',args(f));
    assert.equal(error,null);assert.equal(data?.body?.code,'STATE');
    assert.equal(data.scope.sessionId,f.session);assert.equal(data.scope.actorId,f.users[i].id);
    assert.equal(data.body.self.status,'playing');
    return data.body.self;
  }
  const job=(f,i,s,t=f.loops.find(p=>p.page!==String(s.currentPageId)))=>({
    f,i,t,params:{...args(f),p_request:randomUUID(),p_operation:'normal_link',p_payload:{
      expectedProgressVersion:String(s.progressVersion),expectedPageId:s.currentPageId,
      expectedRevisionId:s.currentRevisionId,expectedSnapshotId:s.currentSnapshotId,
      targetPageId:t.page,targetSnapshotId:t.publicId}}
  });
  async function move({f,i,t,params},clock){
    const startMs=performance.now()-clock;
    const {data,error,elapsedMs}=await callRpc(f.users[i].client,'act_group_items_product_v1',params);
    const endMs=performance.now()-clock;
    return {group:f.group,actor:i,startMs,endMs,elapsedMs,code:error?.code??data?.body?.code,
      valid:!error&&data?.body?.ok===true&&data.body.code==='MOVED'&&data.body.requestId===params.p_request&&
        data.scope?.sessionId===f.session&&data.scope.actorId===f.users[i].id&&String(data.body.pageId)===t.page};
  }
  async function prepare(f,t){
    const {data,error}=await callRpc(admin,'prepare_s5_wiki_document_v1',{p_room:f.room,p_actor:f.users[0].id,
      p_snapshot:t.publicId,p_html:t.html,p_nodes:t.nodes,p_sections:t.sections});
    assert.equal(error,null);assert.equal(data,true);
  }
  await Promise.all(fixtures.map(async f=>{
    const {data,error}=await callRpc(f.users[0].client,'act_group_items_product_room_v1',{
      p_operation:'start_scheduled',p_room:f.room,p_request:randomUUID(),p_binding:f.binding,p_payload:{},
      p_expected_version:await sqlAsync(`SELECT version::text FROM ink_product.rooms WHERE id=${q(f.room)};`)});
    assert.equal(error,null);assert.equal(data?.ok,true);
    await until(async()=>{
      const room=await callRpc(f.users[0].client,'get_group_items_product_room_v1',{p_room:f.room,p_binding:f.binding});
      if(room.data?.phase!=='playing')return false;
      f.session=await sqlAsync(`SELECT session_id FROM ink_product.rooms WHERE id=${q(f.room)};`);
      return f.session&&await state(f,0);
    },'both rooms playing',45000);
  }));
  assert.equal(new Set(fixtures.map(f=>f.session)).size,2);
  for(const f of fixtures){
    const first=await state(f,0);
    await prepare(f,f.documents.find(p=>p.page===String(first.currentPageId)));
    for(const t of f.loops){
      const result=await move(job(f,0,await state(f,0),t),performance.now());
      assert.ok(result.valid,'setup move '+result.code);
      await prepare(f,t);
    }
  }
  if(env.S5_ROULETTE_ROOMS){
    const {rouletteSwitch}=await import('./s5-load-roulette-switch.mjs');
    const {rouletteRooms}=await import('./s5-load-roulette-rooms.mjs');
    const connection=new Connection('roulette-rooms-switch');let switcher,primary;
    try{
      switcher=await rouletteSwitch({connection,Connection,report,save});
      await switcher.select(env.S5_ROULETTE_ROOMS);
      return await rouletteRooms({fixtures,report,save,until,callRpc,jsonAsync,q,args,job,move,Connection,container,command,switcher});
    }catch(error){primary=error;report.roulettePrimaryError={message:String(error?.message??error),sqlDiagnostic:connection.stderr?.slice(-4000)};save();throw error;}
    finally{
      try{if(switcher)await switcher.close();}
      catch(error){report.rouletteRestoreError=String(error?.message??error);save();if(!primary)throw error;}
      finally{await connection.close();}
    }
  }
  if(env.S5_ROOM_REUSE==='1'){
    const {reuse}=await import('./s5-load-room-reuse.mjs');
    return reuse({fixtures,report,save,until,callRpc,jsonAsync,q,args,Connection,container,command});
  }
  if(env.S5_PAIRED_INK==='1'){
    const {pairedInk}=await import('./s5-load-room-ink.mjs');
    return pairedInk({fixtures,report,save,until,callRpc,jsonAsync,q,args,job,move});
  }
  const gate=new Connection('room-wait');
  // Count pending action backends, including indirect lock waits in the same room.
  const sample=async()=>JSON.parse(await gate.exec(`SELECT pg_stat_clear_snapshot();
    SELECT jsonb_build_object('active',count(*),'locks',count(*) FILTER(WHERE wait_event_type='Lock'),
      'direct',count(*) FILTER(WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))))
    FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND state='active'
      AND backend_type='client backend' AND query ILIKE '%act_group_items_product_v1%';`));
  try{
    const {conditions,passes,leadMs,holdMs}=report.workload;
    for(let round=0;round<passes;round++){
      const a=fixtures[round%2],b=fixtures[1-round%2];
      for(let j=0;j<conditions.length;j++){
        const mode=conditions[(j+round)%conditions.length],n=Number(mode.at(-1)),held=mode!=='open4';
        const ids=Array.from({length:n},(_,k)=>(k+round+j)%4);
        const requests=await Promise.all([...ids.map(i=>[a,i]),[b,(j+round)%4]].map(async([f,i])=>job(f,i,await state(f,i))));
        const probe=requests.pop();
        const row={round,mode,held,n,source:a.group,other:b.group};rows.push(row);
        const locked=await gate.exec(held?`BEGIN; SET LOCAL lock_timeout='1s'; SELECT id FROM ink_product.rooms
          WHERE id=${q(a.room)}::uuid AND phase='playing' FOR UPDATE;`:`BEGIN; SELECT id FROM ink_product.rooms WHERE id=${q(a.room)}::uuid AND phase='playing';`);
        assert.equal(locked,a.room);
        const clock=performance.now(),later=ms=>sleep(Math.max(0,ms-(performance.now()-clock)));
        let incoming,other;
        try{
          incoming=Promise.all(requests.map(x=>move(x,clock)));
          await later(leadMs);
          row.before=await sample();
          other=move(probe,clock);
          await later(400);
          row.during=await sample();
          await later(holdMs);
        }finally{
          row.releaseMs=performance.now()-clock;
          await gate.exec('ROLLBACK;');
          row.releasedMs=performance.now()-clock;
        }
        [row.primary,row.probe]=await Promise.all([incoming,other]);
        row.beforeRelease=row.probe.endMs<row.releaseMs;
        save();
        assert.ok([...row.primary,row.probe].every(r=>r.valid),'all movement responses must match session, actor, request and page');
      }
    }
    assert.equal(rows.length,conditions.length*passes);
  }finally{await gate.close();}
}

