// Only a disposable GitHub Actions Docker stack may execute this SQL proposal.
// The repository's 75 migration files and hosted projects remain untouched.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { EXPECTED_CLI_VERSION, TARGET_PROJECT_ID, expectedDbContainer,
  inspectContainer, readProjectId, repoRoot, runCli, runPsql } from "./supabase-runtime-common.mjs";
import { parseTapTranscript } from "./supabase-runtime-validation.mjs";

assert.equal(process.env.CI, "true");
assert.equal(process.env.GITHUB_ACTIONS, "true");
assert.ok(!process.env.WIKI_VALIDATION_WORKDIR && !process.env.SUPABASE_DB_CONTAINER,
  "No alternate database targets");
assert.equal(readProjectId(), TARGET_PROJECT_ID);
const cli = runCli(["--version"]);
assert.equal(cli.status, 0);
assert.equal(cli.stdout.trim(), EXPECTED_CLI_VERSION);
const container = expectedDbContainer();
const inspected = inspectContainer(container);
assert.equal(inspected.status, 0);
assert.equal(JSON.parse(inspected.stdout).State?.Health?.Status, "healthy");

const directory = path.join(repoRoot, "test-results/postrelease-feedback");
fs.mkdirSync(directory, { recursive: true });
const proposal = path.join(repoRoot, "server-proposals/duel-rematch-target-reset-20261129");
const candidate = fs.readFileSync(path.join(proposal, "candidate.sql"), "utf8");
const regression = fs.readFileSync(path.join(proposal, "regression.sql"), "utf8");
const productionObservation = JSON.parse(fs.readFileSync(path.join(proposal, "production-readonly-20261129.json"), "utf8"));
const hash = value => createHash("sha256").update(value).digest("hex");
const source = arg => execFileSync("git", arg, { cwd: repoRoot, encoding: "utf8" }).trim();
const identity = "duel_v4.run_command(duel_v4.rooms,duel_v4.members,uuid,text,jsonb,timestamptz)";
const quoted = value => "'" + String(value).replaceAll("'", "''") + "'";
let sqlCalls = 0;
function sql(statement) {
  sqlCalls += 1;
  const result = runPsql(container, statement, { timeout: 120000 });
  if (result.status !== 0) {
    const redact = value => String(value).replace(/\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[JWT REDACTED]");
    const failure = { status: result.status, stdout: redact(result.stdout).slice(-18000), stderr: redact(result.stderr).slice(-6000) };
    fs.writeFileSync(path.join(directory, `sql-failure-${sqlCalls}.json`), JSON.stringify(failure, null, 2) + "\n");
    throw Error("LOCAL_PROPOSAL_SQL_FAILED: " + failure.stderr.slice(-4000));
  }
  return result.stdout.trim();
}
const metadataSql = `select jsonb_build_object(
  'migrationCount',(select count(*) from supabase_migrations.schema_migrations),
  'lastMigration',(select max(version) from supabase_migrations.schema_migrations),
  'presenceHelperExists',to_regprocedure('ink_product.touch_match_presence_v1(uuid,uuid,bigint)') is not null,
  'definition',pg_get_functiondef(${quoted(identity)}::regprocedure),
  'security',(select jsonb_build_object('owner',pg_get_userbyid(proowner),'acl',proacl,
    'definer',prosecdef,'config',proconfig,'volatility',provolatile,'parallel',proparallel)
    from pg_proc where oid=${quoted(identity)}::regprocedure),
  'functions',(select jsonb_object_agg(p.oid::regprocedure::text,
    jsonb_build_object('definitionMd5',md5(pg_get_functiondef(p.oid)),
      'owner',p.proowner,'acl',p.proacl,'definer',p.prosecdef,'config',p.proconfig))
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where p.prokind='f' and (n.nspname in ('public','private','duel_v4','duel_v4_events')
      or n.nspname like 'ink\\_%' escape '\\'))
)::text;`;
const metadata = () => JSON.parse(sql(metadataSql));
const initial = metadata();
assert.equal(initial.migrationCount, 75);
assert.equal(initial.lastMigration, "20261128075609");
assert.equal(initial.presenceHelperExists, false);
assert.equal(initial.security.definer, false);
assert.equal(hash(initial.definition), productionObservation.exactDefinitionSha256,
  "Disposable baseline matches the observed production function byte-for-byte");
const oldInsert = "insert into duel_v4.rooms(host_id,creation_request,replay_of,target_id) values(actor,request,room.id,room.target_id)";
const newInsert = "insert into duel_v4.rooms(host_id,creation_request,replay_of) values(actor,request,room.id)";
assert.equal(initial.definition.split(oldInsert).length, 2, "Exactly one reviewed rematch creation branch");

sql("begin;\n" + candidate + "\ncommit;");
const patched = metadata();
assert.equal(patched.definition, initial.definition.replace(oldInsert, newInsert));
assert.deepEqual(patched.security, initial.security);
assert.equal(patched.migrationCount, initial.migrationCount);
assert.equal(patched.lastMigration, initial.lastMigration);
assert.equal(patched.presenceHelperExists, false);
const changed = Object.keys(initial.functions).filter(key =>
  JSON.stringify(initial.functions[key]) !== JSON.stringify(patched.functions[key]));
assert.equal(changed.length, 1, "Only the internal duel command definition changes");
assert.ok(changed[0].startsWith("duel_v4.run_command("));
assert.deepEqual(Object.keys(patched.functions).sort(), Object.keys(initial.functions).sort());

const transcript = sql("set app.duel_rematch_review = 'local-only';\n" + regression).replace(/\r\n/g, "\n");
fs.writeFileSync(path.join(directory, "rematch-target-pgtap.log"), transcript + "\n");
const plans = [...transcript.matchAll(/^\s*1\.\.(\d+)\s*$/gm)].map(match => Number(match[1]));
assert.equal(plans.length, 1, "A complete pgTAP plan is required");
assert.equal(plans[0], 34, "All 34 rematch authority and preservation checks execute");
const tap = parseTapTranscript(transcript, plans[0]);
assert.equal(tap.pass, true, tap.detail);

// Rehearse restoring the exact original definition transactionally. ROLLBACK
// keeps the candidate installed for the subsequent full pgTAP/browser gate.
const restored = JSON.parse(sql("begin;\n" + initial.definition + ";\n" + metadataSql + "\nrollback;")
  .split("\n").find(line => line.startsWith("{")));
assert.deepEqual(restored, initial, "Rollback drill restores every tracked function and security property");
const afterDrill = metadata();
assert.deepEqual(afterDrill, patched, "Rollback leaves the reviewed candidate available for browser QA");

const result = {
  status: "passed", completedAt: new Date().toISOString(),
  source: { commit: source(["rev-parse", "HEAD"]), tree: source(["rev-parse", "HEAD^{tree}"]),
    trackedChanges: source(["status", "--porcelain", "--untracked-files=no"]).split("\n").filter(Boolean) },
  proposal: { candidateSha256: hash(candidate), regressionSha256: hash(regression),
    originalFunctionSha256: hash(initial.definition), candidateFunctionSha256: hash(patched.definition),
    productionFunctionExactHashMatched: true, productionObservationAt: productionObservation.observedAtUtc },
  database: { migrationCount: initial.migrationCount, lastMigration: initial.lastMigration,
    presenceHelperExists: false, changedFunctions: changed, securityPreserved: true },
  pgTap: { assertions: plans[0], pass: tap.pass, detail: tap.detail },
  restoration: { originalDefinitionAndSecurityRestoredInTransaction: true, drillRolledBack: true },
  limits: ["Disposable Docker and synthetic users only", "No root migration or production change", "Browser verification is a separate later workflow step", "Defense inventory policy is not implemented"]
};
fs.writeFileSync(path.join(directory, "rematch-target-summary.json"), JSON.stringify(result, null, 2) + "\n");
console.log("PASS rematch target proposal: " + plans[0] + " assertions; exact definition/security restoration; only one function changed");
