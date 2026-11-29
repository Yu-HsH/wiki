import React from "react";
import "./explorationHintPanel.css";

export default function ExplorationHintPanelView({ titles = [], unread = 0, message, loaded = false, nextSeconds = null, onOpenChange, onRetry }) {
  const delay = nextSeconds === null ? null : nextSeconds > 0
    ? `${String(Math.floor(nextSeconds / 60)).padStart(2, "0")}:${String(nextSeconds % 60).padStart(2, "0")}`
    : "곧 공개";
  return <aside className="wr-exploration-hints" aria-label="탐험 힌트">
    <details onToggle={event => onOpenChange?.(event.currentTarget.open)}>
      <summary>
        <span className="wr-exploration-hints__icon" aria-hidden="true">✦</span>
        <span className="wr-exploration-hints__title">탐험 힌트</span>
        <span className="wr-exploration-hints__count" aria-live="polite" aria-atomic="true">{unread > 0
          ? <strong className="wr-exploration-hints__new">새 힌트 {unread}개</strong>
          : titles.length > 0 && `${titles.length}개`}</span>
        {delay && <span className="wr-exploration-hints__next">{titles.length ? "다음 힌트" : "첫 힌트"} <strong>{delay}</strong></span>}
        <span className="wr-exploration-hints__chevron" aria-hidden="true">⌄</span>
      </summary>
      <div className="wr-exploration-hints__body">
        {message && <p role="status">{message} <button type="button" className="wr-race-btn" onClick={onRetry}>다시 확인</button></p>}
        {titles.length > 0 ? <>
          <p className="wr-exploration-hints__intro">목표로 이어지는 문서</p>
          <ul>{titles.map((title, index) => <li key={title}><span aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>{title}</li>)}</ul>
        </> : !message && <p role="status">{loaded
          ? "경기 시작 5분 뒤부터 목표 문서로 이어지는 문서명이 공개돼요."
          : "탐험 힌트를 확인하는 중이에요."}</p>}
      </div>
    </details>
  </aside>;
}
