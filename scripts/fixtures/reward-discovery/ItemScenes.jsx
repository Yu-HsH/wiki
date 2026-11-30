import React, { useId, useState } from "react";
import ItemRaceSlots, { ItemRaceDescription } from "../../../components/wiki-race/race/ItemRaceSlots.jsx";
import { duelItemUseReason, itemRaceActionLabel } from "../../../components/wiki-race/race/itemRaceGuidance.js";
import { HudArrow, HudBrand, HudDoc, HudExit, HudStat, HudTimer, RaceFrame, RaceHud } from "../../../components/wiki-race/race/RaceParts.jsx";
import PlaytestItemsHud from "../../../components/group-items-playtest/PlaytestItemsHud.jsx";
import S5Panels from "../../../components/group-items-jungle/S5Panels.jsx";
import ItemToolPanel from "../../../components/wiki-race/race/ItemToolPanel.jsx";
import { itemName, tierLabel } from "../../../components/group-items-jungle/s5UiContract.js";
import "../../../css/wikiRaceTokens.css";
import "../../../css/wikiRaceBase.css";
import "../../../css/wikiRaceRace.css";
import "../../../css/wikiRaceGroupItemsPlaytest.css";
import "../../../components/group-items-jungle/groupItemsJungle.css";
import "../../../components/group-items-jungle/s5HeadScoped.css";
import "../../../pages/duelV4.css";

// Browser-only, local presentation fixtures. No auth, production client, request, or game mutation.
// Render at an actual 320/390px browser viewport to exercise the product's @media rules.
const NOW = 100_000;
const scenarios = [
  ["full", "두 칸 가득 · 긴 아이템 이름"],
  ["reward-full", "두 칸 가득 · 보상 도착 안내 유지"],
  ["empty", "빈 슬롯 · 자동 보급 안내"],
  ["arrival", "보급 도착 · 이름과 사용 안내"],
  ["search", "검색 · 슬롯에서 열기"],
  ["search-draft", "검색창 열림 · 소모 전"],
  ["search-used", "첫 검색 실행 · 소모 후"],
  ["trap", "깜짝상자 · 대상 / 설치 링크 선택"],
  ["stunned", "기절 · 사용 불가 사유"],
  ["sealed", "아이템 봉인 · 사용 불가 사유"],
  ["parry-wait", "패링 · 공격 대기"],
  ["parry-pending", "패링 · 공격 경고와 요청 처리 중"],
  ["offline", "연결 확인 · 읽기 전용"],
];

function grant(itemId, index = 0, tier = "normal") {
  const key = `fixture-grant-${index}-${itemId}`;
  const action = { ink: "attack", shield: "protect", bookmark: "bookmark_install", trap: "trap_options" }[itemId] || itemId;
  return { key, id: key, grantId: key, itemId, tier, effectiveTier: tier, baseTier: tier, slotIndex: index,
    label: [tierLabel(tier), itemName(itemId)].filter(Boolean).join(" "), action, canSelect: true,
    requiresTarget: itemId === "trap", requiresWarning: itemId === "parry", targetLimit: 1, modifierKinds: [] };
}

function inventoryFor(scenario) {
  if (scenario === "empty") return [null, null];
  if (scenario === "arrival") return [grant("search", 0, "enhanced"), null];
  if (scenario === "trap") return [grant("trap"), grant("link_index", 1, "weakened")];
  if (scenario === "parry-wait") return [grant("parry", 0, "enhanced"), null];
  if (scenario === "parry-pending") return [grant("parry", 0, "enhanced"), grant("search", 1)];
  if (scenario === "sealed") return [grant("enhancement", 0, "weakened"), grant("parry", 1)];
  return [grant("search", 0, "enhanced"), grant("parry", 1, "weakened")];
}

function FixtureArticle({ notice }) {
  return <section className="wr-race-main" style={{ minWidth: 0, padding: "1rem", paddingBottom: "10rem" }}>
    <h1 style={{ fontSize: "1.25rem", marginBottom: ".75rem" }}>열대 우림</h1>
    <p>아이템 HUD와 본문 사이의 간격을 확인하는 문서 예시입니다. 슬롯을 누르면 실제 아이템 설명과 사용 조건이 열립니다.</p>
    <h2 style={{ fontSize: "1rem", margin: "1.5rem 0 .5rem" }}>생물 다양성</h2>
    <p>나무와 식물이 층을 이루며 자랍니다. 긴 이름의 문서와 작은 화면에서도 설명, 선택 항목, 사용 버튼을 읽을 수 있는지 확인하세요.</p>
    {notice && <p role="status" style={{ marginTop: "1rem" }}>{notice}</p>}
  </section>;
}

function ItemScene({ mode, scenario }) {
  const panelId = useId();
  const [inventory, setInventory] = useState(() => inventoryFor(scenario));
  const [selected, setSelected] = useState(null);
  const [trapLink, setTrapLink] = useState("");
  const [trapChoices, setTrapChoices] = useState(false);
  const [toolbar, setToolbar] = useState(null);
  const [warningToolbar, setWarningToolbar] = useState(null);
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [searchStage, setSearchStage] = useState(scenario === "search-draft" ? "draft" : scenario === "search-used" ? "used" : "closed");
  const [searchedQuery, setSearchedQuery] = useState("우림");
  const offline = scenario === "offline";
  const stunned = scenario === "stunned";
  const sealed = stunned || scenario === "sealed";
  const pending = scenario === "parry-pending";
  const warning = pending ? { id: "fixture-warning", childId: "fixture-warning", itemId: "ink", itemName: "먹물",
    sourceLabel: "숲을 탐험하는 상대", status: "pending", dueAt: NOW + 1200, canParry: true } : null;
  const shownInventory = inventory.map(item => item && !(searchStage === "used" && item.itemId === "search") ? item : null);
  const chosen = shownInventory.find(item => item?.key === selected);
  const useReason = duelItemUseReason({ item: chosen, unavailable: offline, busy: pending, stunned, sealed, warning, trapLink });
  const parryReason = duelItemUseReason({ item: shownInventory.find(item => item?.itemId === "parry"), busy: pending, warning });
  const rewardGrants = scenario === "reward-full" ? [shownInventory[0]?.key].filter(Boolean) : [];
  const restrictedReason = stunned ? "기절이 끝나면 아이템을 사용할 수 있어요." : sealed ? "아이템 봉인이 끝나면 사용할 수 있어요." : undefined;
  const slots = shownInventory.map(item => item && { ...item,
    available: !offline && !pending && !sealed && (item.itemId !== "parry" || Boolean(warning)),
    unavailableReason: duelItemUseReason({ item, unavailable: offline, busy: pending, stunned, sealed, warning, trapLink }),
  });
  const search = searchStage === "closed" ? null : {
    id: "fixture-search", windowId: "fixture-search", draft: searchStage === "draft",
    expiresAt: searchStage === "draft" ? Infinity : NOW + 15_000,
    remainingSuccesses: searchStage === "draft" ? 3 : 2,
    lastResult: searchStage === "used" ? { query: searchedQuery, count: 2 } : null,
  };

  function runLocalUse(item) {
    if (item.itemId === "search") setSearchStage("draft");
    else if (item.itemId === "trap" && mode === "group") setTrapChoices(true);
    else {
      setInventory(previous => previous.map(row => row?.key === item.key ? null : row));
      setNotice(`${itemName(item.itemId)} 사용 버튼을 확인했습니다. 이 예시는 로컬 표시만 바꿉니다.`);
    }
    setSelected(null);
    return { ok: true };
  }

  function runLocalSearch(nextQuery) {
    setSearchedQuery(nextQuery);
    setSearchStage("used");
  }

  const utility = <div className="item-race-utility">
    <span className="item-race-status">목표 문서까지 링크를 따라 이동하세요.</span>
  </div>;

  const article = <FixtureArticle notice={notice} />;
  if (mode === "group") {
    const view = { sessionId: `fixture-${scenario}`, now: NOW, warningNow: NOW, status: "playing", serverTransport: "s2.5",
      viewer: { id: "fixture-player", mode: "participant", status: "playing", readOnly: false },
      inventory: shownInventory.map(item => item && { ...item, canSelect: !sealed, unavailableReason: restrictedReason }),
      targets: [{ participantId: "fixture-target-a", displayName: "긴 이름으로 숲을 탐험하는 상대", canSelect: true },
        { participantId: "fixture-target-b", displayName: "이미 완주한 상대", canSelect: false }],
      warnings: warning ? [warning] : [], controls: { canAttack: true }, protection: [], bookmarkRight: null };
    return <div data-product-group-phase="playing"><div className="group-items-jungle">
      <RaceFrame mode="group" label="S5 아이템 시각 검토">
        <RaceHud>
          <HudBrand mode="그룹 아이템전" />
          <div className="product-item-race-course"><HudDoc label="현재 문서" title="열대 우림의 생물 다양성" /><HudArrow /><HudDoc kind="goal" label="목표 문서" title="고대 문명의 탐험 기록" /></div>
          <HudStat label="이동" value="12회" />
          <section className="s5-phase2-countdown" aria-label="아이템전 경기 기한"><span>전체 경기 남은 시간</span><strong>18:45</strong></section>
          <div className="group-items-hud-slots item-race-anchor" ref={setToolbar} />
          {utility}
        </RaceHud>
        <S5Panels state={{ search, linkIndex: null, modifiers: [], jokerOffers: [], phase2Policy: true, rouletteSupplyWeakened: false }}
          inventory={shownInventory.filter(Boolean)} slots={shownInventory.filter(item => !item).length} now={NOW}
          inputsDisabled={offline || sealed || pending} onAct={(_action, input) => runLocalSearch(input.query)} onLink={() => {}} />
        {trapChoices && <div className="s5-panels" role="group" aria-label="깜짝상자 링크 선택">
          <p>설치할 링크</p>
          {["식물의 광합성과 에너지 전환", "열대 우림의 생물 다양성"].map(title => <button key={title} type="button" onClick={() => { setTrapChoices(false); setNotice(`${title} 링크 선택을 확인했습니다.`); }}>{title}</button>)}
          <button type="button" onClick={() => setTrapChoices(false)}>취소</button>
        </div>}
        <div className="wr-race-body"><div className="gip-document" style={{ minWidth: 0, flex: 1 }}>{article}</div></div>
        <div className="group-item-alerts" data-item-race-dock>
          <div className="s5-dock-warnings" ref={setWarningToolbar} />
          <div className="s5-dock-content"><PlaytestItemsHud view={view} numberSlots enhancedFeedback running={false}
            toolbar={toolbar} warningToolbar={warningToolbar} warningWindowMs={1500} parryPending={pending} paused={offline}
            supplySeconds={18} suppliedGrant={scenario === "arrival" ? shownInventory[0]?.key : null} rewardGrants={rewardGrants}
            onUse={input => runLocalUse(shownInventory.find(item => item?.grantId === input.grantId))}
            onParry={() => setNotice("패링 버튼 확인 · 로컬 예시")} onReturn={() => {}} /></div>
        </div>
      </RaceFrame>
    </div></div>;
  }

  return <div className="duel-v4" data-duel-v4-version="fixture">
    <RaceFrame mode="duel" strip label="v4 아이템 시각 검토">
      <RaceHud>
        <HudBrand mode="1:1 아이템전" />
        <div className="wr-duel-hud-course"><HudDoc label="현재 문서" title="열대 우림의 생물 다양성" /><HudArrow /><HudDoc kind="goal" label="목표 문서" title="고대 문명의 탐험 기록" /></div>
        <HudStat label="이동" value="12회" /><HudTimer label="경과" seconds={75} /><HudExit label="기권" onClick={() => setNotice("로컬 검토 화면입니다.")} />
        <div className="item-race-anchor duel-v4-hud-items" onKeyDown={event => { if (event.key === "Escape") setSelected(null); }}>
          <ItemRaceSlots items={slots} selected={selected} expanded={Boolean(chosen)} panelId={panelId} duel
            readOnly={offline} readOnlyReason="경기 연결을 확인한 뒤 아이템을 사용할 수 있어요." supplySeconds={18}
            suppliedGrant={scenario === "arrival" ? shownInventory[0]?.key : null} rewardGrants={rewardGrants} select={item => setSelected(item.key)} />
          {chosen && <aside className="duel-v4-sheet item-race-popover" id={panelId} aria-label="아이템 사용">
            <div className="duel-v4-item-details"><ItemRaceDescription itemId={chosen.itemId} tier={chosen.tier} mode="duel" /></div>
            <button type="button" className="wr-race-btn wr-race-btn--ghost" onClick={() => setSelected(null)}>닫기</button>
            {useReason && <p className="item-race-use-reason" id={`${panelId}-reason`}>{useReason}</p>}
            {chosen.itemId === "trap" && <label>설치할 링크 <select value={trapLink} onChange={event => setTrapLink(event.target.value)}>
              <option value="">링크 선택</option><option value="fixture-link">식물의 광합성과 에너지 전환</option>
            </select></label>}
            {chosen.itemId !== "parry" && <button type="button" className="wr-race-btn wr-race-btn--primary"
              aria-describedby={useReason ? `${panelId}-reason` : undefined}
              disabled={offline || pending || sealed || (chosen.itemId === "trap" && !trapLink)} onClick={() => runLocalUse(chosen)}>{itemRaceActionLabel(chosen.itemId, "duel")}</button>}
          </aside>}
        </div>
        {utility}
      </RaceHud>
      <div className="wr-race-strip"><strong>숲을 탐험하는 상대</strong><span>9회 이동</span></div>
      <div className="wr-race-body"><div className="duel-v4-document" style={{ minWidth: 0, flex: 1 }}>
        {search && <ItemToolPanel kind="search" title="문서 검색" draft={search.draft} expiresAt={search.expiresAt} now={NOW}>
          <form onSubmit={event => { event.preventDefault(); if (query.trim()) runLocalSearch(query.trim()); }}>
            <label>문서 검색어 <input value={query} onChange={event => setQuery(event.target.value)} disabled={offline || pending || sealed} /></label>
            <button disabled={offline || pending || sealed || !query.trim()}>검색</button>
          </form>
          {search.lastResult && <p role="status">“{search.lastResult.query}” {search.lastResult.count}개 발견</p>}
        </ItemToolPanel>}
        {article}
      </div></div>
      <footer className="duel-v4-dock" data-item-race-dock aria-label="아이템 대응">
        {warning && <div className="duel-v4-warning" role="status"><div><span>숲을 탐험하는 상대 · 먹물 공격</span>
          <div className="duel-v4-reaction"><progress aria-label="공격까지 남은 시간" max={2000} value={1200} /><span>1.2초</span></div>
          <small>{parryReason}</small>
        </div><button type="button" className="duel-v4-parry" disabled>패링</button></div>}
      </footer>
    </RaceFrame>
  </div>;
}

export default function ItemScenes({ initialMode = "duel", initialScenario = "full" }) {
  const [mode, setMode] = useState(initialMode);
  const [scenario, setScenario] = useState(initialScenario);
  return <section data-item-scenes style={{ minWidth: 0, maxWidth: "100%" }}>
    <fieldset style={{ margin: "0 0 .75rem", padding: ".75rem", display: "flex", flexWrap: "wrap", gap: ".75rem", minWidth: 0, boxSizing: "border-box" }}>
      <legend>아이템 화면 검토 · 시간은 정지된 로컬 예시</legend>
      <label style={{ display: "grid", gap: ".3rem", minWidth: 0 }}>아이템 모드
        <select aria-label="아이템 모드" value={mode} onChange={event => setMode(event.target.value)} style={{ minHeight: 44, maxWidth: "100%" }}>
          <option value="duel">v4 · 1:1 아이템전</option><option value="group">S5 · 그룹 아이템전</option>
        </select>
      </label>
      <label style={{ display: "grid", gap: ".3rem", minWidth: 0, flex: "1 1 14rem" }}>아이템 시나리오
        <select aria-label="아이템 시나리오" value={scenario} onChange={event => setScenario(event.target.value)} style={{ minHeight: 44, width: "100%", minWidth: 0 }}>
          {scenarios.map(([value, title]) => <option key={value} value={value}>{title}</option>)}
        </select>
      </label>
      <p style={{ margin: 0, flexBasis: "100%", fontSize: ".8rem" }}>슬롯을 눌러 실제 상세 패널을 여세요. 검색을 실행하면 이 예시 안에서만 슬롯과 검색 표시가 바뀝니다.</p>
    </fieldset>
    <ItemScene key={`${mode}:${scenario}`} mode={mode} scenario={scenario} />
  </section>;
}
