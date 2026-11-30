// Presentation only. The existing v4/S5 projections and action handlers remain authoritative.
const purposes = {
  ink: "상대 시야 방해",
  censor: "이동 링크 잠금",
  trap: "링크에 상자 설치",
  lost_link: "상대 강제 이동",
  bookmark: "현재 문서 저장",
  undo: "직전 이동 복귀",
  search: "본문 검색 열기",
  link_index: "이동 링크 모음",
  parry: "공격 경고에 반응",
  shield: "다음 공격 방어",
  correction: "방해 효과 해제",
  thunder: "감전 확률 도전",
  thief: "상대 아이템 훔치기",
  roulette: "보상 확률 도전",
  cannon: "상대 문서로 도전",
  enhancement: "아이템 강화",
  weakening: "상대 아이템 약화",
};

export function itemRacePurpose(itemId) {
  return Object.hasOwn(purposes, itemId) ? purposes[itemId] : "눌러서 사용법 보기";
}

export function itemRaceActionLabel(itemId, mode = "group") {
  if (itemId === "search") return "검색창 열기";
  if (itemId === "link_index") return "링크 목록 열기";
  if (itemId === "bookmark") return "현재 문서 저장";
  if (itemId === "trap") return mode === "duel" ? "상자 설치" : "설치할 링크 고르기";
  if (itemId === "parry") return "공격 경고에서 패링";
  return "사용하기";
}

export function itemRaceSupplyHint(items, readOnly, readOnlyReason) {
  if (readOnly) return readOnlyReason || "현재 아이템을 사용할 수 없어요.";
  if (items.filter(Boolean).length >= 2) return "2칸 가득 · 보급 때 빈칸이 없으면 그 회차는 건너뛰어요.";
  return "시작 1개 · 20초 뒤부터 25초마다 보급 · 최대 2개";
}

export function duelItemUseReason({ item, unavailable, busy, stunned, sealed, warning, trapLink }) {
  if (!item) return "";
  if (unavailable) return "경기 연결을 확인한 뒤 사용할 수 있어요.";
  if (busy) return "앞선 요청을 처리하고 있어요. 잠시 기다려 주세요.";
  if (stunned) return "기절이 끝나면 아이템을 사용할 수 있어요.";
  if (sealed) return "아이템 봉인이 끝나면 사용할 수 있어요.";
  if (item.itemId === "parry") return warning
    ? "화면 아래 공격 경고의 ‘패링’ 버튼을 눌러주세요."
    : "공격 대기 중 · 경고가 오면 화면 아래 ‘패링’ 버튼으로 사용해요.";
  if (item.itemId === "trap" && !trapLink) return "깜짝상자를 설치할 링크를 선택하세요.";
  return "";
}

export function groupItemUseReason({ selected, warnings = [], selectingBoost, selectedBoost, requiredBoost, chosen, targets = [], canAttack }) {
  if (!selected) return "먼저 아이템을 선택하세요.";
  if (!selected.canSelect && selected.unavailableReason) return selected.unavailableReason;
  if (selected.requiresWarning) return warnings.some(warning => warning.canParry)
    ? "화면 아래 공격 경고의 ‘패링’ 버튼을 눌러주세요."
    : "공격 대기 중 · 경고가 오면 화면 아래 ‘패링’ 버튼으로 사용해요.";
  if (selected.requiresTarget && !targets.some(target => target.canSelect)) return "지금 선택할 수 있는 상대가 없어요.";
  if (!selected.canSelect) return "이 아이템의 사용 조건을 확인해 주세요.";
  if (selectingBoost && selectedBoost.length !== requiredBoost) return `강화할 아이템 ${requiredBoost}개를 선택하세요.`;
  if (selected.requiresTarget && !chosen.length) return "사용할 상대를 선택하세요.";
  if (selected.requiresTarget && chosen.length > selected.targetLimit) return `대상은 ${selected.targetLimit}명까지 선택할 수 있어요.`;
  if (selected.requiresTarget && selected.action === "attack" && !canAttack) return "현재 공격할 수 없어요. 사용 조건을 확인해 주세요.";
  return "";
}
