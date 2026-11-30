// This fallback supplements (never replaces) authoritative match-state reads.
export const GROUP_ITEMS_ROOM_FALLBACK_MS = 3000;
export const GROUP_ITEMS_ROOM_HEARTBEAT_MS = 4500;

export function shouldPollGroupItemsRoom({ phase, scheduledStartAt, connected, hidden }) {
  if (hidden || phase === "finished") return false;
  if (!phase) return !connected;
  if (phase === "waiting") return !scheduledStartAt || !connected;
  return phase === "playing" && !connected;
}
