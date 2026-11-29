import React, { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { finalIconUrl } from "../../group-items-jungle/finalAssetEvents.js";
import useItemRaceBottomInset from "./useItemRaceBottomInset.js";
import "./itemToolPanel.css";

// Search and the link index can be active together. Their launchers stay
// available, but opening either tool replaces the other floating panel.
let activePanel = null;
const subscribers = new Set();
const subscribe = listener => { subscribers.add(listener); return () => subscribers.delete(listener); };
const snapshot = () => activePanel;
function openPanel(id) {
  if (activePanel === id) return;
  activePanel = id;
  for (const notify of subscribers) notify();
}

export default function ItemToolPanel({ kind, title, subtitle, expiresAt, now, draft = false, children }) {
  const id = useId();
  const anchor = useRef(null);
  const panel = useRef(null);
  const launcher = useRef(null);
  const bottomInset = useItemRaceBottomInset(anchor);
  const [placement, setPlacement] = useState(null);
  const isOpen = useSyncExternalStore(subscribe, snapshot, () => null) === id;
  const deadline = typeof expiresAt === "number" ? expiresAt : Date.parse(expiresAt);
  const seconds = Number.isFinite(deadline) && Number.isFinite(now) ? Math.max(0, Math.ceil((deadline - now) / 1000)) : null;
  const duration = draft ? "첫 검색 전" : seconds === null ? "사용 중" : `${seconds}초 남음`;
  const titleId = `${id}-title`;
  const panelId = `${id}-panel`;
  const close = () => { openPanel(null); launcher.current?.focus({ preventScroll:true }); };

  useEffect(() => {
    openPanel(id);
    return () => { if (activePanel === id) openPanel(null); };
  }, [id]);

  useLayoutEffect(() => {
    if (!isOpen) return;
    const header = anchor.current?.closest(".wr-race-shell, .wr-race")?.querySelector(".wr-race-hud");
    const viewport = window.visualViewport;
    const measure = () => {
      const x = viewport?.offsetLeft ?? 0;
      const y = viewport?.offsetTop ?? 0;
      const width = viewport?.width ?? window.innerWidth;
      const height = viewport?.height ?? window.innerHeight;
      const bottom = y + height;
      const combatTop = bottomInset > 0 ? window.innerHeight - bottomInset : Infinity;
      const usableBottom = Math.max(y + 12, Math.min(bottom - 76, combatTop - 12));
      const preferredHeight = Math.min(260, Math.max(0, usableBottom - y - 12));
      const top = Math.max(y + 12, Math.min(header?.getBoundingClientRect().bottom + 12 || y + 12,
        usableBottom - preferredHeight));
      const next = { top, right:Math.max(12, window.innerWidth - x - width + 12),
        width:Math.min(448, width - 24), maxHeight:Math.max(0, usableBottom - top) };
      setPlacement(previous => previous && Object.keys(next).every(key => previous[key] === next[key]) ? previous : next);
    };
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    if (header) observer?.observe(header);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, { passive:true, capture:true });
    viewport?.addEventListener("resize", measure);
    viewport?.addEventListener("scroll", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
      viewport?.removeEventListener("resize", measure);
      viewport?.removeEventListener("scroll", measure);
    };
  }, [isOpen, bottomInset]);

  useEffect(() => {
    if (!isOpen) return;
    const node = panel.current;
    (node?.querySelector("input:not(:disabled)") ?? node)?.focus({ preventScroll:true });
    const onKey = event => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [isOpen]);

  return <>
    <span ref={anchor} hidden />
    {createPortal(<>
      <button ref={launcher} type="button" className="item-tool-launcher" data-tool-kind={kind}
        style={{ "--item-race-bottom-inset": `${bottomInset}px` }}
        aria-haspopup="dialog" aria-expanded={isOpen} aria-controls={isOpen ? panelId : undefined}
        aria-label={`${title} ${isOpen ? "닫기" : "열기"} · ${duration}`}
        onClick={() => isOpen ? close() : openPanel(id)}>
        <img src={finalIconUrl(kind)} alt="" width="30" height="30" draggable={false}/>
        <span className="item-tool-launcher-text">{title}<small>{duration}</small></span>
        <span className="item-tool-launcher-short" aria-hidden="true">{kind === "search" ? "검색" : "링크"}</span>
        <span className="item-tool-launcher-toggle" aria-hidden="true">{isOpen ? "−" : "열기"}</span>
      </button>
      {isOpen && <section ref={panel} id={panelId} className="item-tool-panel" data-tool-kind={kind}
        role="dialog" aria-labelledby={titleId} tabIndex={-1} style={placement}>
        <header className="item-tool-panel-head">
          <img src={finalIconUrl(kind)} alt="" width="42" height="42" draggable={false}/>
          <div><h2 id={titleId}>{title}</h2><p>{subtitle ?? "본문을 읽는 중에도 이 창에서 사용할 수 있어요."}</p></div>
          <button type="button" className="item-tool-close" onClick={close} aria-label={`${title} 닫기`}>×</button>
        </header>
        <div className="item-tool-panel-status"><span>탐험 도구</span><strong>{duration}</strong></div>
        <div className="item-tool-panel-content">{children}</div>
        <p className="item-tool-panel-foot">닫아도 왼쪽 아래 버튼으로 다시 열 수 있어요.</p>
      </section>}
    </>, document.body)}
  </>;
}
