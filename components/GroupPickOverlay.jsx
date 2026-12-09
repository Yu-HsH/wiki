import React, { useEffect, useRef, useState } from "react";
import ProfileAvatar from "./ProfileAvatar.jsx";
import { CinematicStage, CourseSlots } from "./cinematic/CinematicParts.jsx";
import useProfileCards from "../hooks/useProfileCards.js";
import useSceneSequence from "../hooks/useSceneSequence.js";
import useCinematicFrame from "../hooks/useCinematicFrame.js";
import { drawGroupStart } from "../utils/cinematicMotion.js";
import { buildProfileCard, mergeRewardSlots } from "../utils/profileCard.js";
import useAudioCues from '../hooks/useAudioCues.js';
import { audioManager } from '../services/audioManager.js';
import { GROUP_PICK_MS, GROUP_START_SOUND_MAX_AGE_MS, groupCourseScene } from "../utils/groupStartPresentation.js";
import { claimResultMotion, hasSeenScene } from "../utils/resultJournal.js";
import useDocumentVisible from "../hooks/useDocumentVisible.js";

const GROUP_START_AUDIO = [{ id: 'roster', at: 0, sound: 'open' },
  { id: 'start-lock', at: 1800, sound: 'reveal', maxAge: GROUP_START_SOUND_MAX_AGE_MS, waitForUnlock: true },
  { id: 'target-lock', at: 3500, sound: 'reveal', maxAge: GROUP_START_SOUND_MAX_AGE_MS, waitForUnlock: true }];

export default function GroupPickOverlay(props) {
  const visible = useDocumentVisible();
  const identity = groupCourseScene(props.sceneKey);
  const locks = navigator.locks;
  const [owned, setOwned] = useState(null);

  useEffect(() => {
    if (!visible || !identity || !locks) return undefined;
    // Other tabs may wait for the scene, including while its owner is switching away.
    const controller = new AbortController();
    let release;
    const untilUnmount = new Promise(resolve => { release = resolve; });
    void locks.request(identity, { signal:controller.signal }, () => {
      if (!controller.signal.aborted) setOwned(identity);
      return untilUnmount;
    }).catch(error => {
      if (error.name !== "AbortError") setOwned(identity);
    });
    return () => {
      controller.abort();
      release();
      setOwned(null);
    };
  }, [identity, locks, visible]);

  return visible && (!locks || !identity || owned === identity)
    ? <VisibleGroupPickOverlay key={props.sceneKey} {...props} /> : null;
}

function VisibleGroupPickOverlay({ startTitle, targetTitle, players = [], sceneKey = null, onComplete, onPresented,
  presentationDuration = GROUP_PICK_MS }) {
  const completeRef = useRef(onComplete), presentedRef = useRef(onPresented), root = useRef(null);
  completeRef.current = onComplete;
  presentedRef.current = onPresented;
  const identity = groupCourseScene(sceneKey);
  const [seenOnMount] = useState(() => hasSeenScene(window.localStorage, identity));
  const presented = useRef(false), lastFrameRevealed = useRef(false);
  const cards = useProfileCards(players.map(p => p.user_id));
  const confirmed = Boolean(startTitle && targetTitle);
  const sequence = useSceneSequence(identity, { eligible: !seenOnMount, confirmed: confirmed && players.length >= 3,
    duration:presentationDuration, claimOnStart:false, autoStop:false });
  const pace = GROUP_PICK_MS / presentationDuration;
  const audio = GROUP_START_AUDIO.map(cue => ({ ...cue, at: cue.at / pace }));
  const soundFrame = useAudioCues(!seenOnMount && sceneKey && `group-start:${sceneKey}`, audio, { resume:true, visibleFrame:true });
  useEffect(() => { if (sequence) audioManager.prepare(['open', 'reveal']); }, [sequence]);
  useEffect(() => {
    // On reduced-motion devices the documents are revealed immediately in a static frame.
    // Give one bounded reveal sound instead of disabling sound with the animation.
    if (seenOnMount || !confirmed || players.length < 3 ||
        !window.matchMedia("(prefers-reduced-motion: reduce)").matches || document.hidden) return undefined;
    const controller = new AbortController();
    queueMicrotask(() => {
      if (!controller.signal.aborted) void audioManager.play("reveal", {
        key: `group-static-course:${identity}`, maxAge:850,
        waitForUnlock:true, signal:controller.signal,
      });
    });
    return () => controller.abort();
  }, [identity, seenOnMount, confirmed, players.length]);

  function rememberCourse() {
    if (seenOnMount || presented.current || !confirmed || document.hidden || !root.current?.isConnected) return;
    const titles = root.current.querySelectorAll(".reel-final");
    if (titles.length !== 2 || [...titles].some(title => {
      const box = title.getBoundingClientRect();
      return !box.width || !box.height || getComputedStyle(title).visibility !== "visible";
    })) return;
    presented.current = true;
    claimResultMotion(window.localStorage, identity);
    presentedRef.current?.();
  }

  useCinematicFrame(root, sequence, (element,time,reduced) => drawGroupStart(element,time*pace,reduced),
    presentationDuration, (elapsed, active) => {
      soundFrame(elapsed, active);
      if (!active) return;
      // Wait for a frame after the target reel was drawn in its revealed state.
      if (lastFrameRevealed.current) rememberCourse();
      lastFrameRevealed.current = elapsed * pace >= 3500;
      if (elapsed >= presentationDuration) completeRef.current?.(presented.current);
    }, 0, 90);

  useEffect(() => {
    if (seenOnMount) {
      completeRef.current?.(false);
      return undefined;
    }
    if (sequence) {
      // An occluded window can stop receiving frames before the visibility event.
      // Release the presentation without marking unpainted documents after a bounded wait.
      const timer = setTimeout(() => completeRef.current?.(presented.current), presentationDuration + 3000);
      return () => clearTimeout(timer);
    }
    // Reduced motion shows the same documents in a static frame.
    let second;
    const first = requestAnimationFrame(() => { second = requestAnimationFrame(rememberCourse); });
    const timer = setTimeout(() => {
      if (!document.hidden) completeRef.current?.(presented.current);
    }, presentationDuration);
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [presentationDuration, seenOnMount, confirmed, sequence]);

  if (seenOnMount) return null;
  return <CinematicStage stageRef={root} scene="group-start" active={sequence} className={`group-pick-overlay wr-start-overlay wr-group-departure${players.length > 5 ? " eight" : ""}${sequence ? " is-group-sequence" : ""}${Math.max(startTitle?.length || 0, targetTitle?.length || 0) > 45 ? " long" : ""}`} label="원정대 출발 안내">
    <section className="group-composition">
      <ul className="roster wr-start-roster" style={{ "--count": players.length }} aria-label="실제 참가자">
        {players.map(player => <li className="roster-person" key={player.user_id}><div className="avatar"><ProfileAvatar size="xs" card={mergeRewardSlots(buildProfileCard({ userId: player.user_id, nickname: player.nickname_snapshot, legacyImageUrl: player.profile_image_snapshot, source: "snapshot" }), cards[player.user_id])} /></div><strong>{player.nickname_snapshot || "이름 확인 중"}</strong></li>)}
      </ul>
      <CourseSlots startTitle={startTitle} targetTitle={targetTitle} />
    </section>
  </CinematicStage>;
}
