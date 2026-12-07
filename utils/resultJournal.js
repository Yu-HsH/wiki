/** Presentation only, bounded browser-local result IDs. No names/tokens or reward writes. */
const RESULT_MOTION_KEY = "wiki-race-result-motion-v1";
const MAX_RESULT_CLAIMS = 256;
const MAX_GROUP_START_CLAIMS = 64;
const isGroupStart = identity => typeof identity === "string" && identity.startsWith("scene:start:group:");

export function hasSeenScene(storage, identity) {
  try {
    const stored = JSON.parse(storage?.getItem(RESULT_MOTION_KEY) || "[]");
    return Array.isArray(stored) && stored.includes(identity);
  } catch { return false; }
}

export function claimResultMotion(storage, identity) {
  if (!storage || !identity) return false;
  try {
    const stored = JSON.parse(storage.getItem(RESULT_MOTION_KEY) || "[]");
    if (!Array.isArray(stored) || stored.includes(identity)) return false;
    const groups = stored.filter(isGroupStart);
    if (!isGroupStart(identity) && stored.length - groups.length >= MAX_RESULT_CLAIMS) return false;
    // An old course may age out because the routes also require a fresh
    // handoff. Result and reward claims are never evicted by a course.
    const expired = isGroupStart(identity) ? groups.slice(0, Math.max(0, groups.length - MAX_GROUP_START_CLAIMS + 1)) : [];
    storage.setItem(RESULT_MOTION_KEY, JSON.stringify([...stored.filter(key => !expired.includes(key)), identity]));
    return true;
  } catch { return false; }
}

export function formatRecordDate(value) {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}
