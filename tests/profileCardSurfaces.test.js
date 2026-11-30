import test from "node:test";
import assert from "node:assert/strict";
import { buildProfileCard, DENSITY, NAME_FALLBACK } from "../utils/profileCard.js";

test("public identity surfaces expose only equipped rewards without changing other density defaults", async t => {
  const { createServer } = await import("vite");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { parseFragment } = await import("parse5");
  const server = await createServer({ configFile: false, envDir: false, appType: "custom",
    server: { middlewareMode: true }, optimizeDeps: { noDiscovery: true, include: [] } });
  t.after(() => server.close());
  const { default: ProfileCard } = await server.ssrLoadModule("/components/ProfileCard.jsx");
  const reward = (kind, displayName, assetRef = null) => Object.freeze({ kind, displayName, assetRef, rewardId: `public-fixture-${kind}` });
  const card = Object.freeze(buildProfileCard({
    userId: "public-user", nickname: "길고 긴 탐험가 이름", level: 12,
    icon: reward("profile_icon", "탐험 아이콘", "/profile-icons/compass.svg"),
    frame: reward("frame", "탐험 프레임", "frame:tier-2"),
    title: reward("title", "계속 이어지는 탐험"),
    background: reward("background", "함께하는 탐험"),
  }));
  const before = JSON.stringify(card);
  const render = props => {
    const markup = renderToStaticMarkup(createElement(ProfileCard, props));
    const nodes = [];
    const visit = node => { nodes.push(node); for (const child of node.childNodes ?? []) visit(child); };
    visit(parseFragment(markup));
    return { markup, nodes };
  };
  const attr = (node, name) => node.attrs?.find(item => item.name === name)?.value;
  const hasClass = (node, name) => attr(node, "class")?.split(" ").includes(name);
  const byClass = (result, name) => result.nodes.filter(node => hasClass(node, name));

  for (const surface of ["lobby", "ranking"]) {
    const result = render({ card, surface, density: DENSITY.COMPACT, interactive: true });
    assert.equal(byClass(result, `pcard--surface-${surface}`).length, 1);
    assert.equal(byClass(result, "pcard--framed").length, 1);
    assert.equal(byClass(result, "pcard--backed").length, 1);
    assert.equal(byClass(result, "pcard-background-label").length, 1);
    assert.ok(result.nodes.some(node => attr(node, "aria-label") === "프로필 배경 함께하는 탐험"));
    assert.ok(result.nodes.some(node => attr(node, "aria-label") === "대표 칭호 계속 이어지는 탐험"));
    assert.ok(result.nodes.some(node => attr(node, "aria-label") === "레벨 12"));
    assert.ok(result.nodes.some(node => attr(node, "title") === card.nickname));
    assert.match(result.markup, /프로필 프레임 탐험 프레임/);
    assert.ok(result.nodes.some(node => attr(node, "alt") === "길고 긴 탐험가 이름의 프로필 이미지"));
    assert.ok(result.nodes.some(node => attr(node, "role") === "button" && attr(node, "tabindex") === "0"));

    const empty = render({ card: buildProfileCard(), surface, nameFallback: NAME_FALLBACK.PARTICIPANT });
    assert.equal(byClass(empty, "pcard--framed").length, 0);
    assert.equal(byClass(empty, "pcard--backed").length, 0);
    assert.equal(byClass(empty, "pcard-identity-meta").length, 0);
    assert.equal(byClass(empty, "pcard-level").length, 0);
    assert.ok(empty.nodes.some(node => attr(node, "aria-label") === "참가자의 프로필 이미지"));
    assert.doesNotMatch(empty.markup, /public-fixture|함께하는 탐험|계속 이어지는 탐험/);
  }

  for (const surface of [undefined, "unknown"]) {
    const compact = render({ card, surface, density: DENSITY.COMPACT });
    assert.equal(byClass(compact, "pcard--framed").length, 0);
    assert.equal(byClass(compact, "pcard--backed").length, 0);
    assert.equal(byClass(compact, "pcard-title").length, 1);
    assert.equal(byClass(compact, "pcard-level").length, 1);
    const minimal = render({ card, surface, density: DENSITY.MINIMAL });
    assert.equal(byClass(minimal, "pcard-level").length, 0);
    assert.equal(byClass(minimal, "pcard-title").length, 1);
  }
  assert.equal(JSON.stringify(card), before, "presentation cannot change equipped data");
});
