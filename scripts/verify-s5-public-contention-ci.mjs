// Review-only rehearsal: committed public-RPC gameplay, a 75 -> 76 migration,
// real lock barriers, exact-request replay, due supply, and a rollback drill.
// There is deliberately no hosted URL / container / workdir override.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { createClient } from "@supabase/supabase-js";
import { EXPECTED_CLI_VERSION, EXPECTED_IMAGE, EXPECTED_IMAGE_ID, repoRoot, runCli } from "./supabase-runtime-common.mjs";
import { itemRaceBrowserRuntime } from "./item-race-review-runtime.mjs";

assert.deepEqual(process.argv.slice(2), ["--local-only"]);
assert.equal(process.env.CI, "true");
assert.equal(process.env.GITHUB_ACTIONS, "true");
assert.ok(process.env.RUNNER_TEMP, "A disposable Actions runner is required");
assert.ok(!process.env.DOCKER_HOST || process.env.DOCKER_HOST === "unix:///var/run/docker.sock");
assert.ok(!process.env.DOCKER_CONTEXT || process.env.DOCKER_CONTEXT === "default");
const container = "supabase_db_wiki-packet13-r2-clean158";
const proposalRoot = path.join(repoRoot, "server-proposals/s5-presence-contention-20261129");
const migrationName = "20261129092556_s5_phase2_presence_contention.sql";
const migrationVersion = migrationName.split("_")[0];
const migrationFile = path.join(proposalRoot, "supabase/migrations", migrationName);
const manifest = JSON.parse(fs.readFileSync(path.join(proposalRoot, "manifest.json"), "utf8"));
const directory = path.join(repoRoot, "test-results/s5-public-contention");
fs.mkdirSync(directory, { recursive: true });
const q = value => "'" + String(value).replaceAll("'", "''") + "'";
const ident = value => '"' + String(value).replaceAll('"', '""') + '"';
const hash = value => createHash("sha256").update(value).digest("hex");
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const save = (name, value) => fs.writeFileSync(path.join(directory, name),
  typeof value === "string" ? value : JSON.stringify(value, null, 2) + "\n");
const git = flag => {
  const result = spawnSync("git", ["rev-parse", flag], { cwd: repoRoot, encoding: "utf8" });
  assert.equal(result.status, 0);
  return result.stdout.trim();
};
const report = { sourceCommit: git("HEAD"), sourceTree: git("HEAD^{tree}"),
  startedAt: new Date().toISOString(), cliVersion: EXPECTED_CLI_VERSION,
  migration: { file: migrationName, sha256: hash(fs.readFileSync(migrationFile)) },
  scope: "Disposable Docker only; public RPC lock schedules, not the unknown incident origin", checks: {} };
assert.equal(report.migration.sha256, manifest.migrationSha256);
assert.equal(manifest.supabaseCli, EXPECTED_CLI_VERSION);

function docker(args, input, timeout = 15000) {
  const result = spawnSync("docker", args, { cwd: repoRoot, input, encoding: "utf8",
    timeout, maxBuffer: 12 * 1024 * 1024 });
  if (result.error || result.status !== 0) throw Error("LOCAL Docker failed: " +
    (result.error?.message || result.stderr?.slice(-2000)));
  return result.stdout.trim();
}
assert.equal(JSON.parse(docker(["context", "inspect", "--format", "{{json .Endpoints.docker.Host}}"])),
  "unix:///var/run/docker.sock");
const info = JSON.parse(docker(["inspect", container, "--format", "{{json .}}"]));
report.runtime = { configImage: info.Config.Image, imageId: info.Image,
  state: info.State.Status, health: info.State.Health?.Status,
  expectedRepositoryDigest: EXPECTED_IMAGE_ID };
save("runtime-preflight.json", { sourceCommit: report.sourceCommit, sourceTree: report.sourceTree, ...report.runtime });
assert.equal(info.Name, "/" + container);
// CLI v2.114.0 ServiceCatalog.ts explicitly supplies this official GHCR
// fallback. Allow exactly these two repositories and the existing fixed tag;
// a matching immutable repository digest is required before touching SQL.
assert.ok([EXPECTED_IMAGE, "ghcr.io/supabase/postgres:17.6.1.158"].includes(info.Config.Image),
  "Only the pinned ECR image or its official pinned GHCR mirror is allowed");
assert.equal(info.State.Running, true);
assert.equal(info.State.Health?.Status, "healthy");
const actualImage = JSON.parse(docker(["image", "inspect", info.Image, "--format", "{{json .}}"]));
report.runtime.repoDigests = actualImage.RepoDigests;
save("runtime-preflight.json", { sourceCommit: report.sourceCommit, sourceTree: report.sourceTree, ...report.runtime });
const repository = info.Config.Image.slice(0, info.Config.Image.lastIndexOf(":"));
assert.ok(actualImage.RepoDigests?.includes(repository + "@" + EXPECTED_IMAGE_ID),
  "Running container image must have the approved immutable repository digest");
const runtime = itemRaceBrowserRuntime(false);
assert.equal(runtime.container, container);
const psqlArgs = ["exec", "-i", "--user", "postgres", "--env",
  "PGOPTIONS=-c app.s5_presence_review=local-only -c plpgsql.check_asserts=on -c statement_timeout=6s -c idle_in_transaction_session_timeout=15s",
  container, "psql", "-Xw", "-h", "/var/run/postgresql", "-p", "5432", "-U", "postgres", "-d", "postgres",
  "-v", "ON_ERROR_STOP=1", "-qAt", "-f", "-"];
const sql = statement => docker(psqlArgs, statement);
const json = statement => JSON.parse(sql(statement));
const guard = `DO $guard$ BEGIN
  ASSERT current_setting('app.s5_presence_review',true)='local-only';
  ASSERT current_database()='postgres' AND session_user='postgres' AND inet_server_addr() IS NULL;
END $guard$;`;
sql(guard);
report.runtime.serverVersion = json("SELECT jsonb_build_object('version',version(),'serverVersion',current_setting('server_version'));");
assert.equal(report.runtime.serverVersion.serverVersion, "17.6");
save("runtime-preflight.json", { sourceCommit: report.sourceCommit, sourceTree: report.sourceTree, ...report.runtime });
const history = () => json("SELECT jsonb_agg(version ORDER BY version) FROM supabase_migrations.schema_migrations;");
const baselineFiles = () => Object.fromEntries(fs.readdirSync(path.join(repoRoot, "supabase/migrations"))
  .filter(name => name.endsWith(".sql")).sort().map(name =>
    [name, hash(fs.readFileSync(path.join(repoRoot, "supabase/migrations", name)))]));
const filesBefore = baselineFiles();
assert.equal(Object.keys(filesBefore).length, 75, "Root migrations must remain the 75-file baseline");
assert.deepEqual(filesBefore, manifest.baselineFiles, "Refuse a changed baseline proposal");
const historyBefore = history();
assert.equal(historyBefore.length, 75);
assert.equal(historyBefore.at(-1), "20261128075609");
assert.equal(sql("SELECT to_regprocedure('ink_product.touch_match_presence_v1(uuid,uuid,bigint)') IS NULL;"), "t");
const membershipSql = `SELECT coalesce((SELECT jsonb_build_object('inherit',inherit_option,'set',set_option,'admin',admin_option)
  FROM pg_auth_members WHERE roleid='ink_product_owner'::regrole AND member='postgres'::regrole
  AND grantor='postgres'::regrole),'null'::jsonb);`;
const originalMembership = json(membershipSql);

// Completion markers prove that the blocker acquired its row lock. Catalog
// barriers prove that real PostgREST RPC transactions are waiting behind it.
class Connection {
  constructor(name) {
    this.name = name; this.stderr = ""; this.closed = false;
    this.child = spawn("docker", psqlArgs, { cwd: repoRoot, stdio: ["pipe", "pipe", "pipe"] });
    this.child.stderr.on("data", chunk => { this.stderr = (this.stderr + chunk).slice(-3000); });
    createInterface({ input: this.child.stdout }).on("line", line => {
      if (!this.pending) return;
      if (line.trim() !== this.pending.marker) {
        if (line.trim()) this.pending.lines.push(line.trim());
        return;
      }
      const pending = this.pending; this.pending = null; clearTimeout(pending.timer);
      pending.resolve(pending.lines.join("\n"));
    });
    this.done = new Promise(resolve => {
      this.child.on("error", error => this.fail(error));
      this.child.on("close", code => {
        this.closed = true; this.fail(Error(`${name} psql exit ${code}: ${this.stderr}`)); resolve();
      });
    });
    this.child.stdin.on("error", error => this.fail(error));
  }
  fail(error) {
    if (!this.pending) return;
    clearTimeout(this.pending.timer); this.pending.reject(error); this.pending = null;
  }
  exec(statement) {
    assert.ok(!this.closed && !this.pending, this.name + " must be connected and idle");
    return new Promise((resolve, reject) => {
      const marker = "public_contention_" + randomUUID().replaceAll("-", "");
      const timer = setTimeout(() => { this.fail(Error(this.name + " SQL marker timeout"));
        this.child.kill("SIGTERM"); }, 7000);
      this.pending = { marker, timer, lines: [], resolve, reject };
      this.child.stdin.write(statement + "\n\\echo " + marker + "\n");
    });
  }
  async close() {
    if (!this.closed) this.child.stdin.end("ROLLBACK;\n\\q\n");
    await this.done;
  }
}

const functionsSql = `SELECT coalesce(jsonb_agg(jsonb_build_object(
  'schema',n.nspname,'name',p.proname,'args',pg_get_function_identity_arguments(p.oid),
  'sha256',encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex'),
  'sha256Lf',encode(sha256(convert_to(replace(pg_get_functiondef(p.oid),E'\\r\\n',E'\\n'),'UTF8')),'hex'),
  'owner',pg_get_userbyid(p.proowner),'acl',p.proacl::text,'securityDefiner',p.prosecdef,
  'config',p.proconfig,'volatile',p.provolatile,'parallel',p.proparallel,'leakproof',p.proleakproof)
  ORDER BY n.nspname,p.proname,pg_get_function_identity_arguments(p.oid)),'[]'::jsonb)
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE p.prokind='f' AND
  (n.nspname IN ('ink_product','ink_product_engine','ink_product_events')
    OR(n.nspname='public' AND p.proname LIKE '%group_items%'));`;
const securitySql = `SELECT jsonb_build_object(
  'schemas',(SELECT jsonb_agg(jsonb_build_array(nspname,nspowner::regrole::text,nspacl::text) ORDER BY nspname)
    FROM pg_namespace WHERE nspname IN('public','ink_product','ink_product_engine','ink_product_events')),
  'relations',(SELECT jsonb_agg(jsonb_build_array(n.nspname,c.relname,c.relkind,c.relowner::regrole::text,
    c.relacl::text,c.relrowsecurity,c.relforcerowsecurity) ORDER BY n.nspname,c.relname)
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname IN('ink_product','ink_product_engine','ink_product_events')),
  'policies',(SELECT jsonb_agg(to_jsonb(p) ORDER BY schemaname,tablename,policyname) FROM pg_policies p
    WHERE schemaname IN('ink_product','ink_product_engine','ink_product_events')),
  'defaultAcl',(SELECT jsonb_agg(to_jsonb(d) ORDER BY oid) FROM pg_default_acl d));`;
const key = item => `${item.schema}.${item.name}(${item.args})`;
const target = list => list.find(item => item.schema === "ink_product" && item.name === "read_match_state_v1_grant");
const helper = list => list.find(item => item.schema === "ink_product" && item.name === "touch_match_presence_v1");
let witnessSql;
function dataWitness() {
  if (!witnessSql) {
    const tables = json(`SELECT jsonb_agg(jsonb_build_array(n.nspname,c.relname) ORDER BY n.nspname,c.relname)
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname IN('ink_product','ink_product_engine','ink_product_events') AND c.relkind='r';`);
    witnessSql = "SELECT jsonb_object_agg(name,details ORDER BY name) FROM (" + tables.map(([schema, table]) =>
      `SELECT ${q(schema + "." + table)} AS name,jsonb_build_object('rows',count(*),'sha256',
        encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]')::text,'UTF8')),'hex')) AS details
        FROM ${ident(schema)}.${ident(table)} t`).join(" UNION ALL ") + ") witness;";
  }
  return json(witnessSql);
}
function launch(user, name, args) {
  const task = { done: false, started: performance.now() };
  task.promise = Promise.resolve(user.client.rpc(name, args).abortSignal(AbortSignal.timeout(7000)))
    .catch(error => ({ data: null, error: { code: "FETCH_FAILED", message: error.message } }))
    .then(result => { task.done = true; return { ...result, elapsedMs: performance.now() - task.started }; });
  return task;
}
async function result(task, name) {
  const response = await task.promise;
  assert.equal(response.error, null, name + ": " + JSON.stringify(response.error));
  return response;
}
const rpc = async (user, name, args) => (await result(launch(user, name, args), name)).data;
async function lockGraph(name, test, task) {
  const until = performance.now() + 3000;
  do {
    await delay(25); // Yield HTTP I/O; the catalog condition, not this delay, is the barrier.
    const graph = json(`SELECT coalesce(jsonb_agg(jsonb_build_object('pid',pid,
      'blockedBy',pg_blocking_pids(pid),'waitType',wait_event_type,'waitEvent',wait_event,
      'rpc',${q(name)})),'[]'::jsonb) FROM pg_stat_activity
      WHERE datname='postgres' AND state='active' AND wait_event_type='Lock'
        AND position(${q(name)} in query)>0 AND pid<>pg_backend_pid();`);
    if (test(graph)) return graph;
    assert.equal(task?.done, false, name + " completed without the required lock barrier");
  } while (performance.now() < until);
  throw Error(name + " did not reach the expected lock barrier within 3 seconds");
}
async function completeWhileLocked(task, name) {
  let timer;
  try {
    return await Promise.race([result(task, name), new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(name + " did not return while blocker remained locked")), 3000);
    })]);
  } finally { clearTimeout(timer); }
}

const users = [];
const token = randomUUID().replaceAll("-", "").slice(0, 12);
const binding = { namespace: "ink-s4-product", schemaVersion: "candidate-v3", rulesVersion: "ink-s5-test-v1",
  catalogVersion: "ink-s5-test-v1", modePolicyVersion: "wikipedia-s5-test-v1", policyDigest: hash(token) };
const pages = [0, 1, 2].map(index => ({ id: randomUUID(), page: String(95101 + index),
  revision: String(101 + index), title: "Public contention " + token + " " + index }));
const admin = createClient(runtime.env.API_URL, runtime.env.SERVICE_ROLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } });
let blocker, room, session, owner, granted = false, rehearsal;
const stateName = "get_group_items_product_state_v1";
const actionName = "act_group_items_product_v1";
const args = () => ({ p_room: room, p_session: session, p_binding: binding });
const state = async (user = users[0]) => {
  const response = await rpc(user, stateName, args());
  assert.equal(response.body?.code, "STATE");
  return response.body;
};
const movePayload = (body, page) => ({ expectedProgressVersion: body.self.progressVersion,
  expectedPageId: body.self.currentPageId, expectedRevisionId: body.self.currentRevisionId,
  expectedSnapshotId: body.self.currentSnapshotId, targetPageId: page.page });
const actionArgs = (request, payload) => ({ ...args(), p_request: request, p_operation: "normal_link", p_payload: payload });
const presenceWhere = () => `(session_id,participant_id,owner_epoch)=(${q(session)}::uuid,${q(owner.participant)}::uuid,${owner.epoch})`;
const makeStale = () => sql(`UPDATE ink_product_engine.ink_s3_presence_v1 SET observed_at=clock_timestamp()-interval '10 seconds'
  WHERE ${presenceWhere()};`);
const acquirePresence = async () => Number((await blocker.exec(`BEGIN; SET LOCAL ROLE ink_product_owner;
  SELECT 1 FROM ink_product_engine.ink_s3_presence_v1 WHERE ${presenceWhere()} FOR UPDATE;
  SELECT pg_backend_pid();`)).split("\n").at(-1));

try {
  granted = true;
  sql("GRANT ink_product_owner TO postgres WITH INHERIT TRUE, SET TRUE;");
  assert.equal(sql("SELECT count(*) FROM ink_product.rooms;"), "0", "Dedicated fresh DB required");
  for (let index = 0; index < 3; index++) {
    const username = `rpc_${token}_${index}`, email = username + "@local.test", password = "Local-" + randomUUID() + "!";
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true,
      user_metadata: { username, nickname: "RPC " + index } });
    assert.equal(created.error, null, "Disposable Auth create");
    const client = createClient(runtime.env.API_URL, runtime.env.ANON_KEY,
      { auth: { persistSession: false, autoRefreshToken: false } });
    let signed;
    for (let attempt = 0; attempt < 3; attempt++) {
      signed = await client.auth.signInWithPassword({ email, password });
      if (!signed.error && signed.data.session) break;
      if (attempt < 2) await delay(500 * (attempt + 1));
    }
    assert.equal(signed.error, null, "Disposable Auth sign-in");
    assert.ok(signed.data.session);
    users.push({ id: created.data.user.id, client });
    sql(`INSERT INTO public.profiles(id,username,nickname,synthetic_email)
      VALUES(${q(created.data.user.id)},${q(username)},${q("RPC " + index)},${q(email)}) ON CONFLICT(id) DO NOTHING;`);
  }
  const b = q(JSON.stringify(binding));
  sql(`BEGIN; SET LOCAL ROLE ink_product_owner;
    INSERT INTO ink_product.wiki_snapshots(id,page_id,revision_id,canonical_title,wiki_snapshot_id) VALUES
      ${pages.map(p => `(${q(p.id)},${q(p.page)},${q(p.revision)},${q(p.title)},gen_random_uuid())`).join(",")};
    INSERT INTO ink_product.wiki_documents(snapshot_id,document_html,document_digest) VALUES
      ${pages.map(p => `(${q(p.id)},'<p>Local committed fixture</p>',encode(sha256(convert_to('<p>Local committed fixture</p>','UTF8')),'hex'))`).join(",")};
    INSERT INTO ink_product.wiki_links(snapshot_id,page_id,canonical_title,aliases) VALUES
      ${[[0, 1], [1, 0], [1, 2], [2, 0]].map(([from, to]) => `(${q(pages[from].id)},${q(pages[to].page)},${q(pages[to].title)},'{}')`).join(",")};
    INSERT INTO ink_product.policies VALUES(${b}::jsonb,3,8,1500,${q(pages[0].id)},${q(pages[2].id)});
    INSERT INTO ink_product.wiki_course_pages VALUES
      ${pages.map(p => `(${b}::jsonb,${q(p.page)},${q(p.id)})`).join(",")};
    INSERT INTO ink_product.s5_phase1_policies_v1 VALUES(${b}::jsonb,'s5-phase1-20261113-v1');
    INSERT INTO ink_product.s5_phase2_policies_v1 VALUES(${b}::jsonb);
    INSERT INTO ink_product.s5_phase3_policies_v1 VALUES(${b}::jsonb);
    INSERT INTO ink_product.entry_policy_v1 VALUES('review',${b}::jsonb,true,1,'group-3-8-20m-third-120s-v1')
      ON CONFLICT(channel) DO UPDATE SET binding=excluded.binding,admission_enabled=true;
    COMMIT;`);
  const roomAction = (user, operation, expected = null, payload = {}) => rpc(user, "act_group_items_product_room_v1",
    { p_operation: operation, p_room: operation === "create" || operation === "join" ? null : room,
      p_request: randomUUID(), p_expected_version: expected, p_binding: binding, p_payload: payload });
  const created = await roomAction(users[0], "create");
  assert.equal(created.ok, true); room = created.roomId;
  const code = sql(`SELECT code FROM ink_product.rooms WHERE id=${q(room)};`);
  for (let index = 0; index < users.length; index++) {
    if (index) assert.equal((await roomAction(users[index], "join", null, { roomCode: code })).ok, true);
    const version = sql(`SELECT version::text FROM ink_product.rooms WHERE id=${q(room)};`);
    assert.equal((await roomAction(users[index], "ready", version)).ok, true);
  }
  assert.equal((await roomAction(users[0], "start", sql(`SELECT version::text FROM ink_product.rooms WHERE id=${q(room)};`))).ok, true);
  session = sql(`SELECT session_id FROM ink_product.rooms WHERE id=${q(room)};`);
  owner = json(`SELECT jsonb_build_object('participant',participant_id,'epoch',owner_epoch)
    FROM ink_product.members WHERE room_id=${q(room)} AND actor_id=${q(users[0].id)};`);
  const initial = await state();
  const firstMove = await rpc(users[0], actionName, actionArgs(randomUUID(), movePayload(initial, pages[1])));
  assert.equal(firstMove.body.code, "MOVED");
  const committed = await state();
  assert.equal(committed.self.currentPageId, pages[1].page);
  assert.equal(Number(committed.self.progressVersion), 1);
  assert.equal(sql(`SELECT count(*) FROM ink_product.match_receipts WHERE room_id=${q(room)};`), "1");
  report.checks.existingData = { accounts: 3, playingRooms: 1, committedMoves: 1, committedProductReceipts: 1 };
  console.log("PASS existing room, three authenticated players, normal_link and receipt committed before migration");

  blocker = new Connection("presence blocker");
  await blocker.exec(guard);
  makeStale();
  const baselinePid = await acquirePresence();
  const baselineRead = launch(users[0], stateName, args());
  const baselineGraph = await lockGraph(stateName, graph => graph.some(row => row.blockedBy.includes(baselinePid)), baselineRead);
  assert.equal(baselineRead.done, false);
  await blocker.exec("ROLLBACK;");
  const baselineResponse = await result(baselineRead, "baseline state after release");
  assert.equal(baselineResponse.data.body.code, "STATE");
  assert.equal(Number(baselineResponse.data.body.self.progressVersion), 1);
  report.checks.baselinePublicWait = { graph: baselineGraph, completedOnlyAfterRelease: true, elapsedMs: baselineResponse.elapsedMs };
  console.log("PASS baseline public state waits on the proven presence lock and returns after release");

  const functionsBefore = json(functionsSql), securityBefore = json(securitySql), dataBefore = dataWitness();
  const originalDefinition = sql("SELECT pg_get_functiondef('ink_product.read_match_state_v1_grant(uuid,uuid)'::regprocedure);");
  // pg_get_functiondef returns CREATE DDL without a SQL-command delimiter.
  // Terminate outside its dollar-quoted body before appending the next DDL.
  const originalStatement = originalDefinition.endsWith(";") ? originalDefinition : originalDefinition + ";";
  save("before-functions.json", functionsBefore); save("before-security.json", securityBefore);
  save("before-data.json", dataBefore); save("baseline-files.json", filesBefore);
  rehearsal = fs.mkdtempSync(path.join(fs.realpathSync(process.env.RUNNER_TEMP), "s5-presence-migration-"));
  fs.mkdirSync(path.join(rehearsal, "supabase/migrations"), { recursive: true });
  // Copy config and SQL only; never copy link references, cached credentials,
  // environment files or remote metadata. The project ID names the local DB.
  fs.copyFileSync(path.join(repoRoot, "supabase/config.toml"), path.join(rehearsal, "supabase/config.toml"));
  for (const file of Object.keys(filesBefore)) fs.copyFileSync(path.join(repoRoot, "supabase/migrations", file), path.join(rehearsal, "supabase/migrations", file));
  fs.copyFileSync(migrationFile, path.join(rehearsal, "supabase/migrations", migrationName));
  const applied = runCli(["--workdir", rehearsal, "migration", "up", "--local"], { timeout: 120000 });
  save("migration-cli.log", applied.stdout + applied.stderr);
  assert.equal(applied.status, 0, "Explicit local migration up failed: " + applied.stderr.slice(-2000));
  const historyAfter = history();
  assert.deepEqual(historyAfter, [...historyBefore, migrationVersion]);
  assert.deepEqual(baselineFiles(), filesBefore, "Root migration names and bytes must stay unchanged");
  const functionsAfter = json(functionsSql), securityAfter = json(securitySql), dataAfter = dataWitness();
  assert.deepEqual(dataAfter, dataBefore, "Applying the forward migration must preserve every S5 table row");
  assert.deepEqual(securityAfter, securityBefore, "Schema/table ACLs, RLS and policies must stay unchanged");
  const previousMap = new Map(functionsBefore.map(row => [key(row), row]));
  const changed = functionsAfter.filter(row => JSON.stringify(row) !== JSON.stringify(previousMap.get(key(row))));
  assert.deepEqual(changed.map(row => row.name).sort(), ["read_match_state_v1_grant", "touch_match_presence_v1"]);
  assert.equal(functionsAfter.length, functionsBefore.length + 1);
  const { sha256: beforeHash, sha256Lf: beforeLfHash, ...beforeProperties } = target(functionsBefore);
  const { sha256: afterHash, sha256Lf: afterLfHash, ...afterProperties } = target(functionsAfter);
  assert.notEqual(beforeHash, afterHash); assert.deepEqual(afterProperties, beforeProperties);
  assert.equal(helper(functionsAfter).owner, "ink_product_owner");
  assert.equal(helper(functionsAfter).securityDefiner, false);
  assert.ok(helper(functionsAfter).config.includes("lock_timeout=25ms"));
  for (const role of ["anon", "authenticated", "service_role"]) {
    sql(`BEGIN; SET LOCAL ROLE ${role}; DO $denial$ DECLARE denied boolean:=false; BEGIN
      BEGIN PERFORM ink_product.touch_match_presence_v1(${q(session)},${q(owner.participant)},${owner.epoch});
      EXCEPTION WHEN insufficient_privilege THEN denied:=true; END;
      ASSERT denied,'private helper must reject application roles'; END $denial$; ROLLBACK;`);
  }
  save("after-functions.json", functionsAfter); save("after-security.json", securityAfter); save("after-data.json", dataAfter);
  report.checks.migration = { before: historyBefore.length, after: historyAfter.length,
    unchangedDataTables: Object.keys(dataBefore).length, baselineFilesUnchanged: true,
    changedFunctions: changed.map(key), originalGrantSha256: beforeHash, candidateGrantSha256: afterHash,
    originalGrantSha256Lf: beforeLfHash, candidateGrantSha256Lf: afterLfHash,
    helperSha256: helper(functionsAfter).sha256, publicWrappersAndLegacyUnchanged: true, privilegesUnchanged: true };
  const productionObservation = { observedAt: "2026-11-29T09:35:12Z", source: "parent read-only metadata capture",
    grant: "5351e53a6b5c3e350767093fbb36bbf0aadbdf9841d6465cd079d6df448eea4e",
    legacy: "8226a4b277e89e51b31416103858c43fb79bf3004fd12025fd126b1426f5af39" };
  const legacyBefore = functionsBefore.find(row => row.schema === "ink_product" && row.name === "read_match_state_v1_legacy");
  report.productionFingerprintComparison = { ...productionObservation,
    grantExactMatches: beforeHash === productionObservation.grant,
    grantLfMatchesObservedExact: beforeLfHash === productionObservation.grant,
    legacyExactMatches: legacyBefore.sha256 === productionObservation.legacy,
    legacyLfMatchesObservedExact: legacyBefore.sha256Lf === productionObservation.legacy,
    caveat: "A mismatch requires investigation; LF equality alone is not production approval." };
  console.log("PASS CLI migration 75 -> 76 preserves committed S5 data, public/legacy definitions, RLS and ACLs");

  makeStale();
  await acquirePresence();
  const candidateRead = await completeWhileLocked(launch(users[0], stateName, args()), "candidate public state");
  assert.equal(candidateRead.data.body.code, "STATE");
  assert.equal(Number(candidateRead.data.body.self.progressVersion), 1);
  assert.equal(await blocker.exec("SELECT 1;"), "1", "Blocker transaction remains live until after the response");
  await blocker.exec("ROLLBACK;");
  report.checks.candidatePublicRead = { returnedWithPresenceLockHeld: true, elapsedMs: candidateRead.elapsedMs };
  console.log("PASS candidate public STATE returns while the same stale presence lock remains held");

  const beforeAction = await state();
  const request = randomUUID(), payload = movePayload(beforeAction, pages[0]);
  // Only this owned synthetic fixture's schedule is moved. Usually 1..4 are
  // due. A slow runner may already have supplied an early round, so require
  // at least two further rounds rather than relying on setup taking <20 s.
  const settledBefore = json(`SELECT jsonb_build_object('last',max(closed_through_round),'rows',count(*))
    FROM ink_product_engine.ink_supply_rounds_v1 WHERE session_id=${q(session)};`);
  const targetRound = Math.max(4, settledBefore.last + 2);
  assert.ok(targetRound < 48, "Fixture must remain far from match expiry");
  const ageSeconds = 20 + (targetRound - 1) * 25 + 1;
  sql(`UPDATE ink_product_engine.ink_sessions_v1 SET started_at=clock_timestamp()-make_interval(secs=>${ageSeconds}) WHERE session_id=${q(session)};
    UPDATE ink_product.group_lifecycle_v1 SET started_at=(SELECT started_at FROM ink_product_engine.ink_sessions_v1 WHERE session_id=${q(session)}),
      deadline_at=(SELECT started_at+interval '20 minutes' FROM ink_product_engine.ink_sessions_v1 WHERE session_id=${q(session)}) WHERE room_id=${q(room)};`);
  makeStale();
  const dueBefore = json(`SELECT jsonb_build_object('due',ink_product_engine.ink_s5_phase2_due_v1(session_id,started_at,clock_timestamp()),
    'rounds',(SELECT count(*) FROM ink_product_engine.ink_supply_rounds_v1 WHERE session_id=${q(session)}))
    FROM ink_product_engine.ink_sessions_v1 WHERE session_id=${q(session)};`);
  assert.equal(dueBefore.due, targetRound);
  assert.equal(dueBefore.rounds, settledBefore.rows);
  assert.equal(settledBefore.rows, (settledBefore.last + 1) * 3, "Prior supply must cover every participant");
  const actionPid = await acquirePresence();
  const first = launch(users[0], actionName, actionArgs(request, payload));
  const actionGraph = await lockGraph(actionName, graph => graph.some(row => row.blockedBy.includes(actionPid)), first);
  const duplicate = launch(users[0], actionName, actionArgs(request, payload));
  const duplicateGraph = await lockGraph(actionName, graph => graph.length >= 2, duplicate);
  const pending = await rpc(users[0], "get_group_items_product_receipt_v1", { ...args(), p_request: request });
  assert.equal(pending.body.code, "REQUEST_NOT_OBSERVED", "An uncommitted action is not a visible receipt");
  const during = await completeWhileLocked(launch(users[0], stateName, args()), "state during action and due contention");
  assert.equal(during.data.body.code, "STATE");
  assert.equal(Number(during.data.body.self.progressVersion), Number(beforeAction.self.progressVersion));
  assert.equal(first.done, false); assert.equal(duplicate.done, false);
  assert.equal(Number(sql(`SELECT count(*) FROM ink_product_engine.ink_supply_rounds_v1 WHERE session_id=${q(session)};`)), settledBefore.rows,
    "The action's in-flight due decisions must not leak before commit");
  await blocker.exec("ROLLBACK;");
  const [one, two] = await Promise.all([result(first, "contended action"), result(duplicate, "contended exact duplicate")]);
  assert.equal(one.data.body.code, "MOVED"); assert.deepEqual(two.data.body, one.data.body);
  const afterAction = await state();
  assert.equal(afterAction.self.currentPageId, pages[0].page);
  assert.equal(Number(afterAction.self.progressVersion), Number(beforeAction.self.progressVersion) + 1);
  const receipt = await rpc(users[0], "get_group_items_product_receipt_v1", { ...args(), p_request: request });
  assert.deepEqual(receipt.body, one.data.body);
  const counts = () => json(`SELECT jsonb_build_object(
    'product',(SELECT count(*) FROM ink_product.match_receipts WHERE room_id=${q(room)} AND request_id=${q(request)}),
    'engine',(SELECT count(*) FROM ink_product_engine.ink_receipts_v1 WHERE session_id=${q(session)} AND receipt_id=${q(one.data.body.receiptId)}),
    'moves',(SELECT count(*) FROM ink_product_engine.ink_moves_v1 WHERE session_id=${q(session)} AND receipt_id=${q(one.data.body.receiptId)}),
    'progress',(SELECT progress_version FROM ink_product.members WHERE room_id=${q(room)} AND actor_id=${q(users[0].id)}),
    'allProduct',(SELECT count(*) FROM ink_product.match_receipts WHERE room_id=${q(room)}),
    'allEngine',(SELECT count(*) FROM ink_product_engine.ink_receipts_v1 WHERE session_id=${q(session)}));`);
  const countsBeforeReplay = counts();
  assert.equal(countsBeforeReplay.product, 1); assert.equal(countsBeforeReplay.engine, 1); assert.equal(countsBeforeReplay.moves, 1);
  const replay = await rpc(users[0], actionName, actionArgs(request, payload));
  assert.deepEqual(replay.body, one.data.body); assert.deepEqual(counts(), countsBeforeReplay);
  const conflict = await launch(users[0], actionName, actionArgs(request, { ...payload, targetPageId: pages[2].page })).promise;
  assert.equal(conflict.error?.code, "22023", "Same request with different payload must be refused");
  assert.match(conflict.error?.message || "", /PRODUCT_REQUEST_REUSED/);
  assert.deepEqual(counts(), countsBeforeReplay);
  const rounds = json(`SELECT jsonb_agg(jsonb_build_object('round',closed_through_round,'players',n) ORDER BY closed_through_round)
    FROM(SELECT closed_through_round,count(*) AS n FROM ink_product_engine.ink_supply_rounds_v1
      WHERE session_id=${q(session)} GROUP BY closed_through_round) r;`);
  assert.deepEqual(rounds, Array.from({ length: targetRound + 1 }, (_, round) => ({ round, players: 3 })));
  const consistency = json(`SELECT jsonb_build_object(
    'alignedHeads',(SELECT count(*) FROM ink_product.members p JOIN ink_product_engine.ink_members_v1 e
      ON e.session_id=${q(session)} AND e.participant_id=p.participant_id JOIN ink_product.wiki_snapshots s ON s.id=p.snapshot_id
      WHERE p.room_id=${q(room)} AND p.progress_version=e.progress_version AND(s.page_id,s.revision_id)=(e.current_page_id,e.current_revision_id)),
    'maxHeld',(SELECT coalesce(max(n),0) FROM(SELECT count(*) n FROM ink_product_engine.ink_grants_v1
      WHERE session_id=${q(session)} AND consumed_at IS NULL GROUP BY owner_participant_id,owner_epoch) h),
    'supplyReceiptOrphans',(SELECT count(*) FROM ink_product_engine.ink_supply_rounds_v1 d
      WHERE d.session_id=${q(session)} AND NOT EXISTS(SELECT FROM ink_product_engine.ink_receipts_v1 e WHERE(e.session_id,e.receipt_id)=(d.session_id,d.receipt_id))));`);
  assert.equal(consistency.alignedHeads, 3); assert.ok(consistency.maxHeld <= 2); assert.equal(consistency.supplyReceiptOrphans, 0);
  report.checks.publicActionSupplyContention = { actionGraph, duplicateGraph, stateElapsedMs: during.elapsedMs,
    pendingReceiptHidden: true, concurrentResponsesEqual: true, replayAddedReceipts: 0,
    progressDelta: 1, counts: countsBeforeReplay, dueRounds: rounds, consistency, conflictingPayloadDenied: true };
  console.log(`PASS real public action/state/due contention: exact duplicate and replay move once, one receipt, all ${(targetRound + 1) * 3} supply decisions conserved`);

  const recoveryBefore = dataWitness();
  // Captured original DDL is never guessed from a newer migration. Both live
  // function fingerprints are checked before restoring it in this local drill.
  const recovery = `${guard}
DO $expected$ BEGIN
  ASSERT encode(sha256(convert_to(pg_get_functiondef('ink_product.read_match_state_v1_grant(uuid,uuid)'::regprocedure),'UTF8')),'hex')=${q(afterHash)};
  ASSERT encode(sha256(convert_to(pg_get_functiondef('ink_product.touch_match_presence_v1(uuid,uuid,bigint)'::regprocedure),'UTF8')),'hex')=${q(helper(functionsAfter).sha256)};
END $expected$;
CREATE TEMP TABLE _s5_recovery_owner_grant ON COMMIT DROP AS
  SELECT inherit_option,set_option FROM pg_auth_members
  WHERE roleid='ink_product_owner'::regrole AND member='postgres'::regrole AND grantor='postgres'::regrole;
GRANT ink_product_owner TO postgres WITH INHERIT TRUE, SET TRUE;
SET LOCAL ROLE ink_product_owner;
${originalStatement}
DROP FUNCTION ink_product.touch_match_presence_v1(uuid,uuid,bigint);
RESET ROLE;
DO $restored$ BEGIN
  ASSERT encode(sha256(convert_to(pg_get_functiondef('ink_product.read_match_state_v1_grant(uuid,uuid)'::regprocedure),'UTF8')),'hex')=${q(beforeHash)};
  ASSERT to_regprocedure('ink_product.touch_match_presence_v1(uuid,uuid,bigint)') IS NULL;
END $restored$;
DO $restore_membership$ BEGIN
  IF NOT EXISTS(SELECT FROM pg_temp._s5_recovery_owner_grant) THEN
    REVOKE ink_product_owner FROM postgres GRANTED BY CURRENT_USER;
  ELSE
    IF NOT(SELECT inherit_option FROM pg_temp._s5_recovery_owner_grant) THEN
      GRANT ink_product_owner TO postgres WITH INHERIT FALSE;
    END IF;
    IF NOT(SELECT set_option FROM pg_temp._s5_recovery_owner_grant) THEN
      GRANT ink_product_owner TO postgres WITH SET FALSE;
    END IF;
  END IF;
END $restore_membership$;
`;
  save("recovery-drill.sql", "-- LOCAL-ONLY captured recovery rehearsal. Deliberately ends ROLLBACK.\nBEGIN;\n" + recovery + "ROLLBACK;\n");
  await blocker.exec("BEGIN; " + recovery);
  const restoredFunctions = JSON.parse(await blocker.exec(functionsSql));
  assert.deepEqual(restoredFunctions, functionsBefore, "Recovery restores exact definitions, owners, ACLs and function settings");
  assert.deepEqual(JSON.parse(await blocker.exec(securitySql)), securityBefore);
  assert.deepEqual(JSON.parse(await blocker.exec(witnessSql)), recoveryBefore, "Recovery DDL preserves gameplay data");
  await blocker.exec("ROLLBACK;");
  assert.deepEqual(json(functionsSql), functionsAfter, "Drill rollback reinstates candidate catalog");
  assert.deepEqual(dataWitness(), recoveryBefore);
  assert.deepEqual(history(), historyAfter, "Recovery drill never rewrites migration history");
  save("after-contention-data.json", recoveryBefore);
  report.checks.recovery = { originalFunctionsRestoredInsideTransaction: true, dataPreserved: true,
    originalSecurityRestored: true, drillRolledBack: true, candidateAnd76HistoryRetained: true };
  console.log("PASS guarded recovery drill restores original functions and permissions, preserves gameplay, and rolls back without history surgery");
  report.status = "passed";
} catch (error) {
  report.status = "failed"; report.error = error.message;
  throw error;
} finally {
  try {
    await blocker?.close();
    if (granted) {
      sql(originalMembership ? `GRANT ink_product_owner TO postgres WITH ADMIN ${originalMembership.admin}, INHERIT ${originalMembership.inherit}, SET ${originalMembership.set};`
        : "REVOKE ink_product_owner FROM postgres GRANTED BY CURRENT_USER;");
      assert.deepEqual(json(membershipSql), originalMembership, "Restore the original migration-role membership");
    }
    assert.deepEqual(baselineFiles(), filesBefore);
    report.checks.cleanup = { blockerClosed: true, ownerMembershipRestored: true, baselineFilesUnchanged: true };
  } catch (error) {
    report.status = "failed"; report.cleanupErrors = [...(report.cleanupErrors || []), error.message];
    if (!report.error) { report.error = error.message; throw error; }
  } finally {
    report.completedAt = new Date().toISOString();
    save("summary.json", report);
    if (rehearsal) fs.rmSync(rehearsal, { recursive: true, force: true });
  }
}
console.log("PASS public-RPC presence migration rehearsal; all committed fixtures expire with disposable Docker");
