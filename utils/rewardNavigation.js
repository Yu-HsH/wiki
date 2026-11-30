import { MATCH_EXPRESSION_SLOTS, PROFILE_CARD_SLOTS } from "./profileCard.js";

const EQUIPPABLE_KINDS = new Set([...PROFILE_CARD_SLOTS, ...MATCH_EXPRESSION_SLOTS].map(({ slot }) => slot));

function validRewardId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 256
    && value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
}

/** A URL identifies a specimen only; the current account's inventory authorizes its use. */
export function rewardProfilePath(rewardId) {
  return validRewardId(rewardId) ? `/profile?reward=${encodeURIComponent(rewardId)}` : "/profile";
}

export function readRewardTarget(search = "") {
  const values = new URLSearchParams(search).getAll("reward");
  return {
    requested: values.length > 0,
    id: values.length === 1 && validRewardId(values[0]) ? values[0] : null,
  };
}

/** No catalog lookup, ownership inference, navigation or mutation. */
export function resolveOwnedRewardTarget(target, owned, { loading = false } = {}) {
  if (!target?.requested) return { status: "idle", reward: null };
  if (loading) return { status: "loading", reward: null };
  if (!validRewardId(target.id)) return { status: "unavailable", reward: null };
  const reward = (Array.isArray(owned) ? owned : []).find(item => item?.rewardId === target.id && !item.retired);
  if (!reward) return { status: "unavailable", reward: null };
  return { status: EQUIPPABLE_KINDS.has(reward.kind) ? "ready" : "collection", reward };
}

/** Defense in depth for the existing server-owned equip/unequip operations. */
export function isOwnedRewardAction(action, owned) {
  if (!action || !EQUIPPABLE_KINDS.has(action.slot)) return false;
  if (action.type === "unequip") return true;
  return action.type === "equip" && validRewardId(action.rewardId)
    && (Array.isArray(owned) ? owned : []).some(reward => reward?.rewardId === action.rewardId
      && reward.kind === action.slot && !reward.retired);
}

/** A success must contain the requested outcome in the complete server snapshot. */
export function equipmentConfirmsAction(action, equipment) {
  if (!action || !EQUIPPABLE_KINDS.has(action.slot) || !Array.isArray(equipment)) return false;
  if (action.type === "unequip") return !equipment.some(entry => entry?.slot === action.slot);
  return action.type === "equip" && equipment.some(entry => entry?.slot === action.slot
    && entry.rewardId === action.rewardId && entry.reward?.rewardId === action.rewardId
    && entry.reward?.kind === action.slot);
}
