import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium, expect } from "@playwright/test";
import { createServer } from "vite";
import { captureStart, expectCourse, expectSilentBackground, switchTab, timeline } from "./start-presentation-probe.mjs";
import { recoveryScope as scope, recoveryState } from "../tests/helpers/groupItemRecoveryFixture.js";

// Deliberately unserved. The browser answers every API and Realtime call with a local fixture.
const api = "http://127.0.0.1:9";
const id = n => "99000000-0000-4000-8000-" + String(n).padStart(12, "0");
const roomId = id(9);
const routePath = "/multiplayer/group-items/" + roomId;
const iso = ms => new Date(ms).toISOString();
const viewer = index => !index ? scope : { ...scope, actorId:id(200+index), participantId:id(300+index) };
const accountFor = index => ({ id:viewer(index).actorId, email:"s5-fixture@example.invalid",
  user_metadata:{ nickname:"검증 참가자 " + (index+1) } });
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

function fixture({ remoteHtml, playerCount = 2, fast = false, firstPlaying = false, old = false, trace }) {
  let schedule = firstPlaying ? iso(Date.now() - (old ? 90000 : 0)) : null, confirmed = firstPlaying, firstGrantAt = null;
  const moves = new Map(), settled = new Map();
  const roomActions = [];
  let lastRoomResponse, confirmedAt = firstPlaying ? Date.now() : null;
  const counts = { state:0, descriptor:0, html:0, actions:[] };
  const roster = Array.from({ length:playerCount }, (_, index) => ({
    participantId:viewer(index).participantId, name:accountFor(index).user_metadata.nickname,
    profileId:viewer(index).actorId, ready:true, host:index === 0, status:"playing",
  }));
  const course = { pageId:"1", revisionId:"10", title:"출발 문서" };

  function room(index) {
    const scope = viewer(index);
    const role = settled.has(index) ? "spectator" : "player";
    return {
      mode:"group_items", protocol:scope.protocol, testOnly:false, roomId, actorId:scope.actorId, binding:scope.binding,
      version:confirmed ? String(3+settled.size) : schedule ? "2" : "1", phase:confirmed ? "playing" : "waiting", role,
      sessionId:confirmed ? scope.sessionId : null, participantId:scope.participantId, ownerEpoch:scope.ownerEpoch,
      players:roster.map((player,i) => ({ ...player, ...settled.get(i), moveCount:moves.get(i) ?? 0 })),
      actions:role === "spectator" ? [] : confirmed || index ? ["leave"] : ["start","leave"],
      followupActions:confirmed || index ? [] : ["start_scheduled"], scheduledStartAt:confirmed ? null : schedule ?? null,
      serverObservedAt:iso(Date.now()), lifecycle:confirmed ? lifecycle(Date.parse(schedule)) : null,
      startDocument:course, target:{ pageId:"3", revisionId:"10", title:"목표 문서" },
      minimumPlayers:2, maximumPlayers:8, warningWindowMs:1500, freeWiki:remoteHtml,
      myCandidateTitle:remoteHtml ? course.title : null,
    };
  }

  return {
    counts, roomActions, get confirmedAt() { return confirmedAt; },
    confirm() {
      confirmed = true;
      confirmedAt = Date.now();
      if (schedule === null) schedule = iso(confirmedAt);
      trace?.record({ type:"server", phase:"playing" });
    },
    async handle(path, input, index) {
      const scope = viewer(index), account = accountFor(index);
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
        case "get_group_items_product_room_v1": {
          const projection = room(index);
          const phase = projection.scheduledStartAt ? "scheduled" : projection.phase;
          if (phase !== lastRoomResponse) {
            lastRoomResponse = phase;
            trace?.record({ type:"room-response", phase });
          }
          return projection;
        }
        case "act_group_items_product_room_v1": {
          const operation = input.p_operation;
          if (operation === "leave") {
            roomActions.push("leave");
            settled.set(index,{status:"left",elapsedSeconds:12,pathTitles:["출발 문서"]});
          } else {
            assert.equal(operation, "start_scheduled");
            schedule = iso(Date.now() + (playerCount >= 3 ? 6900 : 3300));
            trace?.record({ type:"server", phase:fast ? "playing" : "scheduled" });
            if (fast) {
              schedule = iso(Date.now());
              confirmed = true;
              confirmedAt = Date.now();
            }
          }
          return { ok:true, actorId:scope.actorId, requestId:input.p_request, operation,
            protocol:scope.protocol, testOnly:false, binding:scope.binding, roomId };
        }
        case "get_group_items_product_state_v1": {
          assert.ok(confirmed, "game state must wait for the server room phase");
          counts.state++;
          firstGrantAt ??= Date.now();
          const state = recoveryState({ moves:moves.get(index) ?? 0 });
          state.scope = scope;
          state.body.self.participantId = scope.participantId;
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
          if (input.p_operation === "normal_link") {
            const next = (moves.get(index) ?? 0)+1;
            moves.set(index,next);
            if (next === 2) settled.set(index,{status:"finished",rank:1,elapsedSeconds:15,
              pathTitles:["출발 문서","경유 문서","목표 문서"]});
          }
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
  configFile:false, envDir:false, envPrefix:"S5_START_TEST_UNUSED_", logLevel:"error",
  cacheDir:".temp/s5-start-vite-cache",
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

async function isolatedPage(mock, mobile, origin, { index = 0, decodeDelay = 0, trace, drive = true } = {}) {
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
      const data = await mock.handle(url.pathname, route.request().postDataJSON() ?? {}, index);
      await route.fulfill({ json:data, headers });
    } catch (error) {
      errors.push(error.message);
      await route.fulfill({ status:500, json:{ message:"fixture failed" }, headers }).catch(() => {});
    }
  });
  const sockets = new Set(), roomSubscriptions = new Map();
  let joins = 0;
  await context.routeWebSocket(/.*/, socket => {
    if (new URL(socket.url()).host !== new URL(api).host) return socket.close();
    sockets.add(socket);
    socket.onClose(() => {
      roomSubscriptions.delete(socket);
      sockets.delete(socket);
    });
    socket.onMessage(raw => {
      const [joinRef, ref, topic, event, payload] = JSON.parse(String(raw));
      const changes = (payload?.config?.postgres_changes ?? []).map((change, index) => ({ ...change, id:index + 1 }));
      if (event === "phx_join" && topic.includes("group-items-signals:")) {
        joins++;
        roomSubscriptions.set(socket,{ topic, ids:changes.map(change => change.id) });
        trace?.record({type:"realtime", action:"joined game channel"});
      }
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
  }, accountFor(index));
  await captureStart(context, decodeDelay);
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  if (drive) await page.goto(origin + routePath);
  return { context, page, errors, get joins() { return joins; },
    signal() {
      for (const [socket,{ topic, ids }] of roomSubscriptions) {
        socket.send(JSON.stringify([null,null,topic,"postgres_changes",{ids,data:{
          schema:"ink_product_events",table:"signals_v1",type:"UPDATE",commit_timestamp:iso(Date.now()),
          columns:[],record:{room_id:roomId,recipient_id:viewer(index).actorId},old_record:{},errors:null,
        }}]));
      }
    },
    disconnect() {
      const count = sockets.size;
      for (const socket of sockets) socket.close({ code:1012, reason:"fixture restart" });
      return count;
    },
  };
}

const sound = (page, name) => page.evaluate(value => window.__startTestSounds.filter(s=>s.name===value).length, name);
const played = (page, name) => page.evaluate(value => window.__startAudio.filter(event =>
  event.type === "sfx" && event.sound === value).length, name);
const go = page => page.locator(".item-race-go");
const article = page => page.getByRole("main", { name:"문서 읽기 영역" });
const slot = page => page.locator(".item-race-slot[data-item-id='shield']");
const countdown = page => page.locator(".item-race-countdown");

async function schedule(page, afterClick) {
  await page.getByRole("button", { name:"경기 시작", exact:true }).click();
  afterClick?.();
  await expect(countdown(page)).toHaveAttribute("data-countdown-stage", "handoff",{timeout:15000});
  const ticks = await page.evaluate(() => [...new Set(window.startTimeline
    .filter(event => event.phase === "countdown").map(event => event.countdown))].filter(tick => /^[123]$/.test(tick)));
  assert.deepEqual(ticks,["3","2","1"]);
  const numberMarks = await page.evaluate(() => ["3","2","1"].map(number =>
    window.startTimeline.find(event => event.phase === "countdown" && event.countdown === number)?.wall));
  assert.ok(numberMarks.every(Number.isFinite), "missing rendered S5 countdown timestamps");
  for (let index = 1; index < numberMarks.length; index++) {
    const gap = numberMarks[index] - numberMarks[index - 1];
    assert.ok(gap >= 850 && gap < 1600, "S5 countdown tick gap: " + gap);
  }
  await expect(countdown(page)).toContainText("1");
  await expect(countdown(page).getByText("시작 확인 중")).toHaveCount(0);
  await expect(countdown(page).locator(".wr-start-course")).toHaveCount(0);
  await expect(countdown(page).getByText(/출발 준비/)).toHaveCount(0);
}

async function expectBoundedCue(page, mobile = false) {
  await expect(go(page)).toHaveCount(0, { timeout:3600 });
  const marks = await page.evaluate(() => window.__startTestMarks);
  assert.deepEqual(marks.map(mark=>mark.visible), [true,false]);
  if (mobile) assert.ok(marks[0].width > 0 && marks[0].width <= 391 && marks[0].height > 0 && marks[0].height <= 845);
  const duration = marks[1].at-marks[0].at;
  assert.ok(duration>=750 && duration<1900, "unexpected start cue duration: "+duration);
  return Math.round(duration);
}

async function expectUnifiedGroupCamp(page, mobile, playerCount) {
  const camp = page.locator(".wr-room--group");
  await expect(camp.locator(".wr-group-mine.s5-lobby-candidates")).toBeVisible({ timeout: 15000 });
  await expect(camp.locator(".wr-group-main > .item-room-party")).toBeVisible();
  await expect(camp.locator(".wr-rule-strip")).toContainText("아이템 사용");
  await expect(camp.locator(".item-room-party .wr-roster-row--empty")).toHaveCount(8 - playerCount);
  const layout = await camp.locator(".wr-group-layout").evaluate(node => {
    const candidate = node.querySelector(".wr-group-mine").getBoundingClientRect();
    const party = node.querySelector(".wr-group-main").getBoundingClientRect();
    return {
      display: getComputedStyle(node).display,
      candidate: { x: candidate.x, y: candidate.y, bottom: candidate.bottom },
      party: { x: party.x, y: party.y },
    };
  });
  assert.equal(layout.display, "grid", "S5 camp must share the normal group grid");
  if (mobile) assert.ok(layout.candidate.bottom <= layout.party.y + 2,
    "mobile S5 candidate should precede the roster as in normal group camp");
  else assert.ok(layout.candidate.x > layout.party.x,
    "desktop S5 candidate should be on the right as in normal group camp");
}

async function desktop(origin) {
  const trace = timeline();
  trace.record({ type:"server", phase:"waiting" });
  const mock = fixture({ remoteHtml:false, playerCount:3, trace });
  const host = await isolatedPage(mock, false, origin, {trace});
  const { context, page, errors } = host;
  const teammates = [];
  try {
    for (const index of [1,2]) {
      const teammate = await isolatedPage(mock, index === 2, origin, {index,trace});
      teammates.push(teammate);
      await expect(teammate.page.getByRole("button",{name:"방 나가기",exact:true})).toBeVisible({timeout:15000});
      await teammate.page.mouse.click(10,110);
      await expect.poll(() => teammate.joins).toBeGreaterThan(0);
    }
    await expectUnifiedGroupCamp(page, false, 3);
    await schedule(page, () => teammates.forEach(teammate => teammate.signal()));
    assert.equal(await played(page,"reveal"),2, JSON.stringify(await page.evaluate(() => window.__startAudio)));
    assert.equal(await played(page,"tick"),3);
    await wait(1650);
    await expect(countdown(page)).toContainText("1");
    await expect(countdown(page).locator(".wr-start-course")).toHaveCount(0);
    await expect(go(page)).toHaveCount(0);
    assert.equal(await sound(page,"go"),0);
    assert.deepEqual([mock.counts.state,mock.counts.descriptor,mock.counts.actions.length], [0,0,0]);

    mock.confirm();
    for (const browser of [host,...teammates]) browser.signal();
    await expect(go(page)).toHaveText(/시작!/);
    await expect(go(page).locator(".wr-start-course")).toHaveCount(0);
    await expect(article(page).getByText("출발 문서 검증 본문")).toBeVisible();
    await expectCourse(page);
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
    for (const [index,teammate] of teammates.entries()) {
      await expect(slot(teammate.page)).toBeEnabled();
      await expectCourse(teammate.page);
      assert.equal(await played(teammate.page,"go"),1);
      assert.deepEqual(teammate.errors,[]);
      await trace.collect(teammate.page,"teammate-"+(index+1));
    }
    await article(page).getByRole("link",{name:"목표 문서"}).click();
    host.signal();
    await expect(page.getByRole("heading",{name:"1위 완주"})).toBeVisible({timeout:12000});
    assert.deepEqual(mock.counts.actions,["normal_link","normal_link"]);
    const leaving = teammates[1].page;
    await leaving.getByText("경기 설정",{exact:true}).click();
    await leaving.getByRole("button",{name:"경기 포기"}).click();
    await leaving.getByRole("button",{name:"이탈하기",exact:true}).click();
    await expect(leaving.getByRole("heading",{name:"리타이어",exact:true})).toBeVisible({timeout:10000});
    await leaving.reload();
    await expect(leaving.getByRole("heading",{name:"리타이어",exact:true})).toBeVisible({timeout:12000});
    assert.deepEqual(mock.roomActions,["leave"]);
    return {viewport:"desktop",cueMs, players:3, checks:["delayed server confirmation", "fast first document",
      "input and sound order","finish","one retirement with reload"]};
  } finally {
    await trace.collect(page);
    await trace.write("s5-ordered-1280");
    for (const teammate of teammates) await teammate.context.close();
    await context.close();
  }
}

async function mobile(origin) {
  const trace = timeline();
  trace.record({ type:"server", phase:"waiting" });
  const mock = fixture({ remoteHtml:true, trace });
  const { context, page, errors } = await isolatedPage(mock, true, origin, {trace});
  try {
    await expectUnifiedGroupCamp(page, true, 2);
    await schedule(page);
    mock.confirm();
    await expect(go(page)).toHaveText(/시작!/);
    await expect(go(page).locator(".wr-start-course")).toHaveCount(0);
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
    await trace.collect(page);
    await page.reload();
    await expect(article(page).getByText("출발 문서 검증 본문")).toBeVisible({ timeout:8000 });
    await expect(slot(page)).toBeEnabled();
    await expect(go(page)).toHaveCount(0);
    assert.deepEqual(await page.evaluate(() => window.__startTestMarks),[]);
    assert.equal(await sound(page,"go"),0);
    assert.equal(await sound(page,"itemReveal"),0);
    assert.deepEqual(mock.counts.actions,[]);
    assert.deepEqual(errors,[]);
    await trace.collect(page,"reload");
    return {viewport:"mobile-390x844",cueMs, checks:["slow remote HTML", "loading replaces the cue", "reconnect and reload without replay"]};
  } finally {
    await trace.write("s5-ordered-390");
    await context.close();
  }
}

async function fastHandoff(origin, mobile, playerCount, { reducedMotion = false } = {}) {
  const mock = fixture({ remoteHtml:false, playerCount, fast:true });
  const { context, page, errors } = await isolatedPage(mock, mobile, origin);
  try {
    await expectUnifiedGroupCamp(page, mobile, playerCount);
    if (reducedMotion) await page.emulateMedia({ reducedMotion:"reduce" });
    await page.getByRole("button", { name:"경기 시작", exact:true }).click();
    const pick = page.locator(".group-pick-overlay");
    if (reducedMotion) {
      await expect(pick).not.toHaveClass(/is-group-sequence/);
      await expect(pick).toContainText("출발 문서");
    } else await expect(pick).toHaveClass(/is-group-sequence/);
    assert.equal(await pick.locator(".wr-start-roster li").count(), playerCount);
    await expect(countdown(page)).toHaveCount(0);
    await expect(slot(page)).toBeDisabled();
    assert.equal(await played(page,"go"),0);
    await expect(go(page)).toBeVisible({ timeout:6500 });
    await expect(go(page).locator(".wr-start-course")).toHaveCount(0);
    await expect.poll(() => played(page,"go")).toBe(1);
    const cueMs = await expectBoundedCue(page, mobile);
    assert.equal(await played(page,"reveal"),reducedMotion ? 1 : 2);
    assert.equal(await played(page,"tick"),0);
    await expect(slot(page)).toBeEnabled();
    await page.reload();
    await expect(slot(page)).toBeEnabled();
    await expect(pick).toHaveCount(0);
    await expect(go(page)).toHaveCount(0);
    assert.equal(await played(page,"go"),0);
    assert.deepEqual(errors,[]);
    return { viewport:mobile ? "mobile-390x844" : "desktop", players:playerCount, cueMs,
      reducedMotion, checks:["server skipped scheduled response", reducedMotion ? "static reveal retains sound" : "two reveals and one start sound", "reload without replay"] };
  } finally {
    await context.close();
  }
}

const s5RecoveryCases = ["first-playing","old-reconnect","realtime","hidden","locked","late-decode","expired-decode"];

async function startRecovery(origin, mobile, name) {
  const trace = timeline();
  const firstPlaying = ["first-playing","old-reconnect","realtime"].includes(name);
  const decodeDelay = name === "late-decode" ? 525 : name === "expired-decode" ? 1700 : 0;
  const mock = fixture({ playerCount:3, firstPlaying, old:name === "old-reconnect", trace });
  trace.record({ type:"server", phase:firstPlaying ? "playing" : "waiting" });
  const player = await isolatedPage(mock, mobile, origin, {decodeDelay,trace});
  const { context, page, errors } = player;
  const pick = page.locator(".group-pick-overlay");
  let captured = false;
  try {
    if (firstPlaying) {
      await expect(article(page).getByText("출발 문서 검증 본문")).toBeVisible({timeout:15000});
      await page.mouse.click(10,110);
      if (name === "realtime") {
        await expect(pick).toBeVisible();
        await expect.poll(() => player.joins).toBeGreaterThan(0);
        trace.record({type:"realtime",action:"socket closed during picking"});
        assert.ok(player.disconnect() >= 1);
        await expect.poll(() => player.joins).toBeGreaterThan(1);
      }
    } else {
      await expect(page.getByRole("button",{name:"경기 시작",exact:true})).toBeVisible({timeout:15000});
      await expect.poll(() => player.joins).toBeGreaterThan(0);
      if (decodeDelay) await page.mouse.click(10,110);
      const other = name === "hidden" ? await context.newPage() : null;
      if (other) await switchTab(page,other,true,trace);
      mock.confirm();
      player.signal();
      if (other) {
        await expect(article(page)).toBeAttached({timeout:15000});
        await wait(3800);
        await expectSilentBackground(page);
        await expect(pick).toHaveCount(0);
        await switchTab(page,other,false,trace);
        await page.mouse.click(10,110);
      }
      if (name === "locked") {
        await expect(go(page)).toBeVisible({timeout:12000});
        await page.mouse.click(10,110);
      }
    }

    await expect(slot(page)).toBeEnabled({timeout:15000});
    await expect(pick).toHaveCount(0);
    if (name !== "old-reconnect") {
      await expectCourse(page);
      if (name === "expired-decode") {
        await wait(500);
        assert.equal(await played(page,"go"),0);
      } else {
        assert.equal(await played(page,"go"),1);
        const cueAt = await page.evaluate(() => window.startTimeline.find(event=>event.type==="sfx" && event.sound==="go").wall);
        assert.ok(cueAt>=mock.confirmedAt);
      }
      if (name !== "locked") assert.equal(await played(page,"reveal"),2);
    } else {
      assert.equal(await played(page,"go"),0);
    }

    await trace.collect(page);
    captured = true;
    await page.reload();
    await expect(slot(page)).toBeEnabled({timeout:15000});
    await expect(pick).toHaveCount(0);
    assert.equal(await played(page,"go"),0);
    assert.deepEqual(errors,[]);
    await trace.collect(page,"reload");
    console.log("PASS S5",name,mobile ? 390 : 1280);
  } catch (error) {
    if (!captured) await trace.collect(page);
    console.error("FAIL S5",name,mobile ? 390 : 1280,error.message);
    process.exitCode=1;
  } finally {
    await trace.write("s5-"+name+"-"+(mobile?390:1280));
    await context.close();
  }
}
try {
  await server.listen();
  const origin = "http://127.0.0.1:" + server.httpServer.address().port;
  const executablePath = process.env.JUNGLE65_BROWSER_PATH;
  const channel = !executablePath && process.platform === "win32" && !existsSync(chromium.executablePath()) ? "msedge" : undefined;
  browser = await chromium.launch({ headless:true, channel, executablePath });
  const recoveryFilter = process.argv.indexOf("--recovery");
  if (recoveryFilter !== -1) {
    const selected = process.argv.slice(recoveryFilter+1);
    for (const mobile of [false,true]) {
      for (const name of s5RecoveryCases) {
        if (!selected.length || selected.includes(name)) await startRecovery(origin,mobile,name);
      }
    }
  } else if (process.argv.includes("--fast-only")) {
    results.push(await fastHandoff(origin,false,3));
    results.push(await fastHandoff(origin,true,8));
    results.push(await fastHandoff(origin,true,3,{reducedMotion:true}));
  } else {
    results.push(await desktop(origin));
    results.push(await mobile(origin));
    results.push(await fastHandoff(origin,false,3));
    results.push(await fastHandoff(origin,true,8));
    results.push(await fastHandoff(origin,true,3,{reducedMotion:true}));
  }
  console.log(JSON.stringify({ result:process.exitCode === 1 ? "FAIL" : "PASS", browser:browser.version(), fixtures:results },null,2));
} finally {
  await browser?.close();
  await server.close();
}
