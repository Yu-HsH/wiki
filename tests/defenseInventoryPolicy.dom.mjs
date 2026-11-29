/** Real React event/DOM checks; JSDOM does not verify browser layout or server authority. */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
const { JSDOM } = await import(process.env.WIKI_REVIEW_DOM_MODULE || "jsdom");
const output = resolve(".temp/defense-inventory-cap");
await mkdir(output, { recursive: true });
await build({ stdin: { contents: `export { default as Actions } from './components/wiki-race/race/ItemRewardActions.jsx'; export { Phase2Rewards } from './components/group-items-jungle/Phase2Panels.jsx';`, resolveDir: process.cwd() },
  outfile: resolve(output, "reward-actions-dom.mjs"), bundle: true, format: "esm", platform: "node", packages: "external",
  loader: { ".css": "empty" }, define: { "import.meta.env": "{}" } });
const dom = new JSDOM('<!doctype html><html><body><main id="root"></main></body></html>', { url: "http://localhost", pretendToBeVisual: true });
for (const key of ["window", "document", "HTMLElement", "Event", "MouseEvent"]) globalThis[key] = dom.window[key];
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { Actions, Phase2Rewards } = await import(pathToFileURL(resolve(output, "reward-actions-dom.mjs")).href);
const root = createRoot(document.getElementById("root"));
const h = React.createElement;
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const render = element => act(async () => { root.render(element); await tick(); });
const click = element => act(async () => { assert.ok(element); element.click(); await tick(); });
const get = action => document.querySelector(`[data-reward-action="${action}"]`);
const replacement = id => document.querySelector(`[data-replace-grant-id="${id}"]`);
const policy = "defense-cap-v1";
const checks = [];
let calls = [];
const held = { id: "duel-held", itemId: "parry", tier: "enhanced" };
const v4 = (extra = {}) => h(Actions, { inventory: [held], rewardItemId: "shield", onClaim: id => calls.push({ claim: true, replaceGrantId: id }),
  onDiscard: () => calls.push({ claim: false }), ...extra });

await render(v4());
assert.equal(get("claim").disabled, false);
assert.equal(get("replace"), null);
assert.equal(document.querySelector('[role="note"]'), null);
await click(get("claim"));
assert.deepEqual(calls, [{ claim: true, replaceGrantId: undefined }]);
checks.push("v4 without the server policy keeps its existing empty-slot claim flow, with no new limit claim.");

calls = [];
await render(v4({ inventoryPolicy: policy }));
assert.equal(get("claim").disabled, true);
assert.equal(replacement(held.id).disabled, false);
assert.match(document.querySelector('[role="note"]').textContent, /교체.*포기/);
assert.equal(get("claim").getAttribute("aria-describedby"), document.querySelector('[role="note"]').id);
await click(get("claim"));
assert.deepEqual(calls, []);
await click(replacement(held.id));
assert.deepEqual(calls, [{ claim: true, replaceGrantId: "duel-held" }]);
checks.push("v4 with one defense and an empty slot blocks receive and exposes an actual clickable defense replacement.");

calls = [];
await render(v4({ inventoryPolicy: policy, inventory: [held, { id: "duel-search", itemId: "search" }] }));
assert.equal(get("claim"), null);
assert.equal(replacement("duel-search").disabled, true);
assert.equal(replacement(held.id).disabled, false);
await click(replacement("duel-search"));
assert.deepEqual(calls, []);
await click(replacement(held.id));
assert.deepEqual(calls, [{ claim: true, replaceGrantId: "duel-held" }]);
checks.push("v4 full mixed bag cannot replace its non-defense with a second defense.");

calls = [];
const legacyPair = [held, { id: "duel-second", itemId: "parry", tier: "normal" }];
const legacyBefore = JSON.stringify(legacyPair);
await render(v4({ inventoryPolicy: policy, inventory: legacyPair }));
assert.equal(document.querySelectorAll('[data-reward-action="replace"]').length, 2);
assert.equal(replacement("duel-held").disabled, true);
assert.equal(replacement("duel-second").disabled, true);
await click(replacement("duel-held"));
assert.deepEqual(calls, []);
assert.equal(JSON.stringify(legacyPair), legacyBefore);
await click(get("discard"));
assert.deepEqual(calls, [{ claim: false }]);
checks.push("v4 existing duplicate defenses remain visible and unchanged; no defense replacement can perpetuate excess, and discard works.");

calls = [];
await render(v4({ inventoryPolicy: policy, inventory: legacyPair, rewardItemId: "ink" }));
assert.equal(replacement("duel-held").disabled, false);
await click(replacement("duel-held"));
assert.deepEqual(calls, [{ claim: true, replaceGrantId: "duel-held" }]);
checks.push("v4 may replace a legacy defense with a non-defense reward.");

await render(v4({ inventoryPolicy: policy, inventory: [] }));
assert.equal(get("claim").disabled, false);
await render(v4({ inventoryPolicy: policy, inventory: [held] }));
assert.equal(get("claim").disabled, true);
await render(v4({ inventoryPolicy: policy, inventory: [] }));
assert.equal(get("claim").disabled, false);
checks.push("an open reward prompt re-evaluates when current inventory changes without rerolling the reward.");

const now = Date.parse("2026-11-30T00:00:00Z");
const first = { candidateId: "s5-first", sequence: 1, itemId: "correction", tier: "enhanced", expiresAt: new Date(now + 15000).toISOString() };
const second = { candidateId: "s5-second", sequence: 2, itemId: "ink", tier: "normal", expiresAt: new Date(now + 20000).toISOString() };
const s5Held = { grantId: "s5-held", itemId: "shield", effectiveTier: "weakened" };
const offers = { inventoryPolicy: policy, jokerOffers: [{ candidates: [second, first] }] };
const s5 = (extra = {}) => h(Phase2Rewards, { state: offers, now, inventory: [s5Held], disabled: false,
  onAct: (operation, input) => calls.push({ operation, input }), ...extra });
calls = [];
await render(s5());
assert.equal(get("claim").disabled, true);
assert.equal(replacement("s5-held").disabled, false);
assert.match(document.querySelector('.s5-phase2-rewards > .item-race-reward').textContent, /강화 긴급정정/);
assert.equal(document.querySelector('[aria-label="대기 보상 순서"]').textContent, "먹물");
await click(get("claim"));
assert.deepEqual(calls, []);
await click(replacement("s5-held"));
assert.deepEqual(calls, [{ operation: "reward_claim", input: { candidateId: "s5-first", replaceGrantId: "s5-held" } }]);
checks.push("actual S5 Phase2Rewards preserves FIFO and disclosed tier, and sends the head candidate plus selected owned defense grant.");

calls = [];
await render(s5({ state: { ...offers, inventoryPolicy: undefined } }));
assert.equal(get("claim").disabled, false);
assert.equal(replacement("s5-held").disabled, false);
await click(get("claim"));
assert.deepEqual(calls, [{ operation: "reward_claim", input: { candidateId: "s5-first" } }]);
checks.push("S5 without the server marker preserves its prior free-slot claim and replacement choices.");

calls = [];
await render(s5({ inventory: [s5Held, { grantId: "s5-search", itemId: "search" }] }));
assert.equal(replacement("s5-search").disabled, true);
await click(replacement("s5-search"));
assert.deepEqual(calls, []);
await click(get("discard"));
assert.deepEqual(calls, [{ operation: "reward_discard", input: { candidateId: "s5-first" } }]);
checks.push("S5 full mixed bag blocks the wrong replacement and can explicitly discard only its FIFO head.");

calls = [];
await render(s5({ inventory: [s5Held, { grantId: "s5-second-held", itemId: "correction" }] }));
assert.ok([...document.querySelectorAll('[data-reward-action="replace"]')].every(button => button.disabled));
await render(s5({ now: now + 15001, inventory: [s5Held, { grantId: "s5-second-held", itemId: "correction" }] }));
assert.ok([...document.querySelectorAll('[data-reward-action="replace"]')].every(button => !button.disabled));
await click(replacement("s5-held"));
assert.deepEqual(calls, [{ operation: "reward_claim", input: { candidateId: "s5-second", replaceGrantId: "s5-held" } }]);
checks.push("S5 legacy two-defense state blocks a defense head; after expiry, the next non-defense can replace a defense without overtaking FIFO.");

calls = [];
await render(s5({ disabled: true }));
assert.ok([...document.querySelectorAll('[data-testid="item-reward-actions"] button')].every(button => button.disabled));
await click(get("discard"));
await click(replacement("s5-held"));
assert.deepEqual(calls, []);
await render(v4({ inventoryPolicy: policy, disabled: true }));
assert.ok([...document.querySelectorAll('[data-testid="item-reward-actions"] button')].every(button => button.disabled));
checks.push("pending or unavailable states disable all claim, replacement and discard actions in both presenters.");

await act(async () => root.unmount());
dom.window.close();
const result = { measuredAt: new Date().toISOString(), runtime: "React + JSDOM", scope: "client eligibility and real click payloads; no pixel layout or server verification", checks };
await writeFile(resolve(output, "reward-actions-dom-results.json"), JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify({ passed: checks.length, artifact: resolve(output, "reward-actions-dom-results.json") }));
