import React, { useEffect, useRef, useState } from "react";
import { audioManager } from "../../../services/audioManager.js";
import { CountdownJournal } from "../../CountdownOverlay.jsx";

const cueMs = 1400;

export default function ItemRaceStart({ matchKey, startedAt, now, enteredFromLobby,
  documentReady = true, documentError = false, startTitle, targetTitle }) {
  const started = Date.parse(startedAt);
  const age = now - started;
  const [presentedKey, setPresentedKey] = useState(null);
  const waitingForDocument = presentedKey !== matchKey && !documentReady && !documentError;
  // The playing projection has already confirmed the start. Keep its surface in
  // place through the first document read; later navigation never replays it.
  // This does not reset the server clock or start another local countdown.
  const visible = enteredFromLobby && Number.isFinite(started) && !documentError &&
    (waitingForDocument || (age >= 0 && age < cueMs));
  const played = useRef(null);
  useEffect(() => {
    if (documentReady || documentError) setPresentedKey(matchKey);
  }, [documentReady, documentError, matchKey]);
  useEffect(() => {
    if (!visible || played.current === matchKey) return;
    played.current = matchKey;
    void audioManager.play("go", { key: `item-race-go:${matchKey}` });
  }, [matchKey, visible]);
  return visible && <div className="countdown-overlay wr-page wr-start-overlay item-race-go" role="status"
    data-server-start-at={startedAt} data-countdown-stage="arrival" aria-busy={waitingForDocument}>
    <CountdownJournal value="시작!" startTitle={startTitle} targetTitle={targetTitle} sequence arrival />
    {waitingForDocument && <p className="item-race-start-check">출발 문서를 불러오고 있어요.</p>}
  </div>;
}
