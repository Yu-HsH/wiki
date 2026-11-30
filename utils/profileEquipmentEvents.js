// Same-document notification only. Consumers re-read the existing public card RPC.
const listeners = new Set();

export function subscribeProfileEquipmentChanged(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function notifyProfileEquipmentChanged(userId) {
  if (typeof userId !== "string" || !userId || userId.startsWith("guest-")) return;
  for (const listener of [...listeners]) {
    try { listener(userId); } catch (error) { console.error("프로필 표시 갱신 알림 실패:", error); }
  }
}
