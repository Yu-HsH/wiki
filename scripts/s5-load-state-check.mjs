// Deliberately interleave a public MOVE with a transaction-local reader clone.
// No product function, permanent object or public grant is changed. Not a latency trial.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
const q = v => "'"+String(v).replaceAll("'","''")+"'";
const once=(s,a,b)=>{assert.equal(s.split(a).length,2,a);return s.replace(a,()=>b);};
const signature='ink_product.read_match_state_v1_grant(uuid,uuid)';
const stateSql="SELECT to_jsonb(pg_get_functiondef('"+signature+"'::regprocedure));";
function clone(def,candidate){
  const probe='pg_temp.s5_frame_probe';
  const read='  b := ink_product_engine.get_group_item_s4_state_v1(r.session_id,ink_product_engine.ink_s4_client_binding_v1(),0);';
  const snap='  SELECT * INTO STRICT s FROM ink_product.wiki_snapshots WHERE id=m.snapshot_id;';
  const pause="  PERFORM pg_catalog.pg_advisory_xact_lock(579811,1221);";
  let sql=once(def,'CREATE OR REPLACE FUNCTION ink_product.read_match_state_v1_grant(', 'CREATE FUNCTION '+probe+'(');
  sql=once(sql,snap,snap+'\n'+pause);
  assert.ok(sql.includes('PERFORM ink_product.touch_match_presence_v1('));
  if(candidate){
    sql=once(sql,'DECLARE r ink_product.rooms;', 'DECLARE aligned record; r ink_product.rooms;');
    sql=once(sql,read,`  SELECT ws AS wiki, ink_product_engine.get_group_item_s4_state_v1(
      r.session_id,ink_product_engine.ink_s4_client_binding_v1(),0) AS frame INTO STRICT aligned
      FROM ink_product.members current_member JOIN ink_product.wiki_snapshots ws ON ws.id=current_member.snapshot_id
      WHERE current_member.room_id=r.id AND current_member.actor_id=p_actor AND current_member.status='playing'
        AND current_member.owner_epoch=m.owner_epoch AND current_member.participant_id=m.participant_id;
    s:=aligned.wiki; b:=aligned.frame;`);
  }
  return sql+';\nREVOKE ALL ON FUNCTION '+probe+'(uuid,uuid) FROM PUBLIC;\nGRANT EXECUTE ON FUNCTION '+probe+'(uuid,uuid) TO ink_product_owner;';
}
export async function checkFrames({f,Connection,hash,jsonAsync,callRpc,stateArgs,setupMove,report,save}){
  assert.equal(process.env.GITHUB_REPOSITORY,'Yu-HsH/wiki');
  assert.equal(process.env.GITHUB_REF,'refs/heads/investigate/s5-db78-load-20261211');
  assert.equal(process.env.LOAD_CELL,'L');
  assert.equal(f.users.length,8);
  const def=await jsonAsync(stateSql);
  assert.equal(await jsonAsync(`SELECT to_jsonb(inet_server_addr() IS NULL AND current_database()='postgres' AND
    current_setting('app.s5_latency_profile')='local-only' AND
    (SELECT provolatile='s' FROM pg_proc WHERE oid='ink_product_engine.get_group_item_s4_state_v1(uuid,jsonb,bigint)'::regprocedure)
    AND (SELECT count(*) FROM ink_product.rooms)=1);`),true);
  const integrated=process.env.S5_INTEGRATED==='1';
  const beforeDef=integrated?JSON.parse(fs.readFileSync(path.join(process.env.RUNNER_TEMP,'s5-before-state.json'),'utf8')):def;
  report.originalSha=hash(beforeDef);report.functionSha=hash(def);
  assert.equal(report.originalSha,'f6fe6cc48ff09294bee9ca394dbc0f14509e6a15b914f10b66cc13501ea8d707');
  if(integrated) assert.equal(report.functionSha,process.env.S5_FORCED_FRAME_ONLY==='1'
    ?'f5ef9506f8e29ebcf1baede8dadd9e169807358095b50a61ddfe0000ea556011'
    :'d06bbc460ca67af5b692f33af6a2ebecbd254defa6765bad52890c8e3bff2b8c');
  report.conditions='Direct private reader clone with deliberate advisory wait immediately after initial snapshot. Authenticated public movement and document. Exact interleaving, not prevalence. Only first descriptor and version evaluated.';
  report.samples=[];
  const gate=new Connection('gate'), reader=new Connection('reader');
  const pid=Number(await reader.exec('SELECT pg_backend_pid();'));assert.ok(Number.isSafeInteger(pid));
  const descriptor=({currentPageId:pageId,currentRevisionId:revisionId,currentSnapshotId:snapshotId,progressVersion})=>
    ({pageId,revisionId,snapshotId,progressVersion:String(progressVersion)});
  const fresh=async actor=>{
    const r=await callRpc(f.users[actor].client,'get_group_items_product_state_v1',stateArgs(f));
    assert.equal(r.error,null);assert.equal(r.data.body.code,'STATE');return descriptor(r.data.body.self);
  };
  async function sample(actor,candidate,move){
    const u=f.users[actor],before=await fresh(actor);
    const s={actor,candidate,move,before};report.samples.push(s);
    const ddl=integrated?clone(candidate?def:beforeDef,false):clone(def,candidate);
    await reader.exec('BEGIN ISOLATION LEVEL READ COMMITTED;\n'+ddl+
      "\nSET LOCAL ROLE ink_product_owner; SET LOCAL request.jwt.claim.sub="+q(u.id)+"; SET LOCAL request.jwt.claims="+
      q(JSON.stringify({role:'authenticated',sub:u.id}))+";");
    await gate.exec('BEGIN; SELECT pg_advisory_xact_lock(579811,1221);');
    const pending=reader.exec("SELECT pg_temp.s5_frame_probe("+q(f.room)+"::uuid,"+q(u.id)+"::uuid)->'self';")
      .then(raw=>({raw}),error=>({error}));
    let reached=false;
    try{
      for(let n=0;n<100;n++){
        const check=await gate.exec(`SELECT EXISTS(SELECT FROM pg_locks WHERE pid=${pid} AND locktype='advisory'
          AND classid=579811 AND objid=1221 AND NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid)));`);
        if(check==='t'){reached=true;break;}
        if(reader.closed)break;
        await new Promise(resolve=>setTimeout(resolve,15));
      }
      if(reached&&move)await setupMove(f,actor,f.loops.find(x=>x.page!==String(before.pageId)));
    }finally{await gate.exec('ROLLBACK;');}
    const result=await pending;
    if(result.error)throw result.error;
    assert.ok(reached,'Expected reader to pause before engine read');
    s.read=descriptor(JSON.parse(result.raw));
    await reader.exec('ROLLBACK;');
    s.after=await fresh(actor);
    const response=await callRpc(u.client,'get_group_items_product_document_v1',{...stateArgs(f),p_frame:s.read});
    s.document=response.error??{ok:true,frame:response.data?.body?.pageId};
    s.consistent=JSON.stringify(s.read)===JSON.stringify(s.after);
    save();
    assert.equal(Number(s.after.progressVersion),Number(before.progressVersion)+(move?1:0));
    if(move)assert.notEqual(s.after.pageId,before.pageId);
    if(!candidate&&move){
      assert.deepEqual(s.read,{...before,progressVersion:s.after.progressVersion});
      assert.equal(response.error?.code,'22023');
      assert.match(response.error.message,/STALE_DOCUMENT/);
    }else{
      assert.deepEqual(s.read,s.after);
      assert.equal(response.error,null);
      assert.equal(String(response.data.body.pageId),String(s.after.pageId));
    }
  }
  try{
    await sample(0,false,false);await sample(0,true,false);
    for(let actor=0;actor<8;actor++)for(const candidate of actor%2?[true,false]:[false,true])
      await sample(actor,candidate,true);
    if(integrated){
      // Only the private clone's local record is changed. The real room is unaffected.
      report.boundaries=[];
      // Mutate the local copy after the heartbeat. The heartbeat requires a real session and participant.
      const line='  -- S5_ALIGNED_FRAME_V1.';
      const u=f.users[0];
      for(const [label,mutation] of [['epoch','m.owner_epoch:=m.owner_epoch+1;'],
          ['session','r.session_id:=NULL;'],['binding','r.binding:=NULL;'],['participant','m.participant_id:=NULL;']]){
        const ddl=once(clone(def,false),line,'  '+mutation+'\n'+line);
        await reader.exec('BEGIN;\n'+ddl+"\nSET LOCAL ROLE ink_product_owner; SET LOCAL request.jwt.claim.sub="+q(u.id)+
          "; SET LOCAL request.jwt.claims="+q(JSON.stringify({role:'authenticated',sub:u.id}))+";");
        await reader.exec(`DO $guard$ BEGIN
          PERFORM pg_temp.s5_frame_probe(${q(f.room)}::uuid,${q(u.id)}::uuid);
          RAISE EXCEPTION 'Expected boundary rejection';
        EXCEPTION WHEN insufficient_privilege THEN
          IF SQLERRM IS DISTINCT FROM 'PRODUCT_MATCH_UNAVAILABLE' THEN RAISE; END IF;
        END $guard$;`);
        await reader.exec('ROLLBACK;');
        report.boundaries.push(label);save();
      }
    }
    assert.equal(await reader.exec("SELECT to_regprocedure('pg_temp.s5_frame_probe(uuid,uuid)') IS NULL;"),'t');
    assert.equal(await jsonAsync(stateSql),def);report.unchanged=true;
  }finally{await Promise.allSettled([reader.close(),gate.close()]);}
}

