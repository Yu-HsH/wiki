// Isolated DB78 fixture only. Move the synthetic start and deadline together.
// All actions and state reads use the unmodified public HTTP API as actor 0.
import assert from 'node:assert/strict';

const stateName='get_group_items_product_state_v1';
const actName='act_group_items_product_v1';
const q=v=>{assert.match(v,/^[0-9a-f-]{36}$/);return "'"+v+"'::uuid";};
export async function checkDeadline({first,f,sqlAsync,jsonAsync,stateArgs,actionArgs,normalPayload,report,save,holdReaders}){
  assert.equal(process.env.GITHUB_REPOSITORY,'Yu-HsH/wiki');
  assert.equal(process.env.GITHUB_REF,'refs/heads/investigate/s5-db78-load-20261211');
  assert.equal(process.env.GITHUB_EVENT_NAME,'push');
  assert.equal(process.env.S5_INTEGRATED,'1');
  assert.equal(process.env.LOAD_CELL,'F');
  assert.equal(process.env.LOAD_DB,'78');
  assert.equal(process.env.GITHUB_ACTIONS,'true');
  assert.ok(!process.env.S5_REST_POOL && ['action','state'].includes(first));
  assert.equal(f.users.length,8);
  const r=q(f.room), s=q(f.session), actor=q(f.users[0].id);
  const client=f.users[0].client;
  assert.equal(await jsonAsync(`SELECT to_jsonb(inet_server_addr() IS NULL AND current_database()='postgres' AND
    current_setting('app.s5_latency_profile')='local-only' AND (SELECT count(*) FROM ink_product.rooms)=1 AND
    (SELECT count(*) FROM ink_product_engine.ink_sessions_v1)=1 AND EXISTS (SELECT FROM ink_product.rooms
    WHERE id=${r} AND session_id=${s} AND phase='playing' AND ink_product.is_next_v1(id))); `),true);
  const obs=report.deadline={first,steps:[],clock:'synthetic age 1196 seconds then wait for natural expiry',actor:0};
  const state=stateArgs(f);
  const rpc=async(label,name,args)=>{
    const {status,data,error}=await client.rpc(name,args).abortSignal(AbortSignal.timeout(12000));
    const b=data?.body;
    const reason=['PRODUCT_MATCH_READ_ONLY','PRODUCT_MATCH_UNAVAILABLE','PRODUCT_REQUEST_REUSED',
      'S3 authority time regression','PRODUCT_XP_NOT_POSTED','NEED_SUPPLY_TICK','Invalid S3 supply authority'].includes(error?.message)?error.message:null;
    const row={label,status,sqlstate:error?.code??null,reason,code:b?.code??null,ok:b?.ok??null,readOnly:b?.readOnly??null,canAct:b?.canAct??null};
    obs.steps.push(row);save();return {row,body:b};
  };
  const initial=await rpc('before',stateName,state);
  assert.equal(initial.row.code,'STATE');
  const target=f.loops.find(p=>p.page!==String(initial.body.self.currentPageId));
  assert.ok(target);
  const args=actionArgs(f,'normal_link',normalPayload(f,initial.body,target));
  const sample=()=>jsonAsync(`SELECT jsonb_build_object('phase',r.phase,'endReason',l.end_reason,
     'closed',l.closed_at IS NOT NULL,'past',clock_timestamp()>=l.deadline_at,
     'seconds',extract(epoch from l.deadline_at-l.started_at),
     'progress',m.progress_version::text,'samePage',m.snapshot_id=${q(initial.body.self.currentSnapshotId)},
     'receipts',(SELECT count(*) FROM ink_product.match_receipts WHERE room_id=${r} AND actor_id=${actor}
       AND request_id=${q(args.p_request)}))
     FROM ink_product.rooms r JOIN ink_product.group_lifecycle_v1 l ON l.room_id=r.id
       JOIN ink_product.members m ON m.room_id=r.id AND m.actor_id=${actor} WHERE r.id=${r} AND r.session_id=${s};`);
  obs.before=await sample();assert.equal(obs.before.past,false);assert.ok(obs.before.samePage);
  // First reach the two read windows on a normal playing session. Re-aging
  // before this point can make a paused HTTP reader perform catch-up work.
  if(holdReaders)await holdReaders();
  await sqlAsync(`BEGIN; SET LOCAL lock_timeout='3s'; SET LOCAL ROLE ink_product_owner;
    UPDATE ink_product_engine.ink_sessions_v1 SET started_at=clock_timestamp()-interval '1196 seconds'
       WHERE session_id=${s};
    UPDATE ink_product.group_lifecycle_v1 SET started_at=s.started_at,deadline_at=s.started_at+interval '20 minutes'
       FROM ink_product_engine.ink_sessions_v1 s WHERE s.session_id=${s} AND room_id=${r};
    COMMIT;`);
  // The checkpoint clamps dispatch to deadline - 1 microsecond. A retroactive
  // deadline could precede a receipt already accepted from an actual move.
  obs.preExpiry=await jsonAsync(`SELECT jsonb_build_object(
    'ahead',l.deadline_at > clock_timestamp(),
    'consistent',NOT EXISTS(SELECT FROM ink_product_engine.ink_receipts_v1
      WHERE session_id=${s} AND authority_received_at>l.deadline_at-interval '1 microsecond'))
    FROM ink_product.group_lifecycle_v1 l WHERE room_id=${r};`);
  assert.deepEqual(obs.preExpiry,{ahead:true,consistent:true});
  await new Promise(resolve=>setTimeout(resolve,4400));
  obs.due=await sample();save();
  assert.equal(obs.due.seconds,1200);assert.ok(obs.due.past && !obs.due.closed && obs.due.phase==='playing');
  const checkState=async label=>{
    const {row}=await rpc(label,stateName,state);
    assert.deepEqual([row.status,row.code,row.readOnly,row.canAct],[200,'SESSION_TERMINAL',true,false]);
  };
  const expectDenied=({row})=>{
    assert.deepEqual([row.status,row.sqlstate,row.reason],[403,'42501','PRODUCT_MATCH_READ_ONLY']);
  };
  if(first==='state')await checkState('settle-via-state');
  const last=await rpc('last-action',actName,args);
  if(first==='action'){
    assert.deepEqual([last.row.status,last.row.code,last.row.ok],[200,'MATCH_FINISHED',false]);
    assert.ok(last.body.receiptId);
    const replay=await rpc('same-request',actName,args);
    assert.equal(replay.row.status,200);
    assert.deepEqual(replay.body,last.body);
    obs.replayIdentical=true;
  }else expectDenied(last);
  expectDenied(await rpc('new-request',actName,actionArgs(f,'normal_link',args.p_payload)));
  await checkState('final-state');
  obs.after=await sample();save();
  assert.equal(obs.after.phase,'finished');
  assert.equal(obs.after.endReason,'time_limit');
  assert.ok(obs.after.closed && obs.after.samePage && obs.after.progress===obs.before.progress);
  assert.equal(obs.after.receipts,first==='action'?1:0);
  obs.results=await jsonAsync(`SELECT jsonb_build_object('rows',count(*),'people',count(DISTINCT participant_id),
    'zeroXp',count(*) FILTER(WHERE xp=0)) FROM ink_product.results WHERE room_id=${r};`);
  assert.deepEqual(obs.results,{rows:8,people:8,zeroXp:8});
  obs.passed=true;
}
