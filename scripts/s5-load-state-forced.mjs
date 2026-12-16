// Isolated semantic concurrency probe, not a latency/frequency measurement.
// The original and candidate readers run as transaction-local clones. An actual
// public lost_link/parry or due STATE commits while the reader is paused.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {readS5State} from '../components/group-items-jungle/s5UiContract.js';
import {createFixtureSnapshot} from './s5-roulette-fixture-snapshot.mjs';

const ref='ink_product.read_match_state_v1_grant(uuid,uuid)';
const probe='pg_temp.s5_forced_frame_probe';
const proposal='server-proposals/s5-integration-20261213/03-state-forced-frame.sql';
const q=x=>"'"+String(x).replaceAll("'","''")+"'";
const once=(s,a,b)=>{assert.equal(s.split(a).length,2,'Unique anchor '+a.slice(0,100));return s.replace(a,()=>b);};
const oldRefresh='    SELECT * INTO STRICT e FROM ink_product_engine.ink_members_v1 WHERE session_id=r.session_id AND user_id=p_actor;';
const newRefresh='    -- S5_FORCED_FRAME_V1: keep the member captured with b and wiki.';
const expected=new Map([
  ['d06bbc460ca67af5b692f33af6a2ebecbd254defa6765bad52890c8e3bff2b8c','f5ef9506f8e29ebcf1baede8dadd9e169807358095b50a61ddfe0000ea556011'],
  ['8abbd55b486879ea81f27d6695403fc59f21c83972b0c5bdae52414aed994979','0f229c06585779212620ab0fe9490e818a9f03e2eee92d23ff87a9e453c7365f'],
]);
const frame=b=>({page:b.self.currentPageId,revision:b.self.currentRevisionId,
  snapshot:b.self.currentSnapshotId,progress:String(b.self.progressVersion)});
const parser=b=>{
  try{return {ok:true,value:readS5State(structuredClone(b),b.self)};}
  catch(error){return {ok:false,error:String(error?.message??error)};}
};
const functionSql=`SELECT jsonb_build_object('definition',pg_get_functiondef(p.oid),'metadata',to_jsonb(p))
  FROM pg_proc p WHERE p.oid=${q(ref)}::regprocedure;`;
const catalogSql=`SELECT to_jsonb(encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.oid),'[]')::text,'UTF8')),'hex'))
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname IN ('ink_product','ink_product_engine','ink_product_events')
    OR (n.nspname='public' AND p.proname LIKE '%group_items%');`;

function clone(def,candidate){
  let ddl=once(def,'CREATE OR REPLACE FUNCTION ink_product.read_match_state_v1_grant(', 'CREATE FUNCTION '+probe+'(');
  const anchor=candidate?newRefresh:oldRefresh;
  ddl=once(ddl,anchor,'    PERFORM pg_catalog.pg_advisory_xact_lock(579813,3301);\n'+anchor);
  return ddl+';\nREVOKE ALL ON FUNCTION '+probe+'(uuid,uuid) FROM PUBLIC;\n'+
    'GRANT EXECUTE ON FUNCTION '+probe+'(uuid,uuid) TO ink_product_owner;';
}

/** Six exact interleavings; the full bad/good STATE bodies are saved in report. */
export async function checkForcedFrames({f,Connection,hash,jsonAsync,sqlAsync,callRpc,stateArgs,actionArgs,databaseUser,report,save}){
  assert.equal(process.env.GITHUB_REPOSITORY,'Yu-HsH/wiki');
  assert.equal(process.env.GITHUB_REF,'refs/heads/investigate/s5-db78-load-20261211');
  assert.equal(process.env.GITHUB_ACTIONS,'true');
  assert.equal(process.env.S5_INTEGRATED,'1');
  assert.equal(process.env.S5_FORCED_FRAME_ONLY,'1');
  assert.equal(process.env.LOAD_CELL,'L');
  assert.deepEqual(process.argv.slice(2),['--local-only','--db=78','--state-check']);
  assert.equal(f.users.length,8);assert.equal(new Set(f.users.map(x=>x.id)).size,8);
  assert.ok(['postgres','supabase_admin'].includes(databaseUser));
  assert.equal(f.held[0].item,'roulette');assert.equal(f.held[1].item,'ink');
  assert.equal(await jsonAsync(`SELECT to_jsonb(inet_server_addr() IS NULL AND current_database()='postgres'
    AND current_setting('app.s5_latency_profile')='local-only' AND current_setting('server_version')='17.6'
    AND (SELECT count(*) FROM supabase_migrations.schema_migrations)=78
    AND (SELECT count(*) FROM ink_product.rooms)=1
    AND EXISTS(SELECT FROM ink_product.rooms WHERE id=${q(f.room)}::uuid AND session_id=${q(f.session)}::uuid
      AND phase='playing' AND ink_product_engine.ink_s5_phase2_enabled_v1(session_id))
    AND (SELECT count(*) FROM ink_product_engine.ink_attack_roots_v1)=0
    AND (SELECT count(*) FROM ink_product_engine.ink_s4_effects_v1)=0
    AND NOT EXISTS(SELECT FROM ink_product_engine.ink_rights_v1 WHERE kind='protection' AND closed_at IS NULL));`),true);

  const original=await jsonAsync(functionSql),originalSha=hash(original.definition);
  assert.ok(expected.has(originalSha),'Exact integrated reader input required');
  const catalogBefore=await jsonAsync(catalogSql);
  const parserBytes=fs.readFileSync('components/group-items-jungle/s5UiContract.js');
  const parserBlob=createHash('sha1').update(Buffer.concat([Buffer.from('blob '+parserBytes.length+'\0'),parserBytes])).digest('hex');
  assert.equal(parserBlob,'84c06d6eeb35641373303722f9164a5009ea6fff','Unmodified production S5 parser');
  const install=fs.readFileSync(proposal,'utf8');
  Object.assign(report,{version:1,status:'preparing',samples:[],snapshot:{},originalSha,
    candidateSha:expected.get(originalSha),proposalSha256:hash(install),parser:{path:'components/group-items-jungle/s5UiContract.js',gitBlob:parserBlob,sha256:hash(parserBytes)},
    design:'Transaction-local private reader clones pause after the aligned base STATE/document read and immediately before the old member refresh. Real authenticated lost_link and parry/STATE perform the forced move on another connection. Original clock, warning deadline, RNG, locks and game rules stay active.',
    limitations:[
      'Deliberate advisory scheduling proves reachability and the parser invariant; it does not estimate race frequency or request latency.',
      'Only two already-held grants in the disposable fixture may be converted to normal lost_link/parry. This is semantic setup, not natural-grant load evidence.',
      'The private reader clone bypasses the outer public STATE wrapper for its paused projection. Attack, reflection, due resolution and recovery reads use genuine authenticated public RPCs.',
      'The selected fix captures the member frame used by frame-sensitive S5 fields. It does not claim every supplementary inventory/result/modifier field comes from one transaction-wide snapshot.',
      'Historical long-load invalid STATE bodies were not retained; this controlled reproduction cannot identify their exact failing field retrospectively.'
    ]});save();
  const observer=new Connection('forced-observer'),reader=new Connection('forced-reader'),gate=new Connection('forced-gate');
  const snapshotConnection=new Connection('forced-snapshot');
  const snapshot=createFixtureSnapshot({connection:snapshotConnection,fixture:f,databaseUser,report:report.snapshot,expectedActors:8});
  let captured=false,candidate;

  async function fresh(actor,label){
    const result=await callRpc(f.users[actor].client,'get_group_items_product_state_v1',stateArgs(f));
    assert.equal(result.error,null,label+' STATE '+JSON.stringify(result.error));
    assert.equal(result.data?.body?.code,'STATE',label);
    assert.equal(result.data.scope.actorId,f.users[actor].id);assert.equal(result.data.scope.sessionId,f.session);
    assert.equal(parser(result.data.body).ok,true,label+' production parser');
    return result;
  }
  async function convert(actor,item){
    const grant=f.held[actor].id;
    const result=await jsonAsync(`WITH old AS MATERIALIZED (
      SELECT g.* FROM ink_product_engine.ink_grants_v1 g JOIN ink_product_engine.ink_members_v1 m
        ON (m.session_id,m.participant_id,m.owner_epoch)=(g.session_id,g.owner_participant_id,g.owner_epoch)
      WHERE g.session_id=${q(f.session)}::uuid AND g.grant_id=${q(grant)}::uuid
        AND m.user_id=${q(f.users[actor].id)}::uuid AND g.consumed_at IS NULL
    ), changed AS (
      UPDATE ink_product_engine.ink_grants_v1 g SET item_id=${q(item)},base_tier='normal' FROM old
      WHERE (g.session_id,g.grant_id)=(old.session_id,old.grant_id) RETURNING to_jsonb(g) value
    ) SELECT jsonb_build_object('before',(SELECT to_jsonb(old) FROM old),'after',(SELECT value FROM changed));`);
    assert.ok(result.before&&result.after,'One owned held grant');
    assert.deepEqual(result.after,{...result.before,item_id:item,base_tier:'normal'});
    return {actor,item,grantId:grant,...result};
  }
  async function eventAudit(subject,oldProgress,rootId){
    return jsonAsync(`SELECT jsonb_build_object(
      'engineMember',(SELECT to_jsonb(m) FROM ink_product_engine.ink_members_v1 m
        WHERE m.session_id=${q(f.session)}::uuid AND m.user_id=${q(f.users[subject].id)}::uuid),
      'productMember',(SELECT to_jsonb(m) FROM ink_product.members m WHERE m.room_id=${q(f.room)}::uuid
        AND m.actor_id=${q(f.users[subject].id)}::uuid),
      'moves',(SELECT coalesce(jsonb_agg(to_jsonb(mv) ORDER BY version_after),'[]')
        FROM ink_product_engine.ink_moves_v1 mv JOIN ink_product_engine.ink_members_v1 m
          ON (mv.session_id,mv.actor_participant_id,mv.actor_epoch)=(m.session_id,m.participant_id,m.owner_epoch)
        WHERE m.session_id=${q(f.session)}::uuid AND m.user_id=${q(f.users[subject].id)}::uuid
          AND mv.version_after>${q(oldProgress)}::bigint),
      'root',(SELECT to_jsonb(r) FROM ink_product_engine.ink_attack_roots_v1 r
        WHERE r.session_id=${q(f.session)}::uuid AND r.root_id=${rootId?q(rootId)+'::uuid':'NULL::uuid'}),
      'children',(SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY child_id),'[]') FROM ink_product_engine.ink_attack_children_v1 c
        WHERE c.session_id=${q(f.session)}::uuid AND c.root_id=${rootId?q(rootId)+'::uuid':'NULL::uuid'}),
      'session',(SELECT jsonb_build_object('startedAt',s.started_at,'lifecycle',s.lifecycle_state,
        'deadline',ink_product.end_at_v1(s.session_id)) FROM ink_product_engine.ink_sessions_v1 s
        WHERE s.session_id=${q(f.session)}::uuid),
      'observedAt',clock_timestamp());`);
  }

  async function sample(kind,useCandidate){
    await snapshot.restore();
    const subject=kind==='reflection'?1:0;
    const row={kind,candidate:useCandidate,subject,startedAt:new Date().toISOString(),setup:[],commands:[]};
    report.samples.push(row);save();
    if(kind!=='control')row.setup.push(await convert(1,'lost_link'));
    if(kind==='reflection')row.setup.push(await convert(0,'parry'));
    const attacker=kind==='control'?null:await fresh(1,'attacker');
    const defender=kind==='reflection'?await fresh(0,'defender'):null;
    if(attacker){
      const held=attacker.data.body.inventory.find(x=>x.grantId===f.held[1].id);
      assert.equal(held?.itemId,'lost_link');assert.equal(held.effectiveTier,'normal');
    }
    if(defender){
      const held=defender.data.body.inventory.find(x=>x.grantId===f.held[0].id);
      assert.equal(held?.itemId,'parry');assert.equal(held.effectiveTier,'normal');
    }
    const ddl=clone(useCandidate?candidate.definition:original.definition,useCandidate);
    await reader.exec('BEGIN ISOLATION LEVEL READ COMMITTED;\n'+ddl+
      '\nSET LOCAL ROLE ink_product_owner; SET LOCAL request.jwt.claim.sub='+q(f.users[subject].id)+
      '; SET LOCAL request.jwt.claims='+q(JSON.stringify({role:'authenticated',sub:f.users[subject].id}))+';');
    let pending,rootId=null,childId=null;
    try{
      // This public read seeds/recently refreshes presence. The clone's touch
      // returns before a presence row lock, so the target can genuinely move.
      row.before=await fresh(subject,'subject before pause');
      const before=row.before.data.body;
      assert.equal(before.lastForcedMove,null);
      if(kind!=='control'){
        const target=kind==='reflection'?defender.data.body.self.participantId:before.self.participantId;
        assert.ok(attacker.data.body.targets.some(x=>x.participantId===target&&x.eligible));
        const args=actionArgs(f,'lost_link',{grantId:f.held[1].id,
          expectedInventoryVersion:String(attacker.data.body.self.inventoryVersion),targetParticipantId:target},randomUUID());
        const response=await callRpc(f.users[1].client,'act_group_items_product_v1',args);
        row.commands.push({actor:1,operation:'lost_link',args,response});save();
        assert.equal(response.error,null);assert.equal(response.data?.body?.code,'ATTACK_ACCEPTED');
        assert.equal(response.data.body.ok,true);assert.equal(response.data.body.tier,'normal');
        assert.equal(response.data.body.children.length,1);
        rootId=response.data.body.rootId;childId=response.data.body.children[0].childId;
      }
      await gate.exec('BEGIN; SELECT pg_advisory_xact_lock(579813,3301);');
      const pid=Number(await reader.exec('SELECT pg_backend_pid();'));assert.ok(Number.isSafeInteger(pid));
      row.readerPid=pid;
      pending=reader.exec(`SELECT ${probe}(${q(f.room)}::uuid,${q(f.users[subject].id)}::uuid);`)
        .then(raw=>({raw}),error=>({error}));
      let reached=false;
      for(let n=0;n<100;n++){
        const value=await gate.exec(`SELECT EXISTS(SELECT FROM pg_locks WHERE pid=${pid} AND locktype='advisory'
          AND classid=579813 AND objid=3301 AND NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid)));`);
        if(value==='t'){reached=true;break;}
        if(reader.closed)break;
        await delay(10);
      }
      assert.equal(reached,true,'Reader reached the post-base/pre-member-refresh pause');
      row.pausedAt=new Date().toISOString();
      row.readerLocks=await jsonAsync(`SELECT coalesce(jsonb_agg(jsonb_build_object('relation',l.relation::regclass::text,
        'mode',l.mode,'granted',l.granted) ORDER BY l.relation,l.mode),'[]') FROM pg_locks l
        WHERE l.pid=${pid} AND l.locktype='relation' AND l.relation IN (
          'ink_product.rooms'::regclass,'ink_product.members'::regclass,
          'ink_product_engine.ink_sessions_v1'::regclass,'ink_product_engine.ink_members_v1'::regclass,
          'ink_product_engine.ink_s3_presence_v1'::regclass);`);
      assert.ok(row.readerLocks.length>=4);
      assert.ok(row.readerLocks.every(x=>x.granted&&x.mode==='AccessShareLock'),
        'Reader must not acquire a session/member/presence write or row lock');
      row.atPause=await eventAudit(subject,before.self.progressVersion,rootId);
      assert.equal(String(row.atPause.engineMember.progress_version),String(before.self.progressVersion));
      assert.deepEqual(row.atPause.moves,[]);
      if(kind!=='control'){
        assert.equal(row.atPause.children.length,1);assert.equal(row.atPause.children[0].state,'pending');
        if(kind==='reflection'){
          const args=actionArgs(f,'parry',{grantId:f.held[0].id,childId},randomUUID());
          const response=await callRpc(f.users[0].client,'act_group_items_product_v1',args);
          row.commands.push({actor:0,operation:'parry',args,response});save();
          assert.equal(response.error,null);assert.equal(response.data?.body?.code,'PARRY_ACCEPTED');
          assert.equal(response.data.body.outcome,'reflected');
        }else{
          const remaining=await jsonAsync(`SELECT to_jsonb(greatest(0,extract(epoch FROM(due_at-clock_timestamp()))*1000))
            FROM ink_product_engine.ink_attack_roots_v1 WHERE session_id=${q(f.session)}::uuid AND root_id=${q(rootId)}::uuid;`);
          assert.ok(Number.isFinite(remaining)&&remaining<=2100,'Original 1500/2000ms warning window');
          await delay(Math.ceil(remaining)+30);
          const response=await fresh(2,'independent actor resolves due attack');
          row.commands.push({actor:2,operation:'get_group_items_product_state_v1',args:stateArgs(f),response});
        }
      }
      row.afterWriter=await eventAudit(subject,before.self.progressVersion,rootId);
      const expectedProgress=BigInt(before.self.progressVersion)+(kind==='control'?0n:1n);
      assert.equal(String(row.afterWriter.engineMember.progress_version),expectedProgress.toString());
      assert.equal(row.afterWriter.moves.length,kind==='control'?0:1,'One actual original-rule forced step');
      assert.equal(row.afterWriter.session.startedAt,row.atPause.session.startedAt);
      assert.equal(row.afterWriter.session.deadline,row.atPause.session.deadline);
      if(kind!=='control'){
        const move=row.afterWriter.moves[0],child=row.afterWriter.children[0];
        assert.equal(move.operation,'lost_link');assert.equal(String(move.version_after),expectedProgress.toString());
        assert.equal(child.state,'resolved');assert.equal(child.outcome,kind==='reflection'?'reflected':'hit');
        // The forced step is attributed to the accepted lost_link receipt;
        // resolution has its own worker/parry receipt and logical time.
        assert.equal(move.receipt_id,row.afterWriter.root.acceptance_receipt_id);
        assert.equal(move.logical_at,child.resolved_logical_at);
      }
      row.writerCommittedWhilePaused=true;save();
    }finally{
      await gate.exec('ROLLBACK;');
      if(pending){
        const result=await pending;
        if(result.error)row.readerError=String(result.error?.message??result.error);
        else {row.body=JSON.parse(result.raw);row.parse=parser(row.body);}
      }
      await reader.exec('ROLLBACK;');save();
    }
    assert.equal(row.readerError,undefined,'Paused reader completed');
    assert.ok(row.body);assert.equal(row.body.code,'STATE');
    assert.deepEqual(frame(row.body),frame(row.before.data.body),'Base frame was captured before the forced step');
    row.after=await fresh(subject,'recovery STATE');
    const after=row.after.data.body;
    if(kind==='control'){
      assert.equal(row.parse.ok,true);assert.deepEqual(frame(row.body),frame(after));
    }else{
      const move=row.afterWriter.moves[0];
      assert.equal(after.lastForcedMove.moveId,move.move_id);
      assert.equal(after.lastForcedMove.operation,'lost_link');
      assert.equal(after.lastForcedMove.pageId,move.to_page_id);
      assert.equal(after.lastForcedMove.revisionId,move.to_revision_id);
      assert.equal(after.lastForcedMove.progressVersion,String(move.version_after));
      if(useCandidate){
        assert.equal(row.parse.ok,true,'Captured member frame passes unmodified parser');
        assert.equal(row.body.lastForcedMove,null,'Future forced event is absent from the old frame');
      }else{
        assert.deepEqual(row.parse,{ok:false,error:'INVALID_S5_STATE'});
        assert.deepEqual(row.body.lastForcedMove,after.lastForcedMove,'Old reader mixed the committed future move into the old self');
        assert.notEqual(row.body.lastForcedMove.progressVersion,row.body.self.progressVersion);
      }
    }
    assert.equal(await reader.exec(`SELECT to_regprocedure('${probe}(uuid,uuid)') IS NULL;`),'t');
    row.completed=true;save();
  }

  try{
    await snapshot.capture();captured=true;
    candidate=JSON.parse(await observer.exec('BEGIN;\n'+install+'\n'+functionSql+'\nROLLBACK;'));
    assert.equal(hash(candidate.definition),expected.get(originalSha));
    assert.deepEqual({...candidate.metadata,prosrc:null},{...original.metadata,prosrc:null});
    assert.deepEqual(await jsonAsync(functionSql),original,'Candidate extraction rolled back');
    report.definition={original:original.definition,candidate:candidate.definition,metadataPreserved:true};
    report.status='running';save();
    for(const kind of ['control','due','reflection'])for(const useCandidate of [false,true])await sample(kind,useCandidate);
    report.reproduced=report.samples.filter(x=>!x.candidate&&x.kind!=='control'&&x.parse?.error==='INVALID_S5_STATE').length;
    report.fixed=report.samples.filter(x=>x.candidate&&x.kind!=='control'&&x.parse?.ok).length;
    assert.equal(report.reproduced,2);assert.equal(report.fixed,2);
    report.status='passed';
  }catch(error){
    report.status='failed';report.error=String(error?.message??error).slice(-2000);save();
    throw error;
  }finally{
    const failures=[];
    for(const c of [reader,gate,observer]){
      try{await c.exec('ROLLBACK;');}catch(error){failures.push(String(error?.message??error));}
    }
    if(captured){
      try{await snapshot.restore();report.fixtureRestored=true;}catch(error){failures.push(String(error?.message??error));}
    }
    try{await snapshot.cleanup();}catch(error){failures.push(String(error?.message??error));}
    try{
      assert.deepEqual(await jsonAsync(functionSql),original);
      assert.equal(await jsonAsync(catalogSql),catalogBefore);
      report.functionsRestored=true;report.catalogSha256=catalogBefore;
    }catch(error){failures.push(String(error?.message??error));}
    await Promise.allSettled([reader.close(),gate.close(),observer.close(),snapshotConnection.close()]);
    report.cleanupErrors=failures;report.finishedAt=new Date().toISOString();save();
    assert.deepEqual(failures,[],'All reader definitions, fixture rows and temporary objects restored');
  }
}
