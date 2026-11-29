import React from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import GroupItemsJungle from "../../components/group-items-jungle/GroupItemsJungle.jsx";
import { createProductItemPresentation } from "../../components/group-items-jungle/productPresentation.js";
import { createFinalAssetPresentation } from "../../components/group-items-jungle/finalAssetPresentation.js";
import { recoveryScope as scope, recoveryState, recoveryJournal } from "../helpers/groupItemRecoveryFixture.js";
import "../../appStyles.js";

const stats = { calls:[], active:0, maxActive:0, actions:0, aborted:0, ready:[] };
let mode = "healthy", responseDelay = 80, moves = 0, listener;
const transport = {
  async state(_scope, signal) {
    stats.calls.push(performance.now());
    stats.active+=1; stats.maxActive=Math.max(stats.maxActive, stats.active);
    try {
      await new Promise((resolve, reject) => {
        const onAbort = () => { clearTimeout(timer); stats.aborted+=1; reject(signal.reason); };
        const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, responseDelay);
        signal?.addEventListener("abort", onAbort, {once:true});
      });
      if (mode === "offline") throw Object.assign(new Error("canceling statement due to statement timeout"), {code:"57014"});
      return recoveryState({ moves });
    } finally { stats.active-=1; }
  },
  async act(_scope, command) {
    stats.actions+=1;
    if (command.operation === "normal_link") moves+=1;
    return {scope, body:{ok:true, requestId:command.requestId, receiptId:`receipt-${stats.actions}`,
      operation:command.operation, code:"MOVED"}};
  },
  async receipt() { return {scope,body:{code:"REQUEST_NOT_OBSERVED"}}; },
};
const journal = recoveryJournal();
const presentation = createFinalAssetPresentation(createProductItemPresentation(), () => null);
const lifecycle = {started_at:new Date(Date.now()-60000).toISOString(), deadline_at:new Date(Date.now()+1140000).toISOString()};
const subscribe = callback => {
  listener=callback;
  callback(true, true, false);
  // Much faster than production: an outage must still have bounded retries.
  const timer=setInterval(() => callback(false, true, false), 50);
  return () => { listener=null; clearInterval(timer); };
};
const loadDocument = async frame => ({...frame,
  title:moves ? "이동 검증 문서" : "회복 검증 문서",
  html:'<p>연결이 끊겨도 이 본문은 유지됩니다.</p><p><a href="/wiki/대한민국" data-wiki-title="대한민국">대한민국</a></p>',
  links:[{pageId:"2",title:"대한민국",canonicalTitle:"대한민국"}],
});
const root=createRoot(document.getElementById("root"));
root.render(<MemoryRouter><GroupItemsJungle room={scope} supported={scope} scope={scope}
  transport={transport} journal={journal} makeRequestId={() => crypto.randomUUID()}
  loadDocument={loadDocument} warningWindowMs={1500} subscribe={subscribe}
  itemPresentation={presentation} lifecycle={lifecycle} enteredFromLobby={false}
  onItemReady={(_scope, ready) => stats.ready.push(ready)} /></MemoryRouter>);
window.__recoveryReview = {
  stats:() => JSON.parse(JSON.stringify(stats)),
  mode(value) {mode=value;},
  delay(value) {responseDelay=value;},
  signal() {listener?.(false,true,true);},
  storm() {for (let i=0;i<200;i+=1) listener?.(false,true,true);},
  unmount:() => root.unmount(),
};
