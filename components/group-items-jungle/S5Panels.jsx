import React, { useEffect, useRef, useState } from 'react';
import {Phase2Rewards} from './Phase2Panels.jsx';
import './phase2.css';
import { itemName, tierLabel } from './s5UiContract.js';
import ItemToolPanel from '../wiki-race/race/ItemToolPanel.jsx';

function SearchForm({ search, now, disabled, onSearch, missed }) {
  const [query,setQuery] = useState('');
  const source = useRef(null);
  const activeResult = useRef(0);
  const result = search.lastResult;
  useEffect(() => { activeResult.current=0; }, [search.windowId, result?.query]);
  function stepResult(direction) {
    const marks=source.current?.closest('.wr-race-shell')?.querySelectorAll('mark.game-search-highlight');
    if (!marks?.length) return;
    activeResult.current=(activeResult.current+direction+marks.length)%marks.length;
    marks[activeResult.current].scrollIntoView({block:'center'});
  }
  return <><span ref={source} hidden/><ItemToolPanel kind="search" title="문서 검색" expiresAt={search.expiresAt} now={now} draft={search.draft}
    subtitle="현재 문서에서 검색어를 찾아 강조해요.">
    <form onSubmit={event => {
      event.preventDefault();
      if (!disabled && search.remainingSuccesses && query.trim()) onSearch('search_execute',{ windowId:search.windowId,query:query.trim() });
    }}>
      <label>문서 내 검색어 <input value={query} onChange={event => setQuery(event.target.value)} maxLength={4096} disabled={disabled}/></label>
      <button type="submit" disabled={disabled || !query.trim() || !search.remainingSuccesses}>찾기</button>
    </form>
    <p>{typeof search.draft==='boolean'?'검색':'성공 검색'} {search.remainingSuccesses}회 남음{search.draft?' · 첫 검색 시 아이템 소모, 15초 시작':''}</p>
    {missed && <p role="status">최근 검색 결과가 없어요.</p>}
    {result && <p role="status">{result.count === null ? '결과 확인 대기 중' : `“${result.query}” ${result.count}개 발견`}</p>}
    {result?.count > 1 && <div className="item-tool-result-nav">
      <button type="button" onClick={() => stepResult(-1)}>이전 결과</button>
      <button type="button" onClick={() => stepResult(1)}>다음 결과</button>
    </div>}
  </ItemToolPanel></>;
}

export function LinkList({ index, now, disabled, onLink, censoredPages }) {
  const [filter,setFilter] = useState('');
  const query = filter.trim().toLocaleLowerCase('ko');
  const links = index.entries.filter(link => link.title.toLocaleLowerCase('ko').includes(query));
  const groups=Map.groupBy(links,link=>index.tier==='enhanced' ? link.section : null);
  return <ItemToolPanel kind="link_index" title="링크만 보기" expiresAt={index.expiresAt} now={now}
    subtitle={`현재 문서의 링크 ${index.entries.length}개 · 눌러서 이동해요.`}>
    <label>링크 필터 <input value={filter} onChange={event => setFilter(event.target.value)}/></label>
    <div className="item-tool-links">
    {[...groups].map(([section,entries])=><section key={section??'links'}>
    {section && <h3>{section}</h3>}
    <ul>{entries.map(link => {
      const blocked = censoredPages?.has(link.pageId) ?? link.blocked;
      return <li key={link.pageId}><button type="button" disabled={disabled || blocked} onClick={() => onLink(link.title)}>
        <span>{link.title}</span><small>{blocked ? '검열 중' : '이동 →'}</small>
      </button></li>;
    })}</ul></section>)}
    {links.length === 0 && <p>표시할 링크가 없어요.</p>}
    </div>
  </ItemToolPanel>;
}

export default function S5Panels({ state, now, slots, inventory=[], lastReceipt, inputsDisabled, movementDisabled, onAct, onLink, censoredPages }) {
  if (!state || !Number.isFinite(now)) return null;
  const search = state.search?.expiresAt > now ? state.search : null;
  const linkIndex = state.linkIndex?.expiresAt > now ? state.linkIndex : null;
  const modifiers = state.modifiers.filter(effect => effect.startsAt <= now && (effect.expiresAt===null || now < effect.expiresAt));
  const failure = ['ENHANCEMENT_CHANCE_FAILED','WEAKENING_CHANCE_FAILED'].includes(lastReceipt?.code);
  const rewards = state.phase2Policy ? state.jokerOffers.some(offer => offer.candidates.some(candidate => Date.parse(candidate.expiresAt)>now)) : state.jokerOffers.length>0;
  if (!search && !linkIndex && !modifiers.length && !state.rouletteSupplyWeakened && !failure && !rewards) return null;
  return <>
    {search && <SearchForm key={search.windowId} search={search} now={now} disabled={inputsDisabled} onSearch={onAct}
      missed={lastReceipt?.code === 'SEARCH_NOT_FOUND'}/>}
    {linkIndex && <LinkList key={linkIndex.windowId} index={linkIndex} now={now} disabled={movementDisabled} onLink={onLink}
      censoredPages={censoredPages}/>}
    {(modifiers.length > 0 || state.rouletteSupplyWeakened || failure || rewards) && <aside className="s5-panels" aria-label="아이템 효과 및 보상">
    {(modifiers.length > 0 || state.rouletteSupplyWeakened) && <p aria-label="보유 효과">
      {modifiers.map(effect => `${itemName(effect.kind)} ${effect.remainingCharges}회${effect.pendingCharges ? ` (대기 ${effect.pendingCharges})` : ''}`).join(' · ')}
      {modifiers.length > 0 && state.rouletteSupplyWeakened ? ' · ' : ''}
      {state.rouletteSupplyWeakened ? '다음 실제 보급 약화' : ''}
    </p>}
    {failure &&
      <p role="status">아이템 사용에 실패했어요.</p>}
    {state.phase2Policy && <Phase2Rewards state={state} now={now} inventory={inventory} disabled={inputsDisabled} onAct={onAct}/>}
    {!state.phase2Policy && state.jokerOffers.length > 0 && <details>
      <summary>받을 수 있는 아이템 · {state.jokerOffers.length}건</summary>
      {slots === 0 && <p>가방이 가득 찼어요. 빈 칸을 만든 뒤 받을 수 있어요.</p>}
      {state.jokerOffers.map(offer => <div key={offer.offerId} role="group" aria-label="아이템 받기">
        {offer.candidates.length > 1 && slots >= offer.candidates.length && <button type="button" disabled={inputsDisabled}
          onClick={() => onAct('joker_claim',{ offerId:offer.offerId,candidateIds:offer.candidates.map(item => item.candidateId) })}>
          모두 받기
        </button>}
        {offer.candidates.map(item => <button key={item.candidateId} type="button" disabled={inputsDisabled || slots === 0}
          onClick={() => onAct('joker_claim',{ offerId:offer.offerId,candidateIds:[item.candidateId] })}>
          {[tierLabel(item.tier),itemName(item.itemId)].filter(Boolean).join(' ')} 받기
        </button>)}
      </div>)}
    </details>}
    </aside>}
  </>;
}
