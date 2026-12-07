import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium, expect } from "@playwright/test";
import { createServer } from "vite";
import { recoveryScope as scope, recoveryState } from "../tests/helpers/groupItemRecoveryFixture.js";

// Deliberately unserved. The browser answers every API and Realtime call with a local fixture.
const api = "http://127.0.0.1:9";
const id = n => "99000000-0000-4000-8000-" + String(n).padStart(12, "0");
const roomId = id(9);
const routePath = "/multiplayer/group-items/" + roomId;
const iso = ms => new Date(ms).toISOString();
const account = { id:scope.actorId, email:"s5-fixture@example.invalid", user_metadata:{ nickname:"검증 탐험가" } };
const lifecycle = start => ({ started_at:iso(start), deadline_at:iso(start + 1200000), grace_ends_at:null });

const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
function documentFor(pageId) {
  return pageId === "1"
    ? { title:"출발 문서", link:"경유 문서", next:"2", snapshot:id(101) }
    : { title:"경유 문서", link:"목표 문서", next:"3", snapshot:id(102) };
}

function html(doc) {
  return '<div class="mw-parser-output"><p>' + doc.title + ' 검증 본문</p><p><a href="/wiki/' +
    encodeURIComponent(doc.link) + '">' + doc.link + '</a></p></div>';
}

function fixture({ remoteHtml, playerCount = 2, fast = false }) {
  let schedule, confirmed, moves = 0, firstGrantAt = null;
  const counts = { state:0, descriptor:0, html:0, actions:[] };
  const roster = [
    { participantId:scope.participantId, name:"검증 탐험가", profileId:scope.actorId, ready:true, host:true, status:"playing" },
    { participantId:id(4), name:"참가자", ready:true, host:false, status:"playing" },
  ];
  for (let index = roster.length; index < playerCount; index++) {
    roster.push({ participantId:id(300 + index), name:"참가자 " + index, ready:true, host:false, status:"playing" });
  }
  const course = { pageId:"1", revisionId:"10", title:"출발 문서" };

  function room() {
    return {
      mode:"group_items", protocol:scope.protocol, testOnly:false, roomId, actorId:scope.actorId, binding:scope.binding,
      version:confirmed ? "3" : schedule ? "2" : "1", phase:confirmed ? "playing" : "waiting", role:"player",
      sessionId:confirmed ? scope.sessionId : null, participantId:scope.participantId, ownerEpoch:scope.ownerEpoch,
      players:roster, actions:confirmed ? ["leave"] : ["start","leave"],
      followupActions:confirmed ? [] : ["start_scheduled"], scheduledStartAt:confirmed ? null : schedule ?? null,
      serverObservedAt:iso(Date.now()), lifecycle:confirmed ? lifecycle(Date.parse(schedule)) : null,
      startDocument:course, target:{ pageId:"3", revisionId:"10", title:"목표 문서" },
      minimumPlayers:2, maximumPlayers:8, warningWindowMs:1500, freeWiki:remoteHtml,
      myCandidateTitle:remoteHtml ? course.title : null,
    };
  }

  return {
    counts, confirm:() => { confirmed = true; },
    async handle(path, input) {
      if (path === "/auth/v1/user") return account;
      if (path === "/functions/v1/wiki-snapshot") {
        const doc = documentFor(input.pageId);
        if (input.includeDocument) {
          counts.html++;
          if (remoteHtml) await wait(3000);
        }
        return { pageId:input.pageId, revisionId:input.revisionId, canonicalTitle:doc.title,
          snapshotId:doc.snapshot, documentHtml:input.includeDocument ? html(doc) : "" };
      }
      switch (path.split("/").at(-1)) {
        case "get_group_items_product_room_v1": return room();
        case "act_group_items_product_room_v1":
          assert.equal(input.p_operation, "start_scheduled");
          schedule = iso(Date.now() + (playerCount >= 3 ? 6900 : 3300));
          if (fast) {
            schedule = iso(Date.now());
            confirmed = true;
          }
          return { ok:true, actorId:scope.actorId, requestId:input.p_request, operation:"start_scheduled",
            protocol:scope.protocol, testOnly:false, binding:scope.binding, roomId };
        case "get_group_items_product_state_v1": {
          assert.ok(confirmed, "game state must wait for the server room phase");
          counts.state++;
          firstGrantAt ??= Date.now();
          const state = recoveryState({ moves });
          state.body.inventory[0].itemId = "shield";
          state.body.supply.logicalDueAt = iso(firstGrantAt);
          return state;
        }
        case "get_group_items_product_document_v1": {
          assert.ok(confirmed, "document requests must wait for the playing projection");
          counts.descriptor++;
          const doc = documentFor(input.p_frame.pageId);
          return { scope, body:{ ...input.p_frame, wikiSnapshotId:doc.snapshot, canonicalTitle:doc.title,
            documentHtml:remoteHtml ? null : html(doc),
            links:[{ pageId:doc.next, canonicalTitle:doc.link, aliases:[] }] } };
        }
        case "act_group_items_product_v1": {
          counts.actions.push(input.p_operation);
          if (input.p_operation === "normal_link") moves++;
          return { scope, body:{ ok:true, requestId:input.p_request, receiptId:"fixture-" + counts.actions.length,
            code:input.p_operation === "normal_link" ? "MOVED" : "PROTECTED" } };
        }
        case "profiles":
          return { id:account.id, nickname:"검증 탐험가", display_name:"검증 탐험가", avatar_url:null };
        default: return [];
      }
    },
  };
}

const server = await createServer({
  configFile:false, envFile:false, envPrefix:"S5_START_TEST_UNUSED_", logLevel:"error",
  server:{ host:"127.0.0.1", port:0 },
  define:{
    "import.meta.env.VITE_SUPABASE_URL":JSON.stringify(api),
    "import.meta.env.VITE_SUPABASE_ANON_KEY":JSON.stringify("s5-start-fixture-only"),
    "import.meta.env.VITE_GROUP_ITEMS_S5_ENTRY":JSON.stringify("1"),
    "import.meta.env.VITE_MAINTENANCE":JSON.stringify(""),
  },
  plugins:[{
    name:"s5-start-audio-probe",
    transform(code, resolved) {
      if (!resolved.replaceAll("\\", "/").endsWith("/services/audioManager.js")) return;
      return code + "\nconst originalPlay = audioManager.play.bind(audioManager);" +
        "\naudioManager.play = (name, options) => {" +
        "\n  globalThis.__startTestSounds?.push({ name, at: performance.now() });" +
        "\n  return originalPlay(name, options);" +
        "\n};";
    },
  }],
});
let browser;
const results = [];

async function isolatedPage(mock, mobile, origin) {
  const context = await browser.newContext({
    viewport:mobile ? { width:390, height:844 } : { width:1280, height:860 },
    isMobile:mobile, hasTouch:mobile, serviceWorkers:"block",
  });
  const errors = [];
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.continue();
    if (url.origin !== api) return route.abort("blockedbyclient");
    const headers = {
      "access-control-allow-origin":origin, "access-control-allow-methods":"GET,POST,OPTIONS",
      "access-control-allow-headers":route.request().headers()["access-control-request-headers"] ?? "*",
    };
    if (route.request().method() === "OPTIONS") return route.fulfill({ status:204, headers });
    try {
      const data = await mock.handle(url.pathname, route.request().postDataJSON() ?? {});
      await route.fulfill({ json:data, headers });
    } catch (error) {
      errors.push(error.message);
      await route.fulfill({ status:500, json:{ message:"fixture failed" }, headers }).catch(() => {});
    }
  });
  await context.routeWebSocket(/.*/, socket => {
    if (new URL(socket.url()).host !== new URL(api).host) return socket.close();
    socket.onMessage(raw => {
      const [joinRef, ref, topic, event, payload] = JSON.parse(String(raw));
      const changes = (payload?.config?.postgres_changes ?? []).map((change, index) => ({ ...change, id:index + 1 }));
      socket.send(JSON.stringify([joinRef, ref, topic, "phx_reply", {
        status:"ok", response:event === "phx_join" ? { postgres_changes:changes } : {},
      }]));
    });
  });
  await context.addInitScript(user => {
    localStorage.setItem("sb-127-auth-token", JSON.stringify({
      access_token:"s5-start-fixture-session", refresh_token:"s5-start-fixture-refresh", token_type:"bearer",
      expires_at:Math.floor(Date.now()/1000)+3600, user,
    }));
    window.__startTestSounds = [];
    window.__startTestMarks = [];
    window.__startAudio = [];
    window.addEventListener("wiki-race-audio", ({ detail }) => {
      const { type, sound, reason, at } = detail;
      window.__startAudio.push({ type, sound, reason, at });
    });
    let present = false;
    new MutationObserver(() => {
      const cue = document.querySelector(".item-race-go");
      const visible = Boolean(cue);
      if (present === visible) return;
      present = visible;
      const rect = cue?.getBoundingClientRect();
      const loading = Boolean(document.querySelector("main[aria-label='문서 읽기 영역'] .page-loading-overlay"));
      window.__startTestMarks.push({ visible, at:performance.now(), width:rect?.width, height:rect?.height, loading });
    }).observe(document, { childList:true, subtree:true });
  }, account);
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(origin + routePath);
  return { context, page, errors };
}

const sound = (page, name) => page.evaluate(value => window.__startTestSounds.filter(s=>s.name===value).length, name);
const played = (page, name) => page.evaluate(value => window.__startAudio.filter(event =>
  event.type === "sfx" && event.sound === value).length, name);
const go = page => page.locator(".item-race-go");
const article = page => page.getByRole("main", { name:"문서 읽기 영역" });
const slot = page => page.locator(".item-race-slot[data-item-id='shield']");
const countdown = page => page.locator(".item-race-countdown");

async function schedule(page) {
  await page.getByRole("button", { name:"경기 시작", exact:true }).click();
  for (const tick of ["3","2","1"]) {
    await expect(countdown(page).locator(".countdown-number")).toHaveText(tick);
  }
  await expect(countdown(page)).toHaveAttribute("data-countdown-stage", "handoff");
  await expect(countdown(page)).toContainText("시작 확인 중");
  await expect(countdown(page).getByText(/출발 준비/)).toHaveCount(0);
}

async function expectBoundedCue(page, mobile = false) {
  await expect(go(page)).toHaveCount(0, { timeout:3600 });
  const marks = await page.evaluate(() => window.__startTestMarks);
  assert.deepEqual(marks.map(mark=>mark.visible), [true,false]);
  if (mobile) assert.ok(marks[0].width > 0 && marks[0].width <= 391 && marks[0].height > 0 && marks[0].height <= 845);
  const duration = marks[1].at-marks[0].at;
  assert.ok(duration>=1150 && duration<2600, "unexpected start cue duration: "+duration);
  return Math.round(duration);
}

async function desktop(origin) {
  const mock = fixture({ remoteHtml:false, playerCount:4 });
  const { context, page, errors } = await isolatedPage(mock, false, origin);
  try {
    await schedule(page);
    assert.equal(await played(page,"reveal"),2, JSON.stringify(await page.evaluate(() => window.__startAudio)));
    assert.equal(await played(page,"tick"),3);
    await wait(1650);
    await expect(countdown(page).getByText("시작 확인 중")).toBeVisible();
    await expect(go(page)).toHaveCount(0);
    assert.equal(await sound(page,"go"),0);
    assert.deepEqual([mock.counts.state,mock.counts.descriptor,mock.counts.actions.length], [0,0,0]);

    mock.confirm();
    await expect(go(page)).toHaveText(/시작!/);
    await expect(article(page).getByText("출발 문서 검증 본문")).toBeVisible();
    await expect(slot(page)).toBeDisabled();
    const startingLink = article(page).locator('a[data-wiki-title="경유 문서"]');
    await expect(startingLink).toHaveAttribute("aria-disabled","true");
    await expect.poll(() => played(page,"go")).toBe(1);
    assert.equal(await sound(page,"itemReveal"),0);
    assert.equal(await sound(page,"navigate"),0);
    await slot(page).evaluate(button=>button.click());
    await startingLink.evaluate(link=>link.click());
    assert.deepEqual(mock.counts.actions,[]);

    const cueMs = await expectBoundedCue(page);
    await expect(slot(page)).toBeEnabled();
    await expect.poll(() => sound(page,"itemReveal")).toBe(1);
    await article(page).getByRole("link",{name:"경유 문서"}).click();
    await expect(article(page).getByText("경유 문서 검증 본문")).toBeVisible();
    await expect.poll(() => sound(page,"navigate")).toBe(1);
    assert.deepEqual(mock.counts.actions,["normal_link"]);
    assert.equal(await sound(page,"go"),1);
    await expect(go(page)).toHaveCount(0);
    assert.deepEqual(errors,[]);
    return {viewport:"desktop",cueMs, checks:["delayed server confirmation", "fast first document", "input and sound order"]};
  } finally {
    await context.close();
  }
}

async function mobile(origin) {
  const mock = fixture({ remoteHtml:true });
  const { context, page, errors } = await isolatedPage(mock, true, origin);
  try {
    await schedule(page);
    mock.confirm();
    await expect(go(page)).toHaveText(/시작!/);
    await expect.poll(() => played(page,"go")).toBe(1);
    assert.equal(await played(page,"tick"),3);
    await expect.poll(() => mock.counts.html).toBeGreaterThan(0);
    const cueMs = await expectBoundedCue(page, true);
    assert.equal(await page.evaluate(() => window.__startTestMarks.at(-1).loading), true);
    await expect(slot(page)).toBeDisabled({ timeout:1000 });
    await slot(page).evaluate(button=>button.click());
    assert.deepEqual(mock.counts.actions,[]);
    assert.equal(await sound(page,"go"),1);
    assert.equal(await sound(page,"itemReveal"),0);
    await expect(article(page).getByText("출발 문서 검증 본문")).toBeVisible({ timeout:8000 });
    await expect(slot(page)).toBeEnabled();

    const reads = mock.counts.state;
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await expect(page.getByRole("button",{name:"다시 확인",exact:true})).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect.poll(() => mock.counts.state).toBeGreaterThan(reads);
    await expect(page.getByRole("button",{name:"다시 확인",exact:true})).toHaveCount(0);
    await expect(go(page)).toHaveCount(0);
    assert.equal(await sound(page,"go"),1);
    await page.reload();
    await expect(article(page).getByText("출발 문서 검증 본문")).toBeVisible({ timeout:8000 });
    await expect(slot(page)).toBeEnabled();
    await expect(go(page)).toHaveCount(0);
    assert.deepEqual(await page.evaluate(() => window.__startTestMarks),[]);
    assert.equal(await sound(page,"go"),0);
    assert.equal(await sound(page,"itemReveal"),0);
    assert.deepEqual(mock.counts.actions,[]);
    assert.deepEqual(errors,[]);
    return {viewport:"mobile-390x844",cueMs, checks:["slow remote HTML", "loading replaces the cue", "reconnect and reload without replay"]};
  } finally {
    await context.close();
  }
}

async function fastHandoff(origin, mobile, playerCount) {
  const mock = fixture({ remoteHtml:false, playerCount, fast:true });
  const { context, page, errors } = await isolatedPage(mock, mobile, origin);
  try {
    await page.getByRole("button", { name:"경기 시작", exact:true }).click();
    const pick = page.locator(".group-pick-overlay");
    await expect(pick).toHaveClass(/is-group-sequence/);
    assert.equal(await pick.locator(".wr-start-roster li").count(), playerCount);
    await expect(countdown(page)).toHaveCount(0);
    await expect(slot(page)).toBeDisabled();
    assert.equal(await played(page,"go"),0);
    await expect(go(page)).toBeVisible({ timeout:6500 });
    await expect.poll(() => played(page,"go")).toBe(1);
    const cueMs = await expectBoundedCue(page, mobile);
    assert.equal(await played(page,"reveal"),2);
    assert.equal(await played(page,"tick"),0);
    await expect(slot(page)).toBeEnabled();
    await page.reload();
    await expect(slot(page)).toBeEnabled();
    await expect(pick).toHaveCount(0);
    await expect(go(page)).toHaveCount(0);
    assert.equal(await played(page,"go"),0);
    assert.deepEqual(errors,[]);
    return { viewport:mobile ? "mobile-390x844" : "desktop", players:playerCount, cueMs,
      checks:["server skipped scheduled response", "two reveals and one start sound", "reload without replay"] };
  } finally {
    await context.close();
  }
}

try {
  await server.listen();
  const origin = "http://127.0.0.1:" + server.httpServer.address().port;
  const channel = process.platform === "win32" && !existsSync(chromium.executablePath()) ? "msedge" : undefined;
  browser = await chromium.launch({ headless:true, channel });
  if (process.argv.includes("--fast-only")) {
    results.push(await fastHandoff(origin,false,3));
    results.push(await fastHandoff(origin,true,8));
  } else {
    results.push(await desktop(origin));
    results.push(await mobile(origin));
    results.push(await fastHandoff(origin,false,3));
    results.push(await fastHandoff(origin,true,8));
  }
  console.log(JSON.stringify({ result:"PASS", browser:browser.version(), fixtures:results },null,2));
} finally {
  await browser?.close();
  await server.close();
}
