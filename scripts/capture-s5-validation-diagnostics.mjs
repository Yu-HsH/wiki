// Bounded evidence from this job's disposable Docker stack, including failures
// before the browser runner has created its own evidence directory.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { readProjectId, repoRoot, safeLogText, TARGET_PROJECT_ID } from "./supabase-runtime-common.mjs";

assert.equal(process.env.CI, "true");
assert.equal(process.env.GITHUB_ACTIONS, "true");
assert.equal(readProjectId(), TARGET_PROJECT_ID);
assert.ok(!process.env.WIKI_VALIDATION_WORKDIR && !process.env.SUPABASE_DB_CONTAINER);
const [folder, outcome] = process.argv.slice(2);
assert.match(folder ?? "", /^test-results\/(?:s5-v4-sustained-[38]|s5-public-contention)$/);
assert.ok(["success", "failure", "cancelled"].includes(outcome));
const directory = path.join(repoRoot, folder);
fs.mkdirSync(directory, { recursive: true });
const command = (name, args) => {
  const result = spawnSync(name, args, { cwd: repoRoot, encoding: "utf8", timeout: 10000, maxBuffer: 2 * 1024 * 1024 });
  return { exit: result.status, signal: result.signal,
    output: safeLogText((result.stdout || "") + (result.stderr || "") + (result.error?.message || "")) };
};
const git = args => command("git", args).output.trim();
const record = { recordedAt: new Date().toISOString(), outcome,
  runId: process.env.GITHUB_RUN_ID, job: process.env.GITHUB_JOB,
  source: { commit: git(["rev-parse", "HEAD"]), tree: git(["rev-parse", "HEAD^{tree}"]) },
  databaseVariant: process.env.S5_VALIDATION_DB_VARIANT || "populated-migration-rehearsal",
  migrationFiles: fs.readdirSync(path.join(repoRoot, "supabase", "migrations")).filter(file => file.endsWith(".sql")).length,
};
if (outcome !== "success") {
  record.containers = {};
  for (const service of ["db", "rest"]) {
    const container = `supabase_${service}_${TARGET_PROJECT_ID}`;
    record.containers[service] = command("docker", ["inspect", "--format", "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}", container]);
    const log = command("docker", ["logs", "--tail", "200", container]);
    fs.writeFileSync(path.join(directory, `local-${service}-failure.log`), log.output);
  }
}
fs.writeFileSync(path.join(directory, "ci-job-status.json"), JSON.stringify(record, null, 2) + "\n");
console.log(`Saved ${outcome} diagnostics in ${folder}`);
