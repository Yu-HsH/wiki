import React from "react";
import { CountdownJournal } from "../../CountdownOverlay.jsx";

export const ITEM_RACE_START_CUE_MS = 1400;

export default function ItemRaceStart({ active, startedAt, startTitle, targetTitle }) {
  return active && <div className="countdown-overlay wr-page wr-start-overlay item-race-go" role="status"
    data-server-start-at={startedAt} data-countdown-stage="arrival">
    <CountdownJournal value="시작!" startTitle={startTitle} targetTitle={targetTitle} sequence arrival />
  </div>;
}
