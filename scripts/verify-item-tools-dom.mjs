import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';

// Optional review runtime: npm install --prefix .temp/dom-review --no-save jsdom@26.1.0
// WIKI_REVIEW_DOM_MODULE="$PWD/.temp/dom-review/node_modules/jsdom/lib/api.js" node scripts/verify-item-tools-dom.mjs
// This checks actual React/DOM behavior; it is not a browser layout or network test.
const { JSDOM, VirtualConsole } = await import(process.env.WIKI_REVIEW_DOM_MODULE ?? 'jsdom');
const output = await build({
  stdin:{ resolveDir:process.cwd(), sourcefile:'item-tools-dom-review.jsx', loader:'jsx', contents:`
    import React, { act } from 'react';
    import { createRoot } from 'react-dom/client';
    import S5Panels from './components/group-items-jungle/S5Panels.jsx';
    import ItemToolPanel from './components/wiki-race/race/ItemToolPanel.jsx';
    import { activeV4Search } from './services/duelV4Presentation.js';
    import S5WikiViewer from './components/group-items-jungle/S5WikiViewer.jsx';
    import ScheduledItemCountdown from './components/wiki-race/race/ScheduledItemCountdown.jsx';
    import ItemRaceStart from './components/wiki-race/race/ItemRaceStart.jsx';
    const root=createRoot(document.getElementById('root'));
    const calls=[];
    const render=node=>act(async()=>root.render(node));
    window.review={
      calls,
      // Mirror the route-derived display values while exercising the real selector and UI components.
      duelSearch:({state,now,current,searchDocument})=>{
        const search = activeV4Search(state?.search, now);
        const searchReady = search && searchDocument?.windowId === search.id && searchDocument.snapshotId === current?.snapshotId;
        const searchResult = searchReady ? search.lastResult : null;
        const highlightedQuery = searchResult?.count > 0 ? searchResult.query : "";
        return render(<div className="wr-race"><div className="wr-race-shell"><header className="wr-race-hud">경기 정보</header>
          {search && <ItemToolPanel key={search.id} kind="search" title="문서 검색" expiresAt={search.expiresAt} now={now} draft={search.draft}>
            <input value="목표" readOnly/>{searchResult && <p>결과 {searchResult.count}</p>}
          </ItemToolPanel>}
          <S5WikiViewer currentTitle="출발" currentDocumentHtml="<p>목표 첫 번째</p><p>목표 두 번째</p>" links={[]} isLoading={false}
            authorizedSearchQuery={highlightedQuery} onLinkClick={()=>{}} showTargetBrief={false}/>
        </div></div>);
      },
      panels:({state,now,disabled=false,html='<p>목표 첫 번째</p><p>목표 두 번째</p><p>목표 세 번째</p>'})=>render(
        <div className="wr-race"><div className="wr-race-shell">
          <header className="wr-race-hud">경기 정보</header>
          <S5Panels state={state} now={now} slots={0} inputsDisabled={disabled} movementDisabled={disabled}
            onAct={(...args)=>calls.push(args)} onLink={title=>calls.push(['link',title])}/>
          <S5WikiViewer currentTitle="출발 문서" currentDocumentHtml={html} links={[]} isLoading={false}
            authorizedSearchQuery={state.search?.expiresAt>now && state.search?.lastResult?.count>0 ? state.search.lastResult.query : null}
            onLinkClick={()=>{}} showTargetBrief={false}/>
        </div></div>),
      scheduled:props=>render(<ScheduledItemCountdown {...props} onBoundary={()=>calls.push(['boundary'])}/>),
      start:props=>render(<ItemRaceStart {...props}/>),
      click:node=>act(async()=>node.click()),
      escape:()=>act(async()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))),
      input:(node,value)=>act(async()=>{
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(node,value);
        node.dispatchEvent(new Event('input',{bubbles:true}));
      }),
      submit:node=>act(async()=>node.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))),
      unmount:()=>act(async()=>root.unmount()),
    };
  ` },
  bundle:true, write:false, platform:'browser', format:'iife', loader:{'.css':'empty'},
  define:{ 'import.meta.env':'{}', 'process.env.NODE_ENV':'"test"' },
  plugins:[{ name:'text-only-wiki-service', setup(builder) {
    builder.onResolve({filter:/services\/wikiService(?:\.js)?$/},()=>({path:'wiki-text',namespace:'review'}));
    builder.onLoad({filter:/.*/,namespace:'review'},()=>({contents:'export const normalizeTitle = value => String(value ?? "").replaceAll("_", " ").trim(); export const normalizeRequestedTitle = normalizeTitle;',loader:'js'}));
  }}],
});
const errors=[];
const virtualConsole=new VirtualConsole();
virtualConsole.on('jsdomError',error=>errors.push(error.message));
const dom=new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>',{
  url:'https://wiki-race-review.invalid/',runScripts:'dangerously',pretendToBeVisual:true,virtualConsole,
});
const {window}=dom;
window.IS_REACT_ACT_ENVIRONMENT=true;
window.MessageChannel=class {
  constructor() {
    this.port1={onmessage:null};
    this.port2={postMessage:data=>setTimeout(()=>this.port1.onmessage?.({data}),0)};
  }
};
window.matchMedia=()=>({matches:false,addEventListener(){},removeEventListener(){}});
window.ResizeObserver=class {observe(){} unobserve(){} disconnect(){}};
window.IntersectionObserver=class {observe(){} unobserve(){} disconnect(){}};
window.requestAnimationFrame=()=>1;
window.cancelAnimationFrame=()=>{};
window.scrollTo=()=>{};
window.scrolled=[];
window.HTMLElement.prototype.scrollIntoView=function(){window.scrolled.push(this);};
const css=await readFile(new URL('../components/wiki-race/race/itemToolPanel.css',import.meta.url),'utf8');
const style=window.document.createElement('style');style.textContent=css;window.document.head.append(style);
window.eval(output.outputFiles[0].text);
const review=window.review;
const document=window.document;
const select=selector=>document.querySelector(selector);
const buttons=text=>[...document.querySelectorAll('button')].filter(button=>button.textContent===text);
const reports=[];
const checked=name=>reports.push(name);
const now=Date.UTC(2026,10,29);
const base={modifiers:[],jokerOffers:[],rouletteSupplyWeakened:false,search:null,linkIndex:null};
let state={...base,search:{windowId:'search-1',expiresAt:Infinity,draft:true,remainingSuccesses:3,lastResult:null}};

try {
  const duelState={search:{id:'duel-search-1',expiresAt:new Date(now+15000).toISOString(),draft:false,remaining:2,lastResult:{query:'목표',count:2}}};
  const duelArgs={state:duelState,current:{snapshotId:'snapshot-1'},searchDocument:{windowId:'duel-search-1',snapshotId:'snapshot-1'}};
  await review.duelSearch({...duelArgs,now:now+14999});
  assert.equal(document.querySelectorAll('.item-tool-panel').length,1);
  assert.equal(document.querySelectorAll('mark.game-search-highlight').length,2);
  await review.duelSearch({...duelArgs,now:now+15000});
  assert.equal(document.querySelectorAll('.item-tool-launcher, .item-tool-panel, mark.game-search-highlight').length,0);
  await review.duelSearch({...duelArgs,now:now+30000});
  assert.equal(document.querySelectorAll('.item-tool-launcher, .item-tool-panel, mark.game-search-highlight').length,0);
  await review.duelSearch({...duelArgs,state:{search:{...duelState.search,draft:true,expiresAt:null,lastResult:null}},now:now+30000});
  assert.equal(document.querySelectorAll('.item-tool-panel').length,1);
  assert.equal(document.querySelectorAll('mark.game-search-highlight').length,0);
  checked('Duel activeV4Search plus actual tool/viewer DOM clears stale panel and highlights at the exact expiry despite an unchanged server snapshot; draft remains available.');
  await review.panels({state,now});
  assert.equal(select('.item-tool-panel h2').textContent,'문서 검색');
  assert.equal(select('.item-tool-panel').parentElement,document.body);
  assert.equal(window.getComputedStyle(select('.item-tool-panel')).position,'fixed');
  assert.equal(document.activeElement,select('.item-tool-panel input'));
  checked('Search opens in a fixed body portal with input focus.');

  await review.input(select('.item-tool-panel input'),'목표');
  await review.submit(select('.item-tool-panel form'));
  assert.deepEqual(JSON.parse(JSON.stringify(review.calls.at(-1))),['search_execute',{windowId:'search-1',query:'목표'}]);
  const requests=review.calls.length;
  await review.panels({state,now,disabled:true});
  await review.submit(select('.item-tool-panel form'));
  assert.equal(review.calls.length,requests);
  checked('Search submits its existing server operation and rejects disabled submissions.');

  state={...state,search:{...state.search,expiresAt:now+15000,draft:false,remainingSuccesses:2,lastResult:{query:'목표',count:3}}};
  await review.panels({state,now});
  const marks=[...document.querySelectorAll('mark.game-search-highlight')];
  assert.equal(marks.length,3);
  assert.equal(window.scrolled.at(-1),marks[0]);
  await review.click(buttons('다음 결과')[0]);
  assert.equal(window.scrolled.at(-1),marks[1]);
  await review.click(buttons('이전 결과')[0]);
  assert.equal(window.scrolled.at(-1),marks[0]);
  checked('Server-approved highlights and next/previous results use the actual current article.');

  await review.click(select('[aria-label="문서 검색 닫기"]'));
  assert.equal(select('.item-tool-panel'),null);
  assert.equal(document.activeElement,select('.item-tool-launcher[data-tool-kind="search"]'));
  await review.click(select('.item-tool-launcher[data-tool-kind="search"]'));
  assert.equal(select('.item-tool-panel input').value,'목표');
  await review.escape();
  assert.equal(select('.item-tool-panel'),null);
  checked('Close, reopen and Escape preserve the query and restore the launcher focus.');

  state={...state,linkIndex:{windowId:'links-1',expiresAt:now+15000,tier:'normal',entries:[
    {pageId:'1',title:'대한민국',blocked:false},{pageId:'2',title:'대한민국 국회',blocked:true},{pageId:'3',title:'일본',blocked:false},
  ]}};
  await review.panels({state,now});
  assert.equal(select('.item-tool-panel h2').textContent,'링크만 보기');
  assert.equal(document.querySelectorAll('.item-tool-panel').length,1);
  assert.equal(document.querySelectorAll('.item-tool-launcher').length,2);
  assert.equal(select('.item-tool-links li:nth-child(2) button').disabled,true);
  await review.input(select('.item-tool-panel input'),'대한민국');
  assert.equal(document.querySelectorAll('.item-tool-links li').length,2);
  await review.click(select('.item-tool-links li button'));
  assert.deepEqual(JSON.parse(JSON.stringify(review.calls.at(-1))),['link','대한민국']);
  checked('The link index opens immediately, filters entries, and keeps censored links disabled.');

  await review.click(select('.item-tool-launcher[data-tool-kind="search"]'));
  assert.equal(select('.item-tool-panel h2').textContent,'문서 검색');
  assert.equal(document.querySelectorAll('.item-tool-panel').length,1);
  await review.click(select('.item-tool-launcher[data-tool-kind="link_index"]'));
  assert.equal(select('.item-tool-panel input').value,'대한민국');
  checked('Search/link switching never stacks panels and preserves each input.');

  await review.panels({state,now:now+16000,html:'<p>새 문서</p>'});
  assert.equal(document.querySelectorAll('.item-tool-launcher, .item-tool-panel, mark.game-search-highlight').length,0);
  checked('Expired tools and stale article highlights are removed.');

  await review.scheduled({roomId:'review-room',startsAt:new Date(now+3000).toISOString(),serverObservedAt:new Date(now).toISOString(),
    startTitle:'출발 문서',targetTitle:'목표 문서'});
  assert.equal(select('.countdown-number').textContent,'3');
  await review.scheduled({roomId:'review-room',startsAt:new Date(now+3000).toISOString(),serverObservedAt:new Date(now+3100).toISOString(),
    startTitle:'출발 문서',targetTitle:'목표 문서'});
  assert.equal(select('[data-countdown-stage="handoff"] .countdown-number').textContent,'출발 준비');
  assert.ok(review.calls.some(call=>call[0]==='boundary'));
  checked('Countdown reaches an explicit server handoff on the same surface without an ellipsis screen.');

  const start={matchKey:'race-1',enteredFromLobby:true,startedAt:new Date(now).toISOString(),now:now+5000,documentReady:false,
    startTitle:'출발 문서',targetTitle:'목표 문서'};
  await review.start({...start,now:undefined});
  assert.equal(select('.item-race-go .countdown-number').textContent,'시작!');
  await review.start(start);
  assert.equal(select('.item-race-go .countdown-number').textContent,'시작!');
  assert.equal(select('.item-race-go').getAttribute('aria-busy'),'true');
  await review.start({...start,documentReady:true,now:now+6000});
  assert.equal(select('.item-race-go'),null);
  await review.start({...start,documentReady:false,now:now+7000});
  assert.equal(select('.item-race-go'),null);
  checked('A slow first document keeps the start surface; readiness removes it without a new timer or later navigation replay.');

  await review.start({...start,matchKey:'race-error',documentError:true});
  assert.equal(select('.item-race-go'),null);
  await review.start({...start,matchKey:'race-restored',enteredFromLobby:false});
  assert.equal(select('.item-race-go'),null);
  checked('Document/connection errors and restored sessions do not hide recovery behind a start overlay.');
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({passed:reports.length,checks:reports,scope:'React/JSDOM interaction only; real browser layout and live multiplayer were not exercised.'},null,2));
} finally {
  await review.unmount();
  window.close();
}
