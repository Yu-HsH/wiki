# Duel v4 재경기 목표 초기화 검토 후보

2026-11-29 KST. 기준 소스 `ed472ab6da4089d1928a27dfd839638f9003fce3` (운영 main `2eb9be4`와 앱·서버 코드 동일). **운영 적용 전 검토 후보이며 root migration 이력에 포함하지 않는다.**

## 원인과 수정 범위

[`duel_v4.run_command`](../../supabase/migrations/20261120104117_duel_items_v4.sql)의 `rematch` 분기는 새 `duel_v4.rooms` 행을 만들면서 `target_id=room.target_id`를 복사한다. 프런트의 [`DuelV4Page`](../../pages/DuelV4Page.jsx)는 `Match key={roomId}`로 재경기마다 새로 마운트되고, [`ItemDuelTarget`](../../components/wiki-race/ItemDuelTarget.jsx)은 서버가 반환한 목표를 표시한다. 따라서 이전 목표 표시는 클라이언트의 오래된 입력값이 아니라 서버가 의도적으로 넘긴 값이다.

[`candidate.sql`](candidate.sql)은 **신규 재경기 INSERT 한 곳에서 target_id 복사를 제거**한다. 새 방은 초기 target이 null인 정상 준비방이 되고, 기존 서버 검증에 따라 목표를 선택하기 전에는 일반·예약 시작 모두 `DUEL_V4_START_NOT_READY`다. 새 목표를 고르면 기존 시작 절차를 사용한다. API·테이블·권한·소유자·함수 실행 권한은 추가하지 않는다.

이 변경은 새 방을 만드는 분기에만 적용된다. 동일 요청 재전송, 이미 만든 재경기 재참가, 새 목표 선택 뒤 재전송에서 목표를 다시 지우지 않는다. 기존 대기방이나 종료된 경기·결과·XP 데이터도 수정하지 않는다. 이미 생성된 기존 재경기 방은 현재 선택을 보존하므로 새 방의 초기화와 구분한다.

그룹 S5는 이미 새 room/member를 생성하고 후보·READY를 복사하지 않는다. [`ProductGroupItemsRoute`](../../components/group-items-jungle/ProductGroupItemsRoute.jsx)도 사용자·방 ID로 리마운트된다. 기존 [S5 브라우저 회귀](../../scripts/verify-s5-duel-v4-browser-ci.mjs)는 신규 room, 단독 host, 합류 후 후보·READY 0, 재선택·준비·시작과 이전 결과·XP 불변을 검사한다. 이 후보는 그룹 서버를 변경하지 않는다.

## 적용 방어와 검증

후보 SQL은 최신 함수 원문에 예전 INSERT가 정확히 한 번 나타날 때만 적용된다. `CREATE OR REPLACE` 전후 owner·ACL·security mode·search_path·volatility·parallel 속성의 일치를 확인하며, 전제가 다르면 트랜잭션이 실패한다. 호출자에게 새 권한을 부여하지 않는다.

[`regression.sql`](regression.sql)은 disposable local PostgreSQL의 public RPC로 다음 동작을 확인하고 모든 fixture를 ROLLBACK한다.

- 실제 목표 도달로 원본 경기 종료 후 새 재경기 생성.
- 생성자·참가자 STATE의 목표가 null이고, 목표 선택 전 일반/예약 시작 거부.
- 새 목표 선택 후 시작·새 초기 보급.
- 동일 요청 receipt 재전송, 중복 재경기 요청과 참가가 같은 방을 반환하고 새 선택을 보존.
- 원본 코스·종료 정보·match_history·XP의 전체 JSON 불변.
- 기존 참가자가 아닌 사용자의 코드 추측 참가/재경기 요청 거부.

실행할 때 `PGOPTIONS='-c app.duel_rematch_review=local-only'`가 필요하다. candidate는 `--single-transaction -v ON_ERROR_STOP=1`로 적용하고, pgTAP 결과에 실패 단언이 없는지 확인해야 한다.

기존 [`duel_items_v4.sql`](../../supabase/tests/duel_items_v4.sql) 회귀는 재경기 목표를 명시 선택하도록 바꾸어 기존 75개 DB와 새 후보 모두에서 실행할 수 있다. 단언 수는 91→92다. 기존 브라우저 회귀도 새 목표를 명시 선택하고 종료된 원본 목표가 보존되는지 확인한다. 후보 CI에서 `DUEL_REMATCH_TARGET_RESET_REVIEW=1`을 주면 빈 목표·시작 비활성·F5 뒤 빈 목표·참가자 STATE·화면 캡처까지 추가로 검사한다.

## 운영 적용·복원 계획 — CI 통과, 운영 승인 대기

아래는 향후 승인할 작업의 범위다. **운영 적용 승인·실행은 없으며, 격리 후보 DB·브라우저 검증은 모두 통과했다.** 최종 source `d31ba7557d21126d422976e1052ef4e62a8d9cfa`의 실제 checkout `9de342a1b05758d8e48853d3c909660d668f7953`과 동일 tree `e9a54300cc864ace07d31d00cf6d53eacd3a4899`를 확인했다. [통합 검증 보고서](../../docs/qa/POSTRELEASE-FEEDBACK-2026-11-29.md)와 [실제 후보 summary](../../docs/qa/assets/pr72-rematch-target-summary.json)에 source·job·artifact를 기록했다. 전용34, 전체 pgTAP 41파일/1729검사, 실제 v4/S5 브라우저와 원본 함수 복원 연습을 통과한 동일 후보만 적용 대상으로 삼는다.

현재 CI는 기존 migration **75개 위에 함수 후보만 적용**하며 이력은 75개로 유지한다. 이는 운영 migration 등록 검증과 다르다. 운영 반영을 승인하면 검증한 SQL과 동일한 내용의 **새 forward migration 한 개**로 등록하여 기존 75개를 보존하고 76개로 늘리는 방식으로 준비한다. 기존 파일 수정, 이력 삭제·repair 또는 기록 없는 운영 함수 교체는 하지 않는다. 새 migration의 버전·원문 해시와 적용 후 이력 검증은 실제 적용 기록에 남긴다.

| 고정 기준 | 값 |
| --- | --- |
| candidate.sql SHA-256 | `f325562ca88971c0500fb7d77f3f1a53921e24725aac6925f00582cb1ca8aff8` |
| 운영 함수 원문 SHA-256 | `c577cd5fc56ddb1f3e426fc714aafeb4a7af7973a5648c8f2ba7840008a8edc9` |
| 운영 읽기 기준 | [production-readonly-20261129.json](production-readonly-20261129.json)의 project·migration·함수·권한 정보 |
| 적용 후 기대 함수 SHA-256 | `d8df2a7fc4c7ddf122a25a47456897f91961026dc1f2965edbaf89b0f6fe5f73` — 실제 CI summary의 `candidateFunctionSha256` |

### 적용 순서

1. **대상과 근거 확정:** CI 통과 source와 후보 파일 해시를 고정하고 DB 적용 범위에 대한 별도 승인을 받는다. 적용 직전 운영 메타데이터 SELECT로 project `ctdpyrmitljgrcgfvndn`, migration 75개/최신 `20261128075609`, 위 함수 exact SHA, 목표 복사 anchor 1회, owner `postgres`, ACL `{postgres=X/postgres}`, invoker, 빈 search_path를 읽기 기준과 다시 대조한다. 다른 값이면 적용을 중단하고 변경 원인을 먼저 검토한다.
2. **원본 보관:** 해당 운영 함수의 `pg_get_functiondef` 원문과 owner·ACL·security·config·volatility·parallel 메타데이터를 복원용으로 보관한다. 원문의 개행 등을 정규화하지 않고 SHA를 다시 계산해 위 운영 SHA와 일치시킨다. 과거 migration의 함수 본문을 복원본으로 대신 사용하지 않는다.
3. **단일 트랜잭션 적용:** 승인한 forward migration 경로에서 SQL 오류 시 즉시 실패하도록 하고, 같은 트랜잭션 안에서 적용 전 exact SHA를 다시 검사한 뒤 고정된 `candidate.sql` 내용만 실행한다. COMMIT 전에 전체 함수 정의가 원본의 검토된 INSERT 한 곳만 바뀐 결과인지, 함수 SHA가 CI 기대값과 같은지, 위 보안·실행 속성과 다른 함수가 보존됐는지 확인한다. 하나라도 불일치하면 ROLLBACK한다. 적용 후 기존 migration 75개가 그대로 있고 승인된 신규 이력 한 개만 추가됐는지도 확인한다. 테이블 데이터 보정, Edge·환경 변경, 기존 migration 수정은 적용 범위에 없다.
4. **적용 후 확인과 프런트 순서:** 새 연결의 메타데이터 SELECT로 COMMIT 결과를 다시 확인하고 실제 hash·시간·source를 보고서에 남긴다. 운영 테스트 경기/RPC는 별도 승인 범위에서만 실행한다. 권장 순서는 **CI 근거 확정 → DB 후보 별도 승인·적용·확인 → 프런트 변경 별도 승인·main merge·배포 확인**이다. 키온 배치 프런트 변경은 이 함수와 독립적이며, 프런트 merge/배포가 이 검토 후보를 운영 DB에 적용하지는 않는다.

적용 이후 **새로 생성하는 v4 재경기 방만** 목표 미선택으로 시작한다. 이미 존재하는 대기방·재경기에서 선택한 목표, 종료된 원본 경기의 코스·결과·XP는 그대로 유지한다. 그룹 S5 서버와 방어 아이템 지급 정책도 이 적용 범위에 없다.

### 복원 순서와 한계

- COMMIT 전 실패는 해당 트랜잭션 전체를 ROLLBACK한다. 성공 후 복원이 필요하면 현재 함수가 적용 후 기대 SHA/보안 속성과 일치하는지 먼저 확인한다. 이후 다른 변경이 있으면 저장된 원본을 덮어쓰지 않고 다시 검토한다.
- 승인된 복원은 **보관한 운영 원본 함수 정의 하나를 `CREATE OR REPLACE`하는 보정 forward migration의 단일 트랜잭션**으로 수행한다. COMMIT 전에 원문 SHA가 `c577cd5f…8edc9`로 돌아왔는지, 전체 보안·실행 속성이 원본과 같은지 확인한다. 기존 적용 이력은 삭제하거나 repair하지 않는다. 후보 함수의 적용·복원 모두 DROP이나 권한 재부여를 필요로 하지 않는다.
- 복원은 이후 생성하는 재경기의 목표 복사 동작을 원래대로 되돌린다. 적용 중 생성된 방의 null 또는 새로 선택한 목표를 일괄 변경하거나 방·결과·XP를 삭제하지 않는다. 프런트 배포 복원은 별도 배포 절차이며 이 함수 복원에 포함하지 않는다.

## 확인 상태

- 2026-11-29 **22:29:53.518113 KST** 운영 함수 메타데이터 SELECT에서 migration75·최신20261128075609, 목표 복사 anchor 정확히 1회, invoker/빈 search_path/기존 owner-only ACL을 확인했다. 경기 RPC·사용자 데이터 조회·쓰기 없이 함수 exact SHA-256을 확보했다. [읽기 전용 관측 JSON](production-readonly-20261129.json). 적용 직전에는 다시 대조한다.
- 로컬 `node --check scripts/verify-s5-duel-v4-browser-ci.mjs` 통과.
- 로컬 `node --test tests/rematchPrepRoom.test.js` 4/4 통과. 기존 일반 모드의 소스 계약 검사이며 새 후보의 실제 DB 실행 성공으로 대체하지 않는다.
- `git diff --check` 통과.
- 로컬에는 Docker·psql이 없어 격리 CI로 실제 PostgreSQL·Chromium 검증을 실행했다. [run 46269412941](https://github.com/Yu-HsH/wiki/actions/runs/46269412941) / job `141366841330`은 success이며, 전용34·전체1729·원본복원·빈 목표/F5/재선택/시작 및 S5 3/4/8인·4분복구를 통과했다. 첫 후보 run의 중도 취소와 구분하며 실제 source/checkout/tree·artifact는 통합 보고서를 따른다.
- 운영 DB·Edge·환경·경기 데이터 변경과 배포는 수행하지 않았다. 검토 브랜치 게시 및 CI 실행 결과는 통합 QA 보고서에서 별도로 기록한다.

Supabase 공식 함수 문서의 invoker·search_path 지침과 현재 저장소의 권한 계약을 따랐다: <https://supabase.com/docs/guides/database/functions>. SDK·CLI 버전과 API 사용법은 변경하지 않았다.
