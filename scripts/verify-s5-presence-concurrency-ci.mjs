// Review-only, two-connection regression against the named disposable CI DB.
// Run after the ordinary SQL/browser suites: committed synthetic engine rows
// are removed with that container, never copied into a migration or hosted DB.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { EXPECTED_IMAGE, repoRoot } from "./supabase-runtime-common.mjs";

const container = "supabase_db_wiki-packet13-r2-clean158";
assert.equal(process.env.CI, "true", "This fixture is restricted to disposable CI");
assert.deepEqual(process.argv.slice(2), ["--local-only"], "Explicit --local-only is required");
assert.ok(!process.env.DOCKER_HOST || process.env.DOCKER_HOST === "unix:///var/run/docker.sock",
  "A remote Docker host is not allowed");
assert.ok(!process.env.DOCKER_CONTEXT || process.env.DOCKER_CONTEXT === "default",
  "A remote Docker context is not allowed");

function docker(args, input) {
  const result = spawnSync("docker", args, { cwd: repoRoot, input, encoding: "utf8",
    timeout: 15_000, maxBuffer: 2 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    throw Error("Disposable Docker command failed: " + (result.error?.message || result.stderr));
  }
  return result.stdout.trim();
}
const context = JSON.parse(docker(["context", "inspect", "--format", "{{json .Endpoints.docker.Host}}"]));
assert.equal(context, "unix:///var/run/docker.sock", "Docker must use the local Unix socket");
const info = JSON.parse(docker(["inspect", container, "--format", "{{json .}}"]));
assert.equal(info.Name, "/" + container);
assert.equal(info.Config.Image, EXPECTED_IMAGE);
assert.equal(info.State.Running, true);

const psqlArgs = ["exec", "-i", "--user", "postgres", "--env",
  "PGOPTIONS=-c app.s5_presence_review=local-only -c plpgsql.check_asserts=on -c statement_timeout=1500ms -c idle_in_transaction_session_timeout=10s",
  container, "psql", "-Xw", "-h", "/var/run/postgresql", "-p", "5432",
  "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-qAt", "-f", "-"];
const sql = statement => docker(psqlArgs, statement);
const q = value => "'" + String(value).replaceAll("'", "''") + "'";
const guard = `DO $guard$ BEGIN
  ASSERT current_setting('app.s5_presence_review',true)='local-only';
  ASSERT current_database()='postgres' AND current_user='postgres' AND inet_server_addr() IS NULL;
  ASSERT EXISTS(SELECT FROM pg_proc
    WHERE oid=to_regprocedure('ink_product.touch_match_presence_v1(uuid,uuid,bigint)')
      AND proconfig @> ARRAY['lock_timeout=25ms']);
END $guard$;`;
sql(guard);
const originalGrant = JSON.parse(sql(`SELECT coalesce((SELECT jsonb_build_object(
  'inherit',inherit_option,'set',set_option,'admin',admin_option) FROM pg_auth_members
  WHERE roleid='ink_product_owner'::regrole AND member='postgres'::regrole
    AND grantor='postgres'::regrole),'null'::jsonb);`));

// A command completes only after psql emits its marker. No sleep is used to
// guess whether the other connection has acquired or released a row lock.
class Connection {
  constructor(name) {
    this.name = name;
    this.stderr = "";
    this.closed = false;
    this.child = spawn("docker", psqlArgs, { cwd: repoRoot, stdio: ["pipe", "pipe", "pipe"] });
    this.child.stderr.on("data", chunk => { this.stderr = (this.stderr + chunk).slice(-4000); });
    createInterface({ input: this.child.stdout }).on("line", line => {
      const pending = this.pending;
      if (!pending) return;
      if (line.trim() !== pending.marker) {
        if (line.trim()) pending.lines.push(line.trim());
        return;
      }
      clearTimeout(pending.timer);
      this.pending = null;
      pending.resolve(pending.lines.join("\n"));
    });
    this.done = new Promise(resolve => {
      this.child.on("error", error => this.fail(error));
      this.child.on("close", code => {
        this.closed = true;
        this.fail(Error(`${name} psql exited (${code}): ${this.stderr}`));
        resolve();
      });
    });
    this.child.stdin.on("error", error => this.fail(error));
  }
  fail(error) {
    if (!this.pending) return;
    clearTimeout(this.pending.timer);
    this.pending.reject(error);
    this.pending = null;
  }
  exec(statement) {
    assert.ok(!this.closed && !this.pending, `${this.name} must be idle and connected`);
    return new Promise((resolve, reject) => {
      const marker = "presence_" + randomUUID().replaceAll("-", "");
      const timer = setTimeout(() => {
        this.fail(Error(`${this.name} command exceeded 5 seconds: ${this.stderr}`));
        this.child.kill("SIGTERM");
      }, 5000);
      this.pending = { marker, timer, lines: [], resolve, reject };
      this.child.stdin.write(statement + "\n\\echo " + marker + "\n");
    });
  }
  async close() {
    if (!this.closed) this.child.stdin.end("ROLLBACK;\n\\q\n");
    await this.done;
  }
}

const session = randomUUID();
const members = [0, 1, 2].map(() => ({ actor: randomUUID(), participant: randomUUID() }));
const [recent, stale, missing] = members;
const key = member => `(session_id,participant_id,owner_epoch)=(${q(session)}::uuid,${q(member.participant)}::uuid,1)`;
const call = member => `ink_product.touch_match_presence_v1(${q(session)}::uuid,${q(member.participant)}::uuid,1)`;
const begin = "BEGIN; SET LOCAL ROLE ink_product_owner; SET LOCAL lock_timeout='900ms';";
const snapshot = member => `SELECT jsonb_build_object('observed',observed_at)
  FROM ink_product_engine.ink_s3_presence_v1 WHERE ${key(member)};`;
const touch = member => `${begin}
  DO $touch$ DECLARE started timestamptz:=clock_timestamp(); BEGIN
    PERFORM ${call(member)};
    PERFORM set_config('app.presence_elapsed_ms',
      (extract(epoch FROM clock_timestamp()-started)*1000)::text,true);
  END $touch$;
  SELECT jsonb_build_object('elapsedMs',current_setting('app.presence_elapsed_ms')::numeric,
    'lockTimeout',current_setting('lock_timeout'),
    'observed',(SELECT observed_at FROM ink_product_engine.ink_s3_presence_v1 WHERE ${key(member)}));`;
const assertReturn = result => {
  assert.equal(result.lockTimeout, "900ms", "Function must restore the caller lock_timeout");
  assert.ok(result.elapsedMs < 500, `Presence work took ${result.elapsedMs} ms`);
};
let a, b, granted = false;
try {
  // This minimal fixture preserves all FK, CHECK and RLS rules. It does not
  // create a playable room or modify the review admission policy.
  // Product engines require test_only=false; isolation is enforced by Docker.
  granted = true;
  sql(`BEGIN; ${guard}
    GRANT ink_product_owner TO postgres WITH INHERIT FALSE, SET TRUE;
    INSERT INTO auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
      VALUES ${members.map(m => `(${q(m.actor)},'authenticated','authenticated',${q(m.actor + "@example.invalid")},'{}','{}',now(),now())`).join(",")};
    INSERT INTO public.profiles(id,username,nickname,synthetic_email)
      VALUES ${members.map(m => `(${q(m.actor)},${q("presence_" + m.actor.replaceAll("-", "").slice(0,12))},'Presence concurrency',${q(m.actor + "@example.invalid")})`).join(",")}
      ON CONFLICT(id) DO NOTHING;
    SET LOCAL ROLE ink_product_owner;
    INSERT INTO ink_product_engine.ink_sessions_v1
      (session_id,mode,lifecycle_state,schema_version,rules_version,catalog_version,mode_policy_version,
       policy_digest,started_at,state_revision,next_acceptance_seq,test_only,init_request_id,init_fingerprint,init_canonical_payload)
      VALUES (${q(session)},'group_items','playing','candidate-v3','ink-s5-test-v1','ink-s5-test-v1',
        'wikipedia-s5-test-v1',decode(repeat('c',64),'hex'),clock_timestamp(),0,1,false,
        gen_random_uuid(),decode(repeat('c',64),'hex'),'{}');
    INSERT INTO ink_product_engine.ink_s3_sessions_v1
      (session_id,binding_digest,schedule_id,document_graph_id,pool_digest,private_rng_seed)
      VALUES (${q(session)},decode(repeat('c',64),'hex'),'s3-fixture-0-20-25','s3-fixture-forest-v1',
        decode(repeat('c',64),'hex'),decode(repeat('c',64),'hex'));
    INSERT INTO ink_product_engine.ink_members_v1
      (session_id,participant_id,user_id,owner_epoch,member_role,player_status,inventory_version,
       progress_version,recipient_event_seq,current_page_id,current_revision_id,move_count)
      VALUES ${members.map(m => `(${q(session)},${q(m.participant)},${q(m.actor)},1,'player','playing',0,0,0,'11','101',0)`).join(",")};
    INSERT INTO ink_product_engine.ink_s3_presence_v1 VALUES
      (${q(session)},${q(recent.participant)},1,clock_timestamp()),
      (${q(session)},${q(stale.participant)},1,clock_timestamp()-interval '10 seconds');
    COMMIT;`);
  a = new Connection("A");
  b = new Connection("B");
  await Promise.all([a.exec(guard), b.exec(guard)]);

  // A recent no-op must not retain a tuple lock in the reader transaction.
  const beforeRecent = JSON.parse(await a.exec(`${begin}
    UPDATE ink_product_engine.ink_s3_presence_v1 SET observed_at=clock_timestamp() WHERE ${key(recent)};
    ${snapshot(recent)} COMMIT;`));
  const freshResult = JSON.parse(await b.exec(touch(recent)));
  assertReturn(freshResult);
  assert.equal(freshResult.observed, beforeRecent.observed, "Recent read must not rewrite the row");
  assert.equal(await a.exec(`${begin} SELECT 1 FROM ink_product_engine.ink_s3_presence_v1
    WHERE ${key(recent)} FOR UPDATE NOWAIT; ROLLBACK;`), "1");
  await b.exec("ROLLBACK;");
  console.log(`PASS recent heartbeat retains no row lock (${freshResult.elapsedMs} ms)`);

  // Connection A remains inside its locking transaction until B has returned.
  const staleLockOutput = await a.exec(`${begin} ${snapshot(stale)}
    SELECT 1 FROM ink_product_engine.ink_s3_presence_v1 WHERE ${key(stale)} FOR UPDATE;`);
  const beforeStale = JSON.parse(staleLockOutput.split("\n")[0]);
  const skipped = JSON.parse(await b.exec(touch(stale)));
  assertReturn(skipped);
  assert.equal(skipped.observed, beforeStale.observed, "Locked stale row must remain unchanged");
  await b.exec("COMMIT;");
  await a.exec("ROLLBACK;");
  const refreshed = JSON.parse(await b.exec(touch(stale)));
  assertReturn(refreshed);
  assert.ok(Date.parse(refreshed.observed) > Date.parse(beforeStale.observed));
  await b.exec("COMMIT;");
  console.log(`PASS locked stale heartbeat returns and resumes after release (${skipped.elapsedMs} ms)`);

  // A owns an uncommitted first insert. B must hit the helper's 25 ms budget,
  // return with a usable transaction, then create the row when A rolls back.
  await a.exec(`${begin} INSERT INTO ink_product_engine.ink_s3_presence_v1
    VALUES (${q(session)},${q(missing.participant)},1,clock_timestamp());`);
  const contended = JSON.parse(await b.exec(touch(missing)));
  assertReturn(contended);
  assert.ok(contended.elapsedMs >= 15, "The uncommitted insert must actually cause a lock wait");
  assert.equal(contended.observed, null, "No uncommitted or aborted presence may become visible");
  assert.equal(await b.exec("SELECT 42; COMMIT;"), "42", "Reader transaction remains usable");
  await a.exec("ROLLBACK;");
  const initialized = JSON.parse(await b.exec(touch(missing)));
  assertReturn(initialized);
  assert.ok(initialized.observed, "A later call must create the missing row");
  await b.exec("COMMIT;");
  const beforeRetry = JSON.parse(await a.exec(`${begin}
    UPDATE ink_product_engine.ink_s3_presence_v1 SET observed_at=clock_timestamp()-interval '10 seconds'
      WHERE ${key(missing)}; ${snapshot(missing)} COMMIT;`));
  const retried = JSON.parse(await b.exec(touch(missing)));
  assertReturn(retried);
  assert.ok(Date.parse(retried.observed) > Date.parse(beforeRetry.observed));
  await b.exec("COMMIT;");
  console.log(`PASS first-insert wait is bounded and later creation/update recover (${contended.elapsedMs} ms; configured 25 ms)`);

  for (const role of ["anon", "authenticated", "service_role"]) {
    await a.exec(`BEGIN; SET LOCAL ROLE ${role};
      DO $denied$ DECLARE denied boolean:=false; BEGIN
        BEGIN PERFORM ${call(recent)}; EXCEPTION WHEN insufficient_privilege THEN denied:=true; END;
        ASSERT denied,'Browser/service role must not invoke the private helper';
      END $denied$; ROLLBACK;`);
  }
  console.log("PASS private helper rejects anon, authenticated and service_role calls");
} finally {
  await Promise.allSettled([a?.close(), b?.close()]);
  if (granted) {
    sql(originalGrant ? `GRANT ink_product_owner TO postgres WITH
      ADMIN ${originalGrant.admin}, INHERIT ${originalGrant.inherit}, SET ${originalGrant.set};`
      : "REVOKE ink_product_owner FROM postgres GRANTED BY CURRENT_USER;");
    const restored = JSON.parse(sql(`SELECT coalesce((SELECT jsonb_build_object(
      'inherit',inherit_option,'set',set_option,'admin',admin_option) FROM pg_auth_members
      WHERE roleid='ink_product_owner'::regrole AND member='postgres'::regrole
        AND grantor='postgres'::regrole),'null'::jsonb);`));
    assert.deepEqual(restored, originalGrant, "Original owner-role membership must be restored");
  }
}
console.log("PASS two-connection presence regression; committed fixtures expire with disposable Docker");
