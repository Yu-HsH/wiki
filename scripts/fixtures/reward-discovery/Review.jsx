import React from "react";
import { createRoot } from "react-dom/client";
import { Link, MemoryRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import MainPage from "../../../pages/MainPage.jsx";
import ProfilePage from "../../../pages/ProfilePage.jsx";
import AchievementsPage from "../../../pages/AchievementsPage.jsx";
import RankingPage from "../../../pages/RankingPage.jsx";
import ProfileCard from "../../../components/ProfileCard.jsx";
import { ResultAchievementCards } from "../../../components/AchievementRewardPreview.jsx";
import { ItemRoomRoster } from "../../../components/wiki-race/ItemRoomLobby.jsx";
import S5KionDockView from "../../../components/group-items-jungle/S5KionDockView.jsx";
import { KION_EMOTE_PRESETS } from "../../../utils/kionEmoteCatalog.js";
import WikiRaceShell from "../../../components/wiki-race/WikiRaceShell.jsx";
import useProfileCards from "../../../hooks/useProfileCards.js";
import { buildProfileCard, mergeRewardSlots } from "../../../utils/profileCard.js";
import { rewardProfilePath } from "../../../utils/rewardNavigation.js";
import ItemScenes from "./ItemScenes.jsx";
import { useAuth, useReviewState } from "./mocks.jsx";
import { ACCOUNT_A, ACCOUNT_B, PLAYERS, releaseWrites, resetCounts, RESULT_ITEM, REWARDS, setAccount, setNextWrite, USERS } from "./state.js";
import "../../../appStyles.js";
import "../../../css/jungle65Lobby.css";
import "../../../css/wikiRaceSingleResult.css";
import "./review.css";

function PersistentCards() {
  const cards = useProfileCards([ACCOUNT_A, ACCOUNT_B]);
  return <details className="review-public-cards"><summary>계속 구독 중인 공개 카드 · 장착 반영 확인</summary><div>
    {[ACCOUNT_A, ACCOUNT_B].map(id => <section key={id} data-testid={`persistent-card-${id}`}><strong>계정 {id === ACCOUNT_A ? "A" : "B"}</strong>
      <ProfileCard card={mergeRewardSlots(buildProfileCard({ userId: id, nickname: USERS.find(user => user.id === id).displayName, level: id === ACCOUNT_A ? 18 : 1 }), cards[id])} size="sm" surface="ranking" />
    </section>)}
  </div></details>;
}

function ReviewTools() {
  const state = useReviewState();
  const location = useLocation();
  return <aside className="review-tools" aria-label="검토용 제어판">
    <details open><summary><strong>검토용 데이터 · 실제 계정과 기록은 바뀌지 않습니다</strong></summary>
      <nav aria-label="검토 화면">
        <Link to="/lobby">HOME</Link><Link to="/review/result">결과 보상</Link><Link to={rewardProfilePath(REWARDS.frame.rewardId)}>새 프레임 장착</Link>
        <Link to={rewardProfilePath(REWARDS.finish.rewardId)}>완주 효과 장착</Link><Link to={rewardProfilePath(REWARDS.path.rewardId)}>경로 색상 장착</Link>
        <Link to="/profile">프로필</Link><Link to="/achievements?goal=review-public-next">다음 업적</Link><Link to="/ranking">랭킹</Link>
        <Link to="/review/duel">1:1 로비</Link><Link to="/review/group">8인 로비</Link><Link to="/review/items">아이템</Link>
        <a href="/?viewport=320&scene=%2Freview%2Fgroup">320px 반응형 검토 열기</a>
      </nav>
      <div className="review-controls">
        <button type="button" onClick={() => setNextWrite("fail")}>다음 장착 실패</button>
        <button type="button" onClick={() => setNextWrite("hold")}>다음 장착 대기</button>
        <button type="button" onClick={releaseWrites} disabled={state.pendingWrites.length === 0}>대기 응답 보내기 ({state.pendingWrites.length})</button>
        <button type="button" onClick={() => setAccount(state.accountId === ACCOUNT_A ? ACCOUNT_B : ACCOUNT_A)}>계정 전환 · 현재 {state.accountId === ACCOUNT_A ? "A" : "B"}</button>
        <button type="button" onClick={resetCounts}>횟수 초기화</button>
      </div>
      <output data-testid="review-counts" data-writes={state.writes} data-saves={state.saves} data-batch-reads={state.batchReads} data-seen-writes={state.seenWrites}>
        장착 요청 {state.writes} · 성공 {state.saves} · 실패 {state.failures} · 배치 조회 {state.batchReads} · 단건 조회 {state.cardReads} · 보유 조회 {state.inventoryReads} · seen {state.seenWrites}
      </output>
      <p>경로 <code>{location.pathname}{location.search}</code> · 다음 응답 {state.nextWrite} · {state.lastAction}</p>
      <details><summary>잘못된 보상 링크 확인</summary><nav><Link to="/profile?reward=review-next-title">미보유</Link><Link to="/profile?reward=review-retired-frame">은퇴</Link><Link to="/profile?reward=unknown-review-reward">알 수 없는 보상</Link><Link to="/profile?reward=review-collection-record">수집 전용</Link></nav></details>
    </details>
    <PersistentCards />
  </aside>;
}

function ResultScene() {
  const { user, logout } = useAuth();
  return <WikiRaceShell user={user} level={18} onLogout={logout} view="result"><section className="wr-result wr-result--single review-scene">
    <h1>이번 탐험에서 얻은 보상</h1><p>획득 결과의 첫 보상은 바로 보이고, 버튼을 누르면 해당 보상을 장착 전 미리보기로 엽니다.</p>
    <ResultAchievementCards items={[RESULT_ITEM]} total={1} tone="light" presentation="single" reducedMotion />
  </section></WikiRaceShell>;
}

function LobbyScene({ mode }) {
  const { user, logout } = useAuth();
  const [hidden, setHidden] = React.useState(false);
  const [emoteId, setEmoteId] = React.useState(KION_EMOTE_PRESETS[0].id);
  const players = mode === "duel" ? PLAYERS.slice(0, 2) : PLAYERS;
  const reactions = players.map(player => ({ id: `review-kion-${mode}-${player.key}`, userId: player.key, emoteId }));
  const names = new Map(players.map(player => [player.key, player.name]));
  return <WikiRaceShell user={user} level={18} onLogout={logout} view="lobby"><section className={`wr-room wr-room--${mode} review-scene`}>
    <p className="wr-kicker">보유 보상이 공개 카드에 표시되는 실제 참가자 목록</p><h1>{mode === "duel" ? "1:1 탐험 준비" : "여덟 명의 탐험대"}</h1>
    <ItemRoomRoster mode={mode} players={players} user={user} maxPlayers={mode === "duel" ? 2 : 8}
      emotes={<S5KionDockView lobby connected visible={reactions} namesByUserId={names} hidden={hidden}
        onToggleHidden={() => setHidden(value => !value)} onSend={setEmoteId} />} />
  </section></WikiRaceShell>;
}

function Review() {
  return <><ReviewTools /><Routes>
    <Route path="/lobby" element={<MainPage />} /><Route path="/profile" element={<ProfilePage />} />
    <Route path="/achievements" element={<AchievementsPage />} /><Route path="/ranking" element={<RankingPage />} />
    <Route path="/review/result" element={<ResultScene />} /><Route path="/review/duel" element={<LobbyScene mode="duel" />} />
    <Route path="/review/group" element={<LobbyScene mode="group" />} /><Route path="/review/items" element={<ItemScenes />} />
    <Route path="*" element={<Navigate to="/lobby" replace />} />
  </Routes></>;
}

const VIEWPORTS = [320, 390, 768, 1440];
const SCENES = [
  ["/lobby", "HOME"], ["/review/result", "결과 보상"], [rewardProfilePath(REWARDS.frame.rewardId), "새 프레임 미리보기"],
  [rewardProfilePath(REWARDS.finish.rewardId), "완주 효과 미리보기"], [rewardProfilePath(REWARDS.path.rewardId), "경로 색상 미리보기"],
  ["/profile", "프로필"], ["/achievements?goal=review-public-next", "다음 업적"], ["/ranking", "랭킹"],
  ["/review/duel", "1:1 로비"], ["/review/group", "8인 로비"], ["/review/items", "아이템"],
];

function ResponsiveReview({ initialWidth, initialScene }) {
  const [width, setWidth] = React.useState(initialWidth);
  const [scene, setScene] = React.useState(initialScene);
  const frameSource = `/?embedded=1&scene=${encodeURIComponent(scene)}`;
  return <main className="review-responsive-host">
    <header className="review-tools review-viewport-controls">
      <h1>반응형 화면 검토</h1><p>안쪽 화면의 실제 너비를 바꿉니다. 너비를 바꿔도 현재 검토 상태는 유지됩니다.</p>
      <nav aria-label="검토 화면 너비">{VIEWPORTS.map(value => <button type="button" key={value} aria-pressed={width === value} onClick={() => setWidth(value)}>{value}px</button>)}</nav>
      <label htmlFor="review-viewport-scene">시작 화면 </label><select id="review-viewport-scene" value={scene} onChange={event => setScene(event.target.value)}>
        {!SCENES.some(([path]) => path === scene) && <option value={scene}>현재 지정 화면</option>}
        {SCENES.map(([path, label]) => <option key={path} value={path}>{label}</option>)}
      </select><span className="review-viewport-size" role="status">실제 화면 너비 {width}px · 높이 1100px</span>
    </header>
    <div className="review-responsive-stage"><div className="review-responsive-window" style={{ width }}>
      <iframe title={`Wiki Race ${width}px 반응형 검토 화면`} data-testid="review-viewport" className="review-viewport-frame"
        src={frameSource} width={width} height={1100} style={{ width, height: 1100 }} />
    </div></div>
  </main>;
}

const reviewParams = new URLSearchParams(window.location.search);
const requestedScene = reviewParams.get("scene") ?? "/lobby";
const start = requestedScene.startsWith("/") ? requestedScene : "/lobby";
const viewport = Number(reviewParams.get("viewport"));
const responsive = reviewParams.get("embedded") !== "1" && VIEWPORTS.includes(viewport);
createRoot(document.getElementById("root")).render(responsive
  ? <ResponsiveReview initialWidth={viewport} initialScene={start} />
  : <MemoryRouter initialEntries={[start]}><Review /></MemoryRouter>);
