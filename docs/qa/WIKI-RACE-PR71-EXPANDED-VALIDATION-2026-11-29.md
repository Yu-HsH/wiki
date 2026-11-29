# PR #71 기존 DB·지속 플레이·서버 수정안 확장 검증

2026-11-29 KST. [Draft PR #71](https://github.com/Yu-HsH/wiki/pull/71). 준비 기준 `3f42d768482b760071883f5d9b198477dcf589cc` 위 작업 트리. 아래는 실행 계획과 판정 기준이며, 실제 실행 결과는 마지막 절에 SHA와 함께 추가한다.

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
| 순수 75개 종합 회귀 | 후보 apply/verify 실제 skipped, pgTAP 및 기본 완주/재경기 성공 후 S5/v4 브라우저 단계 관찰 중 | [46248941449](https://github.com/Yu-HsH/wiki/actions/runs/46248941449) |
| 새 지속 비교 네 arm | 경기 진입 후 첫 진단 조회 실패, 지속 workload 미시작 | [46248941452](https://github.com/Yu-HsH/wiki/actions/runs/46248941452) |
| 새 public 경합/migration | runtime image guard 실패, fixture·SQL 미실행 | 위 실행의 job `141302458594` |

지속 검사의 PostgreSQL 로그는 네 arm 모두 `permission denied for function ink_s5_phase2_enabled_v1`이었다. 임시 owner 권한이 회수된 정상 상태에서 진단용 private 함수를 실행하려 했기 때문이다. 초기화 후 기록 시간은 baseline 3/8인 682/1,621ms, review 3/8인 1,348/1,023ms이며 실제 이동은 전원 0회, fault 구간도 시작하지 않았다. 새 하니스의 실제 15분 성공이나 제품 연결 장애로 분류하지 않는다. 함수 원문의 `rooms JOIN s5_phase2_policies_v1 USING(binding)` 및 candidate-v3 조건을 그대로 읽기 전용 EXISTS로 확인하도록 보정한다. 추가 GRANT/SET ROLE은 사용하지 않는다.

public job에서는 pinned CLI가 ECR 재시도 뒤 공식 `ghcr.io/supabase/postgres:17.6.1.158`을 사용했다. 받은 repository digest는 기존 pin `sha256:99b1729aeb0bac314445024fc149fbd39306170b61dd50800ccf180327ab3459`와 같았다. 이름만 ECR로 제한한 새 하니스가 거부했으므로, 정확한 ECR/GHCR 두 repository+고정 tag와 immutable digest를 함께 검증하도록 보정한다. 지정 Unix socket/container, running/healthy 상태, PostgreSQL 17.6 검사는 유지한다. [공식 fallback 근거와 SQL 후보](../../server-proposals/s5-presence-contention-20261129/README.md)

네 지속 artifact와 public artifact ZIP의 SHA256을 확인했고 실제 source tree 및 tracked 변경 0도 대조했다. 보정한 두 runner의 Node 구문·diff 검사는 통과했다. 실제 재실행은 다음 결과로 별도 기록한다.
