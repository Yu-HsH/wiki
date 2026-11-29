import test from "node:test";
import assert from "node:assert/strict";
import { createItemRaceReader, itemRaceFailure, itemRaceReturnPath } from "../services/itemRaceRecovery.js";

test("item races preserve the distinction between revoked sessions, denied rooms, outages and stale documents", () => {
  for (const [error, kind] of [
    [{ code:"session_not_found", status:403 }, "auth"],
    [{ code:"PGRST301", status:401 }, "auth"],
    [{ message:"DUEL_V4_MEMBER_REQUIRED", status:403 }, "denied"],
    [{ message:"WAITING_ROOM_CLOSED" }, "closed"],
    [{ message:"STALE_DOCUMENT", code:"22023", status:400 }, "stale-document"],
    [{ message:"canceling statement due to statement timeout", code:"57014", status:500 }, "connection"],
    [{ code:"HINTS_AUTH_UNAVAILABLE", status:503 }, "connection"],
  ]) assert.equal(itemRaceFailure(error).kind, kind);
});

test("login return permits item room paths only", () => {
  const room = "/multiplayer/group-items/128e7000-0000-4000-8000-000000000001";
  assert.equal(itemRaceReturnPath(room), room);
  assert.equal(itemRaceReturnPath("//elsewhere.example" + room), null);
  assert.equal(itemRaceReturnPath(room + "?redirect=/"), null);
});

const settle = () => new Promise(resolve => setImmediate(resolve));

test("state reads coalesce, a queued signal survives a failure without immediate retry, and route exit aborts", async t => {
  t.mock.timers.enable({ apis:["setTimeout", "Date"] });
  const controller = new AbortController();
  const calls = [];
  const refresh = createItemRaceReader(signal => new Promise((resolve, reject) => {
    calls.push({ signal, resolve, reject });
    signal.addEventListener("abort", () => reject(signal.reason), { once:true });
  }), controller.signal, { now:Date.now, random:() => 0.5 });
  const first = refresh();
  assert.equal(refresh(), first);
  await settle();
  const latest = refresh({ trailing:true });
  assert.equal(refresh({ trailing:true }), latest);
  assert.equal(calls.length, 1);
  calls[0].reject(new Error("timeout"));
  await assert.rejects(first, /timeout/);
  await settle();
  assert.equal(calls.length, 1, "the signal must not immediately repeat a failed database read");
  for (let i=0; i<100; i+=1) refresh({ trailing:true });
  t.mock.timers.tick(999);
  await settle();
  assert.equal(calls.length, 1, "polls and realtime signals cannot bypass backoff");
  t.mock.timers.tick(1);
  await settle();
  assert.equal(calls.length, 2);
  controller.abort();
  assert.equal(await latest, undefined);
  assert.equal(calls[1].signal.aborted, true);
  assert.equal(await refresh(), undefined);
});

test("an outage backs off to a bounded retry cadence and a successful read resets it", async t => {
  t.mock.timers.enable({ apis:["setTimeout", "Date"] });
  const controller = new AbortController();
  const attempts = [];
  let failing = true;
  const refresh = createItemRaceReader(async () => {
    attempts.push(Date.now());
    if (failing) throw new Error("database timeout");
    return "recovered";
  }, controller.signal, { now:Date.now, random:() => 0.5, onError:() => undefined });
  await refresh();
  for (const delay of [1000, 2000, 4000, 8000, 8000]) {
    const count = attempts.length;
    const pending = refresh();
    await settle();
    for (let i=0; i<50; i+=1) assert.equal(refresh({ trailing:true }), pending);
    t.mock.timers.tick(delay - 1);
    await settle();
    assert.equal(attempts.length, count);
    t.mock.timers.tick(1);
    await pending;
    assert.equal(attempts.length, count + 1);
  }
  failing = false;
  const recovered = refresh();
  await settle();
  t.mock.timers.tick(8000);
  assert.equal(await recovered, "recovered");
  assert.equal(await refresh(), "recovered", "healthy change signals have no retry delay");
  failing = true;
  await refresh();
  const count = attempts.length;
  const retry = refresh();
  await settle();
  t.mock.timers.tick(1000);
  await retry;
  assert.equal(attempts.length, count + 1, "a later incident starts with the shortest backoff");
  controller.abort();
});

test("leaving a room cancels a pending retry before it reaches the server", async t => {
  t.mock.timers.enable({ apis:["setTimeout", "Date"] });
  const controller = new AbortController();
  let calls = 0;
  const refresh = createItemRaceReader(async () => {
    calls+=1;
    throw new Error("offline");
  }, controller.signal, { now:Date.now, random:() => 0.5, onError:() => undefined });
  await refresh();
  const pending = refresh({ trailing:true });
  await settle();
  controller.abort();
  assert.equal(await pending, undefined);
  t.mock.timers.tick(10000);
  assert.equal(calls, 1);
});
