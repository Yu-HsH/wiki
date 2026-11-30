import test from "node:test";
import assert from "node:assert/strict";
import {
  equipmentConfirmsAction,
  isOwnedRewardAction,
  readRewardTarget,
  resolveOwnedRewardTarget,
  rewardProfilePath,
} from "../utils/rewardNavigation.js";

const ref = (rewardId, kind = "title", extra = {}) => ({ rewardId, kind, displayName: `견본 ${rewardId}`, assetRef: null, retired: false, ...extra });

test("reward URLs preserve one exact ID and reject missing, duplicate or invalid targets", () => {
  const id = "fixture:보상 & #/=";
  assert.equal(rewardProfilePath(id), `/profile?reward=${encodeURIComponent(id)}`);
  assert.deepEqual(readRewardTarget(rewardProfilePath(id).split("?")[1]), { requested: true, id });
  assert.deepEqual(readRewardTarget("?other=value"), { requested: false, id: null });
  for (const search of ["?reward=", "?reward=a&reward=b", "?reward=%00", "?reward=%20a", `?reward=${"x".repeat(257)}`]) {
    assert.deepEqual(readRewardTarget(search), { requested: true, id: null });
  }
  assert.equal(rewardProfilePath(null), "/profile");
});

test("deep links resolve only after this account's inventory is available", () => {
  const reward = ref("owned");
  const owned = [reward, ref("retired", "frame", { retired: true }), ref("record", "spectator_emoji")];
  const before = JSON.stringify(owned);
  assert.deepEqual(resolveOwnedRewardTarget(readRewardTarget("?reward=owned"), owned, { loading: true }), { status: "loading", reward: null });
  assert.equal(resolveOwnedRewardTarget(readRewardTarget("?reward=owned"), owned).reward, reward);
  for (const search of ["?reward=unknown", "?reward=retired", "?reward="]) {
    assert.deepEqual(resolveOwnedRewardTarget(readRewardTarget(search), owned), { status: "unavailable", reward: null });
  }
  assert.deepEqual(resolveOwnedRewardTarget(readRewardTarget("?reward=owned"), []), { status: "unavailable", reward: null }, "a different account cannot borrow the previous inventory");
  assert.equal(resolveOwnedRewardTarget(readRewardTarget("?reward=record"), owned).status, "collection");
  assert.deepEqual(resolveOwnedRewardTarget(null, owned), { status: "idle", reward: null });
  assert.equal(JSON.stringify(owned), before);
});

test("equipment requests require a supported slot and a matching non-retired owned reward", () => {
  const owned = [ref("title"), ref("retired", "frame", { retired: true }), ref("record", "spectator_emoji")];
  assert.equal(isOwnedRewardAction({ type: "equip", slot: "title", rewardId: "title" }, owned), true);
  for (const action of [
    { type: "equip", slot: "frame", rewardId: "title" },
    { type: "equip", slot: "title", rewardId: "unknown" },
    { type: "equip", slot: "frame", rewardId: "retired" },
    { type: "equip", slot: "spectator_emoji", rewardId: "record" },
    { type: "unknown", slot: "title", rewardId: "title" },
    { type: "unequip", slot: "toString" },
    null,
  ]) assert.equal(isOwnedRewardAction(action, owned), false);
  assert.equal(isOwnedRewardAction({ type: "unequip", slot: "frame" }, []), true, "retired equipped rewards may still be removed");
});

test("only a complete server snapshot confirming the requested outcome is accepted", () => {
  const action = { type: "equip", slot: "title", rewardId: "target" };
  const entry = { slot: "title", slotIndex: 1, rewardId: "target", reward: ref("target") };
  assert.equal(equipmentConfirmsAction(action, [entry]), true);
  for (const equipment of [null, {}, [], [{ ...entry, rewardId: "old" }], [{ ...entry, reward: ref("other") }], [{ ...entry, reward: ref("target", "frame") }]]) {
    assert.equal(equipmentConfirmsAction(action, equipment), false);
  }
  assert.equal(equipmentConfirmsAction({ type: "unequip", slot: "title" }, [entry]), false);
  assert.equal(equipmentConfirmsAction({ type: "unequip", slot: "title" }, []), true);
  assert.equal(equipmentConfirmsAction({ type: "unequip", slot: "title" }, [{ slot: "frame", reward: ref("frame", "frame") }]), true);
});

test("reward discovery, targeted try-on and tutorial rendering keep their ownership boundaries", async t => {
  const { createServer } = await import("vite");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { parseFragment } = await import("parse5");
  const { StaticRouter } = await import("react-router");
  const server = await createServer({ configFile: false, envDir: false, appType: "custom",
    server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true, include: [] } });
  t.after(() => server.close());
  const { AchievementCard, ProfileRewardEditorPreview, ResultAchievementCards, RewardEditorView } = await server.ssrLoadModule("/components/AchievementRewardPreview.jsx");
  const attr = (node, name) => node.attrs?.find(item => item.name === name)?.value;
  const hasClass = (node, name) => (attr(node, "class") ?? "").split(" ").includes(name);
  const flatten = node => [node, ...(node.childNodes ?? []).flatMap(flatten)];
  const text = node => node.value ?? (node.childNodes ?? []).map(text).join("");
  const below = (node, tag) => { for (let parent = node.parentNode; parent; parent = parent.parentNode) if (parent.tagName === tag) return true; return false; };
  const render = (Component, props, router = true) => {
    const element = createElement(Component, props);
    return flatten(parseFragment(renderToStaticMarkup(router ? createElement(StaticRouter, null, element) : element)));
  };
  const reward = ref("target:one", "title", { displayName: "다음 탐험의 칭호" });
  const second = ref("target:two", "frame", { displayName: "함께 얻은 프레임", assetRef: "frame:tier-1" });
  const item = { achievementId: "public-fixture", name: "이번 탐험 기록", xp: 40, rewards: [reward.displayName, second.displayName], rewardRefs: [reward, second] };

  for (const presentation of ["single", undefined]) {
    const nodes = render(ResultAchievementCards, { items: [item], total: 1, tone: "light", reducedMotion: true, presentation });
    const featured = nodes.find(node => hasClass(node, "wr-earned-featured"));
    assert.ok(featured);
    assert.equal(below(featured, "details"), false, "the first reward is visible before opening details");
    assert.match(text(featured), /다음 탐험의 칭호/);
    assert.equal(flatten(featured).find(node => node.tagName === "a")?.attrs.find(a => a.name === "href")?.value, rewardProfilePath(reward.rewardId));
    const rest = nodes.find(node => hasClass(node, "wr-earned-rewards"));
    assert.equal(attr(rest, "open"), undefined);
    assert.match(text(rest), /함께 얻은 프레임/);
    assert.ok(flatten(rest).some(node => node.tagName === "a" && attr(node, "href") === rewardProfilePath(second.rewardId)));
    const practice = render(ResultAchievementCards, { items: [item], total: 1, tone: "light", reducedMotion: true, presentation, preview: true }, false);
    assert.equal(practice.filter(node => node.tagName === "a").length, 0, "the tutorial never gains navigation from result CTAs");
  }

  let actions = 0;
  const current = ref("current", "title", { displayName: "현재 저장된 칭호" });
  const props = { card: { userId: "account-a", nickname: "탐험가", title: current }, owned: [current, reward], goals: [], matchExpression: {}, matchStatus: "ready", onAction: () => { actions += 1; }, rewardTarget: readRewardTarget(`?reward=${encodeURIComponent(reward.rewardId)}`) };
  const nodes = render(RewardEditorView, props);
  assert.equal(attr(nodes.find(node => hasClass(node, "preward")), "open"), "");
  assert.equal(nodes.filter(node => attr(node, "aria-expanded") === "true").length, 1);
  const specimen = nodes.find(node => hasClass(node, "preward-tryon"));
  assert.match(text(specimen), /다음 탐험의 칭호/);
  assert.ok(nodes.indexOf(specimen) < nodes.findIndex(node => hasClass(node, "preward-browser")), "exact target appears before inventory search");
  const equip = nodes.find(node => hasClass(node, "preward-equip-specimen"));
  assert.equal(attr(equip, "disabled"), undefined);
  assert.match(attr(equip, "aria-label"), /다음 탐험의 칭호 장착하기/);
  assert.ok(nodes.some(node => hasClass(node, "preward-current") && text(node).includes(current.displayName)), "the saved card slot remains unchanged during try-on");
  assert.equal(actions, 0, "resolving a target does not equip it");

  for (const overridden of [{ loading: true }, { owned: [current] }, { owned: [current, { ...reward, retired: true }] }, { rewardTarget: readRewardTarget("?reward=unknown") }]) {
    const unavailable = render(RewardEditorView, { ...props, ...overridden });
    assert.equal(unavailable.some(node => hasClass(node, "preward-tryon")), false);
    assert.equal(unavailable.some(node => hasClass(node, "preward-equip-specimen")), false);
  }
  const confirmed = render(RewardEditorView, { ...props, card: { ...props.card, title: reward } });
  assert.equal(attr(confirmed.find(node => hasClass(node, "preward-equip-specimen")), "disabled"), "");
  const failed = render(RewardEditorView, { ...props, error: "저장을 확인하지 못했습니다." });
  assert.ok(failed.some(node => hasClass(node, "preward-current") && text(node).includes(current.displayName)));
  const pending = render(RewardEditorView, { ...props, pending: { type: "equip", slot: "title", rewardId: reward.rewardId } });
  assert.equal(attr(pending.find(node => hasClass(node, "preward-equip-specimen")), "disabled"), "");
  const practice = render(ProfileRewardEditorPreview, { ...props, onPreviewAction: () => { actions += 1; } }, false);
  assert.equal(practice.some(node => hasClass(node, "preward-tryon")), false);
  assert.equal(practice.some(node => node.tagName === "a"), false);
  assert.equal(actions, 0);

  const card = { achievementId: "public-fixture", name: "다음 기록", hidden: false, complete: false, unlockedTier: 0,
    tierCount: 2, earned: [], steps: [], next: { xp: 40, rewards: [reward.displayName] }, nextRewardRefs: [reward] };
  const album = render(AchievementCard, { card, articleId: "goal-fixture", ownedIds: new Set() }, false);
  const next = album.find(node => hasClass(node, "album-next-rewards"));
  assert.ok(next);
  assert.match(text(next), /다음 탐험의 칭호/);
  for (let parent = next.parentNode; parent; parent = parent.parentNode) assert.equal(hasClass(parent, "album-card-details"), false, "the next reward stays outside mobile history disclosure");
  const history = album.find(node => hasClass(node, "album-card-details"));
  assert.equal(hasClass(history, "is-expanded"), false);
  assert.equal(attr(album.find(node => node.tagName === "article"), "tabindex"), "-1");
});
