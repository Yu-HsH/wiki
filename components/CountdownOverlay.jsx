import React, { useEffect, useRef, useState } from "react";
import StartCourse from "./StartCourse.jsx";
import useSceneSequence from "../hooks/useSceneSequence.js";
import { audioManager } from '../services/audioManager.js';
import { GROUP_COUNTDOWN_STEP_MS, GROUP_START_SOUND_MAX_AGE_MS } from "../utils/groupStartPresentation.js";

const STEPS = [3, 2, 1, "시작!"];
const LEGACY_STEP_MS = 700;
const HANDOFF_MS = 500;
// Only server-gated group starts use the unified cadence. Preserve other CountdownOverlay callers.
export const GROUP_COUNTDOWN_MS = 3 * GROUP_COUNTDOWN_STEP_MS;

export function CountdownJournal({ value, startTitle, targetTitle, sequence = false, arrival = false }) {
  return <div className={`countdown-journal${startTitle && targetTitle ? " has-course" : ""}${sequence ? " is-start-sequence" : ""}`}>
    {!arrival && <span className="wr-start-kicker">탐험 출발 준비</span>}
    {(startTitle || targetTitle) && <StartCourse startTitle={startTitle} targetTitle={targetTitle} />}
    <div className="countdown-number" key={value}>{value}</div>
    {!arrival && <span className="countdown-note">본문 링크를 따라 목표 문서로</span>}
  </div>;
}

export default function CountdownOverlay({ onComplete, startTitle, targetTitle, sceneKey = null, mode = "", motionEligible = true, awaitServer = false }) {
  const sequence = useSceneSequence(sceneKey && `scene:start:${mode}:${sceneKey}`, { eligible: motionEligible, confirmed: Boolean(startTitle && targetTitle) });
  const [stepIndex, setStepIndex] = useState(0);
  const onCompleteRef = useRef(onComplete);
  // Reduced-motion governs animation only; audio follows the independent sound settings.
  const freshSound = useRef(motionEligible && !document.hidden);
  useEffect(() => {
    const stop = () => { freshSound.current = false; audioManager.stopEffects(); };
    const hidden = () => { if (document.hidden) stop(); };
    document.addEventListener('visibilitychange', hidden);
    return () => document.removeEventListener('visibilitychange', hidden);
  }, []);
  useEffect(() => {
    if (!sceneKey || !freshSound.current || stepIndex >= (awaitServer ? 3 : STEPS.length)) return;
    const controller = awaitServer ? new AbortController() : null;
    const play = () => audioManager.play(stepIndex === 3 ? 'go' : 'tick', {
      key: `count:${mode}:${sceneKey}:${stepIndex}`,
      maxAge: awaitServer ? GROUP_START_SOUND_MAX_AGE_MS : undefined,
      signal: controller?.signal,
      waitForUnlock: awaitServer,
    });
    if (controller) queueMicrotask(() => { if (!controller.signal.aborted) void play(); });
    else void play();
    return () => controller?.abort();
  }, [sceneKey, mode, stepIndex, awaitServer]);

  useEffect(() => {
    onCompleteRef.current = onComplete;
  }, [onComplete]);

  useEffect(() => {
    if (stepIndex >= (awaitServer ? 3 : STEPS.length)) {
      onCompleteRef.current?.();
      return;
    }

    const delay = awaitServer ? GROUP_COUNTDOWN_STEP_MS
      : stepIndex === STEPS.length - 1 ? HANDOFF_MS : LEGACY_STEP_MS;
    const timer = setTimeout(() => {
      setStepIndex((prev) => prev + 1);
    }, delay);

    return () => clearTimeout(timer);
  }, [stepIndex, awaitServer]);

  if (stepIndex >= STEPS.length && !awaitServer) return null;
  const pending = awaitServer && stepIndex >= 3;

  return (
    <div className="countdown-overlay wr-page wr-start-overlay" aria-live="assertive" aria-atomic="true">
      {/* Hold the final countdown number until the server authoritatively starts the race. */}
      <CountdownJournal value={pending ? "1" : STEPS[stepIndex]} startTitle={startTitle} targetTitle={targetTitle} sequence={sequence} arrival={pending} />
    </div>
  );
}
