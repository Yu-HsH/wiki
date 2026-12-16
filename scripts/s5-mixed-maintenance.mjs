// Diagnostic only. The caller must already have pinned the disposable local DB77/78
// container. This module has no connection string, endpoint, shell or environment
// override. It uses only the caller's guarded SQL callback.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const q = value => "'" + String(value).replaceAll("'", "''") + "'";
const ident = value => '"' + String(value).replaceAll('"', '""') + '"';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const workerId = "a3500000-0000-4000-9000-000000000019";
const jobNames = ["minute_cleanup", "daily_receipts"];
const schedules = { minute_cleanup: "* * * * *", daily_receipts: "*/5 * * * *" };
const cleanError = error => String(error?.message ?? error)
  .replace(/\beyJ[\w-]*\.[\w-]+\.[\w-]+\b/g, "[JWT]")
  .replace(/https?:\/\/[^\s"'<>]+/g, "[URL]").slice(-2500);
const scalar = output => JSON.parse(String(output).trim());
const functionsSql = `SELECT jsonb_object_agg(p.oid::regprocedure::text,
  jsonb_build_object('md5',md5(pg_get_functiondef(p.oid)),'owner',pg_get_userbyid(p.proowner),'securityDefiner',p.prosecdef))
  FROM pg_proc p WHERE p.oid IN (
    'ink_product.run_maintenance_v1(text,uuid,integer)'::regprocedure,
    'ink_product.run_due_batch_v1(uuid,integer)'::regprocedure,
    'ink_product.observe_maintenance_v1()'::regprocedure,
    'ink_product.purge_receipts_v1(integer)'::regprocedure);`;
const jobsSql = "SELECT coalesce(jsonb_agg(to_jsonb(j) ORDER BY job),'[]'::jsonb) FROM ink_product.maintenance_jobs_v1 j;";

/**
 * Prepare after the real fixture session exists, start immediately before the
 * mixed epoch, and await stop() in the caller's finally before fingerprints.
 * Pass the caller's report.maintenance object as report. Returned evidence is
 * that same object, so intermediate progress and the final shape stay identical.
 */
export async function prepareMixedMaintenance({ fixture, sqlAsync, report, save = () => {}, fixtures = [fixture], dbLevel = 77, releasePackage = null }) {
  assert.equal(typeof sqlAsync, "function");
  assert.ok(report && typeof report === "object");
  assert.match(fixture?.room ?? "", /^[0-9a-f-]{36}$/i);
  const json = async statement => scalar(await sqlAsync(statement));
  assert.ok([77,78].includes(dbLevel));
  if(releasePackage){
    assert.equal(dbLevel,78);assert.equal(process.env.S5_DUAL_CONTROLLED,'1');
    assert.equal(process.env.S5_RELEASE_PACKAGE_MANIFEST,'server-proposals/s5-memory-latency-release-20261216/manifest.json');
    assert.equal(releasePackage.state,'installed');assert.equal(releasePackage.metadataVerified,true);
    assert.equal(releasePackage.verifiedFunctionCount,16);
    assert.equal(releasePackage.migrationCount,79);assert.equal(releasePackage.lastMigration,'20261216124839');
  }
  const expectedHistoryCount=releasePackage?.migrationCount??dbLevel;
  const expectedLastMigration=releasePackage?.lastMigration??(dbLevel===77?'20261201094219':'20261210160548');
  const four=process.env.S5_TOPOLOGY==='4x4' && process.env.LOAD_CELL==='C' &&
    process.env.S5_INTEGRATED==='1' && process.env.GITHUB_ACTIONS==='true' && dbLevel===78;
  assert.ok((four?fixtures.length===4:[1,2].includes(fixtures.length)) && fixtures[0]===fixture);
  for(const f of fixtures) for(const id of [f.room,f.session]) assert.match(id,/^[a-f0-9-]{36}$/);
  const matches = fixtures.map(f=>'(id='+q(f.room)+'::uuid AND session_id='+q(f.session)+'::uuid)').join(' OR ');
  const sessions = fixtures.map(f=>q(f.session)+'::uuid').join(',');
  const namespace = "s5_mixed_maint_" + randomUUID().replaceAll("-", "").slice(0, 16);
  const ns = ident(namespace);
  const evidence = Object.assign(report, {
    version: 1, status: "preparing", namespace, driver: null,
    source: {
      launchScript: "scripts/item-mode-launch.psql",
      launchScriptSha256: "82307e8739a2656e084917b4059de412ba4eff0e57e4aa543143741f2fea0241",
      retainedScheduleEvidence: "latency-live-20261210/maintenance-final.json",
      retainedScheduleEvidenceSha256: "e6521b6a8ace752d44667a15b0b89c7fb7398251c360e8c821239b301b460bde",
      retainedPrincipalEvidence: "latency-investigation/production-maintenance-correlation-20261210.json",
      retainedPrincipalEvidenceSha256: "7885ea28e64194cdd9cd2542291e47e242d6c3cde61c7cc24e6f73cf5cda19de",
      observed: { database: "postgres", username: "postgres", schedules },
      commandProvenance: "Cadence/principal are retained observations. Exact function-call text and limit 50 come from the repository launch script; the live snapshot did not return cron.command."
    },
    exactMatches: ["Unmodified DB77 run_maintenance_v1 and its existing callees", "postgres execution role", "limit 50", "UTC minute / five-minute cron expressions"],
    approximations: [
      "Only the allowlisted synthetic rooms and sessions exist. No production backlog, old terminal rooms, hosted storage, or external scheduler is copied.",
      "Calls add a read-only fixture-scope guard and one local diagnostic result insert. An 8-second statement timeout, work_mem 2184kB and jit off match this local experiment's bounded SQL settings; hosted cron effective GUCs were not observed.",
      "The daily gate starts at next UTC midnight, matching the observed incident's already-completed daily job. This does not force or claim coverage of a 30-day retention backlog.",
      "Minute due time starts at the next minute boundary. Absolute production dates, existing due lag and prior maintenance errors are not replayed."
    ],
    driverErrors: [], syntheticAttempts: [], cleanupErrors: [], measurementErrors: [], cronJobs: []
  });
  let schemaCreated = false, extensionCreated = false, configured = false;
  let running = false, timer = null, inFlight = Promise.resolve(), stopped = false;
  let before, ownedJobs = [];
  let ownedDefinition, stopPromise;

  const ownedDefinitionSql = `SELECT jsonb_build_object(
    'schema',(SELECT jsonb_build_object('owner',nspowner,'acl',nspacl) FROM pg_namespace WHERE nspname=${q(namespace)}),
    'relations',(SELECT coalesce(jsonb_agg(jsonb_build_object('name',c.relname,'kind',c.relkind,'owner',c.relowner,'acl',c.relacl,
      'columns',(SELECT jsonb_agg(jsonb_build_object('name',a.attname,'type',a.atttypid,'number',a.attnum,'notnull',a.attnotnull) ORDER BY a.attnum)
        FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped),
      'constraints',(SELECT jsonb_agg(pg_get_constraintdef(k.oid) ORDER BY k.conname) FROM pg_constraint k WHERE k.conrelid=c.oid)
      ) ORDER BY c.relname),'[]'::jsonb) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=${q(namespace)}),
    'functions',(SELECT coalesce(jsonb_agg(jsonb_build_object('name',p.proname,'owner',p.proowner,'acl',p.proacl,
      'args',pg_get_function_identity_arguments(p.oid),'definition',CASE WHEN p.prokind='f' THEN md5(pg_get_functiondef(p.oid)) ELSE p.prokind::text END)
      ORDER BY p.proname,p.oid),'[]'::jsonb) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=${q(namespace)}));`;

  const scopeSql = `SELECT jsonb_build_object(
    'roomCount',(SELECT count(*) FROM ink_product.rooms),
    'targetRoomCount',(SELECT count(*) FROM ink_product.rooms WHERE id=${q(fixture.room)}::uuid),
    'session',(SELECT session_id FROM ink_product.rooms WHERE id=${q(fixture.room)}::uuid),
    'sessionCount',(SELECT count(*) FROM ink_product_engine.ink_sessions_v1),
    'otherRooms',(SELECT count(*) FROM ink_product.rooms WHERE NOT (${matches})),
    'v4Rooms',(SELECT count(*) FROM duel_v4.rooms));`;
  const assertScope = scope => {
    assert.equal(scope.roomCount, fixtures.length, "Maintenance requires exactly its fixture rooms");
    assert.equal(scope.targetRoomCount, 1);
    assert.equal(scope.sessionCount, fixtures.length, "Maintenance requires exactly its fixture sessions");
    assert.equal(scope.otherRooms, 0);
    assert.equal(scope.v4Rooms, 0, "No v4 room may be affected by daily retention");
    assert.match(scope.session ?? "", /^[0-9a-f-]{36}$/i);
    if (fixture.session) assert.equal(scope.session, fixture.session);
  };
  const ownedPredicate = () => ownedJobs.length ? "jobid IN (" + ownedJobs.map(j => Number(j.jobid)).join(",") + ")" : "false";
  const commandFor = job => `BEGIN;
SET LOCAL statement_timeout='8s';
SET LOCAL work_mem='2184kB';
SET LOCAL jit=off;
SET LOCAL application_name=${q(namespace + "_" + job)};
SELECT ${ns}.assert_fixture_v1();
WITH stamp AS MATERIALIZED (SELECT clock_timestamp() AS started_at, gen_random_uuid() AS request_id),
called AS MATERIALIZED (SELECT stamp.*, ink_product.run_maintenance_v1(${q(job)},stamp.request_id,50) AS response FROM stamp)
INSERT INTO ${ns}.calls_v1
SELECT ${q(job)},request_id,started_at,clock_timestamp(),session_user,current_user,pg_backend_pid(),
 current_setting('work_mem'),current_setting('statement_timeout'),response FROM called;
COMMIT;`;

  async function cronRows() {
    if (!evidence.platform?.cronInstalled && !extensionCreated) return [];
    return json("SELECT coalesce(jsonb_agg(to_jsonb(j) ORDER BY jobid),'[]'::jsonb) FROM cron.job j;");
  }
  function assertOwnedRows(rows) {
    for (const expected of ownedJobs) {
      const row = rows.find(j => j.jobid === expected.jobid);
      assert.ok(row, "Owned cron job disappeared");
      for (const key of ["jobname", "command", "schedule", "database", "username"]) assert.equal(row[key], expected[key], "Owned cron job changed: " + key);
    }
    assert.equal(rows.length, ownedJobs.length, "An unrelated cron job appeared; do not modify it");
  }

  async function start() {
    assert.equal(evidence.status, "prepared");
    assert.equal(running, false);
    assertScope(await json(scopeSql));
    if (evidence.driver === "pg_cron") assertOwnedRows(await cronRows());
    await sqlAsync(`BEGIN;
      INSERT INTO ink_product.maintenance_jobs_v1(job,enabled,next_due_at,last_completed_at,consecutive_errors,last_error)
      VALUES ('minute_cleanup',true,date_trunc('minute',clock_timestamp())+interval '1 minute',NULL,0,NULL),
        ('daily_receipts',true,(date_trunc('day',clock_timestamp() AT TIME ZONE 'UTC')+interval '1 day') AT TIME ZONE 'UTC',NULL,0,NULL)
      ON CONFLICT(job) DO UPDATE SET enabled=true,next_due_at=EXCLUDED.next_due_at,last_completed_at=NULL,consecutive_errors=0,last_error=NULL;
      ${evidence.driver === "pg_cron" ? `DO $activate$ DECLARE j record; BEGIN FOR j IN SELECT jobid FROM cron.job WHERE ${ownedPredicate()} LOOP PERFORM cron.alter_job(j.jobid,active:=true); END LOOP; END $activate$;` : ""}
      COMMIT;`);
    configured = true;
    evidence.startedAt = await json("SELECT to_jsonb(clock_timestamp());");
    evidence.jobsAtStart = await json(jobsSql);
    evidence.startedAtEpochMs = Date.now();
    evidence.status = "running"; running = true; save();
    if (evidence.driver === "synthetic-fixed-minute") scheduleSynthetic();
    return evidence;
  }

  function scheduleSynthetic() {
    if (!running) return;
    const boundary = (Math.floor(Date.now() / 60_000) + 1) * 60_000;
    timer = setTimeout(() => {
      if (!running) return;
      const minute = new Date(boundary).getUTCMinutes();
      const jobs = minute % 5 === 0 ? jobNames : ["minute_cleanup"];
      // One connection per due job allows the same 5-minute concurrency as cron.
      // No catch-up burst is generated if a callback was delayed past a boundary.
      inFlight = Promise.allSettled(jobs.map(async job => {
        const attempt = { job, scheduledAt: new Date(boundary).toISOString(), startedAt: new Date().toISOString() };
        evidence.syntheticAttempts.push(attempt);
        try {
          await sqlAsync(commandFor(job).replace("BEGIN;", "BEGIN; SET LOCAL ROLE postgres;"));
          attempt.status = "succeeded";
        } catch (error) {
          attempt.status = "failed"; attempt.error = cleanError(error);
          evidence.driverErrors.push({ job, error: attempt.error, at: new Date().toISOString() });
        } finally { attempt.completedAt = new Date().toISOString(); save(); }
      })).then(() => scheduleSynthetic());
    }, Math.max(1, boundary - Date.now()));
  }

  async function stop() {
    if (stopped) return evidence;
    running = false; if (timer) clearTimeout(timer);
    await inFlight;
    // Deactivate first. A run already starting gets a bounded opportunity to finish
    // and remains visible in cron.job_run_details. No backend is cancelled/killed.
    if (ownedJobs.length) {
      assertOwnedRows(await cronRows());
      await sqlAsync(`DO $deactivate$ DECLARE j record; BEGIN FOR j IN SELECT jobid FROM cron.job WHERE ${ownedPredicate()} LOOP PERFORM cron.alter_job(j.jobid,active:=false); END LOOP; END $deactivate$;`);
      const deadline = Date.now() + 20_000;
      while (true) {
        const active = await json(`SELECT count(*) FROM cron.job_run_details WHERE ${ownedPredicate()} AND status IN ('starting','connecting','sending','running');`);
        if (active === 0) break;
        assert.ok(Date.now() < deadline, "Owned cron run failed to drain within 20 seconds; leave diagnostic objects intact for evidence");
        await sleep(250);
      }
    }
    evidence.stoppedAt = await json("SELECT to_jsonb(clock_timestamp());");
    evidence.stoppedAtEpochMs = Date.now();
    if (schemaCreated) {
      evidence.scopeAfter = await json(scopeSql);
      evidence.calls = await json(`SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY started_at,job),'[]'::jsonb) FROM ${ns}.calls_v1 c;`);
      evidence.applicationRuns = await json("SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY started_at,job),'[]'::jsonb) FROM ink_product.maintenance_runs_v1 r;");
      evidence.jobsAtStop = await json(jobsSql);
      evidence.workerAtStop = await json(`SELECT coalesce(jsonb_agg(to_jsonb(w)),'[]'::jsonb) FROM ink_product.worker_health_v1 w WHERE worker_id=${q(workerId)}::uuid;`);
      evidence.alerts = await json("SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY opened_at),'[]'::jsonb) FROM ink_product.maintenance_alerts_v1 a;");
      evidence.kionCleanup = await json(`SELECT jsonb_build_object(
        'v4',(SELECT coalesce(jsonb_agg(to_jsonb(v) ORDER BY completed_at),'[]'::jsonb) FROM private.v4_kion_cleanup_runs_v1 v),
        's5',(SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY completed_at),'[]'::jsonb) FROM ink_product.lobby_kion_cleanup_runs_v1 s));`);
      if (ownedJobs.length) evidence.cronRuns = await json(`SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY start_time,runid),'[]'::jsonb) FROM cron.job_run_details r WHERE ${ownedPredicate()};`);
      const calls = evidence.calls;
      evidence.coverage = Object.fromEntries(jobNames.map(job => [job, {
        calls: calls.filter(c => c.job === job).length,
        appRuns: evidence.applicationRuns.filter(r => r.job === job).length,
        successfulOrPartialAppRuns: evidence.applicationRuns.filter(r => r.job === job && ['success','partial'].includes(r.status) && Number(r.response?.errors ?? 0) === 0).length,
        appFailures: evidence.applicationRuns.filter(r => r.job === job && r.status === "failed").length,
        partialRuns: evidence.applicationRuns.filter(r => r.job === job && r.status === "partial").length,
        notDue: calls.filter(c => c.job === job && c.response?.code === "NOT_DUE").length,
        schedulerFailures: (evidence.cronRuns ?? evidence.syntheticAttempts).filter(r => (r.jobid === ownedJobs.find(j => j.logicalJob === job)?.jobid || r.job === job) && r.status === "failed").length
      }]));
      evidence.coverage.pgCronStartupObserved = evidence.driver === "pg_cron" && (evidence.cronRuns?.length ?? 0) > 0;
      evidence.coverage.minuteExecutionObserved = evidence.coverage.minute_cleanup.successfulOrPartialAppRuns > 0;
      evidence.coverage.dailyGateObserved = evidence.coverage.daily_receipts.notDue > 0;
      if (evidence.startedAtEpochMs) evidence.coverage.expectedClockBoundaries = {
        minute_cleanup: Math.floor(evidence.stoppedAtEpochMs / 60_000) - Math.floor(evidence.startedAtEpochMs / 60_000),
        daily_receipts: Math.floor(evidence.stoppedAtEpochMs / 300_000) - Math.floor(evidence.startedAtEpochMs / 300_000)
      };
      evidence.measurementErrors = [
        ...evidence.driverErrors.map(error => 'Maintenance driver error: ' + error.error),
        ...calls.filter(call => call.response?.ok === false && call.response?.status !== 'failed')
          .map(call => `Maintenance rejected call: ${call.job} / ${call.response?.code ?? 'unknown code'}`),
        ...evidence.applicationRuns.filter(run => run.status === 'failed' || Number(run.response?.errors ?? 0) > 0)
          .map(run => `Maintenance application failure: ${run.job} / ${run.response?.code ?? run.status} / ${run.response?.sqlstate ?? 'no SQLSTATE'}`),
        ...(evidence.cronRuns ?? []).filter(run => run.status === 'failed')
          .map(run => `Maintenance scheduler failure: ${run.jobid} / ${cleanError(run.return_message)}`),
        ...Object.entries(evidence.kionCleanup).flatMap(([mode,rows]) => rows.filter(row => row.error_state)
          .map(row => `Maintenance ${mode} Kion cleanup failure: ${row.error_state}`))
      ];
      save();
      assertScope(evidence.scopeAfter);
      if (ownedDefinition) assert.deepEqual(await json(ownedDefinitionSql), ownedDefinition, 'Only remove diagnostic objects with their original definitions/owners/ACLs');
      // No unrelated run can be erased merely because it names one of the jobs.
      const unownedRuns = await json(`SELECT count(*) FROM ink_product.maintenance_runs_v1 r WHERE NOT EXISTS(SELECT FROM ${ns}.calls_v1 c WHERE c.job=r.job AND c.request_id=r.request_id);`);
      assert.equal(unownedRuns, 0, "Unowned maintenance history appeared; preserve it");
      for (const rows of Object.values(evidence.kionCleanup)) for (const row of rows) assert.equal(row.deleted_rows ?? 0, 0, "Unexpected retention deletion in a fixture-only database");
      if (configured) await sqlAsync(`BEGIN;
        DELETE FROM ink_product.maintenance_alerts_v1 WHERE job IN ('minute_cleanup','daily_receipts');
        DELETE FROM ink_product.maintenance_runs_v1 r USING ${ns}.calls_v1 c WHERE r.job=c.job AND r.request_id=c.request_id;
        DELETE FROM private.v4_kion_cleanup_runs_v1 WHERE completed_at IN (SELECT (v->>'completed_at')::timestamptz FROM jsonb_array_elements(${q(JSON.stringify(evidence.kionCleanup.v4))}::jsonb) v);
        DELETE FROM ink_product.lobby_kion_cleanup_runs_v1 WHERE completed_at IN (SELECT (v->>'completed_at')::timestamptz FROM jsonb_array_elements(${q(JSON.stringify(evidence.kionCleanup.s5))}::jsonb) v);
        DELETE FROM ink_product.maintenance_jobs_v1 WHERE job IN ('minute_cleanup','daily_receipts');
        INSERT INTO ink_product.maintenance_jobs_v1 SELECT * FROM jsonb_populate_recordset(NULL::ink_product.maintenance_jobs_v1,${q(JSON.stringify(before.jobs))}::jsonb);
        DELETE FROM ink_product.worker_health_v1 WHERE worker_id=${q(workerId)}::uuid;
        INSERT INTO ink_product.worker_health_v1 SELECT * FROM jsonb_populate_recordset(NULL::ink_product.worker_health_v1,${q(JSON.stringify(before.worker))}::jsonb);
        COMMIT;`);
    }
    if (ownedJobs.length) {
      assertOwnedRows(await cronRows());
      await sqlAsync(`DO $remove$ DECLARE j record; BEGIN FOR j IN SELECT jobid FROM cron.job WHERE ${ownedPredicate()} LOOP PERFORM cron.unschedule(j.jobid); END LOOP; END $remove$;
        DELETE FROM cron.job_run_details WHERE ${ownedPredicate()};`);
      assert.deepEqual(await cronRows(), []);
    }
    if (schemaCreated) {
      if (ownedDefinition) assert.deepEqual(await json(ownedDefinitionSql), ownedDefinition, 'Owned diagnostic definition changed before DROP');
      await sqlAsync(`BEGIN; DROP FUNCTION ${ns}.assert_fixture_v1(); DROP TABLE ${ns}.calls_v1; DROP SCHEMA ${ns}; COMMIT;`);
    }
    if (extensionCreated) await sqlAsync("DROP EXTENSION pg_cron;");
    if (before) {
      evidence.functionsAfter = await json(functionsSql);
      assert.deepEqual(evidence.functionsAfter, before.functions, "Maintenance function definitions changed");
      assert.deepEqual(await json(jobsSql), before.jobs, "Maintenance configuration not restored");
      assert.deepEqual(await json(`SELECT coalesce(jsonb_agg(to_jsonb(w)),'[]'::jsonb) FROM ink_product.worker_health_v1 w WHERE worker_id=${q(workerId)}::uuid;`), before.worker, "Maintenance worker health not restored");
      assert.equal(await json(`SELECT to_jsonb(to_regnamespace(${q(namespace)}) IS NULL);`), true);
    }
    stopped = true; evidence.status = "stopped_and_restored";
    evidence.restoration = { jobs: true, originalFunctions: true, ownedCronJobsRemoved: true, ownedSchemaRemoved: true, extensionRemovedIfCreated: extensionCreated };
    save(); return evidence;
  }

  try {
    await sqlAsync(`DO $guard$ BEGIN
      IF current_setting('app.s5_latency_profile',true) IS DISTINCT FROM 'local-only'
        OR current_database()<>'postgres' OR inet_server_addr() IS NOT NULL
        OR NOT EXISTS(SELECT FROM pg_roles WHERE rolname=current_user AND rolsuper)
        OR (SELECT count(*) FROM supabase_migrations.schema_migrations)<>${expectedHistoryCount}
        OR (SELECT max(version) FROM supabase_migrations.schema_migrations)<>${q(expectedLastMigration)}
      THEN RAISE EXCEPTION 'LOCAL_MIXED_MAINTENANCE_DB_GUARD'; END IF;
    END $guard$;`);
    evidence.scopeBefore = await json(scopeSql); assertScope(evidence.scopeBefore);
    before = {
      jobs: await json(jobsSql), functions: await json(functionsSql),
      worker: await json(`SELECT coalesce(jsonb_agg(to_jsonb(w)),'[]'::jsonb) FROM ink_product.worker_health_v1 w WHERE worker_id=${q(workerId)}::uuid;`)
    };
    evidence.before = before;
    assert.ok(before.jobs.every(j => jobNames.includes(j.job) && !j.enabled), "No previously enabled maintenance job allowed");
    const existing = await json(`SELECT jsonb_build_object(
      'runs',(SELECT count(*) FROM ink_product.maintenance_runs_v1),
      'alerts',(SELECT count(*) FROM ink_product.maintenance_alerts_v1),
      'v4Cleanup',(SELECT count(*) FROM private.v4_kion_cleanup_runs_v1),
      's5Cleanup',(SELECT count(*) FROM ink_product.lobby_kion_cleanup_runs_v1));`);
    assert.ok(Object.values(existing).every(n => n === 0), "Fresh maintenance history required");
    evidence.platform = await json(`SELECT jsonb_build_object(
      'cronInstalled',EXISTS(SELECT FROM pg_extension WHERE extname='pg_cron'),
      'cronAvailable',EXISTS(SELECT FROM pg_available_extensions WHERE name='pg_cron'),
      'sharedPreloadLibraries',current_setting('shared_preload_libraries'),
      'database',current_database(),'sessionUser',session_user,
      'postgresSchemaUsage',has_schema_privilege('postgres','ink_product','USAGE'),
      'postgresMaintenanceExecute',has_function_privilege('postgres','ink_product.run_maintenance_v1(text,uuid,integer)','EXECUTE'),
      'cronSettings',(SELECT jsonb_object_agg(name,setting) FROM pg_settings WHERE name LIKE 'cron.%'));`);
    assert.equal(evidence.platform.postgresSchemaUsage, true, 'Observed postgres maintenance principal requires existing ink_product USAGE; do not change roles to force a match');
    assert.equal(evidence.platform.postgresMaintenanceExecute, true, 'Observed postgres maintenance principal requires existing run_maintenance EXECUTE');
    assert.deepEqual(await cronRows(), [], "No preexisting cron jobs allowed");
    const platform = evidence.platform, settings = platform.cronSettings ?? {};
    const cronUsable = (platform.cronInstalled || platform.cronAvailable) && /(?:^|,)\s*pg_cron\s*(?:,|$)/.test(platform.sharedPreloadLibraries)
      && ["GMT", "UTC"].includes(settings["cron.timezone"] ?? "GMT")
      && settings["cron.database_name"] === "postgres" && settings["cron.log_run"] === "on"
      && settings["cron.launch_active_jobs"] !== "off";
    evidence.driver = cronUsable ? "pg_cron" : "synthetic-fixed-minute";
    if (!cronUsable) evidence.approximations.push("pg_cron is unavailable, not preloaded, or incompatible with this bounded local schedule. A JavaScript driver calls the same functions at UTC minute/five-minute boundaries using SET LOCAL ROLE postgres. It does not reproduce launcher startup, authentication, or pg_cron queue behavior; session_user remains the guarded local administrator.");
    if (cronUsable && !platform.cronInstalled) {
      await sqlAsync("CREATE EXTENSION pg_cron;"); extensionCreated = true;
      assert.deepEqual(await cronRows(), []);
    }
    const session = evidence.scopeBefore.session;
    await sqlAsync(`BEGIN;
      CREATE SCHEMA ${ns};
      REVOKE ALL ON SCHEMA ${ns} FROM PUBLIC;
      GRANT USAGE ON SCHEMA ${ns} TO postgres;
      CREATE TABLE ${ns}.calls_v1(job text NOT NULL CHECK(job IN ('minute_cleanup','daily_receipts')),
        request_id uuid PRIMARY KEY,started_at timestamptz NOT NULL,completed_at timestamptz NOT NULL,
        session_user_name name NOT NULL,current_user_name name NOT NULL,backend_pid integer NOT NULL,
        work_mem text NOT NULL,statement_timeout text NOT NULL,response jsonb NOT NULL);
      REVOKE ALL ON ${ns}.calls_v1 FROM PUBLIC;
      GRANT INSERT,SELECT ON ${ns}.calls_v1 TO postgres;
      CREATE FUNCTION ${ns}.assert_fixture_v1() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $scope$
      BEGIN
        IF current_database()<>'postgres'
          OR NOT EXISTS(SELECT FROM ink_product.rooms WHERE id=${q(fixture.room)}::uuid AND session_id=${q(session)}::uuid)
          OR (SELECT count(*) FROM ink_product.rooms WHERE ${matches})<>${fixtures.length}
          OR EXISTS(SELECT FROM ink_product.rooms WHERE NOT coalesce((${matches}),false))
          OR EXISTS(SELECT FROM ink_product_engine.ink_sessions_v1 WHERE session_id NOT IN (${sessions}))
          OR EXISTS(SELECT FROM duel_v4.rooms)
          OR EXISTS(SELECT FROM ink_product.group_lifecycle_v1 WHERE closed_at<=clock_timestamp()-interval '30 days')
        THEN RAISE EXCEPTION 'MIXED_MAINTENANCE_FIXTURE_SCOPE_CHANGED'; END IF;
      END $scope$;
      REVOKE ALL ON FUNCTION ${ns}.assert_fixture_v1() FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION ${ns}.assert_fixture_v1() TO postgres;
      COMMIT;`);
    schemaCreated = true;
    ownedDefinition = await json(ownedDefinitionSql);
    evidence.ownedDefinition = ownedDefinition;
    if (cronUsable) {
      assert.equal(await json("SELECT to_jsonb(to_regprocedure('cron.schedule_in_database(text,text,text,text,text,boolean)') IS NOT NULL);"), true);
      for (const job of jobNames) {
        const name = namespace + "_" + job;
        const jobid = await json(`SELECT cron.schedule_in_database(${q(name)},${q(schedules[job])},${q(commandFor(job))},'postgres','postgres',false);`);
        ownedJobs.push({ jobid, jobname: name, logicalJob: job, schedule: schedules[job], command: commandFor(job), database: "postgres", username: "postgres" });
      }
      assertOwnedRows(await cronRows());
      evidence.cronJobs = ownedJobs;
      evidence.approximations.push("pg_cron uses unique diagnostic job names and a guarded result-capture command. The registered command is not byte-identical to production; the inner maintenance function, argument limit, execution role and cadence are matched.");
    }
    evidence.status = "prepared"; save();
    return { start, stop: () => {
      // A failed guarded cleanup is not repeated against a partially changed
      // catalog. The same rejection remains observable on a finally retry; the
      // disposable stack owner can retain evidence and tear the whole stack down.
      if (!stopPromise) stopPromise = stop().catch(error => {
        evidence.status = "cleanup_failed"; evidence.cleanupErrors.push(cleanError(error)); save(); throw error;
      });
      return stopPromise;
    }, evidence };
  } catch (error) {
    evidence.status = "prepare_failed"; evidence.driverErrors.push({ phase: "prepare", error: cleanError(error) }); save();
    try { await stop(); } catch (cleanupError) { evidence.cleanupErrors.push(cleanError(cleanupError)); save(); }
    throw error;
  }
}
