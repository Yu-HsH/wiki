// Ordered READ COMMITTED probes in private, transaction-local invoker copies only.
// Introduce a pause exactly before the phase-2 gameplay read, after the fast
// terminal check. All finalization goes through the original authenticated API.
import assert from 'node:assert/strict';
const q=x=>"'"+String(x).replaceAll("'","''")+"'";
const signature='public.get_group_items_product_state_before_followup(uuid,uuid,jsonb)';
const reader="EXECUTE 'SELECT ink_product.read_match_state_v1($1,$2)'";
const pattern=/EXECUTE 'SELECT ink_product\.read_match_state_v1\(\$1,\$2\)'\s+INTO body USING r\.id,m\.actor_id;\s+IF jsonb_typeof\(body\) IS DISTINCT FROM 'object'\s+OR body->>'code' IS DISTINCT FROM 'STATE' THEN\s+RAISE EXCEPTION 'PRODUCT_INVALID_ENGINE_STATE';\s+END IF;/;
const testName='pg_temp.s5_end_frame';
const rewrite=(original,scenario)=>{
  const head='CREATE OR REPLACE FUNCTION public.get_group_items_product_state_before_followup(';
  assert.ok(original.startsWith(head) && original.includes('SECURITY DEFINER'));
  const privateCopy=original.replace(head,'CREATE FUNCTION '+testName+'(').replace('SECURITY DEFINER','SECURITY INVOKER');
  const found=privateCopy.match(pattern);
  assert.ok(found && found.index===privateCopy.indexOf(reader));
  const inner=found[0];
  // Fail closed for every other error, an unchanged live game, or any
  // difference in the original room binding and member identity.
  const guarded=`BEGIN
            ${inner}
          EXCEPTION WHEN no_data_found THEN
            DECLARE final_room ink_product.rooms; final_member ink_product.members;
            BEGIN
              SELECT * INTO final_room FROM ink_product.rooms
                WHERE id=r.id AND id=p_room AND session_id=p_session AND binding=p_binding AND phase='finished';
              IF NOT FOUND THEN RAISE; END IF;
              SELECT * INTO final_member FROM ink_product.members WHERE room_id=r.id
                AND actor_id=ink_product.request_actor_v1() AND actor_id=m.actor_id
                AND owner_epoch=m.owner_epoch AND participant_id=m.participant_id
                AND status IN ('finished','left');
              IF NOT FOUND THEN RAISE; END IF;
              r:=final_room; m:=final_member;
              body:='{"ok":true,"code":"SESSION_TERMINAL","readOnly":true,"canAct":false}'::jsonb;
            END;
          END;`;
  const pre=scenario==='epoch'?'m.owner_epoch:=m.owner_epoch+1;':scenario==='binding'?'p_binding:=NULL;':'';
  const pause=scenario==='live'?'':'PERFORM pg_catalog.pg_advisory_xact_lock_shared(579811,2282);\n';
  return privateCopy.replace(pattern,()=>pause+pre+(scenario==='original'?inner:guarded))+';';
};
export async function raceReaders({f,Connection,jsonAsync,hash,report,save},finish){
  assert.equal(process.env.GITHUB_REF,'refs/heads/investigate/s5-db78-load-20261211');
  assert.equal(process.env.S5_INTEGRATED,'1');
  assert.equal(process.env.LOAD_CELL,'F');
  assert.equal(process.env.GITHUB_ACTIONS,'true');
  assert.ok(['action','state'].includes(process.env.S5_DEADLINE_FIRST));
  const definition=()=>jsonAsync('SELECT to_jsonb(pg_get_functiondef('+q(signature)+'::regprocedure));');
  const def=await definition(),users=f.users;
  const race=report.race={source:hash(def),readers:{},barrier:false};save();
  const gate=new Connection('end-gate'),conns=[];
  const waits=[];
  const setup=async (scenario,i)=>{
    const c=new Connection('end-'+scenario);conns.push(c);
    const id=users[i].id;
    const ddl=rewrite(def,scenario);
    const pid=Number(await c.exec('SELECT pg_backend_pid();'));assert.ok(Number.isSafeInteger(pid));
    const log=race.readers[scenario]={actor:i,pid,ddl:hash(ddl)};
    const run=`SELECT ${testName}(${q(f.room)}::uuid,${q(f.session)}::uuid,${q(JSON.stringify(f.binding))}::jsonb)->'body' INTO b;`;
    await c.exec(`BEGIN ISOLATION LEVEL READ COMMITTED;
      SET LOCAL lock_timeout='20s';
      ${ddl}
      REVOKE ALL ON FUNCTION ${testName}(uuid,uuid,jsonb) FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION ${testName}(uuid,uuid,jsonb) TO ink_product_owner;
      SET LOCAL ROLE ink_product_owner;
      SET LOCAL request.jwt.claim.sub=${q(id)};
      SET LOCAL request.jwt.claims=${q(JSON.stringify({role:'authenticated',sub:id}))};`);
    const req=c.exec(`DO $probe$ DECLARE b jsonb; trace text; BEGIN
       ${run}
       PERFORM set_config('s5test.obs',jsonb_build_object('code',b->>'code','canAct',b->'canAct','readOnly',b->'readOnly')::text,true);
       EXCEPTION WHEN no_data_found THEN
         GET STACKED DIAGNOSTICS trace=PG_EXCEPTION_CONTEXT;
         PERFORM set_config('s5test.obs',jsonb_build_object('sqlstate',SQLSTATE,
           'reader',position('read_match_state_v1_grant' in trace)>0)::text,true);
       END $probe$; SELECT current_setting('s5test.obs');`,26000)
      .then(raw=>{log.response=JSON.parse(raw);return null;}).catch(e=>e);
    return {pid,req};
  };
  try{
    const live=await setup('live',0);
    const problem=await live.req;if(problem)throw problem;
    assert.equal(race.readers.live.response.code,'STATE');
    await conns[0].exec('ROLLBACK;');
    await gate.exec('BEGIN; SELECT pg_advisory_xact_lock(579811,2282);');
    try{
      for(const tag of ['original','guarded','epoch','binding'])waits.push(await setup(tag,waits.length+1));
      for(let n=0;n<100;n++){
        const total=await gate.exec(`SELECT count(*) FROM pg_locks WHERE locktype='advisory'
          AND classid=579811 AND objid=2282 AND NOT granted AND pid IN(${waits.map(o=>o.pid).join(',')});`);
        if(total==='4'){race.barrier=true;break;}
        if(conns.some(c=>c.closed))break;
        await new Promise(r=>setTimeout(r,20));
      }
      save();
      if(race.barrier)await finish();
    }finally{await gate.exec('ROLLBACK;');}
    for(const item of waits){const problem=await item.req;if(problem)throw problem;}
    save();
    assert.ok(race.barrier);
    assert.deepEqual(race.readers.guarded.response,{code:'SESSION_TERMINAL',readOnly:true,canAct:false});
    for(const tag of ['original','epoch','binding'])assert.deepEqual(race.readers[tag].response,{sqlstate:'P0002',reader:true});
  }finally{
    await Promise.allSettled([gate,...conns].map(c=>c.close()));
  }
  assert.equal(hash(await definition()),race.source);
  race.passed=true;save();
}
