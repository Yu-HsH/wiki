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

## 후속 CI 준비

2026-11-29, `f1dbf6e` 위 후속 작업 트리에서 전체 Node **963/963**, 두 아이템 경로 활성 Vite build, 키온/힌트 DOM **8/8**, 검색/링크/시작 DOM **11/11**, diff 공백 검사가 통과했다. 새 fixture는 실제 390×844를 포함하며, 1:1·그룹 경고 추가/제거, 열린 피커와 도구의 경계, 64px 패링의 실제 hit-test/click을 확인하도록 보강했다.

이 절의 결과는 로컬 코드·DOM 검증이다. 축소 SQL 후보, 새 두 연결 하니스, 수정된 실제 브라우저 검사의 실행 결과는 다음 CI에서 별도로 기록한다.
