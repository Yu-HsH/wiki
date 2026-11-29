# Wiki Race 1:1·그룹 아이템전 후속 수정

2026-11-29 KST · 초기 기준 `58705c8561caf0a7859651125f1ef235b2372271` (PR #70). 승인 후 [Draft PR #71](https://github.com/Yu-HsH/wiki/pull/71)의 `37c67219484d7ced423b3bf854a7a43a63c3e282`에서 5개 CI workflow가 모두 통과했다. 원격 검토 브랜치: `codex/wiki-race-playtest-followup-20261129`. 초기 미커밋 검증과 후속 CI 결과는 아래에서 구분한다.

## 최신 확장 검증 — 2026-11-29

최종 runtime source `07b307b8e1392281c40a90455eae69731614cff1`의 **6개 workflow가 모두 통과**했다. 아래 UI·복구 구현과 같은 앱 소스에서 원본75 migration 회귀와 원본/검토SQL 각각의3인·8인 **실제15분 네 조합**, HTTP/WS/native 복구, 최종DB·완주·XP·F5·재경기 및75→76/83테이블/원본복구 리허설을 확인했다. 상세 실패 이력·최종 수치·오류와 coverage 경계는 [최종 확장 검증](WIKI-RACE-PR71-EXPANDED-VALIDATION-2026-11-29.md) 및 [CI7 JSON](WIKI-RACE-PR71-CI7-VALIDATION-2026-11-29.json)을 따른다. 패링+정정 조합 정책과 운영 최초 DB 지연 원인은 미해결이며 운영 반영은 하지 않았다. 아래 초기 검증 기록은 당시 결과로 보존한다.

## 현재 결론

- [사용자 보고] 그룹 아이템전은 연결 끊김이 누적되어 진행할 수 없었다. 로비·경기 키온 배치, 시작 전환, 검색·링크 도구, 힌트, 약화저주 발신 연출 및 두 조건부 방어 아이템으로 찬 가방도 지적됐다.
- [산출물] 해당 경기 시간대 운영 로그에서 실제 DB 시간 초과, API 연결 풀 획득 실패, Realtime 구독 실패를 확인했다. 최초 DB 지연 원인은 아직 확정하지 못했다. 상세 근거는 `docs/ops/S5-DISCONNECT-INVESTIGATION-2026-11-29.md`.
- [코드] 프런트 수정과 복구 오류 수정은 아래 범위로 구현했다. 서버 권위 판정, 시작 시각, 공격 마감, 공급·소비 규칙을 변경하지 않았다.
- [검증 경계] 초기 로컬 환경에서는 실제 브라우저와 PostgreSQL을 실행하지 못했다. 승인 후 PR #71에서 실제 CI 검증을 진행하며, 최초 실패와 수정·후속 결과는 `docs/qa/WIKI-RACE-PR71-CI-2026-11-29.md`에 구분해 기록한다. **운영 장애 해결 완료나 배포 완료로 간주하지 않는다.**
- [작업 범위] 운영은 읽기 전용으로 조사했다. 초기 검토 시점에는 commit·push를 수행하지 않았으며, 이후 2026-11-29 사용자가 검토 브랜치 commit·push, Draft PR 및 격리 CI 검증을 승인했다. 운영 DB·운영 Edge·운영 환경 설정 변경은 없다. `vercel.json`에는 이 검토 브랜치의 Git 자동 배포를 끄는 설정을 추가했다. SQL은 검토 파일이며 migration에 추가하지 않았다.

## 사용자 피드백별 변경

| 피드백 | 구현한 변화 | 근거와 현재 상태 |
| --- | --- | --- |
| 로비 키온이 작고 한곳에 모임 | 각 참가자 카드에 반응 공간을 만들고 해당 참가자의 큰 스티커를 넣는다. 1:1 데스크톱 112px, 그룹 96px, 모바일 84~96px로 설정했다. | `ItemRoomLobby.jsx`, `itemRoomLobby.css`, `S5KionDockView.jsx`. participant ID와 공개 profile ID가 다른 경우까지 DOM 검증. |
| 경기 키온 위치·큰 빈 공간 | `position: static` 피커와 HUD 전체 폭 확장 규칙을 제거했다. 컨트롤·반응은 오른쪽 아래, 선택창은 body 포털에 띄운다. | `KionEmotes.jsx`, `s5KionDock.css`. `9642c61`의 Chromium fixture 9/9에서 경계와 문서 흐름을 확인했다. 실제 S5 경기에서도 320·360·390·430px 경계 검사를 통과했다. |
| 3·2·1 다음 `…`, 게임 진입 후 시작 표시 | 서버 대기 동안 같은 출발 카드에서 `출발 준비` 안내를 유지한다. playing 확인 뒤 첫 문서가 준비될 때까지 `시작!` 표면을 유지한다. 그룹은 item view가 아직 없어도 이 표면을 렌더한다. | `ScheduledItemCountdown.jsx`, `ItemRaceStart.jsx`, 두 경로 상위 통합. 서버 시작 시각을 바꾸거나 문서 준비 뒤 새 타이머를 시작하지 않는다. |
| 저주 공격자와 피해자가 같은 큰 효과를 봄 | 사용자는 작은 성공 알림을 받는다. 실제 피해자에게만 기존 피격 장면·소리가 남는다. | `finalAssetEvents.js`, `finalAssetPresentation.js`, v4/S5 연출 회귀 테스트. |
| 힌트 디자인 | 제목·새 힌트 개수·다음 공개까지 남은 시간과 문서 칩을 추가했다. | `ExplorationHintPanel.jsx`, `ExplorationHintPanelView.jsx`, 전용 CSS. 서버 공개 데이터와 읽음 처리 유지. |
| 링크만 보기 위치 불명 | 아이템 활성화 시 링크 목록이 즉시 떠 있는 패널로 열린다. 필터, 남은 시간, 검열 비활성 상태와 링크 이동을 유지한다. | `ItemToolPanel.jsx`, `S5Panels.jsx`, v4 `LinkList` 통합. 닫은 뒤 왼쪽 아래에서 다시 연다. |
| 어디서든 검색 | 검색도 같은 떠 있는 패널로 연다. 입력 보존·닫기·재열기·Escape·포커스 복귀를 제공한다. 그룹에 이전/다음 결과 이동을 추가했다. | 두 모드의 실제 `S5WikiViewer.jsx` 하이라이트를 재사용한다. 일반 `WikiViewer.jsx`는 변경하지 않았다. |
| 검색 시간이 끝났는데 늦은 상태 응답 때문에 창이 남는 문제 | v4 검색창·결과·본문 강조를 서버가 준 만료 시각에 숨긴다. 첫 검색 전 draft는 유지한다. 서버 재확인 경계는 원래 state의 만료 시각으로 유지한다. | `activeV4Search`와 `DuelV4Page.jsx`, 만료 직전/정각/지연 응답 회귀 테스트. |
| 그룹 로비 검색·준비가 너무 큼, 명단이 작음 | 후보 영역:참가자 영역을 약 40:60으로 조정하고 참가자를 충분한 폭의 한 줄 카드로 표시한다. 짧은 닉네임을 글자별로 줄바꿈하지 않는다. | `itemRoomLobby.css`. 모바일은 명단을 위에 기본 펼침. 5명 이상은 명단 높이를 제한해 스크롤한다. |
| 그룹 연결이 악화되어 게임 중단 | 조회 실패 뒤 간격을 늘리고, 중복 신호·폴링을 합치며, 부분 요청 복구가 이동을 영구 잠그는 오류를 수정했다. | `37c6721`의 실제 3인 240.515초 경기에서 15초 상태 응답 실패·자동 복구·이후 보급·완주를 통과했다. 운영 DB 최초 지연과 운영 복구는 미확정이다. |
| 패링+정정 두 칸 | 현재 서버 계약에서 가능한 조합임을 확인했다. 이번 수정으로 해결됐다고 표시하지 않는다. | 기존 공급·소비 규칙 유지. 슬롯 버리기 정책은 아래 별도 검토. |

모바일에서 검색/링크 재열기 버튼은 각각 60px 폭의 아이콘과 짧은 이름으로 제한했다. 전체 이름·남은 시간은 접근성 이름에 남긴다. `9642c61`의 Chromium fixture에서 두 도구 버튼·열린 패널·그룹 공격 경고의 경계와 패링 버튼의 실제 포인터 도달을 확인했다.

## 그룹 연결 복구 수정의 의미

### 운영에서 확인한 사실

2026-11-29 **11:45–12:15 KST** 프로젝트 로그에서 PostgreSQL statement timeout 54건, PostgREST `PGRST003` 7건, Realtime DB timeout 압력 3건과 구독 timeout 2건을 확인했다. 이 수치는 같은 시간대 프로젝트 전체 로그이며 모두 해당 방의 서로 다른 요청 수라는 뜻은 아니다.

상태 조회가 접속 시각을 UPSERT하고 같은 트랜잭션에서 상태 조립과 경기 진행 처리를 수행한다. 운영 로그에는 같은 참가자의 presence 행을 기다리는 상태 조회가 포함돼 있었다. `ON CONFLICT DO UPDATE ... WHERE`가 갱신을 생략해도 행 잠금을 피하는 것은 아니라는 동작은 PostgreSQL의 [INSERT 문서](https://www.postgresql.org/docs/17/sql-insert.html)와 일치한다. API의 `PGRST003` 의미는 [PostgREST 오류 문서](https://docs.postgrest.org/en/stable/references/errors.html)에 기재된 연결 풀 획득 시간 초과다.

다른 위치에서도 timeout이 관측됐고 역사적 CPU·내부 SQL별 실행시간은 확보하지 못했다. 따라서 presence 잠금이나 요청 수 증가를 최초 원인으로 단정하지 않는다.

### 실제 코드 변경

1. `createItemRaceReader`가 한 번에 읽기 하나를 실행한다. 변경 신호와 방금 확정된 명령은 다음 읽기 한 건으로 합치고, 반복 폴링은 실행 중인 읽기를 공유한다.
2. 실패 완료 뒤 재시도 간격은 1→2→4→8초, 최대 8초 기준에 ±20% 분산을 더한다. 대기 중 신호나 수동 재확인도 이 간격을 건너뛰지 못한다. 성공하면 간격을 초기화한다.
3. 그룹 item state도 이 읽기 경로를 사용한다. 복구 중 미확정 요청의 영수증은 한 건씩 조회해 재연결 직후 여러 트랜잭션을 동시에 만들지 않는다.
4. 방·세션에서 나가면 대기 중 재시도와 진행 중 상태 조회를 취소한다. state와 receipt 각각에 독립 8초 제한을 적용해 느린 state 응답이 뒤 receipt의 시간을 소진하지 않게 했다.
5. 여러 receipt 중 앞쪽은 성공하고 뒤쪽만 실패했을 때, 이미 성공한 요청의 journal과 내부 미확정 lane을 **같은 단계에서 정리**한다. 이전에는 journal만 사라지고 lane이 남아 이후 이동이 `UNRESOLVED_ORIGINAL_REQUEST`로 막힐 수 있었다.
6. Realtime 재구독 확인도 실행 중 읽기 뒤 최신 읽기를 한 번 예약한다. 일반 heartbeat와 신호 처리를 구분한다.

근거: `services/itemRaceRecovery.js`, `components/group-items-jungle/{ProductGroupItemsRoute,GroupItemsJungle}.jsx`, `authoritySession.js`, `containerAdapters.js`, `tests/groupItemRecoveryRegressions.test.js`.

### DB 검토안

`docs/ops/sql/s5_presence_contention.review.sql`은 **phase2가 활성화된 grant 상태 조회에만** 최근 접속 기록의 불필요한 쓰기를 생략하고, 기존 잠긴 행은 `SKIP LOCKED`로 넘기며, 첫 행 생성 경합 등에 helper-local lock timeout을 적용하는 후보이다. 25ms는 각 잠금 대기 제한이지 전체 RPC 실행시간 제한이 아니다. 다른 DB 오류와 게임 판정은 그대로 전달한다.

최초 후보는 legacy reader까지 바꿨지만, 독립 검토에서 예전 보급은 최근 10초 presence를 지급 자격에 사용한다는 차이를 확인했다. 따라서 legacy 함수는 교체하지 않고, phase2가 아닌 grant 경로도 기존 UPSERT를 유지하도록 축소했다.

이 파일은 **운영에 적용하지 않은 검토안이며 migration도 아니다**. `37c6721`에서 phase2 한정 후보 적용·단일 연결 회귀·전체 pgTAP와 실제 두 연결 경합을 통과했다. 최근 기록 읽기는 행 잠금을 유지하지 않았고, 잠긴 오래된 행은 0.833ms에 건너뛰었으며, 최초 INSERT 경합은 25.477ms 후 반환했다. 잠금 해제 뒤 생성·갱신과 호출자 timeout 복원도 확인했다. 이 측정은 helper의 격리 조건이며 전체 public RPC나 운영 부하의 성능 보장은 아니다. 후속 확장 검증에서는 pinned CLI 2.114.0으로 migration 후보를 별도 `server-proposals/s5-presence-contention-20261129/`에 생성하고, 실제 public RPC·기존 데이터가 있는75→76·원본복구 리허설을 완료했다. root migration75개와 운영에는 적용하지 않았다. 운영 적용 절차와 승인은 별도로 진행한다.

## 패링+정정 슬롯 문제

패링은 공격 경고가, 정정은 해제할 방해 효과가 필요하다. 둘 다 없는 동안에는 두 칸을 비우기 어렵고, 자연 보급은 이미 찬 가방의 아이템을 자동 교체하지 않는다. 같은 아이템 중복만 금지해도 서로 다른 조건부 방어 두 개가 남는다.

현재 `discard_item`은 구현되어 있지 않으며, 기존 `docs/qa/WIKI-RACE-PLAYTEST-FIXES-2026-11-28.md`에도 검토 초안으로만 있다. 권장하는 선택은 **슬롯의 버리기 → 다음 정시 보급 대기**다. 즉시 새 아이템을 주거나 추첨 비율을 바꾸는 효과를 추가하지 않는다.

이 정책을 구현할 때에는 본인 grant ID·인벤토리 버전·request ID를 서버에서 확인하고, 사용·피격에 따른 소비와 한 트랜잭션으로 경합을 해결해야 한다. 같은 요청은 한 번만 소비하고, 이미 발동한 방어나 공격 경고 자체는 제거하지 않는 계약이 필요하다. 현재 후보에는 이 새 동작을 포함하지 않았다.

## 초기 로컬 검증 범위와 결과

초기 검증 당시 기준 `58705c8561caf0a7859651125f1ef235b2372271` + 미커밋 작업 트리, **2026-11-29 KST**. 아래 미실행 표시는 당시 로컬 환경의 한계이며, 이후 원격 실제 검증은 [PR CI 기록](WIKI-RACE-PR71-CI-2026-11-29.md)을 따른다.

| 검증 | 결과 | 증거 |
| --- | --- | --- |
| 전체 Node 회귀 | 963/963 통과 | `.temp/review-20261129/node-tests.log`; 기존 계약, 권한, UI 상태, 새 복구 회귀 포함 |
| 두 아이템 경로 활성 Vite build | 통과 | `.temp/review-20261129/build.log`; 청크 크기·외부 모듈 지시문 경고 있음 |
| 키온·힌트 실제 React DOM | 초기 7개 통과, 후속 대응 바 검사 추가 후 8/8 | 같은 날짜 `f1dbf6e` 위 후속 작업 트리에서 재실행한 `.temp/review-20261129/item-ui-dom-results.json`은 8개 결과다. |
| 검색·링크·시작 전환 실제 React DOM | 11개 시나리오 통과 | `.temp/review-20261129/item-tools-dom.json` |
| 실제 GroupItemsJungle 모의 장애 복구 | 통과, 동시 상태 요청 최대 1 | `.temp/review-20261129/recovery-dom.json` |
| Git 공백 검사 | 통과 | `git diff --check` |
| 실제 Chromium 시각 검증 | 미실행 | 실행 가능한 binary 없음. 정상 다운로드가 네트워크 정책으로 차단. 연결 브라우저/Cloud Browser로도 로컬 서버 접근 불가 |
| PostgreSQL 후보 실행·두 연결 잠금 검증 | 미실행 | 로컬 PostgreSQL/Docker 없음 |
| 실제 3·8인 장시간 경기와 운영 복구 | 미실행 | 모의 transport와 DOM 테스트로 대신 검증했다고 간주하지 않음 |

복구 DOM 하니스는 50ms 폴링과 200개 변경 신호를 넣고 반복 실패를 발생시킨다. 기존 본문이 유지되고 장애 중 이동은 제출되지 않으며, 정상 응답 이후 실제 컴포넌트의 문서 이동이 다시 제출되는지 확인한다. 마지막에는 진행 중 조회에서 컴포넌트를 제거해 취소를 확인한다. 실제 DB 부하 테스트는 아니다.

### 재실행

```bash
npm ci --ignore-scripts --no-audit --no-fund
npm test
VITE_DUEL_ITEMS_V4_ENTRY=1 VITE_GROUP_ITEMS_S5_ENTRY=1 VITE_ENABLE_MODE_SERVER_FOLLOWUP=1 npm run build
git diff --check

# 제품 의존성을 변경하지 않는 DOM 검증용 임시 설치
npm install --prefix .temp/dom-review --ignore-scripts --no-audit --no-fund jsdom@26.1.0
export WIKI_REVIEW_DOM_MODULE="$PWD/.temp/dom-review/node_modules/jsdom/lib/api.js"
node tests/itemKionLayout.dom.mjs
node scripts/verify-item-tools-dom.mjs
node scripts/verify-item-recovery-dom.mjs
```

실제 브라우저가 있는 환경에서는 Vite를 5174 포트에서 띄우고 `node tests/itemKionLayout.browser.mjs`를 실행할 수 있다. 연결된 운영 환경 대신 fixture를 사용한다. DB 검증은 조사 보고서와 `s5_presence_contention.verify.sql`의 로컬 전용 조건을 따른다.

## 운영 반영 전 남은 일

현재 프런트는 기존 RPC 계약에 맞춘 후보이다. 실제 시각 검증, 다인 완주·재경기, 두 연결 경합과 4분 복구 검사를 완료했다. `AGENTS.md` §1·§1.1·§2는 건별 운영 DB 적용, 사용자에게 즉시 노출되는 main 반영, commit·push에 각각 명시적 승인을 요구한다. 이번 승인 범위의 검토 브랜치·Draft PR·격리 CI를 완료했으며 과거 배포 승인을 재사용하지 않았다.

격리 복구 시나리오는 통과했지만 운영 DB 최초 지연과 운영에서의 재발 여부는 확인하지 못했다. 운영 그룹전 장애 해결 완료로 닫지 않는다.

승인 후 원격에서 확인한 최초 실제 결함은 모바일 1:1의 키온 컨트롤이 패링 클릭을 가로막는 것이었다. `useItemRaceBottomInset`으로 가시 대응 바의 실제 높이를 읽어 키온·검색·링크 컨트롤과 열린 패널이 그 영역 위에 놓이도록 수정했다. 경고 추가·크기 변경·제거는 2026-11-29 `f1dbf6e` 위 후속 작업 트리에서 DOM 8/8로 확인했다. `9642c61`에서는 Chromium fixture 9화면과 패링 버튼 실제 클릭 총 9회, 별도 v4 실제 공격·모바일 패링을 통과했다. fixture 클릭 수는 서버 패링 판정 횟수와 구분한다.

### 검토 브랜치의 CI 구성

`codex/wiki-race-playtest-followup-20261129`의 검토 준비를 마쳤고, 2026-11-29 사용자가 커밋·푸시와 Draft PR 생성을 승인했다. `vercel.json`의 `git.deploymentEnabled`에 이 브랜치를 `false`로 추가했다.

- 기존 `kion-emotes-browser.yml`의 검사를 유지하고 이번 로비·경기 키온 fixture를 Chromium으로 확인하는 runner를 추가했다. 로컬 Vite와 fixture를 사용하며 외부 네트워크 요청을 차단한다. 이미지와 결과 JSON을 CI artifact로 수집하도록 구성했다.
- 기존 `s5-v4-isolated-docker.yml`의 fresh local Supabase 경로에 검토 SQL 적용·회귀 검증을 추가했다. 수동 `validate_presence_review=true` 또는 **이 특정 검토 브랜치의 PR**에서만 두 후보 step을 실행하도록 구성했다. 다른 PR에는 후보를 적용하지 않는다.
- 후보 적용은 고정 로컬 Docker DB에 `psql --single-transaction`으로 수행한다. verify는 `app.s5_presence_review=local-only`와 빈 S5 데이터 조건을 확인한다. 이어 기존 전체 pgTAP와 다계정 브라우저 회귀를 수행한다. 운영 프로젝트 연결이나 운영 비밀정보를 사용하지 않는다.
- CI 실행 결과는 위 PR CI 기록에 SHA별로 남긴다. `37c6721`의 3인 하니스는 240.515초 실제 세션, 15초·4건의 503/PGRST003 주입, 해제 뒤 약 3.5초 안에 세 참가자의 정상 응답·조작 복구, 본문 보존, 보급 회차 3→10, 실제 완주·재경기를 통과했다. 이는 운영 DB 장애 원인 재현이 아니다. `s5-migration-rehearsal.yml`은 과거 64개 migration 기준에 고정된 리허설이므로 이번 검토에 재사용하지 않는다.

사용자 승인의 범위는 **검토 브랜치 커밋·푸시, Draft PR 생성 및 격리 CI 검증**이다. main 병합이나 운영 SQL 적용을 승인받았다는 뜻으로 확대하지 않는다.
