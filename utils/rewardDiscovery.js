import { buildAchievementCard } from "./achievementDisplay.js";
import { PROFILE_CARD_SLOTS } from "./profileCard.js";

const visibleKinds = new Set(PROFILE_CARD_SLOTS.map(slot => slot.slot));

/** Select only the next public tier. Never scan the hidden block or invent an unlock. */
export function selectNextRewardGoal(response) {
  const candidates = [];
  for (const raw of Array.isArray(response?.achievements) ? response.achievements : []) {
    if (!raw || raw.hidden === true || raw.active === false || raw.retired === true) continue;
    const card = buildAchievementCard(raw);
    if (!card || card.hidden || card.complete || !card.next
      || typeof card.name !== "string" || !card.name.trim()
      || typeof card.condition !== "string" || !card.condition.trim()) continue;
    const reward = card.nextRewardRefs.find(value => visibleKinds.has(value.kind)
      && value.retired !== true && typeof value.displayName === "string" && value.displayName.trim()
      && (value.kind !== "profile_icon" || Boolean(value.assetRef)));
    if (!reward) continue;
    candidates.push({
      achievementId: card.achievementId, name: card.name, condition: card.condition,
      reward: { ...reward }, progress: card.progress ? { ...card.progress } : null,
      remaining: card.progress ? Math.max(0, card.progress.next - card.progress.current) : null,
      tierLabel: card.next.tierLabel,
    });
  }
  candidates.sort((a, b) => {
    const startedA = a.progress?.current > 0 ? 1 : 0;
    const startedB = b.progress?.current > 0 ? 1 : 0;
    return startedB - startedA || (b.progress?.percent ?? -1) - (a.progress?.percent ?? -1)
      || String(a.achievementId).localeCompare(String(b.achievementId));
  });
  return candidates[0] ?? null;
}

export function achievementAnchorId(achievementId) {
  return `achievement-${encodeURIComponent(String(achievementId))}`;
}

export function achievementGoalPath(achievementId) {
  return `/achievements?goal=${encodeURIComponent(String(achievementId))}`;
}

/** A HOME link may focus a public card only; arbitrary or hidden IDs do nothing. */
export function findPublicAchievementGoal(screen, achievementId) {
  if (typeof achievementId !== "string" || !achievementId || achievementId.length > 128) return null;
  return (screen?.sections ?? []).flatMap(section => section.cards ?? [])
    .find(card => !card.hidden && card.achievementId === achievementId) ?? null;
}

/** Returning null differs from reporting a fabricated zero when progress is unavailable. */
export function remainingGoalLabel(goal) {
  if (!goal?.progress || !Number.isFinite(goal.remaining)) return null;
  return goal.remaining > 0 ? `목표까지 ${goal.remaining.toLocaleString("ko-KR")} 남음` : "조건 충족 · 획득 기록 확인";
}
