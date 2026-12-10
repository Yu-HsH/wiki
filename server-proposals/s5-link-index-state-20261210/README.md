# S5 활성 링크 목록 STATE: 로컬 검토 제안

**제안 단계입니다. 활성 링크 목록의 반복 effect helper 비용은 격리 DB 실측으로 확인했으며, 이 후보의 실행 동등성과 개선 효과는 아직 확인 전입니다.** 운영 적용은 하지 않았습니다. 기존 migration은 수정하지 않습니다. `review.sql`은 DB77 원본의 `ink_product_engine.ink_s5_navigation_state_v1` 한 함수만 격리 DB에서 교체합니다.

## 관측된 비용과 변경 범위

활성 `link_index` window가 있을 때 STATE는 문서의 각 링크에 대해 `ink_s4_censored_v1`과 `ink_s5_trap_sealed_v1`을 호출합니다. 두 함수가 같은 actor·epoch·문서 frame·시각에 대한 feature 판정과 effect 조회를 반복합니다. 검색 index를 준비하거나 HTML에 링크를 많이 넣는 것만으로 이 경로가 실행되지는 않습니다. 실제 public 아이템 사용으로 window를 열어야 합니다.

후보는 해당 링크 목록 SELECT 안에서 feature flags와 적용 가능한 effect 행을 `MATERIALIZED` CTE로 한 번 읽고, 각 링크의 `blocked` 값을 그 결과에서 계산합니다. censor의 phase JSONB를 원형으로 유지하여 기존 `? destination` 연산을 그대로 사용합니다. 배열로 펼치거나 임의의 새 형식을 가정하지 않습니다.

actor/session/status 검증, window 선택·시간·epoch·progress·snapshot 판정, search 분기, 링크 출처와 `course_exits`, 숨긴 링크, 제목 정렬, enhanced section fallback과 반환 JSON 구조는 그대로 둡니다. 효과 판정을 다음 요청으로 캐시하지 않습니다. 두 원본 helper도 수정하지 않습니다.

원본 v3 [CI 실행 48340134002, attempt 2](https://github.com/Yu-HsH/wiki/actions/runs/48340134002/attempts/2)의 1,500링크 fixture에서 같은 backend의 반복 reader 실행 8회 중앙값은 window가 없을 때 **5.979ms**, 실제 `link_index` 활성 상태에서 **135.767ms**였습니다. 활성 reader의 함수 통계는 한 STATE에서 censor·trap helper를 각각 1,500회 호출한 것을 확인했습니다. 이 결과는 다음 A/B에서 검증할 구체적인 비용 항목을 정합니다. 계측을 켠 격리 runner 결과이며, 운영 timeout의 원인 귀속과 후보의 개선 효과는 별도 확인 대상입니다.

## 원본과 적용 guard

원본 경로:

- `supabase/migrations/20261120024414_group_items_s5.sql`: navigation STATE, censor 및 trap_seal helper.
- `supabase/migrations/20261127013759_s5_free_wiki_navigation.sql`: navigation의 링크 출처를 public snapshot 기반 helper로 변경.
- `supabase/migrations/20261201094219_s5_phase2_presence_and_state_pressure_v1.sql`: DB77 public STATE 순서와 presence 경로. 이 후보의 수정 대상은 아닙니다.

`source-metadata.json`은 **2026-12-10 00:40:31 KST**의 읽기 전용 catalog 조회입니다. 개인 데이터나 경기 RPC를 조회하지 않았습니다. 이 파일의 target과 두 helper 정의 SHA-256을 `review.sql`에서 정확히 확인합니다. target 본문은 LF, 두 helper 본문은 기존 CRLF를 포함하므로 임의로 줄바꿈을 정규화하지 않습니다.

SQL은 다음 조건을 모두 요구합니다.

- 기존 pinned disposable CI container 검사를 거친 Unix socket 접속, PostgreSQL 17.6, database `postgres`, 지정된 로컬 superuser.
- `app.s5_latency_profile=local-only`와 `app.s5_link_index_review=local-only`.
- migration 77개, 마지막 version `20261201094219`.
- target 서명·정의 hash·owner `ink_product_owner`·owner만의 execute ACL·invoker 보안·빈 search_path·stable 특성.
- 교체 후 `prosrc`를 제외한 전체 `pg_proc` metadata 동등성.

실행할 때 기존 진단용 PGOPTIONS에 `-c app.s5_link_index_review=local-only`를 추가하고 `psql -X -v ON_ERROR_STOP=1`로 이 파일을 전달합니다. SQL 자체에 BEGIN/COMMIT이 있습니다. 이미 적용되었거나 원본이 달라지면 재실행을 거부합니다. SQL guard만으로 container 신원을 증명할 수 없으므로 호출자의 기존 Docker·CI guard도 유지해야 합니다.

## 반드시 확인할 동등성 회귀

같은 격리 fixture·member·고정 `p_at`에서 **후보 적용 전 JSON 전체를 임시 expected에 저장하고, 적용 후 `IS NOT DISTINCT FROM`으로 전체 JSON을 비교**합니다. 시간이나 정렬을 제거한 느슨한 비교로 대체하지 않습니다.

| 범위 | 필수 경계 |
|---|---|
| 공통 입장과 window | window 없음/만료, 다른 actor/session, playing 아님, 현재 revision 불일치, 다른 epoch/progress/snapshot의 window |
| 표시 계약 | normal/enhanced/weakened, section 존재·fallback, hidden links, search와 link_index 동시 window, 동일 제목 정렬 |
| censor 시간 | starts_at 직전/동일/후, expires_at 직전/동일/후, closed_at NULL·과거·동일·미래 |
| censor phase | phase2At 직전/동일/후·NULL/누락; 선택된 phase의 array/object/string/JSON null/누락; 여러 effect의 OR |
| trap seal | starts_at 경계, closed_at NULL만 활성, 미래 closed_at도 비활성, expires_at이 지났어도 closed_at NULL이면 기존대로 활성 |
| 효과의 귀속 | 다른 session/participant/owner_epoch/progress/page/revision 효과는 무시; censor와 trap이 같은 링크에 겹침 |
| 비활성 feature | S4 fixture 또는 S5 enable gate가 false인 경우 기존 helper와 동일 |

특히 **trap_seal 원본에는 expires_at 비교가 없습니다.** 이번 후보에서 새 만료 규칙을 추가하지 않습니다. censor는 `closed_at IS NULL OR p_at<closed_at`인 반면 trap은 `closed_at IS NULL`입니다. 이 차이도 유지합니다.

### 실행 가능한 회귀 파일

`verify.sql`은 기존 50링크 격리 fixture의 `s5_review_room` psql 변수를 받습니다. `s5_review_actor`를 생략하면 그 방의 host actor를 사용합니다. 동일한 superuser psql session과 두 local-only GUC가 필요합니다.

원본을 `pg_temp.s5_navigation_state_baseline_v1(uuid,ink_product_engine.ink_members_v1,timestamptz)`로 복제하고 이름·schema·OID를 제외한 metadata가 같은지 확인한 다음 `review.sql`을 포함합니다. stdin으로 전달하는 실행기는 정확히 한 개의 `\ir review.sql` 줄을 해당 파일 내용으로 치환해야 합니다. 기존 Docker·CI 대상 guard를 그대로 적용합니다.

54개 회귀는 동일한 member와 고정 `p_at`에서 원본·후보 전체 JSON을 비교합니다. 활성 windowId·frame·tier·항목 수와 대표 blocked true/false, enhanced section/fallback, hidden 링크 및 search 결과도 따로 단언합니다. 두 함수가 모두 빈 결과를 반환한 상태로 잘못 통과하지 않도록 구성했습니다. 효과의 잘못된 owner epoch는 즉시 FK가 허용하지 않으므로 제약을 끄지 않고 member composite의 epoch 불일치와 window guard로 검사합니다. 다른 participant·progress·page·revision 효과는 실제 fixture 행으로 검사합니다.

54개 실행 case에는 feature가 false인 별도 room, 다른 session/owner epoch에 귀속된 effect 행 자체를 만드는 fixture, 같은 제목끼리의 정렬 tie를 만드는 fixture가 포함되지 않습니다. 다른 session 인자와 member owner epoch는 바깥 navigation/window guard에서 검사합니다. 기존 room binding의 불변 guard나 effect FK를 우회하지 않습니다. 별도 feature gate, effect의 session/epoch 조건, 제목/pageId 정렬식이 원본과 동일하게 보존되었는지는 정적으로 검토했으며, 실행 검증 범위와 구별합니다.

마지막 한 줄 JSON의 `type`은 `s5-link-index-equivalence`, 성공 시 `allPassed=true`, `caseCount=54`이며 각 결과에 원본·후보 JSON SHA-256을 남깁니다. 회귀의 window/effect/search metadata 변경은 마지막 ROLLBACK으로 복구합니다. 원본 임시 함수는 session 종료까지 유지하므로 같은 session의 교대 A/B 측정에 사용할 수 있습니다. `review.sql`에서 이미 commit한 후보 함수는 남아 있으므로 호출자가 `finally`에서 보존한 원본 정의·metadata를 복구하고 검증하거나 격리 stack을 폐기해야 합니다.

## 성능 검증과 해석

먼저 50/1500 링크에서 실제 public `link_index` act로 window를 열고 `LINK_INDEX_ACTIVE`, STATE의 windowId/frame/tier/entries 개수와 20초 이내 응답을 검증합니다. 같은 조건의 1인·4인 HTTP와 새 backend 첫 실행·동일 backend 반복을 비교합니다. 원본과 후보 모두 동일한 fixture, index 준비 상태, 프로파일 설정을 사용해야 합니다.

트랜잭션별 함수 통계에서 원본의 링크당 두 helper 호출과 후보의 제거 여부, 전체 navigation/self time, 전체 STATE 시간과 응답 크기를 함께 확인합니다. background cache 확대는 별도 축으로 public snapshot 약 5,200개·link 약 925,000행을 권합니다. 실제 운영 통계의 `target_revision_id`는 sampled null_fraction=1이므로 null 링크도 포함해야 합니다.

### 첫 A/B 실행과 검증문 보정

[run 48344604109](https://github.com/Yu-HsH/wiki/actions/runs/48344604109)는 원본 DB77 74개 phase 뒤 로컬 후보 적용에 성공했으며 후보 정의 SHA-256은 `2d9d5f0ce2c9a9153b125ada48f18ce0fb0d90cc4e31f9bc320647b2af6af6cb`였다. 이어 verify.sql의 PL/pgSQL IF 조건 안 CASE 식을 해석하는 문법 오류로 중단됐다. 54개 동등성 검사 및 후보 속도 비교 결과는 아직 없다.

원본 함수 정의/metadata 복원, 임시 alias 0, profiling 설정 복원은 실패 artifact에서 확인했다. 재실행 보정은 해당 CASE 식에 괄호를 추가한 한 곳뿐이며, 제품 review.sql·54개 case·기대값은 변경하지 않았다. 검증 완료 전 운영 적용·유료 plan 필요성 판단의 근거로 사용하지 않는다.

### 후속 A/B 실행 결과

[run 48345915928](https://github.com/Yu-HsH/wiki/actions/runs/48345915928)은 head `a12c3ee01e6145588ad9799e1c8385d3bb414ce3`, checkout merge `146431771d7eb0556bc6cd023966807642c3e36d`, tree `77b25e408d34007f0580fdbe6448d3260f6e6a47`에서 91.862초/102개 phase로 완료됐다. 요청 오류·진단 오류는 0이었다.

| 1,500링크 활성 조건 | 원본 중앙값 | 후보 중앙값 | 표본 |
|---|---:|---:|---|
| HTTP STATE 동시1개 | 169.514ms | 34.337ms | 각각3회 |
| HTTP STATE 동시4개 | 314.769ms | 48.333ms | 각각2wave/8개요청 |
| 고정member/frame/p_at navigation | 159.016ms | 11.3285ms | warmup1쌍제외,순서교대8쌍 |

54개 전체 JSON 동등성 및 크기별9쌍의 전체 JSON 일치가 통과했다. paired1,500링크에서 두 helper는 각각1,500→0회, 대상 navigation은매표본1회였다. 함수counter180개표본을rawAfter−rawBefore로독립검산했다. 후보metadata보존,검증3테이블복원,원본함수복원,tempalias0,profiling설정복원도확인했다. 성공ZIP SHA-256은 `6c3eca133bd008c4787007254aee056dfca5f656639aa31c5ae984883bd3a985`다.

HTTP비교는원본→후보고정순서/새window·공급이력이다. 14.04배개선은입력을고정한해당navigation함수결과이며게임전체·운영성능의개선율이아니다. 실제4명이수분간플레이한재현검사도아니다.

12/6대상경기의남은engine/publicreceipt91/18개에는link_index성공적활성기록이없었다. 첫timeout은첫정상이동/search사용보다앞이다. 따라서이번최적화를당시최초장애의해결로연결하지않으며,운영8초timeout해결판정은여전히없다. 최초free-wiki동시진입은별도진단으로다룬다.

추후효과판정helper의규칙을바꿀때는이projection의조건도함께검토해야한다. 적용시원본/helperhash검사는현재정의의일치를보호하며,미래변경의자동전파를의미하지않는다.
