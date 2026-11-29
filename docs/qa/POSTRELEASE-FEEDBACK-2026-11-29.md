# 운영 플레이 후속 수정 — 2026-11-29

기준 소스 `ed472ab6da4089d1928a27dfd839638f9003fce3`, 운영 main `2eb9be429ed267c3555c46bd0838aba84ba25858`. 사용자 추가 제보는 키온 보내기와 목차/맨 위로 버튼의 겹침, 패링 두 개 동시 보유, 재경기에서 이전 목표 유지다. 원격 main이 위 배포 버전임을 다시 확인하고 별도 검토 브랜치 `codex/wiki-race-postrelease-feedback-20261129`에서 준비한다.

**현재 상태: 수정 후보와 격리 검증 준비 중. 운영 재배포·DB·Edge·환경 변경은 없음.** 다음 DB 적용 및 main 반영은 이번 후보의 실제 검증 결과와 정확한 적용 범위를 기준으로 별도 승인한다. 이전 PR #71 배포 승인을 새 변경에 재사용하지 않는다.

## 1. 목차·맨 위로·키온 겹침

기존 경기 키온은 패링/공격 대응 바의 높이만 피했다. 문서의 고정 목차와 맨 위로 버튼은 별도로 오른쪽 또는 모바일 하단에 배치되어 서로의 클릭 영역이 겹칠 수 있었다. 기존 아이템 키온 fixture에는 실제 문서 목차와 맨 위로 버튼이 없어서 이 조합을 검사하지 못했다.

수정 후보는 실제 문서 내비게이션의 위치·크기를 함께 측정해 키온과 선택 패널의 여유 공간을 정한다. 목차가 바뀌거나 맨 위로 버튼이 나타나는 스크롤, 화면 크기 변경, 패링/공격 도착에도 갱신한다. 검색·링크의 body 포털 버튼도 관측하고, 실제 S5 CSS의 모바일 전체 너비 목차 덮어쓰기를 제거한다. 모바일 목차가 펼쳐지면 키온 도크를 잠시 숨기며, 선택 창에 높이 64px·폭 112px도 확보되지 않으면 닫아 전투 UI를 보호한다. 480px 이하의 반응은 기존 84px 크기로 최대 두 개 표시한다.

UI gate에서는 실제 `WikiViewer`·`S5WikiViewer`·`ScrollToTopButton`을 함께 렌더한다. 1440×1000·1024×1000·390×844의 로비/경기 네 조합과 320×640·844×390의 경기 두 조합, 총 16개 화면을 검사한다. 경기 10개 사례마다 키온 두 번 전송, 목차 열기·이동·닫기, 맨 위로, 검색·링크 실제 열기, 패링 세 번을 확인한다.

근거: [S5KionDockView](../../components/group-items-jungle/S5KionDockView.jsx), [배치 hook](../../components/group-items-jungle/useKionDockPlacement.js), [키온 picker](../../components/KionEmotes.jsx), [실제 viewer fixture](../../tests/browser-fixtures/item-kion-layout.jsx), [브라우저 검사](../../tests/itemKionLayout.browser.mjs).

## 2. 재경기 목표 초기화

원인은 `duel_v4.run_command`의 새 재경기 방 INSERT가 이전 `target_id`를 복사하는 것이다. 프런트는 이미 방 ID마다 새로 마운트된다. 따라서 서버 수정 후보는 **새 재경기 생성 분기의 목표 복사 한 곳만 제거**한다. 목표가 정해지기 전 시작은 기존 검증으로 차단하고, 방장이 새 목표를 고르면 시작한다.

반복 요청·재참가가 이미 고른 새 목표를 지우지 않아야 하며, 종료된 원본 경기의 목표·결과·XP를 보존해야 한다. 기존에 만들어진 대기방은 재선택된 목표와 구분할 수 없으므로 일괄 수정하지 않는다. 그룹 S5는 이미 후보·READY를 복사하지 않으므로 추가 서버 변경은 하지 않는다.

[서버 후보·검증 설명](../../server-proposals/duel-rematch-target-reset-20261129/README.md) · [candidate.sql](../../server-proposals/duel-rematch-target-reset-20261129/candidate.sql) · [public RPC pgTAP](../../server-proposals/duel-rematch-target-reset-20261129/regression.sql)

별도 Docker CI는 기존 migration 75개를 적용한 뒤 이 후보 함수만 바꾼다. 정확한 함수 정의와 owner/ACL/security/search_path, 다른 함수·migration 이력 보존을 확인하고, 원본 함수 복원 후 ROLLBACK하는 리허설을 실행한다. 이어 전체 pgTAP와 실제 v4/S5 결과→재경기→목표 선택→시작 브라우저 검증을 수행한다. 이 SQL은 root migration 이력에 넣거나 운영에 적용하지 않는다.

## 3. 방어 아이템 제한 제안

현재 무작위 보급은 빈 슬롯을 기준으로 지급하므로 패링 두 개가 허용된다. 현재 방어 풀은 패링·편집 보호·긴급 정정이며, 동일 아이템만 중복 금지하면 이전 패링+정정 두 칸 문제는 남는다. 권고안은 **미사용 보유 슬롯에서 방어 세 종류 합계 한 개까지**다.

이 규칙은 보급 외에 룰렛 보상·강화 보호 보상·도둑의 손·대기 보상 수령에도 영향을 주므로 정책 검토 문서에서 경계와 동작을 명시한다. 사용자가 한 개 제한을 고민하는 단계이므로 이번 버그 수정에서 지급·훔치기·보상 규칙을 임의 변경하지 않는다. **현재 이 제한은 제안이며 미구현·미배포다.**

현재 함수별 지급 경로와 권고 규칙, 실제로 실행해야 할 D01–D16 검사는 [방어 아이템 정책 검토](DEFENSE-INVENTORY-POLICY-2026-11-29.md)에 정리했다.

## 4. 검증 상태

- 2026-11-29 KST, 기준 `ed472ab` 뒤 최종 미커밋 작업 트리: Node 24.22.3 `npm test` 963/963, 실패·skip 0; `npm run build` exit 0. 기존 react-router `use client` 번들 경고는 남아 있다.
- 실제 React/JSDOM 동작 검사 10/10, 실패 0. 가상 좌표에서 포털·예약 공간·목차 전환·공간 부족 시 닫힘을 확인하며 실제 픽셀 성공을 뜻하지 않는다. 독립 소스 재검토에서 발견한 launcher 누락·S5 CSS 불일치·0 높이 picker 문제는 최종 코드와 검사에 반영했다.
- 신규 SQL 검증 runner와 기존 실제 브라우저 runner의 `node --check`, `git diff --check` 통과.
- 현재 로컬 환경에는 실제 Chromium 실행 파일·Docker·psql이 없다. 경로만 있는 Chromium launcher로 화면 검증 성공을 주장하지 않는다. 실제 화면과 PostgreSQL 검증은 격리 GitHub Actions로 실행한다.
- 기존 75개 DB gate와 후보 적용 gate를 분리한다. 이전 PR #71의 15분 수치나 검증 결과를 이번 변경의 새 실행으로 기록하지 않는다.
- 검토 브랜치의 Vercel Git 자동 배포를 `vercel.json`에서 차단한다.

최종 결과에는 실제 PR source·Actions checkout/tree·job 상태·artifact를 추가하고, 실패가 있으면 원인을 남긴다.

### 첫 CI에서 확인한 가로 화면 경계

PR [#72](https://github.com/Yu-HsH/wiki/pull/72)의 source `b433100d68a24d055ae1908bb135f81a9ffe8cc8`, 실제 Actions checkout `f6fc1a5dba9a1b711814df743c3bf81ea164d604`는 동일 tree `7b67c9d8330613aaed0dba5b30f713c69c1dc20d`다. 2026-11-29 KST 첫 Frontend·Goal·Kion integrated workflow는 success였다.

[Kion responsive 실행 46268890036](https://github.com/Yu-HsH/wiki/actions/runs/46268890036)은 16화면 중 14화면을 완료하고 844×390의 1:1 스크롤 후 선택 창 재열기에서 실패했다. 왼쪽 맨 위로 버튼의 높이를 오른쪽 선택 창과 가로로 겹치지 않아도 예약해 남은 공간이 부족하다고 판단했다. 실패 캡처와 JSON(artifact `15313560860`, SHA-256 `14341d65a9dbd57cf730514aff23d285035285812665b61ef8866edc6fd02373`)로 확인했다. 가로 교차가 있는 버튼만 선택 창의 하단 공간에 반영하도록 보정하며, 16화면의 기존 실제 클릭 기준을 유지해 다시 실행한다. 첫 실행을 전체 화면 통과로 기록하지 않는다.

위 source 뒤 보정 작업 트리에서 Node 963/963·build 및 React DOM 11/11·문법/diff 검사를 재통과했다. 추가 DOM 사례는 844×390에서 왼쪽 맨 위로·도구와 오른쪽 선택 창이 별도 열일 때 높이를 불필요하게 빼지 않는지 확인한다. 실제 Chromium 통과는 다음 CI의 판정으로 구분한다.
