import React from "react";
import { CountdownJournal } from "../../CountdownOverlay.jsx";
import { GROUP_GO_MS } from "../../../utils/groupStartPresentation.js";

export const ITEM_RACE_START_CUE_MS = GROUP_GO_MS;

export default function ItemRaceStart({ active, startedAt }) {
  return active && <div className="countdown-overlay wr-page wr-start-overlay item-race-go" role="status"
    data-server-start-at={startedAt} data-countdown-stage="arrival">
    <CountdownJournal value="시작!" sequence arrival />
  </div>;
}
