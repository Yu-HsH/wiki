import React from "react";
import ProfileAvatar from "./ProfileAvatar.jsx";
import {
  DENSITY,
  NAME_FALLBACK,
  densityShows,
  resolveDisplayName,
} from "../utils/profileCard.js";
import { frameTier } from "../utils/rewardTokens.js";
import useRewardArt from "../hooks/useRewardArt.js";
import RewardArtImage from "./RewardArtImage.jsx";

/**
 * 프로필 카드 — C5 §2의 형태를 받아 §3 규칙대로 그린다.
 *
 * 크기·밀도와 공개 표시 지점을 받는다. fallback 규칙은 지점별로 달라지지 않는다.
 * lobby/ranking은 장착한 네 슬롯을 함께 보여 주는 명시적인 확장이다. 기본 밀도는 유지한다.
 *
 * 레벨은 15b가, 아이콘·칭호·프레임·배경은 17b가 C1 장착 상태로 채운다
 * (`get_profile_card(s)_v1` → `mergeRewardSlots`). 없으면 `null`이고 렌더되지 않는다.
 * 배지는 폐지됐다 (16d, C5 §0). 프레임 단계는 `asset_ref` 토큰으로 정한다 (C5 §3.6).
 *
 * @param {object} props
 * @param {object} props.card C5 §2의 카드 형태
 * @param {"xs"|"sm"|"md"|"lg"|"xl"} [props.size]
 * @param {"full"|"compact"|"minimal"} [props.density]
 * @param {"lobby"|"ranking"} [props.surface] 로비·랭킹에서 장착한 정체성을 함께 표시
 * @param {"participant"|"explorer"} [props.nameFallback]
 * @param {React.ReactNode} [props.nameSuffix] 이름 옆에 붙는 지점별 표식 (HOST 배지 등)
 * @param {React.ReactNode} [props.children] 이름 아래에 붙는 지점별 부가 정보 (제출 문서 등)
 */
export default function ProfileCard({
  card,
  size = "md",
  density = DENSITY.COMPACT,
  surface,
  nameFallback = NAME_FALLBACK.EXPLORER,
  interactive = false,
  onClick,
  className = "",
  nameSuffix = null,
  children,
}) {
  const displayName = resolveDisplayName(card, nameFallback);
  const publicSurface = surface === "lobby" || surface === "ranking";
  const shows = (element) => publicSurface || densityShows(density, element);
  const title = shows("title") ? card?.title ?? null : null;
  const level = shows("level") ? card?.level ?? null : null;
  const frame = shows("frame") ? card?.frame ?? null : null;
  const background = shows("background") ? card?.background ?? null : null;
  // null = 토큰 없음(옛 DB 포함) → 기본 링. tier-1~3 · special은 DESIGN-SYSTEM §2.
  const tier = frame ? frameTier(frame) : null;
  const frameArt = useRewardArt("frame", frame);
  const backgroundArt = useRewardArt("background", background);

  const rootClassName = [
    "pcard",
    `pcard--${density}`,
    `pcard--size-${size}`,
    publicSurface ? `pcard--surface-${surface}` : "",
    frame ? "pcard--framed" : "",
    tier ? `pcard--frame-${tier}` : "",
    background ? "pcard--backed" : "",
    frameArt.ready ? "pcard--art-frame-ready" : "",
    backgroundArt.imageProps ? "pcard--art-background" : "",
    interactive ? "pcard--interactive" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  const interactiveProps = interactive
    ? {
        role: "button",
        tabIndex: 0,
        onClick,
        onKeyDown: (event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onClick?.(event);
          }
        },
      }
    : {};

  // Keep the special ring outside the clipped avatar during loading/error fallback.
  const avatar = tier === "special" ? (
        <span className="pcard-avatar-ring">
          <ProfileAvatar card={card} size={size} nameFallback={nameFallback} />
        </span>
      ) : (
        <ProfileAvatar card={card} size={size} nameFallback={nameFallback} />
      );

  return (
    <div className={rootClassName} {...interactiveProps}>
      <RewardArtImage presentation={backgroundArt} className="pcard-background-art" />
      {frameArt.imageProps ? <span className="pcard-art-frame-shell">{avatar}<RewardArtImage presentation={frameArt} className="pcard-frame-art" /></span> : avatar}

      <div className="pcard-body">
        <div className="pcard-name-row">
          <span className="pcard-name" title={publicSurface ? displayName : undefined}>{displayName}</span>
          {level !== null && (
            <span className="pcard-level" aria-label={`레벨 ${level}`}>
              Lv.{level}
            </span>
          )}
          {publicSurface && nameSuffix ? <span className="pcard-name-suffix">{nameSuffix}</span> : nameSuffix}
        </div>

        {publicSurface ? (title || background) && (
          <div className="pcard-identity-meta">
            {title && <span className="pcard-title" title={title.displayName} aria-label={`대표 칭호 ${title.displayName}`}>{title.displayName}</span>}
            {background && <span className="pcard-background-label" title={background.displayName} aria-label={`프로필 배경 ${background.displayName}`}>{background.displayName}</span>}
          </div>
        ) : title && (
          <span className="pcard-title" aria-label={`대표 칭호 ${title.displayName}`}>
            {title.displayName}
          </span>
        )}

        {/* 공개 지점은 배경 이름도 화면에 표시한다. 프레임 이름은 항상 읽을 수 있다. */}
        {(frame || (background && !publicSurface)) && (
          <span className="pcard-sr">
            {[frame && `프로필 프레임 ${frame.displayName}`, background && !publicSurface && `프로필 배경 ${background.displayName}`]
              .filter(Boolean)
              .join(", ")}
          </span>
        )}

        {children && <div className="pcard-extra">{children}</div>}
      </div>
    </div>
  );
}
