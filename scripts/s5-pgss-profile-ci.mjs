// Disposable CI diagnostic only. No endpoint, credentials, container or SQL override.
// Fixed PGSS comparisons: original two-by-two or large-history overlap/mixed pair.
// Both use DB512MiB, 2 CPUs, swap0, and retain their distinct workload contracts.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { EXPECTED_IMAGE, EXPECTED_IMAGE_ID, TARGET_PROJECT_ID, repoRoot, resolveCli } from './supabase-runtime-common.mjs';
import { itemRaceBrowserRuntime } from './item-race-review-runtime.mjs';
import { seedResourceBackground, publicCacheEvidence } from './s5-resource-profile-seed.mjs';
import { preparePgssSeed, seedPgssHistory, pgssSeedEvidence, dropPgssSeed } from './s5-pgss-profile-seed.mjs';

const cells = {
  'small-text': { large:false, memoryMiB:512, largeText:false, includeText:true },
  'small-no-text': { large:false, memoryMiB:512, largeText:false, includeText:false },
  'large-text': { large:false, memoryMiB:512, largeText:true, includeText:true },
  'large-no-text': { large:false, memoryMiB:512, largeText:true, includeText:false }
};
const cellName = process.argv[3]?.replace(/^--cell=/, '');
const mixedWorkload = process.argv[4] === '--mixed-workload';
assert.deepEqual(process.argv.slice(2), ['--local-only', '--cell=' + cellName, ...(mixedWorkload ? ['--mixed-workload'] : [])]);
assert.ok(Object.hasOwn(cells, cellName), 'One of the four fixed PGSS cells is required');
if (mixedWorkload) assert.ok(['large-text', 'large-no-text'].includes(cellName), 'Mixed comparison fixes the large synthetic PGSS history');
const workloadMs = mixedWorkload ? 900_000 : 195_000;
const readerSlots = mixedWorkload ? 30 : 7;
const wrapperBudgetMs = mixedWorkload ? 1_800_000 : 1_000_000;
assert.equal(process.env.CI, 'true'); assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.ok(process.env.RUNNER_TEMP, 'Fresh disposable Actions runner required');
assert.equal(process.platform, 'linux');
assert.ok(!process.env.DOCKER_HOST || process.env.DOCKER_HOST === 'unix:///var/run/docker.sock');
assert.ok(!process.env.DOCKER_CONTEXT || process.env.DOCKER_CONTEXT === 'default');
for (const key of Object.keys(process.env)) {
  if (/^(?:SUPABASE_(?:ACCESS_TOKEN|DB_PASSWORD|SERVICE_ROLE_KEY|ANON_KEY|URL|PROJECT_REF|DB_CONTAINER)|VITE_SUPABASE_(?:URL|ANON_KEY)|DATABASE_URL|PGHOST|PGPORT|PGUSER|PGPASSWORD|PGDATABASE|WIKI_VALIDATION_.*)$/.test(key))
    assert.ok(!process.env[key], 'Refused externally supplied database/API configuration: ' + key);
}

const cell = cells[cellName], container = 'supabase_db_' + TARGET_PROJECT_ID;
const artifactDirectory = 'test-results/s5-latency-profile-pgss-' + (mixedWorkload ? 'mixed-' : '') + cellName;
const directory = path.join(repoRoot, artifactDirectory);
const childArtifactName = mixedWorkload ? 'mixed' : 'realtime';
const childDirectory = path.join(repoRoot, 'test-results/s5-latency-profile-' + childArtifactName);
assert.ok(!fs.existsSync(path.join(directory, 'report.json')), 'Do not overwrite earlier resource evidence');
assert.ok(!fs.existsSync(path.join(childDirectory, 'report.json')), 'Fresh child artifact directory required');
fs.mkdirSync(directory, { recursive: true });
const hash = value => createHash('sha256').update(value).digest('hex');
const q = value => "'" + String(value).replaceAll("'", "''") + "'";
const qi = value => '"' + String(value).replaceAll('"', '""') + '"';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const clean = error => String(error?.message ?? error)
  .replace(/\beyJ[\w-]*\.[\w-]+\.[\w-]+\b/g, '[JWT]')
  .replace(/\bBearer\s+\S+/gi, 'Bearer [REDACTED]')
  .replace(/https?:\/\/[^\s"'<>]+/g, '[URL]')
  .replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/g, '[DATABASE_URL]').slice(-6000);
const started = performance.now();
const report = {
  version: 1, mode: mixedWorkload ? 'db77-pgss-mixed-two-cell' : 'db77-pgss-four-cell', cell: cellName, status: 'running',
  startedAt: new Date().toISOString(), phase: 'guards', errors: [], collectorErrors: [], preparation: [], seedEvents: [], cgroupSamples: [],
  requested: { memoryMiB: cell.memoryMiB, cpuCores: 2, swapBytes: 0, largeBackground: false, syntheticStatementCount:512, syntheticQueryBytes:cell.largeText?32768:128, includeText:cell.includeText, mixedWorkload, workloadMs, readerSlots },
  limitations: [
    'Synthetic statement text is 512x128 or 512x32768 bytes; production PGSS text size was not measured.',
    'The 30-second scraper cadence and 250ms phase offset are synthetic controls, not measured production cadence.',
    'Idle mechanism uses EXPLAIN; workload reader uses original aggregate SQL and psql Unix-socket timing. Neither is HTTP user latency.',
    'Only the reader source changes between text/no-text. False still materializes numeric statistic rows and may spill.',
    mixedWorkload ? 'The controlled overlap probe is a separate pre-epoch phase. The900s actual browser phase uses natural item supply, ordinary movement and Kion; item coverage is observed, never forced.' : 'The inherited workload lasts195s with ordinary moves only; the operational8-minute item/Kion/cron incident is not fully reproduced.',
    'The 2-CPU quota is an experimental control, not an inferred Nano or Micro CPU allocation.',
    'Only PostgreSQL is constrained. Auth, PostgREST, Realtime, Chromium and the runner retain separate resources.',
    'Background logical rows/timestamps are deterministic. Foreground UUIDs, accounts and selected candidate remain randomized by the existing builder; cardinality and construction rules are fixed.',
    'Synthetic relation/index bytes, widths and distributions are recorded separately. Equal row count does not imply production-equivalent data.',
    'Seed and one common CHECKPOINT precede the child; foreground ANALYZE precedes browser startup. OS page-cache warmth and later PostgreSQL work remain possible; this is not a physical cold-cache experiment.',
    mixedWorkload ? 'The child temporarily schedules scoped maintenance with recorded cadence/principal, or explicitly reports a synthetic-driver fallback. Cron startup coverage requires actualpg_cron; production data distribution is not copied.' : 'Operational cron schedules remain absent. The inherited fixture registers phase1/2/3, not phase4/5.',
    'Timestamped cgroup samples bracket the child epoch. Brief pressure or waits may fall between samples.',
    'The standalone child does not seed background data or alter resources. This wrapper supplies those changes; its evidence qualifies the child standalone limitations.',
    'No hosted endpoint or external database credentials are accepted. The guarded local stack is removed after evidence collection, including on failure.'
  ]
};
const save = () => fs.writeFileSync(path.join(directory, 'report.json'), JSON.stringify(report, null, 2) + '\n');
const children = new Set();
let budgetExpired = false, guarded = false, databaseUser = 'postgres', cgroupPath, sampling = false, collectorTask;
let childReport, originalFingerprint, originalSources, restContainer, realtimeContainer;
// The initial role-discovery connection uses postgres, which is not necessarily a
// superuser in the pinned Supabase image. Add the SUSET option only after discovery.
let observerTrack = null;
const budget = setTimeout(() => {
  budgetExpired = true; report.errors.push((wrapperBudgetMs / 1000) + '-second wrapper budget exhausted'); report.status = 'budget_exceeded'; save();
  for (const child of children) terminate(child, 'SIGTERM');
}, wrapperBudgetMs);
function terminate(child, signal) {
  try { if (child.profileProcessGroup) process.kill(-child.pid, signal); else child.kill(signal); } catch {}
}
function command(file, args, { input, timeoutMs = 20_000, allowFailure = false, detached = false, maxOutput = 4_000_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd: repoRoot, env: process.env, detached,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    child.profileProcessGroup = detached; children.add(child);
    let stdout = '', stderr = '', timedOut = false, processError, overflow = false, killTimer;
    const timer = setTimeout(() => {
      timedOut = true; terminate(child, 'SIGTERM');
      killTimer = setTimeout(() => terminate(child, 'SIGKILL'), 2000);
    }, timeoutMs);
    child.stdout.on('data', chunk => {
      stdout += chunk;
      if (stdout.length > maxOutput) { overflow = true; stdout = stdout.slice(-maxOutput); terminate(child, 'SIGTERM'); }
    });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-6000); });
    child.on('error', error => { processError = clean(error); });
    if (child.stdin) child.stdin.on('error', error => { processError ??= clean(error); });
    child.on('close', (code, signal) => {
      children.delete(child); clearTimeout(timer); clearTimeout(killTimer);
      const result = { code, signal, timedOut, overflow, error: processError ?? null, stdout: stdout.trim(), stderr: clean(stderr) };
      if (!allowFailure && (code !== 0 || timedOut || overflow || processError))
        reject(Error(file + ' failed: ' + JSON.stringify({ ...result, stdout: undefined })));
      else resolve(result);
    });
    if (child.stdin) child.stdin.end(input);
  });
}
const docker = async (args, options) => (await command('docker', args, options)).stdout;
const inspect = async name => JSON.parse(await docker(['inspect', name, '--format', '{{json .}}']));
const psqlArgs = () => ['exec', '-i', '--user', 'postgres', '--env',
  `PGOPTIONS=-c app.s5_resource_profile=local-only -c app.s5_pgss_profile=local-only${observerTrack === null ? '' : ' -c pg_stat_statements.track=' + observerTrack} -c plpgsql.check_asserts=on -c statement_timeout=8s -c lock_timeout=8s -c idle_in_transaction_session_timeout=15s`,
  container, 'psql', '-Xw', '-h', '/var/run/postgresql', '-p', '5432', '-U', databaseUser, '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt', '-f', '-'];
const sql = async (statement, options = {}) => docker(psqlArgs(), { input: statement, timeoutMs: options.timeoutMs ?? 30_000, maxOutput: 8_000_000 });
const json = async statement => JSON.parse(await sql(statement));
async function stage(name, operation) {
  assert.ok(!budgetExpired, 'Wrapper budget exhausted');
  report.phase = name; const begin = performance.now(), record = { name, startedAt: new Date().toISOString() };
  report.preparation.push(record); save();
  try { const result = await operation(); record.completed = true; return result; }
  catch (error) { record.completed = false; record.error = clean(error); throw error; }
  finally { record.elapsedMs = performance.now() - begin; record.finishedAt = new Date().toISOString(); save(); }
}
async function until(check, label, timeoutMs = 60_000) {
  const end = Date.now() + timeoutMs; let lastError;
  while (Date.now() < end && !budgetExpired) {
    try { if (await check()) return; } catch (error) { lastError = clean(error); }
    await delay(500);
  }
  throw Error(label + ' timed out' + (lastError ? ': ' + lastError : ''));
}
const profile = {
  shared_buffers: '224MB', effective_cache_size: '384MB', max_connections: '60',
  work_mem: '2184kB', maintenance_work_mem: '32MB', jit: 'off',
  random_page_cost: '1.1', seq_page_cost: '1', default_statistics_target: '100',
  plan_cache_mode: 'auto', autovacuum_analyze_scale_factor: '0.1', autovacuum_analyze_threshold: '50'
};
const profileNames = Object.keys(profile).map(q).join(',');
const settingsSql = 'SELECT jsonb_object_agg(name,jsonb_build_object(\'value\',current_setting(name),\'setting\',setting,\'unit\',unit,\'source\',source,\'pendingRestart\',pending_restart)) FROM pg_settings WHERE name IN (' + profileNames + ');';
const roleNames = ['authenticator', 'authenticated', 'service_role'];
const roleSettingsSql = 'SELECT jsonb_agg(jsonb_build_object(\'role\',rolname,\'settings\',(SELECT coalesce(jsonb_object_agg(split_part(v,\'=\',1),substring(v from position(\'=\' in v)+1)),\'{}\'::jsonb) FROM unnest(rolconfig) v WHERE split_part(v,\'=\',1) IN (\'jit\',\'work_mem\'))) ORDER BY rolname) FROM pg_roles WHERE rolname IN (' + roleNames.map(q).join(',') + ');';
const backgroundActivitySql = [
  "SELECT jsonb_build_object('observedAt',clock_timestamp(),'postmasterStartedAt',pg_postmaster_start_time(),'walLsn',pg_current_wal_lsn()::text,",
  "'checkpointer',(SELECT to_jsonb(s) FROM pg_stat_checkpointer s),'bgwriter',(SELECT to_jsonb(s) FROM pg_stat_bgwriter s),",
  "'wal',(SELECT to_jsonb(s) FROM pg_stat_wal s),'autovacuumWorkers',(SELECT count(*) FROM pg_stat_activity WHERE backend_type='autovacuum worker'));"
].join(' ');
const fingerprintSql = [
  "SELECT encode(sha256(convert_to(jsonb_build_object(",
  "'functions',(SELECT jsonb_agg(jsonb_build_object('oid',p.oid,'metadata',to_jsonb(p),'definition',CASE WHEN p.prokind IN('f','p') THEN pg_get_functiondef(p.oid) ELSE NULL END) ORDER BY p.oid)",
  "FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN('public','ink_product','ink_product_engine','ink_product_events')),",
  "'relations',(SELECT jsonb_agg(jsonb_build_object('oid',c.oid,'name',n.nspname||'.'||c.relname,'kind',c.relkind,'acl',c.relacl,'rls',c.relrowsecurity,'forceRls',c.relforcerowsecurity) ORDER BY c.oid)",
  "FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN('public','ink_product','ink_product_engine','ink_product_events')),",
  "'constraints',(SELECT jsonb_agg(jsonb_build_object('oid',c.oid,'definition',pg_get_constraintdef(c.oid),'validated',c.convalidated) ORDER BY c.oid)",
  "FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname IN('public','ink_product','ink_product_engine','ink_product_events')),",
  "'indexes',(SELECT jsonb_agg(jsonb_build_object('oid',i.indexrelid,'definition',pg_get_indexdef(i.indexrelid),'valid',i.indisvalid,'ready',i.indisready) ORDER BY i.indexrelid)",
  "FROM pg_index i JOIN pg_class c ON c.oid=i.indrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN('public','ink_product','ink_product_engine','ink_product_events')),",
  "'policies',(SELECT jsonb_agg(to_jsonb(p) ORDER BY schemaname,tablename,policyname) FROM pg_policies p WHERE schemaname IN('public','ink_product','ink_product_engine','ink_product_events'))",
  ")::text,'UTF8')),'hex');"
].join(' ');
const sourceFiles = ['scripts/s5-pgss-profile-ci.mjs','scripts/s5-pgss-profile-seed.mjs','scripts/s5-realtime-profile-ci.mjs','scripts/s5-realtime-profile-observers.mjs',
  'components/group-items-jungle/ProductGroupItemsRoute.jsx','components/group-items-jungle/GroupItemsJungle.jsx',
  'components/group-items-jungle/S5WikiViewer.jsx','services/itemRaceRecovery.js','services/itemModeEntryService.js',
  'services/groupItemsPollingPolicy.js','supabaseClient.js',
  ...(mixedWorkload ? ['scripts/s5-mixed-profile-ci.mjs','scripts/s5-mixed-gameplay.mjs','scripts/s5-pgss-overlap-probe.mjs','scripts/s5-mixed-maintenance.mjs'] : [])];
const sourceHashes = () => Object.fromEntries(sourceFiles.map(name => [name, hash(fs.readFileSync(path.join(repoRoot, name)))]));
async function cronEvidence() {
  const installed = await sql("SELECT to_regclass('cron.job') IS NOT NULL;");
  const jobs = installed === 't' ? await json("SELECT coalesce(jsonb_agg(jsonb_build_object('name',jobname,'schedule',schedule,'active',active) ORDER BY jobname),'[]'::jsonb) FROM cron.job;") : [];
  const enabled = await json("SELECT coalesce(jsonb_agg(job ORDER BY job),'[]'::jsonb) FROM ink_product.maintenance_jobs_v1 WHERE enabled;");
  assert.deepEqual(jobs, [], 'No cron schedules allowed before setup or after child cleanup');
  assert.deepEqual(enabled, [], 'Maintenance jobs must be disabled before setup and restored after child cleanup');
  return { cronTablePresent: installed === 't', jobs, enabledMaintenanceJobs: enabled };
}
function safeContainer(info) {
  return { name: info.Name, id: info.Id, image: info.Config.Image, restartCount: info.RestartCount,
    running: info.State.Running, oomKilled: info.State.OOMKilled, exitCode: info.State.ExitCode,
    startedAt: info.State.StartedAt, finishedAt: info.State.FinishedAt, health: info.State.Health?.Status ?? null,
    limits: Object.fromEntries(['Memory','MemorySwap','NanoCpus','CpuQuota','CpuPeriod','CpusetCpus','ShmSize','PidsLimit','RestartPolicy'].map(name => [name, info.HostConfig[name]])) };
}
const cgroupFiles = ['memory.current','memory.max','memory.high','memory.peak','memory.swap.current','memory.swap.max','memory.events','memory.events.local','memory.pressure','memory.stat',
  'cpu.max','cpu.stat','cpu.pressure','pids.current','pids.max','io.stat','io.pressure'];
async function readCgroup() {
  const values = {};
  const results = await Promise.allSettled(cgroupFiles.map(async name => [name, (await fs.promises.readFile(path.join(cgroupPath, name), 'utf8')).trim()]));
  for (let i = 0; i < results.length; i++) {
    const result = results[i];
    if (result.status === 'fulfilled') values[result.value[0]] = result.value[1];
    else values[cgroupFiles[i]] = { unavailable: result.reason?.code ?? 'read_error' };
  }
  return { atMs: Date.now(), phase: report.phase, values };
}
function keyValues(text) {
  if (typeof text !== 'string') return null;
  return Object.fromEntries(text.split('\n').filter(Boolean).map(line => { const [key, value] = line.trim().split(/\s+/); return [key, Number(value)]; }));
}
async function beginCgroupCollector() {
  sampling = true;
  collectorTask = (async () => {
    while (sampling) {
      const begin = Date.now();
      try {
        const sample = await readCgroup(); report.cgroupSamples.push(sample);
        if (typeof sample.values['memory.current'] !== 'string')
          report.collectorErrors.push({ atMs: sample.atMs, phase: report.phase, error: 'DB cgroup unavailable', evidence: sample.values['memory.current'] });
      } catch (error) { report.collectorErrors.push({ atMs: Date.now(), phase: report.phase, error: clean(error) }); }
      save(); await delay(Math.max(50, 2000 - (Date.now() - begin)));
    }
  })();
}
function phaseResourceEvidence(child) {
  if (!child?.workloadEpochMs) return null;
  const start = child.workloadEpochMs;
  const complete = Boolean(child.measurementEndedAt);
  const end = complete ? Date.parse(child.measurementEndedAt) : Math.min(start + workloadMs, Date.parse(child.finishedAt) || Date.now());
  const samples = report.cgroupSamples.filter(sample => start <= sample.atMs && sample.atMs < end);
  const baseline = report.cgroupSamples.filter(sample => sample.atMs <= start).at(-1);
  const final = report.cgroupSamples.filter(sample => sample.atMs < end).at(-1), deltas = {};
  for (const file of ['memory.events','memory.events.local','cpu.stat']) {
    const before = keyValues(baseline?.values[file]), after = keyValues(final?.values[file]);
    deltas[file] = before && after ? Object.fromEntries(Object.keys(after).map(key => [key, after[key] - (before[key] ?? 0)])) : null;
  }
  return { startAtMs: start, endAtMs: end, completeObservationBoundary: complete,
    endBoundarySource: complete ? 'child measurementEndedAt' : 'earlier of planned' + (workloadMs / 1000) + 's and child finish/report inspection; partial diagnostic',
    sampleCount: samples.length, sampleIntervalMs: 2000,
    baselineAtMs: baseline?.atMs ?? null, baselineAgeMs: baseline ? start - baseline.atMs : null,
    finalAtMs: final?.atMs ?? null, finalBeforeEndMs: final ? end - final.atMs : null,
    baseline: baseline?.values ?? null, final: final?.values ?? null, counterDeltasBetweenSamples: deltas,
    maximumObservedMemoryBytes: Math.max(0, ...samples.map(sample => Number(sample.values['memory.current'])).filter(Number.isFinite)) };
}
function oomDelta(before, after) {
  const first = keyValues(before?.['memory.events']), last = keyValues(after?.['memory.events']);
  if (!first || !last || !Number.isFinite(first.oom) || !Number.isFinite(first.oom_kill) ||
    !Number.isFinite(last.oom) || !Number.isFinite(last.oom_kill)) return { available: false, detected: null, deltas: null };
  const keys = ['oom','oom_kill'];
  if (Number.isFinite(first.oom_group_kill) && Number.isFinite(last.oom_group_kill)) keys.push('oom_group_kill');
  const deltas = Object.fromEntries(keys.map(key => [key, last[key] - first[key]]));
  return { available: true, monotonic: Object.values(deltas).every(value => value >= 0),
    detected: Object.values(deltas).some(value => value > 0), deltas };
}
function validateWorkloadResources() {
  const measurement = report.measurement;
  assert.ok(measurement?.baselineAgeMs >= 0 && measurement.baselineAgeMs <= 5000, 'Recent pre-workload cgroup baseline required');
  assert.ok(measurement.finalBeforeEndMs >= 0 && measurement.finalBeforeEndMs <= 5000, 'Recent final workload cgroup sample required');
  assert.ok(measurement.sampleCount >= (mixedWorkload ? 420 : 90), 'Full workload requires expected cgroup observations');
  for (const sample of [measurement.baseline, measurement.final]) {
    for (const name of ['memory.current','memory.max','memory.swap.max','memory.events','memory.pressure','cpu.max','cpu.stat','cpu.pressure'])
      assert.equal(typeof sample?.[name], 'string', 'Required workload cgroup field unavailable: ' + name);
    assert.equal(sample['memory.max'], String(cell.memoryMiB * 1024 * 1024));
    assert.equal(sample['memory.swap.max'], '0');
    const [quota, period] = sample['cpu.max'].split(/\s+/).map(Number); assert.equal(quota / period, 2);
  }
  report.oomEvidence = {
    setupThroughPreWorkloadSample: oomDelta(report.cgroupReadback?.values, measurement.baseline),
    betweenWorkloadBoundarySamples: oomDelta(measurement.baseline, measurement.final)
  };
  for (const [scope, value] of Object.entries(report.oomEvidence)) {
    assert.equal(value.available, true, 'Required OOM counter unavailable: ' + scope);
    assert.equal(value.monotonic, true, 'OOM counter reset: ' + scope);
    assert.equal(value.detected, false, 'OOM event detected: ' + scope);
  }
}
function validateChild(child, result) {
  assert.equal(result.code, 0, 'Preserve an unsuccessful child exit'); assert.equal(result.signal, null); assert.equal(result.timedOut, false);
  assert.equal(child.status, 'completed'); assert.deepEqual(child.errors, []); assert.deepEqual(child.collectorErrors, []);
  assert.equal(child.publicCacheAnalyze?.completed, true); assert.equal(child.realRealtimeVerified, true);
  if (mixedWorkload) {
    assert.equal(child.mode, 'db77-real-client-mixed');
    assert.equal(child.workload?.mixedSeconds, 900); assert.equal(child.workload?.naturalItemsOnly, true);
    assert.equal(child.workload?.faultInjection, false);
    assert.ok(child.observedWorkloadMs >= workloadMs, 'Full15-minute mixed epoch required');
    assert.ok(child.successfulUiMoves >= 4, 'All actors must execute actual ordinary moves');
    assert.ok(child.controlledOverlap, 'Controlled overlap evidence required');
    assert.ok(child.mixedGameplay, 'Actual mixed browser evidence required');
    assert.equal(child.coverageStatus, 'required_coverage_complete');
    assert.deepEqual(child.requiredCoverageMissing, []);
    assert.equal(child.controlledOverlap.status, 'completed');
    assert.equal(child.controlledOverlap.cleanup?.completed, true);
    assert.equal(child.maintenance?.status, 'stopped_and_restored');
    assert.equal(child.maintenance?.coverage?.minuteExecutionObserved, true);
    assert.equal(child.maintenance?.coverage?.dailyGateObserved, true);
    if (child.maintenance.driver === 'pg_cron') assert.equal(child.maintenance.coverage.pgCronStartupObserved, true);
    assert.deepEqual(child.maintenance.driverErrors, []); assert.deepEqual(child.maintenance.cleanupErrors, []);
    report.mixedCoverage = child.mixedGameplay.coverage;
    report.controlledOverlapStatus = child.controlledOverlap.status;
  } else assert.equal(child.successfulUiMoves, 4);
  assert.equal(child.originalNavigationUnchanged, true); assert.equal(child.catalogUnchanged, true); assert.equal(child.schemaUnchanged, true);
  assert.equal(child.temporaryHttpProbe?.removed, true); assert.equal(child.collectorsStopped, true); assert.equal(child.childProcessesRemaining, 0);
  assert.equal(child.fixture.players, 4); assert.equal(child.fixture.linkCount, 870);
  assert.deepEqual(child.fixture.publicCache, cell.large ? { pages: 6065, snapshots: 5200, links: 924177 } : { pages: 875, snapshots: 10, links: 5220 });
  const expected = { jit: 'off', work_mem: '2184kB', shared_buffers: '224MB', effective_cache_size: '384MB', max_connections: '60',
    statement_timeout: '8s', lock_timeout: '8s', plan_cache_mode: 'auto', track_functions: 'none',
    'pg_stat_statements.track': 'top', 'pg_stat_statements.track_planning': 'off' };
  assert.equal(child.httpSettingsProbes.length, 10);
  report.httpSettingsValidation = child.httpSettingsProbes.map(probe => {
    assert.equal(probe.error, null); assert.equal(probe.observed.sessionUser, 'authenticator');
    assert.equal(probe.observed.currentUser, probe.role); assert.deepEqual(probe.observed.settings, expected);
    return { label: probe.label, role: probe.role, actor: probe.actor, pid: probe.observed.pid, settings: probe.observed.settings, passed: true };
  });
  for (const label of ['before-browser','after-observation']) {
    const probes = report.httpSettingsValidation.filter(value => value.label === label);
    assert.equal(probes.filter(value => value.role === 'authenticated').length, 4);
    assert.equal(probes.filter(value => value.role === 'service_role').length, 1);
  }
  report.httpSettingsDistinctPids = new Set(report.httpSettingsValidation.map(value => value.pid)).size;
}

// The measured reader changes only the view/function source. All other SQL is identical.
const exporterSql = 'SELECT sum(calls) as total_queries, sum(total_exec_time / 1000) as total_time_seconds FROM extensions.pg_stat_statements' +
  (cell.includeText ? '' : '(false)') + ' t1 JOIN pg_database t3 ON (t1.dbid=t3.oid)';
const benchmarkArgs = () => psqlArgs().map(value => value.startsWith('PGOPTIONS=') ?
  value.replace(/pg_stat_statements.track=(?:top|none)/, 'pg_stat_statements.track=none') + ' -c application_name=s5-pgss-profile' : value);
const benchmarkSql = async statement => docker(benchmarkArgs(), { input: statement, timeoutMs: 15_000, maxOutput: 2_000_000 });
const benchmarkJson = async statement => JSON.parse(await benchmarkSql(statement));
let pgssPrepared = false, pgssReaderStop = false, pgssChildDone = false, pgssReaderTask;

function planSummary(explain) {
  assert.equal(explain.length, 1); const document = explain[0], root = document.Plan;
  const selected = [];
  function visit(node, nodePath = 'Plan') {
    if (node['Node Type'] === 'Function Scan') selected.push({ nodePath,
      nodeType: node['Node Type'], functionName: node['Function Name'] ?? null,
      actualRows: node['Actual Rows'], actualLoops: node['Actual Loops'],
      tempReadBlocks: node['Temp Read Blocks'] ?? 0, tempWrittenBlocks: node['Temp Written Blocks'] ?? 0 });
    (node.Plans ?? []).forEach((child, index) => visit(child, nodePath + '.Plans[' + index + ']'));
  }
  visit(root);
  return { executionMs: document['Execution Time'], planningMs: document['Planning Time'],
    actualRows: root['Actual Rows'], actualLoops: root['Actual Loops'],
    rootTempReadBlocks: root['Temp Read Blocks'] ?? 0, rootTempWrittenBlocks: root['Temp Written Blocks'] ?? 0,
    functionScans: selected,
    blockCounting: 'Root is inclusive; do not add root and child or sum inclusive plan nodes.' };
}

async function measureExporter({ phase, index, scheduledAtMs = null, explain = false }) {
  const sample = { phase, index, scheduledAtMs, querySha256: hash(exporterSql), includeText: cell.includeText,
    startedAtMs: Date.now(), status: 'running' };
  sample.latenessMs = scheduledAtMs === null ? null : sample.startedAtMs - scheduledAtMs;
  sample.cgroupBefore = await readCgroup();
  const input = explain ? 'EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, VERBOSE, FORMAT JSON) ' + exporterSql + ';\n' :
    '\\timing on\n' + exporterSql + ';\n';
  const result = await command('docker', benchmarkArgs(), { input, timeoutMs: 15_000, allowFailure: true, maxOutput: 2_000_000 });
  sample.rawOutput = result.stdout; report.lastPgssSample = sample; save();
  sample.finishedAtMs = Date.now(); sample.processWallMs = sample.finishedAtMs - sample.startedAtMs;
  sample.process = { code: result.code, signal: result.signal, timedOut: result.timedOut, error: result.error, stderr: result.stderr };
  sample.cgroupAfter = await readCgroup();
  if (result.code === 0 && !result.timedOut && !result.error && !result.overflow) {
    if (explain) {
      sample.explain = JSON.parse(result.stdout); sample.summary = planSummary(sample.explain);
      assert.equal(sample.summary.actualRows, 1); assert.ok(sample.summary.functionScans.length >= 1);
      assert.ok(Number.isFinite(sample.summary.executionMs));
    } else {
      const lines = result.stdout.split('\n');
      const values = lines.find(line => /^\d+\|[\d.eE+-]+$/.test(line));
      const timing = lines.map(line => line.match(/^Time:\s+([\d.]+)\s+ms/)).find(Boolean);
      assert.ok(values && timing, 'Expected numeric aggregate and psql Unix-socket timing');
      const [calls, seconds] = values.split('|');
      sample.aggregate = { totalQueries: calls, totalTimeSeconds: Number(seconds) };
      sample.psqlRoundTripMs = Number(timing[1]);
      sample.timingScope = 'psql query round trip over container Unix socket; includes client/protocol work, not pure server execution';
    }
    sample.status = 'completed';
  } else if (!result.timedOut && result.code !== 0 && /statement timeout|57014/.test(result.stderr)) {
    sample.status = 'statement_timeout';
  } else {
    sample.status = 'collector_error';
    report.collectorErrors.push({ phase: 'pgss-' + phase, index, atMs: sample.finishedAtMs, process: sample.process });
  }
  return sample;
}

async function verifySeedEvidence(label) {
  const evidence = await pgssSeedEvidence({ sql, includeText: false });
  report[label] = evidence; save();
  for (const field of ['knownKeysRetained','exactEntryCount','callsAndRowsRemainOne','statsResetUnchanged','entryStatsSinceUnchanged'])
    assert.equal(evidence.validation?.[field], true, 'PGSS seed invariant ' + field + ' at ' + label);
  assert.equal(evidence.validation.deallocationSinceSeed, 0, 'PGSS eviction invalidates the controlled seed');
  assert.equal(evidence.settings.track, 'none', 'Evidence queries must not add themselves to PGSS');
  return evidence;
}

async function runIdleMechanism() {
  report.idleMechanism = { inputSql: exporterSql, includeText: cell.includeText, samples: [],
    scope: 'Eight EXPLAIN executions: first target call separately, then seven subsequent. Setup already touched query text; not cold cache.' };
  report.benchmarkSettings = await benchmarkJson("SELECT jsonb_build_object('work_mem',current_setting('work_mem'),'jit',current_setting('jit')," +
    "'track',current_setting('pg_stat_statements.track'),'timeout',current_setting('statement_timeout'),'database',current_database(),'socket',inet_server_addr() IS NULL);");
  assert.equal(report.benchmarkSettings.work_mem, '2184kB'); assert.equal(report.benchmarkSettings.jit, 'off');
  assert.equal(report.benchmarkSettings.track, 'none'); assert.equal(report.benchmarkSettings.timeout, '8s');
  assert.equal(report.benchmarkSettings.database, 'postgres'); assert.equal(report.benchmarkSettings.socket, true);
  report.pgssBeforeIdle = await verifySeedEvidence('pgssBeforeIdle');
  for (let index = 0; index < 8; index++) {
    assert.ok(!budgetExpired);
    const sample = await measureExporter({ phase: index === 0 ? 'first-target-call' : 'subsequent-target-call', index, explain: true });
    report.idleMechanism.samples.push(sample); save();
    assert.notEqual(sample.status, 'collector_error', 'Invalid exporter collection, preserve evidence');
  }
  report.pgssAfterIdle = await verifySeedEvidence('pgssAfterIdle');
}

async function readChildForEpoch() {
  const file = path.join(childDirectory, 'report.json');
  let consecutiveErrors = 0;
  report.childReportRead = { missingBeforeCreation: 0, transientParseErrors: 0, maxConsecutiveParseErrors: 0 };
  while (!pgssChildDone && !pgssReaderStop && !budgetExpired) {
    try {
      const child = JSON.parse(await fs.promises.readFile(file, 'utf8'));
      consecutiveErrors = 0;
      if (child.workloadEpochMs) {
        assert.ok(Number.isFinite(child.workloadEpochMs));
        assert.ok(child.workloadEpochMs >= Date.parse(report.childStartedAt) && child.workloadEpochMs <= Date.now());
        report.pgssEpochDetectedAtMs = Date.now();
        report.pgssEpochDetectionDelayMs = Date.now() - child.workloadEpochMs;
        return child.workloadEpochMs;
      }
    } catch (error) {
      if (error.code === 'ENOENT') report.childReportRead.missingBeforeCreation++;
      else if (error instanceof SyntaxError) {
        consecutiveErrors++; report.childReportRead.transientParseErrors++;
        report.childReportRead.maxConsecutiveParseErrors = Math.max(report.childReportRead.maxConsecutiveParseErrors, consecutiveErrors);
        if (consecutiveErrors > 25) throw Error('Child report remained unparsable for more than five seconds');
      } else throw error;
    }
    await delay(200);
  }
  throw Error('Child ended before an observation epoch was available');
}

async function runScheduledStatisticsReader() {
  try {
    const epoch = await readChildForEpoch();
    report.pgssWorkload = { epochAtMs: epoch, deadlineAtMs: epoch + workloadMs, periodMs: 30_000,
      phaseOffsetMs: 250, maxAcceptedLatenessMs: 2000, samples: [], skipped: [],
      cadenceScope: readerSlots + ' synthetic single-flight slots; production scrape cadence is unknown. No catch-up requests.' };
    report.pgssAtEpoch = await verifySeedEvidence('pgssAtEpoch'); save();
    for (let index = 0; index < readerSlots; index++) {
      const scheduledAtMs = epoch + 250 + 30_000 * index;
      while (Date.now() < scheduledAtMs && !pgssChildDone && !pgssReaderStop && !budgetExpired)
        await delay(Math.min(200, scheduledAtMs - Date.now()));
      if (pgssChildDone || pgssReaderStop || budgetExpired || Date.now() >= epoch + workloadMs) {
        report.pgssWorkload.skipped.push({ index, scheduledAtMs, atMs: Date.now(), reason: 'observation ended' }); continue;
      }
      if (Date.now() - scheduledAtMs > 2000) {
        report.pgssWorkload.skipped.push({ index, scheduledAtMs, atMs: Date.now(), reason: 'late slot; no catch-up' }); continue;
      }
      const sample = await measureExporter({ phase: 'four-client-workload', index, scheduledAtMs, explain: false });
      report.pgssWorkload.samples.push(sample); save();
      if (sample.status === 'collector_error') break;
    }
    report.pgssWorkload.readerDrainedAtMs = Date.now();
  } catch (error) {
    report.collectorErrors.push({ phase: 'pgss-workload-reader', atMs: Date.now(), error: clean(error) });
  } finally { save(); }
}

try {
  await stage('guards', async () => {
    report.sourceCommit = (await command('git', ['rev-parse', 'HEAD'])).stdout;
    report.sourceTree = (await command('git', ['rev-parse', 'HEAD^{tree}'])).stdout;
    report.sourcesBefore = originalSources = sourceHashes();
    report.wrapperSha256 = hash(fs.readFileSync(import.meta.filename));
    report.seedHelperSha256 = hash(fs.readFileSync(path.join(repoRoot, 'scripts/s5-pgss-profile-seed.mjs')));
    const runtime = itemRaceBrowserRuntime(false);
    assert.equal(runtime.container, container); assert.equal(runtime.env.API_URL, 'http://127.0.0.1:54321');
    report.endpointGuard = { loopbackApi: runtime.env.API_URL, credentialsSource: 'Pinned local CLI status; values not stored', noExternalDatabaseEnvironment: true };
    assert.equal(JSON.parse(await docker(['context', 'inspect', '--format', '{{json .Endpoints.docker.Host}}'])), 'unix:///var/run/docker.sock');
    const info = await inspect(container);
    assert.equal(info.Name, '/' + container); assert.equal(info.State.Health?.Status, 'healthy');
    assert.ok([EXPECTED_IMAGE, 'ghcr.io/supabase/postgres:17.6.1.158'].includes(info.Config.Image));
    const image = JSON.parse(await docker(['image', 'inspect', info.Image, '--format', '{{json .}}']));
    assert.ok(image.RepoDigests?.includes(info.Config.Image.slice(0, info.Config.Image.lastIndexOf(':')) + '@' + EXPECTED_IMAGE_ID));
    report.runtime = { image: info.Config.Image, digest: EXPECTED_IMAGE_ID, hostCpuCount: os.cpus().length, hostMemoryBytes: os.totalmem(), node: process.version };
    report.containerBefore = safeContainer(info);
    const superusers = await json("SELECT jsonb_agg(rolname ORDER BY rolname) FROM pg_roles WHERE rolsuper AND rolname IN('postgres','supabase_admin');");
    assert.ok(superusers?.length); databaseUser = superusers.includes('postgres') ? 'postgres' : 'supabase_admin';
    observerTrack = 'top';
    report.observerIdentity = await json("SELECT jsonb_build_object('sessionUser',session_user,'currentUser',current_user,'superuser',(SELECT rolsuper FROM pg_roles WHERE rolname=session_user),'track',current_setting('pg_stat_statements.track'));");
    assert.equal(report.observerIdentity.sessionUser, databaseUser); assert.equal(report.observerIdentity.currentUser, databaseUser);
    assert.equal(report.observerIdentity.superuser, true); assert.equal(report.observerIdentity.track, 'top');
    await sql("DO $guard$ BEGIN ASSERT current_setting('app.s5_resource_profile',true)='local-only'; ASSERT current_database()='postgres' AND session_user=" + q(databaseUser) + " AND inet_server_addr() IS NULL; END $guard$;");
    assert.equal(await sql('SELECT count(*) FROM ink_product.rooms;'), '0', 'Fresh DB with no rooms required');
    report.migrations = await json('SELECT jsonb_agg(version ORDER BY version) FROM supabase_migrations.schema_migrations;');
    assert.equal(report.migrations.length, 77); assert.equal(report.migrations.at(-1), '20261201094219');
    assert.equal(await sql('SHOW server_version;'), '17.6');
    report.cronBefore = await cronEvidence();
    report.schemaFingerprintBefore = originalFingerprint = await sql(fingerprintSql);
    report.navigationSha256 = await sql("SELECT encode(sha256(convert_to(pg_get_functiondef('ink_product_engine.ink_s5_navigation_state_v1(uuid,ink_product_engine.ink_members_v1,timestamp with time zone)'::regprocedure),'UTF8')),'hex');");
    assert.equal(report.navigationSha256, '5e784bfd1247b15d08bd384284f2289de968aa3a5e0d296292d6804de49d524c');
    report.settingsBefore = await json(settingsSql); report.roleSettingsBefore = await json(roleSettingsSql);
    report.postmasterStartedBefore = await sql('SELECT pg_postmaster_start_time();');
    restContainer = 'supabase_rest_' + TARGET_PROJECT_ID;
    const allowedRealtime = new Set(['supabase_realtime_' + TARGET_PROJECT_ID, 'realtime-dev.supabase_realtime_' + TARGET_PROJECT_ID]);
    const running = (await docker(['ps','--format','{{.Names}}'])).split('\n');
    assert.ok(running.includes(restContainer));
    const realtime = running.filter(name => allowedRealtime.has(name)); assert.equal(realtime.length, 1); realtimeContainer = realtime[0];
    report.serviceContainersBefore = [safeContainer(await inspect(restContainer)), safeContainer(await inspect(realtimeContainer))];
    guarded = true;
  });
  await stage('apply-common-local-profile', async () => {
    report.appliedProfile = profile;
    for (const [name, value] of Object.entries(profile)) await sql('ALTER SYSTEM SET ' + qi(name) + ' = ' + q(value) + ';');
    for (const role of roleNames) await sql('ALTER ROLE ' + qi(role) + " SET jit='off'; ALTER ROLE " + qi(role) + " SET work_mem='2184kB';");
    await docker(['restart', '-t', '10', container], { timeoutMs: 45_000 });
    await until(async () => (await inspect(container)).State.Health?.Status === 'healthy', 'Restarted local DB health');
    report.settingsAfterRestart = await json(settingsSql); report.roleSettingsAfter = await json(roleSettingsSql);
    for (const [name, value] of Object.entries(profile)) {
      assert.equal(report.settingsAfterRestart[name].value, value, 'Postmaster profile mismatch: ' + name);
      assert.equal(report.settingsAfterRestart[name].pendingRestart, false);
    }
    report.postmasterStartedAfterProfile = await sql('SELECT pg_postmaster_start_time();');
    assert.notEqual(report.postmasterStartedAfterProfile, report.postmasterStartedBefore);
    for (const name of [restContainer, realtimeContainer]) await docker(['restart', '-t', '10', name], { timeoutMs: 45_000 });
    await until(async () => {
      const services = await Promise.all([restContainer, realtimeContainer].map(inspect));
      return services.every(info => info.State.Running && (!info.State.Health || info.State.Health.Status === 'healthy'));
    }, 'Restarted REST and Realtime pool health');
    report.serviceContainersAfterReconnect = [safeContainer(await inspect(restContainer)), safeContainer(await inspect(realtimeContainer))];
  });
  await stage('apply-db-cgroup-limits', async () => {
    const bytes = cell.memoryMiB * 1024 * 1024;
    await docker(['update', '--cpus', '2', '--memory', String(bytes), '--memory-swap', String(bytes), container]);
    const info = await inspect(container); report.containerAfterLimits = safeContainer(info);
    assert.equal(info.HostConfig.Memory, bytes); assert.equal(info.HostConfig.MemorySwap, bytes); assert.equal(info.HostConfig.NanoCpus, 2_000_000_000);
    const membership = await fs.promises.readFile('/proc/' + info.State.Pid + '/cgroup', 'utf8');
    const relative = membership.split('\n').find(line => line.startsWith('0::'))?.slice(3);
    assert.ok(relative?.includes(info.Id), 'Host-visible cgroup v2 membership must identify this exact Docker container');
    cgroupPath = path.resolve('/sys/fs/cgroup', '.' + relative);
    assert.ok(cgroupPath.startsWith('/sys/fs/cgroup/'));
    report.cgroupPath = cgroupPath; report.cgroupReadback = await readCgroup();
    const initialEvents = keyValues(report.cgroupReadback.values['memory.events']);
    const initialOomKeys = ['oom','oom_kill'];
    if (Number.isFinite(initialEvents?.oom_group_kill)) initialOomKeys.push('oom_group_kill');
    report.initialOomEvidence = {
      scope: 'Absolute fresh-container counters immediately after applying cap; includes cap application and any earlier setup',
      available: initialOomKeys.every(key => Number.isFinite(initialEvents?.[key])),
      counts: initialEvents ? Object.fromEntries(initialOomKeys.map(key => [key, initialEvents[key] ?? null])) : null,
      detected: initialEvents ? initialOomKeys.some(key => initialEvents[key] > 0) : null
    };
    assert.equal(report.initialOomEvidence.available, true, 'Initial OOM counters unavailable');
    assert.equal(report.initialOomEvidence.detected, false, 'OOM during cap application or prior setup');
    assert.equal(report.cgroupReadback.values['memory.max'], String(bytes));
    assert.equal(report.cgroupReadback.values['memory.swap.max'], '0');
    const [quota, period] = report.cgroupReadback.values['cpu.max'].split(/\s+/).map(Number);
    assert.equal(quota / period, 2);
    report.ancestorLimits = [];
    for (let current = path.dirname(cgroupPath); current.startsWith('/sys/fs/cgroup'); current = path.dirname(current)) {
      const values = {};
      for (const name of ['memory.max','cpu.max']) try { values[name] = (await fs.promises.readFile(path.join(current, name), 'utf8')).trim(); } catch {}
      report.ancestorLimits.push({ path: current, values });
      if (current === '/sys/fs/cgroup') break;
    }
    await beginCgroupCollector();
  });
  report.seed = await stage('seed-background', () => seedResourceBackground({ sql, large: cell.large, onProgress: value => {
    report.seedProgress = value; report.seedEvents.push({ atMs: Date.now(), ...value }); save();
  } }));
  report.publicCacheBeforeForeground = report.seed.after;
  await stage('common-preparation-checkpoint', async () => {
    report.backgroundActivityBeforeCheckpoint = await json(backgroundActivitySql);
    await sql('CHECKPOINT;');
    report.backgroundActivityBeforeChild = await json(backgroundActivitySql);
  });
  await stage('prepare-pgss-history', async () => {
    report.pgssPreparation = await preparePgssSeed({ sql }); pgssPrepared = true;
    // Only the exact guarded disposable stack is reachable here. Never reset after seed.
    report.pgssResetAt = await sql('SELECT extensions.pg_stat_statements_reset();');
    report.pgssSeed = await seedPgssHistory({ sql, large: cell.largeText, onProgress: value => {
      report.pgssSeedProgress = value; save();
    } });
    observerTrack = 'none';
    report.pgssAfterSeed = await verifySeedEvidence('pgssAfterSeed');
  });
  await stage('idle-pgss-mechanism', runIdleMechanism);
  report.preChildCgroup = await readCgroup(); report.postmasterBeforeChild = await sql('SELECT pg_postmaster_start_time();');
  report.phase = childArtifactName + '-child'; report.childStartedAt = new Date().toISOString(); save();
  const childArgs = [mixedWorkload ? 'scripts/s5-mixed-profile-ci.mjs' : 'scripts/s5-realtime-profile-ci.mjs', '--local-only', '--analyze-public-cache'];
  if (mixedWorkload) childArgs.push('--include-pgss-text=' + cell.includeText);
  const childPromise = command(process.execPath, childArgs, { timeoutMs: mixedWorkload ? 1_500_000 : 620_000, allowFailure: true, detached: true })
    .finally(() => { pgssChildDone = true; });
  pgssReaderTask = runScheduledStatisticsReader();
  const result = await childPromise;
  pgssReaderStop = true; await pgssReaderTask;
  report.childFinishedAt = new Date().toISOString(); report.childProcess = { ...result, stdout: clean(result.stdout) };
  if (fs.existsSync(path.join(childDirectory, 'report.json'))) {
    const bytes = fs.readFileSync(path.join(childDirectory, 'report.json'));
    report.childReportSha256 = hash(bytes); childReport = JSON.parse(bytes);
    report.childStatus = childReport.status; report.measurement = phaseResourceEvidence(childReport);
    if (mixedWorkload) {
      report.mixedCoverage = childReport.mixedCoverage ?? null;
      report.coverageStatus = childReport.coverageStatus ?? 'not_reached';
      report.requiredCoverageMissing = childReport.requiredCoverageMissing ?? null;
      report.controlledOverlapStatus = childReport.controlledOverlap?.status ?? 'not_reached';
      report.maintenanceDriver = childReport.maintenance?.driver ?? null;
    }
  }
  assert.ok(childReport, 'Child report missing; retain process/seed/cgroup failure evidence');
  report.phase = 'post-child-evidence';
  report.pgssAfterChild = await verifySeedEvidence('pgssAfterChild');
  validateChild(childReport, result);
  assert.equal(report.pgssWorkload?.samples.length,readerSlots,'All planned collector slots required for the completed comparison');
  assert.deepEqual(report.pgssWorkload.skipped,[]);
  assert.ok(report.pgssWorkload.samples.every(value=>value.status!=='collector_error'));
  validateWorkloadResources();
  assert.deepEqual(report.collectorErrors, []); report.status = 'completed';
} catch (error) {
  report.failurePhase = report.phase;
  report.status = budgetExpired ? 'budget_exceeded' : 'diagnostic_failed'; report.errors.push(clean(error)); process.exitCode = 1;
} finally {
  report.phase = 'cleanup'; save(); sampling = false; pgssReaderStop = true;
  if (pgssReaderTask) await pgssReaderTask.catch(error => report.collectorErrors.push({phase:'pgss-drain',error:clean(error)}));
  if (collectorTask) await collectorTask.catch(error => report.collectorErrors.push({ phase: 'cleanup', error: clean(error) }));
  if (childReport) report.measurement = phaseResourceEvidence(childReport);
  report.sourcesAfter = sourceHashes(); report.sourcesUnchanged = JSON.stringify(report.sourcesAfter) === JSON.stringify(originalSources);
  if (guarded) {
    try {
      if (pgssPrepared) { report.pgssCleanup = await dropPgssSeed({ sql }); pgssPrepared = false; }
      report.containerAfterWorkload = safeContainer(await inspect(container));
      if (cgroupPath) report.cgroupAfterWorkload = await readCgroup();
      report.postmasterAfterChild = await sql('SELECT pg_postmaster_start_time();');
      report.backgroundActivityAfterChild = await json(backgroundActivitySql);
      report.postmasterUnchangedDuringChild = report.postmasterAfterChild === report.postmasterBeforeChild;
      report.publicCacheAfter = await publicCacheEvidence({ sql }); report.cronAfter = await cronEvidence();
      report.schemaFingerprintAfter = await sql(fingerprintSql); report.schemaUnchanged = report.schemaFingerprintAfter === originalFingerprint;
      assert.equal(report.schemaUnchanged, true); assert.equal(report.sourcesUnchanged, true);
      if (childReport) {
        assert.equal(report.postmasterUnchangedDuringChild, true, 'DB restarted/recovered during the child');
        assert.equal(report.containerAfterWorkload.oomKilled, false, 'DB container was OOM killed');
        assert.equal(report.containerAfterWorkload.restartCount, report.containerAfterLimits.restartCount);
      }
    } catch (error) {
      report.failurePhase ??= 'final-evidence'; report.errors.push('Final evidence: ' + clean(error)); report.status = 'final_evidence_failed'; process.exitCode = 1;
    }
    if (cgroupPath) {
      try {
        report.cgroupBeforeRemoval = await readCgroup();
        report.oomEvidence ??= {};
        report.oomEvidence.completeCappedRun = oomDelta(report.cgroupReadback?.values, report.cgroupBeforeRemoval.values);
        if (report.measurement) {
          report.oomEvidence.setupThroughPreWorkloadSample ??= oomDelta(report.cgroupReadback?.values, report.measurement.baseline);
          report.oomEvidence.betweenWorkloadBoundarySamples ??= oomDelta(report.measurement.baseline, report.measurement.final);
          report.oomEvidence.afterFinalWorkloadSample = oomDelta(report.measurement.final, report.cgroupBeforeRemoval.values);
        } else {
          report.oomEvidence.preparationOrStartupOnly = report.oomEvidence.completeCappedRun;
        }
        const complete = report.oomEvidence.completeCappedRun;
        report.oomClassification = report.initialOomEvidence?.detected ? 'cap-application-or-prior-setup-oom' : complete.available ?
          (!complete.monotonic ? 'counter-reset' : complete.detected ? (!childReport?.workloadEpochMs ? 'preparation-or-startup-oom' :
            report.oomEvidence.betweenWorkloadBoundarySamples?.detected ? 'workload-oom' :
            report.oomEvidence.setupThroughPreWorkloadSample?.detected ? 'pre-workload-oom' : 'after-final-workload-sample-oom') : 'no-oom-in-collected-counters') :
          'counter-unavailable';
        assert.equal(complete.available, true, 'Complete-run OOM evidence unavailable');
        assert.equal(complete.monotonic, true, 'Complete-run OOM counters reset');
        assert.equal(complete.detected, false, 'OOM occurred during ' + report.oomClassification);
      } catch (error) {
        report.failurePhase ??= 'resource-evidence'; report.errors.push('Resource evidence: ' + clean(error));
        report.status = 'resource_evidence_failed'; process.exitCode = 1;
      }
    }
  }
  try {
    if (fs.existsSync(childDirectory)) fs.cpSync(childDirectory, path.join(directory, childArtifactName), { recursive: true, errorOnExist: true, force: false });
    report.childArtifactCopied = fs.existsSync(path.join(directory, childArtifactName, 'report.json'));
  } catch (error) { report.errors.push('Child artifact: ' + clean(error)); report.status = 'artifact_copy_failed'; process.exitCode = 1; }
  for (const child of children) terminate(child, 'SIGTERM');
  if (guarded) {
    try {
      const cleanup = await command(resolveCli(), ['stop', '--no-backup'], { timeoutMs: 90_000, allowFailure: true });
      report.stackCleanup = { code: cleanup.code, signal: cleanup.signal, timedOut: cleanup.timedOut, error: cleanup.error, stderr: cleanup.stderr };
      const remaining = (await docker(['ps','-a','--format','{{.Names}}'])).split('\n').filter(name => name.endsWith('_' + TARGET_PROJECT_ID));
      report.stackCleanup.remainingContainers = remaining;
      assert.equal(cleanup.code, 0); assert.deepEqual(remaining, []); report.stackCleanup.completed = true;
    } catch (error) { report.errors.push('Local stack cleanup: ' + clean(error)); report.status = 'cleanup_failed'; process.exitCode = 1; }
  }
  if (report.errors.length || report.collectorErrors.length || budgetExpired) {
    if (report.status === 'completed') report.status = 'completed_with_diagnostic_errors';
    process.exitCode = 1;
  }
  clearTimeout(budget); report.finishedAt = new Date().toISOString(); report.elapsedMs = performance.now() - started; save();
  console.log(JSON.stringify({ status: report.status, cell: cellName, childStatus: report.childStatus ?? null,
    errors: report.errors, collectorErrors: report.collectorErrors.length, elapsedMs: Math.round(report.elapsedMs), artifact: artifactDirectory + '/report.json' }));
}
