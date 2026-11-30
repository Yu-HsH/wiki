import { useSyncExternalStore } from "react";
import { getKstCourseDate } from "../../../utils/dailyCourse.js";
import { ACHIEVEMENTS, ACCOUNT_A, currentUser, emitReview, getCard, getEquipment, getInventory, RANKINGS, requestEquipment, reviewState, reviewVersion, setAccount, STATS, subscribeReview, USERS, XP } from "./state.js";

export function useReviewState() { useSyncExternalStore(subscribeReview, reviewVersion, reviewVersion); return reviewState; }
const logout = async () => setAccount(ACCOUNT_A);
export function useAuth() { useReviewState(); return { user: currentUser(), logout, loading: false, isSupabaseConfigured: true }; }
export const isSupabaseConfigured = true;
export const cardLookupIds = ids => [...new Set((ids ?? []).filter(id => typeof id === "string" && id && !id.startsWith("guest-")))];
export const PROFILE_CARDS_BATCH_LIMIT = 100;
export async function fetchProfileCards(ids) { reviewState.batchReads += 1; reviewState.lastBatch = [...ids]; emitReview(); return Object.fromEntries(ids.map(id => [id, getCard(id)])); }
export async function fetchProfileCard(id) { reviewState.cardReads += 1; emitReview(); return getCard(id); }
export async function fetchOwnRewardInventory() { reviewState.inventoryReads += 1; emitReview(); return getInventory().filter(reward => !reward.retired); }
export async function fetchOwnMatchExpression(id) { return Object.fromEntries(["finish_effect", "path_color"].map(slot => [slot, getEquipment(id).find(entry => entry.slot === slot)?.reward ?? null])); }
export const equipProfileReward = ({ slot, rewardId }) => requestEquipment({ type: "equip", slot, rewardId });
export const unequipProfileReward = ({ slot }) => requestEquipment({ type: "unequip", slot });
export async function fetchMyAchievements() { const response = JSON.parse(JSON.stringify(ACHIEVEMENTS)); if (reviewState.achievementsSeen) { response.unseenCount = 0; for (const card of response.achievements) for (const tier of card.tiers) tier.seen = true; } return response; }
export async function markAchievementsSeen() { reviewState.seenWrites += 1; reviewState.achievementsSeen = true; emitReview(); return { ok: true }; }
export async function fetchAllProfileStats() { return STATS; }
export async function fetchPublicProfile(id) { const user = USERS.find(value => value.id === id) ?? currentUser(); return { id, nickname: user.displayName, username: user.username, profile_level: XP.level, total_xp: XP.totalXp, profile_image_url: null }; }
export async function fetchXpSummary() { return XP; }
export async function fetchSingleGameRecords() { return RANKINGS.slice(0, 2); }
export async function fetchRankings({ limit = 50 } = {}) { return RANKINGS.slice(0, limit); }
export async function fetchExplorerXpRankings({ limit = 50 } = {}) { return RANKINGS.slice(0, limit); }
export async function fetchMyDailyCourseRank() { return { rank: 1, totalCount: USERS.length }; }
export function getFallbackDailyChallenge() { return { challengeDate: getKstCourseDate(), startTitle: "문서의 숲", targetTitle: "새로운 발견", keyword: "새로운 발견", targetHint: "서로 연결된 문서를 찾아 보세요.", hint: "서로 연결된 문서를 찾아 보세요.", title: "새로운 발견", source: "supabase" }; }
export async function fetchTodayDailyChallenge() { return getFallbackDailyChallenge(); }
export async function getPublishedSiteNews() { return []; }
export async function searchWikiTitleCandidates(query) { return [{ title: String(query), description: "검토용 문서" }]; }
export const formatDuration = seconds => `${Math.floor((Number(seconds) || 0) / 60)}:${String((Number(seconds) || 0) % 60).padStart(2, "0")}`;
export const trackEvent = () => {};
export const audioManager = { action: () => () => {}, cue: () => {}, play: () => {}, stop: () => {}, setEnabled: () => {}, subscribe: () => () => {} };

// An intentionally tiny in-memory profile query adapter. No network methods exist.
export const supabase = {
  from(table) {
    let accountId = reviewState.accountId;
    const result = async () => ({ data: table === "profiles" ? await fetchPublicProfile(accountId) : [], error: null });
    const query = { select: () => query, eq: (field, value) => { if (field === "id") accountId = value; return query; }, update: () => query, order: () => query, limit: () => query, single: result, maybeSingle: result,
      then: (resolve, reject) => result().then(resolve, reject) };
    return query;
  },
  auth: { updateUser: async () => ({ error: null }), getUser: async () => ({ data: { user: currentUser() }, error: null }) },
};
