# PR #71 프런트 단독 배포 준비

2026-11-29 KST. 이 문서는 **검토 및 실행 준비 기록**이다. 현재 승인은 검토 브랜치·격리 CI까지이며 main 병합, Production 배포, 운영 DB·Edge·환경 설정 변경은 실행하지 않는다. [PR #71](https://github.com/Yu-HsH/wiki/pull/71)의 후속 검증 결과를 아래 조건에 대조한 뒤, 정확한 배포 대상과 복구 대상을 제시한다.

## 1. 판단과 소스 기준

**정적 검토상 프런트 단독 배포가 가능한 형태이며, CI1·CI2·CI3·CI4에서 순수 75개 migration 환경의 종합 회귀도 통과했다.** 신규 RPC·응답 필드·DB migration·Edge 배포를 요구하지 않는다. 네 실행 모두 presence 검토 SQL 없이 실제 v4/S5 완주·재경기와 3인 4분 응답 오류 복구를 확인했다. 최신 CI4의 프런트·UI와 별도 public RPC/75→76 리허설도 통과했다. **15분 지속 플레이는 실제 freeze 이벤트 미관측 문제를 보정한 하니스의 최종 실행 결과를 확인 중이다.** 운영 장애의 원인이 해결됐다는 결론이나 최종 배포 대상 확정으로 확대하지 않는다.

| 구분 | 정확한 기준과 의미 |
| --- | --- |
| 운영 기준 | `58705c8561caf0a7859651125f1ef235b2372271` (PR #70). 2026-11-29 읽기 전용 재조회에서 원격 main과 READY Production이 이 SHA였다. 프로젝트 `wiki` / `prj_bmRdtuQ8meNKkKiYNJjqnGYg8eQS`, 배포 `dpl_EZfFVEe8Y9GqHXoeZwCMSknvdyeT`, [고유 URL](https://wiki-3ht8hoak0-yu-hshs-projects.vercel.app/). 운영 도메인 `wiki-dusky-one.vercel.app`을 포함한 alias 3개가 연결됐다. 배포 직전 다시 확인한다. |
| 기존 CI 통과 소스 | `37c67219484d7ced423b3bf854a7a43a63c3e282`, tree `dd289bd6dd1441b9448bbb3e8dc72fd51b2f8889`. 5개 workflow 성공의 역사적 기준이다. |
| 이 독립 검토의 입력 | `3f42d768482b760071883f5d9b198477dcf589cc`, tree `17d59bbf1df2c5f8b4eaa59a39578f58ee2db351`. 위 CI 소스에서 결과 문서와 복구 하니스의 소스 계측만 바뀌었고 앱 코드는 동일하다. |
| 순수 75개 CI1 통과 소스 | PR head `4f010b342de136cd249520ff2dfd25d3ee7f4bde`, Actions checkout `c779f7fb21dfb1e95b55b9214ffc42537c8aac47`. 두 tree는 `56095062f2ba05277a2691aa7fe0b1db078cda94`로 동일하다. [baseline run 46248941449](https://github.com/Yu-HsH/wiki/actions/runs/46248941449) success. |
| 순수 75개 CI2 통과 소스 | PR head `e0c5fb63fc7fd999d9a1287ed7f06e9fad508c93`, Actions checkout `e30018f004c6021fb71981b1a172cb61ff3c93ff`, tree `f4cf1555dfe0bbb2a231e658e22e93a59808540c`. [baseline run 46249753987](https://github.com/Yu-HsH/wiki/actions/runs/46249753987) success. |
| 순수 75개 CI3 통과 소스 | PR head `0a3fe88cdbc8a2d45911c3d43563bcf5dd88521c`, Actions checkout `5dc78ad270bab3e9f0d84dbe856998e4da735ec3`, tree `3e41789cb7d951e1350391c2d6c481d5b8b1b2b1`. [baseline run 46250248271](https://github.com/Yu-HsH/wiki/actions/runs/46250248271) success. CI3 UI 및 public RPC 리허설도 같은 checkout/tree 기준이다. |
| 순수 75개 CI4 통과 소스 | PR head `d141927d28b9f5b3681304020d13b6c1e44550a1`, Actions checkout `c2a919ff7bb0f84f1c648bec6caf69bcfdb16297`, tree `1afd1cfecd65ecaa18a4683f3432e6253df7bbb2`. source와 checkout의 tree가 동일하다. [baseline run 46251661784](https://github.com/Yu-HsH/wiki/actions/runs/46251661784) success. CI4 UI 및 public RPC 리허설도 같은 checkout/tree 기준이다. |
| 최종 배포 후보 | CI1 이후 CI4까지 변경은 하니스·서버 후보 설명·검증 문서이며 앱 코드는 동일하다. 지속 플레이 하니스의 최종 실행 결과를 포함해 최종 PR head·Actions checkout SHA/tree·결과 URL을 다시 고정한다. 앞선 통과 SHA를 자동으로 최종 배포 후보로 간주하지 않는다. |
| main 반영 후 | 실제 merge/squash SHA와 그 tree를 기록한다. PR head·Actions의 임시 merge SHA·실제 main SHA는 서로 다를 수 있다. Vercel의 Git source가 실제 main SHA인지 별도로 확인한다. |

## 2. 기존 서버와의 호환성 검토

`58705c8..3f42d76`의 Git diff를 기준으로 확인했다. `supabase/migrations` 75개, `supabase/functions`, `package.json`, `package-lock.json`, `supabaseClient.js`, `services/duelV4Service.js`는 변경이 없다.

통합 담당의 **2026-11-29 18:35:12 KST 운영 읽기 전용 조회**에서 프로젝트 `ctdpyrmitljgrcgfvndn`은 migration 75개, presence helper 없음, PostgreSQL 17.6이었다. 기존 두 reader의 소유자 `ink_product_owner`와 ACL도 기존 상태였다. 경기 RPC를 호출하지 않고 이력·함수 메타데이터만 확인했다. 아래 **grant/legacy 두 함수의 exact SHA-256은 CI3·CI4 public RPC 리허설의 75개 기준 적용 전 함수와 각각 일치**했다. 줄바꿈을 정규화한 별도 값으로 일치를 대신하지 않았으며, 운영 적용 창에서는 다시 확인한다.

| 운영 함수 정의 SHA-256 | 관찰 값 |
| --- | --- |
| `ink_product.read_match_state_v1_grant(uuid,uuid)` | `5351e53a6b5c3e350767093fbb36bbf0aadbdf9841d6465cd079d6df448eea4e` |
| `ink_product.read_match_state_v1_legacy(uuid,uuid)` | `8226a4b277e89e51b31416103858c43fb79bf3004fd12025fd126b1426f5af39` |

| 변경 영역 | 유지되는 계약과 배포 영향 | 코드 근거 |
| --- | --- | --- |
| 그룹 재연결 | 기존 room/state/act/receipt/document RPC 이름, 인자, binding·scope 검증 유지. 동시 조회 병합·실패 간격·취소·순차 receipt 복구를 바꾼다. 각 state/receipt에 8초 클라이언트 제한을 적용하므로 실제 복구 검증이 필요하다. | [ProductGroupItemsRoute](../../components/group-items-jungle/ProductGroupItemsRoute.jsx), [containerAdapters](../../components/group-items-jungle/containerAdapters.js), [authoritySession](../../components/group-items-jungle/authoritySession.js), [itemRaceRecovery](../../services/itemRaceRecovery.js) |
| 1:1 조회·검색 | `get_duel_v4_state`, `act_duel_v4`, `submit_duel_v4_search`, `duel-search-v4` 호출 계약 유지. 만료된 검색 표시를 클라이언트에서 제거하고 기존 서버 승인 결과로 동작한다. | [duelV4Service](../../services/duelV4Service.js), [DuelV4Page](../../pages/DuelV4Page.jsx), [duelV4Presentation](../../services/duelV4Presentation.js) |
| 키온·힌트 | 기존 키온 전송/조회 RPC·이벤트 구독 및 `exploration-hints` Edge 사용. 참가자별 표시, 고정 패널, 힌트 해금 시간 표시만 변경한다. | [S5KionDock](../../components/group-items-jungle/S5KionDock.jsx), [explorationHintService](../../services/explorationHintService.js), [ExplorationHintPanel](../../components/wiki-race/race/ExplorationHintPanel.jsx) |
| 시작·도구·피격 표시 | 서버 시작 시각·검색/링크 유효 시간·이동·아이템 소비 판정 유지. 첫 문서 준비와 시작 화면을 연결하고, 패링 영역을 피하는 portal 배치와 발신 성공 알림을 적용한다. | [ItemRaceStart](../../components/wiki-race/race/ItemRaceStart.jsx), [S5Panels](../../components/group-items-jungle/S5Panels.jsx), [ItemToolPanel](../../components/wiki-race/race/ItemToolPanel.jsx), [finalAssetEvents](../../components/group-items-jungle/finalAssetEvents.js) |

`docs/ops/sql/s5_presence_contention.review.sql`은 위 앱의 신규 의존성이 아니다. 별도 75→76 CLI 리허설이나 서버 후보 준비가 성공해도 프런트 배포에 운영 SQL 적용을 자동 포함하지 않는다. 운영 migration 이력·RPC 정의가 확인한 기준과 다르면 변경 내용을 다시 대조한다. 실제 경기 조회는 heartbeat·기한 처리 등 쓰기를 동반할 수 있으므로 운영 호환성 사전 확인에는 migration 이력·함수 메타데이터를 사용하고, 경기 RPC를 읽기 전용 탐침으로 실행하지 않는다. [장애 조사 및 SQL 경계](S5-DISCONNECT-INVESTIGATION-2026-11-29.md)

## 3. 빌드 설정

새 환경 변수나 값 변경은 필요하지 않다. **현재 Production의 비밀이 아닌 기능 플래그와 빌드 명령을 보존한다.** 독립 소스 검토 뒤 통합 담당이 2026-11-29 KST에 Vercel `get_project`·`get_deployment`와 `decrypt:false` 환경 목록을 읽기 전용 재조회했다. 아래 현재 값은 그 프로젝트 설정 관찰이다. 과거 READY 번들에 인라인된 실제 값까지 입증한 것은 아니다. 키·토큰은 조회하지 않았다. 암호화된 `VITE_SUPABASE_URL`의 실제 연결 대상은 응답으로 확정하지 못했으므로 별도로 미확정이다.

| 설정 | 코드상 의미 | 2026-11-29 현재 설정·배포 전 확인 |
| --- | --- | --- |
| `VITE_DUEL_ITEMS_V4_ENTRY` | 문자열 `"1"`이면 v4 경로/진입 활성 | Production plain 값 `1` 확인. 배포 직전 일치 확인 |
| `VITE_GROUP_ITEMS_S5_ENTRY` | 문자열 `"1"`이면 일반 Production 빌드의 S5 경로/진입 활성 | Production plain 값 `1` 확인. 배포 직전 일치 확인 |
| `VITE_ENABLE_MODE_SERVER_FOLLOWUP` | 문자열 `"1"`이면 아이템 모드 키온 등 후속 UI 활성 | Production plain 값 `1` 확인. 배포 직전 일치 확인 |
| `VITE_ENABLE_KION_ROOM_EMOTES`, `VITE_ENABLE_KION_RACE_EMOTES` | 문자열 `"true"`가 기존 일반 모드 키온 조건 | Production plain 값 둘 다 `true` 확인. 아이템 플래그와 혼동하지 않음 |
| `VITE_GROUP_ITEMS_FINAL_ASSETS`, `VITE_GROUP_ITEMS_INK_PREVIEW` | 기존 S5 연출/음향 선택 | 해당 변수 목록 없음. 기존 기본값 보존 |
| `VITE_HIDE_LEGACY_DUEL_ITEM_CREATION` | 기존 구형 아이템전 생성 노출 정책 | 해당 변수 목록 없음. 기존 기본값 보존 |

빌드 모드는 기존 Production을 유지한다. `--mode s4-product-candidate`는 S5 입장 채널을 `review`로 바꾸므로 Production 대체 명령으로 사용하지 않는다. [App](../../App.jsx), [입장 서비스](../../services/itemModeEntryService.js), [구형 생성 조건](../../utils/legacyDuelCreation.js)

격리 검증은 Node 22·`npm ci`와 기본 build, 세 아이템 플래그가 `1`인 build를 구분한다. 기본 `npm run build` 성공만으로 활성 아이템 경로가 번들에 포함되었다고 판단하지 않는다. Vite 환경 값은 빌드 결과에 반영되므로 설정만 바꾼 뒤 기존 배포가 바뀌었다고 판단하지 않는다. [현재 검증 명령](../qa/WIKI-RACE-PLAYTEST-FOLLOWUP-2026-11-29.md), [Frontend CI](../../.github/workflows/pr-frontend-checks.yml)

## 4. main 반영 전 완료할 확인

1. **최종 소스 고정.** PR head·기준 main·tree를 기록하고, 이후 앱/서버/빌드 설정 변경이 추가되었는지 확인한다. CI의 PR source SHA와 실제 checkout SHA/tree도 함께 보관한다. 검사 중 생성된 untracked 산출물은 tracked 소스 변경과 구분한다.
2. **순수 75개 기준과 지속 플레이 구분.** CI1·CI2·CI3·CI4 기본 S5 workflow에서 presence 후보 적용 없이 75개 migration, pgTAP, 실제 v4/S5 완주·재경기를 확인했다. 별도 `baseline/presence-review × 3/8인` 15분 지속 플레이 4개 job은 실제 freeze/resume 미관측 문제를 보정한 하니스의 SQL 조건·실행 SHA·이동/아이템·오류/복구 결과를 추가 기록한다. 작성 시 15분 검증은 통과로 확정하지 않았으며, review-SQL 통과를 baseline 통과로 대신하지 않는다.
3. **검증 증거 연결.** 아래 CI4의 Node 963/963·build, Chromium 키온/힌트/로비 9화면과 fixture 패링 9회, 별도 실제 모바일 패링을 연결한다. 검색·링크·시작 DOM 11/11은 앱 코드가 동일한 앞선 SHA의 기록을 재사용하며 이번 자동 workflow에서 새로 실행된 검사로 표시하지 않는다. 고정 문서의 4분 응답 오류 복구와 15분 지속 플레이·운영 DB 원인 재현도 구분한다. [PR CI 기록](../qa/WIKI-RACE-PR71-CI-2026-11-29.md)
4. **현재 운영 기준 재확인.** 연결된 Vercel 팀/프로젝트 `wiki`, 연결 저장소 `Yu-HsH/wiki`, Production branch `main`, 활성 alias와 READY deployment ID·Git SHA·빌드 시각을 기록한다. 실제 Production 플래그와 기존 Supabase 연결 대상도 값 노출 없이 대조한다. `58705c8` 이후 운영 기준이 바뀌었으면 최신 기준에 대한 호환성을 다시 검토한다.
5. **복구 대상 고정.** 현재 확보한 후보는 `dpl_EZfFVEe8Y9GqHXoeZwCMSknvdyeT` / `58705c8`이다. 배포 직전에도 같은 READY Production이 정상 서비스를 제공하는지, 이력·RPC·빌드 설정과 호환되는지 다시 확인한다. 단순히 과거 문서의 deployment ID를 복사하지 않는다.
6. **검토 브랜치 Preview 차단 유지.** [vercel.json](../../vercel.json)의 `codex/wiki-race-playtest-followup-20261129: false`를 유지한다. 2026-11-29 재조회에서 해당 브랜치 배포는 0건이었고, 새로운 검토 push 뒤에도 확인한다. 이 설정은 해당 Git branch의 자동 배포 차단이다. 기존 Preview 삭제나 수동/CLI 배포 금지를 대신하지 않으므로 검토를 위해 별도 Vercel 배포를 만들지 않는다. 지정하지 않은 branch는 기본 배포 대상이므로, `main` 병합은 실제 Production 노출 단계다. [Vercel Git 설정](https://vercel.com/docs/project-configuration/git-configuration)

### 순수 75개 종합 검사 실제 결과

네 실행의 초기 migration 적용 로그는 각각 **75개**이며 presence SQL apply·verify·helper 경합 단계는 모두 실제 **`skipped`**다. 각각 pgTAP **41파일·1,728검사**, 일반 1:1·3인 완주/재경기, v4 실제 공격·모바일 패링·완주·F5·재경기, S5 3·4·8인 완주·순위/XP·F5·재경기를 통과했다. 실행 명령은 인자 없는 기본 `verify-s5-duel-v4-browser-ci.mjs`이며 15분 sustained 모드가 아니다. 로컬 계정·문서·입장 fixture를 사용했고 운영 DB는 사용하지 않았다. CI4의 산출물 업로드와 Docker 정리까지 success다.

| 실행 / job | 실제 hold | 503/PGRST003 주입 | 오류 해제 후 복구 | 산출물 |
| --- | ---: | --- | ---: | --- |
| [CI1 46248941449](https://github.com/Yu-HsH/wiki/actions/runs/46248941449) / `141302458248` | 240.514초 | 45.002~60.002초, 4회 | 4.023초 | [15305620632](https://github.com/Yu-HsH/wiki/actions/runs/46248941449/artifacts/15305620632) |
| [CI2 46249753987](https://github.com/Yu-HsH/wiki/actions/runs/46249753987) / `141305061833` | 240.525초 | 45.001~60.002초, 4회 | 4.022초 | [15305597966](https://github.com/Yu-HsH/wiki/actions/runs/46249753987/artifacts/15305597966) |
| [CI3 46250248271](https://github.com/Yu-HsH/wiki/actions/runs/46250248271) / `141306612727` | 240.522초 | 45.001~60.001초, 4회 | 5.532초 | [15305494388](https://github.com/Yu-HsH/wiki/actions/runs/46250248271/artifacts/15305494388) |
| [CI4 46251661784](https://github.com/Yu-HsH/wiki/actions/runs/46251661784) / `141311023871` | 240.518초 | 45.000~60.001초, 4회 | 4.528초 | [15306347786](https://github.com/Yu-HsH/wiki/actions/runs/46251661784/artifacts/15306347786) |

모두 세 참가자의 문서 missing/changed **0**, 최대 동시 STATE **각 1**, invalidScopes **0**, 복구 후 보급 round **3~10**, 실제 목표 클릭 **각 1회**, 완주·재경기 true다. 각 실행에서 hold 뒤 종료 구간의 player 3 STATE 한 건이 200 응답 후 requestfailed로 끝났고 unreadableResponses도 1로 기록됐다. 따라서 전체 수명을 통틀어 요청 오류가 0이었다고 표시하지 않는다. 고정 문서를 유지한 응답 오류 복구 검사이며 실제 DB 경합·15분 연속 이동/아이템 사용·운영 WSS 장애 재현을 입증하지 않는다.

아티팩트 이름은 `s5-v4-isolated-docker-browser-evidence`, JSON 경로는 `s5-v4-browser/s5-3-live-recovery.json`이다. 각 JSON의 checkout/tree는 위 소스 표와 일치하고 `trackedChanges: []`다. `uncommitted: true`는 검사 중 생성한 untracked 캡처를 뜻한다. 다운로드한 ZIP의 SHA-256도 GitHub 메타데이터와 일치했다.

| ZIP | SHA-256 |
| --- | --- |
| CI1 | `c9a52053727d622c4a32b25dab607fdc4225de6e2f304ec836d290731854d769` |
| CI2 | `41ff2750a00df7463ed1e8c0584a18e7c912348901702f1e6174c429d85cb021` |
| CI3 | `08b2b357eb85e597968cf27d7ecffee7ef387d4c4e87872bdaa2f1e628190663` |
| CI4 | `d3acc7b212ee31fe8ecaf261104bbaf6d04454ac8f377bb53fdbb81288cb0e6a` |

### CI4 프런트·UI 자동 검사

아래 네 run은 모두 CI4 source `d141927` / checkout `c2a919f` / tree `1afd1cf` 기준 success다. CI1·CI2·CI3에서도 같은 범위가 통과했으며, 이 관찰에서는 이미 자동 실행된 로그와 산출물을 확인했다. 앱과 UI 하니스가 동일하므로 추가 수동 UI 재시험은 수행하지 않았다.

| run | 실제 확인 범위 |
| --- | --- |
| [Frontend 46251661744](https://github.com/Yu-HsH/wiki/actions/runs/46251661744) | Node 963/963, Production build |
| [Goal 46251661755](https://github.com/Yu-HsH/wiki/actions/runs/46251661755) | 실제 Chromium 390px 목표 설명의 초기 열림·접기·문서 링크 callback |
| [Kion 46251661772](https://github.com/Yu-HsH/wiki/actions/runs/46251661772) | 이미지 URL 10/10, 일반 picker 4개 viewport, 아이템 로비/경기 fixture 9화면·패링 실클릭 9회·가로 넘침 없음. [fixture artifact 15306286819](https://github.com/Yu-HsH/wiki/actions/runs/46251661772/artifacts/15306286819)의 계측은 CI3와 동일 |
| [Integrated 46251661761](https://github.com/Yu-HsH/wiki/actions/runs/46251661761) | 참가자 카드 로비 6개 viewport·경기 4개 viewport, 키온 회귀 20/20, 전체 963/963, 기본 OFF 및 키온 ON build |

CI4 아이템 fixture ZIP의 SHA-256은 `ddcc0b7987b985bbb62bb09f8be32a0abe52a460b1c89114d6d66e5541b2c400`으로 GitHub 메타데이터와 일치했다.

### 별도 public RPC·75→76 리허설과 남은 지속 검사

[CI4 public-contention job 141311151046](https://github.com/Yu-HsH/wiki/actions/runs/46251661747/job/141311151046)은 같은 `d141927` source / `c2a919f` checkout에서 success다. 이는 확장 workflow 전체나 15분 지속 검사 성공을 뜻하지 않는다. 적용 전 75개 기준 grant/legacy 두 함수 exact SHA가 위 운영 읽기 관찰과 각각 일치했고, 실제 계정 3개·경기 방 1개·커밋된 이동/receipt가 있는 격리 DB에서 CLI **75→76** 적용과 **83개 테이블의 행 수·내용 지문 보존**을 확인했다. 기존 public wrapper·legacy 함수·소유자/권한·RLS/policy를 보존했고, public RPC 잠금 대기/후보 조회·동일 요청 재시도·공급/진행 일관성도 통과했다. 후보 STATE는 presence 잠금 유지 중 **29.887ms**, action 잠금 유지 중 **18.498ms**에 응답했다. 이 수치는 해당 격리 fixture 관찰값이며 운영 성능 보장을 뜻하지 않는다.

복구 리허설은 트랜잭션 안에서 캡처한 원본 함수·보안 설정과 데이터 보존을 확인한 뒤 **ROLLBACK하여 후보 함수와 76개 이력을 유지**했다. 운영 DB를 75개로 되돌린 실행이 아니다. blocker 종료·임시 소유자 역할 해제·루트 75개 파일 불변·Docker 정리도 완료됐다. [artifact 15305808254](https://github.com/Yu-HsH/wiki/actions/runs/46251661747/artifacts/15305808254)의 ZIP SHA-256은 `a53d33eaab499a2b74dd9f356f707af84fd346c2536680d95d6e2bd8097dcf87`이다. CI3에서도 같은 public 검사 범위가 통과했고 CI4는 최신 하니스 소스 기준 재확인이다. 공급 기한을 앞당긴 합성 fixture의 일관성 검사이므로 자연 시간 지속 플레이와 운영 최초 지연 원인 재현을 대신하지 않는다. 이 서버 후보의 성공은 프런트 배포에 운영 SQL 적용을 자동 포함하지 않는다.

**15분 지속 검사는 아직 통과하지 않았다.** CI2의 baseline 3인 실행은 약 613.074초에서 실제 freeze/resume 이벤트 미관측으로 중단됐다. 이를 보정한 CI4는 빈 페이지의 1초 native 사전 검사를 4개 조합 모두 통과했으나, 본게임의 12초 freeze 복귀 시점인 약 613~615초에 navigation/context 소실 또는 probe 소실로 모두 실패해 15분 완료에 도달하지 못했다. 다음 실행은 동일한 `s4-product-candidate` 모드·로컬 플래그로 build한 앱을 loopback preview로 제공하고, 실제 경기 화면의 12초 native 사전 검사를 추가한다. 이 사전 검사는 본 15분 관찰 시간에 포함하지 않으며, 지속 이동·아이템·오류/복구·실제 native lifecycle·완주/재경기 검증 기준을 유지한다. 수정 하니스의 3/8인 × baseline/presence-review 최종 결과와 최종 SHA는 후속 기록 대상이다. [확장 검증 기록](../qa/WIKI-RACE-PR71-EXPANDED-VALIDATION-2026-11-29.md)

역사적 `37c6721` 실DB 성공은 **75 migrations + 당시 review SQL**이었다. 위 CI1·CI2·CI3·CI4 기본 종합 검사는 **75개만 적용한 별도 성공**이다. 순수 75 환경·후보 적용 환경·지속 검사의 수치와 판정을 섞지 않는다. 현재 패링+정정 슬롯 조합/버리기 정책은 미해결이며, 프런트 배포가 이 정책이나 운영 장애의 최초 DB 지연을 해결한다고 안내하지 않는다.

## 5. 승인된 배포 창에서 실행할 절차

앞 절의 확인 결과와 **최종 main 반영 대상·복구 deployment**가 확정되면 그 구체적인 변경의 승인 범위에서 진행한다. 이 문서 작성 단계에서는 실행하지 않는다.

1. 검증한 제품 tree를 main에 한 번 반영한다. 기존 Git 연동 배포를 사용하고 별도 CLI 배포를 중복 생성하지 않는다. DB·Edge·입장 정책·환경 변수는 이 단계에 포함하지 않는다.
2. GitHub 실제 main SHA와 Vercel Production 배포의 Git source SHA가 같은지 확인한다. 빌드 완료 후 **READY + Production 대상 + 현재 alias 연결**을 모두 확인한다. READY인 다른 deployment나 PR의 임시 merge SHA를 잘못 대조하지 않는다. 빌드 실패·SHA 불일치·alias 미전환이면 완료로 표시하지 않는다.
3. Production alias의 새 탭에서 정적 홈/PLAY·폰트·기존 키온 이미지·JS/CSS 정상 로드와 콘솔 오류를 확인한다. 직접 경로 새로고침도 확인한다. 이미 열린 탭은 구 번들을 유지할 수 있으므로 새 탭의 결과와 구 탭의 경기 지속 여부를 구분한다.
4. **실제 경기 확인이 승인된 계정·범위에서** 1:1과 그룹의 입장→로비→시작→문서 이동, 키온/힌트/검색/링크, 모바일 패링 영역, 종료·재경기를 확인한다. 이는 방·아이템·결과/XP를 만드는 쓰기 작업이므로 정적 배포 확인의 부수 작업으로 실행하지 않는다. 운영 계정 자격 증명을 수집하거나 출력하지 않는다.
5. 배포 전후의 같은 관찰 길이와 가능한 요청량을 함께 기록하여 오류·상태 지연·재연결·정상 복구를 비교한다. `57014`, `PGRST003`, Realtime 구독 오류가 다시 나타나면 프런트 회귀 여부와 서버 병목을 나눠 판단한다. 검증 실패를 숨기거나 강제 클릭으로 통과시키지 않는다.

Git production branch의 변경은 기본적으로 Production 배포/승격으로 이어진다. Preview 승격은 Production 설정으로 다시 빌드할 수 있으므로 검토 Preview가 같은 실행물이라는 가정을 사용하지 않는다. [Vercel 배포 승격](https://vercel.com/docs/deployments/promoting-a-deployment)

## 6. 프런트 복구

사용자에게 경기 불가·조작 가림·반복 오류 같은 회귀가 확인되면, 먼저 실패 deployment ID/SHA·시각·화면/로그를 보존하고 위에서 고정한 직전 정상 Production을 대상으로 복구한다. 실행은 운영 복구가 승인된 범위에서 한다.

1. Vercel `wiki`의 Instant Rollback에서 **확보한 정확한 정상 deployment**를 선택한다. 이전에 Production 트래픽을 제공한 배포인지, 현재 DB/RPC와 호환되는지 확인한다. 이번 프런트만 바뀌고 DB가 그대로라면 PR #70 기준은 후보가 되지만, 과거 64/68개 migration 시기의 오래된 UI로 임의 복귀하지 않는다.
2. 완료 후 Production alias·READY·Git SHA와 새 탭의 정적/승인된 기능 확인을 반복한다. 이 과정은 이전 빌드로 도메인을 돌리며 Git main, DB, Edge, 설정 이력을 되돌리지 않는다. 이전 빌드에 포함된 플래그도 복구 대상의 일부다.
3. Instant Rollback 후 Production 도메인 자동 할당이 꺼지므로, 이후 main push만으로 새 버전이 서비스된다고 가정하지 않는다. 수정 후보를 다시 검증한 뒤 승인된 다른 deployment의 promote로 정상 자동 할당을 복구하고 alias를 재확인한다. main의 문제 코드는 검토 브랜치에서 별도 revert/수정하며, 프런트 복구와 함께 운영 SQL rollback을 실행하지 않는다. [Vercel Instant Rollback](https://vercel.com/docs/instant-rollback)

## 배포 기록에 남길 최소 항목

- 최종 PR head, 기준 main, CI checkout SHA/tree, 실제 main SHA, 관련 CI run/아티팩트 URL.
- baseline 75와 presence-review 검사의 별도 결과, 3/8인 지속 플레이의 실제 관찰 시간과 오류·복구 결과.
- Production deployment ID/URL·READY·alias·Git SHA·확인 시각, 보존한 빌드 플래그의 비밀이 아닌 값.
- 정적 검증과 승인된 실제 경기 검증의 구분, 미실행 항목, 직전 정상 복구 deployment ID/SHA.

독립 검토 범위: 소스 diff·기존 및 자동 실행 CI 로그/산출물·공식 배포 문서의 읽기 검토와 이 runbook 작성. 위 운영 배포/환경 메타데이터는 통합 담당의 읽기 전용 재조회 결과다. 이 문서 작업으로 앱/CURRENT 수정, 운영 경기 RPC 실행, 비밀 값 조회, commit/push, 배포·DB 변경은 수행하지 않았다.
