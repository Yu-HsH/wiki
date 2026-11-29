# PR #71 격리 CI 검증 기록

2026-11-29 KST. [Draft PR #71](https://github.com/Yu-HsH/wiki/pull/71).

## 승인과 소스

사용자는 검토 브랜치 commit·push, Draft PR 생성 및 격리 CI 검증을 승인했다. main 병합·운영 DB·Edge·환경 설정 적용은 포함하지 않는다.

- 기준 main: `58705c8561caf0a7859651125f1ef235b2372271`.
- 최초 원격 검토 HEAD: `f1dbf6eb7a099543cb259b905073686ab3d8cab0`.
- 최초 로컬 검증 커밋: `33c982bbb6f79d9a2cf16260111794116e230b42`.
- 두 커밋의 tree는 `b4925985c351f5cf10c3d215eca2e9fb6f7fdcb9`로 동일했다. 로컬 Git push는 인증 부재로 실패했고, 연결된 GitHub API로 동일 tree를 등록했다.
- 검토 브랜치의 Vercel Git 배포를 끄는 설정을 포함했다. PR 생성 후 해당 브랜치 배포 조회 결과는 0건이었다.

## 1차 CI — f1dbf6e

| 검사 | 결과 | 실행 근거 |
| --- | --- | --- |
| 전체 Node 및 Vite build | 963/963, build 통과 | [46221396063](https://github.com/Yu-HsH/wiki/actions/runs/46221396063) |
| 모바일 목표 설명 | Chromium 390px 기본 열림·접기·본문 이동 통과 | [46221396069](https://github.com/Yu-HsH/wiki/actions/runs/46221396069) |
| 기존 키온 통합 | 통과 | [46221396134](https://github.com/Yu-HsH/wiki/actions/runs/46221396134) |
| 새 키온 로비·경기 fixture | 실패 | [46221396128](https://github.com/Yu-HsH/wiki/actions/runs/46221396128) |
| S5·v4 Docker 통합 | DB와 일부 실제 경기는 통과, 브라우저 단계 실패 | [46221396076](https://github.com/Yu-HsH/wiki/actions/runs/46221396076) |

### 통과한 실제 DB·경기 범위

고정된 폐기용 로컬 Supabase와 PostgreSQL 17.6.1.158에서 기존 migration 75개를 적용했다. 최초 presence 후보 적용 및 rollback 회귀가 성공했고, 전체 pgTAP **41개 파일·1,728개 단언**이 통과했다. 기본 1:1·그룹의 실제 완주/재경기, S5 4인·8인 완주·순위/XP·F5·재경기·새 경기 시작도 통과했다. 이 결과는 운영 장애 원인의 재현이나 장시간 복구 증명이 아니다.

### 실패와 후속 변경

1. **실제 제품 결함 — 모바일 패링 가림.** 390px에서 키온 보내기 버튼이 64px 패링 버튼 위에 겹쳐 포인터를 가로챘고, 공격 대응 시간이 끝날 때까지 클릭이 불가능했다. 강제 클릭이나 z-index 변경으로 검사를 통과시키지 않는다. 실제 대응 바 높이를 관찰하는 공통 hook으로 키온 및 검색·링크 도구의 배치를 올리고, 열린 패널에도 같은 경계를 적용한다.
2. **기존 검사 대상 불일치 — S5 실시간 키온.** 서버 전송 후 예전 `.wr-race-emotes__reaction`을 기다렸다. 새 body portal의 실제 `.s5-kion-floating .s5-kion-reaction`을 기다리도록 수정한다. 모바일 경계 검사도 숨긴 원래 host가 아니라 실제 floating section의 양수 크기와 사방 경계를 확인한다.
3. **새 fixture 캡처 후 피커 소실.** group/1440에서 열림·경계·명단 높이 검사는 통과했으나 fullPage 캡처 후 피커가 사라져 전송이 타임아웃됐다. 열린 피커 캡처를 viewport-only로 바꾸고, 실제 전송·경계·높이 단언을 유지한다. 실패 시 scroll/resize/trigger 좌표를 기록해 재발을 확인한다. 후속 CI 전에는 캡처가 유일 원인이었다고 단정하지 않는다.

### SQL 후보의 적용 범위 축소

독립 정적 검토에서 legacy/non-phase2의 최근 10초 presence가 보급 자격이라는 차이를 확인했다. 최초 후보의 legacy heartbeat 생략은 자격·지연을 바꿀 수 있으므로, 후속 후보는 `ink_s5_phase2_enabled_v1`이 참인 grant read만 helper를 사용한다. legacy 정의와 비phase2 UPSERT를 보존한다.

검증 SQL은 실제 candidate-v2 public read가 기존 heartbeat로 동작하고 phase2 read만 helper를 쓰는지를 rollback probe로 검사한다. 별도 두 psql 연결 하니스는 최근 heartbeat의 잠금 미보유, stale 행 경합 중 반환, 최초 INSERT의 잠금 제한과 후속 복구, timeout 복원·권한을 검사한다. helper 검증을 전체 public read/action 일관성이나 운영 RPC 25ms 상한으로 해석하지 않는다.

## 2차 CI 준비 당시 로컬 검증

2026-11-29, `f1dbf6e` 위 후속 작업 트리에서 전체 Node **963/963**, 두 아이템 경로 활성 Vite build, 키온/힌트 DOM **8/8**, 검색/링크/시작 DOM **11/11**, diff 공백 검사가 통과했다. 새 fixture는 실제 390×844를 포함하며, 1:1·그룹 경고 추가/제거, 열린 피커와 도구의 경계, 64px 패링의 실제 hit-test/click을 확인하도록 보강했다.

이 절의 결과는 로컬 코드·DOM 검증이다. 축소 SQL 후보, 새 두 연결 하니스, 수정된 실제 브라우저 검사의 실행 결과는 다음 CI에서 별도로 기록한다.

## 2차 CI — 9642c61

2026-11-29 KST. 원격 HEAD `9642c61e7f1b3fb378dfe9d727ac9a177db46157`과 로컬 검증 커밋 `3c820187ea6586b9cfa7d134b99d0e9e86fbd7ea`의 tree는 `baac51fc31369910fe786e436235b912795c4f77`로 일치했다.

| 검사 | 결과 | 실행 근거 |
| --- | --- | --- |
| 전체 Node 및 Vite build | 963/963, build 통과 | [46222656245](https://github.com/Yu-HsH/wiki/actions/runs/46222656245) |
| 모바일 목표 설명 | 통과 | [46222656144](https://github.com/Yu-HsH/wiki/actions/runs/46222656144) |
| 키온 통합 | 모든 job 통과 | [46222656157](https://github.com/Yu-HsH/wiki/actions/runs/46222656157) |
| 키온 반응형 및 새 아이템 fixture | 9/9 화면, fixture 패링 실제 클릭 9회 통과 | [46222656131](https://github.com/Yu-HsH/wiki/actions/runs/46222656131) |
| S5·v4 Docker | SQL·pgTAP·실제 브라우저 통과; 새 경합 fixture 생성 실패 | [46222656164](https://github.com/Yu-HsH/wiki/actions/runs/46222656164) |

### 실제로 확인한 범위

- Chromium fixture는 1440×1000, 1024×1000, 390×844에서 duel/group/race를 검사했다. 가로 넘침 0, 64px 패링 중심의 실제 hit-test 및 클릭, 대응 바 추가·제거와 열린 도구 패널의 경계를 통과했다. PNG 24개와 JSON을 수집하고 대표 화면을 직접 검토했다. fixture의 패링 9회는 실제 서버 판정과 구분한다.
- 별도 실제 Auth·Postgres·Chromium 검사에서 **v4 공격과 모바일 패링**, 실제 문서 2회 이동·완주·XP·F5·재경기·새 보급을 통과했다. S5는 **3·4·8인** 완주·모든 순위/XP·F5·재경기·새 시작을 통과했다. 3인에서는 실제 WSS 키온 전달과 20초 자연 보급, 320·360·390·430px 경계도 확인했다.
- phase2 한정 SQL 후보 적용, candidate-v2 fallback과 임시 helper probe 원복을 포함한 verify, 전체 **pgTAP 41파일·1,728단언** 및 clock 진단 로그를 통과했다.

### 남은 실패와 3차 검증 변경

마지막 두 연결 경합 하니스는 새 fixture의 `test_only=true`가 제품 스키마의 `CHECK(NOT test_only)`와 맞지 않아 생성 단계에서 멈췄다. 잠금 검사에는 진입하지 못했으므로 성공으로 기록하지 않는다. 해당 필드를 `false`로 바로잡고 기존 CHECK·FK를 검토했다. 격리는 로컬 Docker/API 주소·프로젝트·이미지 guard로 보장하며 제품 SQL은 이 후속 수정에서 바꾸지 않았다.

3차 검증은 위 fixture 수정과 `verify-s5-live-recovery-check.mjs`를 추가한다. 기존 3인 세션을 240초 이상 유지하고, 45초 시점부터 한 클라이언트에 15초의 503/PGRST003 응답을 주입한다. 실패 중 본문 유지·읽기 전용 상태, 수동 재시도 없는 복구, 세 참가자의 실제 STATE와 최소 두 차례 후속 보급 회차, 원래 완주/재경기를 확인한다. HTTP 실패 주입은 운영 DB 최초 원인을 재현하지 않는다. 새 모듈은 구문·import 검증만 마쳤으며 실제 결과는 다음 CI의 JSON과 로그로 판정한다.

## 3차 CI — 37c6721: 전 workflow 성공

2026-11-29 KST. 원격 HEAD `37c67219484d7ced423b3bf854a7a43a63c3e282`와 로컬 커밋 `2d70ff475e2d335c9eccc9e438a331875a5ea5f3`의 tree는 `dd289bd6dd1441b9448bbb3e8dc72fd51b2f8889`로 일치했다. 아래 결과는 위 준비 당시 상태를 대체하는 실제 실행 결과다.

| 검사 | 결과 | 실행 근거 |
| --- | --- | --- |
| 전체 Node 및 build | 963/963, build 통과 | [46223376167](https://github.com/Yu-HsH/wiki/actions/runs/46223376167) |
| 모바일 목표 설명 | 통과 | [46223376136](https://github.com/Yu-HsH/wiki/actions/runs/46223376136) |
| 키온 통합 | 모든 job 통과 | [46223376204](https://github.com/Yu-HsH/wiki/actions/runs/46223376204) |
| 키온 반응형 및 아이템 fixture | 통과 | [46223376160](https://github.com/Yu-HsH/wiki/actions/runs/46223376160) |
| S5·v4 Docker 전체 | 모든 단계 통과, 임시 스택 정리 완료 | [46223376172](https://github.com/Yu-HsH/wiki/actions/runs/46223376172) |

### 3인 실제 체류·응답 실패·복구

[S5 브라우저 아티팩트](https://github.com/Yu-HsH/wiki/actions/runs/46223376172/artifacts/15294983306)의 `s5-3-live-recovery.json`, `s5-live-recovery-outage.png`, `s5-live-recovery-ready.png`를 내려받아 원문과 화면을 확인했다.

- 실제 세션 관찰 **240.515초**. 주입 구간은 관찰 시작 뒤 45.003→60.003초, **정확히 15초**이며 플레이어 2에게 503/PGRST003 **4건**을 응답했다.
- 해제 뒤 **3.525초** 시점에 세 명 모두 새 실제 STATE 응답과 조작 가능 상태가 확인됐다. 새로고침·수동 다시 확인은 누르지 않았다.
- 장애·복구·마지막 관찰에서 세 명 모두 기존 본문 유지, 누락 0·내용 변경 0. 플레이어 2는 실패 중 읽기 전용과 재연결 안내를 보였고 정상 응답 뒤 해제됐다.
- 세 명의 보급 처리 회차가 복구 후 **3→10**으로 진행했다. 찬 슬롯으로 지급이 생략될 수 있으므로 이것을 아이템 7개 지급으로 해석하지 않는다.
- 각 플레이어의 동시 상태 요청 최대 **1**, 주입된 실패의 재시도 간격 약 **2.0~4.3초**. 정상 요청량에 임의의 상한을 적용하지 않았다.
- 이후 세 명 모두 실제 문서 링크의 `normal_link → MOVED`, 완주·순위/XP·F5·재경기·새 시작을 통과했다. 기존 4인·8인 검사도 그대로 통과했다.

플레이어 3의 최종 집계에는 실패 요청 1건이 있다. 시작 242.398초·종료 242.860초로, active hold 종료 240.515초와 본인 MOVED·terminal 응답 뒤의 전환 시점이다. active hold 안의 네트워크 실패는 0건이지만, 이 한 건의 `request.failure()` 원인을 수집하지 않았으므로 취소로 단정하지 않는다.

JSON의 `commit=c5f974c8f1f8a7557ac44095756b7c768bc94a50`은 Actions가 checkout한 PR merge commit이며 PR source HEAD와 구분한다. 당시 `uncommitted=true`는 tracked/untracked를 합친 계측값이다. 먼저 생성된 `test-results/s5-v4-browser/`와 `test-results/integrated-finish-rematch/`는 ignore 대상이 아니므로 이 값만으로 제품 코드가 수정됐다고 추론하지 않는다. 후속 기록용 변경은 source tree·tracked 변경·untracked 경로를 따로 남기도록 계측을 보강하며 경기 동작·검사 판정은 바꾸지 않는다.

이 결과는 **고정 문서에서 대기하는 3인 세션의 클라이언트 상태 응답 오류 복구**다. 지속 이동·공격 부하, 8인 장시간 경기, WebSocket 상실·백그라운드 복귀 및 운영 DB 최초 장애 재현은 별도다.

### 실제 PostgreSQL 두 연결 경합

| 상황 | 실제 결과 |
| --- | --- |
| 최근 heartbeat | **0.940ms**. B 호출 트랜잭션 유지 중 A의 `FOR UPDATE NOWAIT` 성공: B의 행 잠금 미보유 확인 |
| A가 오래된 presence 행을 잠금 | B helper **0.833ms** 반환, 잠긴 기록 보존, A 해제 뒤 갱신 성공 |
| A의 최초 INSERT 미커밋 | B **25.477ms** 후 반환(개별 잠금 설정 25ms), 같은 B 트랜잭션 `SELECT 42` 성공, A rollback 뒤 생성·갱신 성공 |
| 호출자 timeout 및 권한 | caller `lock_timeout=900ms` 복원, anon/authenticated/service_role 직접 실행 거부, owner 역할 복원 |

후보 적용·v2 fallback·legacy 보존·전체 pgTAP **41파일/1,728단언**도 같은 실행에서 통과했다. 운영 미적용 검토 후보이며 전체 RPC의 25ms 상한을 증명한 것은 아니다.
