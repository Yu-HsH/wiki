import React, { useEffect, useRef, useState } from "react";
import { CountdownJournal } from "../../CountdownOverlay.jsx";
import { useDisplayNow } from "../../group-items-playtest/useDisplayNow.js";
import { audioManager } from "../../../services/audioManager.js";
import { GROUP_PICK_CATCHUP_MS, GROUP_START_SOUND_MAX_AGE_MS } from "../../../utils/groupStartPresentation.js";
import useDocumentVisible from "../../../hooks/useDocumentVisible.js";

const introMs = GROUP_PICK_CATCHUP_MS;
const countdownMs = 3000;

export default function ScheduledItemCountdown({ roomId, startsAt, serverObservedAt, clockAnchor, startTitle, targetTitle, onBoundary, intro, groupStart = false }) {
  const deadline = Date.parse(startsAt);
  const countKey = `item-count:${roomId}:${startsAt}`;
  const [passedDeadline, setPassedDeadline] = useState(() => {
    try { return sessionStorage.getItem(countKey) === "0"; } catch { return false; }
  });
  const now = useDisplayNow(clockAnchor?.server ?? Date.parse(serverObservedAt), true, clockAnchor?.local);
  const remaining = deadline - now;
  const seconds = Math.ceil(remaining / 1000);
  const reached = passedDeadline || seconds <= 0;
  const visible = useDocumentVisible();
  const [introStarted, setIntroStarted] = useState(false);
  const canStartIntro = Boolean(intro && !reached && remaining >= countdownMs + introMs);
  useEffect(() => {
    if (!visible) setIntroStarted(false);
    else if (canStartIntro) setIntroStarted(true);
  }, [visible, canStartIntro]);
  const inIntro = Boolean(visible && !reached && introStarted && intro && remaining > countdownMs);
  const tick = !reached && seconds >= 1 && seconds <= 3 ? seconds : null;
  const callback = useRef(onBoundary);
  callback.current = onBoundary;

  useEffect(() => {
    // Accessibility reduced-motion must not silence audio cues.
    if (tick === null || !visible) return;
    const controller = new AbortController();
    queueMicrotask(() => {
      if (controller.signal.aborted) return;
      void audioManager.play("tick", { key: `${countKey}:${tick}`, maxAge: GROUP_START_SOUND_MAX_AGE_MS,
        signal: controller.signal, waitForUnlock:groupStart });
    });
    return () => controller.abort();
  }, [countKey, tick, groupStart, visible]);

  useEffect(() => {
    if (!reached) return;
    setPassedDeadline(true);
    try { sessionStorage.setItem(countKey, "0"); } catch { /* The mounted countdown still remembers the boundary. */ }
    callback.current();
    const interval = setInterval(() => callback.current(), 500);
    return () => clearInterval(interval);
  }, [reached, countKey]);

  if (groupStart && !visible) return null;

  return <div className="countdown-overlay wr-page wr-start-overlay item-race-countdown" aria-live="assertive" aria-atomic="true"
    data-server-start-at={deadline} data-countdown-stage={inIntro ? "intro" : reached ? "handoff" : tick ? "countdown" : "waiting"}>
    {inIntro ? <div className="item-race-intro">{intro}</div> : <CountdownJournal
      value={reached ? "1" : tick ?? "출발 준비"}
      // Group course was already revealed in its own cinematic; do not repeat cards above 3-2-1.
      startTitle={groupStart ? undefined : startTitle} targetTitle={groupStart ? undefined : targetTitle}
      sequence arrival={reached} />}
  </div>;
}
