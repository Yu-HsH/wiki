import test from "node:test";
import assert from "node:assert/strict";
import { selectNextRewardGoal, achievementGoalPath, achievementAnchorId, findPublicAchievementGoal, remainingGoalLabel } from "../utils/rewardDiscovery.js";
import { subscribeProfileEquipmentChanged, notifyProfileEquipmentChanged } from "../utils/profileEquipmentEvents.js";

const reward = (id, kind = "title", extra = {}) => ({ rewardId: id, kind, displayName: `공개 견본 ${id}`, assetRef: null, ...extra });
const achievement = (id, extra = {}) => ({
  achievementId: id, category: "exploration", name: `공개 기록 ${id}`, condition: "탐험 기록을 10회 쌓기",
  current: 4, nextThreshold: 10, tierCount: 1, unlockedTier: 0,
  tiers: [{ tier: 1, unlocked: false, rewards: [reward(`reward-${id}`)] }], ...extra,
});

test("HOME recommends an actual next public profile reward without reading hidden rewards", () => {
  const response = {
    achievements: [achievement("public", { current: 3 }), achievement("misplaced", { hidden: true, current: 9 })],
    hidden: { achievements: [achievement("hidden-fixture", { current: 10 })] },
  };
  const before = JSON.stringify(response);
  const goal = selectNextRewardGoal(response);
  assert.equal(goal.achievementId, "public");
  assert.equal(goal.reward.rewardId, "reward-public");
  assert.deepEqual(goal.progress, { current: 3, next: 10, percent: 30, label: "3 / 10" });
  assert.equal(goal.remaining, 7);
  assert.equal(remainingGoalLabel(goal), "목표까지 7 남음");
  goal.reward.displayName = "local preview only";
  goal.progress.current = 8;
  assert.equal(JSON.stringify(response), before, "a local specimen cannot mutate server response data");
});

test("HOME does not skip an unreached tier to advertise a distant profile reward", () => {
  assert.equal(selectNextRewardGoal({ achievements: [achievement("future", { tiers: [
    { tier: 1, unlocked: false, rewards: [reward("effect", "path_effect")] },
    { tier: 2, unlocked: false, rewards: [reward("distant-title")] },
  ] })] }), null);
});

test("inactive records, completed, retired, nameless, unmapped icons and unsupported rewards cannot be the goal", () => {
  const ineligible = [
    achievement("inactive-record", { active: false, unlockedTier: 1 }),
    achievement("retired-record", { retired: true, unlockedTier: 1 }),
    achievement("complete", { tiers: [{ tier: 1, unlocked: true, rewards: [reward("complete")] }] }),
    achievement("retired", { tiers: [{ tier: 1, unlocked: false, rewards: [reward("retired", "frame", { retired: true })] }] }),
    achievement("unsupported", { tiers: [{ tier: 1, unlocked: false, rewards: [reward("later", "spectator_emoji")] }] }),
    achievement("icon", { tiers: [{ tier: 1, unlocked: false, rewards: [reward("icon", "profile_icon")] }] }),
    achievement("no-condition", { condition: " " }),
    achievement("no-name", { name: "" }),
    achievement("hidden-value", { hidden: 1 }),
  ];
  assert.equal(selectNextRewardGoal({ achievements: ineligible }), null);
  assert.equal(selectNextRewardGoal(null), null);
  assert.equal(selectNextRewardGoal({ achievements: "invalid" }), null);
});

test("goal order favors real progress and stays deterministic when response order changes", () => {
  const a = achievement("a", { current: 7 });
  const b = achievement("b", { current: 7 });
  const c = achievement("c", { current: 0 });
  const once = achievement("once", { displayPolicy: "once", current: 1, nextThreshold: 1 });
  for (const list of [[b, c, a, once], [once, a, c, b]]) {
    assert.equal(selectNextRewardGoal({ achievements: list }).achievementId, "a");
  }
});

test("unknown and once-only progress have no invented count; threshold is not an award", () => {
  for (const extra of [{ current: null }, { nextThreshold: null }, { displayPolicy: "once" }]) {
    const goal = selectNextRewardGoal({ achievements: [achievement("unknown", extra)] });
    assert.equal(goal.progress, null);
    assert.equal(goal.remaining, null);
    assert.equal(remainingGoalLabel(goal), null);
  }
  const goal = selectNextRewardGoal({ achievements: [achievement("threshold", { current: 99 })] });
  assert.equal(goal.remaining, 0);
  assert.equal(remainingGoalLabel(goal), "조건 충족 · 획득 기록 확인");
});

test("goal navigation encodes IDs and can only resolve public cards actually present", () => {
  const id = "public /?&#한글";
  assert.equal(new URL(achievementGoalPath(id), "https://example.test").searchParams.get("goal"), id);
  assert.equal(achievementAnchorId(id), `achievement-${encodeURIComponent(id)}`);
  const visible = { achievementId: "known", hidden: false };
  const hidden = { achievementId: "hidden-fixture", hidden: true };
  const screen = { sections: [{ cards: [visible, hidden] }], hidden: { cards: [hidden] } };
  assert.equal(findPublicAchievementGoal(screen, "known"), visible);
  for (const value of ["unknown", "hidden-fixture", "", null, "x".repeat(129)]) {
    assert.equal(findPublicAchievementGoal(screen, value), null);
  }
});

test("equipment refresh notifications ignore guest events and respect unsubscription", () => {
  const received = [];
  const unsubscribe = subscribeProfileEquipmentChanged(userId => received.push(userId));
  try {
    for (const invalid of [undefined, null, "", "guest-fixture"]) notifyProfileEquipmentChanged(invalid);
    assert.deepEqual(received, []);
    notifyProfileEquipmentChanged("confirmed-fixture-user");
    assert.deepEqual(received, ["confirmed-fixture-user"]);
    unsubscribe();
    notifyProfileEquipmentChanged("other-fixture-user");
    assert.deepEqual(received, ["confirmed-fixture-user"]);
  } finally { unsubscribe(); }
});

test("next reward presenter distinguishes loading, error and missing progress from a confirmed goal", async t => {
  const { createServer } = await import("vite");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { StaticRouter } = await import("react-router");
  const server = await createServer({ configFile: false, envFile: false, appType: "custom",
    server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true, include: [] } });
  t.after(() => server.close());
  const { default: NextRewardGoal } = await server.ssrLoadModule("/components/NextRewardGoal.jsx");
  const render = props => renderToStaticMarkup(createElement(StaticRouter, null,
    createElement(NextRewardGoal, { card: { nickname: "검토용 탐험가" }, ...props })));
  const goal = selectNextRewardGoal({ achievements: [achievement("public-goal")] });
  const ready = render({ status: "ready", goal });
  assert.match(ready, /href="\/achievements\?goal=public-goal"/);
  assert.match(ready, /획득 후 모습 · 미리보기/);
  assert.match(ready, /목표까지 6 남음/);
  assert.match(ready, /<progress[^>]+value="4"[^>]+max="10"/);
  for (const status of ["loading", "error"]) {
    const html = render({ status, goal });
    assert.doesNotMatch(html, /<progress|획득 후 모습|공개 견본 reward-public-goal/);
  }
  const empty = render({ status: "ready", goal: null });
  assert.match(empty, /보상 도감 보기/);
  assert.doesNotMatch(empty, /모두.*완료|전부.*획득|<progress/);
  const unknown = selectNextRewardGoal({ achievements: [achievement("unknown", { current: null })] });
  assert.doesNotMatch(render({ status: "ready", goal: unknown }), /<progress|목표까지 0/);
});
