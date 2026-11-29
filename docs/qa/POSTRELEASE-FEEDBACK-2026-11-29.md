# PR #72 추가 제보 수정·검증 결과 — 2026-11-29

**판정: 키온·목차 겹침과 신규 재경기 목표 초기화의 구현 및 격리 검증 완료. 운영 반영은 아직 실행하지 않았다. 방어 아이템 합계 한 개 제한은 구체 정책 제안이며 미구현이다.**

[Draft PR #72](https://github.com/Yu-HsH/wiki/pull/72) · [기계 판독 검증 기록](PR72-VALIDATION-2026-11-29.json) · [방어 규칙 제안](DEFENSE-INVENTORY-POLICY-2026-11-29.md)

## 1. 정확한 검증 소스와 운영 상태

| 구분 | 기준 |
| --- | --- |
| 최종 PR source | `d31ba7557d21126d422976e1052ef4e62a8d9cfa` |
| 실제 Actions checkout | `9de342a1b05758d8e48853d3c909660d668f7953` |
| 두 소스의 동일 tree | `e9a54300cc864ace07d31d00cf6d53eacd3a4899` |
| 현재 운영 main | `2eb9be429ed267c3555c46bd0838aba84ba25858` |
| 운영 alias의 배포 | `dpl_5dG4bv3JSUeKUuNwB6GJGoi9HKWo` |
| 검증 기록 브랜치 | `codex/wiki-race-pr72-validation-record-20261129` |

2026-11-29 KST의 실제 원격 main·PR head와 Vercel alias를 다시 읽어 위 값을 확인했다. 운영 DB·Edge·환경·게임 데이터 쓰기는 0건이다. 검토 소스 브랜치의 Vercel 자동 배포는 차단했고, 결과 기록 브랜치도 첫 게시부터 차단한다. 결과 파일은 별도 기록 브랜치에 보존해 검증을 마친 PR source를 그대로 유지한다.

## 2. 키온 보내기와 문서 내비게이션 겹침

기존 도크는 패링/공격 대응 바의 높이를 피했지만 문서 목차·맨 위로·검색/링크 버튼을 함께 계산하지 않았다. 수정은 실제 버튼의 화면 경계를 관측해 키온 도크와 선택 창의 공간을 정한다.

- 오른쪽 목차·맨 위로의 자리를 비우고, 좁은 화면에서 왼쪽 단축 버튼과 겹치면 키온을 그 위로 올린다.
- 검색·링크의 body 포털 버튼도 추가·제거·위치 변경 때 다시 계산한다.
- 모바일 목차를 펼친 동안에는 키온 도크와 선택 창을 잠시 숨기고, 목차를 접으면 도크를 되돌린다.
- 실제 그룹 화면의 오래된 모바일 전체 너비·가로 목차 CSS 덮어쓰기를 제거한다.
- 선택 창에 높이 64px·폭 112px도 남지 않으면 닫아 전투 버튼을 가리지 않게 한다.
- 480px 이하에서는 경기 반응을 기존 84px 크기로 최대 두 개 표시한다. 로비의 참가자별 반응 배치는 유지한다.

실제 `WikiViewer`, `S5WikiViewer`, `ScrollToTopButton`과 그룹 wrapper/CSS를 함께 사용하는 격리 Chromium에서 **16/16 화면**을 통과했다.

| 화면 크기 | 검사 조합 |
| --- | --- |
| 1440×1000, 1024×1000, 390×844 | 1:1 로비, 그룹 로비, 1:1 경기, 그룹 경기 |
| 320×640, 844×390 | 1:1 경기, 그룹 경기 |

경기 10개 사례 각각에서 목차 펼치기·8장 이동·접기·맨 위로, 검색·링크 창 실제 열기, 키온 두 번 전송을 확인했다. **실제 패링 클릭은 30/30회** 성공했다. 버튼 중심 hit test, 최소 64px 패링 영역, 가로 넘침 없음도 검사한다.

[PC 캡처](https://github.com/Yu-HsH/wiki/blob/a29ccd381c4391b524439c5b833d8b4b3c3d20dc/docs/qa/assets/pr72-kion-desktop-1440.png) · [그룹 모바일 캡처](https://github.com/Yu-HsH/wiki/blob/a29ccd381c4391b524439c5b833d8b4b3c3d20dc/docs/qa/assets/pr72-kion-group-mobile-390.png) · [가로 화면 캡처](https://github.com/Yu-HsH/wiki/blob/a29ccd381c4391b524439c5b833d8b4b3c3d20dc/docs/qa/assets/pr72-kion-landscape-844.png) · [16화면 원본 JSON](https://github.com/Yu-HsH/wiki/blob/a29ccd381c4391b524439c5b833d8b4b3c3d20dc/docs/qa/assets/pr72-item-ui-browser-results.json)

근거 소스: [배치 hook](../../components/group-items-jungle/useKionDockPlacement.js), [키온 picker](../../components/KionEmotes.jsx), [그룹 CSS](../../components/group-items-jungle/finalAssetVfx.css), [실제 viewer fixture](../../tests/browser-fixtures/item-kion-layout.jsx), [브라우저 검사](../../tests/itemKionLayout.browser.mjs).

## 3. 새 1:1 재경기의 목표 초기화

원인은 `duel_v4.run_command`가 새 재경기 방을 만들 때 이전 `target_id`를 복사하는 것이었다. 프런트는 이미 방 ID마다 새로 마운트되므로 서버 INSERT 한 곳의 목표 복사만 제거했다.

검증한 동작은 새 방의 목표 미선택, 목표 선택 전 일반/예약 시작 거절, F5 후에도 빈 목표, 상대에게도 같은 빈 목표, 새로운 목표 선택 후 시작·새 보급이다. 같은 요청 재전송과 재참가는 이미 고른 새 목표를 지우지 않는다. 종료된 원본 경기의 코스·결과·XP도 보존한다. 기존에 생성된 대기방은 새로 고른 목표와 구분할 수 없으므로 일괄 수정하지 않는다. 그룹 S5는 기존에도 후보·READY를 복사하지 않아 서버를 바꾸지 않았다.

[SQL 후보 및 적용·복원 계획](../../server-proposals/duel-rematch-target-reset-20261129/README.md) · [후보 SQL](../../server-proposals/duel-rematch-target-reset-20261129/candidate.sql) · [빈 목표 실제 UI 캡처](https://github.com/Yu-HsH/wiki/blob/a29ccd381c4391b524439c5b833d8b4b3c3d20dc/docs/qa/assets/pr72-rematch-target-empty.png)

### DB 변경 범위와 복원 검증

| 항목 | 실제 결과 |
| --- | --- |
| 전용 public RPC pgTAP | **34/34**, 실패·skip·TODO 없음 |
| 변경 함수 | `duel_v4.run_command` 한 개 |
| owner·ACL·security·search_path·실행 속성 | 기존 값 보존 |
| 기존 migration 이력 | 75개, 최신 `20261128075609` 유지 |
| 운영 읽기 관측과 시작 함수 원문 | exact SHA-256 일치 |
| 원본 함수 복원 연습 | 같은 원문·권한으로 복원 후 ROLLBACK 성공 |
| 이후 전체 회귀·실제 브라우저 | 후보를 유지한 환경에서 통과 |

- candidate.sql SHA-256: `f325562ca88971c0500fb7d77f3f1a53921e24725aac6925f00582cb1ca8aff8`
- 원본 함수 SHA-256: `c577cd5fc56ddb1f3e426fc714aafeb4a7af7973a5648c8f2ba7840008a8edc9`
- 후보 적용 후 함수 SHA-256: `d8df2a7fc4c7ddf122a25a47456897f91961026dc1f2965edbaf89b0f6fe5f73`

[실제 후보 summary](https://github.com/Yu-HsH/wiki/blob/a29ccd381c4391b524439c5b833d8b4b3c3d20dc/docs/qa/assets/pr72-rematch-target-summary.json) · [34개 pgTAP 로그](https://github.com/Yu-HsH/wiki/blob/a29ccd381c4391b524439c5b833d8b4b3c3d20dc/docs/qa/assets/pr72-rematch-target-pgtap.log)

이것은 운영 읽기 관측과 일치하는 함수의 **격리 후보 검증**이다. 운영 적용 성공을 뜻하지 않는다. 현재 CI는 기존 75개 이력 위에 함수 후보를 적용했고, 운영 반영 시에는 승인된 동일 SQL을 새 forward migration으로 등록해 기존 이력을 보존한다.

## 4. 최종 CI 결과

최종 source에서 실행 대상 **6개 workflow 모두 success**다.

| Workflow | 결과와 주요 범위 |
| --- | --- |
| [Frontend 46269413067](https://github.com/Yu-HsH/wiki/actions/runs/46269413067) | Node **963/963**, Vite build |
| [Goal brief 46269412999](https://github.com/Yu-HsH/wiki/actions/runs/46269412999) | 실제 390px 목표 설명 열기·닫기·링크 |
| [Kion integrated 46269413051](https://github.com/Yu-HsH/wiki/actions/runs/46269413051) | 반응 통합 회귀, OFF/ON build, 로비·경기 viewport와 클릭 |
| [Kion responsive 46269412977](https://github.com/Yu-HsH/wiki/actions/runs/46269412977) | 자산 URL 10/10, 기존 반응형 4화면, 신규 **16/16·패링 30회** |
| [기존 DB 46269412963](https://github.com/Yu-HsH/wiki/actions/runs/46269412963) | 원본 75개 migration, pgTAP **41파일/1,729검사**, 일반 1:1·3인 및 v4·S5 다계정 완주·재경기 |
| [후보 DB 46269412941](https://github.com/Yu-HsH/wiki/actions/runs/46269412941) | 전용 **34검사**, pgTAP **41파일/1,729검사**, 함수 복원 및 빈 목표를 포함한 실제 v4·S5 |

로컬 최종 작업 트리에서도 Node 963/963·build와 React/JSDOM **11/11**을 통과했다. [DOM 결과](https://github.com/Yu-HsH/wiki/blob/a29ccd381c4391b524439c5b833d8b4b3c3d20dc/docs/qa/assets/pr72-item-ui-dom-results.json)는 제공한 기하에서 동작을 검사하며 실제 픽셀 검증과 구분한다. build의 기존 react-router `use client` 번들 경고는 남아 있다.

두 DB 환경에서 v4 실제 공격·모바일 패링·완주·XP·F5·재경기를 통과했다. S5 **3·4·8인**에서도 전원 목표 클릭, 순위/XP, F5, 재경기 합류·후보 제출·READY·재시작과 과거 결과 불변을 확인했다.

### 4분 복구 회귀

| 항목 | 기존 75개 DB | 재경기 후보 DB |
| --- | ---: | ---: |
| 실제 활성 경기 유지 | 240.560초 | 240.520초 |
| 주입 HTTP 503/PGRST003 | 15초·4회 | 15초·4회 |
| 장애 해제 뒤 정상 복구 | 3.519초 | 5.034초 |
| 참가자별 최대 동시 STATE | 1 | 1 |
| 참가자별 보급 회차 | 1 → 10 | 1 → 10 |
| 전원 실제 목표 클릭·완주·재경기 | 통과 | 통과 |

[기존 DB 원본 JSON](https://github.com/Yu-HsH/wiki/blob/a29ccd381c4391b524439c5b833d8b4b3c3d20dc/docs/qa/assets/pr72-baseline75-live-recovery.json) · [후보 DB 원본 JSON](https://github.com/Yu-HsH/wiki/blob/a29ccd381c4391b524439c5b833d8b4b3c3d20dc/docs/qa/assets/pr72-candidate-live-recovery.json)

활성 유지가 끝난 완주 전환 구간에 일부 요청 실패·응답 읽기 취소가 기록됐다. 따라서 “요청 실패 0”으로 표현하지 않는다. 주입 장애 이후 자동 복구·본문 보존·후속 보급·최종 완주/재경기의 검증 기준은 통과했다. 이 검사는 격리 클라이언트 응답 장애 주입이며 이전 운영 DB 장애의 최초 원인을 재현·확정한 것은 아니다.

15분 지속 플레이/기존 presence migration 리허설 [46269413105](https://github.com/Yu-HsH/wiki/actions/runs/46269413105)는 기존 브랜치 조건에 따라 **skipped**다. 기존 DB workflow의 presence 후보 적용·검증·두 연결 경합 세 단계도 실제 skipped다. 이번에 실행한 4분 검사와 이전 PR #71의 15분 결과를 혼합하지 않는다.

### 다운로드 증거

| Artifact | ID | ZIP SHA-256 |
| --- | ---: | --- |
| item-kion-layout-qa | 15313602394 | `e6ac36512c94e58f8dc5dd865ee982b52ed8f33f9bbd6a2a25362e95adef21de` |
| s5-v4-isolated-docker-browser-evidence | 15313273197 | `85209327610b1078f6186812a2617e98a8406fdf84e460672f93dc41a42e7a1c` |
| postrelease-rematch-target-evidence | 15313896697 | `be15d25daf010cc30ec323be4b687ffc96fb28d77cf9c7c90f04dc11c6ddd4cc` |

세 ZIP의 실제 hash를 확인한 뒤 증거를 읽고 대표 PNG와 원본 JSON/TAP를 이 기록에 보존했다. 테스트는 합성 계정과 격리 Supabase·Chromium을 사용했으며 운영 경기 생성·플레이·정산 검증은 수행하지 않았다.

## 5. 방어 아이템 제안

현재 추첨은 빈 칸을 기준으로 지급하므로 패링 두 개를 허용한다. 같은 패링만 금지하면 패링+긴급 정정이 두 칸을 채우는 경우는 남는다. 권고는 **미사용 보유 칸에서 패링·편집 보호·긴급 정정 합계 한 개까지**다.

강화·약화 여부는 같은 분류로 보고, 이미 사용 중인 보호 효과는 보유 칸 계산에서 제외한다. 기존 두 개를 소급 삭제하지 않고 새 획득부터 제한한다. 이 규칙은 보급뿐 아니라 룰렛 보상·강화 보호 보상·도둑의 손·대기 보상 수령에 일관되게 적용해야 하며, 제시한 보상은 임의 재추첨하지 않고 교체/포기 선택을 제공하는 안이다.

[정책 검토](DEFENSE-INVENTORY-POLICY-2026-11-29.md)에 현재 함수별 지급 경로·전환 규칙·D01–D16 검사를 정리했다. **이번 수정에 방어 제한 코드는 포함하지 않았으며, D01–D16은 실행 결과가 아니라 향후 검증 계획이다.**

## 6. 첫 CI 실패와 보정 이력

첫 source `b433100d68a24d055ae1908bb135f81a9ffe8cc8`, checkout `f6fc1a5dba9a1b711814df743c3bf81ea164d604`는 같은 tree `7b67c9d8330613aaed0dba5b30f713c69c1dc20d`였다.

[Kion 46268890036](https://github.com/Yu-HsH/wiki/actions/runs/46268890036)은 **14/16**을 완료한 뒤 844×390 1:1 스크롤 후 선택 창 재열기에서 실패했다. 왼쪽 맨 위로가 오른쪽 선택 창과 가로로 겹치지 않아도 높이를 예약하여 선택 창이 닫히는 원인을 실제 실패 PNG/JSON으로 확인했다. 해당 가로 범위가 교차할 때만 세로 공간을 예약하도록 고쳤고, DOM 회귀 한 개를 더했다. 기존 16화면·실제 클릭 기준을 낮추지 않고 최종 CI2에서 모두 통과했다.

첫 UI artifact는 `15313560860`, SHA-256 `14341d65a9dbd57cf730514aff23d285035285812665b61ef8866edc6fd02373`다. 첫 후보 DB run `46268889892`는 전용/전체 pgTAP 단계 이후 cancelled였고, 최종 브라우저 성공의 근거로 쓰지 않는다. 첫 기존 DB run `46268889829`는 success였지만 최종 판정은 모두 CI2에 근거한다.

## 7. 운영 반영을 위해 승인할 구체 범위

[AGENTS.md](../../AGENTS.md) §1·§1.1에 따라 이번 변경의 운영 DB·main 반영은 새 건별 승인 대상이다. 이전 PR #71 배포 승인은 새 함수 변경에 재사용하지 않는다.

1. 검증한 재경기 SQL을 새 forward migration 한 개로 적용한다. 직전 운영 함수 원문·속성을 다시 확인·보관하고, 같은 트랜잭션에서 exact 원문/보안 전제와 적용 후 해시를 검증한다. 기존 75개 이력을 보존하고 승인한 새 이력만 추가한다.
2. 검증 source `d31ba755…`의 PR #72 프런트를 main에 반영해 키온 배치를 배포하고 실제 Production source/alias·진입 화면을 확인한다.
3. 필요 시 보관한 원본 함수만 보정 forward migration으로 복원한다. 새로 생성된 방·기존 결과·XP를 소급 변경하지 않는다.

방어 합계 한 개 정책의 구현·적용은 위 두 수정에 포함되지 않는다.
