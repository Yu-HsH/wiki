// Only in an ephemeral DB78 Actions stack. Preserve the ACL and restore both
// functions in finally. No endpoint, role, migration or browser changes.
import assert from 'node:assert/strict';
const quote=x=>"'"+String(x).replaceAll("'","''")+"'";
const state='get_group_items_product_state_v1';
const reader='ink_product.read_match_state_v1_grant(uuid,uuid)';
const wrapper='public.get_group_items_product_state_before_followup(uuid,uuid,jsonb)';
const expected=['d06bbc460ca67af5b692f33af6a2ebecbd254defa6765bad52890c8e3bff2b8c',
  '5373eefe337d7e62e2728aed339f921e4e1b71213553cff02d8766d3d5c911fa'];
const once=(s,from,to)=>{
  assert.equal(s.split(from).length,2,'unique anchor '+from.slice(0,65));
  return s.replace(from,()=>to);
};

// Observe the current socket backend, not another backend's allocations.
// Run ordinary transactions in one process and compare with a fresh process.
// This micro-test excludes PostgREST, sockets, movements and grant variation.
async function contextTrial({f,Connection,report,save}){
  const series=report.contextTrial=[];
  const actor=f.users[0].id, room=quote(f.room), binding=quote(JSON.stringify(f.binding));
  const tx=`BEGIN; SET LOCAL ROLE authenticated;
    SET LOCAL request.jwt.claims=${quote(JSON.stringify({role:'authenticated',sub:actor}))};
    SET LOCAL request.jwt.claim.sub=${quote(actor)};
    SELECT (public.get_group_items_product_room_v1(${room}::uuid,${binding}::jsonb) IS NOT NULL)::int;
    SELECT public.get_group_items_product_state_v1(${room}::uuid,${quote(f.session)}::uuid,${binding}::jsonb)#>>'{body,code}';
    COMMIT;\n`;
  const query=`WITH groups AS (SELECT name, count(*) n,sum(total_bytes) reserved,sum(used_bytes) used
     FROM pg_catalog.pg_backend_memory_contexts GROUP BY name)
    SELECT jsonb_build_object('pid',pg_backend_pid(),'reserved',sum(reserved),'used',sum(used),'contexts',sum(n),
      'groups',jsonb_object_agg(name,jsonb_build_array(n,reserved,used))) FROM groups;`;
  for(const limit of [256,32]){
    const c=new Connection('context-'+limit);
    const points=[];series.push(points);
    try{
      let last=0;
      for(const n of [0,1,8,32,64,128,256].filter(x=>x<=limit)){
        while(last<n){
          const count=Math.min(n-last,16);
          assert.deepEqual((await c.exec(tx.repeat(count))).split('\n'),Array(count).fill(['1','STATE']).flat());
          last+=count;
        }
        const row=JSON.parse(await c.exec(query));
        assert.ok(row.used>0 && row.reserved>=row.used);
        if(n)assert.equal(row.pid,points[0].pid);
        points.push({pairs:n,...row});save();
      }
    }finally{await c.close();}
  }
  assert.notEqual(series[0][0].pid,series[1][0].pid);
}

// Only the two playing checks and the aligned frame lookup signal a changed
// frame. All other errors propagate unchanged, including unrelated P0002.
export function candidate(read,wrap){
  const room="SELECT * INTO STRICT r FROM ink_product.rooms WHERE id=p_room AND phase='playing';";
  const member="SELECT * INTO STRICT m FROM ink_product.members WHERE room_id=r.id AND actor_id=p_actor AND status='playing';";
  const changed=`RETURN '{"code":"S5_RECHECK_TERMINAL"}'::jsonb;`;
  for(const line of [room,member]){
    read=once(read,line,line.replace('INTO STRICT','INTO')+' IF NOT FOUND THEN '+changed+' END IF;');
  }
  read=once(read,"RAISE EXCEPTION 'PRODUCT_MATCH_UNAVAILABLE' USING ERRCODE='42501';",changed);
  const call=/EXECUTE 'SELECT ink_product\.read_match_state_v1\(\$1,\$2\)'\s+INTO body USING r\.id,m\.actor_id;\s+IF jsonb_typeof\(body\) IS DISTINCT FROM 'object'\s+OR body->>'code' IS DISTINCT FROM 'STATE' THEN\s+RAISE EXCEPTION 'PRODUCT_INVALID_ENGINE_STATE';\s+END IF;/;
  const first=wrap.match(call);
  assert.ok(first && first.index===wrap.indexOf("EXECUTE 'SELECT ink_product.read_match_state_v1"));
  wrap=wrap.replace(call,()=>first[0].replace('IF jsonb_typeof(body)',`IF body='{"code":"S5_RECHECK_TERMINAL"}'::jsonb THEN
            DECLARE frame record;
            BEGIN
              SELECT rr AS room, mm AS member INTO frame
                FROM ink_product.rooms rr JOIN ink_product.members mm ON mm.room_id=rr.id
                WHERE rr.id=p_room AND rr.id=r.id AND rr.session_id=p_session AND rr.session_id=r.session_id
                  AND rr.binding=p_binding AND rr.binding=r.binding AND rr.phase='finished'
                  AND mm.actor_id=ink_product.request_actor_v1() AND mm.actor_id=m.actor_id
                  AND mm.owner_epoch=m.owner_epoch AND mm.participant_id=m.participant_id
                  AND mm.status IN ('finished','left');
              IF NOT FOUND THEN RAISE EXCEPTION 'PRODUCT_MATCH_UNAVAILABLE' USING ERRCODE='42501'; END IF;
              r:=frame.room; m:=frame.member;
              body:='{"ok":true,"code":"SESSION_TERMINAL","readOnly":true,"canAct":false}'::jsonb;
            END;
          ELSIF jsonb_typeof(body)`));
  return [read,wrap];
}

// Pause the first two genuine reads at distinct points. For actors 3 through 6
// corrupt only a local variable after auth. Actor 7 tests an unrelated error.
function withBarrier([read,wrap],f){
  const actor=i=>quote(f.users[i].id)+'::uuid';
  const enter='PERFORM pg_catalog.pg_advisory_xact_lock_shared(579812,2283);';
  const hook="EXECUTE 'SELECT ink_product.read_match_state_v1($1,$2)'";
  wrap=wrap.replace(hook,()=>`IF m.actor_id NOT IN (${actor(0)},${actor(2)}) THEN
            ${enter}
            IF m.actor_id=${actor(3)} THEN m.owner_epoch:=m.owner_epoch+1;
            ELSIF m.actor_id=${actor(4)} THEN m.participant_id:=NULL;
            ELSIF m.actor_id=${actor(5)} THEN p_session:=NULL;
            ELSIF m.actor_id=${actor(6)} THEN p_binding:=NULL;
            END IF;
          END IF;
          ${hook}`);
  const entry="IF p_actor IS DISTINCT FROM ink_product.request_actor_v1()";
  read=once(read,entry,`IF p_actor=${actor(7)} THEN RAISE no_data_found; END IF;
  ${entry}`);
  const later='IF ink_product_engine.ink_s5_phase2_enabled_v1(r.session_id) THEN';
  read=once(read,later,`IF p_actor=${actor(2)} THEN ${enter} END IF;
  ${later}`);
  return [read,wrap];
}

export async function httpEnd(ctx,checkDeadline){
  const {report,save,f,sqlAsync,jsonAsync,Connection,hash,stateArgs}=ctx;
  const env=process.env, arm=env.S5_END_HTTP;
  assert.ok(['original','candidate'].includes(arm));
  assert.deepEqual([env.GITHUB_ACTIONS,env.GITHUB_EVENT_NAME,env.GITHUB_REPOSITORY,env.GITHUB_REF,env.S5_INTEGRATED,env.LOAD_CELL,env.LOAD_DB],
    ['true','push','Yu-HsH/wiki','refs/heads/investigate/s5-db78-load-20261211','1','F','78']);
  assert.equal(await jsonAsync(`SELECT to_jsonb(inet_server_addr() IS NULL AND current_database()='postgres'
    AND current_setting('app.s5_latency_profile')='local-only' AND current_setting('server_version')='17.6'
    AND (SELECT count(*) FROM ink_product.rooms)=1 AND (SELECT count(*) FROM supabase_migrations.schema_migrations)=78
    AND (SELECT rolsuper FROM pg_roles WHERE rolname=current_user)
    AND EXISTS (SELECT FROM ink_product.rooms WHERE id=${quote(f.room)} AND phase='playing' AND session_id=${quote(f.session)}));`),true);
  const catalog=()=>jsonAsync(`SELECT jsonb_agg(jsonb_build_object('def',pg_get_functiondef(p.oid),
    'meta',md5((to_jsonb(p)-'prosrc')::text)) ORDER BY x.i)
    FROM unnest(ARRAY[${quote(reader)}::regprocedure,${quote(wrapper)}::regprocedure]) WITH ORDINALITY x(id,i)
    JOIN pg_proc p ON p.oid=x.id AND p.proowner='ink_product_owner'::regrole;`);
  const before=await catalog(),original=before.map(x=>x.def);
  assert.deepEqual(original.map(hash),expected);
  const changes=arm==='original'?original:candidate(...original);
  const obs=report.httpEnd={arm,source:expected,candidate:changes.map(hash),waiters:0,restored:false};
  report.limitations.push('Local socket memory contexts are not process RSS. Artificial barriers and negative controls only in the disposable stack.');
  const install=async defs=>{
    await sqlAsync('BEGIN; SET LOCAL lock_timeout=\'2s\';\n'+defs.join(';\n')+';\nCOMMIT;');
    assert.deepEqual((await catalog()).map(x=>[x.meta,hash(x.def)]),before.map((x,i)=>[x.meta,hash(defs[i])]));
  };
  const gate=new Connection('end-http-gate');
  const calls=[];
  try{
    if(arm==='candidate')await install(changes);
    await contextTrial(ctx);
    await install(withBarrier(changes,f));
    await gate.exec('BEGIN; SELECT pg_advisory_xact_lock(579812,2283);');
    const holdReaders=async()=>{
      const labels=['early','aligned','epoch','participant','session','binding','unrelated'];
      for(const [i,label] of labels.entries())calls.push((async()=>{
        const u=f.users[i+1];
        const {status,error,data}=await u.client.rpc(state,stateArgs(f)).abortSignal(AbortSignal.timeout(11000));
        return {label,status,sqlstate:error?.code??null,body:data?.body?.code??null,
          scoped:data?.scope?.actorId===u.id && data?.scope?.sessionId===f.session,
          terminal:data?.body?.readOnly===true && data?.body?.canAct===false && data?.body?.ok===true,
          noData:data==null};
      })().catch(()=>({label,status:0})));
      for(let n=0;n<75;n++){
        obs.waiters=Number(await gate.exec("SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND classid=579812 AND objid=2283 AND NOT granted;"));
        if(obs.waiters===7)break;
        await new Promise(resolve=>setTimeout(resolve,25));
      }
      obs.holdLocks=JSON.parse(await gate.exec(`WITH waiting AS (
        SELECT pid FROM pg_locks WHERE locktype='advisory' AND classid=579812 AND objid=2283 AND NOT granted)
        SELECT coalesce(jsonb_agg(t),'[]') FROM (
          SELECT locktype,mode,relation::regclass::text AS relation_name,count(*) n FROM pg_locks
          WHERE pid IN (SELECT pid FROM waiting) AND granted
            AND (locktype IN ('advisory','transactionid') OR mode='RowExclusiveLock')
          GROUP BY 1,2,3 ORDER BY 1,2,3) t;`));
      save();assert.equal(obs.waiters,7);
    };
    try{
      await checkDeadline({...ctx,holdReaders});
      obs.stillWaiting=Number(await gate.exec("SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND classid=579812 AND objid=2283 AND NOT granted;"));
    }
    finally{
      await gate.exec('ROLLBACK;');
      obs.responses=await Promise.all(calls);save();
    }
    assert.equal(obs.stillWaiting,7);
    for(const x of obs.responses){
      if(arm==='candidate' && ['early','aligned'].includes(x.label)){
        assert.deepEqual([x.status,x.body,x.scoped,x.terminal],[200,'SESSION_TERMINAL',true,true]);
      }else{
        const deny=x.label!=='unrelated' && (arm==='candidate'||x.label==='aligned');
        assert.deepEqual([x.status,x.sqlstate,x.noData],deny?[403,'42501',true]:[500,'P0002',true]);
      }
    }
    obs.after=await jsonAsync(`SELECT jsonb_build_object('rows',count(*),'people',count(DISTINCT participant_id),
      'zeroXp',count(*) FILTER(WHERE xp=0)) FROM ink_product.results WHERE room_id=${quote(f.room)};`);
    assert.deepEqual(obs.after,report.deadline.results);
    obs.passed=true;
  }finally{
    await gate.close();
    await install(original);
    obs.restored=true;save();
  }
}
