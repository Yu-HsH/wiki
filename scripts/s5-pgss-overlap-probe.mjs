// Disposable DB77 diagnostic only. The mixed child supplies its already-guarded
// local Unix-socket Connection and four real, authenticated Supabase clients.
// No production endpoint, SQL sleep, altered STATE implementation or JWT rewrite.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';

export const PGSS_EXPORTER_SQL = Object.freeze({
  true: 'SELECT sum(calls) as total_queries, sum(total_exec_time / 1000) as total_time_seconds FROM extensions.pg_stat_statements t1 JOIN pg_database t3 ON (t1.dbid=t3.oid)',
  false: 'SELECT sum(calls) as total_queries, sum(total_exec_time / 1000) as total_time_seconds FROM extensions.pg_stat_statements(false) t1 JOIN pg_database t3 ON (t1.dbid=t3.oid)'
});

const stateSignature = 'public.get_group_items_product_state_v1(uuid,uuid,jsonb)';
const probeName = 's5_ci_timed_state_v1';
const probeSignature = `public.${probeName}(uuid,uuid,jsonb)`;
const timerName = 's5_ci_timed_pgss_v1';
const timerSignature = `pg_temp.${timerName}()`;
const pairs = 12, armCadenceMs = 2000, budgetMs = 110_000, requestTimeoutMs = 12_000;
const q = value => "'" + String(value).replaceAll("'", "''") + "'";
const hash = value => createHash('sha256').update(value).digest('hex');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const clean = error => String(error?.message ?? error)
  .replace(/\beyJ[\w-]*\.[\w-]+\.[\w-]+\b/g, '[JWT]')
  .replace(/\bBearer\s+\S+/gi, 'Bearer [REDACTED]')
  .replace(/(?:https?|postgres(?:ql)?):\/\/[^\s"'<>]+/g, '[URL]').slice(-2500);
const errorRecord = error => ({ code: String(error?.code ?? error?.name ?? 'ERROR'), message: clean(error),
  ...(error?.details ? { details: clean(error.details) } : {}), ...(error?.hint ? { hint: clean(error.hint) } : {}) });
const numeric = value => typeof value === 'number' && Number.isFinite(value);
const percentile = (values, fraction) => {
  const sorted = values.filter(numeric).sort((a, b) => a - b);
  return sorted.length ? sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)] : null;
};
const distribution = values => ({ count: values.filter(numeric).length,
  median: percentile(values, 0.5), p95: percentile(values, 0.95), max: percentile(values, 1) });

function interval(row) {
  const start = row?.server?.sqlStartedEpochMs, end = row?.server?.sqlFinishedEpochMs;
  return numeric(start) && numeric(end) && end >= start ? { start, end } : null;
}
export function serverOverlapMs(collector, state) {
  const left = interval(collector), right = interval(state);
  return left && right ? Math.max(0, Math.min(left.end, right.end) - Math.max(left.start, right.start)) : null;
}

const originalCatalogSql = `SELECT jsonb_build_object(
  'state',(SELECT jsonb_build_object('oid',p.oid::text,'owner',pg_get_userbyid(p.proowner),
    'sha256',encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex'),
    'acl',p.proacl::text,'securityDefiner',p.prosecdef,'volatility',p.provolatile,
    'config',p.proconfig,'result',pg_get_function_result(p.oid),
    'arguments',pg_get_function_identity_arguments(p.oid))
    FROM pg_proc p WHERE p.oid=${q(stateSignature)}::regprocedure),
  'roles',(SELECT jsonb_agg(jsonb_build_object('name',rolname,'superuser',rolsuper,'inherit',rolinherit,
    'createRole',rolcreaterole,'bypassRls',rolbypassrls,'config',rolconfig) ORDER BY rolname)
    FROM pg_roles WHERE rolname IN ('authenticated','authenticator','anon','service_role','ink_product_owner')),
  'memberships',(SELECT coalesce(jsonb_agg(jsonb_build_object('role',roleid::text,'member',member::text,
    'grantor',grantor::text,'admin',admin_option,'inherit',inherit_option,'set',set_option)
    ORDER BY roleid,member,grantor),'[]'::jsonb) FROM pg_auth_members));`;

function summarize(report) {
  const arms = report.rounds.flatMap(round => round.arms);
  const states = arms.flatMap(arm => arm.states);
  const concurrent = arms.filter(arm => arm.arm === 'concurrent');
  const successful = states.filter(row => !row.error && row.validState && interval(row));
  const measuredConcurrent = successful.filter(row => row.arm === 'concurrent');
  const overlapped = measuredConcurrent.filter(row => row.overlapMs > 0);
  const controls = successful.filter(row => row.arm === 'baseline');
  const validFourStates = arm => arm?.states.length === 4
    && arm.states.every(row => !row.error && row.validState && interval(row));
  const validPairs = report.rounds.filter(round => {
    const baseline = round.arms.find(arm => arm.arm === 'baseline');
    const treatment = round.arms.find(arm => arm.arm === 'concurrent');
    return validFourStates(baseline) && validFourStates(treatment) && !treatment.collector?.error && interval(treatment.collector);
  });
  report.summary = {
    completedPairs: report.rounds.filter(round => round.arms.length === 2 && round.arms.every(arm => arm.finishedAt)).length,
    validFourStatePairs: validPairs.length,
    stateRequests: states.length, validStateRequests: successful.length,
    requestErrors: states.filter(row => row.error || !row.validState).length,
    collectorErrors: concurrent.filter(arm => arm.collector?.error || !interval(arm.collector)).length,
    baseline: { requests: states.filter(row => row.arm === 'baseline').length,
      sqlEnvelopeMs: distribution(controls.map(row => row.sqlMs)), httpMs: distribution(controls.map(row => row.httpMs)) },
    concurrent: { requests: states.filter(row => row.arm === 'concurrent').length,
      sqlEnvelopeMs: distribution(measuredConcurrent.map(row => row.sqlMs)),
      httpMs: distribution(measuredConcurrent.map(row => row.httpMs)),
      observedOverlapSqlEnvelopeMs: distribution(overlapped.map(row => row.sqlMs)),
      collectorSqlEnvelopeMs: distribution(concurrent.map(arm => arm.collector?.sqlMs)) },
    paired: report.rounds.map(round => {
      const byArm = Object.fromEntries(round.arms.map(arm => [arm.arm,
        distribution(arm.states.filter(row => !row.error && row.validState).map(row => row.sqlMs))]));
      const baseline = byArm.baseline?.median, withCollector = byArm.concurrent?.median;
      const validPair = validPairs.includes(round);
      return { pair: round.pair, order: round.order, baselineMedianSqlMs: baseline ?? null,
        concurrentMedianSqlMs: withCollector ?? null,
        validFourStatePair: validPair,
        deltaMs: validPair && numeric(baseline) && numeric(withCollector) ? withCollector - baseline : null,
        ratio: validPair && numeric(baseline) && baseline > 0 && numeric(withCollector) ? withCollector / baseline : null };
    })
  };
  report.coverage = {
    clock: 'clock_timestamp() on the same PostgreSQL database; HTTP/client clocks do not decide overlap',
    criterion: 'min(SQL end times) - max(SQL start times) > 0',
    concurrentStateRequests: states.filter(row => row.arm === 'concurrent').length,
    concurrentStateRequestsWithBothIntervals: measuredConcurrent.filter(row => row.overlapMs !== null).length,
    overlappingStateRequests: overlapped.length,
    overlappingStateFraction: measuredConcurrent.length ? overlapped.length / measuredConcurrent.length : null,
    roundsWithAnyOverlap: concurrent.filter(arm => arm.states.some(row => !row.error && row.validState && row.overlapMs > 0)).length,
    roundsWithAllFourOverlap: concurrent.filter(arm => validFourStates(arm) && arm.states.every(row => row.overlapMs > 0)).length,
    validFourStatePairs: validPairs.length,
    validFourStateOverlapRounds: validPairs.filter(round => round.arms.find(arm => arm.arm === 'concurrent')
      .states.some(row => row.overlapMs > 0)).length,
    byActor: [0, 1, 2, 3].map(actor => ({ actor,
      requestsWithInterval: measuredConcurrent.filter(row => row.actor === actor).length,
      overlappingRequests: overlapped.filter(row => row.actor === actor).length })),
    observedOverlapMs: distribution(overlapped.map(row => row.overlapMs)),
    outcome: overlapped.length ? 'measured_overlap' : report.includePgssText ? 'coverage_gap' : 'no_overlap_observed_fast_collector'
  };
  report.coverage.allFourActorsObservedOverlapping = report.coverage.byActor.every(row => row.overlappingRequests > 0);
  report.coverage.adequateForGameImpactComparison = report.coverage.validFourStateOverlapRounds >= 3
    && report.coverage.allFourActorsObservedOverlapping;
  report.coverage.inference = report.coverage.adequateForGameImpactComparison
    ? 'Paired SQL timings have measured overlap coverage; this synthetic experiment alone does not establish production causation.'
    : 'Coverage is insufficient for a game-impact conclusion. Fast false-variant completion remains an observed outcome.';
}

/**
 * Mutates report throughout so the caller's ordinary save() retains failure
 * evidence. Cleanup completes before return, including on measurement failure.
 * Setup/integrity errors throw; request errors remain individual observations.
 */
export async function runPgssOverlapProbe({ report, fixture, Connection, sqlAsync, jsonAsync,
  databaseUser, apiUrl, includePgssText, onCheckpoint = () => {}, onProgress = () => {} }) {
  assert.equal(process.env.CI, 'true');
  assert.equal(process.env.GITHUB_ACTIONS, 'true');
  assert.ok(process.env.RUNNER_TEMP, 'Disposable Actions runner required');
  assert.ok(!process.env.DOCKER_HOST || process.env.DOCKER_HOST === 'unix:///var/run/docker.sock');
  assert.ok(!process.env.DOCKER_CONTEXT || process.env.DOCKER_CONTEXT === 'default');
  assert.equal(apiUrl, 'http://127.0.0.1:54321');
  assert.ok(['postgres', 'supabase_admin'].includes(databaseUser));
  assert.equal(typeof Connection, 'function');
  assert.equal(typeof sqlAsync, 'function'); assert.equal(typeof jsonAsync, 'function');
  assert.equal(typeof includePgssText, 'boolean');
  assert.ok(report && Object.getPrototypeOf(report) === Object.prototype);
  assert.equal(fixture.users.length, 4);
  for (const user of fixture.users) assert.equal(new URL(user.client.supabaseUrl).origin, apiUrl,
    'Every authenticated client must point at the guarded loopback API');
  for (const value of [fixture.room, fixture.session, ...fixture.users.map(user => user.id)])
    assert.match(value, /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i);
  assert.equal(new Set(fixture.users.map(user => user.id)).size, 4);
  assert.equal(fixture.binding?.schemaVersion, 'candidate-v3');
  const started = performance.now(), deadline = started + budgetMs;
  const exporterSql = PGSS_EXPORTER_SQL[String(includePgssText)];
  const ownershipTag = 's5-pgss-overlap:' + randomUUID();
  const guardSql = `DO $s5_overlap_guard$ BEGIN
    IF current_setting('app.s5_latency_profile',true) IS DISTINCT FROM 'local-only'
      OR current_database()<>'postgres' OR inet_server_addr() IS NOT NULL
      OR current_user<>session_user OR session_user<>${q(databaseUser)}
      OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=session_user AND rolsuper)
      OR (SELECT count(*) FROM supabase_migrations.schema_migrations)<>77
      OR (SELECT max(version) FROM supabase_migrations.schema_migrations)<>'20261201094219' THEN
      RAISE EXCEPTION 'Overlap probe requires the guarded disposable local DB77 superuser connection';
    END IF;
  END $s5_overlap_guard$;`;
  const stateTimerSource = `      DECLARE wrapper_started timestamptz:=clock_timestamp(); started timestamptz; finished timestamptz;
        response jsonb; actor uuid:=auth.uid();
      BEGIN
        IF current_database()<>'postgres' OR current_user<>'authenticated' OR session_user<>'authenticator'
          OR p_room IS DISTINCT FROM ${q(fixture.room)}::uuid OR p_session IS DISTINCT FROM ${q(fixture.session)}::uuid
          OR p_binding IS DISTINCT FROM ${q(JSON.stringify(fixture.binding))}::jsonb
          OR actor IS NULL OR NOT (actor=ANY(ARRAY[${fixture.users.map(user => q(user.id) + '::uuid').join(',')}])) THEN
          RAISE EXCEPTION 'Overlap timer is restricted to the four authenticated disposable-fixture actors' USING ERRCODE='42501';
        END IF;
        started:=clock_timestamp();
        response:=public.get_group_items_product_state_v1(p_room,p_session,p_binding);
        finished:=clock_timestamp();
        RETURN jsonb_build_object('observation',jsonb_build_object('backendPid',pg_backend_pid(),
          'sessionUser',session_user,'currentUser',current_user,'actorId',actor,
          'wrapperStartedAt',wrapper_started,'sqlStartedAt',started,'sqlFinishedAt',finished,
          'sqlStartedEpochMs',extract(epoch FROM started)*1000,'sqlFinishedEpochMs',extract(epoch FROM finished)*1000,
          'sqlMs',extract(epoch FROM finished-started)*1000), 'result',response);
      END;`;
  const collectorTimerSource = `      DECLARE wrapper_started timestamptz:=clock_timestamp(); started timestamptz; finished timestamptz; totals record;
      BEGIN
        IF current_setting('app.s5_latency_profile',true) IS DISTINCT FROM 'local-only'
          OR current_setting('pg_stat_statements.track')<>'none' OR current_database()<>'postgres'
          OR inet_server_addr() IS NOT NULL OR current_user<>session_user OR session_user<>${q(databaseUser)} THEN
          RAISE EXCEPTION 'Collector timer requires the guarded local observer connection';
        END IF;
        started:=clock_timestamp();
        EXECUTE ${q(exporterSql)} INTO totals;
        finished:=clock_timestamp();
        RETURN jsonb_build_object('observation',jsonb_build_object('backendPid',pg_backend_pid(),
          'currentUser',current_user,'statsTrack',current_setting('pg_stat_statements.track'),
          'wrapperStartedAt',wrapper_started,'sqlStartedAt',started,'sqlFinishedAt',finished,
          'sqlStartedEpochMs',extract(epoch FROM started)*1000,'sqlFinishedEpochMs',extract(epoch FROM finished)*1000,
          'sqlMs',extract(epoch FROM finished-started)*1000),
          'aggregate',jsonb_build_object('totalQueries',totals.total_queries::text,'totalTimeSeconds',totals.total_time_seconds::text));
      END;`;
  const stateSourceHash = hash(stateTimerSource), collectorSourceHash = hash(collectorTimerSource);
  const guardedSql = async statement => sqlAsync(`${guardSql}\nSET pg_stat_statements.track='none';\n${statement}`);
  const guardedJson = async statement => JSON.parse(await guardedSql(statement));
  Object.assign(report, {
    version: 1, status: 'running', startedAt: new Date().toISOString(), includePgssText,
    design: { pairs, actors: 4, requestsPerArm: pairs * 4, order: 'baseline/concurrent on odd pairs, concurrent/baseline on even pairs',
      armCadenceMs, budgetMs, requestTimeoutMs, source: 'four authenticated fixture Supabase clients',
      collector: 'one warmed persistent Unix-socket psql connection; pg_stat_statements.track=none',
      periodicCollectorDuringProbe: false },
    query: { sql: exporterSql, bytes: Buffer.byteLength(exporterSql), sha256: hash(exporterSql),
      md5: createHash('md5').update(exporterSql).digest('hex') },
    timingSemantics: {
      collectorSql: 'DB clock immediately before/after dynamic EXECUTE of the exact exporter aggregate, including parse/plan/SPI overhead; no EXPLAIN or sleep.',
      stateSql: 'DB clock immediately before/after calling the unchanged public STATE function. Includes its normal locks/work and PL call overhead; excludes wrapper guards and result JSON construction.',
      http: 'Client monotonic elapsed time for the timed wrapper RPC, including transport, pool wait and response serialization. It is not the original endpoint wire latency.',
      psql: 'Client monotonic envelope around persistent psql command/response. It is separate from collector SQL timing.',
      failures: 'SQL errors and statement/HTTP timeouts preserve their returned error. Missing server end times remain null and never count as overlap.'
    },
    limitations: [
      'The authenticated timing RPC calls the original STATE function with the original room/session/binding and unchanged JWT claims. Its extra envelope changes the HTTP route and payload, so report SQL and HTTP times separately.',
      'Four real browser routes remain active and keep their ordinary polling/Realtime behavior. Baseline means no controlled exporter call in that arm, not an otherwise idle database.',
      'The finite synthetic 16MiB/512-statement history is seeded and verified by the parent experiment. This helper does not reset PGSS, change resources or claim a production-equivalent history.',
      'Warm-up calls, setup/cleanup, browser background activity and alternating paired arms are retained separately. No observed overlap in the fast false variant is a valid outcome, not evidence of an interference test.',
      'A positive intersection proves simultaneous server call envelopes, not time in a particular executor node or causation of production latency. The collector dynamic-EXECUTE envelope includes planning.',
      'No added SQL sleep, forced item grant, auth claim mutation or original function replacement is used to manufacture overlap.'
    ], warmup: { states: [], collectors: [] }, rounds: [], errors: [], cleanup: { completed: false }
  });
  assert.equal(createHash('md5').update(PGSS_EXPORTER_SQL.true).digest('hex'), 'f962d6a841228727e236f3807c51bd9c');
  const checkpoint = async () => { await onCheckpoint(); };
  let connection, publicOwned, tempOwned, originalCatalog, fatal, setupAttempted = false;
  const timingFields = value => {
    assert.ok(value && numeric(value.sqlStartedEpochMs) && numeric(value.sqlFinishedEpochMs));
    assert.ok(value.sqlFinishedEpochMs >= value.sqlStartedEpochMs, 'Server clock moved backwards');
    assert.ok(numeric(value.sqlMs) && value.sqlMs >= 0);
    assert.ok(Math.abs((value.sqlFinishedEpochMs - value.sqlStartedEpochMs) - value.sqlMs) < 0.1,
      'Epoch interval and SQL interval must agree within serialization precision');
    return value;
  };
  async function timedState(actor, label, pair = null, arm = 'warmup') {
    const begin = performance.now();
    const row = { label, pair, arm, actor, httpStartedAt: new Date().toISOString(), httpFinishedAt: null,
      httpMs: null, sqlMs: null, server: null, overlapMs: null, error: null, validState: false };
    try {
      const remaining = Math.floor(deadline - performance.now());
      assert.ok(remaining > 0, 'Controlled overlap budget exhausted');
      const response = await fixture.users[actor].client.rpc(probeName, {
        p_room: fixture.room, p_session: fixture.session, p_binding: fixture.binding
      }).abortSignal(AbortSignal.timeout(Math.min(requestTimeoutMs, remaining)));
      row.httpStatus = response.status ?? null;
      if (response.error) row.error = errorRecord(response.error);
      else {
        const data = response.data;
        row.server = timingFields(data?.observation);
        row.sqlMs = row.server.sqlMs;
        assert.equal(row.server.currentUser, 'authenticated');
        assert.equal(row.server.sessionUser, 'authenticator');
        assert.equal(row.server.actorId, fixture.users[actor].id, 'The original authenticated actor must reach STATE');
        // The full original body is returned by the RPC but never copied to the
        // artifact, nor are sessions/JWTs or arbitrary response fields logged.
        delete row.server.actorId;
        row.actorMatches = true;
        row.body = { code: data?.result?.body?.code ?? null, ok: data?.result?.body?.ok ?? null,
          readOnly: data?.result?.body?.readOnly ?? null, canAct: data?.result?.body?.canAct ?? null,
          bytes: Buffer.byteLength(JSON.stringify(data?.result ?? null)) };
        row.validState = row.body.code === 'STATE' && row.body.ok === true;
        if (!row.validState) row.error = { code: 'UNEXPECTED_STATE', message: 'Original STATE returned ' + String(row.body.code) };
      }
    } catch (error) { row.error = errorRecord(error); }
    finally {
      row.httpFinishedAt = new Date().toISOString(); row.httpMs = performance.now() - begin;
      row.timedOut = Boolean(row.error && (row.error.code === '57014' || /timeout|timed out|abort/i.test(row.error.message)));
      if (!row.server) row.sqlTimingUnavailableReason = row.error ? 'RPC failed before a complete server interval was returned' : 'No interval returned';
    }
    return row;
  }
  async function timedCollector(label, pair = null) {
    const begin = performance.now();
    const row = { label, pair, psqlStartedAt: new Date().toISOString(), psqlFinishedAt: null,
      psqlMs: null, sqlMs: null, server: null, error: null };
    try {
      const data = JSON.parse(await connection.exec(`SELECT pg_temp.${timerName}();`, requestTimeoutMs));
      row.server = timingFields(data.observation); row.sqlMs = row.server.sqlMs;
      assert.equal(row.server.statsTrack, 'none'); assert.equal(row.server.currentUser, databaseUser);
      row.aggregate = data.aggregate;
    } catch (error) { row.error = errorRecord(error); }
    finally {
      row.psqlFinishedAt = new Date().toISOString(); row.psqlMs = performance.now() - begin;
      row.timedOut = Boolean(row.error && /timeout|timed out|canceling statement/i.test(row.error.message));
      if (!row.server) row.sqlTimingUnavailableReason = 'Collector did not return a complete server interval';
    }
    return row;
  }
  try {
    await checkpoint();
    originalCatalog = await guardedJson(originalCatalogSql);
    report.originalBefore = originalCatalog;
    assert.equal(originalCatalog.state.result, 'jsonb');
    assert.equal(originalCatalog.state.securityDefiner, true);
    assert.equal(originalCatalog.state.owner, 'ink_product_owner');
    assert.equal(originalCatalog.state.arguments, 'p_room uuid, p_session uuid, p_binding jsonb');
    connection = new Connection('s5-pgss-overlap-collector');
    report.connection = JSON.parse(await connection.exec(`${guardSql}
      SET pg_stat_statements.track='none';
      SET application_name='s5-pgss-overlap-collector';
      SELECT jsonb_build_object('pid',pg_backend_pid(),'sessionUser',session_user,'currentUser',current_user,
        'database',current_database(),'localUnixSocket',inet_server_addr() IS NULL,
        'statsTrack',current_setting('pg_stat_statements.track'),'workMem',current_setting('work_mem'),
        'jit',current_setting('jit'),'statementTimeout',current_setting('statement_timeout'),
        'extensionSchema',(SELECT n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
          WHERE e.extname='pg_stat_statements'));`));
    assert.equal(report.connection.statsTrack, 'none');
    assert.equal(report.connection.workMem, '2184kB'); assert.equal(report.connection.jit, 'off');
    assert.equal(report.connection.statementTimeout, '8s'); assert.equal(report.connection.extensionSchema, 'extensions');
    setupAttempted = true;
    const setup = JSON.parse(await connection.exec(`BEGIN;
      ${guardSql}
      DO $absent$ BEGIN
        IF to_regprocedure(${q(probeSignature)}) IS NOT NULL OR to_regprocedure(${q(timerSignature)}) IS NOT NULL THEN
          RAISE EXCEPTION 'Overlap helper already exists; refusing to replace it';
        END IF;
      END $absent$;
      CREATE FUNCTION public.${probeName}(p_room uuid,p_session uuid,p_binding jsonb)
      RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $state_timer$${stateTimerSource}$state_timer$;
      -- Supabase default privileges may explicitly grant postgres EXECUTE on
      -- a function created by supabase_admin. Restrict this owned timer only.
      REVOKE ALL ON FUNCTION ${probeSignature} FROM PUBLIC,anon,authenticated,service_role,postgres;
      GRANT EXECUTE ON FUNCTION ${probeSignature} TO authenticated;
      COMMENT ON FUNCTION ${probeSignature} IS ${q(ownershipTag)};
      CREATE FUNCTION pg_temp.${timerName}() RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER
      SET search_path='' AS $collector_timer$${collectorTimerSource}$collector_timer$;
      REVOKE ALL ON FUNCTION ${timerSignature} FROM PUBLIC,anon,authenticated,service_role,postgres;
      COMMENT ON FUNCTION ${timerSignature} IS ${q(ownershipTag)};
      NOTIFY pgrst,'reload schema';
      SELECT jsonb_build_object('public',(SELECT jsonb_build_object('oid',p.oid::text,
        'sha256',encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex'),
        'sourceSha256',encode(sha256(convert_to(p.prosrc,'UTF8')),'hex'),
        'owner',pg_get_userbyid(p.proowner),'securityDefiner',p.prosecdef,'volatility',p.provolatile,
        'anonExecute',has_function_privilege('anon',p.oid,'EXECUTE'),
        'serviceExecute',has_function_privilege('service_role',p.oid,'EXECUTE'),
        'authenticatedExecute',has_function_privilege('authenticated',p.oid,'EXECUTE'),
        'otherExecuteGrantees',(SELECT coalesce(jsonb_agg(a.grantee::text),'[]'::jsonb)
          FROM aclexplode(p.proacl) a WHERE a.privilege_type='EXECUTE' AND a.grantee NOT IN(p.proowner,'authenticated'::regrole)))
        FROM pg_proc p WHERE p.oid=${q(probeSignature)}::regprocedure),
        'temporary',(SELECT jsonb_build_object('oid',p.oid::text,'namespaceOid',p.pronamespace::text,
          'schema',n.nspname,'sha256',encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex'),
          'sourceSha256',encode(sha256(convert_to(p.prosrc,'UTF8')),'hex'))
          FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE p.oid=${q(timerSignature)}::regprocedure));
      COMMIT;`));
    publicOwned = setup.public; tempOwned = setup.temporary;
    report.helpers = { public: { signature: probeSignature, ...publicOwned }, temporary: { signature: timerSignature, ...tempOwned } };
    assert.equal(publicOwned.securityDefiner, false); assert.equal(publicOwned.volatility, 'v');
    assert.equal(publicOwned.sourceSha256, stateSourceHash); assert.equal(tempOwned.sourceSha256, collectorSourceHash);
    assert.equal(publicOwned.owner, databaseUser); assert.equal(publicOwned.anonExecute, false);
    assert.equal(publicOwned.serviceExecute, false); assert.equal(publicOwned.authenticatedExecute, true);
    assert.deepEqual(publicOwned.otherExecuteGrantees, []);
    report.warmup.collectors.push(await timedCollector('collector-warmup'));
    assert.ok(!report.warmup.collectors[0].error, 'Collector warm-up failed');
    let warmed = false;
    for (let attempt = 1; attempt <= 15 && performance.now() < deadline - 20_000; attempt++) {
      const rows = await Promise.all(fixture.users.map((_, actor) => timedState(actor, 'state-warmup-' + attempt)));
      report.warmup.states.push(...rows);
      if (rows.every(row => row.validState && !row.error)) { warmed = true; break; }
      if (rows.some(row => row.error && !['PGRST202', 'PGRST204'].includes(row.error.code)))
        throw Error('STATE timing warm-up failed; see individual preserved RPC errors');
      await delay(400);
    }
    assert.equal(warmed, true, 'Timed STATE RPC schema cache did not become ready');
    report.measurementStartedAt = new Date().toISOString(); await checkpoint();
    for (let pair = 1; pair <= pairs; pair++) {
      if (performance.now() > deadline - requestTimeoutMs - 5000) { report.budgetExhausted = true; break; }
      const round = { pair, order: pair % 2 ? ['baseline', 'concurrent'] : ['concurrent', 'baseline'], arms: [] };
      report.rounds.push(round);
      for (const arm of round.order) {
        if (performance.now() > deadline - requestTimeoutMs - 5000) { report.budgetExhausted = true; break; }
        const begin = performance.now();
        const record = { pair, arm, startedAt: new Date().toISOString(), states: [], collector: null };
        round.arms.push(record);
        // Writing the persistent psql command and starting the four HTTP requests
        // occur in the same JS turn. Only returned DB intervals prove overlap.
        const collectorPromise = arm === 'concurrent' ? timedCollector('pair-' + pair, pair) : Promise.resolve(null);
        const statePromise = Promise.all(fixture.users.map((_, actor) => timedState(actor, 'pair-' + pair, pair, arm)));
        [record.collector, record.states] = await Promise.all([collectorPromise, statePromise]);
        for (const row of record.states) row.overlapMs = arm === 'concurrent' ? serverOverlapMs(record.collector, row) : null;
        record.finishedAt = new Date().toISOString(); record.clientEnvelopeMs = performance.now() - begin;
        summarize(report); await checkpoint();
        if (record.collector?.error) break;
        const rest = armCadenceMs - (performance.now() - begin);
        if (rest > 0 && performance.now() + rest < deadline - requestTimeoutMs - 5000) await delay(rest);
      }
      if (pair === 1 || pair % 4 === 0) onProgress(`Controlled overlap: ${pair}/${pairs} pairs, ${report.coverage?.overlappingStateRequests ?? 0} server overlaps`);
      if (report.budgetExhausted || connection.closed || round.arms.some(arm => arm.collector?.error)) break;
    }
    report.measurementFinishedAt = new Date().toISOString(); summarize(report);
    report.terminationReason = report.summary.collectorErrors ? 'collector_error'
      : report.budgetExhausted ? 'budget_exhausted' : report.summary.requestErrors ? 'state_request_errors' : 'planned_pairs_finished';
    report.status = report.summary.requestErrors || report.summary.collectorErrors
      ? report.summary.completedPairs === pairs ? 'completed_with_measurement_errors' : 'failed'
      : report.budgetExhausted || report.summary.completedPairs !== pairs ? 'incomplete_budget'
      : report.coverage.outcome === 'coverage_gap' ? 'coverage_gap'
      : includePgssText && !report.coverage.adequateForGameImpactComparison ? 'limited_coverage' : 'completed';
  } catch (error) {
    fatal = error; report.status = 'failed'; report.errors.push(errorRecord(error));
  } finally {
    try {
      if (setupAttempted && (!publicOwned || !tempOwned)) {
        // A lost/invalid response after COMMIT must not strand our helper. The
        // unique comment plus exact source hash, owner and invoker mode identify
        // only this invocation's function. An existing unrelated name is never
        // adopted, overwritten or removed.
        const recovered = await guardedJson(`SELECT jsonb_build_object(
          'public',(SELECT jsonb_build_object('oid',p.oid::text,
            'sha256',encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex'),
            'sourceSha256',encode(sha256(convert_to(p.prosrc,'UTF8')),'hex'),
            'owner',pg_get_userbyid(p.proowner),'securityDefiner',p.prosecdef,'volatility',p.provolatile)
            FROM pg_proc p WHERE p.oid=to_regprocedure(${q(probeSignature)})
              AND obj_description(p.oid,'pg_proc')=${q(ownershipTag)}),
          'temporary',(SELECT jsonb_build_object('oid',p.oid::text,'namespaceOid',p.pronamespace::text,
            'schema',n.nspname,'sha256',encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex'),
            'sourceSha256',encode(sha256(convert_to(p.prosrc,'UTF8')),'hex'),
            'owner',pg_get_userbyid(p.proowner),'securityDefiner',p.prosecdef,'volatility',p.provolatile)
            FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
            WHERE p.proname=${q(timerName)} AND p.pronargs=0 AND n.nspname LIKE 'pg_temp_%'
              AND obj_description(p.oid,'pg_proc')=${q(ownershipTag)}));`);
        for (const [kind, expectedSource] of [['public', stateSourceHash], ['temporary', collectorSourceHash]]) {
          const item = recovered[kind];
          if (!item) continue;
          assert.equal(item.sourceSha256, expectedSource, 'Recovered helper source must exactly match this invocation');
          assert.equal(item.owner, databaseUser); assert.equal(item.securityDefiner, false); assert.equal(item.volatility, 'v');
          report.helpers ??= {};
          report.helpers[kind] ??= { ...item, recoveredAfterSetupError: true };
          if (kind === 'public') publicOwned ??= item;
          else tempOwned ??= item;
        }
        report.cleanup.partialSetupOwnershipChecked = true;
      }
      // Compare both hash and OID inside the same transaction that removes the
      // public helper. Never DROP a name merely because it looks like ours.
      if (publicOwned) {
        await guardedSql(`BEGIN;
          DO $owned$ DECLARE p regprocedure:=to_regprocedure(${q(probeSignature)}); BEGIN
            IF p IS NULL OR p::oid::text<>${q(publicOwned.oid)}
              OR encode(sha256(convert_to(pg_get_functiondef(p),'UTF8')),'hex')<>${q(publicOwned.sha256)}
              OR (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=p)<>${q(stateSourceHash)}
              OR obj_description(p,'pg_proc') IS DISTINCT FROM ${q(ownershipTag)} THEN
              RAISE EXCEPTION 'Public overlap helper ownership/hash changed; refusing DROP';
            END IF;
          END $owned$;
          DROP FUNCTION ${probeSignature}; NOTIFY pgrst,'reload schema'; COMMIT;`);
        assert.equal(await guardedJson(`SELECT to_jsonb(to_regprocedure(${q(probeSignature)}) IS NULL);`), true);
        report.cleanup.publicRemoved = true; report.cleanup.publicHashVerified = true;
      }
      if (tempOwned && connection && !connection.closed) {
        const removed = JSON.parse(await connection.exec(`BEGIN; ${guardSql}
          DO $owned$ DECLARE p regprocedure:=to_regprocedure(${q(timerSignature)}); BEGIN
            IF p IS NULL OR p::oid::text<>${q(tempOwned.oid)}
              OR encode(sha256(convert_to(pg_get_functiondef(p),'UTF8')),'hex')<>${q(tempOwned.sha256)}
              OR (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=p)<>${q(collectorSourceHash)}
              OR obj_description(p,'pg_proc') IS DISTINCT FROM ${q(ownershipTag)} THEN
              RAISE EXCEPTION 'Temporary collector helper ownership/hash changed; refusing DROP';
            END IF;
          END $owned$;
          DROP FUNCTION ${timerSignature};
          SELECT to_jsonb(to_regprocedure(${q(timerSignature)}) IS NULL); COMMIT;`));
        assert.equal(removed, true); report.cleanup.temporaryRemoved = true; report.cleanup.temporaryHashVerified = true;
      }
    } catch (error) {
      report.status = 'cleanup_failed'; report.errors.push(errorRecord(error)); fatal ??= error;
    } finally {
      if (connection) await connection.close().catch(error => {
        report.status = 'cleanup_failed'; report.errors.push(errorRecord(error)); fatal ??= error;
      });
    }
    try {
      if (tempOwned && !report.cleanup.temporaryRemoved) {
        // A SQL timeout can terminate psql before explicit DROP. PostgreSQL then
        // removes its temp objects; distinguish this from a hash-checked DROP.
        const absent = await guardedJson(`SELECT to_jsonb(NOT EXISTS(SELECT 1 FROM pg_proc
          WHERE oid=${q(tempOwned.oid)}::oid AND pronamespace=${q(tempOwned.namespaceOid)}::oid));`);
        assert.equal(absent, true); report.cleanup.temporaryRemoved = true;
        report.cleanup.temporaryRemovalMethod = 'backend exit; absence verified, pre-DROP hash unavailable';
        report.cleanup.temporaryHashVerified = false;
      }
      if (originalCatalog) {
        report.originalAfter = await guardedJson(originalCatalogSql);
        assert.deepEqual(report.originalAfter, originalCatalog, 'Original STATE definition/ACL/owner and actor role rights must remain unchanged');
        report.cleanup.originalStateAndRolesUnchanged = true;
      }
      report.cleanup.connectionClosed = !connection || connection.closed;
      report.cleanup.completed = Boolean(!publicOwned || report.cleanup.publicRemoved)
        && Boolean(!tempOwned || report.cleanup.temporaryRemoved)
        && (!originalCatalog || report.cleanup.originalStateAndRolesUnchanged)
        && report.cleanup.connectionClosed;
      assert.equal(report.cleanup.completed, true);
    } catch (error) {
      report.status = 'cleanup_failed'; report.errors.push(errorRecord(error)); fatal ??= error;
    }
    summarize(report); report.finishedAt = new Date().toISOString(); report.elapsedMs = performance.now() - started;
    await checkpoint();
  }
  if (fatal) throw fatal;
  return report;
}
