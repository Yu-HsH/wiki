/** Display-only eligibility. The server rechecks the current bag under its room/session lock. */
export const DEFENSE_INVENTORY_POLICY = "defense-cap-v1";
export const DEFENSE_INVENTORY_MESSAGE = "방어 아이템은 패링·편집보호·긴급정정 중 한 개만 보유할 수 있어요. 기존 방어와 교체하거나 보상을 포기해 주세요.";

const defenseIds = new Set(["parry", "shield", "correction"]);
export const isDefenseItem = itemId => defenseIds.has(itemId);

/** Input is the player's current unused slotted inventory, never active effects or pending rewards. */
export function defenseRewardChoices({ inventory = [], rewardItemId, inventoryPolicy }) {
  const enabled = inventoryPolicy === DEFENSE_INVENTORY_POLICY;
  const held = inventory.filter(item => isDefenseItem(item.itemId));
  const restricted = enabled && isDefenseItem(rewardItemId);
  const conflict = restricted && held.length > 0;
  return {
    enabled,
    conflict,
    heldCount: held.length,
    canReceive: inventory.length < 2 && !conflict,
    replacements: inventory.map(item => ({
      item,
      allowed: !restricted || held.length - Number(isDefenseItem(item.itemId)) < 1,
    })),
  };
}
