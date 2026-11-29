# PR #71 기존 DB·지속 플레이·서버 수정안 확장 검증

2026-11-29 KST. [Draft PR #71](https://github.com/Yu-HsH/wiki/pull/71). 최종 실행 기준은 `07b307b8e1392281c40a90455eae69731614cff1`이며 앱 코드는 `3f42d768482b760071883f5d9b198477dcf589cc`와 동일하다. 계획·이전 실패·보정과 최종 CI7 증거를 아래에 함께 보존한다. 이 기록을 담는 이후 문서 전용 HEAD와 실제 검증 소스는 구분한다.

## 최종 판정

**승인된 격리 검증을 완료했다. CI7의 6개 workflow가 모두 success이며, 원본 DB·서버 검토안 각각의 3인/8인 실제 15분 검사 네 조합이 모두 통과했다.** 프런트 수정은 기존 75개 migration과 호환되는 근거를 확보했다. main 병합·Production·운영 DB·Edge·환경 설정 변경은 하지 않았다.

| 최종 검증 범위 | 실제 결과 |
| --- | --- |
| 프런트·UI | Node 963/963·build, 목표 설명 390px, Kion 20/20·OFF/ON build, 아이템 9화면·실제 패링 클릭9회·가로 넘침0 |
| 원본 DB 회귀 | 후보 SQL 없이 migration75, pgTAP41파일/1,728단언, 일반·v4·S5 3/4/8인 완주/XP/F5/재경기 |
| 원본75 및 검토SQL × 3/8인 | 네 경기 각각 900초 이상, 22명 모두 매분 실제 이동, 총 정상 이동2,416회·전체 소비 grant72개, 최종 DB 및 완주/재경기 통과 |
| 연결 복구 | 별도 HTTP503·실제 로컬 WebSocket 차단·Chromium native freeze/resume 뒤 본문/경로 보존과 실제 이동 확인 |
| 데이터·권한·복구 | populated75→76, 83개 테이블 보존, public RPC 경합/같은 요청1회 처리, 원본 함수·권한 복구와 정리 통과 |

**남은 경계:** 운영 장애의 최초 DB 지연 원인과 운영에서의 재발 여부는 미확정이다. 패링+정정의 두 슬롯 점유는 실제 재현됐으며 새 버리기/교체 정책은 구현하지 않았다. 일부 문서 전환 오류와 종료 구간 오류를 숨기지 않고 아래에 별도 기록한다. 실제 OS/모바일 백그라운드, 운영 WSS/외부 폰트 CDN 및 자연 추첨의 모든 분기를 이 격리 결과로 대신하지 않는다. [기계 판독 가능한 최종 증거](WIKI-RACE-PR71-CI7-VALIDATION-2026-11-29.json) · [프런트 배포·복구 준비](../ops/PR71-FRONTEND-RELEASE-PLAN-2026-11-29.md)

## 목적과 이전 검증의 한계

앞선 최종 CI `3f42d76`은 5개 workflow가 모두 성공했다. 그러나 DB 검증은 75개 migration에 presence 검토 SQL을 적용한 조건이었고, 4분 복구 검사는 고정 문서 대기 중 한 클라이언트의 HTTP STATE 오류를 주입한 경우였다. 이 두 결과만으로 프런트 단독 배포의 기존 DB 호환성, 8인 장시간 이동·아이템 사용, 실시간 연결 상실을 검증했다고 판단하지 않는다. [이전 CI 기록](WIKI-RACE-PR71-CI-2026-11-29.md)

이번 검사는 같은 프런트 소스를 서로 다른 폐기용 DB에 연결해 그 빈틈을 확인한다. 운영 DB·Edge·환경 변수·main은 변경하지 않으며 기존 migration 75개를 수정하지 않는다. [승인 및 현재 상태](../agent/CURRENT.md)

## 검사 구성

| 검사 | DB 조건 | 확인할 동작 |
| --- | --- | --- |
| 기존 S5/v4 종합 회귀 | 원본 75개 migration, 검토 SQL 없음 | 전체 pgTAP, 일반 경기·v4·S5 완주/XP/F5/재경기, 실제 모바일 패링 및 기존 4분 복구 |
| 3인 지속 플레이 | 원본 75개만 | 15분 실제 링크 이동, 자연 보급·가능한 아이템 사용, 별도 HTTP 오류·WebSocket 상실·visibility 복귀, 완주/재경기 |
| 8인 지속 플레이 | 원본 75개만 | 위와 동일한 계약을 최대 방 인원에서 확인 |
| 3인 수정안 비교 | 원본 75개 + 검토 SQL | 동일한 15분 시나리오, SQL 조건과 소스 지문 기록 |
| 8인 수정안 비교 | 원본 75개 + 검토 SQL | 동일한 15분 시나리오, SQL 조건과 소스 지문 기록 |
| populated DB/public RPC 경합 | 경기·이동·receipt가 존재하는 75 → CLI 생성 후보 76 | 기존 데이터·함수/권한 보존, 실제 인증 HTTP state/action/supply 경합, 중복 요청의 같은 receipt, 캡처한 원본 정의 복구 리허설 |

기존 회귀는 [S5/v4 workflow](../../.github/workflows/s5-v4-isolated-docker.yml), 새 비교와 리허설은 [확장 workflow](../../.github/workflows/s5-expanded-release-validation.yml)에서 실행한다. 각 비교 job은 별도의 GitHub runner·새 Docker 스택을 사용한다. 검토 SQL의 직접 적용 비교와 CLI migration 이력 검증은 별개 job으로 구분한다.

## 증거와 판정 원칙

- 실제 실행의 PR head, Actions checkout SHA/tree, tracked 변경 여부와 날짜를 기록한다. 생성된 PNG/JSON 같은 untracked 산출물은 제품 변경과 구분한다.
- 시작할 때 DB migration 수와 presence helper 유무·관련 함수 지문을 확인한다. baseline은 helper가 없어야 하고, review는 phase2 한정 helper가 있어야 한다.
- 지속 플레이는 실제 Auth·서버 RPC·React 화면을 사용한다. 문서 fixture만 격리 환경 안에 등록하며 이동·완주·보급·아이템 소비·receipt 결과를 만들어 반환하지 않는다.
- 자연 지급되는 모든 아이템을 강제로 소모하지 않는다. 사용 조건이 없거나 목표에 즉시 도달할 수 있는 아이템은 사유를 남긴다. 패링+정정 조합/버리기 정책은 바꾸지 않는다. 사용 횟수와 coverage gap을 결과에서 구분한다.
- HTTP 오류 주입은 DB 서버 자체 장애 재현과 구분한다. WebSocket 차단은 실제 연결의 차단·재개와 HTTP fallback을 별도로 관찰한다. visibility 이벤트 검사는 실기기의 OS 백그라운드 중단과 같은 것으로 표현하지 않는다.
- 각 참가자의 이동·보급 회차·실제 성공 응답·오류·재시도/동시 요청·복구 시각을 확인한다. 초기/후반 지연을 기록하되 별도 runner와 자연 아이템 분포의 단일 표본을 운영 부하나 정밀 성능 비교로 해석하지 않는다.
- 진행 중·전환 중 요청 실패를 나누고 원인 정보를 보존한다. 실제 실패를 숨기거나 강제 클릭·검사 생략으로 통과시키지 않는다.
- 검토 SQL은 heartbeat 경합을 줄이는 제한된 수정안이다. public RPC 검사가 통과해도 전체 요청의 25ms 상한, 운영 장애 최초 원인의 해소, 운영 배포 완료를 의미하지 않는다.

## 실행 결과

### 게시 전 준비 검사

2026-11-29 KST, `3f42d76` 위 미커밋 검증 확장 작업 트리에서 확인했다. 앱 소스는 이 부모와 동일하다.

- 기존 `supabase/migrations` **75개 모두 운영 main `58705c8`의 Git 바이트와 동일**하다. 새 CLI 생성 파일은 별도 `server-proposals/s5-presence-contention-20261129/`에만 있고 manifest의 SHA-256과 일치한다.
- 두 workflow의 YAML 및 모든 shell step 구문, 새/변경 하니스 네 파일의 Node 구문을 확인했다. 지속 플레이 모듈 import와 900,000ms 고정 검사 시간도 확인했다. 독립 리뷰에서 발견한 비동기 진단 대기, WebSocket 계측 간섭, 자연 아이템의 실제 소비 집계, 실패 후 타이머 정리, 종료 직전 효과 만료 대기를 보완했다.
- 로컬 Node **24.22.3**에서 현재 프로젝트의 공개 기능 플래그 다섯 개를 켠 Vite build가 exit 0으로 완료됐다. v4/S5/모드 후속 UI는 `1`, 일반 로비/경기 키온은 `true`다. 이는 해당 플래그 조합의 빌드 검사이며 운영 배포나 운영 연결 검증이 아니다.
- Vercel 읽기 조회에서 Production `dpl_EZfFVEe8Y9GqHXoeZwCMSknvdyeT`가 READY이며 source main `58705c8`, 운영 alias 세 개가 연결되어 있음을 확인했다. 검토 브랜치 배포 조회는 0건이었다. 정확한 복구 대상과 플래그는 [배포 준비 문서](../ops/PR71-FRONTEND-RELEASE-PLAN-2026-11-29.md)에 기록했다.
- 운영 DB 메타데이터 읽기 조회 **18:35:12 KST**에서 migration 75개, helper 부재, PostgreSQL 17.6과 기존 grant/legacy 함수의 owner·ACL·SHA를 확인했다. 게임 RPC나 운영 쓰기를 실행하지 않았다. [별도 SQL 후보와 지문](../../server-proposals/s5-presence-contention-20261129/README.md)

### 확장 CI 1 — `4f010b3`

원격 source `4f010b342de136cd249520ff2dfd25d3ee7f4bde`, Actions checkout `c779f7fb21dfb1e95b55b9214ffc42537c8aac47`, 동일 tree `56095062f2ba05277a2691aa7fe0b1db078cda94`. 2026-11-29 KST 확인.

| 검사 | 실제 결과 | 근거 |
| --- | --- | --- |
| Frontend | Node 963/963 및 build 성공 | [46248941451](https://github.com/Yu-HsH/wiki/actions/runs/46248941451) |
| 모바일 목표 설명 | 성공 | [46248941457](https://github.com/Yu-HsH/wiki/actions/runs/46248941457) |
| 키온 반응형 | 성공, 아이템 fixture 9화면·패링 클릭 9회·overflow 없음 | [46248941410](https://github.com/Yu-HsH/wiki/actions/runs/46248941410) |
| 키온 통합 | 전체 job 성공 | [46248941391](https://github.com/Yu-HsH/wiki/actions/runs/46248941391) |
| 순수 75개 종합 회귀 | 최종 성공. 후보 apply/verify/helper 경합 실제 skipped. pgTAP 41파일/1,728단언, 기본 완주/재경기, v4 공격·모바일 패링·완주/F5/재경기, S5 3·4·8인 완주/재경기 통과 | [46248941449](https://github.com/Yu-HsH/wiki/actions/runs/46248941449) |
| 새 지속 비교 네 arm | 경기 진입 후 첫 진단 조회 실패, 지속 workload 미시작 | [46248941452](https://github.com/Yu-HsH/wiki/actions/runs/46248941452) |
| 새 public 경합/migration | runtime image guard 실패, fixture·SQL 미실행 | 위 실행의 job `141302458594` |

지속 검사의 PostgreSQL 로그는 네 arm 모두 `permission denied for function ink_s5_phase2_enabled_v1`이었다. 임시 owner 권한이 회수된 정상 상태에서 진단용 private 함수를 실행하려 했기 때문이다. 초기화 후 기록 시간은 baseline 3/8인 682/1,621ms, review 3/8인 1,348/1,023ms이며 실제 이동은 전원 0회, fault 구간도 시작하지 않았다. 새 하니스의 실제 15분 성공이나 제품 연결 장애로 분류하지 않는다. 함수 원문의 `rooms JOIN s5_phase2_policies_v1 USING(binding)` 및 candidate-v3 조건을 그대로 읽기 전용 EXISTS로 확인하도록 보정한다. 추가 GRANT/SET ROLE은 사용하지 않는다.

public job에서는 pinned CLI가 ECR 재시도 뒤 공식 `ghcr.io/supabase/postgres:17.6.1.158`을 사용했다. 받은 repository digest는 기존 pin `sha256:99b1729aeb0bac314445024fc149fbd39306170b61dd50800ccf180327ab3459`와 같았다. 이름만 ECR로 제한한 새 하니스가 거부했으므로, 정확한 ECR/GHCR 두 repository+고정 tag와 immutable digest를 함께 검증하도록 보정한다. 지정 Unix socket/container, running/healthy 상태, PostgreSQL 17.6 검사는 유지한다. [공식 fallback 근거와 SQL 후보](../../server-proposals/s5-presence-contention-20261129/README.md)

네 지속 artifact와 public artifact ZIP의 SHA256을 확인했고 실제 source tree 및 tracked 변경 0도 대조했다. 보정한 두 runner의 Node 구문·diff 검사는 통과했다. 실제 재실행은 다음 결과로 별도 기록한다.

#### 순수 75개 환경의 4분 복구 산출물

위 source `4f010b3`, checkout `c779f7f`, tree `56095062` 기준 실제 hold **240.514초**다. 시작 후 45.002~60.002초에 HTTP 503/PGRST003을 4회 주입했으며 해제 후 **4.023초**에 세 참가자의 정상 STATE와 조작 복구를 관찰했다. 본문 소실·임의 변경·scope 불일치는 0, 참가자별 동시 STATE 최대 1, 복구 후 보급 처리 회차는 3→10이었다. 이후 실제 목표 링크 클릭은 각 1회이며 완주·재경기도 통과했다.

종료 전환 구간 player 3의 STATE 한 건은 242.173초에 시작해 200 응답 뒤 requestfailed로 기록됐고, 읽지 못한 응답도 1건이다. 따라서 모든 구간의 요청 오류가 0이었다고 표현하지 않는다. `trackedChanges=[]`이며 untracked 경로는 생성된 PNG 19개다. [artifact 15305620632](https://github.com/Yu-HsH/wiki/actions/runs/46248941449/artifacts/15305620632)의 ZIP SHA256 `c9a52053727d622c4a32b25dab607fdc4225de6e2f304ec836d290731854d769`를 대조하고 JSON과 화면을 확인했다. 이 검사는 여전히 고정 문서 대기 중 HTTP 오류 주입이며 아래 15분 지속 이동 검사와 구분한다.

### 확장 CI 2 — `e0c5fb6`

source `e0c5fb63fc7fd999d9a1287ed7f06e9fad508c93`, Actions checkout `e30018f004c6021fb71981b1a172cb61ff3c93ff`, 동일 tree `f4cf1555dfe0bbb2a231e658e22e93a59808540c`. CI1 하니스 준비 오류만 수정했다. 앱·기존 migration·Edge·패키지는 `3f42d76`과 같으며 2026-11-29 KST 실행 결과를 아래에 이어 기록한다.

- [새 지속 비교·public RPC 리허설](https://github.com/Yu-HsH/wiki/actions/runs/46249754000)
- [순수 75개 종합 회귀](https://github.com/Yu-HsH/wiki/actions/runs/46249753987)
- Frontend, 목표 설명, 키온 반응형, 키온 통합 workflow와 순수 75개 종합 회귀는 최종 성공했다. 지속 검사 네 arm은 아래와 같이 실제 freeze 이벤트 미관측으로 중단됐다.

순수 75개 종합의 hold는 240.525초, 15.001초 HTTP 오류 4회 해제 후 4.022초에 복구했다. 본문 소실/변경 0, 동시 STATE 최대 1, scope 오류 0, 보급 3→10 및 목표 클릭·완주·재경기 통과다. 종료 전환 player 3 요청 한 건 failed/unreadable은 별도 경계다. [artifact 15305597966](https://github.com/Yu-HsH/wiki/actions/runs/46249753987/artifacts/15305597966), ZIP SHA256 `41ff2750a00df7463ed1e8c0584a18e7c912348901702f1e6174c429d85cb021`.

#### 15분 비교 — 실제 10분 구간의 성과와 중단 지점

네 arm 모두 10분 시점의 lifecycle 명령 뒤 `Chromium emitted actual freeze and resume events` assertion에서 실패했다. DOM의 freeze/resume 관측은 0/0이며 합성 hidden/visible 이벤트만 있었다. 그러므로 15분 완주·실제 freeze 복구·최종 서버 일관성 검사 통과로 표시하지 않는다. 아래는 실패 전 실제 수행한 구간이다.

| DB / 인원 | 기록 시간 | 참가자별 실제 일반 이동 | 성공 응답을 받은 아이템 명령 합계 | 20초 HTTP 오류 해제 후 복구 | 40초 WS 차단 해제 후 복구 |
| --- | --- | --- | --- | --- | --- |
| baseline / 3 | 613.074초 | 74 / 76 / 73 | 3 | 8.258초 | 8.009초 |
| baseline / 8 | 613.158초 | 72 / 75 / 75 / 74 / 75 / 75 / 74 / 71 | 27 | 6.793초 | 8.365초 |
| review / 3 | 613.093초 | 74 / 75 / 73 | 11 | 8.012초 | 8.018초 |
| review / 8 | 613.119초 | 74 / 75 / 75 / 73 / 74 / 75 / 75 / 71 | 20 | 3.515초 | 8.029초 |

전 arm에서 HTTP 오류 5회·동시 주입 최대 1, 본문/경로 보존 및 복구 후 실제 이동을 확인했다. 실제 loopback WebSocket 차단 동안 HTTP fallback으로 이동했고, 재연결 후 새 emote 프레임과 상대 화면 전달도 관찰했다. 참가자별 동시 STATE는 모두 최대 1이었다. 여기의 아이템 명령 수는 성공 응답 집계이며 끝까지 수행하지 못한 최종 consumed-grant 결합 판정과 구분한다. 네 ZIP의 SHA-256과 source tree, `trackedChanges=[]`를 대조했다.

설치된 Playwright 1.62.1은 일반 context 페이지에 focus emulation을 자동 적용한다. 공개 `connectOverCDP({noDefaults:true})`는 기존 default context에만 이 override를 생략한다. 별도 CDP session의 false 명령만으로 기존 session이 보유한 capture handle을 해제할 수 없다는 Chromium 구현도 확인했다. [Playwright 공식 API](https://playwright.dev/docs/api/class-browsertype#browser-type-connect-over-cdp-option-no-defaults), [Chromium EmulationHandler](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/content/browser/devtools/protocol/emulation_handler.cc), [Page lifecycle handler](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/content/browser/devtools/protocol/page_handler.cc).

후속 하니스는 lifecycle 대상만 독립 pinned Chromium의 default context로 연결하고, 정상 동작/정지 중 focus override를 같은 공개 CDP session이 소유하도록 한다. 짧은 실제 lifecycle 사전 확인 뒤 10분 시점의 실제 정지/복귀 검사를 유지한다. 합성 getter/이벤트를 실제 정지 증거로 사용하지 않는다. 이 변경의 실제 결과는 후속 실행에서 확인한다.

#### CI2 문서 오류와 자연 슬롯 관찰

baseline 8인 실행에서 완료된 document HTTP 400/SQLSTATE 22023 응답은 7건이다. bounded PostgreSQL 로그의 실제 오류는 `STALE_DOCUMENT` 9행이며 context는 `public.get_group_items_product_document_v1(uuid,uuid,jsonb,jsonb) line 9 at RAISE`다. 브라우저 완료 응답 수와 서버 로그 행 수를 같은 수치로 취급하지 않는다.

원본 [20261120024414 migration](../../supabase/migrations/20261120024414_group_items_s5.sql)의 해당 함수는 요청 frame의 pageId·revisionId·snapshotId·progressVersion이 현재 descriptor와 다르면 이 오류를 반환한다. 후속 [20261127013759 migration](../../supabase/migrations/20261127013759_s5_free_wiki_navigation.sql)도 이 guard를 유지한다. 7건 모두 오류 응답 뒤 **40~295ms 안에 document 200**이 이어졌고, 6건은 이후 실제 MOVED가 기록됐다. 마지막 건도 document 200과 성공 STATE 23건이 이어진 뒤 별개의 lifecycle assertion으로 끝났다. 요청 payload를 보관하지 않아 어느 필드가 달랐는지와 정확한 경합 순서는 확정하지 못했다. 현재 근거는 frame 불일치에 대한 계약상 거절을 가리키며, 이를 DB timeout이나 presence 후보 실패로 분류하지 않는다.

자연 보급에서는 review 8인의 player 7에게 **패링+정정 조합**이 43개 표본 중 40개 연속 표본에서 관측됐다. 첫 양성 52.727초, 마지막 609.567초로 관측 간격은 556.840초다. baseline 3인의 player 2는 패링 두 개가 41개 연속 표본에 있었다. 약 14초 간격으로 수집한 값이므로 전체 구간의 연속 사용 불가를 입증하지는 않는다. `noSelectableHeldSlot=0`도 UI에서 슬롯 선택이 가능했다는 의미이며 즉시 효과를 사용할 조건이 있었다는 의미가 아니다. **조합의 실제 발생은 재현됐지만, 버리기·재추첨·보급 제외 중 새 게임 규칙은 선택하거나 구현하지 않았다.**

#### Public RPC·populated migration의 실제 부분 결과

job `141305062081`은 runtime/핵심 검사를 통과한 뒤 마지막 복구 SQL 조립에서 실패했다. [artifact 15305531941](https://github.com/Yu-HsH/wiki/actions/runs/46249754000/artifacts/15305531941), ZIP SHA256 `e4a49e73e66732305dcf72154bddafbaa40e67f83ade78c9d0298aa0189c8122`를 확인했다.

| 확인 | 실제 관찰 |
| --- | --- |
| Runtime | CLI 2.114.0, PostgreSQL 17.6, 고정 ECR image ID/RepoDigest 일치 |
| 적용 전 fixture | 실제 인증 3인 방·이동 1회·receipt를 먼저 커밋 |
| Baseline | public STATE가 실제 transactionid 잠금을 기다리며 명시적 해제 후 반환 |
| 후보 STATE | 같은 stale presence 잠금을 유지한 동안 28.254ms에 반환 |
| Action·동일 요청 경합 중 STATE | 두 action이 실제 잠금 체인에서 대기하는 동안 19.735ms에 반환 |
| CLI 적용 | 이력 75→76, 83개 S5 테이블의 모든 행 지문과 schema/table ACL·RLS·정책 보존 |
| 함수 호환성 | grant reader와 새 private helper만 변경, public wrapper와 legacy 불변. 격리 baseline의 grant/legacy exact SHA는 18:35:12 KST 운영 읽기 관측과 모두 일치 |
| 중복·재전송 | 실제 이동 1회·product receipt 1개·engine receipt 1개·progress +1. 동시 응답 동일, 이후 replay 추가 receipt 0, 같은 request의 다른 payload 거부 |
| 보급 | 0~4회차 각각 3명, 총 15개 결정. 세 참가자 진행 일치, 보유 최대 2, orphan receipt 0 |
| 복구 | 캡처한 `CREATE FUNCTION` 문장 뒤 구분자 누락으로 `DROP FUNCTION` 앞 syntax error. 최종 복구 assertions는 미실행 |

83개 테이블과 security 전후 JSON을 별도로 대조했다. baseline 약 82ms는 하니스의 잠금 해제 시점을 포함하므로 속도 개선율의 근거로 사용하지 않는다. 후보 응답 수치도 이 격리 표본의 관찰이며 전체 RPC 시간 상한이 아니다.

실패 artifact에 `END $function$` 직후 `DROP FUNCTION`이 이어지는 것을 확인했고, 원본 함수 본문 밖에 문장 구분자만 추가했다. 후보 SQL·manifest SHA는 동일하다. 마지막 cleanup assertions를 summary에 명시하는 보정도 포함했다. Node 구문·diff 검사 및 복구 이후 assertions/cleanup 정적 검토를 통과했으며 실제 복구 결과는 다음 실행으로 확인한다.

### 확장 CI 3 — `0a3fe88`

2026-11-29 KST, source `0a3fe88cdbc8a2d45911c3d43563bcf5dd88521c`, checkout `5dc78ad270bab3e9f0d84dbe856998e4da735ec3`, 동일 tree `3e41789cb7d951e1350391c2d6c481d5b8b1b2b1`.

**Public RPC 경합·populated migration·원본 복구·cleanup을 모두 통과했다.** [run 46250248314의 job 141308536361](https://github.com/Yu-HsH/wiki/actions/runs/46250248314/job/141308536361). 종료 시각은 19:10:53 KST이며 [artifact 15306256908](https://github.com/Yu-HsH/wiki/actions/runs/46250248314/artifacts/15306256908)의 13개 파일과 ZIP SHA256 `953ffb0579e7cd9fb45d753a4ad3acef7dd5840b03cb9f3484ac58a6b76d3592`를 확인했다.

- 공식 GHCR PostgreSQL 17.6.1.158의 실행 image ID와 repository digest가 고정 pin과 일치했고 server는 17.6이었다.
- 실제 인증 3인 방·이동·receipt를 커밋한 75개 DB에 CLI로 후보를 적용해 이력 76개가 됐다. **83개 테이블의 모든 행 지문**, ACL/RLS/정책, public wrapper와 legacy 정의가 보존됐다. root migration 75개는 그대로다.
- 기존 public STATE의 presence 잠금 대기를 실제 관측했다. 후보 STATE는 그 잠금을 유지한 상태에서 **26.158ms**, 실제 action·동일 요청이 잠금 체인에서 대기하는 중에는 **16.467ms**에 반환했다. 이 값은 격리 표본이며 성능 보장이나 최초 운영 장애 원인 확정을 뜻하지 않는다.
- 동시 동일 요청·이후 replay는 이동 1회·product receipt 1개·engine receipt 1개·progress +1을 유지했다. 다른 payload의 같은 request는 거부됐다. 보급 0~4회차 각 3명, 15개 결정과 3명 progress head가 일치하고 orphan receipt는 0이었다.
- 복구 트랜잭션 안에서 **캡처한 원본 함수·소유자·ACL·설정과 security를 정확히 복원**했고 게임 데이터가 보존됐다. drill ROLLBACK 뒤 후보 catalog와 76개 이력이 유지됐다. blocker 종료, 원래 owner membership 복원, root 75파일 불변 및 Docker 제거도 성공했다.
- baseline grant/legacy exact SHA는 18:35:12 KST 운영 읽기 관측과 모두 일치했다. SQL 후보 SHA256은 `8d6c2e2dcde78225a3c9efcdd0050f9ae16906ff29104c0d791b3556720a79f6`으로 변경이 없다. [후보 및 적용/복구 경계](../../server-proposals/s5-presence-contention-20261129/README.md)

**순수 75개 종합 회귀와 UI/Frontend도 성공했다.** [baseline run 46250248271](https://github.com/Yu-HsH/wiki/actions/runs/46250248271)은 pgTAP 41파일/1,728단언과 일반 경기·v4·S5 3/4/8인 완주·F5·재경기를 통과했으며 후보 SQL 3단계는 실제 skipped였다. hold 240.522초, 15초 HTTP 오류 4회, 해제 후 5.532초 자동 복구, 본문 소실/변경 0, 동시 STATE 최대 1, scope 오류 0, 보급 3→10이다. 종료 전환 요청 1건의 failed/unreadable은 별도 기록했다. [artifact 15305494388](https://github.com/Yu-HsH/wiki/actions/runs/46250248271/artifacts/15305494388), ZIP SHA256 `08b2b357eb85e597968cf27d7ecffee7ef387d4c4e87872bdaa2f1e628190663`.

Frontend `46250248285`의 963/963·build, Goal `46250248292`, Kion responsive `46250248376`, Kion integrated `46250248338`도 최종 성공했다. 지속 검사 하니스는 CI2와 동일하므로 lifecycle 보정 소스의 다음 실행으로 최종 판정한다. 후속 PR revision이 도착하면 오래된 진행 중 비교를 취소하고 최신 revision의 네 arm 전체를 실행하도록 concurrency를 조정했다. 수동 실행의 취소 정책은 유지하며, 취소된 arm을 성공으로 표시하지 않는다.

CI4 게시 후 CI3의 네 지속 job `141308536132`, `141308536309`, `141308536319`, `141308536394`는 실제 `cancelled`로 종료됐다. public job의 성공과 이 취소된 비교를 구분한다.

### 확장 CI 4 — `d141927`

2026-11-29 KST, source `d141927d28b9f5b3681304020d13b6c1e44550a1`, checkout `c2a919ff7bb0f84f1c648bec6caf69bcfdb16297`, 동일 tree `1afd1cfecd65ecaa18a4683f3432e6253df7bbb2`. 이번 변경은 실제 native lifecycle을 관측하기 위한 검사기와 기록이며 앱·기존 75개 migration·Edge·패키지 및 후보 SQL은 동일하다.

**Public RPC·populated migration·복구는 다시 전체 성공했다.** [run 46251661747 / job 141311151046](https://github.com/Yu-HsH/wiki/actions/runs/46251661747/job/141311151046), 완료 19:20:37 KST. [artifact 15305808254](https://github.com/Yu-HsH/wiki/actions/runs/46251661747/artifacts/15305808254)의 13개 파일과 ZIP SHA256 `a53d33eaab499a2b74dd9f356f707af84fd346c2536680d95d6e2bd8097dcf87`를 확인했다.

- 고정 PostgreSQL 17.6.1.158 image/digest·실제 server 17.6에서 75→76 CLI 적용과 기존 83개 테이블 내용 보존을 확인했다. root 75개 파일, public wrapper·legacy·권한·RLS/정책은 그대로다.
- presence 잠금 유지 중 후보 STATE **29.887ms**, 실제 action·동일 요청 잠금 체인 유지 중 STATE **18.498ms** 반환을 관측했다. 단일 결정적 잠금 시나리오의 시간이며 성능 상한·운영 최초 장애 원인 해소를 뜻하지 않는다.
- 실제 이동 1회·product/engine receipt 각 1개·progress +1, 동일 요청 replay 추가 receipt 0, 다른 payload 거절, 보급 15개 결정·3명 head 일치·orphan 0을 확인했다.
- 원본 함수·소유자·ACL·설정 복구와 데이터 보존, drill ROLLBACK 뒤 후보/이력76 유지, blocker·membership·root75·Docker cleanup을 모두 통과했다. 원본 grant/legacy exact SHA는 운영 읽기 관측과 일치한다.

Frontend `46251661744`, Goal `46251661755`, Kion responsive `46251661772`, Kion integrated `46251661761`은 모두 success다. Node 963/963·build, 목표 설명, 아이템 fixture 9화면·패링 클릭 9회·가로 넘침 없음 및 일반 키온 통합 회귀를 확인했다.

**순수 75개 종합도 성공했다.** [run 46251661784 / job 141311023871](https://github.com/Yu-HsH/wiki/actions/runs/46251661784/job/141311023871)은 pgTAP 41파일/1,728단언, 일반 경기·v4·S5 3/4/8인 완주·F5·재경기를 통과했고 후보 SQL 3단계는 실제 skipped였다. hold 240.518초, 45.000~60.001초에 503/PGRST003 4회, 해제 후 **4.528초** 자동 복구, 본문 소실/변경 0, 참가자별 동시 STATE 최대 1, scope 오류 0과 보급 3→10을 확인했다. 종료 구간 player 3의 failed/unreadable 각각 1은 유지했다. [artifact 15306347786](https://github.com/Yu-HsH/wiki/actions/runs/46251661784/artifacts/15306347786)의 ZIP SHA256은 `d3acc7b212ee31fe8ecaf261104bbaf6d04454ac8f377bb53fdbb81288cb0e6a`다.

#### 지속 비교 — 실제 lifecycle 사전 검사와 앱 문서 교체

네 arm의 **빈 페이지 1초 native 사전 검사는 모두 통과**했다. trusted hidden/freeze/resume/visible 이벤트, 실제 정지 1001.2~1002.1ms와 정지 중 timer tick 0을 확인했다. 그러나 실제 경기 10분 시점의 12초 정지/복귀에서는 세 arm의 관측 전역 객체가 사라졌고, baseline 8인은 `Execution context was destroyed, most likely because of a navigation`으로 중단됐다. 실패 캡처에도 앱 초기 준비 화면이 관측됐다. 본게임의 실제 정지/복구·15분 완료·최종 서버 검사·완주/재경기는 **통과가 아니다**.

| DB / 인원 | 종료까지 기록 | 마지막 약 600초 DB: 정상 이동 / 자연 보급 / 소비 grant 합계 | artifact |
| --- | ---: | --- | --- |
| baseline / 3 | 613.024초 | 218 / 33 / 28 | [15306483649](https://github.com/Yu-HsH/wiki/actions/runs/46251661747/artifacts/15306483649) |
| baseline / 8 | 614.969초 | 581 / 44 / 29 | [15306787236](https://github.com/Yu-HsH/wiki/actions/runs/46251661747/artifacts/15306787236) |
| review / 3 | 613.450초 | 218 / 21 / 15 | [15306961103](https://github.com/Yu-HsH/wiki/actions/runs/46251661747/artifacts/15306961103) |
| review / 8 | 614.837초 | 580 / 54 / 42 | [15307115191](https://github.com/Yu-HsH/wiki/actions/runs/46251661747/artifacts/15307115191) |

총 40개 DB checkpoint에서 중복 product/engine request·movement step과 product-engine 문서/진행 head 불일치·계수 역행은 0이었다. source/checkout tree와 작업 트리 불변, baseline/helper 부재 및 review/helper 존재·관련 함수 지문도 확인했다. `naturalGrants`는 source_round가 있는 보급만, `consumedGrants`는 보상·전달을 포함한 모든 소비를 센다. 두 값의 차이를 보유량으로 간주하지 않으며 개별 grant/receipt FK 전체를 이 표만으로 검증했다고 주장하지 않는다.

이 runner는 Vite 개발 서버를 사용했다. 고정 Vite 8.3.8의 `dist/client/client.mjs`는 열린 HMR socket의 close를 `vite:ws:disconnect`로 바꾸고 서버 ping 성공 뒤 `location.reload()`한다. 빈 페이지 preflight에는 이 client가 없었다. 실제 경기에서의 문서 교체와 일치하는 경로지만 CI4에는 해당 HMR console/frame navigation 원인 계측이 없어 직접 원인 확정은 보류한다.

후속 검사는 sustained 모드만 같은 소스·모드·공개 플래그의 Vite build를 로컬 preview로 제공하고, 실제 경기 문서에서 먼저 native 정지/복귀를 확인한다. 10분 시점의 12초 정지와 전체 15분·최종 정합성·완주 조건은 유지한다. 문서 identity 변경·main-frame navigation을 명시적으로 실패시키고 lifecycle 증거를 브라우저 밖에도 보존하여 페이지 교체를 숨기지 않는다. 후속 실행의 실제 판정은 별도로 기록한다.

### 확장 CI 5 — `5f37437`

2026-11-29 KST, source `5f3743702e7436ebcef7bd310127e1075d811beb`, checkout `00fcd6cd35565418eddde780062dc9bb0b7df41a`, 동일 tree `e1a434e97f3ca853f188e5b433de7c31ec8afc39`. 이번 변경도 검사기와 기록뿐이며 앱·패키지·기존 migration/Edge·SQL 후보는 동일하다.

- Frontend `46253875355`의 963/963·build, Goal `46253875369`, Kion responsive `46253875388`, Integrated `46253875353`은 최종 success다.
- [순수 75 migration job 141317995434](https://github.com/Yu-HsH/wiki/actions/runs/46253875342/job/141317995434)은 최종 success이며 후보 SQL apply·verify·contention 세 단계는 실제 skipped다. pgTAP 41개 파일/1,728개 검사와 기본·v4·S5 3/4/8인 완주·재경기·cleanup을 재확인했다. 4분 hold 240.532초에서 45.001~60.002초에 503/PGRST003 4회를 주입하고 종료 3.525초 뒤 자동 복구했다. 문서 유실/변경 0, 동시 STATE 최대1, invalid scope0, 보급 round3~10, 참가자별 실제 목표 클릭1회다. active hold 이후 종료 전환에서는 참가자1·3의 HTTP200 응답이 각각 failed/unreadable 1건이므로 전체 오류0으로 표현하지 않는다. [artifact 15307074030](https://github.com/Yu-HsH/wiki/actions/runs/46253875342/artifacts/15307074030) ZIP SHA256 `bd6c218cf9fc88c33966de60e502fd733add3be1b7a0f96a86cb7b0f1272f9ea`를 확인했다.
- [public job 141317995800](https://github.com/Yu-HsH/wiki/actions/runs/46253875361/job/141317995800)은 19:47:33 KST에 전체 success다. 실제 CLI 75→76·83개 테이블 데이터/권한 보존·공개 RPC 경합/중복 처리/보급·원본 복구와 cleanup을 재확인했다. [artifact 15307211306](https://github.com/Yu-HsH/wiki/actions/runs/46253875361/artifacts/15307211306)의 ZIP SHA256 `7d14803ba6b94d9475c43c08a163c59b99beb17e44d2e6990384922f41a53c5e`와 before/after 데이터·보안 JSON을 독립 대조했다.
- 네 sustained arm은 build/preview의 정확한 HTML 제공과 빈 페이지 native preflight를 통과했지만, 경기 생성 전 `아이템전으로 진행` checkbox를 찾는 단계에서 20초 timeout으로 모두 실패했다. 실제 캡처는 빈 root였다. 실제 경기 12초 preflight·15분 workload·checkpoint·finalServer가 **시작되지 않았으므로 플레이 정합성을 판정하지 않는다**.

실패 JSON에는 당시 pageerror·script/CSS 실패가 보존되지 않아 현장 오류명을 확정하지 못했다. 후속 진단에서는 `main.jsx`가 App과 appStyles의 동적 import 완료 후 처음 render하고, Vite built preload가 CSS link의 load를 기다리는 것을 확인했다. 기존 격리 하니스는 모든 HTTPS를 abort하는데 필수 CSS에 외부 font stylesheet `@import`가 있었다. Chromium은 가져온 CSS의 오류를 부모 stylesheet/link 오류로 전달한다. [StyleRuleImport](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/third_party/blink/renderer/core/css/style_rule_import.cc), [StyleSheetContents](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/third_party/blink/renderer/core/css/style_sheet_contents.cc), [LinkStyle](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/third_party/blink/renderer/core/html/link_style.cc). 이는 빈 화면에 부합하는 경로이며 CI5의 직접 오류 로그를 대신하지 않는다.

같은 mode와 로컬 dummy env의 별도 build에서 entry/App/GroupRaceParts/appStyles JS와 필수 CSS 4개의 loopback HTTP status·MIME·파일 바이트 및 SPA fallback은 정상으로 확인됐다. 실제 built entry의 Node ESM/JSDOM 초기 평가도 CSS load와 네트워크만 대체한 조건에서 로그인 UI를 렌더했다. 이 진단은 실제 Chromium 통과가 아니다.

후속 검사기는 소스에 명시된 Pretendard·Google Fonts **외부 stylesheet 두 주소만** 빈 `text/css` 200 fixture로 처리한다. 그 외 HTTPS 차단, 실제 로컬 Auth·RPC·아이템/이동·native lifecycle·15분 기준은 유지한다. 실제 font/CDN 가용성이나 실제 글꼴 렌더링 검증으로 해석하지 않는다. pageerror·preload error·script/CSS/font/document 실패와 root 상태를 별도 산출물에 남겨 다음 실패 원인을 보존한다. 운영의 외부 font/CDN 실패 시 부팅 내구성은 이번 격리 경기 검증으로 입증하지 않는다.

### 확장 CI 6 — `f9eb92f`

2026-11-29 KST, source `f9eb92f7d70bf9c9ea4c7fde49ffb33ad788949d`, 실제 checkout `e6ab016bd80af8eb2cd1d551164a975b8d6841d5`, 동일 tree `a7dff24aa0b5b33e8184bbea654382b7e0769c55`. 앱·패키지·기존 migration/Edge·SQL 후보는 동일하며 앞 절의 정확한 두 외부 stylesheet fixture와 실패 진단만 검사기에 추가했다.

- Frontend `46255185648`, Goal `46255185646`, Kion responsive `46255185660`, Integrated `46255185721`은 최종 success다. Node963/963·build, Kion20/20·OFF/ON build, 목표 설명390px, 참가자 로비6/경기4 viewport, 아이템 fixture9화면·실제 패링 클릭9회와 가로 넘침0을 확인했다. 아이템 결과 JSON은 CI5와 같아 추가 수동 UI 재시험은 하지 않았다.
- [순수75 종합 job141322083621](https://github.com/Yu-HsH/wiki/actions/runs/46255185656/job/141322083621)은 최종 success다. 실제75 migrations, pgTAP41/1,728, 기본·v4·S5 3/4/8인 완주/재경기와 Docker cleanup을 확인했고 후보SQL 세 단계는 실제 skipped다. 4분 hold240.519초·45.000~60.000초503/PGRST003 4회·해제후4.026초 자동복구였다. 문서 유실/변경0·동시STATE1·invalidScope0·보급3~10·각목표클릭1회다. 종료 전환 참가자3의 HTTP200 요청242.236~242.629초는 failed/unreadable 각1로 별도 남긴다. [artifact15307368659](https://github.com/Yu-HsH/wiki/actions/runs/46255185656/artifacts/15307368659) ZIP SHA256 `1e90b98ac2abf115fde5639056e49f5ada4c4afacf5dafc595c28e7a27df19b9`를 다운로드해 확인했다.
- [public job 141322084155](https://github.com/Yu-HsH/wiki/actions/runs/46255185701/job/141322084155)은 전체 success다. 실제75→76·83개 테이블 데이터/권한·기존 함수·receipt1회/재전송0·보급15·원본복구/ROLLBACK/cleanup을 재통과했다. 잠금 유지 중 STATE27.367ms, action/중복 요청 경합 중19.752ms는 해당 격리 실행의 단일 관찰값이다. [artifact15307467319](https://github.com/Yu-HsH/wiki/actions/runs/46255185701/artifacts/15307467319) ZIP SHA256 `f540df1b6b24b3a438fdebb2a880344e264461c88c449bddf9376a2431acc7f8`와13개 파일을 독립 대조했다.

#### review 3인 — 정상 연결 복구와 자동 이동 경로 제한의 구분

이 arm은 built 앱 부팅 및 **실제 경기의12초 native 정지/복귀 preflight**를 통과했다. 이후 `NO_REAL_MOVE_AFTER_STATE_RECOVERY`로267초 부근에 실패했지만, 실패명만으로 재연결 때문에 이동이 멈췄다고 분류하지 않는다.

참가자3의 마지막 `MOVED`는18.603초였고,26.489~26.546초의 일반 이동은`TRAP_STOPPED`로 거절됐다. 이후 일반 이동 요청 자체가 없었으며, `no-currently-enabled-loop-link`27회와 효과 없는 정정 요청16회가 기록됐다. 화면에서는 다른 순환 문서로 가는 한 링크만 회색/비활성이며 출발·목표 후보 링크는 활성 상태였다. HTTP 장애 주입은200.033초로 정체보다 훨씬 뒤이며,220.119초 해제 뒤222.125초에 readOnly=false/reconnecting=false와 정상 STATE로 회복했다. 본문·경로 digest도 유지됐다.

기존 [S5 migration](../../supabase/migrations/20261120024414_group_items_s5.sql)의 `ink_s4_trap_hit_v1`·`ink_s5_trap_sealed_v1`에서 강화 깜짝상자의 `trap_seal`은 현재 progress/page/revision 방문 프레임 동안 유지되며 다른 문서로 이동하면 끝난다. `ink_s4_attack_defense_v1`의 긴급정정 해제 대상에는 포함되지 않는다. 활성 출구 두 개가 남아 있으므로 출구가 없을 때의 보호 분기도 적용되지 않는다. 이 계약과 관측은 두 순환 문서만 선택하는 자동 플레이가 사용 가능한 비목표 출구를 무시한 경우와 부합한다. 개별 effect DB 행은 산출물에 없으므로 그 행의 ID/내용까지 직접 관측했다고 주장하지 않는다.

후속 하니스는 목표 문서를 제외하고 실제 화면에서 활성인 기존 출발 후보까지 우회 대상으로 사용한다. 봉쇄 링크를 강제로 누르거나 RPC를 직접 호출하지 않으며, 아이템·RNG·봉쇄 규칙·15분·매분 실제 이동·장애 뒤 이동·최종 DB 정합성·완주/재경기 기준을 유지한다. 나머지 CI6 arm과 후속 실행의 실제 판정은 별도로 기록한다.

#### CI6 나머지 세 arm — 실제15분·최종 DB·완주/재경기 통과

세 job의 `outcome=passed`, `itemUseObserved=true`, `finalServer` 및 `finishAndRematch=true`를 원본 JSON으로 확인했다. 아래 시간은 사전12초 native 검사와 이후 완주/재경기를 제외한 독립900,000ms workload다. 모든 참가자가15개 분 구간마다 실제 링크 이동을 수행했다.

| DB / 인원 | 실제 workload | 참가자별 정상 이동 | 자연 지급 / 전체 소비 grant | HTTP 장애 해제→정상복구 | WS 차단 해제→정상복구 |
| --- | ---: | --- | ---: | ---: | ---: |
| 원본75 / 3 | 900.155초 | 110 / 108 / 109, 합327 | 21 / 15 | 2.756초 | 8.010초 |
| 원본75 / 8 | 900.757초 | 108 / 109 / 110 / 110 / 111 / 110 / 109 / 108, 합875 | 68 / 52 | 2.263초 | 8.020초 |
| 검토SQL / 8 | 900.254초 | 110 / 110 / 110 / 110 / 109 / 110 / 110 / 107, 합876 | 39 / 27 | 4.295초 | 8.046초 |

자연 지급은 source_round가 있는 grant이며 전체 소비는 보상/도둑 등으로 생긴 grant도 포함하므로 두 수를 빼서 남은 가방으로 해석하지 않는다. 20초503 주입 뒤 실제 이동,40초 실제WS 차단 동안 HTTP fallback 이동·재연결 뒤 새로운 키온 전달을 각각 확인했다. 경기10분 시점 native freeze는12.0135/12.0135/12.0178초였고 정지 중 타이머 증가0, 동일 문서/본문/경로 보존, 복귀 뒤 정상STATE와 실제 이동을 확인했다. 실제OS 백그라운드 중단이나 운영WSS 시험은 아니다.

각16개 서버 snapshot(초기1+중간14+최종1)의 중복 product/engine request·중복 이동·진행 head 불일치·계수 역행은0이었다. finalServer는 목표 클릭 전 전원playing 상태이며, 그 뒤 실제 목표 클릭·종료·순위/XP·새 재경기방 전원 재입장/준비/시작과 기존 결과/XP 개수 불변을 별도로 통과했다. 이세성공을 실패한review3의15분 성공으로 대신하지 않는다. 다음 실행은 우회 하니스만 바꾸고 네 조합의 최종 결과를 다시 기록한다.

전체 요청 오류0이라는 뜻은 아니다. baseline3의 문서400/22023 2건과 baseline8의6건은 각각 실패 응답 종료18~60ms 뒤 새 문서200으로 복구했고 이후 실제 이동을 확인했다. baseline8 참가자7의 STATE400/P0001 1건은905.645초에 시작해905.706초에 끝났으며900.757초 workload 이후 완주 전환 구간이다. 정확한 서버 오류 메시지는 저장되지 않아 원인을 단정하지 않는다. 주입한503·종료 중 취소도 별도로 보존했다.

baseline8 참가자1의 패링+정정 조합은107.392~899.583초의56개 연속 표본에서 관측됐다(표본 양끝 간격792.191초). 그 참가자는 정상 이동108회를 완료했지만 두 조건부 아이템을 비우기 어려운 정책 문제는 그대로 남는다. 가방 버리기나 보급 교체 정책을 이번 검증으로 해결했다고 표시하지 않는다.

[지속 검증 결과 JSON](WIKI-RACE-PR71-CI6-SUSTAINED-2026-11-29.json)에 네 arm의 source/checkout/tree·실제 시간·개별 이동·아이템 소비·native/HTTP/WS·DB·실패·artifact 지문을 보존했다. 네 ZIP은 다운로드한 바이트와 게시 지문을 대조했다.

| DB / 인원 | artifact | ZIP SHA256 |
| --- | --- | --- |
| 원본75 / 3 | [15308213153](https://github.com/Yu-HsH/wiki/actions/runs/46255185701/artifacts/15308213153) | `d3bf001ebdd3efaf6061cf50d285077ca4bb8bb58a1fe690fbff649a115ababe` |
| 원본75 / 8 | [15307899753](https://github.com/Yu-HsH/wiki/actions/runs/46255185701/artifacts/15307899753) | `d7a1ac745c995527d17a069262d866c4a14f5138ea83564aaa40ef9e658af206` |
| 검토SQL / 3 | [15308281013](https://github.com/Yu-HsH/wiki/actions/runs/46255185701/artifacts/15308281013) | `4c2fa6fc01616dbaf42e44cbd9700337d28e28b295978aeff7621cfa8f470686` |
| 검토SQL / 8 | [15307994580](https://github.com/Yu-HsH/wiki/actions/runs/46255185701/artifacts/15307994580) | `18b2507c7ea195cf6417c803d6818a889ada791ac697f57aa1e8922d56cc0ce3` |

### 확장 CI 7 — `07b307b`

2026-11-29 KST, source `07b307b8e1392281c40a90455eae69731614cff1`, 실제 Actions checkout `83c76f664c52d9bc185c6f6b973c28fbd2b4f6ed`, 동일 tree `7b6c998b392bbe2917194c6d8729c6dc4125e54a`. CI6 이후 검사기에 실제 활성 출발 문서를 이용하는 우회만 추가했다. 앱·패키지·기존 migration/Edge·SQL 후보는 그대로다. 아래 결과의 검증 기준은 이 소스이며, 이후 증거를 보존하는 문서 전용 커밋의 새 CI가 통과했다는 의미로 확대하지 않는다.

#### UI 및 원본 75 migration 종합 회귀

Frontend [46257226856](https://github.com/Yu-HsH/wiki/actions/runs/46257226856), Goal [46257226820](https://github.com/Yu-HsH/wiki/actions/runs/46257226820), Kion responsive [46257226826](https://github.com/Yu-HsH/wiki/actions/runs/46257226826), Integrated [46257226791](https://github.com/Yu-HsH/wiki/actions/runs/46257226791)은 모두 최종 success다. Node 963/963·build, Kion 20/20·OFF/ON build, 목표 설명 390px, 아이템 fixture 9화면·실제 패링 클릭 9회·가로 넘침 0을 확인했다. 아이템 결과 JSON은 CI6와 같아 이미지를 다시 다운로드하거나 같은 수동 UI 검사를 반복하지 않았다.

[순수 75 종합 job 141328510436](https://github.com/Yu-HsH/wiki/actions/runs/46257226792/job/141328510436)도 최종 success다. 후보 SQL apply·verify·contention 세 단계는 실제 skipped다. pgTAP 41파일/1,728단언, 일반·v4·S5 3/4/8인 실제 완주·XP·F5·재경기와 Docker 볼륨 cleanup을 통과했다. [artifact 15309530083](https://github.com/Yu-HsH/wiki/actions/runs/46257226792/artifacts/15309530083)의 다운로드 ZIP SHA256은 `d8c8ff86c2c2af8f4713d85482cead9d54048be83a60ba20d13f38d222593a93`로 일치했다.

고정 문서 hold는 **240.516초**다. 참가자2에게 45.000~60.000초에 HTTP 503/PGRST003 4회를 주입했으며, 해제 **3.523초** 후 정상 STATE와 조작 복구를 확인했다. 본문 유실/변경 0, 동시 STATE 최대1, invalid scope 0, 복구 뒤 보급 round3~10, 각 참가자의 실제 목표 클릭1회와 완주/재경기를 확인했다. hold 이후 종료 전환 참가자3의 STATE 요청 242.270~242.721초 한 건은 실패했고 HTTP status는 `null`, unreadableResponses는 0이다. CI6의 HTTP200 뒤 unreadable1과 구분하며, 전체 수명에서 요청 오류가 0이었다고 표시하지 않는다.

#### Public RPC·기존 데이터 migration·복구 리허설

[public job 141328510536](https://github.com/Yu-HsH/wiki/actions/runs/46257226827/job/141328510536)은 **20:27:53 KST**에 최종 success다. 실제 경기·이동·receipt가 있는 DB에 CLI migration 75→76을 적용하고 83개 테이블 데이터와 ACL/RLS·public wrapper·legacy 함수 보존을 확인했다. 잠금을 유지한 동안 후보 STATE는 29.149ms, 실제 action과 동일 요청이 대기하는 경합 동안 STATE는 20.582ms에 반환했다. 이는 격리된 단일 관찰이며 운영 성능 보장이 아니다.

허용된 같은 요청은 이동1회·product receipt1개·engine receipt1개·progress+1이며 이후 재전송의 추가 receipt는0, 다른 payload는 거부됐다. synthetic fixture의 due round0~4·3명에 대한 보급 결정15개와 orphan0을 확인했다. 자연 시간 보급은 아래 지속 검사와 구분한다. 원본 함수·권한·데이터 복구를 트랜잭션 안에서 확인하고 ROLLBACK 뒤 후보와 이력76이 유지됨을 확인했다. blocker·role membership·Docker 정리와 원본 root75 불변도 통과했다.

[artifact 15308670724](https://github.com/Yu-HsH/wiki/actions/runs/46257226827/artifacts/15308670724)의 ZIP SHA256은 `63607d19fd1ae29bae2e5c69c204f8fadf35295fc42b9d27658ccec13dcc24a5`, summary SHA256은 `3dab96f9ac455661f69fcc101066b1f8a7800c43b7ae9c24690e21572a2ca3a9`다. 데이터·보안 before/after JSON을 별도로 대조했다. 상세는 [CI7 public 검증 JSON](../../server-proposals/s5-presence-contention-20261129/ci7-validation.json)에 보존한다.


#### CI7 네 조합 — 실제 15분·장애 복구·완주/재경기 모두 통과

[확장 run 46257226827](https://github.com/Yu-HsH/wiki/actions/runs/46257226827)의 public 및 sustained 네 job은 모두 최종 success이며 Docker 정리까지 완료됐다. 원본 JSON의 `outcome=passed`, `itemUseObserved=true`, `finalServer`, `finishAndRematch=true`와 실제 checkout/tree 및 실행 중 변경0을 확인했다. **아래 시간은 실제 경기의12초 native 사전 검사와 이후 완주/재경기를 제외한 독립900,000ms workload**다.

| DB / 인원 | 실제 workload | 참가자별 정상 이동 | 자연 지급 / 전체 소비 grant | HTTP 해제→정상복구 | WS 해제→정상복구 |
| --- | ---: | --- | ---: | ---: | ---: |
| 원본75 / 3 | 900.261초 | 109 / 111 / 109, 합329 | 22 / 16 | 2.255초 | 8.008초 |
| 원본75 / 8 | 900.613초 | 109 / 111 / 111 / 111 / 111 / 110 / 111 / 107, 합881 | 35 / 20 | 6.301초 | 8.015초 |
| 검토SQL / 3 | 900.290초 | 110 / 111 / 108, 합329 | 11 / 5 | 2.003초 | 8.011초 |
| 검토SQL / 8 | 900.316초 | 109 / 109 / 110 / 111 / 110 / 109 / 111 / 108, 합877 | 44 / 31 | 3.504초 | 7.769초 |

네 경기 총 정상 이동은2,416회, 전체 소비 grant는72개다. 22명 모두15개 분 구간마다 실제 링크 이동을 했다. 자연 지급은 source_round가 있는 grant, 전체 소비는 그 외 보상/도둑 grant도 포함하므로 차액을 보유 수로 계산하지 않는다. 아이템 사용 검증은 경기 조합 단위이며 review3의 참가자1, review8의 참가자3·6·7은 소비0이었다. 모든 참가자가 아이템을 사용했다고 표시하지 않는다.

HTTP STATE에20초503/PGRST003을 각각4/5/4/5회 주입했고 동시 주입 최대1, 본문·경로 보존과 해제 뒤 실제 이동을 확인했다. 실제 로컬 WebSocket40초 차단 동안에도 HTTP fallback으로 이동했고 재연결 뒤 새 서버 프레임 및 상대에게 새 키온 전달을 확인했다. 참가자별 STATE·ROOM_STATE 동시 요청 최대1, invalid scope 및 충돌 receipt0이었다.

10분 시점 Chromium native 정지는 각각12.0077/12.0353/12.0075/12.0572초였다. trusted hidden/freeze/resume/visible, 정지 중 타이머 증가0, 동일 loader/timeOrigin·문서·본문·경로를 확인했으며 복귀251/506/502/255ms 후 정상 상태와 후속 실제 이동을 확인했다. 합성 이벤트가 아니지만 실제 OS 절전·모바일 백그라운드 또는 운영WSS 시험도 아니다. 정확한 두 외부 font stylesheet만 격리 fixture로 제공한 조건은 유지한다.

초기·중간·최종의 **64개 서버 스냅샷**을 별도 검토했다. 모든 snapshot의 DB variant·migration history75·원본/후보 grant reader·helper 유무·legacy 지문이 맞았다. 중복 product/engine request·movement step0, product/engine 진행 head 일치, receipt·진행·grant 집계 역행0이다. 22명의 실제 고유 `normal_link:MOVED` 수가 control 및 finalServer normalMoves와 각각 일치했다. **finalServer는 목표 완주 전** 스냅샷이며, 그 뒤 실제 목표 클릭→member/room 종료→결과/순위/XP→F5→새 방 전원 재입장/준비/시작과 기존 결과·XP 개수 불변을 별도 검증했다.

#### CI7 오류·자연 슬롯·우회 coverage의 경계

- 본15분 중 비주입 document400/22023은 원본75의3인1건·8인25건이었다. 26건 모두 실패 응답 종료12~113ms 뒤 정상 document200이 이어졌고 이후 실제 MOVED도 확인했다. 이전 CI2의 실제 `STALE_DOCUMENT` 로그와 현재 원본 코드의 frame guard는 해석 근거지만, CI7에서 수집하지 않은 정확한 PostgreSQL 예외 메시지를 관측한 것으로 대신하지 않는다.
- 원본75·8인의 참가자4 STATE400/P0001은904.051~904.113초로900.613초 workload가 끝난 뒤 목표 완주 전환 구간이다. 목표 MOVED는904.031~904.101초, 이후 ROOM_STATE finished는907.044초였다. 종료 경합은 가설이며 원 오류 메시지·동일 scope 후속 정상STATE는 미수집이다. 네 조합의 본15분 중 STATE400은0, 전체 timeout은0이다. 이외 원본8인 문서 요청 취소1건과 종료 구간 취소도 JSON에 보존했다. 전체 수명에서 오류0이었다고 표시하지 않는다.
- 원본8인 참가자3의 패링+정정은64.272~78.332초의 두 표본에서 다시 관측됐다. 앞선 CI6에서는 원본8인 참가자1의56개 연속 표본, 양끝 간격13분12.191초 동안 관측됐다. 표본 사이의 연속 상태를 입증하지는 않으며 새 버리기·교체 정책은 여전히 구현하지 않았다.
- 새 검사기의 `startDetourMoves`는 네 조합의 모든 참가자에서0이었다. 목표를 제외한 기존 두 루프 문서만 선택했다. **CI7의 전체15분 성공은 확인했지만, CI6의 봉쇄 상황을 새 우회 분기로 통과하는 실행은 이번 자연 추첨에서 관측되지 않았다.** 우회 선택·비목표 검증·실제 DOM 클릭 경로는 정적 독립 리뷰 범위로 남긴다. 무작위 실행을 반복하여 미관측 분기의 검증으로 과장하지 않는다.

네 ZIP의 다운로드 바이트와 GitHub 게시 SHA, ZIP 내부/추출 JSON 일치를 확인했다. root는 원본 JSON으로 실제 시간·매분 이동·최종 이동 수·fault 후 이동·동시성·source/tree를 재대조했으며 원본8인 종료 전 화면과 검토3인 재경기 시작 화면도 열어 확인했다.

| DB / 인원 | artifact | ZIP SHA256 |
| --- | --- | --- |
| 원본75 / 3 | [15308563943](https://github.com/Yu-HsH/wiki/actions/runs/46257226827/artifacts/15308563943) | `44736c98ac3ce2dd554dd3634afac21f585bf98db4491b0eb96390f8aa7a2f2a` |
| 원본75 / 8 | [15309282417](https://github.com/Yu-HsH/wiki/actions/runs/46257226827/artifacts/15309282417) | `dfd503d414c5c3cba7130f9f06b9599849b2df23e761f0afd284867c37e4a94d` |
| 검토SQL / 3 | [15308858428](https://github.com/Yu-HsH/wiki/actions/runs/46257226827/artifacts/15308858428) | `11fdc96b2b66cf90e02501da0bd50a028857d0a3e4193729a12d4211d50646ed` |
| 검토SQL / 8 | [15308892294](https://github.com/Yu-HsH/wiki/actions/runs/46257226827/artifacts/15308892294) | `6c9d5dac730eb99da7d1398dff5a495b8cf93713153dfd2e4c185f76e64c0284` |

최종 [CI7 검증 JSON](WIKI-RACE-PR71-CI7-VALIDATION-2026-11-29.json)에 기본/UI·4개 지속 경기·독립DB 검토·public 리허설·읽기 전용 운영 확인을 함께 보존했다. 원본 CI artifact는7일 보존이며 핵심 판정·개별 이동·오류 시각·지문은 이 Git 기록으로 남긴다. 운영 적용은 별도 승인 범위다.
