import React, { useId } from "react";
import { itemName } from "../../group-items-jungle/s5UiContract.js";
import { defenseRewardChoices } from "../../../utils/defenseInventoryPolicy.js";

/** Shared reward choices; the caller retains FIFO identity, inventory version and request ownership. */
export default function ItemRewardActions({ inventory, rewardItemId, inventoryPolicy, disabled = false,
  onClaim, onDiscard, group = false }) {
  const choices = defenseRewardChoices({ inventory, rewardItemId, inventoryPolicy });
  const ruleId = useId();
  const free = inventory.length < 2;
  const replacements = group || !free || choices.conflict ? choices.replacements : [];
  return <div className="item-race-reward-actions" role="group" aria-label="보상 수령 선택" data-testid="item-reward-actions">
    {choices.conflict && <p id={ruleId} className="item-race-reward-rule" role="note">
      {choices.heldCount > 1
        ? "이미 보유한 방어 아이템은 유지돼요. 새 방어를 받을 때는 방어가 한 개만 남아야 해요. 먼저 방어 아이템을 사용하거나 이 보상을 포기해 주세요."
        : "방어 아이템은 한 개만 보유할 수 있어요. 지금 가진 방어와 교체하거나 이 보상을 포기해 주세요."}
    </p>}
    {free && <button type="button" data-reward-action="claim" aria-describedby={choices.conflict ? ruleId : undefined}
      disabled={disabled || !choices.canReceive} onClick={() => onClaim()}>
      보상 받기
    </button>}
    {replacements.map(({ item, allowed }) => <button type="button" key={item.id ?? item.grantId}
      data-reward-action="replace" data-replace-grant-id={item.id ?? item.grantId}
      aria-describedby={!allowed ? ruleId : undefined}
      disabled={disabled || !allowed} onClick={() => onClaim(item.id ?? item.grantId)}>
      {itemName(item.itemId)}{group ? " 대신 받기" : " 교체"}
    </button>)}
    <button type="button" data-reward-action="discard" disabled={disabled} onClick={onDiscard}>{group ? "보상 포기" : "보상 버리기"}</button>
  </div>;
}
