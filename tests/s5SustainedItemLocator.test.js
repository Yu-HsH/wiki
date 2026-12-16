import test from "node:test";
import assert from "node:assert/strict";
import { sustainedItemUseButton } from "../scripts/verify-s5-sustained-play-check.mjs";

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
