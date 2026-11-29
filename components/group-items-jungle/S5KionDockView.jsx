import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { KionEmotePicker, KionEmoteSticker } from "../KionEmotes.jsx";
import { getKionEmote, KION_EMOTE_PRESETS } from "../../utils/kionEmoteCatalog.js";
import useKionDockPlacement from "./useKionDockPlacement.js";
import "./s5KionDock.css";

/** Slots belong to the room's participant keys, never the public profile IDs. */
function useLobbySlots(host, lobby) {
  const [slots, setSlots] = useState(() => new Map());
  useEffect(() => {
    if (!lobby) return undefined;
    const room = host.current?.closest(".wr-room");
    if (!room) return undefined;
    const collect = () => {
      const next = new Map(Array.from(room.querySelectorAll("[data-item-kion-owner]"), node => [node.dataset.itemKionOwner, node]));
      setSlots(previous => previous.size === next.size && [...next].every(([id, node]) => previous.get(id) === node) ? previous : next);
    };
    collect();
    // Seats can join/leave without remounting the emote subscription.
    const observer = new MutationObserver(collect);
    observer.observe(room, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [host, lobby]);
  return slots;
}

function Reaction({ event, name, lobby = false }) {
  const preset = getKionEmote(event.emoteId);
  if (!preset) return null;
  return <span className={"s5-kion-reaction" + (lobby ? " s5-kion-reaction--lobby" : "")}
    aria-label={`${name}의 감정표현: ${preset.label}`}>
    {!lobby && <span className="s5-kion-reaction__sender" title={name}>{name}</span>}
    <KionEmoteSticker preset={preset} size={112} />
    <span className="s5-kion-reaction__label">{preset.label}</span>
  </span>;
}

/** Shared item-mode presentation; opening the picker never resizes the HUD. */
export default function S5KionDockView({
  lobby = false, spectator = false, label = "키온 감정표현", visible = [], namesByUserId = new Map(),
  connected = false, sending = false, cooldownRemaining = false, feedback = "", hidden = false,
  onToggleHidden = () => {}, onSend = () => {},
}) {
  const host = useRef(null);
  const floating = useRef(null);
  const slots = useLobbySlots(host, lobby);
  const { bottomInset, rightInset, pickerBottomInset, navigationExpanded } = useKionDockPlacement(host, floating, !lobby);
  const nameFor = event => namesByUserId.get(event.userId) || "탐험가";
  const active = hidden ? [] : visible;
  const controls = <div className="s5-kion-controls">
    <button type="button" className="s5-kion-mute" aria-label={hidden ? "참가자 키온 표시하기" : "참가자 키온 숨기기"}
      aria-pressed={hidden} onClick={onToggleHidden}>{hidden ? "키온 표시" : "숨기기"}</button>
    <KionEmotePicker presets={KION_EMOTE_PRESETS} onSend={onSend} portal reservedBottom={pickerBottomInset} reservedRight={lobby ? 0 : rightInset}
      disabled={!connected || sending || cooldownRemaining || (!lobby && navigationExpanded)} label={cooldownRemaining ? "잠시 후 보내기" : "키온 보내기"} />
  </div>;

  return <div ref={host} className={"s5-kion-dock " + (lobby ? "s5-kion-dock--lobby" : "s5-kion-dock--race") + (spectator ? " s5-kion-dock--spectator" : "")}>
    {lobby ? <>
      <section className="s5-kion-lobby-controls" aria-label={label}>
        <span className="s5-kion-lobby-copy">키온은 보낸 탐험가 옆에 표시돼요</span>
        {controls}
        {feedback && <span className="s5-kion-feedback" role="status">{feedback}</span>}
      </section>
      {active.map(event => slots.get(String(event.userId)) && createPortal(
        <Reaction key={event.id} event={event} name={nameFor(event)} lobby />, slots.get(String(event.userId)), event.id,
      ))}
    </> : createPortal(<section ref={floating} className={"s5-kion-floating" + (navigationExpanded ? " is-navigation-open" : "")} aria-label={label}
      style={{ "--s5-kion-reserved-bottom": `${bottomInset}px`, "--s5-kion-right-inset": `${rightInset}px` }}>
      <div className="s5-kion-live-reactions" aria-label="참가자 감정표현" aria-live="off">
        {active.slice(0, 3).map(event => <Reaction key={event.id} event={event} name={nameFor(event)} />)}
      </div>
      {controls}
      {feedback && <span className="s5-kion-feedback" role="status">{feedback}</span>}
    </section>, document.body)}
  </div>;
}
