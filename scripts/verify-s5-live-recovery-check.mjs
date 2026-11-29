// Imported by the existing disposable S5 browser runner; never a hosted test.
// This checks browser recovery over a real four-minute match. It does not
// reproduce the production database's original lock/pool exhaustion incident.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const HOLD_MS = 240_000;
const FAULT_AFTER_MS = 45_000;
const FAULT_MS = 15_000;
const RPC_WAIT_MS = 45_000;
const TRACKER = "__s5LiveRecoveryDocumentCheck";
const STATE_RPC = "/rest/v1/rpc/get_group_items_product_state_v1";
const ACTION_RPC = "/rest/v1/rpc/act_group_items_product_v1";
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function sourceRevision() {
  try {
    const git = args => execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" }).trimEnd();
    return {
      commit: git(["rev-parse", "HEAD"]),
      tree: git(["rev-parse", "HEAD^{tree}"]),
      uncommitted: Boolean(git(["status", "--porcelain"])),
      trackedChanges: git(["status", "--porcelain", "--untracked-files=no"]).split("\n").filter(Boolean),
      untrackedPaths: git(["ls-files", "--others", "--exclude-standard"]).split("\n").filter(Boolean),
    };
  } catch { return { commit: null, tree: null, uncommitted: null, trackedChanges: null, untrackedPaths: null }; }
}

function intervalSummary(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return { count: sorted.length, minMs: sorted[0],
    medianMs: sorted[Math.floor(sorted.length / 2)],
    p95Ms: sorted[Math.floor((sorted.length - 1) * 0.95)], maxMs: sorted.at(-1) };
}

async function installDocumentCheck(page) {
  await page.locator(".gip-document article.article-content").waitFor({ state: "visible", timeout: 30_000 });
  return page.evaluate(key => {
    const read = () => {
      const article = document.querySelector(".gip-document article.article-content");
      return { article, text: article?.textContent.replace(/\s+/g, " ").trim() ?? "",
        links: JSON.stringify([...article?.querySelectorAll("a[data-wiki-title]") ?? []]
          .map(link => link.getAttribute("data-wiki-title"))) };
    };
    const original = read();
    if (!original.text || !original.article) throw Error("The active fixture article must already be loaded");
    window[key]?.observer.disconnect();
    const tracker = { observations: 0, missing: 0, changed: 0,
      sample() {
        const value = read();
        this.observations++;
        if (!value.article || !value.text) this.missing++;
        if (value.text !== original.text || value.links !== original.links) this.changed++;
        return { articlePresent: Boolean(value.article && value.text),
          sameArticle: value.text === original.text && value.links === original.links,
          readOnly: Boolean(value.article?.closest(".wr-readonly")),
          reconnecting: [...document.querySelectorAll(".item-race-status[role='status']")]
            .some(node => node.textContent.includes("경기 연결을 다시 확인하고 있어요.")),
          phase: document.querySelector("[data-product-group-phase]")?.getAttribute("data-product-group-phase"),
          observations: this.observations, missing: this.missing, changed: this.changed };
      } };
    tracker.observer = new MutationObserver(() => tracker.sample());
    tracker.observer.observe(document.body, { childList: true, subtree: true });
    window[key] = tracker;
    return { characters: original.text.length,
      linkCount: original.article.querySelectorAll("a[data-wiki-title]").length };
  }, TRACKER);
}

const documentState = page => page.evaluate(key => window[key]?.sample() ?? null, TRACKER);
const removeDocumentCheck = page => page.evaluate(key => {
  window[key]?.observer.disconnect(); delete window[key];
}, TRACKER);

function watchStateRequests(agent, index, { apiUrl, room, session, elapsed }) {
  const byRequest = new WeakMap(), active = new Set(), parsing = new Set();
  const records = [], stateSamples = [], injectionSamples = [];
  const stats = { player: index + 1, stateRequests: 0, successfulStates: 0,
    terminalStates: 0, invalidScopes: 0, failedRequests: 0, unreadableResponses: 0,
    maxConcurrentStateRequests: 0, successfulGoalClicks: 0, requestTimelineTruncated: false };
  let previousStart = null;
  const startGaps = [];
  let firstServerAt = null, lastServerAt = null, lastState = null;
  let recoveredAt = null;
  const roundsAfterRecovery = new Set();

  function capture(request) {
    if (byRequest.has(request)) return byRequest.get(request);
    const url = new URL(request.url());
    if (url.origin !== apiUrl || request.method() !== "POST") return null;
    let body;
    try { body = request.postDataJSON(); } catch { return null; }
    if (body?.p_room !== room || body?.p_session !== session) return null;
    const kind = url.pathname === STATE_RPC ? "state"
      : url.pathname === ACTION_RPC && body.p_operation === "normal_link" ? "goal-link" : null;
    if (!kind) return null;
    const record = { kind, startedAtMs: elapsed(), status: null, injected: false };
    byRequest.set(request, record);
    if (records.length === 1024) { records.shift(); stats.requestTimelineTruncated = true; }
    records.push(record);
    if (kind === "state") {
      stats.stateRequests++;
      active.add(request);
      stats.maxConcurrentStateRequests = Math.max(stats.maxConcurrentStateRequests, active.size);
      if (previousStart !== null) {
        if (startGaps.length === 1024) startGaps.shift();
        startGaps.push(record.startedAtMs - previousStart);
      }
      previousStart = record.startedAtMs;
    }
    return record;
  }

  const finish = request => {
    const record = byRequest.get(request);
    if (record) record.finishedAtMs = elapsed();
    active.delete(request);
  };
  const failed = request => {
    const record = byRequest.get(request);
    if (record) { record.failed = true; stats.failedRequests++; }
    finish(request);
  };
  const response = reply => {
    const record = byRequest.get(reply.request());
    if (!record) return;
    record.status = reply.status();
    if (!reply.ok()) return;
    const task = (async () => {
      const data = await reply.json();
      const validScope = data?.scope?.sessionId === session && data.scope.actorId === agent.user.id;
      if (!validScope) { stats.invalidScopes++; return; }
      const body = data.body;
      if (record.kind === "goal-link") {
        if (body?.code === "MOVED") stats.successfulGoalClicks++;
        return;
      }
      if (body?.code === "SESSION_TERMINAL") { stats.terminalStates++; return; }
      if (body?.code !== "STATE" || body?.self?.status !== "playing" || body.readOnly !== false) return;
      const round = Number(body.supply?.lastClosedRound);
      const serverAt = Date.parse(body.serverObservedAt);
      if (!Number.isSafeInteger(round) || round < 0 || !Number.isFinite(serverAt)) return;
      stats.successfulStates++;
      firstServerAt ??= serverAt;
      lastServerAt = Math.max(lastServerAt ?? serverAt, serverAt);
      lastState = { receivedAtMs: elapsed(), startedAtMs: record.startedAtMs, round };
      if (stateSamples.length === 1024) stateSamples.shift();
      stateSamples.push(lastState);
      if (recoveredAt !== null && record.startedAtMs >= recoveredAt) roundsAfterRecovery.add(round);
    })().catch(() => { stats.unreadableResponses++; }).finally(() => parsing.delete(task));
    parsing.add(task);
  };
  agent.page.on("request", capture);
  agent.page.on("response", response);
  agent.page.on("requestfinished", finish);
  agent.page.on("requestfailed", failed);

  return {
    stats, capture, injectionSamples, parsing,
    get lastState() { return lastState; },
    markRecovered(at) { recoveredAt = at; if (lastState) roundsAfterRecovery.add(lastState.round); },
    summary() {
      const retryGaps = injectionSamples.slice(1).flatMap((sample, i) =>
        injectionSamples[i].fulfilledAtMs === null ? []
          : [sample.startedAtMs - injectionSamples[i].fulfilledAtMs]);
      return { ...stats, serverObservationSpanMs: firstServerAt === null ? null : lastServerAt - firstServerAt,
        requestStartIntervals: intervalSummary(startGaps), failureRetryIntervals: intervalSummary(retryGaps),
        initialSupplyRound: stateSamples[0]?.round ?? null, lastSupplyRound: lastState?.round ?? null,
        supplyRoundsAfterRecovery: [...roundsAfterRecovery].sort((a, b) => a - b),
        stateSamples, requestTimeline: records };
    },
    close() {
      agent.page.off("request", capture); agent.page.off("response", response);
      agent.page.off("requestfinished", finish); agent.page.off("requestfailed", failed);
    },
  };
}

/**
 * Call once for groupRound(3), after the existing gameplay checks. The supplied
 * callback is the existing verifyS5FinishAndRematch; do not call it twice.
 * agents are the runner's {user, context, page, errors} objects. No credential,
 * request headers, response payloads, actor identifiers or article text is saved.
 */
export async function verifyS5LiveRecovery({ agents, room, session, apiUrl, directory,
  localReview = false, finishAndRematch }) {
  assert.equal(agents?.length, 3, "Live recovery requires the existing three-player fixture");
  assert.equal(new Set(agents.map(agent => agent.context)).size, 3, "Use three separate browser contexts");
  assert.equal(new Set(agents.map(agent => agent.user?.id)).size, 3, "Use three separate authenticated actors");
  assert.equal(typeof finishAndRematch, "function", "Pass the existing real finish/rematch check");
  assert.equal(apiUrl, localReview ? "http://127.0.0.1:59321" : "http://127.0.0.1:54321",
    "Only the existing disposable loopback Supabase is allowed");
  if (!localReview) {
    assert.equal(process.env.CI, "true"); assert.equal(process.env.GITHUB_ACTIONS, "true");
  }
  const uiOrigin = localReview ? "http://127.0.0.1:59317" : "http://127.0.0.1:5187";
  for (const { page } of agents) assert.equal(page.url(), `${uiOrigin}/multiplayer/group-items/${room}`);
  const expectedDirectory = localReview ? path.join(repoRoot, ".temp/review-r1-r4/evidence/s5-v4-browser")
    : path.join(repoRoot, "test-results/s5-v4-browser");
  assert.equal(path.resolve(directory), expectedDirectory, "Use the existing browser evidence directory");
  await fs.mkdir(directory, { recursive: true });

  const started = performance.now(), elapsed = () => Math.round(performance.now() - started);
  const monitors = agents.map((agent, i) => watchStateRequests(agent, i, { apiUrl, room, session, elapsed }));
  const errorCounts = agents.map(agent => agent.errors.length);
  const victim = agents[1], victimMonitor = monitors[1];
  const summary = { ...sourceRevision(), recordedAt: new Date().toISOString(), passed: false,
    scope: "Three authenticated Chromium clients and disposable Supabase; client response fault injection, not reproduction of the original DB incident",
    requiredActiveHoldMs: HOLD_MS, fault: { player: 2, httpStatus: 503, code: "PGRST003", injectedResponses: 0 },
    checkpoints: [], realFinishAndRematchPassed: false };
  let stage = "initializing", faulting = false, injecting = 0, maxInjecting = 0, routeErrors = 0;
  let lastLogAt = -30_000, lastCheckpoint = null, recoveredAt = null;
  const routeUrl = apiUrl + STATE_RPC;
  const routeHandler = async route => {
    const record = victimMonitor.capture(route.request());
    if (!faulting || !record || record.kind !== "state") return route.continue();
    record.injected = true;
    const sample = { startedAtMs: elapsed(), fulfilledAtMs: null };
    victimMonitor.injectionSamples.push(sample);
    injecting++; maxInjecting = Math.max(maxInjecting, injecting);
    try {
      // A short response delay makes overlapping attempts observable. It is
      // intentionally much shorter than the client's existing RPC timeout.
      await delay(250);
      await route.fulfill({ status: 503, contentType: "application/json",
        headers: { "access-control-allow-origin": uiOrigin },
        body: JSON.stringify({ code: "PGRST003", message: "Disposable recovery fault", details: null, hint: null }) });
      sample.fulfilledAtMs = elapsed(); summary.fault.injectedResponses++;
    } catch { routeErrors++; }
    finally { injecting--; }
  };

  async function sampleDocuments() {
    const snapshots = await Promise.all(agents.map(({ page }) => documentState(page)));
    snapshots.forEach((snapshot, i) => {
      assert.ok(snapshot?.articlePresent && snapshot.sameArticle, `Player ${i + 1} must keep the loaded article`);
      assert.equal(snapshot.phase, "playing", `Player ${i + 1} must remain in the active match`);
      assert.equal(snapshot.missing, 0, `Player ${i + 1} must not temporarily clear the article`);
      assert.equal(snapshot.changed, 0, `Player ${i + 1} article changed without a move`);
      assert.equal(agents[i].errors.length, errorCounts[i], `Player ${i + 1} raised a browser page error`);
    });
    assert.equal(maxInjecting, Math.min(1, summary.fault.injectedResponses + injecting),
      "The failed client must not overlap state retry attempts");
    const attempts = victimMonitor.injectionSamples;
    let shortChain = 0;
    for (let i = 1; i < attempts.length; i++) {
      const previousEnd = attempts[i - 1].fulfilledAtMs;
      shortChain = previousEnd !== null && attempts[i].startedAtMs - previousEnd < 250 ? shortChain + 1 : 0;
      // This only detects an immediate repeated failure loop; healthy request
      // counts and intervals are observations, not an invented traffic budget.
      assert.ok(shortChain < 3, "Three immediate failed retries indicate a missing backoff loop");
    }
    lastCheckpoint = { atMs: elapsed(), stage, players: snapshots.map((snapshot, i) => ({
      player: i + 1, ...snapshot, successfulStates: monitors[i].stats.successfulStates,
      supplyRound: monitors[i].lastState?.round ?? null,
    })) };
    if (elapsed() - lastLogAt >= 30_000) {
      summary.checkpoints.push(lastCheckpoint); lastLogAt = elapsed();
      console.log(`S5 live recovery ${Math.floor(elapsed() / 1000)}s: ${stage}; ` +
        monitors.map(m => `player ${m.stats.player} STATE=${m.stats.successfulStates}, round=${m.lastState?.round ?? "pending"}`).join("; "));
    }
    return snapshots;
  }

  async function until(check, label, deadline) {
    while (true) {
      const snapshots = await sampleDocuments();
      if (check(snapshots)) return snapshots;
      assert.ok(elapsed() < deadline, `${label} did not recover within the bounded wait`);
      await delay(500);
    }
  }
  async function holdUntil(deadline) {
    while (elapsed() < deadline) { await sampleDocuments(); await delay(Math.min(1000, deadline - elapsed())); }
  }
  const signalRead = () => Promise.all(agents.map(({ page }) =>
    page.evaluate(() => window.dispatchEvent(new Event("online")))));

  try {
    summary.initialDocuments = await Promise.all(agents.map(({ page }) => installDocumentCheck(page)));
    await victim.page.route(routeUrl, routeHandler);
    stage = "healthy-before-fault";
    await until(snapshots => monitors.every(m => m.stats.successfulStates > 0) &&
      snapshots.every(snapshot => !snapshot.readOnly && !snapshot.reconnecting), "Initial real STATE reads", RPC_WAIT_MS);
    await holdUntil(FAULT_AFTER_MS);

    stage = "503-outage"; faulting = true; summary.fault.startedAtMs = elapsed();
    await victim.page.evaluate(() => window.dispatchEvent(new Event("online")));
    await until(snapshots => summary.fault.injectedResponses > 0 && snapshots[1].reconnecting && snapshots[1].readOnly,
      "Visible recovery state with retained article", elapsed() + RPC_WAIT_MS);
    summary.outageDocument = lastCheckpoint;
    await victim.page.screenshot({ path: path.join(directory, "s5-live-recovery-outage.png"), animations: "disabled" });
    await holdUntil(summary.fault.startedAtMs + FAULT_MS);
    assert.ok(summary.fault.injectedResponses >= 2, "The outage must exercise repeated failed state reads");
    faulting = false; summary.fault.releasedAtMs = elapsed(); stage = "waiting-for-automatic-recovery";
    // No reload or manual retry here: the existing heartbeat/backoff must heal.
    await until(snapshots => monitors.every(m => (m.lastState?.startedAtMs ?? -1) > summary.fault.releasedAtMs) &&
      snapshots.every(snapshot => !snapshot.readOnly && !snapshot.reconnecting),
    "Automatic real STATE recovery", elapsed() + RPC_WAIT_MS);
    recoveredAt = elapsed(); summary.recoveredAtMs = recoveredAt;
    monitors.forEach(monitor => monitor.markRecovered(recoveredAt));
    summary.recoveredDocument = lastCheckpoint;

    stage = "healthy-after-recovery";
    await holdUntil(HOLD_MS);
    const finalReadRequestedAt = elapsed();
    await signalRead();
    await until(snapshots => monitors.every(m => (m.lastState?.startedAtMs ?? -1) >= finalReadRequestedAt) &&
      snapshots.every(snapshot => !snapshot.readOnly && !snapshot.reconnecting),
    "Final real STATE reads after four minutes", elapsed() + RPC_WAIT_MS);
    summary.activeHoldMs = elapsed(); summary.finalDocument = lastCheckpoint;
    assert.ok(summary.activeHoldMs >= HOLD_MS);
    for (const monitor of monitors) {
      const measured = monitor.summary(), rounds = measured.supplyRoundsAfterRecovery;
      assert.ok(rounds.length >= 3 && rounds.at(-1) >= rounds[0] + 2,
        `Player ${measured.player} must observe at least two later natural supply decisions after recovery`);
      assert.ok(measured.serverObservationSpanMs > 204_000,
        `Player ${measured.player} must receive real server observations beyond the reported 3:24 horizon`);
      assert.equal(measured.invalidScopes, 0, "Real state responses must belong to the authenticated fixture actor");
    }
    assert.equal(routeErrors, 0, "Fault injection must complete without route failures");
    await victim.page.screenshot({ path: path.join(directory, "s5-live-recovery-ready.png"), animations: "disabled" });
    await victim.page.unroute(routeUrl, routeHandler);
    await Promise.all(agents.map(({ page }) => removeDocumentCheck(page)));

    stage = "existing-goal-click-finish-rematch";
    await finishAndRematch();
    // The callback already checks DB finishes, ranks, XP, result DOM and a new
    // match. Observe the browser's real movement responses too, including the
    // client that experienced the injected outage.
    const responseDeadline = elapsed() + 5000;
    while (monitors.some(m => m.parsing.size) && elapsed() < responseDeadline) await delay(100);
    for (const monitor of monitors) assert.ok(monitor.stats.successfulGoalClicks >= 1,
      `Player ${monitor.stats.player} must complete a real normal_link -> MOVED after recovery`);
    summary.realFinishAndRematchPassed = true; summary.passed = true;
    console.log("PASS S5 three-client four-minute recovery, retained articles, later supply rounds, real goal clicks and rematch");
    return summary;
  } catch (error) {
    summary.failedStage = stage;
    // Keep arbitrary Playwright/network error text and request data out of the
    // evidence. The original error still reaches the existing runner's failure.
    summary.failureType = error?.name === "AssertionError" ? "assertion" : "runtime";
    await Promise.allSettled(agents.map(({ page }, i) => page.screenshot({
      path: path.join(directory, `s5-live-recovery-failed-player-${i + 1}.png`),
      animations: "disabled", timeout: 5000,
    })));
    throw error;
  } finally {
    faulting = false;
    await victim.page.unroute(routeUrl, routeHandler).catch(() => {});
    await Promise.allSettled(agents.map(({ page }) => removeDocumentCheck(page)));
    monitors.forEach(monitor => monitor.close());
    summary.elapsedMs = elapsed(); summary.fault.maxConcurrentInjectedRequests = maxInjecting;
    summary.fault.routeErrors = routeErrors; summary.players = monitors.map(monitor => monitor.summary());
    await fs.writeFile(path.join(directory, "s5-3-live-recovery.json"), JSON.stringify(summary, null, 2) + "\n");
  }
}
