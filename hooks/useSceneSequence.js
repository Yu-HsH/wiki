import { useEffect, useRef, useState } from "react";
import { claimResultMotion, hasSeenScene } from "../utils/resultJournal.js";

/** Display only. Reuse the bounded result claim; no new storage key or server writes. */
export default function useSceneSequence(identity, { eligible = true, confirmed = true, duration = 1100, stopped = false, claimOnStart = true, autoStop = true } = {}) {
  const [active, setActive] = useState(false);
  const decision = useRef(null);
  useEffect(() => {
    setActive(false);
    if (!identity || !confirmed || duration <= 0) return undefined;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (stopped || !eligible || document.hidden || media.matches) {
      if (decision.current?.identity === identity) decision.current.allowed = false;
      return undefined;
    }
    if (decision.current?.identity !== identity) {
      let allowed = false;
      try {
        allowed = claimOnStart
          ? claimResultMotion(window.localStorage, identity)
          : !hasSeenScene(window.localStorage, identity);
      } catch { /* static */ }
      decision.current = { identity, allowed, expires: autoStop ? Date.now() + duration : Infinity };
    }
    if (!decision.current.allowed) return undefined;
    const remaining = decision.current.expires - Date.now();
    if (remaining <= 0) return undefined;
    setActive(true);
    const stop = () => { decision.current.allowed = false; setActive(false); };
    const hidden = () => { if (document.hidden) stop(); };
    // A different tab claiming this scene stops decoration here; rewards have separate owners.
    const storage = (event) => {
      if (event.key !== "wiki-race-result-motion-v1") return;
      try {
        const previous = JSON.parse(event.oldValue || "[]"), next = JSON.parse(event.newValue || "[]");
        if (!previous.includes(identity) && next.includes(identity)) stop();
      } catch { stop(); }
    };
    const timer = autoStop ? setTimeout(stop, remaining) : null;
    document.addEventListener("visibilitychange", hidden);
    media.addEventListener("change", stop);
    window.addEventListener("storage", storage);
    return () => {
      if (timer !== null) clearTimeout(timer);
      document.removeEventListener("visibilitychange", hidden);
      media.removeEventListener("change", stop);
      window.removeEventListener("storage", storage);
    };
  }, [identity, eligible, confirmed, duration, stopped, claimOnStart, autoStop]);
  return active;
}
