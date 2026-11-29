# 방어 아이템 한 개 보유 — 검토 후보

2026-11-30 KST. 기준 `a29ccd381c4391b524439c5b833d8b4b3c3d20dc`에서 작성한 미커밋 작업 트리. 사용자가 승인한 구현 범위이며 **운영 적용 승인은 포함하지 않는다**. 이 문서 작성 시 SQL·실제 브라우저 CI는 아직 실행 전이다. 테스트 스크립트가 존재한다는 이유로 통과로 표시하지 않는다.

## 제품 규칙

미사용 가방 슬롯의 `parry`·`shield`·`correction`은 강화·약화 여부와 관계없이 합계 한 개까지 새로 획득한다. 되돌리기(`undo`)와 활성 보호 효과는 이 제한에 포함하지 않는다. 기존 방어 두 개는 삭제하거나 변환하지 않으며 원래대로 사용할 수 있다. 새 방어 수령으로 기존 초과 상태를 연장하는 교체는 거절한다.

일반 보급·룰렛 두 보상·강화 보호의 공격/함정 보상은 방어가 있으면 적격 비방어 풀에서 뽑는다. 기존 상대 가중치를 유지하며 보급을 건너뛰지 않는다. 도둑은 보유 제한과 기존 등급 조건을 만족하는 상대 카드만 후보로 삼고, 후보가 없으면 소비 전에 기존 `THIEF_NO_TRANSFERABLE_GRANT` 결과를 반환한다. 실제 훔친 종류·유효 등급·출처는 보존한다.

이미 공개한 대기 보상은 종류·등급을 바꾸지 않는다. 자동 수령은 충돌한 FIFO 머리에서 멈추고 사용자의 명시적 교체·포기 또는 기존 만료를 기다린다. 최종 수령에서는 현재 가방과 교체 후 가방을 서버가 다시 검사하며, 거절 시 기존 아이템을 먼저 소비하지 않는다. 충돌 코드는 `DEFENSE_LIMIT_REACHED`다. 강화 룰렛의 즉시 사용·소비되는 임시 아이템은 보유 제한 대상이 아니다.

## 변경 범위

| 파일 | 역할 |
| --- | --- |
| `v4-candidate.sql` | v4 기존 함수 9개를 정확한 소스 구간 검사 후 교체하고 비공개 helper 3개 추가. 기존 방 잠금·receipt·권한 유지. |
| `s5-candidate.sql` | S5 기존 함수 9개와 비공개 helper 2개. phase2 이상 세션만 새 규칙 적용, 이전 정책의 추첨 경로 유지. 임시 owner 역할 승계 권한을 원상복구. |
| `v4-regression.sql` | 실제 public 생성·입장·시작·보급·룰렛·도둑·교체·공격/함정 차단과 재실행/만료/임시 효과 검사. 전량 rollback. |
| `s5-regression.sql` | 실제 3인 public 경기와 보급·추첨·수령·절도·차단·즉시 효과 및 이전 phase 정책 검사. 전량 rollback. |
| `s5-contention-setup.sql` | 별도 DB 연결 경합 검증용 합성 3인 경기 생성. 전용 CI DB에서만 사용하고 해당 DB를 종료 시 파기. |
| `baseline/20261129150457_duel_v4_rematch_target_reset.sql` | 이미 운영에 등록된 PR72 migration의 정확한 SQL 사본. 이 검토 전용 CI에서만 root75 뒤에 임시로 배치해 실제76 이력을 재생. |

두 후보는 호출자가 **하나의 트랜잭션**으로 감싼다. 기존 migration 파일을 수정하지 않는다. 새로운 `inventoryPolicy: "defense-cap-v1"` 표시는 v4 state 최상위, S5 public 응답의 `body`에 추가하며 S5에서는 phase2 이상에만 표시한다.

프런트는 이 서버 표시가 있을 때만 새 제한을 안내한다. v4의 빈 칸에서도 기존 방어 교체를 제공하며, S5도 같은 공통 수령 컴포넌트를 사용한다. 기존 서버에 이 표시가 없으면 기존 수령 동작을 유지한다. 새 서버/프런트 배포 순서를 묵시적으로 가정하지 않는다.

## 재현·검증

전용 [workflow](../../.github/workflows/defense-inventory.yml)는 고정 Supabase CLI와 지정 Docker DB만 사용한다. linked 프로젝트나 운영 인증 정보를 받지 않는다.

1. PR72의 실제 등록 버전 `20261129150457`을 후보 폴더에서 임시 migration 경로로 복사한 뒤 로컬 DB를 생성한다. 그 파일의 SHA-256은 `f0a266be990545e352b773cde9f57fdf1efd80b3c1d951abeec0ff326c14f8f2`다. 기존75 전용 workflow는 변경하지 않는다.
2. `scripts/verify-defense-inventory-ci.mjs`가 이력76·재경기 함수 hash `d8df2a7fc4c7ddf122a25a47456897f91961026dc1f2965edbaf89b0f6fe5f73`를 확인하고 후보를 원자적으로 적용한다. 변경 함수18개·신규 비공개 helper5개, 원래 owner/ACL/security/search_path와 역할 membership을 대조한다. 두 pgTAP 후보와 원본 정의 복원 후 rollback 연습을 실행한다.
3. `scripts/verify-defense-inventory-contention.mjs`가 **서로 다른 두 psql 연결**에서 양 모드의 수령→보급, 보급→수령 순서를 실행한다. 두 번째 연결의 실제 `wait_event_type='Lock'` 상태를 확인한 뒤 첫 트랜잭션을 커밋하고, 수령·보급·재시도 결과와 최종 방어 개수를 검사한다.
4. 기존 전체 pgTAP를 후보 위에서 실행한다. `scripts/verify-s5-duel-v4-browser-ci.mjs`의 기존 v4·S5 3/4/8인 플레이·결과·XP·재경기 검사와 함께 새 브라우저 수령 검사를 실행한다.
5. `DEFENSE_INVENTORY_REVIEW=1`일 때만 새 UI 검사를 켠다. 두 모드의 빈 칸+방어 교체, 기존 방어 두 개 유지+보상 포기, 비방어 교체 차단과 유효 교체를 실제 버튼으로 수행하고 F5·서버 결과를 확인한다. 가방·대기 보상·보급 시각은 격리 SQL fixture로 준비하고, 수령·포기는 실제 인증된 앱의 public RPC로 실행한다. 실제 운영 플레이 관찰로 표현하지 않는다.

검증 JSON·TAP 로그·화면 캡처는 `test-results/defense-inventory/`와 `test-results/s5-v4-browser/`에 기록한다. 실제 결과·커밋·실행 시각은 CI 이후 기록한다. 실행 전 문서의 검사 목록을 D01–D16 통과 결과로 인용하지 않는다.

## 운영 적용 조건

이 후보는 새 서버 변경이므로 검증이 완료된 정확한 SQL·프런트·복구 계획을 제시한 뒤 AGENTS §1·§1.1의 건별 승인을 따른다. 운영의 원래 함수 정의와 owner/ACL/security를 먼저 보관하고, 기존 이력을 보존하는 새 forward migration으로 적용한다. 기존 grant나 공개 보상에 소급 backfill을 하지 않는다. 원복도 저장한 정의로 새 보정 migration을 적용하며 이력 삭제·repair로 처리하지 않는다.
