import React from "react";
import { Link } from "react-router-dom";
import ProfileCard from "./ProfileCard.jsx";
import { PROFILE_CARD_SLOTS } from "../utils/profileCard.js";
import { REWARD_KIND_LABELS } from "../utils/achievementDisplay.js";
import { achievementGoalPath, remainingGoalLabel } from "../utils/rewardDiscovery.js";
import "../css/rewardDiscovery.css";

/** Uses the existing HOME achievement response; no inventory or catalogue reads. */
export default function NextRewardGoal({ goal, status, card, onRetry }) {
  const slot = goal && PROFILE_CARD_SLOTS.find(item => item.slot === goal.reward.kind);
  const specimen = slot ? { ...card, [slot.cardKey]: goal.reward } : null;
  return <section className="wr-next-reward" aria-labelledby="wr-next-reward-title" aria-busy={status === "loading"}>
    <div className="wr-next-reward-heading"><p className="wr-next-reward-kicker">다음 수집 목표</p><h3 id="wr-next-reward-title">탐험으로 내 모습을 꾸며보세요</h3></div>
    {status === "loading" && <p className="wr-next-reward-note" role="status">다음 보상을 확인하고 있어요.</p>}
    {status === "error" && <div className="wr-next-reward-note" role="status">다음 보상을 불러오지 못했어요. <button type="button" className="wr-next-reward-retry" onClick={onRetry}>다시 확인</button></div>}
    {status === "ready" && !goal && <p className="wr-next-reward-note">발견 도감에서 공개된 보상과 내 기록을 살펴보세요.</p>}
    {status === "ready" && goal && <>
      <div className="wr-next-reward-specimen">
        {specimen && <ProfileCard card={specimen} size="lg" density="full" />}
        <span className="wr-next-reward-preview-label">획득 후 모습 · 미리보기</span>
      </div>
      <div className="wr-next-reward-name"><span>{REWARD_KIND_LABELS[goal.reward.kind]}</span><strong>{goal.reward.displayName}</strong></div>
      <p className="wr-next-reward-condition">{goal.condition}</p>
      {goal.progress && <div className="wr-next-reward-progress">
        <div><span>{remainingGoalLabel(goal)}</span><span>{goal.progress.label}</span></div>
        <progress aria-label={`${goal.name} 다음 단계 진행도`} value={goal.progress.current} max={goal.progress.next} />
      </div>}
      <Link className="app-btn app-btn-ghost wr-next-reward-action" to={achievementGoalPath(goal.achievementId)}>이 보상 획득 방법</Link>
    </>}
    {status === "ready" && !goal && <Link className="app-btn app-btn-ghost wr-next-reward-action" to="/achievements">보상 도감 보기</Link>}
  </section>;
}
