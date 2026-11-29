import React, { useEffect, useRef, useState } from "react";
import { useAuth } from "../../../authContext.jsx";
import { getExplorationHints } from "../../../services/explorationHintService.js";
import { checkItemRaceSession } from "../../../services/itemModeEntryService.js";
import { itemRaceFailure } from "../../../services/itemRaceRecovery.js";
import ExplorationHintPanelView from "./ExplorationHintPanelView.jsx";

function readSeenTitles(key) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? "[]");
    return new Set(Array.isArray(saved) ? saved : []);
  } catch {
    return new Set();
  }
}

function HintPanel({ mode, roomId, actorId, seenKey }) {
  const [hints, setHints] = useState(undefined);
  const [failure, setFailure] = useState(null);
  const [open, setOpen] = useState(false);
  const [visible, setVisible] = useState(() => !document.hidden);
  const [seen, setSeen] = useState(() => readSeenTitles(seenKey));
  const [clock, setClock] = useState(() => Date.now());
  const syncedAt = useRef(Date.now());
  const retry = useRef(null);

  useEffect(() => {
    const lifetime = new AbortController();
    let timer;
    let reading = false;
    async function load() {
      if (reading || lifetime.signal.aborted || document.hidden) return;
      clearTimeout(timer);
      reading = true;
      let delay = 8000;
      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(9000)]);
      try {
        const data = await getExplorationHints(mode, roomId, signal);
        if (lifetime.signal.aborted) return;
        syncedAt.current = Date.now();
        setClock(syncedAt.current);
        setHints(data);
        setFailure(null);
        const timeUntilNext = Date.parse(data?.nextAt) - Date.parse(data?.serverNow);
        delay = Number.isFinite(timeUntilNext)
          ? Math.max(1200, Math.min(timeUntilNext <= 15000 ? 3000 : 300000, timeUntilNext + 100))
          : 30000;
      } catch (error) {
        if (lifetime.signal.aborted) return;
        const reason = itemRaceFailure(error);
        setFailure(reason.kind);
        if (reason.kind === "auth") void checkItemRaceSession(actorId);
      } finally {
        reading = false;
        if (!lifetime.signal.aborted) timer = setTimeout(load, delay);
      }
    }
    const recover = () => {
      setVisible(!document.hidden);
      if (!document.hidden) void load();
    };
    retry.current = load;
    void load();
    window.addEventListener("online", recover);
    document.addEventListener("visibilitychange", recover);
    return () => {
      lifetime.abort();
      clearTimeout(timer);
      window.removeEventListener("online", recover);
      document.removeEventListener("visibilitychange", recover);
    };
  }, [actorId, mode, roomId]);

  useEffect(() => {
    if (!visible || !hints?.nextAt) return undefined;
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [visible, hints?.nextAt]);

  useEffect(() => {
    if (!open || !visible || document.hidden || failure === "denied" || !hints?.titles.some(title => !seen.has(title))) return;
    const next = new Set([...seen, ...hints.titles]);
    setSeen(next);
    try { sessionStorage.setItem(seenKey, JSON.stringify([...next])); } catch { /* The mount still remembers. */ }
  }, [failure, hints, open, seen, seenKey, visible]);

  if (hints === null && !failure) return null;
  const titles = failure === "denied" ? [] : hints?.titles ?? [];
  const unread = titles.filter(title => !seen.has(title)).length;
  const message = failure === "auth" ? "로그인 상태를 확인하고 있어요."
    : failure === "denied" ? "이 경기의 힌트를 볼 권한을 확인할 수 없어요."
    : failure ? "힌트를 불러오지 못했어요." : undefined;

  const remaining = failure ? NaN : Date.parse(hints?.nextAt) - Date.parse(hints?.serverNow) - Math.max(0, clock - syncedAt.current);
  return <ExplorationHintPanelView titles={titles} unread={unread} message={message} loaded={Boolean(hints)}
    nextSeconds={Number.isFinite(remaining) ? Math.max(0, Math.ceil(remaining / 1000)) : null}
    onOpenChange={setOpen} onRetry={() => void retry.current?.()} />;
}

export default function ExplorationHintPanel({ mode, roomId }) {
  const { user } = useAuth();
  const key = ["wiki-race:hint-seen", mode, roomId, user?.id].join(":");
  return roomId ? <HintPanel key={key} mode={mode} roomId={roomId} actorId={user?.id} seenKey={key} /> : null;
}
