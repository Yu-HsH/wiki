import test from "node:test";
import assert from "node:assert/strict";
import { createGroupItemsSession } from "../components/group-items-jungle/authoritySession.js";
import { createGroupItemsContainerAdapters } from "../components/group-items-jungle/containerAdapters.js";
import { createItemRaceReader } from "../services/itemRaceRecovery.js";
import { recoveryScope as scope, recoveryState, recoveryJournal } from "./helpers/groupItemRecoveryFixture.js";

const identity = { actorId:scope.actorId, authenticationEpoch:"fixture-sign-in", accessToken:"fixture-token" };
const settle = () => new Promise(resolve => setImmediate(resolve));
const receiptReply = requestId => ({ scope, body:{
  ok:true, requestId, receiptId:`receipt-${requestId}`, code:"MOVED",
} });
const nextMove = (session, targetPageId) => {
  const self = session.snapshot().self;
  return { pageId:self.currentPageId, revisionId:self.currentRevisionId,
    snapshotId:self.currentSnapshotId, targetPageId };
};

test("a partially recovered journal does not leave an already settled movement lane locked", async () => {
  const journal = recoveryJournal();
  let nextId = 0, moves = 0, failSecondReceipt = true, failActions = true;
  const session = createGroupItemsSession({ scope, journal, makeRequestId:() => `request-${++nextId}`,
    transport:{
      state:async () => recoveryState({ moves }),
      act:async (_scope, command) => {
        if (failActions) throw new Error("temporary action response loss");
        return receiptReply(command.requestId);
      },
      receipt:async (_scope, requestId) => {
        if (requestId === "request-2" && failSecondReceipt) throw new Error("temporary receipt timeout");
        return receiptReply(requestId);
      },
    },
  });
  await session.refresh();
  await assert.rejects(session.dispatch("normal_link", nextMove(session,"2")), /response loss/);
  await assert.rejects(session.dispatch("correction", {
    grantId:session.snapshot().inventory[1].grantId,
  }), /response loss/);
  assert.deepEqual(journal.list(), ["request-1", "request-2"]);

  moves = 1;
  await assert.rejects(session.recover(), /receipt timeout/);
  assert.deepEqual(journal.list(), ["request-2"], "the first receipt has already been settled");
  failSecondReceipt = false;
  await session.recover();
  assert.deepEqual(journal.list(), []);
  failActions = false;
  const moved = await session.dispatch("normal_link", nextMove(session,"3"));
  assert.equal(moved.code, "MOVED", "a new move must not remain UNRESOLVED_ORIGINAL_REQUEST");
  session.close();
});

test("state and receipt recovery receive independent deadlines while sharing route cancellation", async t => {
  const budgets = [];
  t.mock.method(AbortSignal,"timeout", milliseconds => {
    assert.equal(milliseconds, 8000);
    const controller = new AbortController();
    budgets.push(controller);
    return controller.signal;
  });
  const lifetime = new AbortController();
  const calls = [];
  const { transport } = createGroupItemsContainerAdapters({ scope, readIdentity:async () => identity,
    invoke:({ operation, signal, payload }) => new Promise((resolve,reject) => {
      calls.push({ operation, signal, payload, resolve });
      signal.addEventListener("abort",() => reject(signal.reason),{ once:true });
    }),
  });
  const journal = recoveryJournal(["uncertain-move"]);
  const session = createGroupItemsSession({ scope, transport, journal });
  const refresh = createItemRaceReader(signal => session.recover({ signal }), lifetime.signal, { timeoutMs:0 });
  const recovering = refresh();
  await settle();
  assert.equal(calls.length,1);
  assert.equal(calls[0].operation,"state");
  calls[0].resolve(recoveryState());
  await settle();
  assert.equal(calls.length,2);
  assert.equal(calls[1].operation,"receipt");
  assert.equal(budgets.length,2,"each RPC receives a fresh timeout budget");

  // This represents a slow but successful state response followed by a
  // receipt that completes after the state's original deadline has elapsed.
  budgets[0].abort(new DOMException("old state budget elapsed","TimeoutError"));
  assert.equal(calls[1].signal.aborted,false,"state time cannot consume the receipt's budget");
  calls[1].resolve(receiptReply("uncertain-move"));
  assert.equal((await recovering)[0].code,"MOVED");
  assert.deepEqual(journal.list(),[]);
  assert.equal(session.snapshot().self.currentPageId,"1");
  lifetime.abort();
  session.close();
});

test("a receipt's own deadline remains bounded and retains the unresolved request", async t => {
  const budgets = [];
  t.mock.method(AbortSignal,"timeout", () => {
    const controller = new AbortController();
    budgets.push(controller);
    return controller.signal;
  });
  const { transport } = createGroupItemsContainerAdapters({ scope, readIdentity:async () => identity,
    invoke:({ operation, signal }) => operation === "state" ? Promise.resolve(recoveryState())
      : new Promise((_resolve,reject) => signal.addEventListener("abort",() => reject(signal.reason),{once:true})),
  });
  const journal = recoveryJournal(["still-uncertain"]);
  const session = createGroupItemsSession({ scope, transport, journal });
  const recovering = session.recover({ signal:new AbortController().signal });
  const rejected = assert.rejects(recovering,{ name:"TimeoutError" });
  await settle();
  assert.equal(budgets.length,2);
  budgets[1].abort(new DOMException("receipt budget elapsed","TimeoutError"));
  await rejected;
  assert.deepEqual(journal.list(),["still-uncertain"],"timeout must not discard an uncertain mutation");
  session.close();
});

test("leaving during identity lookup prevents the adapter from starting a state RPC", async () => {
  const lifetime = new AbortController();
  let finishIdentity;
  let invoked = 0;
  const { transport } = createGroupItemsContainerAdapters({ scope,
    readIdentity:() => new Promise(resolve => { finishIdentity=resolve; }),
    invoke:async () => { invoked+=1; return recoveryState(); },
  });
  const session = createGroupItemsSession({ scope, transport, journal:recoveryJournal() });
  const reading = session.refresh({ signal:lifetime.signal });
  const rejected = assert.rejects(reading,{name:"AbortError"});
  lifetime.abort();
  finishIdentity(identity);
  await rejected;
  assert.equal(invoked,0);
  assert.equal(session.snapshot(),undefined);
  session.close();
});

test("leaving after an RPC response prevents acceptance during the final identity check", async () => {
  const lifetime = new AbortController();
  let reads = 0, finishIdentity;
  const { transport } = createGroupItemsContainerAdapters({ scope,
    readIdentity:() => ++reads === 1 ? Promise.resolve(identity)
      : new Promise(resolve => { finishIdentity=resolve; }),
    invoke:async () => recoveryState(),
  });
  const session = createGroupItemsSession({ scope, transport, journal:recoveryJournal() });
  const reading = session.refresh({ signal:lifetime.signal });
  const rejected = assert.rejects(reading,{name:"AbortError"});
  await settle();
  assert.equal(reads,2);
  lifetime.abort();
  finishIdentity(identity);
  await rejected;
  assert.equal(session.snapshot(),undefined);
  session.close();
});

test("an authentication epoch change cannot replace the previous scope's state", async () => {
  let reads = 0;
  const { transport } = createGroupItemsContainerAdapters({ scope,
    readIdentity:async () => ++reads === 1 ? identity : { ...identity,authenticationEpoch:"new-sign-in" },
    invoke:async () => recoveryState(),
  });
  const session = createGroupItemsSession({ scope, transport, journal:recoveryJournal() });
  await assert.rejects(session.refresh(), /TRANSPORT_SCOPE_MISMATCH/);
  assert.equal(session.snapshot(),undefined);
  session.close();
});
