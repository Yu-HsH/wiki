import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import "../../appStyles.js";
import "../../css/jungle65Lobby.css";
import "../../pages/duelV4.css";
import "../../components/group-items-jungle/groupItemsJungle.css";
import "../../components/group-items-jungle/s5HeadScoped.css";
import "../../components/group-items-jungle/finalAssetVfx.css";
import "../../components/wiki-race/race/itemRaceSlots.css";
import "../../css/wikiRaceGroupItemsPlaytest.css";
import { ItemRoomRoster } from "../../components/wiki-race/ItemRoomLobby.jsx";
import S5KionDockView from "../../components/group-items-jungle/S5KionDockView.jsx";
import ExplorationHintPanelView from "../../components/wiki-race/race/ExplorationHintPanelView.jsx";
import ItemToolPanel from "../../components/wiki-race/race/ItemToolPanel.jsx";
import AttackWarning from "../../components/group-items-playtest/AttackWarning.jsx";
import WikiViewer from "../../components/WikiViewer.jsx";
import S5WikiViewer from "../../components/group-items-jungle/S5WikiViewer.jsx";
import ScrollToTopButton from "../../components/ScrollToTopButton.jsx";

const mode = new URLSearchParams(location.search).get("mode") || "group";
const count = Number(new URLSearchParams(location.search).get("players")) || 3;
const viewer = new URLSearchParams(location.search).get("viewer") || "duel";
const ArticleViewer = viewer === "group" ? S5WikiViewer : WikiViewer;
const article = Array.from({length:18}, (_, i) => `<h2 id="section-${i}">${i + 1}장 문서 목차</h2><p>${'<a href="/wiki/대한민국">대한민국</a> · 위키백과 문서를 읽으며 목표로 이어지는 링크를 찾아보세요. '.repeat(8)}</p>`).join("");
const initialPlayers = Array.from({length:mode === "duel" ? 2 : count}, (_, i) => ({
  key:`participant-${i}`, userId:`guest-profile-${i}`, name:["황성현", "t1", "t2", "긴닉네임의탐험가123", "문서탐험가", "키온응원단", "바다", "탐험대장"][i],
  host:i===0, ready:i%2===1,
}));
const user = {id:"guest-profile-0", displayName:"황성현"};
function App() {
  const [players, setPlayers] = useState(initialPlayers);
  const [hidden, setHidden] = useState(false);
  const [sent, setSent] = useState(0);
  const [clicks, setClicks] = useState(0);
  const [parries, setParries] = useState(0);
  const [warning, setWarning] = useState(null);
  const [tools, setTools] = useState(false);
  const [events, setEvents] = useState(() => initialPlayers.map((p, i) => ({id:p.key, userId:p.key, emoteId:["hello","ready","good","wow","hurry","gg","sad","go"][i]})));
  const names = new Map(players.map(p=>[p.key,p.name]));
  const dock = <S5KionDockView lobby={mode!=="race"} visible={events} namesByUserId={names} connected hidden={hidden}
    onToggleHidden={()=>setHidden(value=>!value)} onSend={emoteId=>{setEvents(prev=>[{id:`sent-${sent}`,userId:"participant-0",emoteId},...prev.filter(e=>e.userId!=="participant-0")]);setSent(value=>value+1);}} />;
  const controls = <div style={{padding:"12px",display:"flex",gap:"12px",flexWrap:"wrap"}}>
    <span data-testid="sent">전송 {sent}</span><span data-testid="clicks">문서 클릭 {clicks}</span><span data-testid="parries">패링 {parries}</span>
    <button id="clear" onClick={()=>setEvents([])}>반응 만료</button>
    <button id="depart" onClick={()=>setPlayers(prev=>prev.slice(0,-1))}>마지막 참가자 나가기</button>
    {mode === "race" && <>
      <button id="warn-duel" onClick={()=>setWarning({kind:"duel"})}>1:1 공격 도착</button>
      <button id="warn-group" onClick={()=>{const now=Date.now();setWarning({kind:"group",now,warnings:[0,1].map(i=>({childId:`attack-${i}`,sourceLabel:`탐험가${i+1}`,itemName:"먹물",canParry:true,dueAt:now+2300}))});}}>그룹 공격 2건</button>
      <button id="tools" onClick={()=>setTools(value=>!value)}>검색·링크 도구</button>
    </>}
  </div>;
  if(mode === "race") return <div className={`wr-page wr65-field wr-race ${viewer === "group" || warning?.kind === "group" ? "group-items-jungle" : "duel-v4"}`}><div className="wr-race-shell" style={{maxWidth:1200,margin:"auto"}}>
    <div className="wr-race-hud" style={{position:"sticky",top:0,zIndex:30}}>
      <div style={{display:"flex",alignItems:"center",gap:20,padding:16,flexWrap:"wrap"}}><strong>WR · 아이템전</strong><span>영국 의회 → 대한민국</span><strong>03:24</strong><button id="item" onClick={()=>setClicks(value=>value+1)}>아이템</button></div>
      <div className="item-race-utility"><ExplorationHintPanelView titles={["나라 목록","대한민국 제16대 대통령 선거","지미 카터"]} unread={3} loaded nextSeconds={42}/>{dock}</div>
    </div>
    <article style={{padding:"clamp(16px,5vw,60px)",background:"white"}}><h1>영국 의회</h1>
      {tools && <>
        <ItemToolPanel kind="search" title="문서 검색" draft>
          <form onSubmit={event=>event.preventDefault()}><label>문서 검색어<input defaultValue="대한민국"/></label><button>검색</button></form>
        </ItemToolPanel>
        <ItemToolPanel kind="link_index" title="링크만 보기">
          <p>현재 문서에 연결된 링크</p><button onClick={()=>setClicks(value=>value+1)}>대한민국</button>
        </ItemToolPanel>
      </>}
      <div className={viewer === "group" ? "gip-document" : undefined} data-s5-priority-vfx={viewer === "group" ? true : undefined}>
        <ArticleViewer currentTitle="영국 의회" currentDocumentHtml={article} links={["대한민국"]} isLoading={false}
          showTargetBrief={false} onLinkClick={()=>setClicks(value=>value+1)}/>
      </div>
    </article>{controls}
    {warning?.kind === "duel" && <footer className="duel-v4-dock" data-item-race-dock aria-label="아이템 대응">
      <div className="duel-v4-warning" role="status"><div><span>상대 · 먹물 공격</span><div className="duel-v4-reaction"><progress max={2400} value={1300}/><span>1.3초</span></div></div>
        <button className="duel-v4-parry" onClick={()=>{setParries(value=>value+1);setWarning(null);}}>패링</button>
      </div>
    </footer>}
    {warning?.kind === "group" && <div className="group-item-alerts" data-item-race-dock>
      <AttackWarning warnings={warning.warnings} now={warning.now} windowMs={2400} onParry={attack=>{
        setParries(value=>value+1);
        setWarning(previous=>{const remaining=previous.warnings.filter(row=>row.childId!==attack.childId);return remaining.length?{...previous,warnings:remaining}:null;});
      }}/>
    </div>}
  </div><ScrollToTopButton race/></div>;
  return <main className="wr-page wr-lobby"><div className="wr-shell" style={{maxWidth:1300}}>
    <header style={{padding:"20px 28px",background:"#705138",color:"#fff4d9",fontWeight:800}}>WIKI RACE · JUNGLE EXPEDITION</header>
    <section className={`wr-room wr-room--${mode}`}>
      <header className="wr-lobby-head"><div className="wr-lobby-titles"><small>탐험가 집결 캠프</small><h1>{mode==="duel"?"1:1 아이템전":"그룹 아이템전 대기실"}</h1></div><span>방 코드 DEMO</span></header>
      {mode==="duel" ? <ItemRoomRoster mode="duel" players={players} user={user} maxPlayers={2} emotes={dock}/> : <>
        <div className="s5-lobby-emotes">{dock}</div>
        <div className="wr-group-layout"><div className="wr-group-main s5-lobby-candidates"><section className="wr-course">
          <div className="wr-course-head"><h2 className="wr-section-label">출발·목표 문서 후보</h2></div>
          <p>경기를 시작할 때 제출한 후보에서 서로 다른 출발·목표 문서를 추첨합니다.</p>
          <div className="wr-target-search"><label className="wr-search-field"><input placeholder="위키백과 문서 검색" aria-label="문서 검색" /></label><button className="wr-btn">검색</button></div>
          <p>예: 세종대왕 · 반도체 · 르네상스</p>
          <div className="s5-lobby-ready"><p>내 문서 후보를 제출해 주세요</p><button className="wr-btn wr-btn--primary" onClick={()=>setClicks(v=>v+1)}>준비</button></div>
        </section></div><aside aria-label="탐험대"><ItemRoomRoster mode="group" players={players} user={user} maxPlayers={8}/></aside></div>
      </>}
      <footer className="wr-lobby-actions">참가자 준비 대기 · {players.filter(p=>p.ready).length} / {players.length}</footer>
    </section>{controls}
  </div></main>;
}
createRoot(document.getElementById("root")).render(<App/>);
