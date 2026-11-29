import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./KionEmotes.css";

/** Shared sticker renderer. If a WebP is missing, never show a broken image. */
export function KionEmoteSticker({ preset, size = 36, className = "" }) {
  const source = preset?.image || "";
  const [failedSource, setFailedSource] = useState(null);
  return (
    <span className={"wr-kion-sticker " + className} style={{ "--wr-kion-size": size + "px" }}>
      {source && failedSource !== source
        ? <img src={source} alt="" draggable="false" loading="lazy" decoding="async" onError={() => setFailedSource(source)} />
        : <span className="wr-kion-sticker__fallback" aria-hidden="true">{preset?.emoji || "✨"}</span>}
    </span>
  );
}

/** Short-lived player reaction; text remains readable with images disabled. */
export function KionEmoteBubble({ preset, stale = false, className = "" }) {
  if (!preset) return null;
  return (
    <span className={"wr-kion-bubble " + className + (stale ? " is-stale" : "")} aria-label={"감정표현: " + preset.label}>
      <KionEmoteSticker preset={preset} size={30} />
      <span className="wr-kion-bubble__label">{preset.label}</span>
    </span>
  );
}

/** Accessible standalone picker for future lobby, race and result contexts. */
export function KionEmotePicker({ presets, onSend, disabled = false, label = "감정표현", portal = false, reservedBottom = 0, reservedRight = 0 }) {
  const [open, setOpen] = useState(false);
  const [direction, setDirection] = useState("above");
  const [position, setPosition] = useState(null);
  const root = useRef(null);
  const trigger = useRef(null);
  const panel = useRef(null);
  const panelId = useId();

  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);

  useLayoutEffect(() => {
    if (!open || disabled || !portal) return undefined;
    const hud = trigger.current?.closest(".s5-kion-floating") ? document.querySelector(".wr-race-hud") : null;
    const place = () => {
      if (!trigger.current || !panel.current) return;
      const rect = trigger.current.getBoundingClientRect();
      const width = document.documentElement.clientWidth;
      const height = window.innerHeight;
      if (rect.bottom < 0 || rect.top > height) { setOpen(false); return; }
      const margin = 12;
      const gap = 8;
      // On short race viewports, scroll the picker rather than cover item/parry controls.
      const hudBottom = hud?.getBoundingClientRect().bottom ?? 0;
      const safeTop = Math.max(margin, hudBottom ? hudBottom + gap : margin);
      const safeBottom = height - Math.max(margin, reservedBottom + margin);
      const safeRight = width - Math.max(margin, reservedRight);
      const aboveBottom = Math.min(rect.top - gap, safeBottom);
      const belowTop = Math.max(safeTop, rect.bottom + gap);
      const above = Math.max(0, aboveBottom - safeTop);
      const below = Math.max(0, safeBottom - belowTop);
      const nextDirection = below >= 410 || below >= above ? "below" : "above";
      const maxHeight = Math.min(440, nextDirection === "below" ? below : above);
      const panelWidth = Math.min(352, Math.max(0, safeRight - margin));
      // Padding and the close button still occupy space at max-height: 0.
      // Dismiss until there is a usable strip instead of covering combat UI.
      if (maxHeight < 64 || panelWidth < 112) { setOpen(false); return; }
      const panelHeight = Math.min(panel.current.scrollHeight + 2, maxHeight);
      const next = {
        width: panelWidth,
        maxHeight,
        left: Math.max(margin, Math.min(rect.right - panelWidth, safeRight - panelWidth)),
        top: nextDirection === "below" ? belowTop : Math.max(safeTop, aboveBottom - panelHeight),
      };
      setDirection(nextDirection);
      setPosition(previous => previous && Object.keys(next).every(key => previous[key] === next[key]) ? previous : next);
    };
    place();
    const observer = new ResizeObserver(place);
    if (panel.current) observer.observe(panel.current);
    if (hud) observer.observe(hud);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, disabled, portal, reservedBottom, reservedRight]);

  useEffect(() => {
    if (!open) return undefined;
    const onOutside = (event) => {
      if (!root.current?.contains(event.target) && !panel.current?.contains(event.target)) setOpen(false);
    };
    const onEscape = (event) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", onOutside);
    document.addEventListener("keydown", onEscape);
    return () => {
      document.removeEventListener("pointerdown", onOutside);
      document.removeEventListener("keydown", onEscape);
    };
  }, [open]);

  const toggle = () => {
    // The compact spectator dock opens above, while a lobby picker near the top
    // of the viewport must open below rather than escape the screen.
    const top = trigger.current?.getBoundingClientRect().top ?? 0;
    setDirection(top < Math.min(window.innerHeight * 0.55, 420) ? "below" : "above");
    setPosition(null);
    setOpen((wasOpen) => !wasOpen);
  };

  const selected = (preset) => {
    setOpen(false);
    onSend?.(preset.id);
    trigger.current?.focus();
  };

  const picker = open && !disabled && (
    <div ref={panel} id={panelId} role="group" aria-label="키온 감정표현 선택" data-position={direction}
      className={"wr-kion-picker__panel" + (portal ? " wr-kion-picker__panel--floating" : "")}
      style={portal ? { ...position, visibility: position ? "visible" : "hidden" } : undefined}>
      {portal && <div className="wr-kion-picker__heading"><strong>키온 감정표현</strong>
        <button type="button" aria-label="감정표현 선택 닫기" onClick={() => { setOpen(false); trigger.current?.focus(); }}>×</button>
      </div>}
      <div className="wr-kion-picker__grid">
        {(presets || []).map((preset) => (
          <button type="button" key={preset.id} className="wr-kion-picker__option"
            aria-label={"감정표현 보내기: " + preset.label} onClick={() => selected(preset)}>
            <KionEmoteSticker preset={preset} size={portal ? 64 : 48} />
            <span>{preset.label}</span>
          </button>
        ))}
      </div>
    </div>
  );

  return (
    <div className="wr-kion-picker" ref={root}>
      <button type="button" ref={trigger} className="wr-kion-picker__trigger" disabled={disabled}
        aria-haspopup="true" aria-expanded={open} aria-controls={open ? panelId : undefined}
        onClick={toggle}>
        🙂 {label} <span aria-hidden="true">{open ? "▾" : "▴"}</span>
      </button>
      {portal && picker ? createPortal(picker, document.body) : picker}
    </div>
  );
}
