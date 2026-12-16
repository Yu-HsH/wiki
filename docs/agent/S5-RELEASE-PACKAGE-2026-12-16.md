# S5 메모리·시간 개선 패키지 검증

2026-12-16 KST. 이 문서는 선택된 A+C+D+E / auto와 STATE·trap·terminal 전제 수정을 실제 정방향·역방향 마이그레이션으로 검증하는 기록이다. 연결 풀 4의 운영 채택은 별도 결정이며, 앞선 자연 혼합 경기의 미충족 판정은 유지한다.

## 현재 범위

- 사용자 승인: 앞선 조사와 선택 결과에 따라 구현·검증을 진행한다. 조사 브랜치와 폐기 가능한 CI 환경에서 적용·복구, 실제 브라우저, 제한된 동일 부하를 검사한다.
- 기준 소스: `51832f29c2c443380fc94a0b61048998d5123dfc`. 운영 main은 `e16028f4fdf6ab328bd10c7b0c5484f618330054`로 별도 확인했다.
- 운영은 읽기 전용으로만 확인했다. PostgreSQL 17.6, 이력 78개, 마지막 `20261210160548`, `plan_cache_mode=auto`, `shared_buffers=224MB`다. DB 역할 설정에는 Data API pool 값을 명시한 행이 없어 실제 운영 요청 풀 상한을 이 조회로 확정하지 않는다.
- 기존 변경 대상 12개 함수의 정의와 소유자·권한이 검증 기준에 맞고, 추가 대상 보조 함수 4개는 없다. 새 패키지는 실험 SQL의 격리 가드를 고치지 않고 별도로 작성한다.
- CLI 2.114.0의 `migration new`로 정방향 `20261216124839_s5_memory_latency_release_v1.sql`, 역방향 `20261216124842_restore_s5_memory_latency_db78_v1.sql`을 생성했다. 검증 경로는 이력 78→79→80이며 기존 이력 삭제·수정은 하지 않는다.

## 검사 계획과 판정 분리

| 검사 | 목적 | 첫 실행 전 상태 |
| --- | --- | --- |
| PCK | 제한된 postgres 역할로 실제 적용, 실패 주입의 원자성, 관련 DB 회귀, 새 역방향 마이그레이션으로 원래 정의·권한 복구 | 준비 |
| BSF | 현재 main 프론트와 새 DB 패키지의 실제 duel 및 S5 3·4·8명, 모바일 화면·F5·복구·완주·재경기 | 준비 |
| P4S/P6S | 새 제어 부하 계측기의 연결 4/6, 2방×8명 60초 연결 확인 | 준비 |
| P4L/P6L | 앞선 짧은 검사가 통과하면 동일한 공격·방어 작업으로 연결 4/6, 2방×8명 20분 비교 | 미실행 |
| B8L | 별도 DB에서 빌드된 main 프론트의 8명 15분 실제 브라우저 lifecycle·완주·재경기 | 미실행 |

모든 실행에서 실제 설치된 16개 함수와 메타데이터·권한·이력을 다시 확인한다. 저장된 설치 영수증만으로 설치 상태를 인정하지 않는다. 실패 실행도 보존하고, 작업 시작 전 컨테이너 시작 장애 이외에는 같은 실험을 유리한 결과가 나올 때까지 반복하지 않는다.

## 제어 부하의 범위

자연 지급된 미사용 grant의 종류·기본 등급만 격리 fixture에서 한 번 정한다. 새 grant 생성·추가 보급·소모 기록 초기화·재사용·손패 강제 제거·시계 변경은 하지 않는다. 실제 공개 명령으로 일반 먹물 공격과 패링·정정을 수행하며, 지급·배정·소모 원장과 정확한 동작 수를 기록한다. 이동·상태 조회·Realtime도 동시에 진행한다.

이는 동일한 일반 공격·방어 작업에서 풀 대기를 비교하기 위한 별도 검사다. 자연 아이템 추첨 결과가 아니며, 강화 룰렛의 자동 효과·보상까지 포함한 지속 혼합 부하 기준을 대체하지 않는다. 과거 LE8F의 3개 방·분 커버리지 부족은 그대로 유지한다.

## 브라우저 기준

조사 브랜치의 유일한 제품 프론트 차이는 `GroupItemsJungle.jsx`의 memoization이다. DB 패키지 검사는 CI checkout에만 `scripts/s5-load-main.patch`를 적용해 현재 main blob `55b5d6f6b6f9a19a1a29e44c65a2838d40332c3d`와 대조한다. 이 프론트 파일을 되돌리는 제품 소스 커밋은 만들지 않는다.

일반 브라우저 검사는 기존 개발 서버 하니스를 유지하고, 지속 검사는 빌드 산출물을 사용한다. 두 검사는 고정 문서 fixture 충돌을 막기 위해 별도의 폐기 가능한 DB에서 실행한다. 외부 Wikipedia 통신·운영 장비의 최대 수용량은 이 검사의 범위가 아니다.

## 첫 실행 전 확인

격리된 main 프론트 작업 사본에서 `npm test` 985/985, 빌드 exit 0을 확인했다. 이 결과는 새 DB 패키지의 통과 판정이 아니다. 새 SQL·계측기·브라우저 계약의 실제 CI 결과는 이 문서에 이어 기록한다.

`main`·운영 DB·운영 설정·게임 규칙은 변경하지 않았다.

## 첫 CI: 준비 단계 실패 보존

커밋 `c97fd401a7aa88921e6d5dc688173a6ccf733e64`, Actions `49803342529`에서 경기 요청 전 준비 실패를 확인했다. PCK/P4S/P6S는 함수 소유자 역할의 `public` 스키마 CREATE 권한이 없어 적용 트랜잭션이 실패했다. BSF는 DB78 적용 뒤 풀 설정 가드가 명시적인 릴리스 브라우저 J 셀을 허용하지 않아 멈췄다. 모든 경기·브라우저 결과는 미실행이며 성능 표본으로 포함하지 않는다.

실패 ZIP 3개는 GitHub가 제공한 SHA-256 digest와 대조해 원본으로 보존했고, 아티팩트 생성 전 실패한 BSF는 작업 로그를 보존했다. 적용 스크립트는 트랜잭션 안의 일시적 스키마 권한과 정확한 복구를 검증하도록 고치며, 풀 설정 가드는 릴리스 패키지·브라우저 변형·풀 6이 명시된 J 셀만 허용하도록 범위를 한정한다. 함수 본문과 이미 등록한 작업량·판정 기준은 유지한다.

## 수정 후 적용·복구와 60초 제어 부하

커밋 `7eb0c7b4e0f4ed4eba14faa36afb0455f399f60d`, Actions `49804945930`.

- PCK: 실제 CLI 이력 78→79→80, 함수 수 285→289→285, 설치 함수 16개와 의존 함수 45개 검증, 실패 주입·반복 거절 8개, pgTAP 42파일·1,740검사 및 정확한 함수·권한 복구 통과. 원본 전체 카탈로그는 RUNNER_TEMP에만 있었으므로 독립 감사는 고정된 실행 소스와 성공 영수증을 확인한 것이며, 미수출 원본을 별도로 재계산했다고 주장하지 않는다.
- P4S/P6S: 두 방×8명, 각 조건에서 먹물 24·패링 16·정정 8의 총 48개 자연 지급 grant 소비와 참가자당 7회·총 112회 이동을 원장으로 확인했다. 같은 소스·패키지·계획·아이템/이동 strata이며 HTTP·STATE·Realtime·수집 오류, OOM·max 이벤트, 카탈로그·스키마·정리 불변 검사가 모두 통과했다. 실제 HTTP 설정은 auto/2184kB/224MB였다.
- 60초 관측: 풀4/6의 활성 메모리 최고 292.277/333.777MiB, 일반 이동 준비 중앙값 56.527/33.138ms, p95 76.052/57.503ms. 풀4가 느린 결과도 보존했다. 둘은 짧은 연결 검사이고, 긴 비교 감사기는 의도적으로 smoke를 장시간 합격으로 인정하지 않는다.
- 수락한 작업량은 같지만 실제 활성 HTTP 수는 3,045/3,037로 약간 달랐다. 동시 조회 병합과 독립 실행기의 차이까지 바이트 단위 동일 요청이라고 주장하지 않는다. 추가 제어용 SQL 연결 1개의 비용은 양쪽 모두 포함됐다.

## 사전 등록된 장시간 검사

앞선 적용·복구, 두 제어 smoke, full browser 검사 통과를 확인한 뒤 `[s5-release-long]`으로 다음 세 작업을 각각 독립 DB에서 한 번 실행한다.

| 셀 | 코드·설정 | 작업 |
| --- | --- | --- |
| P4L | 같은 A+C+D+E/auto, 요청 풀4 | 2방×8명, 자연 20분 시계, 고정 일반 공격·방어 |
| P6L | 같은 A+C+D+E/auto, 요청 풀6 | P4L과 같은 계획과 수락 작업량 |
| B8L | 같은 패키지, 실제 main 프론트, 요청 풀6 | 독립 브라우저 8개, 15분 지속·복구·완주·재경기 |

P4L/P6L은 각 먹물 384·패링 192·정정 192의 768개 소비, 일반 이동 2,336회, 마지막 자연 보급 16개 미소비, 참가자별 결과 한 건을 요구한다. RNG·원래 게임 시계·보급 간격은 바꾸지 않는다. 이 결과가 통과해도 일반 먹물/패링/정정 범위의 합격이며, 자연 강화 룰렛의 이전 커버리지 미충족과 운영 풀4 보류는 자동 해제하지 않는다. 짧은 실행의 불리한 시간 관측도 삭제하지 않는다.

## 실제 main 프론트 브라우저 검사 통과

같은 `49804945930`의 BSF가 완료됐다. 앞뒤 두 체크포인트에서 main frontend blob `55b5d6f6b6f9a19a1a29e44c65a2838d40332c3d`, 패키지 `f6f0eeb3f179fe3e31792782fb87a55cc0a051a658d7f72990638f4e44c3e02d`, 이력 79, 함수 16개·의존 함수 45개와 메타데이터가 같았다. JS 985개·빌드 및 duel2, S5 3/4/8인, 320/360/390/430px 화면, 실제 WSS 이모티콘, 자연 보급, 목표 완주, 결과·XP·재경기·새로고침 검사를 통과했다. 종료 뒤 복구도 이력 80과 원래 285개 함수·권한으로 검증했다.

복구 검사는 240.613초 동안 상태 응답을 막고 503을 4회 주입했다. 차단 해제 뒤 3.527초 만에 복구했다. 목표 이동 완료 242.020초 뒤의 242.170초 요청에서 HTTP200 본문 읽기 실패 1개가 기록됐으나, 이는 완료 후 관측이며 의도적인 차단 구간의 실패와 구분한다. 전체를 네트워크 오류 0이라고 요약하지 않는다. 결과·XP와 재경기 검사는 모두 통과했다.

네 선행 작업의 실제 통과와 원자료 감사가 완료돼, 위의 사전 등록 장시간 세 조건을 실행한다. 패키지와 드라이버는 수정하지 않고 이 결과 문서만 갱신한다.


## B8L 실패 원인 및 검사기 수정 준비

기준 `e30845dae316d776a36797cdf4b72423a9e217fc`, Actions `49807639421`, B8L job `153455913861`.

원본 15분 검사는 `PLAYER_5_WORKLOAD_TIMEOUTERROR`로 69.113초에 종료됐다. `link_index` 아이템의 실제 화면은 버튼 `링크 목록 열기`를 정상 표시했지만 검사기는 visible `.gip-panel`에서 정확히 `사용하기`만 찾았다. 실제 UI의 `itemRaceActionLabel`에는 검색창/링크 목록/현재 문서 저장/설치할 링크 고르기/패링 등 개별 이름이 있다. 보존한 선수 5 화면·원자료와 제품 소스를 대조해 확인했다. 이는 **검사기 접근 이름의 불일치**이며, 이 실패를 생산 UI/DB 결함 또는 성공한 15분 검사로 바꾸지 않는다. 실제 STATE 504/504, 이동 32회, 수락 아이템 명령 14회는 실패 전 관측이다. 15분 checkpoint·장애·완주 및 재경기 미완료다. 패키지 역방향 적용과 정확한 카탈로그·권한 복원 78→79→80은 통과했다. artifact SHA-256 `a7814faa5703e31baa4f07f1f645c9265af2f58b09c6312735e1ffe9ba3ea9b0`.

수정은 검사기에 한정한다. `sustainedItemUseButton`은 제품 UI와 동일한 action label 함수를 호출하며 role/button/name/exact를 유지한다. 누락·잘못된 action·타임아웃을 완화하거나 임의 버튼을 클릭하지 않는다. 17개 아이템의 정확한 action locator 회귀와 전체 JS 1002/1002를 해당 미커밋 작업 트리에서 검사했다(2026-12-16). 고정된 패키지 SHA는 `f6f0eeb3f179fe3e31792782fb87a55cc0a051a658d7f72990638f4e44c3e02d`로 유지된다.

`[s5-release-sustained]` 선택자는 P4L/P6L을 다시 시작하지 않고 수정한 B8L만 실행하기 위한 것이다. 실행 시 원본 실패와 구분하며 승인된 900초, 동일한 UI/복구/완주 기준, 원래 추첨 및 게임 규칙을 유지한다. 유리한 결과를 얻기 위한 동일 소스 재시도는 하지 않는다. 최초 장시간 두 제어 셀은 원래 소스·원래 판정으로 보존한다.


## P4L/P6L 원래 제어 장시간 비교 모두 미충족

동일 `49807639421`/`e30845d`, source·package·plan SHA 일치. 두 실행 모두 자연 20분을 완주하지 않고 19번째 보급 라운드(인덱스 18)에 중단됐다. 18개 완료 라운드에서는 아이템 288개씩 수락했다. 최종 수락 P4L 303 (304 제출, PARRY_CLOSED 1), P6L 299 (303 제출, PARRY_CLOSED 4 및 pending warning 미관측 1). 일반 이동 수락 898/896. DB 활성 memory.current 표본 최고 313.211/362.824MiB, cgroup OOM/kill/max 이벤트 및 collector 오류 0. HTTP 상태·문서 이동 준비 중앙 39.954/49.410ms, p95 125.901/220.322ms는 각각 실패 시점까지만의 다른 모집단이다. 예정 768개 아이템/2336회 이동 및 모든 종료 검사 기준은 미달이며, 독립 감사기는 둘 다 실패했다. 패키지 CLI 역방향 복구와 원래 권한/catalog 확인은 둘 다 성공했다.

검사기의 `Promise.all(attacks)`는 8개 공격의 `perform` 완료를 기다리고 이후에야 8개 방어의 STATE 조회 및 반응을 시작한다. 실패 라운드의 공격 barrier 988/1362ms. P4L의 유일한 거절은 warning을 본 시점에 75ms가 남고 action 응답에 268ms가 걸렸다. P6L의 네 거절은 제출 시 남은 시간이 75/9/16/-11ms였고, 한 참가자는 pending warning을 받지 못했다. 실제 응답 수치만으로 DB가 정확히 언제 명령을 수신/잠금 획득했는지는 확정하지 않는다. 전역 barrier와 혼합 요청 지연이 함께 영향을 줬을 가능성이 있어 같은 조건의 유리한 결과를 찾는 반복이나 규칙·시간창 확장은 하지 않는다.

다음 진단 후보: 공격 wave·자연 보급/효과/경기 시계·공개 API·수락 수·패링 시간창은 그대로 두고, 상대별 실제 경고를 즉시 독립 관측하도록 검사기만 분리. 경고 관측→제출→서버 영수증 시간과 상태 조회/대기·실패 코드를 명시 기록하고 원래 barrier 조건과 짧은 집중 원인 검사를 먼저 대조한다. 이 새 진단은 기존 P4L/P6L 합격으로 치환할 수 없으며, 실제 지연으로 창을 넘긴 요청을 수락 처리하거나 재시도하지 않는다. 자연 강화 룰렛 커버리지와 운영 풀4는 계속 보류한다.


### 승인 후 재개: 별도 B8L 시작 실패 및 패링 진단 사전등록

- `528264c0d2d27ddc63192f1f2d7cb4a17c758557` B8L-only Actions `49820477878`: locator 17개/source 확인 성공, 실제 DB77 시작 단계 registry rate exceeded → 54322 bind 충돌 → 기존 retry의 `rg` 미설치로 실패. 제품·패키지 workload 미실행. 과거 B8L 원본 실패 및 그 증거는 보존한다.
- 기존 startup-only retry 분기 `grep -Eq`, registry rate exceeded 명시적 분류 및 CI matrix 최대 동시 2개. 이 단계는 실험 시작 전이며, 실제 workload는 retry하지 않는다.
- 새 진단 `[s5-release-parry-diagnostic]`: B8L + Q4G/Q4P/Q6G/Q6P. 각 Q는 고정 60초 (3 round, 48 item, 112 movement, 2×8명, pool4/6) 동일 plan SHA. G=기존 8 공격 완료 장벽, P=각 공격의 동일 승인/후속 refresh 완료 이후 상대의 기존 STATE 경로 시작. Correction round는 공통으로 전체 공격 완료 후 가장 늦은 due+100ms를 기다린다. 공격 제출 시각, 게이트, recipient, 아이템, 1회 제출, 실제 warning/child/grant, 서버 due, ledger 및 이동 검증은 그대로다.
- 새 per-pair 증거: 공격 시작/완료, 전체 공격 완료, 방어 STATE 시작/완료, warning 존재와 canParry, due/관측/제출/완료, 결과; 실패하면 기존 raw command/receipt와 함께 보존. Pair arm은 다른 pair의 in-flight 작업을 끝까지 수집하되 재시도 없이 실패를 전파한다. 5개 단위검사는 global barrier, 독립 반응, 공격 실패 시 방어 금지, 방어 실패/no retry, plan 일치 확인.
- **선택 불가/진단 전용**: Q 셀은 게임 규칙/시간을 바꾸지 않고 60초 gate를 통과하는지 확인하는 별도 실험이다. P4L/P6L 20분 실패는 현재 판정. 서버 실제 수신/잠금 시점 및 ~7.5분 이후 누적 부하와 동일한 재현은 하지 못하므로 Q 결과로 장시간 성공 또는 원인 확정 주장을 하지 않는다. Pool4/운영 승인 HOLD.


### 원본 장시간 패링 추가 authority receipt 감사 (같은 원자료, 새 workload 아님)

`49807639421`의 양쪽 원본 actionReceipts/commands/http를 실제 childId/requestId/receiptId로 결합했다. P4 80 제출(수락79/거절1), P6 79 제출(수락75/거절4); 제출된 미결합 없음, 제출하지 못한 warning 1개 별도. 수락154 모두 server authorityReceivedAt < attack dueAt, 거절5 모두 authorityReceivedAt >= dueAt.

| pool | group/target | client submit시 남은 ms | 자기 공격 완료 이후 전역 대기 ms | 서버 판정 - due ms |
|---|---|---:|---:|---:|
| 4 | 1/0 | 75 | 593 | +1.140 |
| 6 | 0/0 | 16 | 858 | +85.446 |
| 6 | 0/1 | 9 | 1321 | +82.255 |
| 6 | 1/0 | -11 | 1148 | +32.194 |
| 6 | 1/2 | 75 | 1000 | +78.235 |

이 5쌍은 자기 공격 완료 시 due까지 1016~1467ms 남았지만 전역 장벽과 후속 STATE 처리로 창이 소진되었다. 별도 P6 missing warning 쌍은 자기 완료 시 306ms 남고 전체 장벽까지 134ms. Global 지연이 큰 후보임을 보여주나 pair가 원래 모든 거절·미관측을 구제했을 것을 증명하지 않는다. SQL의 manual dispatch 함수가 session lock 뒤 v_now를 정하고 due<=v_now를 먼저 resolve하므로 거절된 판정은 SQL 경계와 일치. HTTP 수신/풀 admission/lock wait를 별도로 측정하지 않으므로 단정하지 않는다.

새 커밋 `4b6b6c84bf199b5273babd6d4c80ca6c51e4a201`, CI `49821107275`의 B8L/Q4G/Q4P/Q6G/Q6P 실행 중. 로컬 JS1007/1007, locator/parry-wave22/22, 과거 P4S/P6S 새 auditor 재감사 PASS. 제품/SQL 변경 0. startup 통과는 실제 플레이 합격 아님.


### B8L 두 번째 실제 실패와 동적 경고 locator 수정

`49821107275` B8L artifact `959522c0609cadc56e7e15ad1637a7187bf909721d285ba11a8a08a6a8db7f2e` digest/CRC 검증. 8인 active/lifecycle preflight PASS 후 40.960초에서 QA5 `incoming-warning`의 `locator.getAttribute` 30초 timeout으로 실패. 이전 item accessible label과 다른 실패 위치다. STATE 461/461 정상, 일반 이동35, 수락 item17, scope/unreadable0. CLI apply/restore 및 ACL/catalog 78→79→80 PASS. 15분/완주/장애주입 미완.

검사기 `react`에서 원인인 비원자적 isVisible→getAttribute를 제거한다. DOM을 한 번 읽어 실제 visible/enabled child를 획득하고 고정된 childId에 기존 1200ms click. dispatch가 없고 click 자체 timeout이며 경고가 만료/사라졌을 때만 별도 skip count, 여전히 활성 경고·dispatch 후 timeout·기타 실패는 보존. 6개 관련 단위검사, 전체 JS1013/1013. 제품/게임 규칙/판정 기준 변경 없음. 새 B8L-only CI.

Q4G 60초 결과(동일 Actions): artifact digest `fca53620b02acffbd08e097bba60a1b94c609cb13f56418cf7c68f2ad1c76129`, 독립 raw audit PASS, 48 아이템 / 112 이동 / 16 패링, 경고 미관측0/closed0, 자기 공격→방어 STATE 중앙58.5ms / p95 164ms, 방어 STATE 중앙51.5ms, 제출 잔여시간 중앙1195.5ms; DB active peak 292.922MiB. Q4G 단독 통과 = 60초 global smoke, 원래 장기 실패 수정/풀 선택 근거 아님.


### 49822712134: 미완료 baseline과 새 preflight 강화

`9ca1cd2`의 B8L이 8인 playing/native capability까지 통과한 후 12초 실제 freeze preflight 보존 assertion에서 실패했으며 실제 15분 workload clock 이전이다. 원본 before title=현재 문서/readOnly=true/pathHead=실제 시작 문서, after title=pathHead/readOnly=false. route digest와 길이1, STATE progressVersion0/moveCount0, native sameDocument/전체 frame navigation0 모두 일치한다. 아직 로딩 중인 placeholder가 before baseline이었다. 이는 관찰된 차이를 설명하지만 실제 제품 recovery 전체 합격을 증명하지 않는다. 원본 artifact digest `c9c5cc1fedd38e7f001fc348e6464fb2f941d2cf98284e8eda9a75f7b3a08617`, 복구 exact PASS. 경고 locator 수정 경로는 실행되지 않았다.

freeze 이전 실제 문서/route 일치·playing·visible·not readOnly·not reconnecting·유효 digest를 최대30초 이내 엄격 확인한다. 최초/최종 sample과 대기횟수/시간 보존, 못 얻으면 실패. 12초 freeze 및 복귀 후 article/path digest와 authoritative progress/move 불변·healthy 조건 유지, ready 조건 추가. 관련31/31/전체1016/1016. 별도 B8L-only CI, 제품/SQL/시간/장기 합격기준 변경 없음.

Q 비교: Q4P raw artifact `43e43d8d9fbe7ecb2bc484671a25482bddca6b5985b6b80e01dab4f126f8391e`; Q6G `4be03cae929587322c80ba9e4f50ecab99aa46a3415608705bf6f8d413e9cbe0`. 60초 Q4G/Q4P 동일 strata/패키지/plan 각각 PASS. 관측된 전역 대기 중앙58.5→0ms, STATE 읽기 중앙51.5→35.5ms, 마감 slack 중앙1195.5→1367ms·최소913→1263ms, server logical min margin888.846→1208.339ms, 전체 완료 전 방어 읽기14/16; peak DB292.922→295.227MiB. Q6G 48/112/16, 중앙32ms 대기, 제출 slack1361ms·최소1307ms, DB peak335.516MiB. Q6P 결과 대기. 원래 round18 실패를 재현하지 않은 60초 진단으로서 운영 및 장시간 판정 HOLD.


### 4개 Q 셀 최종 원자료 확인

`49821107275`, Q6P digest `6ecc88d1d174e229eedcc01538f8a7a3fc6d7e0d64a7654b6eb77a66ecf450d8`. 네 Q 모두 단독 CI+독립 audit PASS, 동일 source/package/plan/실제 strata 48/112(패링16)×4, warning 누락/closed 없음, 복구/권한 exact PASS. enclosing workflow는 B8L 실패로 failure.

| cell | own attack complete→defense STATE median ms | defense STATE median ms | submit slack median/min ms | authority min margin ms | active peak MiB | move doc ready median/p95 ms |
|---|---:|---:|---:|---:|---:|---:|
| Q4G | 58.5 | 51.5 | 1195.5 / 913 | 888.846 | 292.922 | 57.060 / 230.896 |
| Q4P | 0 | 35.5 | 1367 / 1263 | 1208.339 | 295.227 | 42.684 / 63.401 |
| Q6G | 32 | 25 | 1361 / 1307 | 1277.959 | 335.516 | 43.361 / 66.975 |
| Q6P | 0 | 57 | 1344.5 / 1258 | 1227.023 | 335.695 | 61.260 / 106.297 |

Pair arms 모두 14/16 대상이 전역 공격 완료 이전 방어 STATE 읽기 시작. 전역 대기 제거는 입증되었고 pool4 slack 개선; pool6은 STATE 읽기 지연 증가와 slack/movement 악화도 관찰되었다. 60초 독립 runner 1회씩이므로 causal effect size 또는 20분 안정성을 확정하지 않는다. 19번째 natural supply까지의 누적 부하를 별도 긴 pair 진단으로 검증할 필요가 있다. 원래 장시간 failure 및 pool4/운영 배포 보류 유지. `6414ae815054b536059133d5068a4e59d489c68f`의 B8L-only `49824029314` 진행 중, 새 12초 freeze 전 baseline 조건 강화 반영. 1016/1016 로컬 test, 이번 제품·SQL 변경 0.
