import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import { base, close, context, disconnectRealtime, extendApi, groupRoom, iso, json, launch, MIDDLE,
  notify, now, pageId, players, rooms, START, TARGET, USERS,
} from "./jungle65-full-fixtures.mjs";
import { captureStart, cueCount, expectCourse, expectSilentBackground, switchTab, timeline } from "./start-presentation-probe.mjs";

const fixtures = new Map();
function setPhase(id, status) {
  const room = rooms.get(id);
  const time = now();
  room.status = status;
  room.state_version++;
  room.started_at = status === "waiting" ? null : iso(time);
  room.game_starts_at = status === "playing" ? iso(time) : null;
  room.game_deadline_at = status === "playing" ? iso(time + 1200000) : null;
  players.get(id).forEach(player => {
    player.player_status = status === "playing" ? "playing" : "waiting";
  });
  const fixture = fixtures.get(id);
  if (status === "playing") fixture.confirmedAt = time;
  fixture.trace.record({ type:"server", phase:status });
  notify(id, "game_rooms");
}

extendApi(async route => {
  const url = new URL(route.request().url());
  const name = url.pathname.split("/").at(-1);
  const rpc = route.request().method() === "POST" && url.pathname.includes("/rpc/");
  const roomId = rpc ? route.request().postDataJSON()?.p_room_id : url.searchParams.get("id")?.slice(3);
  const fixture = fixtures.get(roomId);
  if (!fixture) return false;
  const room = rooms.get(roomId);
  if (name === "game_rooms" && route.request().method() === "GET") {
    if (fixture.lastRead !== room.status) {
      fixture.lastRead = room.status;
      fixture.trace.record({ type:"room-response", phase:room.status });
    }
    return false;
  }
  if (name === "join_group_room" && fixture.delayed && room.status === "waiting") {
    // The lobby's original response arrived, but its join reaches a started match.
    setPhase(roomId,"playing");
    fixture.trace.record({type:"join-response",phase:room.status,accepted:false});
    await json(route,{message:"ROOM_NOT_WAITING"},409);
    return true;
  }
  if (name === "start_group_room_game_v2") {
    setPhase(roomId,"starting");
    await json(route, room);
    return true;
  }
  if (name === "activate_group_room_game") {
    fixture.trace.record({ type:"activate-request", phase:room.status });
    await fixture.activation;
    if (room.status !== "playing") setPhase(roomId,"playing");
    await json(route, room);
    return true;
  }
  if (name === "apply_group_move_v2") {
    fixture.moves++;
    fixture.trace.record({ type:"move-request", phase:room.status });
  }
  return false;
});

const pick = page => page.locator(".group-pick-overlay");
const link = page => page.locator('a[data-wiki-title="' + MIDDLE + '"]').first();
const count = page => page.locator(".countdown-number");
const start = page => page.getByRole("button",{ name:"게임 시작",exact:true });
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function openPlayer(key, width, fixture, trace, decodeDelay) {
  const mobile = width < 400;
  const player = await context(key, { width, height:mobile ? 844 : 900, mobile,
    local:{ "wiki-race-audio-v1":{ bgm:0, sfx:.75, muted:false }, "wiki-race-group-debug":1 },
    onRealtime:channel => {
      if (channel !== "group-game") return;
      fixture.joins++;
      trace.record({ type:"realtime", action:"joined game channel" });
    },
  });
  await player.ctx.route(/https:\/\/(cdn\.jsdelivr\.net|img\.cafe24\.com|hangeul\.pstatic\.net)\//,
    route => route.fulfill({ contentType:"text/css", body:"" }));
  await captureStart(player.ctx, decodeDelay);
  player.page.on("console", message => {
    const args = message.text();
    if (message.type() !== "debug" || !args.startsWith("[group-result] ")) return;
    const { event, phase, status } = JSON.parse(args.slice("[group-result] ".length));
    if (event === "ui-state") trace.record({type:"react",phase,server:status,browser:key === "me" ? "player" : "teammate"});
  });
  await player.page.emulateMedia({ reducedMotion:"no-preference" });
  return player;
}

async function trial(name, width) {
  const id = "issue81-" + name + "-" + width;
  const trace = timeline();
  let activate;
  const fixture = { trace, moves:0, joins:0, delayed:name === "delayed-first",
    activation:new Promise(resolve => { activate = resolve; }) };
  fixtures.set(id, fixture);
  groupRoom(id, Object.values(USERS).slice(0,3));
  players.get(id).forEach((player,index) => Object.assign(player, { current_title:START, current_page_id:pageId(START),
    move_count:0, path_titles:[START], is_ready:true, submitted_target_title:index%2 ? START : TARGET,
    submitted_target_page_id:pageId(index%2 ? START : TARGET) }));
  const initiallyPlaying = ["first-playing","direct-playing","old-reconnect","second-window"].includes(name);
  setPhase(id, initiallyPlaying ? "playing" : "waiting");
  if (name === "old-reconnect") rooms.get(id).game_starts_at = iso(now()-90000);
  const decodeDelay = name === "late-decode" ? 525 : name === "expired-decode" ? 1300 : 0;
  const { ctx, page } = await openPlayer("me", width, fixture, trace, decodeDelay);
  const guests = [];
  let captured = false;
  try {
    const lobby = base+"/multiplayer/group/room/"+id, game = base+"/multiplayer/group/game/"+id;
    if (initiallyPlaying || fixture.delayed) {
      const viaLobby = name === "first-playing" || fixture.delayed;
      await page.goto(viaLobby ? lobby : game);
      await expect(page).toHaveURL(game,{timeout:15000});
      await expect(link(page)).toBeVisible({timeout:15000});
      const handoff = await page.evaluate(() => Boolean(history.state?.usr?.groupEntryToken));
      trace.record({type:"navigation", handoff});
      if (viaLobby) assert.ok(handoff,"the verified lobby participant needs a first-entry marker");
      if (name === "old-reconnect") {
        await expect(pick(page)).toHaveCount(0);
        assert.equal(await cueCount(page,"go"),0);
      } else {
        await expect(pick(page)).toBeVisible({timeout:12000});
        await expect(page.getByRole("button",{name:/연출 건너뛰기/})).toHaveCount(0);
        await page.mouse.click(10,100);
        if (name === "second-window") {
          const second = await ctx.newPage();
          await second.goto(game);
          await expect(link(second)).toBeVisible({timeout:12000});
          await second.mouse.click(10,100);
          guests.push({ page:second });
          await page.bringToFront();
        }
      }
    } else {
      await page.goto(lobby);
      await expect(start(page)).toBeEnabled({timeout:12000});
      if (name === "ordered") {
        for (const [index,key] of ["opp","p3"].entries()) {
          const guest = await openPlayer(key, index ? 390 : 1280, fixture, trace, 0);
          guests.push(guest);
          await guest.page.goto(lobby);
          await expect(guest.page.locator("#wr-roster-summary")).toBeVisible({timeout:15000});
          await guest.page.mouse.click(10,100);
          await expect.poll(() => guest.page.evaluate(async () =>
            (await import("/services/audioManager.js")).audioManager.unlocked)).toBe(true);
        }
      }
      if (name === "hidden" || name === "locked" || decodeDelay) {
        const other = name === "hidden" ? await ctx.newPage() : null;
        if (decodeDelay) await page.mouse.click(10,100);
        if (other) await switchTab(page,other,true,trace);
        setPhase(id,"playing");
        await expect(page).toHaveURL(game,{timeout:15000});
        if (other) {
          await expect(link(page)).toBeAttached({timeout:12000});
          await pause(3800);
          await expectSilentBackground(page);
          await expect(pick(page)).toHaveCount(0);
          await switchTab(page,other,false,trace);
          await page.mouse.click(10,100);
        }
        if (name === "locked") {
          await expect(count(page)).toHaveText("시작!",{timeout:12000});
          await page.mouse.click(10,100);
        } else {
          await expect(pick(page)).toBeVisible({timeout:12000});
        }
      } else {
        await start(page).click();
        await expect(pick(page)).toBeVisible({timeout:12000});
        await expect(page.getByRole("button",{name:/연출 건너뛰기/})).toHaveCount(0);
        if (name === "online-during-pick") {
          trace.record({ type:"network", action:"online during picking" });
          await page.evaluate(() => window.dispatchEvent(new Event("online")));
        }
        if (name === "realtime") {
          await expect.poll(() => fixture.joins).toBeGreaterThan(0);
          trace.record({type:"realtime",action:"socket closed during picking"});
          assert.ok(disconnectRealtime(id) >= 1);
          await expect.poll(() => fixture.joins).toBeGreaterThan(1);
        }
        if (name === "ordered") {
          await expect(count(page)).toHaveText("1",{timeout:15000});
          await expect(page.getByText("시작 확인 중")).toHaveCount(0);
          const ticks = await page.evaluate(() => [...new Set(window.startTimeline
            .filter(event => event.phase === "countdown").map(event => event.countdown))]);
          assert.deepEqual(ticks,["3","2","1"]);
          assert.equal(await cueCount(page,"go"),0);
          await link(page).evaluate(element => element.click());
          assert.equal(fixture.moves,0);
        } else setPhase(id, "playing");
        activate();
      }
    }

    await expect(pick(page)).toHaveCount(0,{timeout:12000});
    await expect(link(page)).toBeVisible({timeout:12000});
    if (name !== "old-reconnect") {
      await expectCourse(page);
      if (name === "expired-decode") {
        await pause(decodeDelay+300);
        assert.equal(await cueCount(page,"go"),0);
      } else {
        await expect.poll(() => cueCount(page,"go")).toBe(1);
        const actual = await page.evaluate(() => window.startTimeline.find(e => e.type==="sfx" && e.sound==="go").wall);
        assert.ok(actual >= fixture.confirmedAt);
      }
      if (name !== "locked") assert.equal(await cueCount(page,"reveal"),2);
      if (name === "ordered") assert.equal(await cueCount(page,"tick"),3);
      for (const [index,guest] of guests.entries()) {
        await expect(pick(guest.page)).toHaveCount(0);
        if (name === "second-window") {
          assert.equal(await cueCount(guest.page,"go"),0);
          assert.equal(await guest.page.evaluate(() => window.startTimeline.some(event => event.animation)),false);
        } else {
          await expectCourse(guest.page);
          await expect.poll(() => cueCount(guest.page,"go")).toBe(1);
        }
        await trace.collect(guest.page,name === "second-window" ? "same-player-window" : "teammate-"+(index+1));
      }
    }
    await trace.collect(page);
    captured = true;
    await page.reload();
    await expect(link(page)).toBeVisible({timeout:12000});
    await expect(pick(page)).toHaveCount(0);
    assert.equal(await cueCount(page,"go"),0);
    await trace.collect(page,"reload");
    console.log("PASS group",name,width);
  } catch (error) {
    if (!captured) await trace.collect(page);
    console.error("FAIL group",name,width,error.message);
    process.exitCode = 1;
  } finally {
    activate();
    await trace.write("group-"+name+"-"+width);
    for (const guest of guests) await guest.ctx?.close();
    await ctx.close();
  }
}

try {
  await launch();
  const selected = process.argv.slice(2);
  for (const width of [1280,390]) {
    for (const name of ["first-playing","delayed-first","direct-playing","old-reconnect","second-window","online-during-pick","realtime","ordered",
      "hidden","locked","late-decode","expired-decode"]) {
      if (!selected.length || selected.includes(name)) await trial(name,width);
    }
  }
} finally {
  await close();
}
