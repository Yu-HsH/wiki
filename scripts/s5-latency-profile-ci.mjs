// Diagnostic only: exact DB77 in a fresh, pinned, disposable GitHub Actions stack.
// No hosted endpoint, DB/container/workdir override or migration.
// Default mode leaves functions unchanged; explicit --link-index-ab applies and restores one guarded local candidate.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { createClient } from "@supabase/supabase-js";
import { parse, serialize } from "parse5";
import { buildSearchDocument } from "../supabase/functions/duel-search/document.mjs";
import { readLinkSections } from "../supabase/functions/duel-search-v4/sections.mjs";
import { EXPECTED_IMAGE, EXPECTED_IMAGE_ID, repoRoot } from "./supabase-runtime-common.mjs";
import { itemRaceBrowserRuntime } from "./item-race-review-runtime.mjs";

const reviewAB = process.argv.slice(2).includes("--link-index-ab");
assert.deepEqual(process.argv.slice(2), reviewAB ? ["--local-only", "--link-index-ab"] : ["--local-only"]);
assert.equal(process.env.CI, "true");
assert.equal(process.env.GITHUB_ACTIONS, "true");
assert.ok(process.env.RUNNER_TEMP, "Disposable Actions runner required");
assert.ok(!process.env.DOCKER_HOST || process.env.DOCKER_HOST === "unix:///var/run/docker.sock");
assert.ok(!process.env.DOCKER_CONTEXT || process.env.DOCKER_CONTEXT === "default");
const runtime = itemRaceBrowserRuntime(false);
const container = "supabase_db_wiki-packet13-r2-clean158";
assert.equal(runtime.container, container);
assert.equal(runtime.env.API_URL, "http://127.0.0.1:54321");
const artifactDirectory = reviewAB ? "test-results/s5-latency-profile-ab" : "test-results/s5-latency-profile";
const directory = path.join(repoRoot, artifactDirectory);
fs.mkdirSync(directory, { recursive: true });
const q = value => "'" + String(value).replaceAll("'", "''") + "'";
const ident = value => '"' + String(value).replaceAll('"', '""') + '"';
const hash = value => createHash("sha256").update(value).digest("hex");
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const started = performance.now();
const report = {
  version: 4, mode: reviewAB ? "local-link-index-ab" : "db77-baseline", startedAt: new Date().toISOString(), status: "running",
  sourceCommit: spawnSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, encoding: "utf8" }).stdout.trim(),
  sourceTree: spawnSync("git", ["rev-parse", "HEAD^{tree}"], { cwd: repoRoot, encoding: "utf8" }).stdout.trim(),
  dirtyPaths: spawnSync("git", ["status", "--short"], { cwd: repoRoot, encoding: "utf8" }).stdout.trim(),
  scope: "Disposable local DB77; diagnostic observations, not a latency acceptance gate",
  limitations: [
    "Synthetic 50/1500-link documents, four real local Auth accounts per match. One fixture is measured at a time; two local matches may coexist. This is not a production workload replay.",
    "New-backend first execution is not a cold OS/shared-buffer cache. HTTP PostgREST pool backend assignment is not controlled.",
    "HTTP times include local client/PostgREST/serialization; direct SQL clock times exclude connection establishment and returned-body transfer.",
    "The captured settings and PGOPTIONS work_mem/jit/statement_timeout describe direct psql sessions; PostgREST pool settings are not asserted identical. Do not treat HTTP minus SQL time as pure transport cost.",
    "Initial uninstrumented STATE precedes search-index preparation; instrumented STATE follows preparation. Their timing difference does not isolate profiling overhead.",
    "Internal stage probes run as the existing function owner with real actor claims; HTTP requests exercise authenticated public RPC grants.",
    "Free-wiki runtime is pinned after ordinary public create/join/ready/start. This is not a free-wiki candidate-selection/countdown test.",
    "First prepare means search-index insertion into an existing immutable HTML document; Wikipedia network fetch/Edge compute is excluded.",
    "Function and nested-statement profiling adds overhead. Instrumented results are kept separate from the initial uninstrumented HTTP samples.",
    "Function total times and nested SQL execution times are inclusive: do not sum parents and children. SQL functions may inline and be absent from function statistics.",
    "HTTP cumulative function counters can lag across phases despite a flush-interval delay; coverage checks are lower bounds. Direct SQL records same-transaction before/after deltas of backend-local function counters, which can otherwise include earlier unflushed transactions.",
    "Two local matches can remain active. Global cumulative deltas can include delayed counters or background work from either fixture; transaction-local counters identify each direct probe separately.",
    "Active link-index blocks convert naturally supplied, unconsumed fixture grants to normal link_index, then activate them through the real authenticated public action. Between blocks only these fixtures' old windows are expired and their supply schedule is advanced. New public windows retain the real 20-second duration; every measured response validates the active window and exact link count.",
    "No production-sized background wiki cache is seeded: this isolates the active link-index branch from the roughly million-row cache cardinality question.",
    "When A/B is explicitly enabled, whole-RPC measurements run in fixed baseline-then-candidate order with new authentic windows/supply history. Separate paired navigation samples alternate both implementations with an identical frozen member/frame/p_at; this isolates the changed function, not end-to-end HTTP.",
    "Shared buffers, CPU quota and RAM are those of the isolated runner, not the hosted free plan. No paid-plan conclusion follows from this alone.",
    "No external load, browser paint, Realtime delivery or artificially held locks are included. Timing samples are small diagnostic samples."
  ], methodologySources: ["https://www.postgresql.org/docs/17/monitoring-stats.html"], fixtures: [], phases: [], errors: []
};
const save = () => fs.writeFileSync(path.join(directory, "report.json"), JSON.stringify(report, null, 2) + "\n");
const cleanError = error => String(error?.message ?? error).replace(/\beyJ[\w-]*\.[\w-]+\.[\w-]+\b/g, "[JWT]").slice(-2500);
const activeConnections = new Set();
const watchdog = setTimeout(() => {
  report.status = "diagnostic_budget_exceeded"; report.errors.push("570-second script budget exhausted"); save();
  for (const connection of activeConnections) connection.child.kill("SIGTERM");
  process.exit(124);
}, 570_000);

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

let databaseUser = "postgres";
const psqlArgs = () => ["exec", "-i", "--user", "postgres", "--env",
  "PGOPTIONS=-c app.s5_latency_profile=local-only -c plpgsql.check_asserts=on -c statement_timeout=8s -c idle_in_transaction_session_timeout=15s -c work_mem=2184kB -c jit=off" +
    (reviewAB ? " -c app.s5_link_index_review=local-only" : ""),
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
assert.equal(report.migrations.length, 77);
assert.equal(report.migrations.at(-1), "20261201094219");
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

const stateName = "get_group_items_product_state_v1";
const roomName = "get_group_items_product_room_v1";
const documentName = "get_group_items_product_document_v1";
const admin = createClient(runtime.env.API_URL, runtime.env.SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const token = randomUUID().replaceAll("-", "").slice(0, 10);
const stateArgs = f => ({ p_room: f.room, p_session: f.session, p_binding: f.binding });
async function rpc(user, name, args) {
  const begin = performance.now();
  try {
    const response = await user.client.rpc(name, args).abortSignal(AbortSignal.timeout(10_000));
    return { elapsedMs: performance.now() - begin, data: response.data, error: response.error ?
      { code: response.error.code, message: cleanError(response.error) } : null };
  } catch (error) { return { elapsedMs: performance.now() - begin, data: null, error: { code: "FETCH_FAILED", message: cleanError(error) } }; }
}
async function requiredRpc(user, name, args) {
  const result = await rpc(user, name, args); assert.equal(result.error, null, name + ": " + JSON.stringify(result.error)); return result.data;
}
function brief(result) {
  return { elapsedMs: Number(result.elapsedMs.toFixed(3)), error: result.error,
    code: result.data?.body?.code ?? result.data?.code ?? null, responseBytes: Buffer.byteLength(JSON.stringify(result.data)) };
}
function summarize(samples) {
  const values = samples.map(s => s.elapsedMs).sort((a, b) => a - b);
  const pct = p => values.length ? values[Math.min(values.length - 1, Math.ceil(values.length * p) - 1)] : null;
  return { count: samples.length, errors: samples.filter(s => s.error).length, minMs: values[0] ?? null,
    medianMs: values.length ? (values[Math.floor((values.length - 1) / 2)] + values[Math.floor(values.length / 2)]) / 2 : null,
    p95Ms: pct(.95), maxMs: values.at(-1) ?? null };
}
function navigationWitness(body) {
  const window = body?.linkIndex;
  return { windowId: window?.windowId, tier: window?.tier, snapshotId: window?.snapshotId,
    progressVersion: window?.progressVersion, expiresAt: window?.expiresAt, entries: window?.entries?.length,
    frameSnapshotId: body?.self?.currentSnapshotId, frameProgressVersion: body?.self?.progressVersion };
}
function navigationError(f, witness, actor) {
  const expected = f.activeLinkWindows?.get(actor);
  const valid = expected && witness?.windowId === expected.windowId && witness.tier === "normal" && witness.entries === f.linkCount &&
    witness.snapshotId === witness.frameSnapshotId && String(witness.progressVersion) === String(witness.frameProgressVersion) &&
    Date.parse(witness.expiresAt) > Date.now();
  return valid ? null : { code: "LINK_INDEX_BRANCH_NOT_ACTIVE", message: "Missing, expired, changed-frame or wrong-cardinality link_index window" };
}
async function httpPhase(f, name, concurrency, waves, argsFor, expectedCode, requireLinkIndex = false) {
  const phase = { fixture: f.label, variant: databaseVariant, type: "http", name, concurrency, waves, instrumented: profiling,
    startDocumentSearchIndexPrepared: Boolean(f.indexed), requireLinkIndex, expectedLinkCount: requireLinkIndex ? f.linkCount : null, samples: [] };
  report.phases.push(phase); console.log(`PROFILE ${f.label} ${name} concurrency=${concurrency}`);
  for (let wave = 0; wave < waves; wave++) {
    const results = await Promise.all(f.users.slice(0, concurrency).map((user, index) => rpc(user, name, argsFor(user, index))));
    results.forEach((result, index) => {
      const sample = brief(result); sample.wave = wave; sample.actor = index;
      if (!sample.error && expectedCode && sample.code !== expectedCode) sample.error = { code: "UNEXPECTED_BODY", message: String(sample.code) };
      if (requireLinkIndex && !sample.error) {
        sample.navigation = navigationWitness(result.data?.body);
        sample.error = navigationError(f, sample.navigation, f.users[index].id);
      }
      phase.samples.push(sample);
    });
    if (phase.samples.some(s => s.error)) break; // preserve timeout evidence; do not amplify a failing fixture
  }
  phase.summary = summarize(phase.samples);
  phase.validSummary = summarize(phase.samples.filter(sample => !sample.error)); save(); return phase;
}

async function fixture(linkCount, fixtureIndex) {
  const f = { label: `links-${linkCount}`, linkCount, users: [], binding: {
    namespace: "ink-s4-product", schemaVersion: "candidate-v3", rulesVersion: "ink-s5-test-v1",
    catalogVersion: "ink-s5-test-v1", modePolicyVersion: "wikipedia-s5-test-v1", policyDigest: hash(token + linkCount) } };
  const pages = Array.from({ length: linkCount + 2 }, (_, i) => ({ id: randomUUID(), publicId: randomUUID(),
    page: String(98000000 + fixtureIndex * 10000 + i), revision: String(1000 + i), title: `Latency ${token} ${linkCount} page ${i}` }));
  f.pages = pages.slice(0, 3);
  for (let i = 0; i < 3; i++) {
    const page = pages[i], destinations = [pages[i === 0 ? 1 : 0], ...pages.slice(3)].slice(0, linkCount);
    page.destinations = destinations;
    const raw = '<div class="mw-parser-output"><h2>연결 문서</h2>' + destinations.map((d, n) =>
      `<p>항목 ${n}의 본문과 연결 정보를 확인합니다. <a href="/wiki/${encodeURIComponent(d.title)}">${d.title}</a> 관련 설명입니다.</p>`).join("") + "</div>";
    const indexed = buildSearchDocument(raw, { currentTitle: page.title, links: destinations.map(d => ({ title: d.title, pageId: d.page })) }, { parse, serialize });
    page.html = indexed.documentHtml; page.nodes = indexed.textNodes;
    const sections = readLinkSections(page.html, parse);
    page.sections = Object.fromEntries(destinations.map(d => [d.page, sections[d.title] ?? "본문"]));
  }
  for (let i = 0; i < 4; i++) {
    const username = `lat_${token}_${fixtureIndex}_${i}`, email = username + "@local.test", password = "Local-" + randomUUID() + "!";
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { username, nickname: "Latency " + i } });
    assert.equal(created.error, null, "Local Auth account creation");
    const client = createClient(runtime.env.API_URL, runtime.env.ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
    let signed;
    for (let attempt = 0; attempt < 3; attempt++) { signed = await client.auth.signInWithPassword({ email, password });
      if (!signed.error && signed.data?.session) break; await delay(500 * (attempt + 1)); }
    assert.equal(signed.error, null, "Local Auth sign-in"); assert.ok(signed.data?.session);
    f.users.push({ id: created.data.user.id, client });
    sql(`INSERT INTO public.profiles(id,username,nickname,synthetic_email) VALUES(${q(created.data.user.id)},${q(username)},${q("Latency " + i)},${q(email)}) ON CONFLICT(id) DO NOTHING;`);
  }
  const b = q(JSON.stringify(f.binding));
  sql(`BEGIN;
    INSERT INTO public.wiki_pages(page_id,canonical_title) VALUES ${pages.map(p => `(${q(p.page)},${q(p.title)})`).join(",")};
    INSERT INTO public.wiki_page_snapshots(id,page_id,revision_id,canonical_title_snapshot) VALUES
      ${pages.slice(0, 15).map(p => `(${[p.publicId, p.page, p.revision, p.title].map(q).join(",")})`).join(",")};
    INSERT INTO public.wiki_snapshot_links(snapshot_id,target_page_id,target_revision_id,target_title_snapshot,link_text,ordinal) VALUES
      ${f.pages.flatMap(p => p.destinations.map((d, n) => `(${[p.publicId, d.page, d.revision, d.title, d.title].map(q).join(",")},${n})`)).join(",")};
    SET LOCAL ROLE ink_product_owner;
    INSERT INTO ink_product.wiki_snapshots(id,page_id,revision_id,canonical_title,wiki_snapshot_id) VALUES
      ${f.pages.map(p => `(${[p.id, p.page, p.revision, p.title, p.publicId].map(q).join(",")})`).join(",")};
    INSERT INTO ink_product.wiki_documents(snapshot_id,document_html,document_digest) VALUES
      ${f.pages.map(p => `(${q(p.id)},${q(p.html)},${q(hash(p.html))})`).join(",")};
    INSERT INTO ink_product.wiki_links(snapshot_id,page_id,canonical_title,aliases) VALUES
      ${[[0, 1], [1, 0], [1, 2], [2, 0]].map(([from, to]) => `(${q(pages[from].id)},${q(pages[to].page)},${q(pages[to].title)},'{}')`).join(",")};
    INSERT INTO ink_product.policies VALUES(${b}::jsonb,3,8,1500,${q(pages[0].id)},${q(pages[2].id)});
    INSERT INTO ink_product.wiki_course_pages VALUES ${f.pages.map(p => `(${b}::jsonb,${q(p.page)},${q(p.id)})`).join(",")};
    INSERT INTO ink_product.s5_phase1_policies_v1 VALUES(${b}::jsonb,'s5-phase1-20261113-v1');
    INSERT INTO ink_product.s5_phase2_policies_v1 VALUES(${b}::jsonb);
    INSERT INTO ink_product.s5_phase3_policies_v1 VALUES(${b}::jsonb);
    INSERT INTO ink_product.entry_policy_v1 VALUES('review',${b}::jsonb,true,1,'group-3-8-20m-third-120s-v1')
      ON CONFLICT(channel) DO UPDATE SET binding=excluded.binding,admission_enabled=true;
    COMMIT;`);
  const roomAction = (user, operation, expected = null, payload = {}) => requiredRpc(user, "act_group_items_product_room_v1",
    { p_operation: operation, p_room: ["create", "join"].includes(operation) ? null : f.room,
      p_request: randomUUID(), p_expected_version: expected, p_binding: f.binding, p_payload: payload });
  const created = await roomAction(f.users[0], "create"); assert.equal(created.ok, true); f.room = created.roomId;
  const code = sql(`SELECT code FROM ink_product.rooms WHERE id=${q(f.room)};`);
  const version = () => sql(`SELECT version::text FROM ink_product.rooms WHERE id=${q(f.room)};`);
  for (let i = 0; i < f.users.length; i++) {
    if (i) assert.equal((await roomAction(f.users[i], "join", null, { roomCode: code })).ok, true);
    assert.equal((await roomAction(f.users[i], "ready", version())).ok, true);
  }
  const startResult = await roomAction(f.users[0], "start", version()); assert.equal(startResult.ok, true);
  f.session = sql(`SELECT session_id FROM ink_product.rooms WHERE id=${q(f.room)};`);
  sql(`BEGIN; SET LOCAL ROLE ink_product_owner; UPDATE ink_product.rooms SET free_wiki=true WHERE id=${q(f.room)};
    INSERT INTO ink_product.free_wiki_pages_v1(room_id,page_id,snapshot_id) VALUES
      ${f.pages.map(p => `(${q(f.room)},${q(p.page)},${q(p.id)})`).join(",")}; COMMIT;`);
  report.fixtures.push({ label: f.label, room: f.room, session: f.session, members: 4, linkCount,
    publicCachedSnapshots: Math.min(15, pages.length), sourceDocuments: f.pages.map(p => ({ page: p.page,
      bytes: Buffer.byteLength(p.html), textNodes: p.nodes.length, linkCount: p.destinations.length, sha256: hash(p.html) })) });
  save(); return f;
}

let profiling = false, databaseVariant = "db77", reviewConnection, originalNavigation;
const originalSettings = {};
const navigationSignature = "ink_product_engine.ink_s5_navigation_state_v1(uuid,ink_product_engine.ink_members_v1,timestamp with time zone)";
const functionCountersSql = `SELECT coalesce(jsonb_agg(jsonb_build_object('id',funcid::text,'function',schemaname||'.'||funcname,
  'calls',calls,'totalMs',total_time,'selfMs',self_time) ORDER BY self_time DESC),'[]'::jsonb)
  FROM pg_stat_xact_user_functions WHERE calls>0 AND (schemaname IN('public','ink_product','ink_product_engine','ink_product_events')
    OR funcname='s5_navigation_state_baseline_v1');`;
const navigationMetadata = () => json(`SELECT jsonb_build_object('definition',pg_get_functiondef(p.oid),
  'sha256',encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex'),'metadata',to_jsonb(p)-'prosrc')
  FROM pg_proc p WHERE p.oid=${q(navigationSignature)}::regprocedure;`);
const reviewDataWitness = () => json("SELECT jsonb_object_agg(name,witness) FROM (" +
  ["ink_s5_navigation_windows_v1", "ink_s4_effects_v1", "ink_s5_search_documents_v1"].map(table =>
    `SELECT ${q(table)} AS name,jsonb_build_object('rows',count(*),'sha256',
      encode(sha256(convert_to(coalesce(string_agg(to_jsonb(t)::text,E'\\n' ORDER BY to_jsonb(t)::text),''),'UTF8')),'hex')) AS witness
      FROM ink_product_engine.${ident(table)} t`).join(" UNION ALL ") + ") w;");
function functionsSnapshot() {
  return json(`SELECT coalesce(jsonb_agg(jsonb_build_object('id',funcid::text,'function',schemaname||'.'||funcname,
    'calls',calls,'totalMs',total_time,'selfMs',self_time)),'[]'::jsonb) FROM pg_stat_user_functions
    WHERE schemaname IN('public','ink_product','ink_product_engine','ink_product_events');`);
}
function statementsSnapshot() {
  return json(`SELECT coalesce(jsonb_agg(jsonb_build_object('id',userid||'/'||queryid::text||'/'||toplevel,
    'query',left(query,1800),'topLevel',toplevel,'calls',calls,'plans',plans,'execMs',total_exec_time,'planMs',total_plan_time,
    'sharedHits',shared_blks_hit,'sharedReads',shared_blks_read,'tempReads',temp_blks_read,'tempWrites',temp_blks_written)),'[]'::jsonb)
    FROM ${ident(statsSchema)}.pg_stat_statements WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database())
    AND (query ILIKE '%ink_product%' OR query ILIKE '%group_items_product%')
    AND query NOT ILIKE '%pg_stat%' AND query NOT ILIKE '%request.jwt%';`);
}
function delta(before, after, fields, order) {
  const previous = new Map(before.map(row => [row.id, row]));
  return after.map(row => { const old = previous.get(row.id) ?? {}; const result = { ...row };
    for (const field of fields) result[field] = row[field] - (old[field] ?? 0); return result;
  }).filter(row => row.calls > 0 || row.plans > 0).sort((a, b) => b[order] - a[order]);
}
async function profiledPhase(f, name, operation) {
  const firstPhase = report.phases.length;
  const before = { functions: functionsSnapshot(), statements: statementsSnapshot() };
  const begin = performance.now(); await operation();
  // HTTP backends are idle after awaited RPCs; allow the stats flush interval.
  // Direct backends explicitly request a flush and exit before this snapshot.
  await delay(1200);
  const after = { functions: functionsSnapshot(), statements: statementsSnapshot() };
  const functions = delta(before.functions, after.functions, ["calls", "totalMs", "selfMs"], "selfMs");
  const expected = new Map();
  for (const phase of report.phases.slice(firstPhase).filter(p => p.type === "http")) {
    const functionName = phase.name === "trusted-prepare-search-index" ? "prepare_s5_wiki_document_v1" : phase.name;
    expected.set(functionName, (expected.get(functionName) ?? 0) + phase.samples.filter(s => !s.error).length);
  }
  const coverage = [...expected].map(([functionName, count]) => {
    const observed = functions.filter(row => row.function === "public." + functionName).reduce((sum, row) => sum + row.calls, 0);
    return { function: "public." + functionName, expectedSuccessfulCallsAtLeast: count, observedCalls: observed, completeLowerBound: observed >= count };
  });
  report.phases.push({ fixture: f.label, variant: databaseVariant, name, type: "database-statistics", instrumented: true,
    elapsedMs: performance.now() - begin, functionCounterCoverage: coverage, functions,
    statements: delta(before.statements, after.statements, ["calls", "plans", "execMs", "planMs", "sharedHits", "sharedReads", "tempReads", "tempWrites"], "execMs") });
  save();
}
async function directStage(f, name, expression, role, expectedCode = null, requireLinkIndex = false) {
  const phase = { fixture: f.label, variant: databaseVariant, name, type: "direct-sql", instrumented: true, role,
    requireLinkIndex, expectedLinkCount: requireLinkIndex ? f.linkCount : null,
    description: "Fresh backend first execution followed by eight executions on that same backend. elapsedMs brackets the target function; clientRoundTripMs also includes before/after diagnostic counter queries.", samples: [] };
  report.phases.push(phase);
  const connection = new Connection(f.label + " " + name);
  try {
    await connection.exec("SET track_functions='all'; SET pg_stat_statements.track='all'; SET pg_stat_statements.track_planning=on;");
    phase.backend = JSON.parse(await connection.exec("SELECT jsonb_build_object('pid',pg_backend_pid(),'work_mem',current_setting('work_mem'),'jit',current_setting('jit'),'statement_timeout',current_setting('statement_timeout'),'plan_cache_mode',current_setting('plan_cache_mode'));"));
    for (let i = 0; i < 9; i++) {
      const claims = JSON.stringify({ sub: f.users[0].id, role: "authenticated" });
      const wall = performance.now();
      const lines = (await connection.exec(`BEGIN; ${functionCountersSql} SET LOCAL ROLE ${ident(role)};
        SET LOCAL request.jwt.claims=${q(claims)}; SET LOCAL request.jwt.claim.sub=${q(f.users[0].id)};
        WITH beginning AS MATERIALIZED (SELECT clock_timestamp() AS at),
          body AS MATERIALIZED (SELECT to_jsonb(${expression}) AS value FROM beginning),
          ending AS MATERIALIZED (SELECT clock_timestamp() AS at FROM body)
        SELECT jsonb_build_object('elapsedMs',extract(epoch FROM (ending.at-beginning.at))*1000,
          'responseBytes',octet_length(body.value::text),'code',coalesce(body.value->'body'->>'code',body.value->>'code'),
          'navigation',jsonb_build_object(
            'windowId',coalesce(body.value->'body',body.value)->'linkIndex'->>'windowId',
            'tier',coalesce(body.value->'body',body.value)->'linkIndex'->>'tier',
            'snapshotId',coalesce(body.value->'body',body.value)->'linkIndex'->>'snapshotId',
            'progressVersion',coalesce(body.value->'body',body.value)->'linkIndex'->>'progressVersion',
            'expiresAt',coalesce(body.value->'body',body.value)->'linkIndex'->>'expiresAt',
            'entries',jsonb_array_length(coalesce(body.value->'body',body.value)->'linkIndex'->'entries'),
            'frameSnapshotId',coalesce(body.value->'body',body.value)->'self'->>'currentSnapshotId',
            'frameProgressVersion',coalesce(body.value->'body',body.value)->'self'->>'progressVersion'))
        FROM beginning,body,ending;
        RESET ROLE;
        ${functionCountersSql}
        COMMIT;`)).split("\n");
      assert.equal(lines.length, 3, "Function counters before, target timing, function counters after");
      const result = JSON.parse(lines[1]);
      result.functionStatsRawBefore = JSON.parse(lines[0]); result.functionStatsRawAfter = JSON.parse(lines[2]);
      result.functionStats = delta(result.functionStatsRawBefore, result.functionStatsRawAfter, ["calls", "totalMs", "selfMs"], "selfMs");
      result.functionCounterMode = "same-transaction-before-after-delta";
      result.clientRoundTripMs = performance.now() - wall;
      result.iteration = i; result.temperature = i === 0 ? "new-backend-first" : "same-backend-repeat";
      if (expectedCode && result.code !== expectedCode) result.error = { code: "UNEXPECTED_BODY", message: String(result.code) };
      if (requireLinkIndex && !result.error) result.error = navigationError(f, result.navigation, f.users[0].id);
      phase.samples.push(result); if (result.error) break;
    }
    await connection.exec("SELECT pg_stat_force_next_flush();");
  } catch (error) { phase.samples.push({ error: { code: "DIRECT_SQL_FAILED", message: cleanError(error) }, elapsedMs: null }); }
  finally { await connection.close(); }
  phase.first = phase.samples[0]; phase.rejectedSamples = phase.samples.filter(sample => sample.error).length;
  phase.validatedSampleCount = phase.samples.length - phase.rejectedSamples;
  phase.warm = summarize(phase.samples.slice(1).filter(s => s.elapsedMs !== null && !s.error)); save();
}

async function activateLinkIndex(f, users, block) {
  // Fixture preparation only: retain authentic grant supply/consumption and public activation.
  // Expire prior fixture windows instead of extending the lifetime of measured windows.
  const r = q(f.room), s = q(f.session);
  const nextRound = Number(sql(`SELECT coalesce(max(closed_through_round),0)+1 FROM ink_product_engine.ink_supply_rounds_v1 WHERE session_id=${s};`));
  assert.ok(nextRound < 45, "Navigation fixture stays far from the match deadline");
  const age = 20 + (nextRound - 1) * 25 + 1;
  sql(`BEGIN; SET LOCAL ROLE ink_product_owner;
    UPDATE ink_product_engine.ink_s5_navigation_windows_v1
      SET expires_at=greatest(starts_at+interval '1 microsecond',clock_timestamp()-interval '1 millisecond')
      WHERE session_id=${s} AND kind='link_index' AND expires_at>clock_timestamp();
    UPDATE ink_product_engine.ink_sessions_v1 SET started_at=clock_timestamp()-make_interval(secs=>${age}) WHERE session_id=${s};
    UPDATE ink_product.group_lifecycle_v1 SET started_at=(SELECT started_at FROM ink_product_engine.ink_sessions_v1 WHERE session_id=${s}),
      deadline_at=(SELECT started_at+interval '20 minutes' FROM ink_product_engine.ink_sessions_v1 WHERE session_id=${s}) WHERE room_id=${r}; COMMIT;`);
  // A single committed public STATE settles the supply before reading other inventories.
  await requiredRpc(users[0], stateName, stateArgs(f));
  const states = await Promise.all(users.map(user => requiredRpc(user, stateName, stateArgs(f))));
  const grants = states.map(response => response.body.inventory?.[0]?.grantId);
  assert.ok(grants.every(Boolean), "Every measured actor must hold a naturally supplied grant");
  sql(`BEGIN; SET LOCAL ROLE ink_product_owner;
    UPDATE ink_product_engine.ink_grants_v1 SET item_id='link_index',base_tier='normal'
      WHERE session_id=${s} AND consumed_at IS NULL AND grant_id IN(${grants.map(q).join(",")}); COMMIT;`);
  const fresh = await Promise.all(users.map(user => requiredRpc(user, stateName, stateArgs(f))));
  const phase = { fixture: f.label, variant: databaseVariant, name: "act_group_items_product_v1", block, type: "http", instrumented: true,
    operation: "link_index", concurrency: users.length, samples: [] };
  report.phases.push(phase); f.activeLinkWindows = new Map();
  const activated = await Promise.all(users.map((user, i) => rpc(user, "act_group_items_product_v1", {
    ...stateArgs(f), p_request: randomUUID(), p_operation: "link_index", p_payload: {
      grantId: String(grants[i]), expectedInventoryVersion: String(fresh[i].body.self.inventoryVersion),
      expectedSnapshotId: String(fresh[i].body.self.currentSnapshotId), expectedProgressVersion: String(fresh[i].body.self.progressVersion) }
  })));
  let valid = true;
  activated.forEach((response, i) => {
    const sample = brief(response), window = response.data?.body?.linkIndex;
    sample.actor = i; sample.windowId = window?.windowId; sample.entries = window?.entries?.length; sample.expiresAt = window?.expiresAt;
    if (!sample.error && (sample.code !== "LINK_INDEX_ACTIVE" || !window?.windowId || window.tier !== "normal" ||
      window.entries?.length !== f.linkCount || !Number.isFinite(Date.parse(window.expiresAt)))) {
      sample.error = { code: "LINK_INDEX_ACTIVATION_INVALID", message: "Public action did not produce the expected normal-tier window and link count" };
    } else if (!sample.error && Date.parse(window.expiresAt) <= Date.now()) {
      sample.error = { code: "WINDOW_EXPIRED_BEFORE_MEASUREMENT", message: "Activation returned a window, but it expired before the activation batch completed" };
    }
    if (sample.error) valid = false; else f.activeLinkWindows.set(users[i].id, window);
    phase.samples.push(sample);
  });
  phase.summary = summarize(phase.samples); phase.validated = valid; save(); return valid;
}

async function activeLinkIndexProfile(f) {
  const b = q(JSON.stringify(f.binding)), r = q(f.room), s = q(f.session), actor = q(f.users[0].id);
  const blocks = [
    { name: "active-link-index-http-1", users: f.users.slice(0, 1), run: () => httpPhase(f, stateName, 1, 3, () => stateArgs(f), "STATE", true) },
    { name: "active-link-index-http-4", users: f.users, run: () => httpPhase(f, stateName, 4, 2, () => stateArgs(f), "STATE", true) },
    { name: "active-link-index-whole-state", users: f.users.slice(0, 1), run: () => directStage(f, "active-link-index-whole-state",
      `public.get_group_items_product_state_v1(${r}::uuid,${s}::uuid,${b}::jsonb)`, "authenticated", "STATE", true) },
    { name: "active-link-index-reader", users: f.users.slice(0, 1), run: () => directStage(f, "active-link-index-reader",
      `ink_product.read_match_state_v1(${r}::uuid,${actor}::uuid)`, "ink_product_owner", "STATE", true) }
  ];
  for (const block of blocks) {
    if (!await activateLinkIndex(f, block.users, block.name)) {
      report.errors.push(f.label + " " + block.name + ": public link_index activation failed; active-branch measurement skipped");
      break;
    }
    await profiledPhase(f, block.name, block.run);
  }
}

async function applyReviewedCandidate(f) {
  assert.equal(reviewAB, true);
  const proposal = path.join(repoRoot, "server-proposals/s5-link-index-state-20261210");
  const candidateSql = fs.readFileSync(path.join(proposal, "review.sql"), "utf8");
  const verificationSql = fs.readFileSync(path.join(proposal, "verify.sql"), "utf8");
  const include = /^\\ir review\.sql\r?$/gm;
  assert.equal([...verificationSql.matchAll(include)].length, 1, "Exactly one reviewed candidate include");
  originalNavigation = navigationMetadata();
  report.review = { candidateSqlSha256: hash(candidateSql), verificationSqlSha256: hash(verificationSql),
    baselineDefinitionSha256: originalNavigation.sha256, baselineMetadata: originalNavigation.metadata,
    dataBeforeVerification: reviewDataWitness(),
    execution: "Explicit local-only A/B; original function is restored in finally" };
  fs.writeFileSync(path.join(directory, "baseline-navigation.sql"), originalNavigation.definition + ";\n");
  reviewConnection = new Connection("local link-index equivalence and paired timing");
  const combined = `\\set s5_review_room ${f.room}\n\\set s5_review_actor ${f.users[0].id}\n` +
    verificationSql.replace(include, () => candidateSql);
  const output = await reviewConnection.exec(combined, 70_000);
  fs.writeFileSync(path.join(directory, "equivalence-output.txt"), output + "\n");
  const summaryLine = output.split("\n").filter(line => line.startsWith("{")).at(-1);
  assert.ok(summaryLine, "Equivalence verification must emit its JSON summary");
  report.review.equivalence = JSON.parse(summaryLine);
  assert.equal(report.review.equivalence.type, "s5-link-index-equivalence");
  assert.equal(report.review.equivalence.allPassed, true);
  assert.equal(report.review.equivalence.caseCount, 54);
  assert.equal(report.review.equivalence.results.length, 54);
  assert.equal(new Set(report.review.equivalence.results.map(result => result.name)).size, 54);
  assert.ok(report.review.equivalence.results.every(result => result.passed === true &&
    result.baseline_json_sha256 === result.candidate_json_sha256), "Every full-JSON regression pair must match");
  assert.equal(report.review.equivalence.baselineDefinitionSha256, originalNavigation.sha256);
  report.review.dataAfterVerification = reviewDataWitness();
  assert.deepEqual(report.review.dataAfterVerification, report.review.dataBeforeVerification, "All verification fixture writes roll back");
  report.review.verificationDataRestored = true;
  // The SQL verifier raises on every mismatch; the persistent session retains its baseline alias.
  const candidate = navigationMetadata();
  assert.notEqual(candidate.sha256, originalNavigation.sha256, "Verifier must leave the reviewed candidate installed locally");
  assert.deepEqual(candidate.metadata, originalNavigation.metadata, "Candidate changes function body only");
  report.review.candidateDefinitionSha256 = candidate.sha256;
  assert.equal(report.review.equivalence.candidateDefinitionSha256, candidate.sha256);
  report.review.metadataPreserved = true;
  await reviewConnection.exec("RESET ROLE; SET statement_timeout='8s'; SET track_functions='all'; SET pg_stat_statements.track='all'; SET pg_stat_statements.track_planning=on;");
  databaseVariant = "candidate"; save();
}

async function pairedNavigation(f) {
  assert.ok(reviewAB && reviewConnection && databaseVariant === "candidate");
  if (!await activateLinkIndex(f, f.users.slice(0, 1), "paired-navigation")) {
    report.errors.push(f.label + ": paired navigation activation failed"); return;
  }
  const phase = { fixture: f.label, variant: "paired", type: "paired-navigation", name: "fixed-frame-time-navigation",
    description: "One warmup pair then eight pairs; alternating execution order, identical captured member/frame/p_at, full JSON equality",
    samples: [], equalPairs: 0 };
  report.phases.push(phase);
  const claims = JSON.stringify({ sub: f.users[0].id, role: "authenticated" });
  try {
    const input = await reviewConnection.exec(`BEGIN;
      CREATE TEMP TABLE s5_latency_pair_input ON COMMIT DROP AS
        SELECT e AS member,clock_timestamp() AS at FROM ink_product_engine.ink_members_v1 e
        WHERE e.session_id=${q(f.session)} AND e.user_id=${q(f.users[0].id)} AND e.player_status='playing';
      CREATE TEMP TABLE s5_latency_pair_results(pair integer,implementation text,body jsonb,elapsed_ms numeric) ON COMMIT DROP;
      GRANT SELECT ON s5_latency_pair_input TO ink_product_owner;
      GRANT SELECT,INSERT ON s5_latency_pair_results TO ink_product_owner;
      SET LOCAL ROLE ink_product_owner; SET LOCAL request.jwt.claims=${q(claims)}; SET LOCAL request.jwt.claim.sub=${q(f.users[0].id)};
      SELECT jsonb_build_object('pAt',at,'session',(member).session_id,'participant',(member).participant_id,
        'epoch',(member).owner_epoch,'page',(member).current_page_id,'revision',(member).current_revision_id,
        'progressVersion',(member).progress_version::text) FROM pg_temp.s5_latency_pair_input;`);
    phase.input = JSON.parse(input);
    for (let pair = 0; pair < 9; pair++) {
      const order = pair % 2 ? ["candidate", "baseline"] : ["baseline", "candidate"];
      for (const implementation of order) {
        const fn = implementation === "baseline" ? "pg_temp.s5_navigation_state_baseline_v1" : "ink_product_engine.ink_s5_navigation_state_v1";
        const lines = (await reviewConnection.exec(`${functionCountersSql}
          WITH beginning AS MATERIALIZED (SELECT clock_timestamp() AS at),
            body AS MATERIALIZED (SELECT ${fn}((i.member).session_id,i.member,i.at) AS value
              FROM beginning CROSS JOIN pg_temp.s5_latency_pair_input i),
            ending AS MATERIALIZED (SELECT clock_timestamp() AS at FROM body)
          INSERT INTO pg_temp.s5_latency_pair_results(pair,implementation,body,elapsed_ms)
            SELECT ${pair},${q(implementation)},body.value,extract(epoch FROM(ending.at-beginning.at))*1000 FROM beginning,body,ending
          RETURNING jsonb_build_object('elapsedMs',elapsed_ms,'bodyMd5',md5(body::text),
            'entries',jsonb_array_length(body->'linkIndex'->'entries'),'windowId',body->'linkIndex'->>'windowId');
          ${functionCountersSql}`)).split("\n");
        assert.equal(lines.length, 3);
        const sample = { ...JSON.parse(lines[1]), pair, implementation, warmup: pair === 0,
          functionStatsRawBefore: JSON.parse(lines[0]), functionStatsRawAfter: JSON.parse(lines[2]) };
        sample.functionStats = delta(sample.functionStatsRawBefore, sample.functionStatsRawAfter, ["calls", "totalMs", "selfMs"], "selfMs");
        const targetName = implementation === "baseline" ? ".s5_navigation_state_baseline_v1" : ".ink_s5_navigation_state_v1";
        sample.targetCalls = sample.functionStats.find(entry => entry.function.endsWith(targetName))?.calls ?? 0;
        assert.equal(sample.targetCalls, 1, "Each paired sample measures exactly one navigation call");
        sample.helperCalls = Object.fromEntries(["ink_s4_censored_v1", "ink_s5_trap_sealed_v1"].map(name =>
          [name, sample.functionStats.find(entry => entry.function === "ink_product_engine." + name)?.calls ?? 0]));
        if (implementation === "candidate") assert.ok(Object.values(sample.helperCalls).every(calls => calls === 0),
          "Candidate removes per-link censor/trap helper calls");
        assert.equal(sample.entries, f.linkCount); assert.equal(sample.windowId, f.activeLinkWindows.get(f.users[0].id).windowId);
        phase.samples.push(sample);
      }
      assert.equal(await reviewConnection.exec(`SELECT (b.body IS NOT DISTINCT FROM c.body)::text
        FROM pg_temp.s5_latency_pair_results b JOIN pg_temp.s5_latency_pair_results c USING(pair)
        WHERE b.pair=${pair} AND b.implementation='baseline' AND c.implementation='candidate';`), "true", "Paired full JSON equality");
      phase.equalPairs++; save();
    }
    phase.baseline = summarize(phase.samples.filter(sample => sample.implementation === "baseline" && !sample.warmup));
    phase.candidate = summarize(phase.samples.filter(sample => sample.implementation === "candidate" && !sample.warmup));
    phase.medianSpeedup = phase.baseline.medianMs / phase.candidate.medianMs;
  } finally { if (!reviewConnection.closed) await reviewConnection.exec("ROLLBACK; RESET ROLE;"); save(); }
}

try {
  // Fixtures and the first HTTP pass do not enable global instrumentation.
  const fixtures = [];
  for (const [index, count] of [50, 1500].entries()) {
    const f = await fixture(count, index); fixtures.push(f);
    await httpPhase(f, stateName, 1, 8, () => stateArgs(f), "STATE");
    await httpPhase(f, stateName, 4, 4, () => stateArgs(f), "STATE");
    await httpPhase(f, roomName, 1, 3, () => ({ p_room: f.room, p_binding: f.binding }));
    await httpPhase(f, roomName, 4, 3, () => ({ p_room: f.room, p_binding: f.binding }));
  }
  for (const [name, value] of Object.entries({ track_functions: "all", "pg_stat_statements.track": "all", "pg_stat_statements.track_planning": "on" })) {
    originalSettings[name] = sql(`SELECT current_setting(${q(name)});`);
    sql(`ALTER SYSTEM SET ${name}=${q(value)};`);
  }
  sql("SELECT pg_reload_conf();"); await delay(1200); profiling = true;
  report.profilingSettings = json("SELECT jsonb_object_agg(name,setting) FROM pg_settings WHERE name IN('track_functions','pg_stat_statements.track','pg_stat_statements.track_planning');");
  assert.equal(report.profilingSettings.track_functions, "all");
  assert.equal(report.profilingSettings["pg_stat_statements.track"], "all");
  assert.equal(report.profilingSettings["pg_stat_statements.track_planning"], "on");
  for (const f of fixtures) {
    await profiledPhase(f, "trusted-prepare-search-index", async () => {
      const p = f.pages[0], samples = [];
      for (let i = 0; i < 2; i++) {
        const response = await rpc({ client: admin }, "prepare_s5_wiki_document_v1", { p_room: f.room, p_actor: f.users[0].id,
          p_snapshot: p.publicId, p_html: p.html, p_nodes: p.nodes, p_sections: p.sections });
        samples.push({ ...brief(response), insertedOrExisting: response.data, iteration: i });
        assert.equal(response.error, null); assert.equal(response.data, true);
      }
      f.indexed = true;
      report.phases.push({ fixture: f.label, variant: databaseVariant, name: "trusted-prepare-search-index", type: "http", instrumented: true, samples });
    });
    await profiledPhase(f, "public-state-1-to-4", async () => {
      await httpPhase(f, stateName, 1, 8, () => stateArgs(f), "STATE");
      await httpPhase(f, stateName, 4, 4, () => stateArgs(f), "STATE");
    });
    const b = q(JSON.stringify(f.binding)), r = q(f.room), s = q(f.session), actor = q(f.users[0].id);
    for (const [name, expression, role, code] of [
      ["whole-public-state", `public.get_group_items_product_state_v1(${r}::uuid,${s}::uuid,${b}::jsonb)`, "authenticated", "STATE"],
      ["state-reader-with-presence", `ink_product.read_match_state_v1(${r}::uuid,${actor}::uuid)`, "ink_product_owner", "STATE"],
      ["due-predicate", `ink_product.has_due_v2(${r}::uuid)`, "ink_product_owner"],
      ["checkpoint", `ink_product.checkpoint_v1(${r}::uuid)`, "ink_product_owner"]
    ]) await profiledPhase(f, name, () => directStage(f, name, expression, role, code));
    await profiledPhase(f, "public-document-and-indexed-state", async () => {
      const states = await Promise.all(f.users.map(user => requiredRpc(user, stateName, stateArgs(f))));
      const frames = states.map(response => ({ pageId: response.body.self.currentPageId, revisionId: response.body.self.currentRevisionId,
        snapshotId: response.body.self.currentSnapshotId, progressVersion: String(response.body.self.progressVersion) }));
      for (const concurrency of [1, 4]) await httpPhase(f, documentName, concurrency, 3, (_, i) => ({ ...stateArgs(f), p_frame: frames[i] }));
      await httpPhase(f, stateName, 4, 4, () => stateArgs(f), "STATE");
    });
    await profiledPhase(f, "four-public-normal-link-actions", async () => {
      const states = await Promise.all(f.users.map(user => requiredRpc(user, stateName, stateArgs(f))));
      await httpPhase(f, "act_group_items_product_v1", 4, 1, (_, i) => {
        const self = states[i].body.self, target = f.pages[1];
        return { ...stateArgs(f), p_request: randomUUID(), p_operation: "normal_link", p_payload: {
          expectedProgressVersion: self.progressVersion, expectedPageId: self.currentPageId, expectedRevisionId: self.currentRevisionId,
          expectedSnapshotId: self.currentSnapshotId, targetPageId: target.page, targetSnapshotId: target.publicId } };
      }, "MOVED");
    });
    const round = Number(sql(`SELECT coalesce(max(closed_through_round),0) FROM ink_product_engine.ink_supply_rounds_v1 WHERE session_id=${s};`)) + 1;
    const age = 20 + (round - 1) * 25 + 1;
    sql(`BEGIN; SET LOCAL ROLE ink_product_owner;
      UPDATE ink_product_engine.ink_sessions_v1 SET started_at=clock_timestamp()-make_interval(secs=>${age}) WHERE session_id=${s};
      UPDATE ink_product.group_lifecycle_v1 SET started_at=(SELECT started_at FROM ink_product_engine.ink_sessions_v1 WHERE session_id=${s}),
        deadline_at=(SELECT started_at+interval '20 minutes' FROM ink_product_engine.ink_sessions_v1 WHERE session_id=${s}) WHERE room_id=${r}; COMMIT;`);
    await profiledPhase(f, "one-due-supply-round-four-states", () => httpPhase(f, stateName, 4, 1, () => stateArgs(f), "STATE"));
    const dueAfter = json(`SELECT jsonb_build_object('closedAfter',coalesce(max(closed_through_round),0),
      'participantsCovered',count(DISTINCT recipient_participant_id) FILTER(WHERE closed_through_round>=${round}))
      FROM ink_product_engine.ink_supply_rounds_v1 WHERE session_id=${s};`);
    const dueRound = { requested: round, ...dueAfter, expectedParticipants: f.users.length,
      validated: dueAfter.closedAfter >= round && dueAfter.participantsCovered === f.users.length };
    report.fixtures.find(entry => entry.label === f.label).dueRound = dueRound;
    if (!dueRound.validated) report.errors.push(f.label + ": requested supply round was not recorded for all four participants");
    await activeLinkIndexProfile(f);
  }
  if (reviewAB) {
    await applyReviewedCandidate(fixtures[0]);
    for (const f of fixtures) {
      await activeLinkIndexProfile(f);
      await pairedNavigation(f);
    }
  }
  report.tableSizes = json(`SELECT jsonb_agg(jsonb_build_object('table',schemaname||'.'||relname,'rowsEstimate',n_live_tup,
    'totalBytes',pg_total_relation_size(relid)) ORDER BY pg_total_relation_size(relid) DESC)
    FROM pg_stat_user_tables WHERE schemaname IN('ink_product','ink_product_engine');`);
  report.runtime.containerResourceSnapshot = docker(["stats", "--no-stream", "--format", "{{json .}}", container]);
  const samples = report.phases.flatMap(p => p.samples ?? []);
  report.requestErrorCount = samples.filter(s => s.error).length;
  report.status = report.errors.length ? "completed_with_measurement_errors" : report.requestErrorCount ? "completed_with_request_errors" : "completed";
} catch (error) {
  report.status = "diagnostic_failed"; report.errors.push(cleanError(error)); process.exitCode = 1;
} finally {
  for (const connection of [...activeConnections]) await connection.close();
  if (originalNavigation) {
    try {
      sql(`BEGIN; ${originalNavigation.definition}; COMMIT;`);
      const restored = navigationMetadata();
      assert.equal(restored.sha256, originalNavigation.sha256);
      assert.deepEqual(restored.metadata, originalNavigation.metadata);
      const aliases = Number(sql("SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname LIKE 'pg_temp_%' AND p.proname='s5_navigation_state_baseline_v1';"));
      assert.equal(aliases, 0, "Review-session temporary alias is removed on disconnect");
      report.review.originalFunctionRestored = true; report.review.temporaryAliasesRemaining = aliases;
    } catch (error) { report.errors.push("Restore local navigation function: " + cleanError(error)); report.status = "cleanup_failed"; process.exitCode = 1; }
  }
  try {
    for (const [name, value] of Object.entries(originalSettings)) sql(`ALTER SYSTEM SET ${name}=${q(value)};`);
    if (Object.keys(originalSettings).length) sql("SELECT pg_reload_conf();");
    report.restoredProfilingSettings = Object.fromEntries(Object.keys(originalSettings).map(name =>
      [name, sql(`SELECT current_setting(${q(name)});`)]));
    assert.deepEqual(report.restoredProfilingSettings, originalSettings);
    report.profilingSettingsRestored = true;
  } catch (error) { report.errors.push("Restore local profiling settings: " + cleanError(error)); report.status = "cleanup_failed"; process.exitCode = 1; }
  clearTimeout(watchdog); report.finishedAt = new Date().toISOString(); report.elapsedMs = performance.now() - started; save();
  console.log(JSON.stringify({ status: report.status, elapsedMs: Math.round(report.elapsedMs), phases: report.phases.length,
    requestErrors: report.requestErrorCount ?? null, errors: report.errors, artifact: artifactDirectory + "/report.json" }));
}
