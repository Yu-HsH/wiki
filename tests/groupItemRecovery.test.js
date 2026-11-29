import test from "node:test";
import assert from "node:assert/strict";
import { createGroupItemsSession } from "../components/group-items-jungle/authoritySession.js";
import { recoveryScope as scope, recoveryState, recoveryJournal } from "./helpers/groupItemRecoveryFixture.js";

test("a group state read receives the route lifetime signal and aborts without accepting a stale snapshot", async () => {
  const lifetime = new AbortController();
  const session = createGroupItemsSession({ scope, journal:recoveryJournal(), transport:{
    state:(_scope, signal) => new Promise((_resolve, reject) => {
      assert.equal(signal, lifetime.signal);
      signal.addEventListener("abort", () => reject(signal.reason), { once:true });
    }),
  } });
  const reading = session.refresh({ signal:lifetime.signal });
  lifetime.abort();
  await assert.rejects(reading, { name:"AbortError" });
  assert.equal(session.snapshot(), undefined);
  session.close();
});

test("group recovery checks uncertain receipts sequentially and preserves unobserved requests", async () => {
  const ids = ["request-a", "request-b", "request-c"];
  const journal = recoveryJournal(ids);
  const signal = new AbortController().signal;
  const checked = [];
  let active = 0, maximum = 0;
  const session = createGroupItemsSession({ scope, journal, transport:{
    state:async () => recoveryState(),
    receipt:async (_scope, requestId, receiptSignal) => {
      assert.equal(receiptSignal, signal);
      active+=1; maximum=Math.max(maximum, active);
      await new Promise(resolve => setImmediate(resolve));
      checked.push(requestId); active-=1;
      return { scope, body:requestId === ids[1] ? {code:"REQUEST_NOT_OBSERVED"}
        : {ok:true,requestId,receiptId:`receipt-${requestId}`,code:"MOVED"} };
    },
  } });
  const receipts = await session.recover({ signal });
  assert.deepEqual(checked, ids);
  assert.equal(maximum, 1, "reconnect must not fan out the request journal");
  assert.equal(receipts.length, 3);
  assert.equal(receipts[1], null);
  assert.deepEqual(journal.list(), [ids[1]]);
  assert.equal(session.snapshot().self.currentPageId, "1");
  session.close();
});
