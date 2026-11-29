import assert from "node:assert/strict";
import test from "node:test";
import { DEFENSE_INVENTORY_POLICY, defenseRewardChoices, isDefenseItem } from "../utils/defenseInventoryPolicy.js";
import { readS5State, s5Payload } from "../components/group-items-jungle/s5UiContract.js";

const policy = DEFENSE_INVENTORY_POLICY;
const grant = (itemId, id = itemId, tier = "normal") => ({ itemId, id, tier });
const options = (inventory, rewardItemId, inventoryPolicy = policy) => defenseRewardChoices({ inventory, rewardItemId, inventoryPolicy });

test("inventory limit covers the three defense kinds; undo and exploration remain eligible", () => {
  for (const id of ["parry", "shield", "correction"]) assert.equal(isDefenseItem(id), true);
  for (const id of ["undo", "bookmark", "search", "link_index", "ink", "roulette", "toString", null]) assert.equal(isDefenseItem(id), false);
  assert.equal(options([grant("undo")], "parry").canReceive, true);
  assert.equal(options([grant("parry")], "undo").canReceive, true);
});

test("old or unknown server policies retain legacy claim availability", () => {
  for (const value of [undefined, null, "", "defense-cap-v2", true]) {
    const view = defenseRewardChoices({ inventory: [grant("parry")], rewardItemId: "parry", inventoryPolicy: value });
    assert.equal(view.enabled, false);
    assert.equal(view.conflict, false);
    assert.equal(view.canReceive, true);
  }
});

test("every defense pairing and tier requires replacing the held defense even with a free slot", () => {
  for (const held of ["parry", "shield", "correction"]) {
    for (const incoming of ["parry", "shield", "correction"]) {
      for (const tier of ["normal", "enhanced", "weakened"]) {
        const inventory = [grant(held, "held", tier)];
        const before = JSON.stringify(inventory);
        const view = options(inventory, incoming);
        assert.equal(view.canReceive, false, `${held}/${incoming}/${tier}`);
        assert.equal(view.replacements[0].allowed, true);
        assert.equal(JSON.stringify(inventory), before, "eligibility must not consume or rewrite the held grant");
      }
    }
  }
});

test("a full mixed bag can replace its defense, never its exploration item, with a new defense", () => {
  const view = options([grant("shield"), grant("search")], "correction");
  assert.equal(view.canReceive, false);
  assert.deepEqual(view.replacements.map(row => [row.item.itemId, row.allowed]), [["shield", true], ["search", false]]);
});

test("existing two-defense inventory is preserved and cannot extend excess with a defense replacement", () => {
  const inventory = [grant("parry", "first"), grant("parry", "second", "enhanced")];
  const before = JSON.stringify(inventory);
  assert.deepEqual(options(inventory, "shield").replacements.map(row => row.allowed), [false, false]);
  assert.deepEqual(options(inventory, "ink").replacements.map(row => row.allowed), [true, true]);
  assert.equal(JSON.stringify(inventory), before);
});

test("current inventory changes re-evaluate eligibility without changing the disclosed reward", () => {
  const reward = { itemId: "correction", tier: "enhanced" };
  assert.equal(options([], reward.itemId).canReceive, true);
  assert.equal(options([grant("shield")], reward.itemId).canReceive, false);
  assert.equal(options([], reward.itemId).canReceive, true);
  assert.deepEqual(reward, { itemId: "correction", tier: "enhanced" });
});

test("S5 exposes the exact inventory marker only for phase2 actor state", () => {
  const body = { s5TestOnly: true, phase2Policy: true, inventoryPolicy: policy,
    modifiers: [], jokerOffers: [], rouletteSupplyWeakened: false, search: null, linkIndex: null };
  assert.equal(readS5State(body, {}).inventoryPolicy, policy);
  for (const change of [{ inventoryPolicy: undefined }, { inventoryPolicy: "future" }, { phase2Policy: false }]) {
    assert.equal(readS5State({ ...body, ...change }, {}).inventoryPolicy, null);
  }
});

test("defense UI keeps S5 FIFO, inventory version, owner identity and discard payload contracts", () => {
  const state = { self: { inventoryVersion: "19" }, inventory: [{ grantId: "owned", itemId: "parry" }],
    s5: { phase2Policy: true, inventoryPolicy: policy, jokerOffers: [{ candidates: [
      { candidateId: "first", sequence: 1, itemId: "shield" }, { candidateId: "second", sequence: 2, itemId: "ink" },
    ] }] } };
  const context = { state };
  assert.deepEqual(s5Payload("reward_claim", { candidateId: "first", replaceGrantId: "owned" }, context),
    { candidateId: "first", replaceGrantId: "owned", expectedInventoryVersion: "19" });
  assert.deepEqual(s5Payload("reward_discard", { candidateId: "first" }, context), { candidateId: "first" });
  assert.throws(() => s5Payload("reward_claim", { candidateId: "second" }, context), /REWARD_FIFO_REQUIRED/);
  assert.throws(() => s5Payload("reward_claim", { candidateId: "first", replaceGrantId: "not-owned" }, context), /ITEM_NOT_AVAILABLE/);
});
