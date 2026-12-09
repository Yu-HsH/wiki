import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import {
  base, close, context, extendApi, groupRoom, iso, json, launch, MIDDLE,
  notify, now, pageId, players, rooms, START, TARGET, USERS,
} from "./jungle65-full-fixtures.mjs";

const scenarios = new Map();

function confirm(roomId, broadcast = true) {
  const time = now();
  const room = rooms.get(roomId);
  Object.assign(room, { status:"playing", game_starts_at:iso(time), game_deadline_at:iso(time + 1200000) });
  room.state_version++;
  players.get(roomId).forEach(player => { player.player_status = "playing"; });
  scenarios.get(roomId).confirmedAt = time;
  if (broadcast) notify(roomId);
}

extendApi(async route => {
  const url = new URL(route.request().url());
  if (route.request().method() === "GET" && url.pathname === "/rest/v1/game_rooms") {
    const id = url.searchParams.get("id")?.slice(3);
    const room = rooms.get(id);
    if (!scenarios.get(id)?.handoff || room?.status !== "starting") return false;
    const lobbySnapshot = { ...room };
    confirm(id, false);
    await json(route, lobbySnapshot);
    return true;
  }
  if (route.request().method() !== "POST") return false;
  const rpc = url.pathname.split("/").at(-1);
  if (!["start_group_room_game_v2", "activate_group_room_game", "apply_group_move_v2"].includes(rpc)) return false;
  const { p_room_id: roomId } = route.request().postDataJSON();
  const mock = scenarios.get(roomId);
  if (rpc === "apply_group_move_v2") {
    mock.moves++;
    return false;
  }
  const room = rooms.get(roomId);
  if (rpc === "start_group_room_game_v2") {
    room.status = "starting";
    room.state_version++;
    room.started_at = iso(now());
    if (mock.fast && !mock.handoff) confirm(roomId);
    else notify(roomId, "game_rooms");
  } else {
    mock.activations++;
    await mock.allowActivation;
    confirm(roomId);
  }
  await json(route, room);
  return true;
});

const effects = page => page.evaluate(() => window.groupAudio.filter(event =>
  ["reveal", "tick", "go"].includes(event.sound)));
const played = async (page, sound) => (await effects(page)).filter(event => event.type === "sfx" && event.sound === sound);
const pick = page => page.locator(".group-pick-overlay");
const count = page => page.locator(".countdown-number");

async function trial({ name, size, width, fast = false, handoff = false, warm = false, policy = null }) {
  const roomId = "course-" + name;
  let release;
  const allowActivation = new Promise(resolve => { release = resolve; });
  const mock = { fast, handoff, activations:0, moves:0, confirmedAt:null, allowActivation };
  scenarios.set(roomId, mock);
  groupRoom(roomId, Object.values(USERS).slice(0, size), { status:"waiting", game_starts_at:null });
  players.get(roomId).forEach((player, index) => Object.assign(player, {
    player_status:"waiting", is_ready:true, submitted_target_title:index % 2 ? TARGET : START,
    submitted_target_page_id:pageId(index % 2 ? TARGET : START),
  }));
  const legacyHistory = Array.from({ length:256 }, (_, index) => "result-" + index);
  if (policy === "seen") legacyHistory.push("scene:start:group:" + roomId + ":" + USERS.me.id);
  const { ctx, page } = await context("me", { width, height:width < 400 ? 844 : 900,
    local:{ "wiki-race-result-motion-v1":legacyHistory, "wiki-race-audio-v1":{ bgm:0, sfx:.75, muted:false } },
  });
  try {
    await ctx.route(/https:\/\/(cdn\.jsdelivr\.net|img\.cafe24\.com|hangeul\.pstatic\.net)\//,
      route => route.fulfill({ contentType:"text/css", body:"" }));
    await ctx.addInitScript(() => {
      window.groupAudio = [];
      // Record rendered numbers, not audio scheduling, to catch cadence drift in both group modes.
      window.groupCountdownTimes = [];
      let lastCountdown = null;
      new MutationObserver(() => {
        const number = document.querySelector(".countdown-overlay .countdown-number")?.textContent?.trim();
        if (!/^[123]$/.test(number) || number === lastCountdown) return;
        lastCountdown = number;
        window.groupCountdownTimes.push({ number, at:performance.now() });
      }).observe(document, { childList:true, subtree:true });
      window.addEventListener("wiki-race-audio", ({ detail }) => {
        const { type, at, sound, reason } = detail;
        window.groupAudio.push({ type, at, sound, reason, wall:Date.now() });
      });
    });
    await page.emulateMedia({ reducedMotion:policy === "reduced" ? "reduce" : "no-preference" });
    await page.goto(base + "/multiplayer/group/room/" + roomId);
    const button = page.getByRole("button", { name:"게임 시작", exact:true });
    await expect(button).toBeEnabled({ timeout:30000 });
    if (warm) {
      await page.locator("#wr-roster-summary").click();
      await expect.poll(() => page.evaluate(async () => {
        const { audioManager } = await import("/services/audioManager.js");
        return audioManager.unlocked && audioManager.buffers.has("/audio/countdown.wav") &&
          audioManager.buffers.has("/audio/game-start.wav");
      })).toBe(true);
    }
    if (policy === "hidden") await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable:true, get:() => true });
    });
    if (policy === "locked") confirm(roomId);
    else await button.click();
    await expect(page).toHaveURL(base + "/multiplayer/group/game/" + roomId);

    if (policy === "seen") {
      await expect(page.locator("a[data-wiki-title]").first()).toBeVisible();
      await expect(pick(page)).toHaveCount(0);
      assert.deepEqual(await effects(page), []);
      return;
    }
    if (policy === "hidden") {
      await expect(page.locator("a[data-wiki-title]").first()).toBeAttached();
      await expect(pick(page)).toHaveCount(0);
      assert.deepEqual(await effects(page), []);
      return;
    }
    await expect(pick(page)).toBeVisible();
    if (policy === "reduced") {
      await expect(pick(page)).not.toHaveClass(/is-group-sequence/);
      await expect(pick(page)).toContainText(START);
      await expect(pick(page)).toContainText(TARGET);
      await expect(pick(page)).toHaveCount(0, { timeout:6500 });
      await expect.poll(async () => (await played(page, "reveal")).length).toBe(1);
      await expect.poll(async () => (await played(page, "go")).length).toBe(1);
      return;
    }
    await expect(pick(page)).toHaveClass(/is-group-sequence/);
    assert.equal(await pick(page).locator(".wr-start-roster li").count(), size);
    await expect(pick(page)).toHaveCount(0, { timeout:8000 });
    if (policy === "locked") {
      await expect(count(page)).toHaveCount(0);
      await expect.poll(async () => (await effects(page)).map(event => [event.sound, event.reason])).toEqual([
        ["reveal", "locked"], ["reveal", "locked"], ["go", "locked"],
      ]);
      await page.mouse.click(10, 100);
      assert.equal((await played(page, "go")).length, 0);
      return;
    }

    if (!fast) {
      for (const number of ["3", "2", "1"]) await expect(count(page)).toHaveText(number);
      const numberMarks = await page.evaluate(() => window.groupCountdownTimes);
      assert.deepEqual(numberMarks.map(mark => mark.number), ["3", "2", "1"]);
      for (let index = 1; index < numberMarks.length; index++) {
        const gap = numberMarks[index].at - numberMarks[index - 1].at;
        assert.ok(gap >= 850 && gap < 1600, "normal group countdown tick gap: " + gap);
      }
      await expect(count(page)).toHaveText("1");
      await expect(page.getByText("시작 확인 중")).toHaveCount(0);
      await expect.poll(() => mock.activations).toBe(1);
      assert.equal((await played(page, "go")).length, 0);
      await page.locator('a[data-wiki-title="' + MIDDLE + '"]').first().evaluate(link => link.click());
      assert.equal(mock.moves, 0);
      release();
    }
    await expect.poll(async () => (await played(page, "go")).length).toBe(1);
    const samples = await effects(page);
    assert.equal(samples.filter(event => event.type === "sfx" && event.sound === "reveal").length, 2);
    assert.equal(samples.filter(event => event.type === "sfx" && event.sound === "tick").length, fast ? 0 : 3,
      JSON.stringify(samples.map(({type, sound, reason}) => [type, sound, reason])));
    assert.ok(samples.find(event => event.sound === "go" && event.type === "sfx").wall >= mock.confirmedAt);
    assert.equal(mock.activations, fast ? 0 : 1);
    await expect(count(page)).toHaveCount(0);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(page.locator("a[data-wiki-title]").first()).toBeVisible({ timeout:15000 });
    await expect(pick(page)).toHaveCount(0);
    assert.equal((await played(page, "go")).length, 1);
    await page.reload();
    await expect(page).toHaveURL(base + "/multiplayer/group/game/" + roomId);
    await expect(page.locator("a[data-wiki-title]").first()).toBeVisible({ timeout:15000 });
    await expect(pick(page)).toHaveCount(0);
    assert.deepEqual(await effects(page), []);
    console.log("PASS group " + size + " viewport " + width + " " + (fast ? "fast" : "confirmed countdown")
      + " " + (warm ? "warm" : "cold") + " " + JSON.stringify(samples.map(event => [event.type, event.sound, event.reason])));
  } catch (error) {
    console.error("Start fixture", name, new URL(page.url()).pathname,
      await page.locator("h1, [role='alert']").allTextContents());
    throw error;
  } finally {
    release();
    await ctx.close();
  }
}

try {
  await launch();
  const selected = process.argv.slice(2);
  for (const config of [
    { name:"desktop-fast", size:3, width:1280, fast:true, handoff:true },
    { name:"mobile-fast", size:3, width:390, fast:true, handoff:true },
    { name:"direct-fast", size:3, width:1280, fast:true },
    { name:"desktop-slow", size:4, width:1280 },
    { name:"mobile-warm", size:8, width:390, warm:true },
    ...["reduced", "hidden", "seen", "locked"].map(policy => ({ name:policy, size:3, width:1280, fast:true, policy })),
  ]) {
    if (selected.length && !selected.includes(config.name)) continue;
    await trial(config);
    if (config.policy) console.log("PASS group " + config.policy);
  }
} finally {
  await close();
}
