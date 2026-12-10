// Disposable DB77 observer. It calls original public action authority unchanged.
// The caller owns global track_functions configuration and restores it separately.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';

export const ROULETTE_PROFILE_ACTION_NAME = 's5_ci_timed_action_profile_v1';
export const ROULETTE_PROFILE_ACTION_SIGNATURE = `public.${ROULETTE_PROFILE_ACTION_NAME}(uuid,uuid,jsonb,uuid,text,jsonb,text,boolean)`;
const originalSignature = 'public.act_group_items_product_v1(uuid,uuid,jsonb,uuid,text,jsonb)';
// Retained DB77 definition: attempt4 md5=6dd1d6a...; the offline canonical
// definition SHA was also captured in production-catalog-comparison-20261210.
const originalActionSha256 = '111932791a678a75bb1287154c242b2682ef568ef17de31bed89cbbad6a82d18';
const q = value => "'" + String(value).replaceAll("'", "''") + "'";
const hash = value => createHash('sha256').update(value).digest('hex');
const uuid = value => assert.match(value, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i);

export const FUNCTION_STATISTICS_NOTES = Object.freeze({
  source: 'PostgreSQL 17 pg_stat_xact_user_functions; current backend/transaction before-after, not global cumulative deltas.',
  totalMs: 'Includes completed tracked callees. Do not add parent totalMs and descendant totalMs.',
  selfMs: 'Excludes tracked callees; includes work in SQL statements and any untracked/inlined callees.',
  incomplete: 'SQL functions eligible for inlining are not tracked, even with track_functions=all. Missing rows do not prove no call.',
  rollback: 'Completed-call accounting across an exception rollback must pass the retained temporary-function canary in this actual DB.',
  error: 'An original action exception propagates unchanged. No fabricated server end time or function profile is returned for that request.',
  http: 'The extra wrapper changes route/payload/serialization. DB action timing excludes snapshot and wrapper construction overhead.',
  sources: ['https://www.postgresql.org/docs/17/monitoring-stats.html', 'https://www.postgresql.org/docs/17/runtime-config-statistics.html']
});

/** One scalar SELECT, usable as a PL/pgSQL assignment subquery. No trailing ;. */
export function functionStatsSnapshotSql() {
  return `SELECT coalesce(jsonb_agg(jsonb_build_object(
    'oid',s.funcid::text,'schema',s.schemaname,'name',s.funcname,
    'arguments',pg_get_function_identity_arguments(s.funcid),'language',l.lanname,
    'calls',s.calls::text,'totalMs',s.total_time,'selfMs',s.self_time)
    ORDER BY s.schemaname,s.funcname,s.funcid),'[]'::jsonb)
  FROM pg_catalog.pg_stat_xact_user_functions s
  JOIN pg_catalog.pg_proc p ON p.oid=s.funcid
  JOIN pg_catalog.pg_language l ON l.oid=p.prolang
  WHERE s.schemaname IN ('public','ink_product','ink_product_engine','ink_product_events')
    AND s.funcname<>${q(ROULETTE_PROFILE_ACTION_NAME)} AND s.calls>0`;
}

/** Independent JS delta, retaining raw snapshots in the caller's report. */
export function functionStatsDelta(before, after) {
  assert.ok(Array.isArray(before) && Array.isArray(after));
  const maps = [before, after].map(rows => {
    const map = new Map();
    for (const row of rows) {
      assert.match(row.oid, /^\d+$/); assert.match(String(row.calls), /^\d+$/);
      assert.equal(typeof row.schema, 'string'); assert.equal(typeof row.name, 'string');
      assert.equal(typeof row.arguments, 'string');
      assert.ok(Number.isFinite(row.totalMs) && row.totalMs >= 0);
      assert.ok(Number.isFinite(row.selfMs) && row.selfMs >= 0);
      assert.ok(!map.has(row.oid), 'Duplicate function OID in one snapshot');
      map.set(row.oid, row);
    }
    return map;
  });
  const result = [];
  for (const oid of new Set([...maps[0].keys(), ...maps[1].keys()])) {
    const b = maps[0].get(oid), a = maps[1].get(oid);
    assert.ok(a, 'Tracked function disappeared inside an action transaction');
    if (b) for (const key of ['schema','name','arguments','language']) assert.equal(a[key], b[key]);
    const calls = BigInt(a.calls) - BigInt(b?.calls ?? 0);
    const totalMs = a.totalMs - (b?.totalMs ?? 0), selfMs = a.selfMs - (b?.selfMs ?? 0);
    assert.ok(calls >= 0n && calls <= BigInt(Number.MAX_SAFE_INTEGER), 'Function call delta outside safe range');
    assert.ok(totalMs >= -1e-6 && selfMs >= -1e-6, 'Function timing counter decreased');
    if (calls || totalMs > 1e-6 || selfMs > 1e-6)
      result.push({ oid, schema: a.schema, name: a.name, arguments: a.arguments,
        language: a.language, calls: Number(calls), totalMs: Math.max(0, totalMs), selfMs: Math.max(0, selfMs) });
  }
  return result.sort((a,b) => b.selfMs-a.selfMs || `${a.schema}.${a.name}`.localeCompare(`${b.schema}.${b.name}`));
}

function localGuard(databaseUser) {
  assert.ok(['postgres','supabase_admin'].includes(databaseUser));
  return `DO $roulette_guard$ BEGIN
    IF current_setting('app.s5_latency_profile',true) IS DISTINCT FROM 'local-only'
      OR current_database()<>'postgres' OR inet_server_addr() IS NOT NULL
      OR current_user<>session_user OR session_user<>${q(databaseUser)}
      OR NOT EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolsuper)
      OR (SELECT count(*) FROM supabase_migrations.schema_migrations)<>77
      OR (SELECT max(version) FROM supabase_migrations.schema_migrations)<>'20261201094219' THEN
      RAISE EXCEPTION 'Roulette observer requires the guarded disposable local DB77 superuser connection';
    END IF;
  END $roulette_guard$;`;
}

/** Runs in one local session/transaction. All temporary objects roll back. */
export function functionStatsCanarySql(databaseUser) {
  return `BEGIN;
  ${localGuard(databaseUser)}
  SET LOCAL track_functions='all';
  DO $absent$ BEGIN
    IF to_regprocedure('pg_temp.s5_roulette_stats_leaf_v1(integer)') IS NOT NULL
      OR to_regprocedure('pg_temp.s5_roulette_stats_canary_v1()') IS NOT NULL THEN
      RAISE EXCEPTION 'Statistics canary name already exists';
    END IF;
  END $absent$;
  CREATE FUNCTION pg_temp.s5_roulette_stats_leaf_v1(p_seed integer) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $leaf$
    DECLARE v integer:=p_seed; i integer;
    BEGIN FOR i IN 1..1000 LOOP v:=(v+i)%997; END LOOP; RETURN v; END;
  $leaf$;
  CREATE FUNCTION pg_temp.s5_roulette_stats_canary_v1() RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $canary$
    DECLARE before_calls bigint; after_calls bigint; before_total double precision; after_total double precision;
      before_self double precision; after_self double precision; caught boolean:=false;
      leaf_oid oid:='pg_temp.s5_roulette_stats_leaf_v1(integer)'::regprocedure;
    BEGIN
      SELECT coalesce(sum(calls),0),coalesce(sum(total_time),0),coalesce(sum(self_time),0)
        INTO before_calls,before_total,before_self FROM pg_stat_xact_user_functions WHERE funcid=leaf_oid;
      PERFORM pg_temp.s5_roulette_stats_leaf_v1(1);
      BEGIN
        PERFORM pg_temp.s5_roulette_stats_leaf_v1(2);
        PERFORM pg_temp.s5_roulette_stats_leaf_v1(3);
        RAISE EXCEPTION 'S5_ROULETTE_CANARY_ROLLBACK' USING ERRCODE='P0001';
      EXCEPTION WHEN SQLSTATE 'P0001' THEN
        IF SQLERRM<>'S5_ROULETTE_CANARY_ROLLBACK' THEN RAISE; END IF;
        caught:=true;
      END;
      SELECT coalesce(sum(calls),0),coalesce(sum(total_time),0),coalesce(sum(self_time),0)
        INTO after_calls,after_total,after_self FROM pg_stat_xact_user_functions WHERE funcid=leaf_oid;
      IF NOT caught OR after_calls-before_calls<>3 OR after_total<before_total OR after_self<before_self THEN
        RAISE EXCEPTION 'Completed calls inside rollback are not preserved as expected: before %, after %',before_calls,after_calls;
      END IF;
      RETURN jsonb_build_object('trackFunctions',current_setting('track_functions'),'expectedCalls',3,
        'beforeCalls',before_calls::text,'afterCalls',after_calls::text,'deltaCalls',(after_calls-before_calls)::text,
        'deltaTotalMs',after_total-before_total,'deltaSelfMs',after_self-before_self,
        'caughtRollback',caught,'temporaryLeafOid',leaf_oid::text,'backendPid',pg_backend_pid(),
        'scope','one completed call outside and two completed calls inside an exception-rolled-back block');
    END;
  $canary$;
  REVOKE ALL ON FUNCTION pg_temp.s5_roulette_stats_leaf_v1(integer),pg_temp.s5_roulette_stats_canary_v1()
    FROM PUBLIC,anon,authenticated,service_role,postgres;
  SELECT pg_temp.s5_roulette_stats_canary_v1();
  ROLLBACK;`;
}

export const rouletteActivitySql = `SELECT jsonb_build_object('sampledAt',clock_timestamp(),
  'sampledEpochMs',extract(epoch FROM clock_timestamp())*1000,
  'activity',(SELECT coalesce(jsonb_agg(jsonb_build_object('pid',a.pid,'applicationName',a.application_name,
    'role',a.usename,'state',a.state,'queryStartedAt',a.query_start,'transactionStartedAt',a.xact_start,
    'waitType',a.wait_event_type,'waitEvent',a.wait_event,'blockers',pg_blocking_pids(a.pid)) ORDER BY a.pid),'[]'::jsonb)
    FROM pg_stat_activity a WHERE a.datname=current_database() AND a.application_name LIKE 's5-roulette:%'),
  'locks',(SELECT coalesce(jsonb_agg(jsonb_build_object('pid',l.pid,'type',l.locktype,'mode',l.mode,
    'granted',l.granted,'waitStartedAt',l.waitstart,'relationOid',l.relation::text,
    'relationSchema',n.nspname,'relationName',c.relname,'page',l.page,'tuple',l.tuple,
    'transactionId',l.transactionid::text,'virtualXid',l.virtualxid)
    ORDER BY l.pid,l.granted,l.locktype,l.mode,l.relation,l.page,l.tuple),'[]'::jsonb)
    FROM pg_locks l LEFT JOIN pg_class c ON c.oid=l.relation LEFT JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE l.pid IN(SELECT a.pid FROM pg_stat_activity a WHERE a.datname=current_database()
      AND a.application_name LIKE 's5-roulette:%')));`;

const originalCatalogSql = `SELECT jsonb_build_object(
  'action',(SELECT jsonb_build_object('oid',p.oid::text,'owner',pg_get_userbyid(p.proowner),
    'sha256',encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex'),'acl',p.proacl::text,
    'md5',md5(pg_get_functiondef(p.oid)),
    'securityDefiner',p.prosecdef,'volatility',p.provolatile,'config',p.proconfig,
    'result',pg_get_function_result(p.oid),'arguments',pg_get_function_identity_arguments(p.oid))
    FROM pg_proc p WHERE p.oid=${q(originalSignature)}::regprocedure),
  'roles',(SELECT jsonb_agg(jsonb_build_object('name',rolname,'superuser',rolsuper,'inherit',rolinherit,
    'createRole',rolcreaterole,'bypassRls',rolbypassrls,'config',rolconfig) ORDER BY rolname)
    FROM pg_roles WHERE rolname IN('authenticated','authenticator','anon','service_role','ink_product_owner')),
  'memberships',(SELECT coalesce(jsonb_agg(jsonb_build_object('role',roleid::text,'member',member::text,
    'grantor',grantor::text,'admin',admin_option,'inherit',inherit_option,'set',set_option)
    ORDER BY roleid,member,grantor),'[]'::jsonb) FROM pg_auth_members));`;

export function createRouletteProfileObserver({ fixture, sqlAsync, jsonAsync, databaseUser, apiUrl, report = {} }) {
  assert.equal(process.env.CI,'true'); assert.equal(process.env.GITHUB_ACTIONS,'true');
  assert.ok(process.env.RUNNER_TEMP); assert.equal(apiUrl,'http://127.0.0.1:54321');
  assert.ok(!process.env.DOCKER_HOST || process.env.DOCKER_HOST==='unix:///var/run/docker.sock');
  assert.ok(!process.env.DOCKER_CONTEXT || process.env.DOCKER_CONTEXT==='default');
  assert.equal(typeof sqlAsync,'function'); assert.equal(typeof jsonAsync,'function');
  assert.equal(fixture.users.length,4); uuid(fixture.room); uuid(fixture.session);
  fixture.users.forEach(user=>{uuid(user.id);assert.equal(new URL(user.client.supabaseUrl).origin,apiUrl);});
  assert.equal(new Set(fixture.users.map(user=>user.id)).size,4);
  assert.equal(fixture.binding?.schemaVersion,'candidate-v3');
  const guard=localGuard(databaseUser),tag='s5-roulette-observer:'+randomUUID();
  const snapshot=functionStatsSnapshotSql();
  const source=`
    DECLARE wrapper_started timestamptz:=clock_timestamp(); started timestamptz; finished timestamptz;
      actor uuid:=auth.uid(); response jsonb; before_stats jsonb; after_stats jsonb; profile_track text;
    BEGIN
      IF current_database()<>'postgres' OR current_user<>'authenticated' OR session_user<>'authenticator'
        OR p_room IS DISTINCT FROM ${q(fixture.room)}::uuid OR p_session IS DISTINCT FROM ${q(fixture.session)}::uuid
        OR p_binding IS DISTINCT FROM ${q(JSON.stringify(fixture.binding))}::jsonb
        OR actor IS NULL OR NOT(actor=ANY(ARRAY[${fixture.users.map(user=>q(user.id)+'::uuid').join(',')}]))
        OR p_trace IS NULL OR p_trace!~'^[A-Za-z0-9_-]{1,48}$' OR p_profile IS NULL THEN
        RAISE EXCEPTION 'Action observer is restricted to four authenticated disposable-fixture actors' USING ERRCODE='42501';
      END IF;
      profile_track:=current_setting('track_functions');
      IF p_profile AND profile_track<>'all' THEN
        RAISE EXCEPTION 'Function profile requires effective track_functions=all; got %',profile_track;
      END IF;
      PERFORM set_config('application_name','s5-roulette:'||p_trace,true);
      IF p_profile THEN before_stats:=(${snapshot}); END IF;
      started:=clock_timestamp();
      response:=public.act_group_items_product_v1(p_room,p_session,p_binding,p_request,p_operation,p_payload);
      finished:=clock_timestamp();
      IF p_profile THEN after_stats:=(${snapshot}); END IF;
      RETURN jsonb_build_object('observation',jsonb_build_object('trace',p_trace,'requestId',p_request,
        'operation',p_operation,'backendPid',pg_backend_pid(),'actorId',actor,'sessionUser',session_user,
        'currentUser',current_user,'applicationName',current_setting('application_name'),
        'trackFunctions',profile_track,'profileRequested',p_profile,
        'wrapperStartedAt',wrapper_started,'sqlStartedAt',started,'sqlFinishedAt',finished,
        'sqlStartedEpochMs',extract(epoch FROM started)*1000,'sqlFinishedEpochMs',extract(epoch FROM finished)*1000,
        'sqlMs',extract(epoch FROM finished-started)*1000,
        'statementTimeout',current_setting('statement_timeout'),'workMem',current_setting('work_mem'),'jit',current_setting('jit')),
        'functionsBefore',before_stats,'functionsAfter',after_stats,'result',response);
    END;`;
  const sourceHash=hash(source);
  let owned=null,original=null,attempted=false;
  const query=async statement=>jsonAsync(`${guard}\n${statement}`);
  Object.assign(report,{version:1,probeName:ROULETTE_PROFILE_ACTION_NAME,probeSignature:ROULETTE_PROFILE_ACTION_SIGNATURE,
    tag,sourceSha256:sourceHash,statisticsNotes:FUNCTION_STATISTICS_NOTES,status:'not_installed',cleanup:{completed:false}});
  const ownershipSql=`SELECT coalesce((SELECT jsonb_build_object('oid',p.oid::text,'owner',pg_get_userbyid(p.proowner),
    'sha256',encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex'),
    'sourceSha256',encode(sha256(convert_to(p.prosrc,'UTF8')),'hex'),'securityDefiner',p.prosecdef,
    'volatility',p.provolatile,'comment',obj_description(p.oid,'pg_proc'),
    'anonExecute',has_function_privilege('anon',p.oid,'EXECUTE'),
    'serviceExecute',has_function_privilege('service_role',p.oid,'EXECUTE'),
    'authenticatedExecute',has_function_privilege('authenticated',p.oid,'EXECUTE'),
    'otherExecuteGrantees',(SELECT coalesce(jsonb_agg(a.grantee::text),'[]'::jsonb)
      FROM aclexplode(p.proacl) a WHERE a.privilege_type='EXECUTE' AND a.grantee NOT IN(p.proowner,'authenticated'::regrole)))
    FROM pg_proc p WHERE p.oid=to_regprocedure(${q(ROULETTE_PROFILE_ACTION_SIGNATURE)})),'null'::jsonb);`;
  return {
    probeName:ROULETTE_PROFILE_ACTION_NAME,probeSignature:ROULETTE_PROFILE_ACTION_SIGNATURE,
    activitySql:rouletteActivitySql,
    async install() {
      assert.equal(attempted,false,'Observer install must run once'); attempted=true;
      original=await query(originalCatalogSql); report.originalBefore=original;
      assert.equal(original.action.owner,'ink_product_owner'); assert.equal(original.action.securityDefiner,true);
      assert.equal(original.action.result,'jsonb');
      assert.equal(original.action.sha256,originalActionSha256,'Exact unchanged DB77 public action required');
      assert.equal(original.action.md5,'6dd1d6a11a0a11d0c7e0ea0a30f64815');
      await sqlAsync(`${guard}\nBEGIN;
        DO $absent$ BEGIN IF to_regprocedure(${q(ROULETTE_PROFILE_ACTION_SIGNATURE)}) IS NOT NULL THEN
          RAISE EXCEPTION 'Action observer already exists; refusing to replace it'; END IF; END $absent$;
        CREATE FUNCTION public.${ROULETTE_PROFILE_ACTION_NAME}(p_room uuid,p_session uuid,p_binding jsonb,p_request uuid,
          p_operation text,p_payload jsonb,p_trace text,p_profile boolean DEFAULT true)
        RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $action_observer$${source}$action_observer$;
        REVOKE ALL ON FUNCTION ${ROULETTE_PROFILE_ACTION_SIGNATURE} FROM PUBLIC,anon,authenticated,service_role,postgres;
        GRANT EXECUTE ON FUNCTION ${ROULETTE_PROFILE_ACTION_SIGNATURE} TO authenticated;
        COMMENT ON FUNCTION ${ROULETTE_PROFILE_ACTION_SIGNATURE} IS ${q(tag)};
        NOTIFY pgrst,'reload schema';
        COMMIT;`);
      owned=await query(ownershipSql); report.helper=owned;
      assert.equal(owned.owner,databaseUser); assert.equal(owned.sourceSha256,sourceHash);
      assert.equal(owned.securityDefiner,false); assert.equal(owned.volatility,'v'); assert.equal(owned.comment,tag);
      assert.equal(owned.anonExecute,false); assert.equal(owned.serviceExecute,false); assert.equal(owned.authenticatedExecute,true);
      assert.deepEqual(owned.otherExecuteGrantees,[]);
      assert.deepEqual(await query(originalCatalogSql),original,'Observer must preserve action and roles');
      report.status='installed'; return report.helper;
    },
    async cleanup() {
      if(!attempted){report.cleanup={completed:true,notInstalled:true};return;}
      const current=await query(ownershipSql);
      if(current){
        assert.equal(current.owner,databaseUser); assert.equal(current.comment,tag); assert.equal(current.sourceSha256,sourceHash);
        assert.equal(current.securityDefiner,false);
        if(owned)assert.equal(current.sha256,owned.sha256,'Only unchanged owned observer may be removed');
        await sqlAsync(`${guard}\nDROP FUNCTION ${ROULETTE_PROFILE_ACTION_SIGNATURE};\nNOTIFY pgrst,'reload schema';`);
      }
      const absent=await query(`SELECT to_jsonb(to_regprocedure(${q(ROULETTE_PROFILE_ACTION_SIGNATURE)}) IS NULL);`);
      assert.equal(absent,true);
      const after=await query(originalCatalogSql); report.originalAfter=after;
      if(original)assert.deepEqual(after,original,'Original action/roles changed during profiling');
      report.cleanup={completed:true,helperAbsent:absent,originalCatalogUnchanged:original?true:null};
      report.status='removed';
    }
  };
}
