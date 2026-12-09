// Diagnostic only: exact DB77 in a fresh, pinned, disposable GitHub Actions stack.
// No hosted endpoint, DB/container/workdir override or migration.
// First actual free-Wikipedia entry only; no candidate function replacement or match action.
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

const [localOnlyFlag, adjacentCacheFlag, ...extraFlags] = process.argv.slice(2);
assert.equal(localOnlyFlag, "--local-only");
assert.equal(extraFlags.length, 0);
assert.ok(adjacentCacheFlag === undefined || ["--adjacent-cache=early", "--adjacent-cache=tail"].includes(adjacentCacheFlag),
  "Only --adjacent-cache=early|tail is supported");
const adjacentCache = adjacentCacheFlag?.split("=")[1] ?? "early";
assert.equal(process.env.CI, "true");
assert.equal(process.env.GITHUB_ACTIONS, "true");
assert.ok(process.env.RUNNER_TEMP, "Disposable Actions runner required");
assert.ok(!process.env.DOCKER_HOST || process.env.DOCKER_HOST === "unix:///var/run/docker.sock");
assert.ok(!process.env.DOCKER_CONTEXT || process.env.DOCKER_CONTEXT === "default");
const runtime = itemRaceBrowserRuntime(false);
const container = "supabase_db_wiki-packet13-r2-clean158";
assert.equal(runtime.container, container);
assert.equal(runtime.env.API_URL, "http://127.0.0.1:54321");
const artifactDirectory = "test-results/s5-latency-profile-first-entry" + (adjacentCache === "tail" ? "-tail" : "");
const directory = path.join(repoRoot, artifactDirectory);
fs.mkdirSync(directory, { recursive: true });
const q = value => "'" + String(value).replaceAll("'", "''") + "'";
const ident = value => '"' + String(value).replaceAll('"', '""') + '"';
const hash = value => createHash("sha256").update(value).digest("hex");
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const started = performance.now();
const report = {
  version: 1, mode: "db77-first-free-wiki-entry", startedAt: new Date().toISOString(), status: "running",
  profile: { adjacentCache, backgroundCache: "small", hostedResourceLimitsReplicated: false },
  sourceCommit: spawnSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, encoding: "utf8" }).stdout.trim(),
  sourceTree: spawnSync("git", ["rev-parse", "HEAD^{tree}"], { cwd: repoRoot, encoding: "utf8" }).stdout.trim(),
  scope: "Four actual free-Wikipedia public startup chains; original DB77; no match action or SQL candidate",
  diagnosticClientAbortTimeoutMs: 12000, productStateTimeoutMs: 8000,
  limitations: [
    "Four simultaneous first room requests, then each actor follows room -> STATE -> document -> prepare only if document HTML is missing. Future SQL-observed frames are never injected into requests.",
    "Cold means no STATE/document/prepare request and no candidate document/search index before entry. Room creation/candidate/start_scheduled are real public RPCs, so shared buffers and PostgREST backends are not guaranteed cold.",
    "Wikipedia fetch, Edge HTTP/auth and browser/Realtime/rendering are not executed. Synthetic HTML is already available locally; the real trusted prepare RPC receives the production parser's result after the document response.",
    "No artificial barrier aligns prepare requests. Their count and interval overlap are observed; one caller may populate the document before other callers request it. Warm flow skips prepare when HTML is already present.",
    "Diagnostic HTTP abort timeout is 12 seconds so responses beyond the product STATE timeout of 8 seconds can be observed. STATE samples at or above 8 seconds are marked separately and are not product-time-budget successes.",
    "Profiling and an approximately 100ms pg_stat_activity sampler add overhead. Short waits can fall between samples; absence of sampled waits does not establish absence of contention.",
    "HTTP function counters can flush late. Observed counts and coverage are reported, not silently treated as exact per-request counts. Nested SQL/function timings are inclusive and cannot be summed across parents/children.",
    "One synthetic 870-link starting document is selected from four equally sized public candidates. No production-sized background wiki cache, production load or hosted compute resource limit is replicated.",
    "Early/tail changes only which six outgoing destinations have cached public snapshots. Cache cardinality and the actual client request order are unchanged; the setup witness checks the cached destination ordinals before timing.",
    "Direct SQL PGOPTIONS/settings are reported but PostgREST backend settings are not assumed identical. No paid-plan or production-incident resolution conclusion follows from this isolated run."
  ], methodologySources: ["https://www.postgresql.org/docs/17/monitoring-stats.html"], setupCalls: [], phases: [], errors: []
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
const prepareName = "prepare_s5_wiki_document_v1";
const admin = createClient(runtime.env.API_URL, runtime.env.SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const token = randomUUID().replaceAll("-", "").slice(0, 10);
const originalSettings = {};
const navigationSignature = "ink_product_engine.ink_s5_navigation_state_v1(uuid,ink_product_engine.ink_members_v1,timestamp with time zone)";
const navigationHash = () => sql(`SELECT encode(sha256(convert_to(pg_get_functiondef(${q(navigationSignature)}::regprocedure),'UTF8')),'hex');`);
report.originalNavigationSha256 = navigationHash();
assert.equal(report.originalNavigationSha256, "5e784bfd1247b15d08bd384284f2289de968aa3a5e0d296292d6804de49d524c", "Original DB77 function required");

async function rpc(client, name, args) {
  const begin = performance.now();
  try {
    const response = await client.rpc(name, args).abortSignal(AbortSignal.timeout(12_000));
    return { elapsedMs: performance.now() - begin, data: response.data, error: response.error ?
      { code: response.error.code, message: cleanError(response.error) } : null };
  } catch (error) { return { elapsedMs: performance.now() - begin, data: null, error: { code: "FETCH_FAILED", message: cleanError(error) } }; }
}
function summarize(samples) {
  const values = samples.filter(s => !s.error).map(s => s.elapsedMs).sort((a, b) => a - b);
  return { count: samples.length, validCount: values.length, errors: samples.filter(s => s.error).length,
    minMs: values[0] ?? null, medianMs: values.length ? (values[Math.floor((values.length - 1) / 2)] + values[Math.floor(values.length / 2)]) / 2 : null,
    maxMs: values.at(-1) ?? null };
}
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
    AND (query ILIKE '%ink_product%' OR query ILIKE '%group_items_product%' OR query ILIKE '%prepare_s5_wiki_document%')
    AND query NOT ILIKE '%pg_stat%' AND query NOT ILIKE '%request.jwt%';`);
}
function delta(before, after, fields, order) {
  const previous = new Map(before.map(row => [row.id, row]));
  return after.map(row => { const old = previous.get(row.id) ?? {}; const result = { ...row };
    for (const field of fields) result[field] = row[field] - (old[field] ?? 0); return result;
  }).filter(row => row.calls > 0 || row.plans > 0).sort((a, b) => b[order] - a[order]);
}

async function fixture() {
  const f = { users: [], linkCount: 870, binding: {
    namespace: "ink-s4-product", schemaVersion: "candidate-v3", rulesVersion: "ink-s5-test-v1",
    catalogVersion: "ink-s5-test-v1", modePolicyVersion: "wikipedia-s5-test-v1", policyDigest: hash(token) } };
  const targets = Array.from({ length: f.linkCount }, (_, i) => ({ publicId: randomUUID(), revision: String(8000 + i), page: String(98710000 + i), title: `Entry target ${token} ${i}` }));
  const adjacentStart = adjacentCache === "tail" ? f.linkCount - 6 : 0;
  f.adjacentPages = targets.slice(adjacentStart, adjacentStart + 6);
  f.expectedAdjacentOrdinals = Array.from({ length: 6 }, (_, i) => adjacentStart + i);
  f.pages = Array.from({ length: 4 }, (_, i) => ({ publicId: randomUUID(), page: String(98700000 + i), revision: String(7000 + i), title: `Entry candidate ${token} ${i}` }));
  for (const p of f.pages) {
    p.html = '<div class="mw-parser-output"><h2>연결 문서</h2>' + targets.map((t, i) =>
      `<p>첫 진입 문서 ${i}의 본문입니다. <a href="/wiki/${encodeURIComponent(t.title)}">${t.title}</a> 연결 설명입니다.</p>`).join("") + "</div>";
    const parsed = buildSearchDocument(p.html, { currentTitle: p.title, links: targets.map(t => ({ title: t.title, pageId: t.page })) }, { parse, serialize });
    p.nodes = parsed.textNodes;
    const sections = readLinkSections(parsed.documentHtml, parse);
    p.sections = Object.fromEntries(targets.map(t => [t.page, sections[t.title] ?? "본문"]));
  }
  for (let i = 0; i < 4; i++) {
    const username = `entry_${token}_${i}`, email = username + "@local.test", password = "Local-" + randomUUID() + "!";
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { username, nickname: "Entry " + i } });
    assert.equal(created.error, null);
    const client = createClient(runtime.env.API_URL, runtime.env.ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
    const signed = await client.auth.signInWithPassword({ email, password }); assert.equal(signed.error, null); assert.ok(signed.data?.session);
    f.users.push({ id: created.data.user.id, client });
    sql(`INSERT INTO public.profiles(id,username,nickname,synthetic_email) VALUES(${q(created.data.user.id)},${q(username)},${q("Entry " + i)},${q(email)}) ON CONFLICT(id) DO NOTHING;`);
  }
  const b = q(JSON.stringify(f.binding)), fixed = [randomUUID(), randomUUID()];
  sql(`BEGIN;
    INSERT INTO public.wiki_pages(page_id,canonical_title) VALUES ${[...f.pages, ...targets].map(p => `(${q(p.page)},${q(p.title)})`).join(",")};
    INSERT INTO public.wiki_page_snapshots(id,page_id,revision_id,canonical_title_snapshot) VALUES
      ${[...f.pages, ...f.adjacentPages].map(p => `(${[p.publicId, p.page, p.revision, p.title].map(q).join(",")})`).join(",")};
    INSERT INTO public.wiki_snapshot_links(snapshot_id,target_page_id,target_revision_id,target_title_snapshot,link_text,ordinal) VALUES
      ${f.pages.flatMap(p => targets.map((t, n) => `(${q(p.publicId)},${q(t.page)},NULL,${q(t.title)},${q(t.title)},${n})`)).join(",")};
    SET LOCAL ROLE ink_product_owner;
    INSERT INTO ink_product.wiki_snapshots(id,page_id,revision_id,canonical_title,wiki_snapshot_id) VALUES
      (${q(fixed[0])},'98790000','1','Entry unused fixed start',${q(randomUUID())}),
      (${q(fixed[1])},'98790001','1','Entry unused fixed goal',${q(randomUUID())});
    INSERT INTO ink_product.wiki_documents(snapshot_id,document_html,document_digest) VALUES
      ${fixed.map(id => `(${q(id)},'<p>Unused fixed policy</p>',${q(hash('<p>Unused fixed policy</p>'))})`).join(",")};
    INSERT INTO ink_product.wiki_links(snapshot_id,page_id,canonical_title,aliases) VALUES(${q(fixed[0])},'98790001','Entry unused fixed goal','{}');
    INSERT INTO ink_product.policies VALUES(${b}::jsonb,3,8,1500,${q(fixed[0])},${q(fixed[1])});
    INSERT INTO ink_product.wiki_course_pages VALUES(${b}::jsonb,'98790000',${q(fixed[0])}),(${b}::jsonb,'98790001',${q(fixed[1])});
    INSERT INTO ink_product.s5_phase1_policies_v1 VALUES(${b}::jsonb,'s5-phase1-20261113-v1');
    INSERT INTO ink_product.s5_phase2_policies_v1 VALUES(${b}::jsonb);
    INSERT INTO ink_product.s5_phase3_policies_v1 VALUES(${b}::jsonb);
    INSERT INTO ink_product.entry_policy_v1 VALUES('review',${b}::jsonb,true,1,'group-3-8-20m-third-120s-v1')
      ON CONFLICT(channel) DO UPDATE SET binding=excluded.binding,admission_enabled=true;
    COMMIT;`);
  async function roomAction(i, operation, payload = {}) {
    const expected = ['create','join'].includes(operation) ? null : sql(`SELECT version::text FROM ink_product.rooms WHERE id=${q(f.room)};`);
    const result = await rpc(f.users[i].client, 'act_group_items_product_room_v1', { p_operation: operation,
      p_room: ['create','join'].includes(operation) ? null : f.room, p_request: randomUUID(), p_expected_version: expected, p_binding: f.binding, p_payload: payload });
    report.setupCalls.push({ actor: i, operation, elapsedMs: result.elapsedMs, error: result.error, response: result.data });
    assert.equal(result.error, null); assert.equal(result.data?.ok, true, JSON.stringify(result.data)); return result.data;
  }
  f.room = (await roomAction(0, 'create', { freeWiki: true })).roomId;
  assert.equal(sql(`SELECT free_wiki FROM ink_product.rooms WHERE id=${q(f.room)};`), 't');
  const code = sql(`SELECT code FROM ink_product.rooms WHERE id=${q(f.room)};`);
  for (let i = 0; i < 4; i++) {
    if (i) await roomAction(i, 'join', { roomCode: code });
    await roomAction(i, 'candidate', { snapshotId: f.pages[i].publicId });
    await roomAction(i, 'ready');
  }
  await roomAction(0, 'start_scheduled');
  report.fixture = { room: f.room, members: 4, linkCount: f.linkCount, publicCachedSnapshots: 10,
    adjacentCache, expectedCachedDestinationOrdinals: f.expectedAdjacentOrdinals,
    expectedAdjacentPins: f.adjacentPages.map(p => p.page),
    publicCache: json("SELECT jsonb_build_object('pages',(SELECT count(*) FROM public.wiki_pages),'snapshots',(SELECT count(*) FROM public.wiki_page_snapshots),'links',(SELECT count(*) FROM public.wiki_snapshot_links));"),
    candidateSources: f.pages.map(p => ({ publicSnapshot: p.publicId, page: p.page, htmlBytes: Buffer.byteLength(p.html), textNodes: p.nodes.length, sha256: hash(p.html) })) };
  assert.deepEqual(report.fixture.publicCache, { pages: 874, snapshots: 10, links: 3480 });
  report.setupWitness = witness(f);
  report.setupWitness.cachedDestinationOrdinals = json(`SELECT jsonb_agg(jsonb_build_object('publicSnapshot',s.id,
    'ordinals',(SELECT coalesce(jsonb_agg(l.ordinal ORDER BY l.ordinal),'[]'::jsonb)
      FROM public.wiki_snapshot_links l WHERE l.snapshot_id=s.id
        AND EXISTS(SELECT FROM public.wiki_page_snapshots destination WHERE destination.page_id=l.target_page_id
          AND (l.target_revision_id IS NULL OR destination.revision_id=l.target_revision_id)))) ORDER BY s.id)
    FROM public.wiki_page_snapshots s WHERE s.id IN (${f.pages.map(p => q(p.publicId)).join(',')});`);
  assert.equal(report.setupWitness.cachedDestinationOrdinals.length, 4);
  for (const candidate of report.setupWitness.cachedDestinationOrdinals) assert.deepEqual(candidate.ordinals, f.expectedAdjacentOrdinals);
  assert.equal(report.setupWitness.freeWiki, true);
  assert.equal(report.setupWitness.phase, 'waiting'); assert.equal(report.setupWitness.session, null);
  assert.equal(report.setupWitness.candidates, 4); assert.equal(report.setupWitness.ready, 4);
  assert.equal(report.setupWitness.candidateDocuments, 0); assert.equal(report.setupWitness.candidateSearchIndexes, 0);
  assert.equal(report.setupWitness.navigationWindows, 0); assert.equal(report.setupWitness.matchReceipts, 0);
  report.setupWitness.noPriorStateDocumentPrepare = !report.setupCalls.some(c => [stateName, documentName, prepareName].includes(c.operation));
  assert.equal(report.setupWitness.noPriorStateDocumentPrepare, true);
  save();
  // Let the actual scheduled time pass; do not rewrite time or call room/STATE while waiting.
  const wait = Math.max(0, Date.parse(report.setupWitness.scheduledStartAt) - Date.now() + 100);
  assert.ok(wait < 15_000); await delay(wait); return f;
}
function witness(f) {
  return json(`SELECT jsonb_build_object('freeWiki',r.free_wiki,'phase',r.phase,'session',r.session_id,
    'sessionStartedAt',(SELECT started_at FROM ink_product_engine.ink_sessions_v1 WHERE session_id=r.session_id),
    'scheduledStartAt',r.scheduled_start_at,'selectedStart',r.selected_start_snapshot_id,'selectedGoal',r.selected_goal_snapshot_id,
    'candidates',(SELECT count(*) FROM ink_product.members WHERE room_id=r.id AND target_candidate_id IS NOT NULL),
    'ready',(SELECT count(*) FROM ink_product.members WHERE room_id=r.id AND ready),
    'candidateDocuments',(SELECT count(*) FROM ink_product.wiki_documents d JOIN ink_product.wiki_snapshots s ON s.id=d.snapshot_id WHERE s.page_id IN (${f.pages.map(p => q(p.page)).join(',')})),
    'candidateSearchIndexes',(SELECT count(*) FROM ink_product_engine.ink_s5_search_documents_v1 d JOIN ink_product.wiki_snapshots s ON s.id=d.snapshot_id WHERE s.page_id IN (${f.pages.map(p => q(p.page)).join(',')})),
    'adjacentPinned',(SELECT count(*) FROM ink_product.free_wiki_pages_v1 WHERE room_id=r.id AND page_id IN (${f.adjacentPages.map(p => q(p.page)).join(',')})),
    'totalPinned',(SELECT count(*) FROM ink_product.free_wiki_pages_v1 WHERE room_id=r.id),
    'adjacentDocuments',(SELECT count(*) FROM ink_product.wiki_documents d JOIN ink_product.wiki_snapshots s ON s.id=d.snapshot_id WHERE s.page_id IN (${f.adjacentPages.map(p => q(p.page)).join(',')})),
    'matchReceipts',(SELECT count(*) FROM ink_product.match_receipts WHERE room_id=r.id),
    'navigationWindows',(SELECT count(*) FROM ink_product_engine.ink_s5_navigation_windows_v1 WHERE session_id=r.session_id),
    'consumedGrants',(SELECT count(*) FROM ink_product_engine.ink_grants_v1 WHERE session_id=r.session_id AND consumed_at IS NOT NULL),
    'memberFrames',(SELECT coalesce(jsonb_agg(jsonb_build_object('actor',actor_id,'snapshot',snapshot_id,'progress',progress_version,'status',status)),'[]'::jsonb) FROM ink_product.members WHERE room_id=r.id))
    FROM ink_product.rooms r WHERE r.id=${q(f.room)};`);
}
async function runEntryPhase(f, name, waves) {
  const phase = { name, startedAt: new Date().toISOString(), type: 'real-client-order-http', waves, concurrency: 4, instrumented: true, samples: [], waitSamples: [], chains: [] };
  report.phases.push(phase);
  phase.before = witness(f);
  const before = { functions: functionsSnapshot(), statements: statementsSnapshot() };
  const observer = new Connection(name + ' wait sampler');
  await observer.exec("SET application_name='s5-first-entry-observer';");
  const begin = performance.now(); let stop = false, observerError;
  const observing = (async () => {
    while (!stop) {
      const rows = JSON.parse(await observer.exec(`SELECT coalesce(jsonb_agg(jsonb_build_object('pid',pid,'state',state,
        'waitType',wait_event_type,'waitEvent',wait_event,'blockingPids',pg_blocking_pids(pid),
        'queryStartedAt',query_start,'transactionStartedAt',xact_start,'query',left(query,500))),'[]'::jsonb)
        FROM pg_stat_activity WHERE datname=current_database() AND backend_type='client backend' AND pid<>pg_backend_pid()
          AND application_name IS DISTINCT FROM 's5-first-entry-observer' AND state<>'idle'
          AND (usename='authenticator' OR query ILIKE '%group_items_product%' OR query ILIKE '%prepare_s5_wiki_document%');`));
      phase.waitSamples.push({ offsetMs: performance.now()-begin, rows }); await delay(100);
    }
  })().catch(error => { observerError = cleanError(error); });
  async function call(actor, wave, stage, client, method, args, validate) {
    const sample = { actor, wave, stage, method, startedOffsetMs: performance.now()-begin };
    const result = await rpc(client, method, args);
    Object.assign(sample, { elapsedMs: result.elapsedMs, endedOffsetMs: performance.now()-begin, error: result.error,
      code: result.data?.body?.code ?? result.data?.code ?? null, responseBytes: Buffer.byteLength(JSON.stringify(result.data)) });
    if (!sample.error) { try { sample.witness = validate(result.data); } catch (error) { sample.error = { code: 'RESPONSE_CONTRACT', message: cleanError(error) }; } }
    sample.exceedsProductStateBudget = stage==='state' && sample.elapsedMs>=report.productStateTimeoutMs;
    phase.samples.push(sample);
    if (sample.error) throw Error(stage + ': ' + JSON.stringify(sample.error)); return result.data;
  }
  try {
    for (let wave = 0; wave < waves; wave++) {
      const chains = await Promise.all(f.users.map(async (user, actor) => {
        const chain = { actor, wave, startedOffsetMs: performance.now()-begin };
        try {
          const room = await call(actor, wave, 'room', user.client, roomName, { p_room: f.room, p_binding: f.binding }, data => {
            assert.equal(data.phase, 'playing'); assert.equal(data.freeWiki, true); assert.ok(data.sessionId);
            return { phase: data.phase, freeWiki: data.freeWiki, session: data.sessionId };
          });
          const args = { p_room: f.room, p_session: room.sessionId, p_binding: f.binding };
          const state = await call(actor, wave, 'state', user.client, stateName, args, data => {
            assert.equal(data.body?.code, 'STATE'); const body = data.body, self = body.self;
            assert.ok(self?.currentSnapshotId); assert.equal(String(self.progressVersion), '0');
            assert.ok(!body.linkIndex?.windowId); assert.ok(!body.search?.windowId);
            return { snapshot: self.currentSnapshotId, page: self.currentPageId, revision: self.currentRevisionId, progress: self.progressVersion,
              linkIndexWindow: body.linkIndex?.windowId ?? null, searchWindow: body.search?.windowId ?? null };
          });
          const self = state.body.self;
          const frame = { pageId: self.currentPageId, revisionId: self.currentRevisionId, snapshotId: self.currentSnapshotId, progressVersion: String(self.progressVersion) };
          const document = await call(actor, wave, 'document', user.client, documentName, { ...args, p_frame: frame }, data => {
            const body = data.body; assert.equal(body?.snapshotId, frame.snapshotId); assert.equal(body.links?.length, f.linkCount);
            assert.ok(f.pages.some(p => p.publicId===body.wikiSnapshotId));
            return { snapshot: body.snapshotId, publicSnapshot: body.wikiSnapshotId, links: body.links.length, htmlPresent: Boolean(body.documentHtml), htmlBytes: Buffer.byteLength(body.documentHtml ?? '') };
          });
          if (!document.body.documentHtml) {
            const page = f.pages.find(p => p.publicId===document.body.wikiSnapshotId); assert.ok(page);
            await call(actor, wave, 'prepare', admin, prepareName, { p_room: f.room, p_actor: user.id,
              p_snapshot: document.body.wikiSnapshotId, p_html: page.html, p_nodes: page.nodes, p_sections: page.sections }, data => {
                assert.equal(data, true); return { prepared: true, publicSnapshot: page.publicId, htmlBytes: Buffer.byteLength(page.html), textNodes: page.nodes.length };
              });
            chain.prepare = 'called-after-missing-document';
          } else chain.prepare = 'skipped-cached-html';
        } catch (error) { chain.error = cleanError(error); }
        chain.elapsedMs = performance.now()-begin-chain.startedOffsetMs; chain.endedOffsetMs = performance.now()-begin; return chain;
      }));
      phase.chains.push(...chains); if (chains.some(c => c.error)) break;
    }
  } finally {
    phase.requestChainsElapsedMs = performance.now()-begin;
    stop = true; await observing; await observer.close();
  }
  phase.elapsedMs = performance.now()-begin; phase.finishedAt = new Date().toISOString();
  phase.observerDrainMs = phase.elapsedMs-phase.requestChainsElapsedMs;
  if (observerError) { phase.waitSamplingError = observerError; report.errors.push(name+': wait sampler failed: '+observerError); }
  phase.summaries = Object.fromEntries(['room','state','document','prepare'].map(stage => [stage, summarize(phase.samples.filter(s => s.stage===stage))]));
  phase.stateProductBudgetExceededCount = phase.samples.filter(s=>s.exceedsProductStateBudget).length;
  const prepares = phase.samples.filter(s => s.stage==='prepare');
  phase.prepareOverlap = { count: prepares.length, distinctSnapshots: [...new Set(prepares.map(s => s.witness?.publicSnapshot).filter(Boolean))],
    peakInFlight: prepares.length ? Math.max(...prepares.map(s => prepares.filter(other => other.startedOffsetMs<=s.startedOffsetMs && other.endedOffsetMs>s.startedOffsetMs).length)) : 0,
    dispatchSpreadMs: prepares.length ? Math.max(...prepares.map(s=>s.startedOffsetMs))-Math.min(...prepares.map(s=>s.startedOffsetMs)) : null };
  await delay(1200);
  const after = { functions: functionsSnapshot(), statements: statementsSnapshot() };
  phase.functions = delta(before.functions, after.functions, ['calls','totalMs','selfMs'], 'selfMs');
  phase.statements = delta(before.statements, after.statements, ['calls','plans','execMs','planMs','sharedHits','sharedReads','tempReads','tempWrites'], 'execMs');
  phase.functionCounterCoverage = [roomName,stateName,documentName,prepareName].map(method => ({ function: 'public.'+method,
    successfulRequests: phase.samples.filter(s => s.method===method && !s.error).length,
    observedCalls: phase.functions.filter(s => s.function==='public.'+method).reduce((n,s)=>n+s.calls,0) }));
  for (const entry of phase.functionCounterCoverage) entry.completeLowerBound = entry.observedCalls>=entry.successfulRequests;
  phase.after = witness(f); save();
  if (phase.chains.some(c => c.error)) report.errors.push(name + ': one or more entry chains failed');
  return phase;
}

try {
  for (const [name,value] of [['track_functions','all'],['pg_stat_statements.track','all'],['pg_stat_statements.track_planning','on']]) {
    originalSettings[name] = sql(`SHOW ${name};`); sql(`ALTER SYSTEM SET ${name}=${q(value)};`);
  }
  sql('SELECT pg_reload_conf();'); await delay(300);
  report.profilingSettings = json("SELECT jsonb_object_agg(name,setting) FROM pg_settings WHERE name IN('track_functions','pg_stat_statements.track','pg_stat_statements.track_planning');");
  assert.equal(report.profilingSettings.track_functions,'all');
  const f = await fixture();
  // First experiment is the real simultaneous entry; no single-user warmup precedes it.
  const cold = await runEntryPhase(f, 'first-entry-four-clients', 1);
  if (!cold.chains.some(c=>c.error)) {
    assert.equal(cold.after.candidateDocuments,1); assert.equal(cold.after.candidateSearchIndexes,1);
    assert.equal(cold.after.adjacentPinned,6); assert.equal(cold.after.totalPinned,8); assert.equal(cold.after.adjacentDocuments,0);
    await runEntryPhase(f, 'prepared-entry-four-clients', 3);
  }
  report.finalWitness = witness(f);
  assert.equal(report.finalWitness.freeWiki,true); assert.equal(report.finalWitness.matchReceipts,0);
  assert.equal(report.finalWitness.adjacentPinned,6); assert.equal(report.finalWitness.totalPinned,8);
  assert.equal(report.finalWitness.navigationWindows,0); assert.equal(report.finalWitness.consumedGrants,0);
  assert.ok(report.finalWitness.memberFrames.every(m => String(m.progress)==='0' && m.status==='playing'));
  report.requestErrorCount = report.phases.flatMap(p=>p.samples??[]).filter(s=>s.error).length;
  report.status = report.errors.length || report.requestErrorCount ? 'completed_with_measurement_errors' : 'completed';
  if (report.status!=='completed') process.exitCode=1;
} catch (error) {
  report.status='diagnostic_failed'; report.errors.push(cleanError(error)); process.exitCode=1;
} finally {
  for (const connection of [...activeConnections]) await connection.close().catch(()=>{});
  try {
    assert.equal(navigationHash(),report.originalNavigationSha256); report.originalNavigationUnchanged=true;
    for (const [name,value] of Object.entries(originalSettings)) sql(`ALTER SYSTEM SET ${name}=${q(value)};`);
    sql('SELECT pg_reload_conf();'); await delay(300);
    report.restoredProfilingSettings=Object.fromEntries(Object.keys(originalSettings).map(name=>[name,sql(`SHOW ${name};`)]));
    assert.deepEqual(report.restoredProfilingSettings,originalSettings); report.profilingSettingsRestored=true;
  } catch (error) { report.status='cleanup_failed'; report.errors.push(cleanError(error)); process.exitCode=1; }
  clearTimeout(watchdog); report.finishedAt=new Date().toISOString(); report.elapsedMs=performance.now()-started; save();
  console.log(JSON.stringify({status:report.status,elapsedMs:Math.round(report.elapsedMs),errors:report.errors,artifact:artifactDirectory+'/report.json'}));
}
