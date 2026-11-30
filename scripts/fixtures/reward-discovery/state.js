// Browser review fixtures only. This module never imports a production client.
export const ACCOUNT_A = "review-account-a";
export const ACCOUNT_B = "review-account-b";
const reward = (rewardId, kind, displayName, assetRef = null, extra = {}) => ({ rewardId, kind, displayName, assetRef, retired: false, ...extra });
export const REWARDS = Object.freeze({
  icon: reward("review-owned-icon", "profile_icon", "탐험가의 나침반", "/profile-icons/compass.svg"),
  title: reward("review-owned-title", "title", "문서 사이를 여행하는 아주 긴 이름의 탐험가"),
  oldTitle: reward("review-start-title", "title", "처음 남긴 발자국"),
  frame: reward("review-new-frame", "frame", "빛나는 발견의 프레임", "frame:special"),
  oldFrame: reward("review-start-frame", "frame", "첫 탐험의 테두리", "frame:tier-1"),
  background: reward("review-owned-background", "background", "나만의 탐험 수첩 배경"),
  finish: reward("review-owned-finish", "finish_effect", "빛나는 완주 기록", "finish:tier-2"),
  path: reward("review-owned-path", "path_color", "바다를 닮은 탐험 경로", "path:teal"),
  next: reward("review-next-title", "title", "세 번의 발견을 이어간 탐험가"),
  retired: reward("review-retired-frame", "frame", "지난 계절의 테두리", "frame:tier-2", { retired: true }),
  record: reward("review-collection-record", "spectator_emoji", "수집 기록 견본"),
});
export const USERS = [
  { id: ACCOUNT_A, displayName: "나만의문서를찾아떠나는긴이름의탐험가", username: "review_a", nickname: "나만의문서를찾아떠나는긴이름의탐험가", isGuest: false },
  { id: ACCOUNT_B, displayName: "보상이아직없는새로운탐험가", username: "review_b", nickname: "보상이아직없는새로운탐험가", isGuest: false },
  ...Array.from({ length: 6 }, (_, i) => ({ id: `review-player-${i + 3}`, displayName: `아주긴닉네임을가지고함께떠나는탐험가${i + 3}`, username: `review_${i + 3}`, nickname: `아주긴닉네임을가지고함께떠나는탐험가${i + 3}`, isGuest: false })),
];
export const PLAYERS = USERS.map((user, index) => ({ key: user.id, userId: user.id, name: user.displayName, host: index === 0, ready: index % 3 !== 2 }));
const initialEquipment = [REWARDS.icon, REWARDS.oldTitle, REWARDS.oldFrame, REWARDS.background];
const asEquipment = rewards => rewards.map(value => ({ slot: value.kind, slotIndex: 1, rewardId: value.rewardId, reward: { ...value, slotIndex: 1 } }));
const clone = value => JSON.parse(JSON.stringify(value));
const equipment = new Map(USERS.map((user, index) => [user.id, index === 1 ? [] : asEquipment(index === 0 ? initialEquipment : [REWARDS.icon, REWARDS.title, { ...REWARDS.frame, assetRef: `frame:tier-${1 + index % 3}` }, REWARDS.background])]));
const inventory = new Map(USERS.map((user, index) => [user.id, index === 1 ? [] : Object.values(REWARDS).filter(item => item !== REWARDS.next)]));
let revision = 0;
const listeners = new Set();
export const reviewState = { accountId: ACCOUNT_A, nextWrite: "success", writes: 0, saves: 0, failures: 0, batchReads: 0, cardReads: 0, inventoryReads: 0, seenWrites: 0, lastBatch: [], pendingWrites: [], lastAction: "아직 장착 요청이 없습니다.", achievementsSeen: false };
export const subscribeReview = listener => { listeners.add(listener); return () => listeners.delete(listener); };
export const reviewVersion = () => revision;
export const emitReview = () => { revision += 1; for (const listener of listeners) listener(); };
export const currentUser = () => USERS.find(user => user.id === reviewState.accountId);
export function setAccount(accountId) { reviewState.accountId = accountId; emitReview(); }
export function setNextWrite(mode) { reviewState.nextWrite = mode; emitReview(); }
export function resetCounts() { for (const key of ["writes", "saves", "failures", "batchReads", "cardReads", "inventoryReads", "seenWrites"]) reviewState[key] = 0; emitReview(); }
export function getInventory(accountId = reviewState.accountId) { return clone(inventory.get(accountId) ?? []); }
export function getEquipment(accountId) { return clone(equipment.get(accountId) ?? []); }
export function getCard(accountId) {
  const user = USERS.find(value => value.id === accountId) ?? USERS[0];
  const result = { userId: accountId, nickname: user.displayName, level: accountId === ACCOUNT_B ? 1 : 18, icon: null, title: null, frame: null, background: null, badges: [], source: "live" };
  for (const entry of getEquipment(accountId)) {
    const key = entry.slot === "profile_icon" ? "icon" : entry.slot;
    if (Object.hasOwn(result, key)) result[key] = entry.reward;
  }
  return result;
}
export function requestEquipment(action) {
  const accountId = reviewState.accountId;
  const mode = reviewState.nextWrite;
  reviewState.nextWrite = "success";
  reviewState.writes += 1;
  reviewState.lastAction = `${accountId}: ${action.type} ${action.slot}`;
  const apply = () => {
    let next = getEquipment(accountId).filter(entry => entry.slot !== action.slot);
    if (action.type === "equip") {
      const chosen = getInventory(accountId).find(value => value.rewardId === action.rewardId && value.kind === action.slot && !value.retired);
      if (!chosen) throw Object.assign(new Error("보유하지 않은 견본"), { code: "NOT_OWNED" });
      next = [...next, ...asEquipment([chosen])];
    }
    equipment.set(accountId, next);
    reviewState.saves += 1;
    emitReview();
    return getEquipment(accountId);
  };
  if (mode === "hold") {
    const promise = new Promise((resolve, reject) => reviewState.pendingWrites.push({ accountId, apply, resolve, reject }));
    emitReview();
    return promise;
  }
  emitReview();
  if (mode === "fail") {
    reviewState.failures += 1; emitReview();
    return Promise.reject(Object.assign(new Error("검토용 실패 응답"), { code: "EQUIP_FAILED" }));
  }
  return Promise.resolve().then(apply);
}
export function releaseWrites() {
  const waiting = reviewState.pendingWrites.splice(0);
  for (const request of waiting) {
    try { request.resolve(request.apply()); } catch (error) { request.reject(error); }
  }
  emitReview();
}
export const ACHIEVEMENTS = {
  unseenCount: 1,
  achievements: [
    { achievementId: "review-public-next", category: "exploration", hidden: false, displayPolicy: "counter", name: "세 번의 문서 탐험", condition: "싱글 탐험을 3회 완주하기", description: "완주를 한 번 더 기록하면 새로운 칭호를 받을 수 있어요.", current: 2, nextThreshold: 3, tierCount: 2, unlockedTier: 1,
      tiers: [{ tier: 1, threshold: 1, xp: 20, unlocked: true, seen: true, unlockId: "review-unlock-one", unlockedAt: "2026-11-29T09:00:00Z", rewards: [REWARDS.oldTitle] }, { tier: 2, threshold: 3, xp: 40, unlocked: false, rewards: [REWARDS.next] }] },
    { achievementId: "review-public-earned", category: "onboarding", hidden: false, displayPolicy: "once", name: "첫 발견을 기록한 날", condition: "첫 탐험을 기록하기", current: 1, nextThreshold: null, tierCount: 1, unlockedTier: 1,
      tiers: [{ tier: 1, threshold: 1, xp: 30, unlocked: true, seen: false, unlockId: "review-unlock-new", unlockedAt: "2026-11-30T09:00:00Z", rewards: [REWARDS.frame, REWARDS.title] }] },
  ],
  hidden: { discovered: 0, achievements: [] },
};
export const RESULT_ITEM = { achievementId: "review-public-earned", hidden: false, name: "첫 발견을 기록한 날", condition: "첫 탐험을 기록하기", xp: 30, rewards: [REWARDS.frame.displayName, REWARDS.title.displayName], rewardRefs: [REWARDS.frame, REWARDS.title] };
export const STATS = { single: { totalWins: 2, bestTime: 142, previousBestTime: 168, bestClicks: 6 }, pvp: { wins: 3, losses: 2, winRate: 60 }, group: { first: 1, second: 2, third: 1 } };
export const XP = { totalXp: 3420, level: 18, currentLevelXp: 120, nextLevelXp: 260 };
export const RANKINGS = USERS.map((user, index) => ({ id: `review-run-${index}`, userId: user.id, nickname: user.displayName, playerName: user.displayName, level: index === 1 ? 1 : 18 - index, rank: index + 1, totalCount: USERS.length, rankingXp: 3420 - index * 240, totalXp: 3420 - index * 240, elapsedSeconds: 90 + index * 11, clickCount: 5 + index, startTitle: "문서의 숲", targetTitle: "새로운 발견", pathTitles: ["문서의 숲", "탐험", "새로운 발견"], createdAt: "2026-11-30T09:00:00Z", profileImageUrl: null }));
