// Disposable DB78. A dedicated psql connection is owned and closed by the caller.
// Tokens and input hashes stay in PostgreSQL. No enclosing transaction may be active.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const scenarios = ['options', 'first', 'last', 'previous-first', 'previous-last'];
const pairs = 16;
const digest = s => createHash('sha256').update(s).digest('hex');
const uuid = s => {
  assert.match(s, /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
  return "'"+s+"'::uuid";
};
function stats(values) {
  const a = [...values].sort((x, y) => x - y);
  assert.equal(a.length, pairs);
  return {n: a.length, median: (a[7]+a[8])/2, min: a[0], max: a.at(-1)};
}
function summarize(samples, scenario) {
  const rows=samples.filter(x=>x.scenario===scenario);
  const times=flag=>rows.filter(x=>x.candidate===flag).map((x,i)=>{
    assert.equal(x.pair,i);
    return x.ms;
  });
  const base=times(false), candidate=times(true);
  const delta=candidate.map((v,i)=>v-base[i]);
  return {base:stats(base),candidate:stats(candidate),pairedDeltaMs:stats(delta),
    candidateFaster:delta.filter(v=>v<0).length};
}

export async function measureManual({f, connection, plan}) {
  assert.equal(process.env.GITHUB_REPOSITORY,'Yu-HsH/wiki');
  assert.equal(process.env.GITHUB_REF,'refs/heads/investigate/s5-db78-load-20261211');
  assert.equal(process.env.GITHUB_EVENT_NAME,'push');
  assert.equal(f.users.length,8);
  assert.equal(f.held[0].item,'roulette');
  const installSha=digest(plan.installSql), restoreSha=digest(plan.restoreSql);
  assert.equal(installSha,'504b553d2fe22cdee4072fdb8e46a9de0fb46926e65c363069c20c6ddde418fe');
  assert.equal(restoreSha,'cf3b852c4a2fdc01276064464d6e6644499bb59e43729029e4649e19b4d9db68');
  const session=uuid(f.session), grant=uuid(f.held[0].id), target=uuid(f.users[4].id);
  const exec=sql=>connection.exec(sql);
  const read=async sql=>JSON.parse(await exec(sql));
  const fingerprint=`SELECT jsonb_build_object(
    'local',inet_server_addr() IS NULL AND current_database()='postgres'
      AND current_setting('app.s5_latency_profile',true)='local-only'
      AND current_setting('statement_timeout')='8s',
    'helperAbsent',NOT EXISTS(SELECT FROM pg_proc WHERE pronamespace='ink_product_engine'::regnamespace
      AND proname='s5_ci_first_trap_option_v1'),
    'catalog',(SELECT md5(string_agg(to_jsonb(p)::text,',' ORDER BY p.oid))
      FROM pg_proc p WHERE p.pronamespace IN ('ink_product_engine'::regnamespace,'ink_product'::regnamespace)),
    'members',(SELECT md5(string_agg(to_jsonb(m)::text,',' ORDER BY participant_id))
      FROM ink_product_engine.ink_members_v1 m WHERE session_id=${session}),
    'grants',(SELECT md5(string_agg(to_jsonb(g)::text,',' ORDER BY grant_id))
      FROM ink_product_engine.ink_grants_v1 g WHERE session_id=${session}),
    'effects',(SELECT count(*) FROM ink_product_engine.ink_s4_effects_v1 WHERE session_id=${session}),
    'traps',(SELECT count(*) FROM ink_product_engine.ink_s4_traps_v1 WHERE session_id=${session}),
    'grant',(SELECT item_id FROM ink_product_engine.ink_grants_v1 WHERE session_id=${session}
      AND grant_id=${grant} AND consumed_at IS NULL));`;
  const before=await read(fingerprint);
  assert.ok(before.local && before.catalog && before.members && before.grants && before.helperAbsent);
  assert.ok(before.grant==='roulette' && before.traps===0 && before.effects===0);
  const samples=[];
  let installed=false, switches=0;
  async function select(candidate) {
    if(candidate===installed)return;
    await exec(candidate ? plan.installSql : plan.restoreSql);
    installed=candidate;
    switches++;
  }

  // Each sample has its own SQL statement deadline. Construct a valid token outside
  // the timed interval and verify the same semantic result before rolling back.
  async function sample(scenario,candidate) {
    const index=scenarios.indexOf(scenario);
    assert.ok(index>=0);
    const options=scenario==='options';
    const position=scenario.endsWith('last') ? -1 : 0;
    const when=scenario.startsWith('previous-') ? "t-interval '1 microsecond'" : 't';
    const operation=options?'trap_options':'trap_install';
    const row=await read(`DO $manual$
    DECLARE
      sid uuid := ${session}; gid uuid := ${grant}; rec uuid;
      who ink_product_engine.ink_members_v1; victim ink_product_engine.ink_members_v1;
      -- The transaction time is identical in every sample and every arm.
      t timestamptz := to_timestamp((floor(extract(epoch FROM transaction_timestamp())/10)+1)*10);
      payload jsonb; opts jsonb; expected_page text; reply jsonb; elapsed numeric;
      started timestamptz; event_seq bigint; input_hash text;
      key_name text := 'app.s5_manual_input_${index}';
    BEGIN
      ASSERT current_user='ink_product_owner' AND current_setting('statement_timeout')='8s';
      ASSERT EXISTS(SELECT FROM pg_proc WHERE pronamespace='ink_product_engine'::regnamespace
        AND proname='s5_ci_first_trap_option_v1')=${candidate};
      SELECT m.* INTO STRICT who FROM ink_product_engine.ink_members_v1 m
        JOIN ink_product_engine.ink_grants_v1 g ON g.session_id=m.session_id
          AND g.owner_participant_id=m.participant_id AND g.owner_epoch=m.owner_epoch
        WHERE g.session_id=sid AND g.grant_id=gid AND g.item_id='trap' AND g.consumed_at IS NULL;
      SELECT * INTO STRICT victim FROM ink_product_engine.ink_members_v1
        WHERE session_id=sid AND user_id=${target};
      SELECT receipt_id INTO STRICT rec FROM ink_product_engine.ink_receipts_v1
        WHERE session_id=sid ORDER BY receipt_id LIMIT 1;
      opts:=ink_product_engine.ink_s4_trap_choices_v1(sid,who,victim.participant_id,gid,${when});
      ASSERT jsonb_array_length(opts)=870 AND opts->0->>'pageId'<>opts->-1->>'pageId';
      expected_page:=opts->${position}->>'pageId';
      payload:=jsonb_build_object('grantId',gid,'expectedInventoryVersion',who.inventory_version::text,
        'targetParticipantId',victim.participant_id);
      IF '${operation}'='trap_install' THEN
        payload:=payload || jsonb_build_object('selectionToken',opts->${position}->>'selectionToken');
      END IF;
      input_hash:=encode(sha256(convert_to(jsonb_build_array(sid,who,victim,rec,t,payload,opts)::text,'UTF8')),'hex');
      IF current_setting(key_name,true) IS NULL THEN PERFORM set_config(key_name,input_hash,true); END IF;
      ASSERT current_setting(key_name)=input_hash;
      BEGIN
        started:=clock_timestamp();
        reply:=ink_product_engine.ink_s5_phase2_trap_v1(sid,who,'${operation}',payload,t,rec,'normal');
        elapsed:=extract(epoch FROM clock_timestamp()-started)*1000;
        IF '${operation}'='trap_options' THEN
          ASSERT reply=jsonb_build_object('accepted',true,'code','TRAP_OPTIONS','options',opts);
          ASSERT NOT EXISTS(SELECT FROM ink_product_engine.ink_s4_traps_v1 WHERE session_id=sid);
        ELSE
          ASSERT (reply-'trapId')=jsonb_build_object('accepted',true,'code','TRAP_INSTALLED');
          ASSERT EXISTS(SELECT FROM ink_product_engine.ink_s4_traps_v1
            WHERE session_id=sid AND trap_id=(reply->>'trapId')::uuid AND destination=expected_page
              AND participant_id=victim.participant_id AND owner_epoch=victim.owner_epoch
              AND progress_version=victim.progress_version AND source_grant_id=gid AND tier='normal'
              AND installed_receipt_id=rec AND phase2_contract);
        END IF;
        SELECT recipient_event_seq INTO STRICT event_seq FROM ink_product_engine.ink_members_v1
          WHERE session_id=sid AND participant_id=victim.participant_id;
        ASSERT event_seq=victim.recipient_event_seq+${options?0:1};
        RAISE EXCEPTION USING ERRCODE='P5M01',MESSAGE='undo one manual trap';
      EXCEPTION WHEN SQLSTATE 'P5M01' THEN NULL;
      END;
      ASSERT NOT EXISTS(SELECT FROM ink_product_engine.ink_s4_traps_v1 WHERE session_id=sid);
      ASSERT EXISTS(SELECT FROM ink_product_engine.ink_members_v1
        WHERE session_id=sid AND participant_id=victim.participant_id AND recipient_event_seq=victim.recipient_event_seq);
      PERFORM set_config('app.s5_manual_sample',jsonb_build_object(
        'ms',elapsed,'code',reply->>'code','accepted',reply->'accepted')::text,true);
    END $manual$;
    SELECT current_setting('app.s5_manual_sample')::jsonb;`);
    assert.equal(row.code,options?'TRAP_OPTIONS':'TRAP_INSTALLED');
    assert.equal(row.accepted,true);
    assert.ok(Number.isFinite(row.ms)&&row.ms>=0);
    return row;
  }

  try {
    await exec(`BEGIN ISOLATION LEVEL REPEATABLE READ;
      SET LOCAL plpgsql.check_asserts=on;
      SET LOCAL statement_timeout='8s';
      SET LOCAL track_functions='none';
      SET LOCAL ROLE ink_product_owner;
      UPDATE ink_product_engine.ink_grants_v1 SET item_id='trap', base_tier='normal'
        WHERE session_id=${session} AND grant_id=${grant} AND item_id='roulette' AND consumed_at IS NULL;`);
    for(let pair=0;pair<pairs;pair++){
      const order=pair%2 ? [true,false] : [false,true];
      const start=pair%scenarios.length;
      const cases=[...scenarios.slice(start),...scenarios.slice(0,start)];
      for(const candidate of order) {
        await select(candidate);
        // Warm both statements for both arms, including when the function was just replaced.
        await sample('options',candidate);
        await sample('last',candidate);
        await sample('first',candidate);
        for(const scenario of cases) samples.push({pair,candidate,scenario,...await sample(scenario,candidate)});
      }
    }
    await select(false);
  } finally {
    if(!connection.closed)await exec('ROLLBACK;');
  }
  assert.deepEqual(await read(fingerprint),before);
  assert.equal(samples.length,2*pairs*scenarios.length);
  return {status:'passed',rolledBack:true,installSha,restoreSha,pairs,switches,samples,
    summary:Object.fromEntries(scenarios.map(name=>[name,summarize(samples,name)])),
    policy:{players:8,links:870,tier:'normal',order:'ABBA repeated, rotating cases within pairs',
      warmupsPerArmPerPair:['options','last','first'],excludedWarmups:6*pairs,statementTimeoutMs:8000,
      input:'One session, member, target, grant and fixed transaction time. Previous token from 1 microsecond before the 10s boundary.',
      timing:'Server clock around private phase-2 trap call only, excludes token preparation, DDL, checks, network, public RPC and rollback.',
      checks:'Complete options response, installation code and destination, event increment, input equality, per-call undo and final catalog/member/grant restoration.'}};
}
