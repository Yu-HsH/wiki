import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import {
  base, close, context, extendApi, finalizeGroup, groupRoom, iso, json, launch, MIDDLE,
  notify, now, pageId, players, rooms, START, TARGET, USERS,
} from "./jungle65-full-fixtures.mjs";

const requests = new Map();

extendApi(async (route, userKey) => {
  if (route.request().method() !== "POST" || !route.request().url().endsWith("/rpc/leave_group_player")) return false;
  const { p_room_id: roomId, p_retire_reason: reason } = route.request().postDataJSON();
  const count = (requests.get(roomId) ?? 0) + 1;
  requests.set(roomId, count);
  const room = rooms.get(roomId);
  const player = players.get(roomId).find(row => row.user_id === USERS[userKey].id);
  await new Promise(resolve => setTimeout(resolve, 250));
  if (player.player_status !== "retired") {
    Object.assign(player, { player_status:"retired", has_finished:false, rank:null, elapsed_seconds:null,
      retire_reason:reason, retired_at:iso(Date.parse(room.game_starts_at) + 125000) });
    room.state_version++;
    notify(roomId);
  }
  // In the 4-player case the server commits but the client receives an error.
  if (roomId === "retire-4") await json(route, { message:"fixture response lost" }, 503);
  else await json(route, room);
  return true;
});

async function participant(userKey, width) {
  const client = await context(userKey, { width, height:width < 400 ? 844 : 900 });
  await client.ctx.route(/https:\/\/(cdn\.jsdelivr\.net|img\.cafe24\.com|hangeul\.pstatic\.net)\//,
    route => route.fulfill({ contentType:"text/css", body:"" }));
  return client;
}

async function run(size, width) {
  const roomId = "retire-" + size;
  const members = Object.values(USERS).slice(0, size);
  groupRoom(roomId, members, { game_starts_at:iso(now() - 125000) });
  const path = "/multiplayer/group/game/" + roomId;
  const { ctx, page } = await participant("me", width);
  const finished = await participant("opp", width);
  try {
    if (size === 8) {
      // Enter through an actual router handoff so Back is an in-app navigation.
      rooms.get(roomId).status = "starting";
      await page.goto(base + "/multiplayer/group/room/" + roomId);
      await page.waitForURL(base + path);
      Object.assign(rooms.get(roomId), { status:"playing", state_version:4 });
      notify(roomId);
    } else {
      await page.goto(base + path);
    }
    await page.locator('a[data-wiki-title="' + MIDDLE + '"]').first().click();
    await expect.poll(() => players.get(roomId)[0].move_count).toBe(1);
    if (size === 8) {
      // Exercise the router blocker as well as the in-game exit button.
      await page.evaluate(() => history.back());
    } else {
      await page.getByRole("button", { name:"나가기", exact:true }).click();
    }
    const confirm = page.getByRole("button", { name:"이탈하기", exact:true });
    await confirm.evaluate(button => { button.click(); button.click(); });

    const personal = page.getByRole("main", { name:"리타이어" });
    await expect(personal).toBeVisible();
    await expect(page).toHaveURL(base + path);
    await expect(personal.locator(".wr-result-stats")).toContainText("마지막 문서");
    await expect(personal.locator(".wr-result-stats")).toContainText(MIDDLE);
    await expect(personal.locator(".wr-result-stats")).toContainText("1회");
    await expect(personal.locator(".wr-result-stats")).toContainText(/0?2:05/);
    await expect(personal.locator(".wr-result-route")).toContainText(START);
    await expect(personal.locator(".wr-result-route")).toContainText(MIDDLE);
    await expect(personal.getByRole("button", { name:/관전하기/ })).toHaveCount(0);
    await expect(personal.getByTestId("result-xp")).toHaveCount(0);
    assert.equal(requests.get(roomId), 1);

    await page.reload();
    await expect(page).toHaveURL(base + path);
    await expect(personal).toBeVisible({ timeout:15000 });
    assert.equal(requests.get(roomId), 1);

    const other = players.get(roomId)[1];
    Object.assign(other, { current_title:MIDDLE, current_page_id:pageId(MIDDLE), path_titles:[START, MIDDLE] });
    await finished.page.goto(base + path);
    await finished.page.locator('a[data-wiki-title="' + TARGET + '"]').first().click();
    await finished.page.getByRole("button", { name:/관전하기/ }).click();
    await expect(finished.page.getByRole("button", { name:"방 나가기" })).toBeVisible();

    const spec = Object.fromEntries(members.map((member, index) =>
      [member.id, index === 0 ? { retire:"forfeited" } : { rank:index }]));
    finalizeGroup(roomId, members, spec);
    notify(roomId);
    await expect(page.getByTestId("group-final-result")).toBeVisible();
    await expect(finished.page.getByTestId("group-final-result")).toBeVisible();
    await page.getByRole("button", { name:/최종 결과 보기/ }).click();
    await expect(page.getByRole("heading", { name:/최종 순위/ })).toBeVisible();
    assert.equal(requests.get(roomId), 1);
    console.log("PASS group " + size + " viewport " + width + " retire/F5/final and finisher spectate");
  } catch (error) {
    console.error("Retire fixture", size, new URL(page.url()).pathname, "requests", requests.get(roomId) ?? 0,
      await page.locator("h1, [role='alert']").allTextContents());
    throw error;
  } finally {
    await ctx.close();
    await finished.ctx.close();
  }
}

try {
  await launch();
  for (const [size, width] of [[3,1280], [4,390], [8,390]]) await run(size, width);
} finally {
  await close();
}
