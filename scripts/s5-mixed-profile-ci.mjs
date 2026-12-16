// Diagnostic only: exact DB77/78 in a fresh, pinned, disposable GitHub Actions stack.
// No hosted endpoint, DB/container/workdir override or migration.
// Real product routes and unproxied local Realtime; pinned migration history; no production endpoints.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { createClient } from "@supabase/supabase-js";
import { chromium } from "@playwright/test";
import { createObserver } from "./s5-realtime-profile-observers.mjs";
import { attachMixedObserver, runMixedGameplay, MIXED_DURATION_MS } from "./s5-mixed-gameplay.mjs";
import { runPgssOverlapProbe } from "./s5-pgss-overlap-probe.mjs";
import { prepareMixedMaintenance } from "./s5-mixed-maintenance.mjs";
import { parse, serialize } from "parse5";
import { buildSearchDocument } from "../supabase/functions/duel-search/document.mjs";
import { readLinkSections } from "../supabase/functions/duel-search-v4/sections.mjs";
import { EXPECTED_IMAGE, EXPECTED_IMAGE_ID, repoRoot } from "./supabase-runtime-common.mjs";
import { itemRaceBrowserRuntime } from "./item-race-review-runtime.mjs";

const args = process.argv.slice(2);
assert.equal(args.length, 3);
const integrated=process.env.S5_INTEGRATED==='1';
const cell = args[1]?.match(/^--load=([ABCDEJK])$/)?.[1];
if(cell){
  assert.equal(args[0],'--local-only');
  assert.ok(['--db=77','--db=78'].includes(args[2]));
  assert.equal(process.env.GITHUB_REF,'refs/heads/investigate/s5-db78-load-20261211');
  assert.equal(process.env.GITHUB_REPOSITORY,'Yu-HsH/wiki');
}else{
assert.deepEqual(args.slice(0, 2), ["--local-only", "--analyze-public-cache"]);
assert.ok(["--include-pgss-text=true", "--include-pgss-text=false"].includes(args[2]));
}
const dbLevel = cell ? Number(args[2].slice(-2)) : 77;
const topology=process.env.S5_TOPOLOGY||'';
const dualRoomsMode=process.env.S5_DUAL_ROOMS==='1';
const releasePackageManifest=process.env.S5_RELEASE_PACKAGE_MANIFEST||'';
if(releasePackageManifest){
  assert.equal(releasePackageManifest,'server-proposals/s5-memory-latency-release-20261216/manifest.json');
  assert.equal(process.env.S5_DUAL_CONTROLLED,'1');assert.ok(dualRoomsMode);
  assert.equal(process.env.S5_DUAL_ARM,'readonly_sql');assert.equal(process.env.S5_FORCED_FRAME,'1');
}
assert.ok(!process.env.S5_DUAL_CONTROLLED||releasePackageManifest,'Controlled data requires the verified release package');
assert.ok(!process.env.S5_DUAL_ROOMS||dualRoomsMode,'S5_DUAL_ROOMS must be 1 when present');
if(dualRoomsMode){
  assert.deepEqual(args,['--local-only','--load=C','--db=78']);
  assert.deepEqual([process.env.GITHUB_ACTIONS,process.env.GITHUB_EVENT_NAME,process.env.GITHUB_REPOSITORY,
    process.env.GITHUB_REF,process.env.S5_INTEGRATED,process.env.LOAD_CELL,process.env.LOAD_DB],
    ['true','push','Yu-HsH/wiki','refs/heads/investigate/s5-db78-load-20261211','1','C','78']);
  assert.ok(['8x2','4x4'].includes(topology));
  assert.ok(['4','6'].includes(process.env.S5_REST_POOL));
  assert.ok(['60','1200'].includes(process.env.S5_DUAL_SECONDS||'1200'));
  assert.equal(process.env.S5_DISPATCH_CORE,'1');
  const readonly=process.env.S5_ROULETTE_READONLY==='1',sharedSql=process.env.S5_SHARED_SQL==='1';
  assert.ok(!process.env.S5_ROULETTE_READONLY||readonly);
  assert.ok(!process.env.S5_SHARED_SQL||(sharedSql&&readonly));
  const targetedLink=process.env.S5_TARGETED_LINK==='1';
  assert.ok(!process.env.S5_TARGETED_LINK||(targetedLink&&sharedSql&&readonly));
  assert.ok(['shared',...(readonly?['readonly']:[]),...(sharedSql?['shared_sql','readonly_sql']:[]),...(targetedLink?['readonly_sql_link']:[])].includes(process.env.S5_DUAL_ARM));
  for(const name of ['S5_WAIT_ROOMS','S5_ROOMS_HTTP','S5_ROULETTE_ROOMS','S5_PAIRED_INK','S5_ROOM_REUSE',
    'S5_ROULETTE_LIGHT','S5_PATH_MEMORY','S5_DEADLINE_FIRST'])assert.ok(!process.env[name],name+' is incompatible with dual rooms');
}else assert.ok(!process.env.S5_DUAL_ARM&&!process.env.S5_DUAL_SECONDS,'Dual arm/duration requires S5_DUAL_ROOMS=1');
if(topology){
  assert.ok(cell==='C' && integrated && dbLevel===78 && process.env.GITHUB_EVENT_NAME==='push');
  assert.ok(['8x1','4x2','8x2','4x4'].includes(topology));
  assert.ok(['4','6','10'].includes(process.env.S5_REST_POOL));
}
const players=topology?Number(topology[0]):(({A:4,B:6,C:8,D:8,E:4,J:8,K:8})[cell] ?? 4);
const roomCount=topology?Number(topology[2]):cell==='E'?2:1;
const clientCount = roomCount*players;
const shortFollowup=integrated && process.env.S5_CONFIRM==='1' && ['A','B','D'].includes(cell);
const durationMs = cell==='C'?1200000:shortFollowup||['J','K'].includes(cell)?300000:MIXED_DURATION_MS;
const includePgssText = args[2] === "--include-pgss-text=true";
const analyzePublicCache = true;
assert.equal(process.env.CI, "true");
assert.equal(process.env.GITHUB_ACTIONS, "true");
assert.ok(process.env.RUNNER_TEMP, "Disposable Actions runner required");
assert.ok(!process.env.DOCKER_HOST || process.env.DOCKER_HOST === "unix:///var/run/docker.sock");
assert.ok(!process.env.DOCKER_CONTEXT || process.env.DOCKER_CONTEXT === "default");
const runtime = itemRaceBrowserRuntime(false);
const container = "supabase_db_wiki-packet13-r2-clean158";
assert.equal(runtime.container, container);
assert.equal(runtime.env.API_URL, "http://127.0.0.1:54321");
const artifactDirectory = cell ? "test-results/s5-load-browser" : "test-results/s5-latency-profile-mixed";
const directory = path.join(repoRoot, artifactDirectory);
fs.mkdirSync(directory, { recursive: true });
const q = value => "'" + String(value).replaceAll("'", "''") + "'";
const ident = value => '"' + String(value).replaceAll('"', '""') + '"';
const hash = value => createHash("sha256").update(value).digest("hex");
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const started = performance.now();
const report = {
  version: 1, mode: "db77-real-client-mixed", status: "running", startedAt: new Date().toISOString(),
  sourceCommit: spawnSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, encoding: "utf8" }).stdout.trim(),
  sourceTree: spawnSync("git", ["rev-parse", "HEAD^{tree}"], { cwd: repoRoot, encoding: "utf8" }).stdout.trim(),
  workload: { clients: 4, mixedSeconds: 900, normalMoveIntervalMs: 8000, itemAttemptIntervalMs: 14000,
    kionIntervalMs: 30000, naturalItemsOnly: true, faultInjection: false, includePgssText },
  phaseBoundaries: [],
  limitations: [
    "The exact current branch is built as production assets. It includes the previously reviewed document-link traversal optimization; reader/transport source hashes are recorded. This is not the unmodified deployed frontend.",
    "REST RPC and local Supabase Realtime WebSockets are not mocked or proxied. Only external Wikipedia/Edge wiki HTML and remote font stylesheets are fixture responses. Trusted document preparation calls the real local public service-role RPC.",
    "Lobby creation/join/candidate/ready use real public RPCs before browser attachment. Four actual product routes subscribe before the host clicks the real start button. Startup and the controlled collector/STATE overlap experiment are retained separately from the 900-second mixed window.",
    "HTTP/WebSocket observers attach before navigation. Resource/DOM collectors start only after all waiting routes and recipient-scoped subscriptions are ready, before the host starts the match; initial route navigation is outside their sample scope.",
    "Four actual clients alternate ordinary non-goal links, use naturally drawn eligible items and send Kion through the UI. Undo uses already observed ordinary movement; forced navigation is limited by a read-only proof over the actual cached page closure and prepared HTML. Full or reactive inventories can still leave real coverage gaps. No grant mutation, reroll, clock rewrite, network outage or manual recovery is introduced.",
    "Natural item draws can differ between comparison cells. Per-minute accepted commands and DB consumption events show the actual item workload; one accepted item does not establish continuous item activity across 15 minutes.",
    "The phase 4 and 5 fixture policies follow scripts/item-mode-launch.psql. Original maintenance entry points run under the helper's recorded local scheduler; hosted job launch and scheduling resource costs are not reproduced unless the evidence explicitly records pg_cron.",
    "Passive HTTP pending counts show on-wire singleflight behavior only. Internal refresh attempts or the reader closure's queued/coalesced counts are not exposed and are not inferred as exact counts.",
    "Async database/container/browser collectors add overhead. Resource samples and waits are observations, not a production-sized workload or hosted-plan benchmark. Short waits may fall between samples.",
    "The temporary HTTP settings RPC samples observed pool backends. Its PID is not assumed to be the backend serving a particular game RPC. Direct PGOPTIONS do not establish HTTP effective settings.",
    "No production-sized background public wiki cache is seeded. The actual row counts and container CPU/RAM limits are recorded. Resource settings are not changed by this script."
  ], setupCalls: [], httpSettingsProbes: [], wikiFixtures: [], actions: [], browserSamples: [],
  databaseSamples: [], containerSamples: [], errors: [], collectorErrors: []
};
if(cell){
  report.mode='isolated-browser-load';
  report.workload={cell,dbLevel,...(topology?{topology,terminalCandidate:true,mobileClients:clientCount/8,kionPerRoomSeconds:30}:{}),players,rooms:roomCount,clients:clientCount,durationMs,heavy:['D','J','K'].includes(cell),
    naturalItemsOnly:true,integrated,frontend:(cell==='K'||(integrated&&cell!=='J'))?'PR90-link-memo-8972506':'e16028f4fdf6ab328bd10c7b0c5484f618330054'};
  report.limitations=[report.limitations[1],report.limitations[3],...report.limitations.slice(6),
    integrated?'State and trap changes on DB78. J uses the main frontend. All other cells use PR90.':'K uses the PR90 link memoization. All other cases use the exact main frontend fixture. Vite uses local review flags and local endpoints.',
    'Synthetic accounts, 870 links per document, actual UI after lobby setup, natural items. No synthetic exporter or overlap phase. Browser contexts share one runner.',
    'The timed observation starts once all players can act. An actual 20-minute session can expire during the last seconds of C.'];
}
if(releasePackageManifest){
  report.mode='packaged-controlled-multiroom-http-realtime';
  Object.assign(report.workload,{naturalItemsOnly:false,controlledFixture:true,
    frontend:'Production JavaScript authority reader over actual HTTP and Realtime; no browser UI measurement'});
  report.limitations=[
    'Controlled fixture mode was explicitly selected. Actual authenticated HTTP and Realtime use the production authority reader; there is no browser, DOM, paint or external-Wikipedia latency claim.',
    'Only once-assigned naturally issued synthetic grants may be used for the fixed normal ink/parry/correction scenario. The supply cadence, session deadline, RNG functions and game rules remain unchanged.',
    'This report cannot qualify natural enhanced-roulette mixed traffic. Detailed controlled work, grant-ledger checks and terminal evidence are populated only if setup and execution complete.'
  ];
}
const save = () => fs.writeFileSync(path.join(directory, "report.json"), JSON.stringify(report, null, cell?0:2) + "\n");
const cleanError = error => String(error?.message ?? error).replace(/\beyJ[\w-]*\.[\w-]+\.[\w-]+\b/g, "[JWT]").replace(/https?:\/\/[^\s"'<>]+/g, "[URL]").replace(/\bBearer\s+\S+/gi,"Bearer [REDACTED]").slice(-2500);
const activeConnections = new Set();
const watchdog = setTimeout(() => {
  report.status = "diagnostic_budget_exceeded"; report.errors.push("1450-second script budget exhausted"); save();
  for (const connection of activeConnections) connection.child.kill("SIGTERM");
  process.exit(124);
}, 1450_000);

function docker(args, input, timeout = 15_000) {
  const result = spawnSync("docker", args, { cwd: repoRoot, input, encoding: "utf8", timeout, maxBuffer: 24 * 1024 * 1024 });
  if (result.error || result.status !== 0) throw Error("LOCAL Docker/SQL: " + cleanError(result.error ?? result.stderr));
  return result.stdout.trim();
}
assert.equal(JSON.parse(docker(["context", "inspect", "--format", "{{json .Endpoints.docker.Host}}"])), "unix:///var/run/docker.sock");
const info = JSON.parse(docker(["inspect", container, "--format", "{{json .}}"]));
assert.equal(info.Name, "/" + container);
assert.ok([EXPECTED_IMAGE, "ghcr.io/supabase/postgres:17.6.1.158"].includes(info.Config.Image));
assert.equal(info.State.Health?.Status, "healthy");
const image = JSON.parse(docker(["image", "inspect", info.Image, "--format", "{{json .}}"]));
assert.ok(image.RepoDigests?.includes(info.Config.Image.slice(0, info.Config.Image.lastIndexOf(":")) + "@" + EXPECTED_IMAGE_ID));
report.runtime = { image: info.Config.Image, digest: EXPECTED_IMAGE_ID, imageId: info.Image,
  cpuCount: os.cpus().length, hostMemoryBytes: os.totalmem(), platform: process.platform, node: process.version };
let assertInstalledReleasePackage,releaseManifest;
if(releasePackageManifest){
  const packageTools=await import('./s5-release-package.mjs');
  ({assertInstalledReleasePackage}=packageTools);releaseManifest=packageTools.loadReleasePackage().manifest;
  report.releasePackage=assertInstalledReleasePackage(container);
  assert.equal(report.releasePackage.state,'installed');assert.equal(report.releasePackage.metadataVerified,true);
  assert.equal(report.releasePackage.verifiedFunctionCount,16);
  assert.equal(report.releasePackage.migrationCount,79);assert.equal(report.releasePackage.lastMigration,'20261216124839');
}

let databaseUser = "postgres";
const psqlArgs = () => ["exec", "-i", "--user", "postgres", "--env",
  "PGOPTIONS=-c app.s5_latency_profile=local-only -c plpgsql.check_asserts=on -c statement_timeout=8s -c idle_in_transaction_session_timeout=15s -c work_mem=2184kB -c jit=off",
  container, "psql", "-Xw", "-h", "/var/run/postgresql", "-p", "5432", "-U", databaseUser, "-d", "postgres",
  "-v", "ON_ERROR_STOP=1", "-qAt", "-f", "-"];
const sql = statement => docker(psqlArgs(), statement);
const json = statement => JSON.parse(sql(statement));
const superusers = json("SELECT jsonb_agg(rolname ORDER BY rolname) FROM pg_roles WHERE rolsuper AND rolname IN ('postgres','supabase_admin');");
assert.ok(superusers?.length, "Known local superuser required for disposable profiling settings");
databaseUser = superusers.includes("postgres") ? "postgres" : "supabase_admin";
sql(`DO $guard$ BEGIN
  ASSERT current_setting('app.s5_latency_profile',true)='local-only';
  ASSERT current_database()='postgres' AND session_user=${q(databaseUser)} AND inet_server_addr() IS NULL;
END $guard$;`);
assert.equal(sql("SELECT count(*) FROM ink_product.rooms;"), "0", "Fresh dedicated DB required");
report.migrations = json("SELECT jsonb_agg(version ORDER BY version) FROM supabase_migrations.schema_migrations;");
assert.equal(report.migrations.length, report.releasePackage?.migrationCount??dbLevel);
assert.equal(report.migrations.at(-1), report.releasePackage?.lastMigration??(dbLevel===77?"20261201094219":"20261210160548"));
assert.equal(sql("SELECT to_regprocedure('ink_product.touch_match_presence_v1(uuid,uuid,bigint)') IS NOT NULL;"), "t");
report.settings = json(`SELECT jsonb_object_agg(name,jsonb_build_object('setting',setting,'unit',unit,'source',source))
  FROM pg_settings WHERE name IN ('server_version','shared_buffers','effective_cache_size','work_mem','jit','max_connections',
    'statement_timeout','track_functions','pg_stat_statements.track','pg_stat_statements.track_planning','plan_cache_mode');`);
assert.equal(report.settings.server_version.setting, "17.6");
report.roleSettings = json("SELECT coalesce(jsonb_agg(jsonb_build_object('role',rolname,'settings',rolconfig)),'[]'::jsonb) FROM pg_roles WHERE rolname IN('authenticated','authenticator','ink_product_owner');");
report.functionDefinitions = json(`SELECT jsonb_agg(jsonb_build_object('name',n.nspname||'.'||p.proname,
  'args',pg_get_function_identity_arguments(p.oid),'md5',md5(pg_get_functiondef(p.oid))) ORDER BY n.nspname,p.proname)
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE p.prokind='f' AND
  ((n.nspname='public' AND p.proname IN('get_group_items_product_state_v1','get_group_items_product_state_before_followup',
    'get_group_items_product_room_v1','act_group_items_product_v1')) OR (n.nspname='ink_product' AND p.proname IN
    ('read_match_state_v1','read_match_state_v1_grant','touch_match_presence_v1','advance_due_room_v1','has_due_v2','checkpoint_v1')));`);
const statsSchema = sql("SELECT n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE e.extname='pg_stat_statements';");
assert.ok(statsSchema, "pg_stat_statements extension required");

class Connection {
  constructor(name) {
    this.name = name; this.stderr = ""; this.closed = false; activeConnections.add(this);
    this.child = spawn("docker", psqlArgs(), { cwd: repoRoot, stdio: ["pipe", "pipe", "pipe"] });
    this.child.stderr.on("data", chunk => { this.stderr = (this.stderr + chunk).slice(-3000); });
    createInterface({ input: this.child.stdout }).on("line", line => {
      if (!this.pending) return;
      if (line.trim() !== this.pending.marker) { if (line.trim()) this.pending.lines.push(line.trim()); return; }
      const pending = this.pending; this.pending = null; clearTimeout(pending.timer); pending.resolve(pending.lines.join("\n"));
    });
    this.done = new Promise(resolve => {
      this.child.on("error", error => this.fail(error));
      this.child.on("close", code => { this.closed = true; activeConnections.delete(this);
        this.fail(Error(`${name}: psql exit ${code}: ${cleanError(this.stderr)}`)); resolve(); });
    });
    this.child.stdin.on("error", error => this.fail(error));
  }
  fail(error) { if (this.pending) { clearTimeout(this.pending.timer); this.pending.reject(error); this.pending = null; } }
  exec(statement, timeout = 12_000) {
    assert.ok(!this.closed && !this.pending, this.name + " must be idle");
    return new Promise((resolve, reject) => {
      const marker = "latency_" + randomUUID().replaceAll("-", "");
      const timer = setTimeout(() => { this.fail(Error(this.name + " SQL marker timeout")); this.child.kill("SIGTERM"); }, timeout);
      this.pending = { marker, timer, lines: [], resolve, reject };
      this.child.stdin.write(statement + "\n\\echo " + marker + "\n");
    });
  }
  async close() { if (!this.closed) this.child.stdin.end("ROLLBACK;\n\\q\n"); await this.done; }
}


const admin = createClient(runtime.env.API_URL, runtime.env.SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const token = randomUUID().replaceAll('-', '').slice(0, 10);
const stateName = 'get_group_items_product_state_v1';
const roomName = 'get_group_items_product_room_v1';
const probeName = 's5_ci_runtime_settings_v1';
const probeSignature = 'public.' + probeName + '()';
const previewPort = 5187, previewUrl = 'http://127.0.0.1:' + previewPort;
const contexts = [], observers = [], mixedObservers = [], processes = new Set();
let browser, preview, buildDirectory, probeOwnedHash, fixtureState, workloadEpochMs, maintenance, currentPhase = 'setup';
function setPhase(phase) { currentPhase = phase; report.phaseBoundaries.push({ phase, atEpochMs: Date.now(), at: new Date().toISOString() }); }
let collectorsStopped = false, collectorTasks = [], databaseObserver;

function command(commandName, args, { input, timeout = 15_000, env = process.env, maxOutput = 2_000_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(commandName, args, { cwd: repoRoot, env,
      stdio: [input === undefined ? 'ignore' : 'pipe','pipe','pipe'] });
    processes.add(child); let output = '', stderr = '', settled = false;
    const finish = (error, value) => { if (settled) return; settled = true; clearTimeout(timer); error ? reject(error) : resolve(value); };
    const timer = setTimeout(() => { child.kill('SIGTERM'); finish(Error(commandName + ' diagnostic command timeout')); }, timeout);
    child.stdout.on('data', chunk => { output += chunk; if (output.length > maxOutput) { child.kill('SIGTERM'); finish(Error(commandName + ' output limit')); } });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-6000); });
    child.on('error', error => finish(Error(cleanError(error))));
    child.on('close', code => { processes.delete(child); finish(code === 0 ? null : Error(commandName + ': ' + code + ': ' + cleanError(stderr)), output.trim()); });
    if(child.stdin){child.stdin.on('error', error => finish(Error(cleanError(error))));child.stdin.end(input);}
  });
}
const sqlAsync = statement => command('docker', psqlArgs(), { input: statement });
const jsonAsync = async statement => JSON.parse(await sqlAsync(statement));
const functionHash = signature => sql(`SELECT encode(sha256(convert_to(pg_get_functiondef(${q(signature)}::regprocedure),'UTF8')),'hex');`);
const navigationSignature = 'ink_product_engine.ink_s5_navigation_state_v1(uuid,ink_product_engine.ink_members_v1,timestamp with time zone)';
report.originalNavigationSha256 = functionHash(navigationSignature);
assert.equal(report.originalNavigationSha256, '5e784bfd1247b15d08bd384284f2289de968aa3a5e0d296292d6804de49d524c');
report.frontendFiles = Object.fromEntries([
  'components/group-items-jungle/ProductGroupItemsRoute.jsx','components/group-items-jungle/GroupItemsJungle.jsx',
  'components/group-items-jungle/S5WikiViewer.jsx','services/itemRaceRecovery.js','services/itemModeEntryService.js',
  'services/groupItemsPollingPolicy.js','supabaseClient.js',
  'components/group-items-jungle/S5KionDock.jsx','components/group-items-jungle/S5KionDockView.jsx',
  'components/group-items-playtest/PlaytestItemsHud.jsx','components/wiki-race/race/itemRaceGuidance.js'
].map(name => [name, hash(fs.readFileSync(path.join(repoRoot, name)))]));
report.runtime.databaseContainerLimits = Object.fromEntries(['Memory','MemorySwap','NanoCpus','CpuQuota','CpuPeriod','CpusetCpus','PidsLimit']
  .map(name => [name, info.HostConfig[name]]));
assert.equal(info.HostConfig.Memory, 512 * 1024 * 1024);
assert.equal(info.HostConfig.MemorySwap, info.HostConfig.Memory, 'No container swap allowance');
assert.equal(info.HostConfig.NanoCpus, 2_000_000_000, 'Fixed two-CPU DB container');
report.diagnosticFiles = Object.fromEntries(['scripts/s5-mixed-profile-ci.mjs','scripts/s5-mixed-gameplay.mjs',
  'scripts/s5-pgss-overlap-probe.mjs','scripts/s5-mixed-maintenance.mjs'].map(name => [name, hash(fs.readFileSync(path.join(repoRoot, name)))]));
const restContainer = 'supabase_rest_wiki-packet13-r2-clean158';
const allowedRealtimeNames = new Set(['supabase_realtime_wiki-packet13-r2-clean158', 'realtime-dev.supabase_realtime_wiki-packet13-r2-clean158']);
const realtimeNames = docker(['ps','--format','{{.Names}}']).split('\n').filter(name => allowedRealtimeNames.has(name));
assert.equal(realtimeNames.length,1,'Exactly one running Realtime container from the guarded local project is required');
const realtimeContainer = realtimeNames[0];
const restInfo = JSON.parse(docker(['inspect',restContainer,'--format','{{json .}}']));
const realtimeInfo = JSON.parse(docker(['inspect',realtimeContainer,'--format','{{json .}}']));
assert.equal(restInfo.Name,'/'+restContainer); assert.equal(realtimeInfo.Name,'/'+realtimeContainer);
assert.equal(restInfo.State.Running,true); assert.equal(realtimeInfo.State.Running,true);
const safeConfig = (environment, allowed) => (environment??[]).filter(value => allowed.has(value.split('=',1)[0]));
report.runtime.restPoolConfig = safeConfig(restInfo.Config.Env,new Set([
  'PGRST_DB_POOL','PGRST_DB_POOL_ACQUISITION_TIMEOUT','PGRST_DB_POOL_MAX_IDLETIME','PGRST_DB_POOL_MAX_LIFETIME',
  'PGRST_DB_POOL_AUTOMATIC_RECOVERY','PGRST_DB_CONFIG','PGRST_DB_SCHEMAS','PGRST_LOG_LEVEL'
]));
const restAddress=Object.values(restInfo.NetworkSettings.Networks)[0]?.IPAddress;
const poolTrial=integrated && cell==='C' && !!process.env.S5_REST_POOL;
if(poolTrial){
  assert.ok(/^([0-9]{1,3}\.){3}[0-9]{1,3}$/.test(restAddress));
  assert.ok(report.runtime.restPoolConfig.includes('PGRST_DB_POOL='+process.env.S5_REST_POOL));
  report.runtime.pool=Number(process.env.S5_REST_POOL);
}
report.runtime.realtimePoolConfig = safeConfig(realtimeInfo.Config.Env,new Set([
  'DB_POOL_SIZE','DB_QUEUE_TARGET','DB_QUEUE_INTERVAL','DB_TIMEOUT','MAX_CONNECTIONS'
]));
report.runtime.serviceContainers = [restInfo,realtimeInfo].map(value=>({name:value.Name.slice(1),image:value.Config.Image,
  startedAt:value.State.StartedAt,restartCount:value.RestartCount,health:value.State.Health?.Status??null}));

const relevantCatalogSql = `SELECT jsonb_build_object(
  'triggers',(SELECT coalesce(jsonb_agg(jsonb_build_object('schema',n.nspname,'table',c.relname,'name',t.tgname,
    'enabled',t.tgenabled,'definition',pg_get_triggerdef(t.oid)) ORDER BY n.nspname,c.relname,t.tgname),'[]'::jsonb)
    FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE NOT t.tgisinternal AND n.nspname IN('ink_product','ink_product_engine','ink_product_events')),
  'functions',(SELECT coalesce(jsonb_agg(jsonb_build_object('name',n.nspname||'.'||p.proname,'args',pg_get_function_identity_arguments(p.oid),
    'sha256',encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex'),'definition',pg_get_functiondef(p.oid)) ORDER BY n.nspname,p.proname),'[]'::jsonb)
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE p.prokind='f' AND
      ((n.nspname='public' AND p.proname IN('get_group_items_product_room_v1','get_group_items_product_state_v1','get_group_items_product_state_before_followup'))
       OR (n.nspname='ink_product' AND p.proname IN('read_match_state_v1_grant','read_match_state_v1_legacy','touch_match_presence_v1',
         'advance_due_room_v1','has_due_v2','checkpoint_v1','invalidate_room','member_changed','room_changed'))
       OR p.oid IN (SELECT tgfoid FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE NOT t.tgisinternal AND n.nspname IN('ink_product','ink_product_engine','ink_product_events')))),
  'publicationTables',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY pubname,schemaname,tablename),'[]'::jsonb)
    FROM pg_publication_tables x WHERE pubname='supabase_realtime'));
`;
report.catalogBefore = json(relevantCatalogSql);

function createHttpProbe() {
  assert.equal(sql(`SELECT to_regprocedure(${q(probeSignature)}) IS NULL;`), 't', 'Diagnostic helper must not already exist');
  probeOwnedHash = sql(`BEGIN;
  DO $guard$ BEGIN
    ASSERT current_setting('app.s5_latency_profile',true)='local-only';
    ASSERT current_database()='postgres' AND session_user=${q(databaseUser)} AND inet_server_addr() IS NULL;
    ASSERT (SELECT count(*) FROM supabase_migrations.schema_migrations)=${report.releasePackage?.migrationCount??dbLevel};
  END $guard$;
  CREATE FUNCTION public.${probeName}() RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $probe$
    SELECT jsonb_build_object('pid',pg_backend_pid(),'sessionUser',session_user,'currentUser',current_user,
      'settings',(SELECT jsonb_object_agg(name,current_setting(name,true)) FROM unnest(ARRAY[
        'jit','work_mem','shared_buffers','effective_cache_size','max_connections','statement_timeout','lock_timeout',
        'plan_cache_mode','track_functions','pg_stat_statements.track','pg_stat_statements.track_planning']) AS v(name)))
  $probe$;
  REVOKE ALL ON FUNCTION public.${probeName}() FROM PUBLIC,anon,authenticated,service_role;
  GRANT EXECUTE ON FUNCTION public.${probeName}() TO authenticated,service_role;
  NOTIFY pgrst,'reload schema';
  SELECT encode(sha256(convert_to(pg_get_functiondef(${q(probeSignature)}::regprocedure),'UTF8')),'hex');
  COMMIT;`);
  report.temporaryHttpProbe = { name: probeSignature, sha256: probeOwnedHash, security: 'invoker, empty search_path, only authenticated/service_role execute' };
}
async function callRpc(client, name, args) {
  const begin = performance.now();
  const { data, error } = await client.rpc(name, args).abortSignal(AbortSignal.timeout(12_000));
  return { data, error: error ? { code: error.code, message: cleanError(error) } : null, elapsedMs: performance.now()-begin };
}
async function settingsProbes(f, label) {
  for (let attempt = 0; attempt < 15; attempt++) {
    const checks = await Promise.all([...f.users.map((user, index) => ({ client:user.client, role:'authenticated', actor:index })),
      { client:admin, role:'service_role', actor:null }].map(async identity => {
      const response = await callRpc(identity.client, probeName, {});
      return { label, role:identity.role, actor:identity.actor, elapsedMs:response.elapsedMs, error:response.error, observed:response.data };
    }));
    if (checks.every(check => !check.error)) { report.httpSettingsProbes.push(...checks); return; }
    if (attempt===14 || checks.some(check => check.error && !['PGRST202','PGRST204'].includes(check.error.code))) {
      report.httpSettingsProbes.push(...checks); throw Error('HTTP diagnostic settings probe failed');
    }
    await delay(250);
  }
}

async function createFixture() {
  const f = { users: [], linkCount:870, binding:{ namespace:'ink-s4-product',schemaVersion:'candidate-v3',
    rulesVersion:'ink-s5-test-v1',catalogVersion:'ink-s5-test-v1',modePolicyVersion:'wikipedia-s5-test-v1',policyDigest:hash(token) } };
  const targets = Array.from({length:871}, (_,i) => ({ publicId:randomUUID(), page:String(98610000+i), revision:String(8100+i),
    title:i<2 ? `Realtime loop ${i} ${token}` : `Realtime target ${i} ${token}` }));
  f.candidates = Array.from({length:clientCount}, (_,i) => ({ publicId:randomUUID(), page:String(98600000+i),revision:String(7100+i),title:`Realtime candidate ${i} ${token}` }));
  f.loops = targets.slice(0,2); f.cached = targets.slice(0,6); f.documents = [...f.candidates,...f.cached];
  for (const document of f.documents) {
    document.links = targets.filter(target => target.page!==document.page).slice(0,f.linkCount);
    document.html = '<div class="mw-parser-output"><h2>연결 문서</h2>' + document.links.map((link,i) =>
      `<p>지속 관측 본문 ${i} <a href="/wiki/${encodeURIComponent(link.title)}">${link.title}</a> 연결 문서 설명입니다.</p>`).join('') + '</div>';
    const parsed = buildSearchDocument(document.html,{currentTitle:document.title,links:document.links.map(link=>({title:link.title,pageId:link.page}))},{parse,serialize});
    document.nodes = parsed.textNodes;
    const sections = readLinkSections(parsed.documentHtml,parse);
    document.sections = Object.fromEntries(document.links.map(link=>[link.page,sections[link.title]??'본문']));
  }
  for (let i=0;i<clientCount;i++) {
    const username=`rt_${token}_${i}`,email=username+'@local.test',password='Local-'+randomUUID()+'!';
    const created=await admin.auth.admin.createUser({email,password,email_confirm:true,user_metadata:{username,nickname:'Realtime '+i}});
    assert.equal(created.error,null);
    const client=createClient(runtime.env.API_URL,runtime.env.ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
    let signed;
    for(let attempt=0;attempt<3;attempt++) { signed=await client.auth.signInWithPassword({email,password}); if(!signed.error&&signed.data?.session)break;await delay(500*(attempt+1)); }
    assert.equal(signed.error,null); assert.ok(signed.data?.session);
    f.users.push({id:created.data.user.id,client,session:signed.data.session});
    sql(`INSERT INTO public.profiles(id,username,nickname,synthetic_email) VALUES(${q(created.data.user.id)},${q(username)},${q('Realtime '+i)},${q(email)}) ON CONFLICT(id) DO NOTHING;`);
  }
  const b=q(JSON.stringify(f.binding)),fixed=[randomUUID(),randomUUID()];
  sql(`BEGIN;
    INSERT INTO public.wiki_pages(page_id,canonical_title) VALUES ${[...f.candidates,...targets].map(p=>`(${q(p.page)},${q(p.title)})`).join(',')};
    INSERT INTO public.wiki_page_snapshots(id,page_id,revision_id,canonical_title_snapshot) VALUES
      ${[...f.candidates,...f.cached].map(p=>`(${[p.publicId,p.page,p.revision,p.title].map(q).join(',')})`).join(',')};
    INSERT INTO public.wiki_snapshot_links(snapshot_id,target_page_id,target_revision_id,target_title_snapshot,link_text,ordinal) VALUES
      ${f.documents.flatMap(p=>p.links.map((link,i)=>`(${q(p.publicId)},${q(link.page)},NULL,${q(link.title)},${q(link.title)},${i})`)).join(',')};
    SET LOCAL ROLE ink_product_owner;
    INSERT INTO ink_product.wiki_snapshots(id,page_id,revision_id,canonical_title,wiki_snapshot_id) VALUES
      (${q(fixed[0])},'98690000','1','Realtime unused fixed start',${q(randomUUID())}),(${q(fixed[1])},'98690001','1','Realtime unused fixed goal',${q(randomUUID())});
    INSERT INTO ink_product.wiki_documents(snapshot_id,document_html,document_digest) VALUES
      ${fixed.map(id=>`(${q(id)},'<p>Unused fixed policy</p>',${q(hash('<p>Unused fixed policy</p>'))})`).join(',')};
    INSERT INTO ink_product.wiki_links(snapshot_id,page_id,canonical_title,aliases) VALUES(${q(fixed[0])},'98690001','Realtime unused fixed goal','{}');
    INSERT INTO ink_product.policies VALUES(${b}::jsonb,3,8,1500,${q(fixed[0])},${q(fixed[1])});
    INSERT INTO ink_product.wiki_course_pages VALUES(${b}::jsonb,'98690000',${q(fixed[0])}),(${b}::jsonb,'98690001',${q(fixed[1])});
    INSERT INTO ink_product.s5_phase1_policies_v1 VALUES(${b}::jsonb,'s5-phase1-20261113-v1');
    INSERT INTO ink_product.s5_phase2_policies_v1 VALUES(${b}::jsonb);
    INSERT INTO ink_product.s5_phase3_policies_v1 VALUES(${b}::jsonb);
    INSERT INTO ink_product.s5_phase4_policies_v1 VALUES(${b}::jsonb);
    INSERT INTO ink_product.s5_phase5_policies_v1 VALUES(${b}::jsonb);
    INSERT INTO ink_product.entry_policy_v1 VALUES('review',${b}::jsonb,true,1,'group-3-8-20m-third-120s-v1')
      ON CONFLICT(channel) DO UPDATE SET binding=excluded.binding,admission_enabled=true;
    COMMIT;`);
  const rooms=[];
  for(let group=0;group<roomCount;group++){
    const offset=group*players;
    const room={...f,group,users:f.users.slice(offset,offset+players),
      nicknames:Array.from({length:players},(_,i)=>'Realtime '+(offset+i)),
      candidates:f.candidates.slice(offset,offset+players)};
    await populateRoom(room);
    rooms.push(room);
  }
  return rooms;
}
async function populateRoom(f){
  async function roomAction(index,operation,payload={}) {
    const expected=['create','join'].includes(operation)?null:sql(`SELECT version::text FROM ink_product.rooms WHERE id=${q(f.room)};`);
    const response=await callRpc(f.users[index].client,'act_group_items_product_room_v1',{p_operation:operation,
      p_room:['create','join'].includes(operation)?null:f.room,p_request:randomUUID(),p_expected_version:expected,p_binding:f.binding,p_payload:payload});
    report.setupCalls.push({group:f.group,actor:index,operation,elapsedMs:response.elapsedMs,error:response.error,ok:response.data?.ok,code:response.data?.code});
    assert.equal(response.error,null);assert.equal(response.data?.ok,true,'Setup public room action: '+operation);return response.data;
  }
  f.room=(await roomAction(0,'create',{freeWiki:true})).roomId;
  const code=sql(`SELECT code FROM ink_product.rooms WHERE id=${q(f.room)};`);
  for(let i=0;i<players;i++) {if(i)await roomAction(i,'join',{roomCode:code});await roomAction(i,'candidate',{snapshotId:f.candidates[i].publicId});await roomAction(i,'ready');}
  f.evidence={room:f.room,players,linkCount:f.linkCount,candidates:players,
    policies:{phases:[1,2,3,4,5],channel:'review',lifecycle:'group-3-8-20m-third-120s-v1',
      source:'scripts/item-mode-launch.psql: production launch requires all five phase policies',
      scope:'fixture rows only; existing functions and schema are unchanged'},
    documents:f.documents.map(p=>({page:p.page,publicSnapshot:p.publicId,htmlBytes:Buffer.byteLength(p.html),textNodes:p.nodes.length,links:p.links.length,sha256:hash(p.html)})),
    publicCache:json("SELECT jsonb_build_object('pages',(SELECT count(*) FROM public.wiki_pages),'snapshots',(SELECT count(*) FROM public.wiki_page_snapshots),'links',(SELECT count(*) FROM public.wiki_snapshot_links));")};
  if(!f.group)report.fixture=f.evidence;
}
async function verifyLostLinkClosure(f) {
  // Read-only hypothetical member frames cover every reachable prepared page.
  // They do not move a member, choose a random destination, or alter a grant.
  // The 8-player DB77 witness evaluates 56 synthetic member/page frames in
  // one read-only query. Bound only this preflight, before the measured epoch.
  const preflight=cell==='C'&&dbLevel===77;
  const readWitness=preflight?async statement=>JSON.parse(await command('docker',psqlArgs(),
    {input:statement,timeout:50000})):jsonAsync;
  const witness = await readWitness(`BEGIN READ ONLY;
    ${preflight?"SET LOCAL statement_timeout='40s';":''}
    WITH observed AS MATERIALIZED (SELECT clock_timestamp() AS at),
      room AS (SELECT * FROM ink_product.rooms WHERE id=${q(f.room)}),
      safe AS (SELECT s.* FROM room r CROSS JOIN LATERAL ink_product.s5_room_pages_v1(r.id) p
        JOIN ink_product.wiki_snapshots s ON s.id=p.snapshot_id
        WHERE s.page_id IN (${f.safeNavigationPages.map(q).join(',')})),
      frames AS (SELECT m.participant_id, m.user_id, s.page_id, s.revision_id,
        ink_product_engine.ink_s5_lost_link_candidates_v1(
          jsonb_populate_record(NULL::ink_product_engine.ink_members_v1,to_jsonb(m)||
            jsonb_build_object('current_page_id',s.page_id,'current_revision_id',s.revision_id)),o.at) AS candidates
        FROM ink_product_engine.ink_members_v1 m CROSS JOIN safe s CROSS JOIN observed o
        WHERE m.session_id=${q(f.session)}::uuid),
      cached_edges AS (SELECT DISTINCT source.page_id AS source_page,destination.page_id AS target_page
        FROM public.wiki_page_snapshots source JOIN public.wiki_snapshot_links l ON l.snapshot_id=source.id
        JOIN public.wiki_page_snapshots destination ON destination.page_id=l.target_page_id
          AND (l.target_revision_id IS NULL OR destination.revision_id=l.target_revision_id)
        WHERE source.page_id IN (${f.safeNavigationPages.map(q).join(',')}))
    SELECT jsonb_build_object('observedAt',(SELECT at FROM observed),'readOnly',current_setting('transaction_read_only'),
      'session',r.session_id,'goalPage',(SELECT page_id FROM ink_product.wiki_snapshots WHERE id=r.selected_goal_snapshot_id),
      'safeSources',(SELECT jsonb_agg(jsonb_build_object('page',page_id,'revision',revision_id,
        'isGoal',ink_product.course_is_goal(r.session_id,page_id,revision_id)) ORDER BY page_id) FROM safe),
      'publicSnapshots',(SELECT jsonb_agg(jsonb_build_object('id',id,'page',page_id,'revision',revision_id) ORDER BY page_id)
        FROM public.wiki_page_snapshots),
      'cachedEdges',(SELECT jsonb_agg(jsonb_build_object('source',source_page,'target',target_page)
        ORDER BY source_page,target_page) FROM cached_edges),
      'frames',(SELECT jsonb_agg(jsonb_build_object('actor',CASE user_id
        ${f.users.map((user,index)=>`WHEN ${q(user.id)}::uuid THEN ${index}`).join(' ')} ELSE -1 END,
        'page',page_id,'revision',revision_id,'candidates',candidates) ORDER BY participant_id,page_id) FROM frames),
      'sources',(SELECT jsonb_agg(jsonb_build_object('name',n.nspname||'.'||p.proname,
        'args',pg_get_function_identity_arguments(p.oid),'volatility',p.provolatile,
        'md5',md5(pg_get_functiondef(p.oid)),
        'sha256',encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex')) ORDER BY n.nspname,p.proname)
        FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE p.prokind='f' AND
          ((n.nspname='ink_product_engine' AND p.proname IN('ink_s5_lost_link_candidates_v1','ink_s5_lost_link_plan_v2',
            'ink_s5_phase1_auto_candidates_v1','ink_s5_phase1_auto_execute_v1','ink_s5_phase1_roulette_v1')) OR
           (n.nspname='ink_product' AND p.proname IN('course_document','course_exits','course_is_goal','s5_room_pages_v1','s5_cache_adjacent_wiki_v1')))))
      FROM room r;
    ROLLBACK;`);
  f.evidence.movementClosure = witness;
  save();
  assert.equal(witness.readOnly,'on');
  assert.equal(witness.session,f.session);
  assert.ok(witness.goalPage && !f.safeNavigationPages.includes(witness.goalPage));
  assert.deepEqual(witness.safeSources.map(value=>value.page).sort(),[...f.safeNavigationPages].sort());
  assert.ok(witness.safeSources.every(value=>value.isGoal===false));
  assert.deepEqual(witness.publicSnapshots.map(value=>value.id).sort(),f.documents.map(value=>value.publicId).sort());
  assert.ok(witness.cachedEdges.length>0 && witness.cachedEdges.every(value=>
    f.safeNavigationPages.includes(value.source)&&f.safeNavigationPages.includes(value.target)));
  assert.equal(witness.frames.length,players*f.safeNavigationPages.length);
  assert.deepEqual([...new Set(witness.frames.map(value=>value.actor))].sort(),f.users.map((_,i)=>i));
  assert.ok(witness.frames.every(value=>value.candidates.length>0&&value.candidates.every(page=>f.safeNavigationPages.includes(page))));
  assert.equal(witness.sources.length,10);
  const unchangedSources={
    ...(dbLevel===77?{'ink_s5_lost_link_candidates_v1':'7d58a61ac6407e09b78ee7bb903cc8bb'}:{}),
    'ink_s5_lost_link_plan_v2':'08751a97c45e8e8a7f3b406cb5984a45',
    ...(releaseManifest?{}:{'ink_s5_phase1_auto_candidates_v1':'90884c8fb42e2340697bfe47fe796e13'}),
    ...(integrated?{}:{'ink_s5_phase1_auto_execute_v1':'cb35b4951e0bdecec272f0d7eba8353a'}),
    'ink_s5_phase1_roulette_v1':'895d8bd9b322a0605541930402d6d1e2',
  };
  if(dbLevel===78) assert.equal(witness.sources.find(v=>v.name==='ink_product_engine.ink_s5_lost_link_candidates_v1')?.sha256,
    'c30ea545041f47125b68e4a29487d3172caaf8bd17ffd1b0165c95546f28c6d4');
  if(integrated&&!releaseManifest) assert.equal(witness.sources.find(v=>v.name==='ink_product_engine.ink_s5_phase1_auto_execute_v1')?.sha256,
    'dc03ac0b778787b1784e812dc91eeb4ad24faece4547128e877f4acc7069f044');
  if(releaseManifest){
    for(const name of ['ink_s5_phase1_auto_candidates_v1','ink_s5_phase1_auto_execute_v1']){
      const matches=releaseManifest.functions.filter(x=>x.signature.startsWith('ink_product_engine.'+name+'('));
      assert.equal(matches.length,1,'Exact changed release function must exist in the verified manifest');
      assert.equal(witness.sources.find(v=>v.name==='ink_product_engine.'+name)?.sha256,matches[0].after.sha256,
        name+' installed package definition');
    }
    witness.releasePackageSha256=report.releasePackage.packageSha256;
  }
  for(const [name,md5] of Object.entries(unchangedSources))
    assert.equal(witness.sources.find(value=>value.name==='ink_product_engine.'+name)?.md5,md5,name+' original definition');
  assert.ok(witness.sources.filter(value=>value.name.includes('ink_s5_lost_link_')).every(value=>value.volatility==='s'));
  witness.verified=true;
  witness.scope='All cached one-hop destinations are prepared and non-goal; every such source has closed candidates, so both enhanced lost-link hops remain prepared. Effects may remove candidates later; ordinary server rejections are preserved.';
  f.lostLinkClosureVerified=true;
  // The automatic roulette pool uses the same lost-link planner,
  // install-only bookmark, and genuine prior-navigation undo; the driver also
  // checks fresh actual player pages before allowing the enhanced roulette.
  f.enhancedRouletteClosureVerified=true;
  save();
}
function gameWitnessSql(f) {
  return `SELECT jsonb_build_object('observedAt',clock_timestamp(),'roomVersion',r.version,'phase',r.phase,'freeWiki',r.free_wiki,
    'session',r.session_id,'startedAt',(SELECT started_at FROM ink_product_engine.ink_sessions_v1 WHERE session_id=r.session_id),
    'scheduledStartAt',r.scheduled_start_at,'selectedStart',r.selected_start_snapshot_id,'selectedGoal',r.selected_goal_snapshot_id,
    'candidateDocuments',(SELECT count(*) FROM ink_product.wiki_documents d JOIN ink_product.wiki_snapshots s ON s.id=d.snapshot_id
      WHERE s.page_id IN (${f.candidates.map(p=>q(p.page)).join(',')})),
    'resultAudit',(SELECT jsonb_build_object('rows',count(*),'people',count(DISTINCT x.participant_id),
      'foreign',count(*) FILTER(WHERE NOT EXISTS(SELECT FROM ink_product.members owner_member
       WHERE owner_member.room_id=r.id AND owner_member.participant_id=x.participant_id
         AND owner_member.actor_id IN (${f.users.map(u=>q(u.id)).join(',')})))) FROM ink_product.results x WHERE x.room_id=r.id),
    'pins',(SELECT count(*) FROM ink_product.free_wiki_pages_v1 WHERE room_id=r.id),
    'receipts',(SELECT count(*) FROM ink_product.match_receipts WHERE room_id=r.id),
    'consumedGrants',(SELECT count(*) FROM ink_product_engine.ink_grants_v1 WHERE session_id=r.session_id AND consumed_at IS NOT NULL),
    'consumedGrantEvents',(SELECT coalesce(jsonb_agg(jsonb_build_object('consumedAt',g.consumed_at,'itemId',g.item_id,
      'grantId',g.grant_id,'ownerParticipantId',g.owner_participant_id,'consumedReceiptId',g.consumed_receipt_id,
      'automaticChild',EXISTS(SELECT FROM ink_product_engine.ink_s5_phase1_auto_v1 a
        WHERE a.session_id=g.session_id AND a.virtual_grant=g.grant_id))
      ORDER BY g.consumed_at,g.item_id),'[]'::jsonb) FROM ink_product_engine.ink_grants_v1 g
      WHERE g.session_id=r.session_id AND g.consumed_at IS NOT NULL),
    'navigationWindows',(SELECT count(*) FROM ink_product_engine.ink_s5_navigation_windows_v1 WHERE session_id=r.session_id),
    'signals',(SELECT coalesce(jsonb_agg(jsonb_build_object('actor',CASE recipient_id ${f.users.map((u,i)=>`WHEN ${q(u.id)}::uuid THEN ${i}`).join(' ')} ELSE -1 END,
      'version',version,'changedAt',changed_at) ORDER BY recipient_id),'[]'::jsonb) FROM ink_product_events.signals_v1 WHERE room_id=r.id),
    'members',(SELECT coalesce(jsonb_agg(jsonb_build_object('actor',CASE m.actor_id ${f.users.map((u,i)=>`WHEN ${q(u.id)}::uuid THEN ${i}`).join(' ')} ELSE -1 END,
      'status',m.status,'progressVersion',m.progress_version,'page',s.page_id,
      'closedThroughRound',(SELECT max(closed_through_round) FROM ink_product_engine.ink_supply_rounds_v1 WHERE session_id=r.session_id
        AND recipient_participant_id=m.participant_id)) ORDER BY m.actor_id),'[]'::jsonb)
      FROM ink_product.members m LEFT JOIN ink_product.wiki_snapshots s ON s.id=m.snapshot_id WHERE m.room_id=r.id))
    FROM ink_product.rooms r WHERE r.id=${q(f.room)};`;
}
const schemaFingerprintSql = `SELECT encode(sha256(convert_to(jsonb_build_object(
  'functions',(SELECT jsonb_agg(jsonb_build_object('oid',p.oid,'metadata',to_jsonb(p),'definition',CASE WHEN p.prokind IN ('f','p') THEN pg_get_functiondef(p.oid) ELSE NULL END)
    ORDER BY p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN('public','ink_product','ink_product_engine','ink_product_events')),
  'relations',(SELECT jsonb_agg(jsonb_build_object('oid',c.oid,'schema',n.nspname,'name',c.relname,'kind',c.relkind,'acl',c.relacl,
    'rowSecurity',c.relrowsecurity,'forceRowSecurity',c.relforcerowsecurity) ORDER BY c.oid)
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN('public','ink_product','ink_product_engine','ink_product_events')),
  'columns',(SELECT jsonb_agg(to_jsonb(a) ORDER BY a.attrelid,a.attnum) FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace WHERE a.attnum>0 AND n.nspname IN('public','ink_product','ink_product_engine','ink_product_events')),
  'constraints',(SELECT jsonb_agg(jsonb_build_object('oid',c.oid,'definition',pg_get_constraintdef(c.oid),'validated',c.convalidated) ORDER BY c.oid)
    FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname IN('public','ink_product','ink_product_engine','ink_product_events')),
  'policies',(SELECT jsonb_agg(to_jsonb(p) ORDER BY schemaname,tablename,policyname) FROM pg_policies p WHERE schemaname IN('public','ink_product','ink_product_engine','ink_product_events'))
)::text,'UTF8')),'hex');`;
report.schemaFingerprintBefore = sql(schemaFingerprintSql);

async function buildFrontend() {
  buildDirectory=fs.mkdtempSync(path.join(os.tmpdir(),'wiki-s5-mixed-profile-'));
  const vite=path.join(repoRoot,'node_modules','vite','bin','vite.js');
  const env={...process.env,VITE_SUPABASE_URL:runtime.env.API_URL,VITE_SUPABASE_ANON_KEY:runtime.env.ANON_KEY,
    VITE_DUEL_ITEMS_V4_ENTRY:'1',VITE_GROUP_ITEMS_S5_ENTRY:'1',VITE_ENABLE_MODE_SERVER_FOLLOWUP:'1',VITE_MAINTENANCE:''};
  await command(process.execPath,[vite,'build','--mode','s4-product-candidate','--outDir',buildDirectory,'--emptyOutDir'],{env,timeout:120_000,maxOutput:4_000_000});
  const html=fs.readFileSync(path.join(buildDirectory,'index.html'),'utf8');assert.ok(!html.includes('/@vite/client'));
  preview=spawn(process.execPath,[vite,'preview','--outDir',buildDirectory,'--host','127.0.0.1','--port',String(previewPort),'--strictPort','--mode','s4-product-candidate'],
    {cwd:repoRoot,env,stdio:['ignore','pipe','pipe']});processes.add(preview);
  let logs=''; preview.stdout.on('data',chunk=>{logs=(logs+chunk).slice(-6000);});preview.stderr.on('data',chunk=>{logs=(logs+chunk).slice(-6000);});
  await until(async()=>{if(preview.exitCode!==null)throw Error('Preview exited: '+cleanError(logs));
    try {const response=await fetch(previewUrl+'/login');return response.ok&&(await response.text())===html;}catch{return false;}},'Built preview ready',30_000);
  report.frontend={serving:'production Vite build via loopback preview',indexSha256:hash(html),mode:'s4-product-candidate',hmr:false};
}
async function until(check,label,timeout=30_000) {
  const end=Date.now()+timeout;let last;
  while(Date.now()<end){try{const value=await check();if(value)return value;}catch(error){last=error;}await delay(100);}
  throw Error(label+' timeout'+(last?': '+cleanError(last):''));
}
async function setupBrowserActor(f,index) {
  const context=await browser.newContext({viewport:{width:(topology?(f.group*players+index)%8===0:index===0)?390:1280,height:844},serviceWorkers:'block',reducedMotion:'reduce'});
  contexts.push(context);
  await context.addInitScript(session=>{if(location.hostname==='127.0.0.1')localStorage.setItem('sb-127-auth-token',JSON.stringify(session));},f.users[index].session);
  if((integrated&&cell!=='E')||['J','K'].includes(cell))await context.addInitScript(()=>{
    window.__s5ClickTimes=[];
    document.addEventListener('click',e=>{
      if(e.target.closest?.('.gip-document article.article-content a[data-wiki-title]'))
        window.__s5ClickTimes.push(Date.now());
    },true);
  });
  await context.addInitScript(()=>{
    window.__s5RealtimeLongTasks=[];
    try {new PerformanceObserver(list=>{for(const item of list.getEntries())if(window.__s5RealtimeLongTasks.length<1000)
      window.__s5RealtimeLongTasks.push({start:item.startTime,duration:item.duration});}).observe({type:'longtask',buffered:true});}catch{}
  });
  await context.route('https://**/*',route=>route.abort('blockedbyclient'));
  const fontUrls=new Set([
    'https://cdn.jsdelivr.net/npm/pretendard@1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.css',
    'https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500;700&family=IBM+Plex+Sans+KR:wght@400;500;700&display=swap'
  ]);
  await context.route(address=>fontUrls.has(address.href),route=>route.fulfill({status:200,contentType:'text/css',body:'/* Isolated profile: system fallback fonts. */'}));
  await context.route('https://ko.wikipedia.org/**',async route=>{
    const address=new URL(route.request().url());
    const title=decodeURIComponent(address.pathname.split('/').at(-1)).replaceAll('_',' ');
    const page=f.documents.find(p=>p.title===title);
    if(address.pathname.includes('/page/summary/')&&page)return route.fulfill({status:200,json:{title:page.title,pageid:page.page,revision:page.revision,extract:'Isolated synthetic document'},headers:{'access-control-allow-origin':'*'}});
    return route.fulfill({status:404,json:{code:'UNSUPPORTED_LOCAL_WIKI_FIXTURE'}});
  });
  await context.route('**/functions/v1/wiki-snapshot',async route=>{
    let body;try{body=route.request().postDataJSON();}catch{return route.fulfill({status:400,json:{code:'INVALID_FIXTURE_INPUT'}});}
    const page=f.documents.find(p=>p.page===String(body.pageId)&&p.revision===String(body.revisionId));
    if(!page)return route.fulfill({status:409,json:{code:'UNKNOWN_LOCAL_FIXTURE'}});
    const record={group:f.group,actor:index,atMs:Date.now(),phase:currentPhase,page:page.page,includeDocument:Boolean(body.includeDocument),prepared:false};
    report.wikiFixtures.push(record);
    if(body.includeDocument&&body.s5RoomId){
      if(body.s5RoomId!==f.room)return route.fulfill({status:409,json:{code:'WRONG_LOCAL_ROOM'}});
      const response=await callRpc(admin,'prepare_s5_wiki_document_v1',{p_room:f.room,p_actor:f.users[index].id,p_snapshot:page.publicId,
        p_html:page.html,p_nodes:page.nodes,p_sections:page.sections});
      record.prepareElapsedMs=response.elapsedMs;record.prepared=response.data===true;record.error=response.error;
      if(response.error||response.data!==true)return route.fulfill({status:503,json:{code:'LOCAL_PREPARATION_FAILED'}});
    }
    return route.fulfill({status:200,json:{snapshotId:page.publicId,pageId:page.page,revisionId:page.revision,canonicalTitle:page.title,
      documentHtml:body.includeDocument?page.html:'',links:[]}});
  });
  const page=await context.newPage();
  const observer=createObserver({page,actorIndex:index,actorId:f.users[index].id,apiUrl:runtime.env.API_URL,roomId:f.room,phase:()=>currentPhase});
  observers.push(observer);
  const mixedObserver=attachMixedObserver({page,actorIndex:index,actorId:f.users[index].id,apiUrl:runtime.env.API_URL,roomId:f.room,phase:()=>currentPhase});
  mixedObservers.push(mixedObserver);
  page.on('pageerror',error=>report.errors.push('Actor '+index+' page error: '+cleanError(error)));
  return {page,context,observer,mixedObserver,index,group:f.group,room:f.room};
}
async function domSample(actor) {
  return actor.page.evaluate(()=>{
    const shell=document.querySelector('[data-product-group-phase]'),article=document.querySelector('.gip-document article.article-content');
    return {phase:shell?.getAttribute('data-product-group-phase')??null,syncSource:shell?.getAttribute('data-product-sync')??null,
      visibility:document.visibilityState,hidden:document.hidden,articlePresent:Boolean(article),
      readOnly:Boolean(article?.closest('.wr-readonly')),
      statusBanner:Boolean(document.querySelector('.group-items-jungle-status')),
      title:document.querySelector('#wr-article-title')?.textContent?.trim()??null,
      longTaskCount:window.__s5RealtimeLongTasks?.length??0,
      longTaskTotalMs:(window.__s5RealtimeLongTasks??[]).reduce((sum,item)=>sum+item.duration,0)};
  });
}
function captureObservers() {
  report.observers=observers.map(observer=>observer.snapshot(workloadEpochMs??Date.now()));
  report.mixedObservers=mixedObservers.map(observer=>observer.snapshot());
}
async function openDbObserver(){
  databaseObserver=new Connection('Mixed profile read-only observer');
  await databaseObserver.exec("SET application_name='s5-mixed-profile-observer'; SET default_transaction_read_only=on;");
}
async function startCollectors(f,actors) {
  await openDbObserver();
  const trackMemory=integrated && cell==='C';
  const measure=trackMemory ? await (await import('./s5-load-memory.mjs')).monitorMemory(container,command) : null;
  if(measure){
    report.memorySamples=[await measure()];
    report.observerRestarts=[];
  }
  let processSnapshot, nextCheck=0;
  if(poolTrial){
    processSnapshot=await (await import('./s5-load-backends.mjs')).openBackendReader(container,command);
    const first=await processSnapshot();
    assert.ok(first.processes.length>=5,'Expected multiple DB processes');
    report.backendSamples=[];
    console.log('Ready to attribute DB memory',report.runtime.pool,first.processes.length);
  }
  const loop=async(name,interval,collect)=>{
    while(!collectorsStopped){const begin=Date.now();try{await collect();}catch(error){report.collectorErrors.push({name,atMs:Date.now(),error:cleanError(error)});}
      const next=Math.max(Date.now()+50,begin+interval);while(!collectorsStopped&&Date.now()<next)await delay(Math.min(1000,next-Date.now()));}
  };
  collectorTasks=[
    ...(measure?[loop('memory',1000,async()=>{ report.memorySamples.push(await measure()); })]:[]),
    loop('database',1000,async()=>{
      if(measure && databaseObserver.closed && !collectorsStopped){
        report.observerRestarts.push({atMs:Date.now(),crash:/crash of another server process/i.test(databaseObserver.stderr)});
        report.collectorErrors.push({name:'database',atMs:Date.now(),error:'Read-only observer connection lost'});
        await openDbObserver();
      }
      const collectBackends=poolTrial && Date.now()>=nextCheck;
      const sessions=collectBackends?`'backendRows',(SELECT coalesce(jsonb_agg(jsonb_build_object(
        'pid',pid,'since',backend_start,'state',state,
        'source',CASE WHEN pid=pg_backend_pid() THEN 'observer'
          WHEN client_addr=${q(restAddress)}::inet AND usename='authenticator' THEN
            CASE WHEN query ~* '^[[:space:]]*LISTEN[[:space:]]' THEN 'listener' ELSE 'rest' END
          WHEN client_addr=${q(restAddress)}::inet THEN 'rest-other'
          WHEN backend_type<>'client backend' THEN 'internal'
          WHEN application_name ILIKE '%realtime%' THEN 'realtime'
          WHEN usename='authenticator' THEN 'other-authenticator'
          WHEN usename='supabase_auth_admin' THEN 'auth'
          WHEN usename='supabase_storage_admin' THEN 'storage'
          ELSE 'other' END)), '[]'::jsonb) FROM pg_stat_activity),`:'';
      const value=JSON.parse(await databaseObserver.exec(`SELECT jsonb_build_object('at',clock_timestamp(),${sessions}
        'postmasterStart',pg_postmaster_start_time(),'statsReset',(SELECT stats_reset FROM pg_stat_database WHERE datname=current_database()),
        'activity',(SELECT coalesce(jsonb_agg(jsonb_build_object('pid',pid,'role',usename,'state',state,'waitType',wait_event_type,'waitEvent',wait_event,
          'blockers',pg_blocking_pids(pid),'kind',CASE WHEN query ILIKE '%get_group_items_product_state%' THEN 'state'
            WHEN query ILIKE '%get_group_items_product_room%' THEN 'room' WHEN query ILIKE '%get_group_items_product_document%' THEN 'document'
            WHEN query ILIKE '%prepare_s5_wiki%' THEN 'prepare' ELSE 'other' END)),'[]'::jsonb)
          FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend' AND state<>'idle'),
        'database',(SELECT jsonb_build_object('connections',numbackends,'commits',xact_commit,'rollbacks',xact_rollback,'reads',blks_read,'hits',blks_hit,'tempBytes',temp_bytes,'deadlocks',deadlocks)
          FROM pg_stat_database WHERE datname=current_database()),
        'walBytes',pg_wal_lsn_diff(pg_current_wal_lsn(),'0/0')::text,
        'signals',(SELECT coalesce(jsonb_agg(jsonb_build_object('actor',CASE recipient_id ${f.users.map((u,i)=>`WHEN ${q(u.id)}::uuid THEN ${i}`).join(' ')} ELSE -1 END,'version',version,'changedAt',changed_at)),'[]'::jsonb)
          FROM ink_product_events.signals_v1 WHERE room_id=${q(f.room)}));`));
      const {backendRows,...summary}=value;
      report.databaseSamples.push({atMs:Date.now(),phase:currentPhase,...summary});
      if(collectBackends){
        nextCheck=Date.now()+4500;
        const snapshot=await processSnapshot();
        report.backendSamples.push({...snapshot,dbAt:value.at,backendRows});
      }
    }),
    loop('containers',2000,async()=>{
      const output=await command('docker',['stats','--no-stream','--format','{{json .}}',container,restContainer,realtimeContainer],{timeout:10_000});
      const host=topology?{cpu:os.cpus().map(c=>c.times),free:os.freemem(),driverRSS:process.memoryUsage().rss}:undefined;
      report.containerSamples.push({atMs:Date.now(),phase:currentPhase,host,containers:output.split('\n').filter(Boolean).map(line=>JSON.parse(line))});
    }),
    loop('browser',1000,async()=>{
      const values=await Promise.all(actors.map(async actor=>({group:actor.group,actor:actor.index,...await domSample(actor)})));
      report.browserSamples.push({atMs:Date.now(),phase:currentPhase,actors:values});
    }),
    loop('artifact',cell?60000:5000,async()=>{
      captureObservers();save();
      if(cell)console.log(JSON.stringify({cell,dbLevel,phase:currentPhase,seconds:Math.round((Date.now()-workloadEpochMs)/1000),
        requests:report.observers.map(o=>o.http.length),moves:report.rooms?.map(r=>r.actions.filter(a=>a.success).length),
        failures:report.observers.map(o=>o.counts.requestFailures)}));
    })
  ];
}
async function runLoad(fixtures,actors){
  report.rooms=fixtures.map(f=>({group:f.group,fixture:f.evidence,actions:[],gameplay:{}}));
  report.observerOrder=actors.map(a=>({group:a.group,actor:a.index,room:a.room}));
  const groups=fixtures.map(f=>actors.filter(a=>a.group===f.group));
  for(const f of fixtures){
    const r=report.rooms[f.group];
    const initial=r.startup=await jsonAsync(gameWitnessSql(f));
    assert.equal(initial.phase,'playing');assert.equal(initial.freeWiki,true);
    assert.equal(initial.members.length,players);
    assert.ok(initial.members.every(m=>Number(m.progressVersion)===0));
    f.session=initial.session;
    f.safeNavigationPages=[...new Set([...f.cached.map(doc=>doc.page),...initial.members.map(m=>String(m.page))])];
    assert.ok(f.safeNavigationPages.every(id=>f.documents.some(doc=>doc.page===id)));
    f.evidence.workloadSafeNavigationPages=f.safeNavigationPages;
    await verifyLostLinkClosure(f);
  }
  assert.equal(new Set(fixtures.map(f=>f.session)).size,roomCount);
  setPhase('maintenance-setup');report.maintenance={};
  maintenance=await prepareMixedMaintenance({fixture:fixtures[0],fixtures,dbLevel,sqlAsync,report:report.maintenance,save});
  await maintenance.start();
  await until(()=>actors.every(a=>a.mixedObserver.latest?.sessionId===fixtures[a.group].session),'Initial scoped inventory frames');
  workloadEpochMs=report.workloadEpochMs=Date.now();
  setPhase('mixed');captureObservers();save();
  console.log('Mixed observation started',JSON.stringify(report.workload));
  const config={players,durationMs,heavy:['D','J','K'].includes(cell)};
  await Promise.all(fixtures.map(f=>{
    const r=report.rooms[f.group];
    r.offsetFromStartMs=workloadEpochMs-Date.parse(r.startup.startedAt);
    return runMixedGameplay({actors:groups[f.group],fixture:f,epochMs:workloadEpochMs,report:r.gameplay,actions:r.actions,
      domSample,config,save:()=>{}});
  }));
  setPhase('observation-ended');
  if((integrated&&cell!=='E')||['J','K'].includes(cell))report.clickClocks=await Promise.all(actors.map(a=>a.page.evaluate(()=>window.__s5ClickTimes)));
  await maintenance.stop();report.maintenance=maintenance.evidence;
  await Promise.all([...observers,...mixedObservers].map(o=>o.drain()));captureObservers();
  report.requiredCoverageMissing=[];
  for(const f of fixtures){
    const r=report.rooms[f.group],g=r.gameplay;
    r.final=await jsonAsync(gameWitnessSql(f));
    assert.equal(r.final.session,f.session);
    if(topology){
      const audit=r.final.resultAudit;
      if(r.final.phase!=='finished'||audit.rows!==players||audit.people!==players||audit.foreign||
        new Set(r.final.members.map(m=>m.actor)).size!==players||r.final.members.some(m=>m.actor<0))
        report.errors.push('Invalid terminal membership or result count in room '+f.group);
      for(const a of groups[f.group]){
        const s=a.mixedObserver.stats.scopeAudit;
        if(s.badRoom||s.badRecipient||s.badRequest||s.absent||s.decodeErrors||
          s.sessions.some(x=>x.id!==f.session)||!s.sessions.length)
          report.errors.push('Scope or frame coverage failure in '+f.group+'/'+a.index);
      }
    }
    assert.ok(g.observedMs>=durationMs&&g.observedMs<durationMs+5000,'Full timed observation');
    const events=r.final.consumedGrantEvents.filter(e=>Date.parse(e.consumedAt)>=workloadEpochMs&&Date.parse(e.consumedAt)<workloadEpochMs+durationMs);
    r.naturalByMinute=Array.from({length:durationMs/60000},(_,m)=>events.filter(e=>!e.automaticChild&&Math.floor((Date.parse(e.consumedAt)-workloadEpochMs)/60000)===m).map(e=>e.itemId));
    r.autoChildren=events.filter(e=>e.automaticChild).length;
    r.checks={
      allPlayersMoved:g.coverage.allActorsMoved, everyMinute:g.coverage.allActorsMovedEachMinute,
      naturalItemsEveryMinute:r.naturalByMinute.every(ids=>ids.length),
      allPlayersUsedItems:g.coverage.itemActors.length===players,
      kion:g.coverage.allKionAcceptedAndDelivered&&g.kionAttempts===g.coverage.plannedKionSends
    };
    for(const [key,ok] of Object.entries(r.checks))if(!ok)report.requiredCoverageMissing.push(f.group+'-'+key);
    if(!g.coverage.allActorsMoved || !g.coverage.totalAcceptedItemCommands || !r.naturalByMinute.flat().length)
      report.errors.push('No mixed activity or incomplete actor coverage in room '+f.group);
    if(g.errors.length)report.errors.push('UI exceptions in room '+f.group+': '+g.errors.length);
    if(r.final.phase!=='playing'&&!(cell==='C'&&Date.parse(r.final.observedAt)-Date.parse(r.startup.startedAt)>=1200000))
      report.errors.push('Unexpected room end in '+f.group);
  }
  if(report.maintenance.measurementErrors.length)report.errors.push('Maintenance execution failed');
  if(!report.maintenance.coverage?.minuteExecutionObserved||!report.maintenance.coverage?.dailyGateObserved)
    report.requiredCoverageMissing.push('maintenance');
  if(mixedObservers.some(o=>o.stats.invalidScopes||o.stats.unreadableResponses||o.stats.kionSystemErrors||o.stats.droppedRows))
    report.errors.push('Mixed observer coverage or channel errors');
  if(observers.some(o=>!o.counts.signalJoinAcks||!o.counts.signalFrames||o.counts.signalSystemErrors||o.counts.droppedHttpRows||o.counts.droppedWebSocketRows))
    report.errors.push('Realtime or observer loss');
  report.requestFailures=observers.reduce((sum,o)=>sum+o.counts.requestFailures,0);
  await settingsProbes(fixtures[0],'after-observation');
  await Promise.all(actors.map(a=>a.page.screenshot({path:path.join(directory,'room-'+a.group+'-player-'+a.index+'.png'),animations:'disabled'})));
  report.status=report.errors.length||report.collectorErrors.length||report.requestFailures?'completed_with_measurement_errors':
    report.requiredCoverageMissing.length?'completed_with_coverage_gaps':'completed';
  console.log(JSON.stringify({status:report.status,missing:report.requiredCoverageMissing,
    rooms:report.rooms.map(r=>({phase:r.final.phase,coverage:r.gameplay.coverage,uiErrors:r.gameplay.errors.length}))}));
  if(report.status==='completed_with_measurement_errors')process.exitCode=1;
}

async function stopCollectors() {
  collectorsStopped=true;
  await Promise.allSettled(collectorTasks);
  if(report.memorySamples?.length){
    const first=report.memorySamples[0].events,last=report.memorySamples.at(-1).events;
    report.memoryDelta={oom:last.oom-first.oom,oom_kill:last.oom_kill-first.oom_kill,max:last.max-first.max};
    if(report.memoryDelta.oom_kill>0)report.errors.push('DB cgroup OOM kill observed');
  }
  if(databaseObserver)await databaseObserver.close();
}
async function stopProcess(child) {
  if(!child||child.exitCode!==null||child.signalCode!==null)return;
  child.kill('SIGTERM');
  const deadline=Date.now()+3000;
  while(child.exitCode===null&&child.signalCode===null&&Date.now()<deadline)await delay(50);
  if(child.exitCode===null&&child.signalCode===null){
    child.kill('SIGKILL');
    const killedDeadline=Date.now()+3000;
    while(child.exitCode===null&&child.signalCode===null&&Date.now()<killedDeadline)await delay(50);
  }
}

try {
  const fixtures=await createFixture();
  if(topology){
    assert.equal(new Set(fixtures.flatMap(f=>f.users.map(u=>u.id))).size,clientCount);
    assert.equal(new Set(fixtures.map(f=>f.room)).size,roomCount);
    report.limitations.push('SQL signal sampling covers the first room. Every room has HTTP and pre-filter socket counters. One mobile viewport per eight players. One emote attempt per room every 30 seconds. Shared prepared targets.');
  }
  fixtureState=fixtures[0];
  if (analyzePublicCache) {
    const analysisStarted=performance.now();
    report.publicCacheAnalyze={startedAt:new Date().toISOString(),tables:['public.wiki_pages','public.wiki_page_snapshots','public.wiki_snapshot_links'],completed:false};
    save();
    await sqlAsync('ANALYZE public.wiki_pages; ANALYZE public.wiki_page_snapshots; ANALYZE public.wiki_snapshot_links;');
    report.publicCacheAnalyze.completed=true;
    report.publicCacheAnalyze.finishedAt=new Date().toISOString();
    report.publicCacheAnalyze.elapsedMs=performance.now()-analysisStarted;
    save();
  }
  report.setupWitness=await jsonAsync(gameWitnessSql(fixtureState));
  assert.equal(report.setupWitness.freeWiki,true);assert.equal(report.setupWitness.phase,'waiting');
  assert.equal(report.setupWitness.session,null);assert.equal(report.setupWitness.candidateDocuments,0);
  createHttpProbe();await settingsProbes(fixtureState,dualRoomsMode?'before-dual-install':'before-browser');
  if(dualRoomsMode&&releasePackageManifest){
    const {dualRooms}=await import('./s5-load-dual-rooms.mjs');
    report.dualIntegration={arm:process.env.S5_DUAL_ARM,topology,pool:Number(process.env.S5_REST_POOL),
      seconds:Number(process.env.S5_DUAL_SECONDS||1200),fixtures:fixtures.map(f=>({group:f.group,...f.evidence})),
      selected:false,restored:false,externalPackageRestorationRequired:true,
      installScope:'Forward package already installed by the workflow; no experiment switch or install in this driver.'};
    const before=assertInstalledReleasePackage(container);
    assert.deepEqual(before,report.releasePackage);report.dualIntegration.packageBefore=before;
    report.dualIntegration.selected=true;save();
    try{
      const result=await dualRooms({fixtures,report,callRpc,admin,until,q,sqlAsync,jsonAsync,save,Connection,container,command});
      report.dualIntegration.outcome={status:result.status,failures:result.failures,selectionEligible:result.selectionEligible,
        qualificationScope:result.qualificationScope,naturalSelectionEligible:false,
        controlledSelectionEligible:result.controlledSelectionEligible};
      await settingsProbes(fixtureState,'after-observation');report.status=result.status;
      if(result.failures||(report.dualIntegration.seconds===1200&&!result.controlledSelectionEligible))process.exitCode=1;
    }finally{
      const after=assertInstalledReleasePackage(container);
      assert.deepEqual(after,before,'Controlled workload must retain exact package definitions, metadata and migration history');
      report.dualIntegration.packageAfter=after;report.dualIntegration.packageUnchanged=true;save();
    }
  }else if(dualRoomsMode){
    const {rouletteSwitch}=await import('./s5-load-roulette-switch.mjs');
    const {dualRooms}=await import('./s5-load-dual-rooms.mjs');
    const connection=new Connection('dual-rooms-switch');let switcher,primary;
    report.dualIntegration={arm:process.env.S5_DUAL_ARM,topology,pool:Number(process.env.S5_REST_POOL),
      seconds:Number(process.env.S5_DUAL_SECONDS||1200),fixtures:fixtures.map(f=>({group:f.group,...f.evidence})),
      selected:false,restored:false,connectionClosed:false};
    try{
      await connection.exec("SET application_name='s5_dual_proposal_switch';");
      switcher=await rouletteSwitch({connection,Connection,report,save});
      await switcher.select(process.env.S5_DUAL_ARM);report.dualIntegration.selected=true;save();
      await settingsProbes(fixtureState,'after-dual-install');
      const result=await dualRooms({fixtures,report,callRpc,admin,until,q,sqlAsync,jsonAsync,save,Connection,container,command});
      report.dualIntegration.outcome={status:result.status,failures:result.failures,selectionEligible:result.selectionEligible};
      await settingsProbes(fixtureState,'after-observation');
      report.status=result.status;
      if(result.failures||(report.dualIntegration.seconds===1200&&!result.selectionEligible))process.exitCode=1;
    }catch(error){
      primary=error;report.dualIntegration.primaryError={message:cleanError(error),sqlDiagnostic:cleanError(connection.stderr??'')};
      save();throw error;
    }finally{
      try{if(switcher){await switcher.close();report.dualIntegration.restored=report.switch.restored;save();}}
      catch(error){report.dualIntegration.restoreError=cleanError(error);report.errors.push('Dual proposal restoration: '+cleanError(error));
        process.exitCode=1;save();if(!primary)throw error;}
      finally{await connection.close();report.dualIntegration.connectionClosed=connection.closed;save();}
    }
  }else if(process.env.S5_ROOMS_HTTP==='1'){
    const {movementOnly}=await import('./s5-load-rooms-http.mjs');
    await movementOnly({fixtures,report,callRpc,admin,until,q,sqlAsync,jsonAsync,save});
    await settingsProbes(fixtureState,'after-observation');
    report.status='completed';
  }else if(process.env.S5_WAIT_ROOMS==='1'){
    const {measureRoomWait}=await import('./s5-load-room-wait.mjs');
    await measureRoomWait({fixtures,report,Connection,sqlAsync,jsonAsync,admin,callRpc,save,until,q,container,command});
    await settingsProbes(fixtureState,'after-observation');
    report.status='completed';
  }else{
  await buildFrontend();browser=await chromium.launch();
  const actors=[];
  for(const f of fixtures)for(let i=0;i<players;i++)actors.push(await setupBrowserActor(f,i));
  setPhase('route-setup');
  await Promise.all(actors.map(actor=>actor.page.goto(previewUrl+'/multiplayer/group-items/'+actor.room,{waitUntil:'domcontentloaded',timeout:45_000})));
  await Promise.all(actors.map(actor=>actor.page.locator('[data-product-group-phase="waiting"]').waitFor({state:'visible',timeout:30_000})));
  await until(()=>observers.every(observer=>observer.counts.signalJoinAcks>0&&observer.counts.activeSignalSubscriptions>0),'All real recipient-scoped signals subscriptions',30_000);
  report.preStartObservers=observers.map(observer=>observer.snapshot(Date.now()));
  assert.ok(observers.every(observer=>observer.counts.stateRequests===0),'No STATE warmup before actual UI start');
  report.preStartWitness=await jsonAsync(gameWitnessSql(fixtureState));
  // DOM sampling begins after navigation settles; network observers were already attached.
  report.collectorsStartedAt=new Date().toISOString();
  await startCollectors(fixtureState,actors);
  setPhase('startup');report.startClickedAt=new Date().toISOString();
  await Promise.all(actors.filter(a=>a.index===0).map(a=>a.page.getByRole('button',{name:'경기 시작',exact:true}).click({timeout:15_000})));
  await until(async()=>{
    const values=await Promise.all(actors.map(domSample));
    return values.every(value=>value.phase==='playing'&&value.articlePresent&&!value.readOnly&&!value.statusBanner);
  },'All clients ready with rendered documents',55_000);
  if(cell) {
    await runLoad(fixtures,actors);
  }else{
  report.startupWitness=await jsonAsync(gameWitnessSql(fixtureState));
  assert.equal(report.startupWitness.phase,'playing');assert.equal(report.startupWitness.freeWiki,true);
  assert.ok(report.startupWitness.members.every(member=>Number(member.progressVersion)===0));
  fixtureState.session=report.startupWitness.session;
  fixtureState.safeNavigationPages=[...new Set([...fixtureState.cached.map(document=>document.page),
    ...report.startupWitness.members.map(member=>String(member.page))])];
  assert.ok(fixtureState.safeNavigationPages.every(page=>fixtureState.documents.some(document=>document.page===page)));
  report.fixture.workloadSafeNavigationPages=fixtureState.safeNavigationPages;
  await verifyLostLinkClosure(fixtureState);
  // Controlled HTTP STATE/concurrent collector timing has its own DB-clock
  // intervals and is excluded from the parent scraper's 900-second epoch.
  setPhase('controlled-overlap'); report.controlledOverlap={}; save();
  await runPgssOverlapProbe({report:report.controlledOverlap,fixture:fixtureState,Connection,sqlAsync,jsonAsync,
    databaseUser,apiUrl:runtime.env.API_URL,includePgssText,onCheckpoint:save,
    onProgress:message=>console.log(message)});
  report.afterOverlapWitness=await jsonAsync(gameWitnessSql(fixtureState));
  assert.equal(report.afterOverlapWitness.phase,'playing');
  setPhase('maintenance-setup'); report.maintenance={};
  maintenance=await prepareMixedMaintenance({fixture:fixtureState,sqlAsync,makeConnection:name=>new Connection(name),
    report:report.maintenance,save});
  await maintenance.start();
  await until(()=>mixedObservers.every(observer=>observer.latest?.sessionId===fixtureState.session),
    'Four actual STATE inventory frames before mixed play',30000);
  workloadEpochMs=Date.now();report.workloadEpochMs=workloadEpochMs;report.measurementStartedAt=new Date(workloadEpochMs).toISOString();
  report.sessionStartedAt=report.startupWitness.startedAt;
  report.measurementStartOffsetFromSessionMs=workloadEpochMs-Date.parse(report.sessionStartedAt);
  setPhase('mixed');report.mixedGameplay={};captureObservers();save();
  await runMixedGameplay({actors,fixture:fixtureState,epochMs:workloadEpochMs,report:report.mixedGameplay,
    actions:report.actions,domSample,save});
  report.measurementEndedAt=new Date(report.mixedGameplay.windowEndedAtEpochMs).toISOString();
  report.observedWorkloadMs=report.mixedGameplay.observedMs;
  report.gameplayDrainEndedAt=new Date().toISOString();
  assert.ok(report.observedWorkloadMs>=MIXED_DURATION_MS && report.observedWorkloadMs<MIXED_DURATION_MS+5000,
    'Complete actual 900-second mixed observation window');
  setPhase('observation-ended');
  await maintenance.stop(); report.maintenance=maintenance.evidence;
  report.finalWitness=await jsonAsync(gameWitnessSql(fixtureState));
  await Promise.all(observers.map(observer=>observer.drain()));captureObservers();
  report.realRealtimeVerified=observers.every(observer=>observer.counts.signalJoinAcks>0&&observer.counts.signalFrames>0);
  if(!report.realRealtimeVerified)report.errors.push('Real product signal delivery not observed for all four clients');
  report.realtimeSystemErrors=observers.reduce((sum,observer)=>sum+observer.counts.signalSystemErrors,0);
  if(report.realtimeSystemErrors>0)report.errors.push('A matching Realtime channel reported a system error; inspect phase-scoped WebSocket evidence');
  report.singleflightWireObservations=observers.map((observer,actor)=>({actor,
    maxConcurrentStateRequests:observer.counts.maxConcurrentStateRequests,maxConcurrentRoomRequests:observer.counts.maxConcurrentRoomRequests,
    scope:'HTTP requests only; internal queued/coalesced attempts are not observable'}));
  report.requestFailures=observers.reduce((sum,observer)=>sum+observer.counts.requestFailures,0);
  report.successfulUiMoves=report.actions.filter(action=>action.operation==='normal_link'&&action.success).length;
  report.mixedCoverage=report.mixedGameplay.coverage;
  report.mixedCoverageGaps=report.mixedGameplay.coverageGaps;
  report.mixedGameplayErrors=report.mixedGameplay.errors;
  report.mixedCoverage.naturalItemsConsumed=report.finalWitness.consumedGrantEvents.filter(event=>event.automaticChild===false).length-
    report.afterOverlapWitness.consumedGrantEvents.filter(event=>event.automaticChild===false).length;
  const allConsumedInWindow=report.finalWitness.consumedGrantEvents.filter(event=>Date.parse(event.consumedAt)>=workloadEpochMs&&
    Date.parse(event.consumedAt)<report.mixedGameplay.windowEndedAtEpochMs);
  const consumedInWindow=allConsumedInWindow.filter(event=>event.automaticChild===false);
  report.mixedCoverage.automaticChildGrantsConsumedInWindow=allConsumedInWindow.filter(event=>event.automaticChild===true).length;
  report.mixedCoverage.allGrantsConsumedInWindow=allConsumedInWindow.length;
  report.mixedCoverage.naturalItemsConsumedInWindow=consumedInWindow.length;
  report.mixedGameplay.itemConsumptionByMinute=Array.from({length:15},(_,minute)=>{
    const events=consumedInWindow.filter(event=>Math.floor((Date.parse(event.consumedAt)-workloadEpochMs)/60000)===minute);
    return {minute,consumed:events.length,itemIds:[...new Set(events.map(event=>event.itemId))]};
  });
  report.mixedCoverage.minutesWithItemConsumption=report.mixedGameplay.itemConsumptionByMinute.filter(row=>row.consumed>0).map(row=>row.minute);
  if(report.mixedCoverage.minutesWithItemConsumption.length<15)report.mixedCoverageGaps.push(
    'Natural item grants were consumed in '+report.mixedCoverage.minutesWithItemConsumption.length+
    ' of 15 minute buckets. This does not establish continuous item load; inspect retained inventory and per-minute evidence.');
  const overlap=report.controlledOverlap.coverage??{};
  report.coverageChecks={
    actual900Seconds:report.observedWorkloadMs>=MIXED_DURATION_MS,
    fourActorsMoved:report.mixedCoverage.allActorsMoved,
    fourActorsMovedEachMinute:report.mixedCoverage.allActorsMovedEachMinute,
    acceptedItemCommands:report.mixedCoverage.totalAcceptedItemCommands>0,
    naturalItemsConsumed:report.mixedCoverage.naturalItemsConsumedInWindow>0,
    naturalItemsConsumedEachMinute:report.mixedCoverage.minutesWithItemConsumption.length===15,
    allPlannedKionAcknowledgedAndDelivered:report.mixedGameplay.kionAttempts===30&&report.mixedCoverage.allKionAcceptedAndDelivered,
    controlledPhaseCompleted:report.controlledOverlap.status==='completed',
    validFourStateComparisonPairs:Number(overlap.validFourStatePairs)>=3,
    actualOverlapDemonstrated:Number(overlap.validFourStateOverlapRounds)>=3&&overlap.allFourActorsObservedOverlapping===true,
    actualOverlapRequired:includePgssText,
    maintenanceMinuteExecutionObserved:report.maintenance.coverage?.minuteExecutionObserved===true,
    maintenanceDailyGateObserved:report.maintenance.coverage?.dailyGateObserved===true,
    maintenanceCronStartupObserved:report.maintenance.driver!=='pg_cron'||report.maintenance.coverage?.pgCronStartupObserved===true,
  };
  // The fast no-text collector can finish before the unchanged STATE begins.
  // Its measured non-overlap is a comparator result, not proof of interference.
  const requiredCoverage=['actual900Seconds','fourActorsMoved','fourActorsMovedEachMinute','acceptedItemCommands','naturalItemsConsumed','naturalItemsConsumedEachMinute',
    'allPlannedKionAcknowledgedAndDelivered','controlledPhaseCompleted','validFourStateComparisonPairs',
    'maintenanceMinuteExecutionObserved','maintenanceDailyGateObserved','maintenanceCronStartupObserved',
    ...(includePgssText?['actualOverlapDemonstrated']:[])];
  report.requiredCoverageMissing=requiredCoverage.filter(name=>!report.coverageChecks[name]);
  report.coverageStatus=report.requiredCoverageMissing.length?'coverage_gaps':'required_coverage_complete';
  if(!report.mixedCoverage.allActorsMoved)report.errors.push('At least one client completed no ordinary UI movement during 900 seconds');
  if(report.finalWitness.phase!=='playing')report.errors.push('The fixture ended before the 15-minute workload completed');
  if(report.mixedGameplayErrors.length)report.errors.push('Mixed gameplay contained recorded UI/transport errors; inspect mixedGameplay.errors');
  if(report.maintenance.measurementErrors?.length)report.errors.push('Scheduled maintenance reported execution errors; inspect maintenance.measurementErrors');
  if(mixedObservers.some(observer=>observer.stats.invalidScopes||observer.stats.unreadableResponses||observer.stats.kionSystemErrors||observer.stats.droppedRows))
    report.errors.push('Mixed passive observer recorded a scope, metadata, Kion channel or evidence limit error');
  await settingsProbes(fixtureState,'after-observation');
  for(const actor of actors)await actor.page.screenshot({path:path.join(directory,'actor-'+actor.index+'-final.png'),animations:'disabled'}).catch(error=>{
    report.errors.push('Final screenshot: '+cleanError(error));
  });
  report.status=report.errors.length||report.collectorErrors.length||report.requestFailures?'completed_with_measurement_errors':
    report.coverageStatus==='coverage_gaps'?'completed_with_coverage_gaps':'completed';
  if(report.status!=='completed')process.exitCode=1;
  }
  }
}catch(error){
  report.status='diagnostic_failed';report.errors.push(cleanError(error));console.error(cleanError(error.stack));process.exitCode=1;
}finally{
  setPhase('cleanup');
  if(maintenance){try{await maintenance.stop();report.maintenance=maintenance.evidence;}catch(error){report.errors.push('Maintenance cleanup: '+cleanError(error));report.status='cleanup_failed';process.exitCode=1;}}
  try{await stopCollectors();}catch(error){report.collectorErrors.push({name:'cleanup',error:cleanError(error)});}
  for(const observer of observers){await observer.drain().catch(()=>{});}
  captureObservers();
  for(const observer of observers)observer.stop();
  for(const observer of mixedObservers){await observer.drain().catch(()=>{});observer.stop();}
  for(const context of contexts)await context.close().catch(()=>{});
  if(browser)await browser.close().catch(()=>{});
  for(const child of [...processes])await stopProcess(child);
  if(buildDirectory)fs.rmSync(buildDirectory,{recursive:true,force:true,maxRetries:3,retryDelay:100});
  for(const connection of [...activeConnections])await connection.close().catch(()=>{});
  try{
    if(probeOwnedHash){
      assert.equal(functionHash(probeSignature),probeOwnedHash,'Only remove the helper definition created by this script');
      sql(`DROP FUNCTION ${probeSignature}; NOTIFY pgrst,'reload schema';`);
      assert.equal(sql(`SELECT to_regprocedure(${q(probeSignature)}) IS NULL;`),'t');report.temporaryHttpProbe.removed=true;
    }
    assert.equal(functionHash(navigationSignature),report.originalNavigationSha256);report.originalNavigationUnchanged=true;
    report.catalogAfter=json(relevantCatalogSql);assert.deepEqual(report.catalogAfter,report.catalogBefore);report.catalogUnchanged=true;
    report.schemaFingerprintAfter=sql(schemaFingerprintSql);assert.equal(report.schemaFingerprintAfter,report.schemaFingerprintBefore);report.schemaUnchanged=true;
    report.collectorsStopped=collectorsStopped&&[...activeConnections].length===0;
    report.childProcessesRemaining=[...processes].filter(child=>child.exitCode===null&&child.signalCode===null).length;
    assert.equal(report.childProcessesRemaining,0);assert.equal(report.collectorsStopped,true);
  }catch(error){report.status='cleanup_failed';report.errors.push(cleanError(error));process.exitCode=1;}
  if(report.status.startsWith('completed')&&(report.collectorErrors.length||report.errors.length)){report.status='completed_with_measurement_errors';process.exitCode=1;}
  clearTimeout(watchdog);report.finishedAt=new Date().toISOString();report.elapsedMs=performance.now()-started;save();
  console.log(JSON.stringify({status:report.status,elapsedMs:Math.round(report.elapsedMs),errors:report.errors,collectorErrors:report.collectorErrors,
    requestFailures:report.requestFailures??null,artifact:artifactDirectory+'/report.json'}));
}

