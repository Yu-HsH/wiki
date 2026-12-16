import test from "node:test";
import assert from "node:assert/strict";
import { sustainedItemUseButton, readSustainedParryWarning, sustainedParryChildLocator, sustainedParryTimeoutReason, sustainedPlayableDocumentReady } from "../scripts/verify-s5-sustained-play-check.mjs";

const labels={
  ink:"사용하기", censor:"사용하기", trap:"설치할 링크 고르기", lost_link:"사용하기",
  bookmark:"현재 문서 저장", undo:"사용하기", search:"검색창 열기", link_index:"링크 목록 열기",
  parry:"공격 경고에서 패링", shield:"사용하기", correction:"사용하기", thunder:"사용하기",
  thief:"사용하기", roulette:"사용하기", cannon:"사용하기", enhancement:"사용하기", weakening:"사용하기",
};
for(const [itemId,name] of Object.entries(labels)) test(`S5 sustained item ${itemId}: exact accessible action`,()=>{
  const expected={name,exact:true};
  const element={tag:itemId};
  const panel={getByRole(role,options){
    assert.equal(role,"button");
    assert.deepEqual(options,expected);
    return element;
  }};
  assert.equal(sustainedItemUseButton(panel,itemId),element);
});


function warningNode(id,{disabled=false,visible=true,visibility="visible",remaining=500,expired=false}={}){
  return {querySelector(selector){assert.equal(selector,"button.gip-parry");return {disabled};},
    getBoundingClientRect(){return {width:visible?250:0,height:visible?60:0};},
    ownerDocument:{defaultView:{getComputedStyle(){return {visibility};}}},
    getAttribute(name){assert.equal(name,"data-child-id");return id;},
    dataset:{expired:String(expired),remaining:String(remaining)}};
}
function warningPage(nodes){
  return {locator(selector){
    assert.equal(selector,".gip-attack-warning");
    return {evaluateAll(fn){return Promise.resolve(fn(nodes));}};
  }};
}
test("absent warning is an immediate empty observation, no locator auto-wait",async()=>{
  assert.equal(await readSustainedParryWarning(warningPage([])),null);
});
test("one DOM snapshot chooses the first visible enabled child",async()=>{
  const nodes=[warningNode("disabled",{disabled:true}),warningNode("zero",{visible:false}),
    warningNode("hidden",{visibility:"hidden"}),warningNode("correct"),warningNode("later")];
  assert.deepEqual(await readSustainedParryWarning(warningPage(nodes)),
    {id:"correct",expired:false,remainingMs:500});
});
test("exact child locator cannot switch to another warning after a state update",()=>{
  const token={};
  assert.equal(sustainedParryChildLocator({locator(selector){
    assert.equal(selector,'.gip-attack-warning[data-child-id="abc-123"]');return token;
  }},"abc-123"),token);
});
const timeout=Object.assign(new Error("click timeout"),{name:"TimeoutError"});
const clickFailure={error:timeout,clickTimedOut:true,dispatchObserved:false};
test("disappeared or expired warning after pre-dispatch click timeout is separately counted",()=>{
  assert.equal(sustainedParryTimeoutReason({...clickFailure,after:null}),"warning-disappeared-before-click");
  assert.equal(sustainedParryTimeoutReason({...clickFailure,after:{expired:true,remainingMs:1}}),"warning-expired-before-click");
  assert.equal(sustainedParryTimeoutReason({...clickFailure,after:{expired:false,remainingMs:0}}),"warning-expired-before-click");
});
test("timeout on a still-active warning is not swallowed",()=>{
  assert.equal(sustainedParryTimeoutReason({...clickFailure,after:{expired:false,remainingMs:100}}),null);
});
test("dispatch observed, non-click timeout or non-timeout error stays a failure",()=>{
  assert.equal(sustainedParryTimeoutReason({...clickFailure,dispatchObserved:true,after:null}),null);
  assert.equal(sustainedParryTimeoutReason({...clickFailure,clickTimedOut:false,after:null}),null);
  assert.equal(sustainedParryTimeoutReason({...clickFailure,error:new Error("failure"),after:null}),null);
});


const readyDocument={articlePresent:true,phase:"playing",readOnly:false,reconnecting:false,
  visibility:"visible",hidden:false,pathLength:1,title:"실제 시작 문서",pathHead:"실제 시작 문서",
  articleDigest:"body",pathDigest:"path"};
test("playable actual render is eligible as freeze baseline",()=>{
  assert.equal(sustainedPlayableDocumentReady(readyDocument),true);
});
test("original failed sample placeholder/read-only cannot become the freeze baseline",()=>{
  const oldSample={...readyDocument,title:"현재 문서",readOnly:true};
  assert.equal(sustainedPlayableDocumentReady(oldSample),false);
  assert.equal(sustainedPlayableDocumentReady({...oldSample,readOnly:false}),false);
});
test("missing, loading, reconnecting, hidden or route-mismatched article is rejected",()=>{
  for(const patch of [{articlePresent:false},{phase:"waiting"},{reconnecting:true},{readOnly:true},
    {hidden:true},{visibility:"hidden"},{pathLength:0},{pathHead:"다른 문서"},{articleDigest:null},{pathDigest:null}])
    assert.equal(sustainedPlayableDocumentReady({...readyDocument,...patch}),false,JSON.stringify(patch));
  assert.equal(sustainedPlayableDocumentReady(null),false);
});
