import test from "node:test";
import assert from "node:assert/strict";
import { GROUP_ITEMS_ROOM_FALLBACK_MS, GROUP_ITEMS_ROOM_HEARTBEAT_MS, shouldPollGroupItemsRoom } from "../services/groupItemsPollingPolicy.js";

test("group room fallback is no longer a 750ms retry loop", () => {
  assert.ok(GROUP_ITEMS_ROOM_FALLBACK_MS >= 2500);
  assert.ok(GROUP_ITEMS_ROOM_FALLBACK_MS < GROUP_ITEMS_ROOM_HEARTBEAT_MS);
  assert.ok(GROUP_ITEMS_ROOM_HEARTBEAT_MS < 10000);
});
test("waiting lobby can poll without realtime while waiting for ready", () => {
  assert.equal(shouldPollGroupItemsRoom({ phase:"waiting", connected:true }), true);
  assert.equal(shouldPollGroupItemsRoom({ phase:"waiting", connected:false }), true);
  assert.equal(shouldPollGroupItemsRoom({ phase:"waiting", scheduledStartAt:"2026-11-30T12:00:00Z", connected:true }), false);
  assert.equal(shouldPollGroupItemsRoom({ phase:"waiting", scheduledStartAt:"2026-11-30T12:00:00Z", connected:false }), true);
});
test("playing room polls only if realtime is down", () => {
  assert.equal(shouldPollGroupItemsRoom({ phase:"playing", connected:true }), false);
  assert.equal(shouldPollGroupItemsRoom({ phase:"playing", connected:false }), true);
});
test("hidden and finished rooms stop emergency polling", () => {
  assert.equal(shouldPollGroupItemsRoom({ phase:"playing", connected:false, hidden:true }), false);
  assert.equal(shouldPollGroupItemsRoom({ phase:"finished", connected:false }), false);
  assert.equal(shouldPollGroupItemsRoom({ phase:undefined, connected:false }), true);
  assert.equal(shouldPollGroupItemsRoom({ phase:undefined, connected:true }), false);
});
