# Lost-link 후보 계산 최적화 — 배포 검토 초안

**상태: V2 격리 검증 통과·운영 미적용·건별 승인 대기.** 2026-12-10 KST에 [run 48491110305](https://github.com/Yu-HsH/wiki/actions/runs/48491110305), source `6b3fa0dc2305672ec102c53790092a7bc191304b`, tree `2038e2cec5e53415c329c6469463e176ce2897ed`의 attempt6 결과를 반영했다. 원본 정의 기준은 `954064ba715d94f2d2da6b2114b7de994dab648a`다. 현재 V2 본문의 helper 동치성, 내부/HTTP 비교, exact apply/rollback 및 원본 복원이 격리 DB77에서 통과했다. **운영에는 적용하지 않았으며 운영 성능 개선을 검증한 결과도 아니다.**

## 1. 근거와 변경 범위

원본 집중 실험 [run 48483250773](https://github.com/Yu-HsH/wiki/actions/runs/48483250773)은 기준 `954064ba715d94f2d2da6b2114b7de994dab648a`, DB77, PostgreSQL 17.6, 4인, 문서당 870개 링크의 합성 fixture를 사용했다. 보존된 `report.json`의 함수 통계에서 반복적인 `course_document`/`s5_room_pages_v1` 호출이 lost-link 후보 계산의 주요 비용으로 확인되어 이 후보를 선택했다. 운영 지연 전체의 원인이나 운영 개선 폭은 이 결과만으로 확정하지 않는다.

### V1에서 확인한 것과 V2를 만드는 이유

V1의 보존 기준은 **attempt5**, source `3cc7d2d009319d17187ced224719fd0670162d89`, tree `a7ebb60313b723ff53a070e2178f3b7bf4496774`, 2026-12-10 KST다. 근거는 해당 실행의 `report.json` 및 독립 검산 산출물 `audit/audit.md`, `audit/functions.csv`다. 원본·후보 helper 배열 동치성 **68개 사례가 모두 일치**했고, exact apply/rollback 파일 리허설과 카탈로그 복원이 통과했다. 이 기록과 V1 해시는 아래에 남겨 V2 결과와 섞지 않는다.

| V1 관측 | 원본 | V1 |
|---|---:|---:|
| HTTP 성공·자동 효과 2개, 내부 SQL 중앙값 | 2,466.024ms | 2,065.428ms |
| 같은 요청 집단의 HTTP 중앙값 | 2,480.618ms | 2,080.685ms |
| 해당 집단의 룰렛 요청 수 | 4 | 4 |
| 계측된 직접 호출의 `course_document` 호출 수 | 14,839–20,932 | 49–52 |
| 계측된 직접 호출의 전체 `ink_s4_censored_v1` 호출 수 | 18,282–24,372 | 18,282–24,372 |

고정 부모 내부 비교 뒤의 4쌍에서 SQL 시간 감소율은 15.35–19.08%였다. 앞의 2쌍은 71.78%·59.00%로 더 컸으며, 해당 표본도 원본 결과에 보존했다. 초기의 큰 차이를 통상 개선율로 일반화하지 않는다. HTTP 집단은 서로 다른 임의 receipt의 유한 표본이므로 같은 요청을 짝지은 비교가 아니다.

V1의 계측된 직접 호출에서 lost-link helper 누적 시간은 여전히 471.584–665.241ms였다. `course_document` 호출을 줄여도 검열 helper 호출 수는 그대로였다는 것이 V2의 근거다. 검열 호출에는 다른 경로도 포함되므로 전체 호출 수를 lost-link 단독 수치로 해석하지 않는다.

V1은 목적지 관계만 materialize했고, planner가 검열 조건을 목적지 조인 이전의 전체 출구에 평가하는 것을 막지 않았다. **V2는 존재하는 목적지와 자기 문서 제외 조건까지 통과한 출구 관계를 한 번 더 materialize한 뒤 목표·검열을 검사한다.** 아래 attempt6에서 이 변경과 함께 검열 호출 수와 실행 시간이 감소한 것을 확인했다.

### V2 격리 검증 결과

근거는 **attempt6**의 보존된 `artifact/report.json`이다. 실행 기준은 source `6b3fa0dc2305672ec102c53790092a7bc191304b`, tree `2038e2cec5e53415c329c6469463e176ce2897ed`, [run 48491110305](https://github.com/Yu-HsH/wiki/actions/runs/48491110305)이며, 실행은 2026-12-10 **15:55:50–15:58:21 KST**에 완료됐다. 보고서 상태는 `completed`, 요청 오류와 수집 오류는 모두 없었다.

- **동치성:** 원본과 V2의 정렬된 전체 `text[]`를 명시적 시각에서 비교한 **68개 사례가 모두 일치**했다. `candidateDefinitionSha256`은 아래 V2 해시와 같고, 검증 transaction rollback 및 전체 fixture 복원도 확인됐다. 이는 helper 출력의 동치성 검증이며 임의 child/reward UUID까지 포함한 전체 응답 JSON 동일성 주장은 아니다.
- **정확한 배포 파일 리허설:** 현재 `proposed-apply.sql`과 `proposed-rollback.sql`이 격리 DB77에서 통과했다. 적용 파일 SHA256은 `44ebfc8418d43dfbb21689dbefe7e0932326392e479545d2237b5250ca43d7de`, 복원 파일은 `4485de2f35b6232b4187fe6e20aa8ff9dfe6ef14d4841984bbe5cee7533ffeab`다. 변경 함수가 helper 하나인지 확인했고, 원본 전체 정의·`pg_proc`·OID 및 전체 함수 카탈로그가 복원됐다.
- **비교 표본:** 고정 부모 내부 실행은 all/none 계측 조건을 포함해 12건, 원본 public action을 호출한 HTTP 관측은 48개 구간·144개 요청이다. 원본/후보 실행 순서를 교차했고 사전 지정 표본을 보존했다. HTTP의 임의 receipt와 실제 권위 시간은 그대로 유지했다.

함수 추적을 끈 `track_functions=none`의 고정 부모 3쌍은 다음과 같다. 각 실행은 강화 룰렛 성공·자동 효과 2개를 반환했고 rollback됐다.

| 내부 비교 pair | 원본 SQL | V2 SQL | 감소율 |
|---|---:|---:|---:|
| 1 | 2,362.242ms | 523.467ms | 77.84% |
| 2 | 2,372.982ms | 546.928ms | 76.95% |
| 5 | 2,424.417ms | 659.766ms | 72.79% |

별도의 함수 계측 3쌍에서는 전체 검열 helper 호출 수가 **24,372–26,112회 → 3,612–5,352회**, lost-link helper의 24회 호출 누적 시간이 **1,762.163–1,833.483ms → 29.979–30.794ms**로 줄었다. 누적 함수 시간은 하위 호출을 포함하므로 다른 함수의 누적 시간과 합산하지 않는다. HTTP 성공·자동 효과 2개 집단은 조건별 6건이었고 HTTP 중앙값은 **2,390.312ms → 596.088ms**였다. 이는 서로 다른 임의 receipt의 유한 표본이며 운영이나 모든 아이템의 개선율로 일반화하지 않는다.

### 함수 변경 범위

변경 대상은 다음 기존 함수의 **본문 하나**다.

```text
ink_product_engine.ink_s5_lost_link_candidates_v1(
  ink_product_engine.ink_members_v1,
  timestamp with time zone
)
```

출구마다 `course_document`를 호출하던 부분을, 같은 세션의 `rooms → s5_room_pages_v1 → wiki_snapshots` 관계를 한 번 계산하는 `room_destinations AS MATERIALIZED`와 조인으로 바꾼다. 이어 `eligible_exits AS MATERIALIZED`에서 원본 출구·목적지 조인, 자기 문서 제외, `dest.id IS NOT NULL`을 처리한다. 마지막 SELECT에서 원본 목표·검열 함수를 호출한다.

`snapshot_id`뿐 아니라 `page_id` 일치 조건도 유지하며, 목적지의 page와 revision을 별도 컬럼으로 보존해 목표 검사에 그대로 넘긴다. NULL에 대한 `coalesce`나 대체 revision을 추가하지 않는다. `course_document`의 현재 정의에는 HTML·검색 문서 준비 여부 조건이 없으므로 후보에도 그 조건을 추가하지 않는다. 각 materialization은 해당 helper 호출 안에서만 존재하며 요청 간 캐시가 아니다.

다음 계약은 그대로다.

- 출구 목록은 원본 `course_exits`가 결정한다. 고정 코스의 제목 검증을 우회하거나 public 링크 테이블을 직접 출구 권한으로 사용하지 않는다.
- 현재 문서 제외, 존재하는 목적지 snapshot, 목표 제외, 검열 제외 조건을 유지한다.
- `DISTINCT`와 기존 텍스트 정렬을 유지하여 후보 배열의 내용과 순서를 보존한다. 추첨의 입력 집합·배열 인덱스·분포를 바꾸지 않는다.
- 룰렛의 후보 실행/rollback, 승인/적용 순서, receipt·grant·slot 처리, 잠금과 transaction 범위를 바꾸지 않는다.
- 함수 헤더·반환형·OID·소유자·ACL·보안 모드·검색 경로·volatility·parallel·cost 등은 그대로 유지한다.

본문은 [review.sql](review.sql), 로컬 설치/복원 도구는 [s5-roulette-profile-candidate.mjs](../../scripts/s5-roulette-profile-candidate.mjs), 복사한 관계의 원본은 [free-wiki migration](../../supabase/migrations/20261127013759_s5_free_wiki_navigation.sql)에 있다. 기존 migration은 수정하지 않는다.

## 2. 검토 파일과 고정 식별값

| 파일 | 용도 |
|---|---|
| [proposed-apply.sql](proposed-apply.sql) | 정확한 원본에서만 후보 본문으로 바꾸는 단일 transaction 초안 |
| [proposed-rollback.sql](proposed-rollback.sql) | 정확한 후보에서만 원본 전체 정의를 복원하는 단일 transaction 초안 |
| [review.sql](review.sql) | 로컬 후보와 두 검토 파일이 공유하는 후보 본문 |

두 SQL은 `server-proposals/`의 검토 파일이며 migration이 아니다. 연결 주소·비밀번호·토큰·실행 계정명을 포함하지 않는다. 데이터 행을 추가·수정·삭제하거나 권한을 넓히는 문장도 없다. 적용 시 변경될 것은 기존 함수의 시스템 카탈로그상 본문이다.

SHA256은 `pg_get_functiondef`의 UTF-8 전체 문자열 기준이다.

| 정의 | SHA256 |
|---|---|
| 정확한 원본 | `f804f02aa1c38567fb649ad1dcc70ebc4e49d607dd3547214084f51bbe2eed72` |
| 보존된 V1 — attempt5에서 검증한 정의 | `702548ac9cc7f77af9c524334ab0363e35a62e0a02ed78df257f0b1423615aa0` |
| 현재 V2 — attempt6에서 격리 검증한 정의 | `c30ea545041f47125b68e4a29487d3172caaf8bd17ffd1b0165c95546f28c6d4` |

후보에는 기존 로컬 검토 주석까지 같은 바이트로 들어간다. 이 동일성은 실제 A/B에서 검증할 본문과 배포 검토 본문을 연결하기 위한 것이다. 주석이나 공백 변경도 위 해시를 바꾸므로 변경했다면 다시 검증해야 한다.

원본 함수 본문은 CRLF, `pg_get_functiondef`의 헤더와 끝부분은 LF다. rollback 파일은 읽을 수 있는 원본 SQL을 유지하면서 본문만 명시적으로 CRLF로 재구성한다. 실행 전에 재구성한 원본 해시를 검사하므로 줄바꿈이 잘못 바뀌면 적용하지 않는다.

## 3. 두 SQL의 실패 시 중단 조건

각 파일은 `BEGIN` 안에서 `lock_timeout=2s`, `statement_timeout=30s`, `idle_in_transaction_session_timeout=30s`를 설정한다. 이 설정은 해당 transaction에만 적용된다. SQL 클라이언트도 오류 즉시 중단을 사용해야 한다. 오류가 난 transaction의 후속 문장을 계속 진행하거나 guard를 제거해서 재시도하지 않는다.

두 파일은 다음을 검사한다.

- DB 이름 `postgres`, PostgreSQL 17.6, migration 77개·마지막 `20261201094219`.
- 원본/후보 함수의 정확한 전체 정의 해시와 예상 owner·ACL·실행 속성. 실행자는 이미 해당 owner 권한을 사용할 수 있어야 하며 파일이 새 권한을 주지는 않는다.
- `course_document`, `course_exits`, `course_is_goal`, `s5_room_pages_v1`, `ink_s4_censored_v1`의 현재 정의가 검토한 해시와 일치하는지.
- `rooms.id`, `rooms.session_id`, `wiki_course_pages(binding,page_id)`, `free_wiki_pages_v1(room_id,page_id)`, `wiki_snapshots.id`의 PK/UNIQUE가 즉시 검사되고 유효·사용 가능한 인덱스로 뒷받침되는지.
- `rooms.free_wiki`가 `boolean NOT NULL`인지.

이 유일성 조건 때문에 scalar `course_document`가 돌려주던 한 목적지와 조인 결과를 대응시킬 수 있다. 입력이 NULL이거나 목적지 snapshot이 없으면 원본과 같이 결과 집합에 넣지 않는다.

`CREATE OR REPLACE` 직전에 전체 `pg_proc` 행을 JSON으로 보관한다. 실행 후 `prosrc`만 제외한 **모든 필드**를 그대로 비교하며 OID도 이 비교에 포함된다. 전체 함수 정의와 기대 해시도 별도로 검사한다. 하나라도 어긋나면 예외로 transaction 전체를 취소한다. 전후 정의·전체 `pg_proc`·해시를 SQL 결과로 출력하므로 승인된 변경 기록과 함께 보관할 수 있다.

현재 적용 파일은 정확한 원본만, rollback 파일은 정확한 **V2**만 허용한다. 현재 파일은 V1에서 V2로 바꾸거나 V1을 되돌리는 파일이 아니다. 이미 적용됐거나 복원된 상태에서 재실행하는 동작을 성공으로 간주하지 않는다. 다른 수정이 들어간 함수를 덮어쓰지 않는다.

## 4. 운영 적용 전 남은 판단

V2의 1–3번은 격리 환경에서 통과했다. **운영 적용 직전의 새 읽기 전용 확인과 건별 명시 승인은 남아 있다.**

1. **통과 — helper 동치성.** 동일 V2 해시로 NULL·목적지 없음·중복 출구·목표·검열·고정 코스/free-wiki 등의 배열 내용과 순서, 목적지 revision 및 상태 경계를 포함한 68개 사례가 모두 일치했다. 기준은 위 attempt6 source/tree, 2026-12-10 KST다.
2. **통과 — 격리 내부/HTTP 비교.** 고정 부모 receipt의 내부 A/B 12건과 원본 public action HTTP 144개 요청을 완료했다. 임의 child/reward UUID와 실제 권위 시간을 유지하고, 결과 집단을 구분하며 사전 지정 표본을 모두 보존했다. 운영 효과 검증으로 확대하지 않는다.
3. **통과 — 정확한 파일 적용·복원.** 현재 V2 apply/rollback 파일이 실제 격리 DB77에서 성공했고, helper 하나의 변경과 원본 전체 정의·메타데이터·OID·전체 함수 카탈로그 복원을 확인했다. 최종 cleanup도 통과했다.
4. **사전 읽기 확인 완료·적용 직전 재확인 대기.** 보존된 `roulette-profile-20261210/production-readonly-catalog.json`의 **2026-12-10 15:21:10 KST** 카탈로그 조회와 같은 파일의 후속 인덱스 확인은 `readOnly=on`, PostgreSQL 17.6, migrations 77·마지막 `20261201094219`, 원본 helper와 의존 함수 5개의 정의 해시 일치, 예상 owner/ACL/config/실행 속성, 관련 유일성 제약·인덱스 상태, `free_wiki NOT NULL`을 확인했다. 이는 당시 정의 조건의 일치 근거이며 운영 부하나 지연 측정이 아니다. 승인된 적용 직전에 같은 조건을 새로 읽어 재확인해야 한다.
5. **대기 — 운영 건별 명시 승인.** 위 산출물을 붙여 **이 함수 본문 변경의 운영 적용** 승인을 받는다. [AGENTS.md](../../AGENTS.md) §1의 승인 조건이며 자동 실험 진행 승인은 이 운영 변경 승인으로 확대되지 않는다. commit/push도 §2의 별도 지시 범위를 따른다.

검증이 통과하더라도 적용 방식과 시점은 통합 담당자가 결정한다. 이 초안에 연결 명령을 채우거나 migration 폴더로 복사하는 것은 이번 작업 범위가 아니다. 운영 환경이 달라져 guard가 실패하면 차이를 다시 검토하며, 실패 조건을 완화해서 진행하지 않는다.

## 5. 승인 후 사용할 관측·복원 기준

아래는 실행된 절차가 아닌 검토용 계획이다.

적용 전후에는 같은 함수의 전체 정의·해시·OID·권한·실행 속성 출력을 보관한다. 동시에 다른 함수·정책·코스 구조를 배포하지 않아 변경 원인을 구분할 수 있게 한다. 잠금 획득이 2초 안에 끝나지 않으면 해당 시도를 중단하고 실제 방 상태와 원인을 확인한다.

적용 후에는 기존 정상 사용자 흐름의 문서 이동·아이템 사용·이모티콘 반응과 DB 오류/요청 시간대를 함께 본다. 목표 선택, 강제 이동 대상, receipt 중복 처리, grant/slot 관계에 새 오류가 생기거나 동일 조건에서 행동 지연이 악화되면 원본 복원 여부를 판단한다. 룰렛 성공률·자동 효과 종류가 다른 단일 요청의 시간 차이만으로 회귀나 개선을 단정하지 않는다.

복원이 결정되면 [proposed-rollback.sql](proposed-rollback.sql)의 정확한 후보 해시 조건을 먼저 확인한다. 복원은 후보 설치 뒤 새로 발생한 정상 게임 데이터를 되감지 않으며, 이후 함수 호출이 다시 원본 계산을 사용하도록 본문을 바꾼다. 후보와 다른 후속 수정이 존재하면 이 rollback은 중단하며 그 수정까지 덮어쓰지 않는다.

## 6. 남는 한계

원본·V1·V2 결과는 합성 로컬 환경의 비용 분해다. V2가 격리 환경에서 줄인 비용은 확인했지만 운영 효과·플랜 변경 필요성은 아직 확정되지 않았다. 이 변경이 적용되어도 룰렛의 후보 실행 자체나 방/세션 잠금은 유지된다. 이번 검증은 강화 룰렛과 동시에 시작한 문서 이동 경로를 포함하지만, 모든 문서 이동·모든 아이템·이모티콘 지연이 해결됐다는 검증은 아니다. 이모티콘 전달이나 브라우저 paint/Realtime/Edge/Wikipedia 응답 시간도 이 집중 실험에서 측정하지 않았다. 다른 비싼 후보 계산과 별도 운영 자원 문제는 이 파일의 변경 대상이 아니다.

`MATERIALIZED` 관계는 해당 방에 고정된 snapshot 수에 따라 커진다. 실제 방의 링크 수와 방문 범위가 합성 fixture보다 커질 때도 결과와 비용이 적절한지 후속 측정으로 확인해야 한다.
