# PR #71 프런트 단독 배포 준비

## 운영 배포 완료 — 2026-11-29 KST

사용자의 “좋아. 운영에 배포하자.” 승인에 따라 **PR #71 main 병합과 프런트 Production 배포를 완료했다.** 아래 배포 전 준비 기록의 “운영 미실행” 및 당시 승인 범위는 역사적 상태다. 실제 실행 결과의 기준은 이 상단 기록과 [운영 배포 기록](PR71-PRODUCTION-RELEASE-2026-11-29.md), [배포 증거 JSON](PR71-PRODUCTION-RELEASE-2026-11-29.json)이다.

| 항목 | 실제 실행 결과 |
| --- | --- |
| 승인·배포 소스 | 승인 HEAD `5a3b1a2b718c6a9efe45fa98ffd129dd015d0f6b` → 실제 main `2eb9be429ed267c3555c46bd0838aba84ba25858`. 두 tree는 `f4412f81415d20705d40acdd4e2466a1f0f4ddde`로 동일하다. |
| 배포 직전 CI | 승인 HEAD `5a3b1a2`의 6개 workflow PASS를 별도로 확인했다. 아래 `07b307b` CI7의 15분 실측과 최신 HEAD의 CI 결과를 혼합하지 않는다. |
| Production | `dpl_5dG4bv3JSUeKUuNwB6GJGoi9HKWo`, 2026-11-29 **21:23:59.198 KST READY**. [고유 배포 URL](https://wiki-mtkaco974-yu-hshs-projects.vercel.app/). Git source는 위 실제 main SHA다. |
| 운영 alias | `wiki-dusky-one.vercel.app`, `wiki-yu-hshs-projects.vercel.app`, `wiki-git-main-yu-hshs-projects.vercel.app` 세 alias 모두 새 배포 연결을 확인했다. |
| 운영 브라우저 확인 | 2026-11-29 **21:29:37.450 KST**, Chrome 홈 → PLAY → `/play` 새로고침 통과. 콘솔 오류·경고 0건, 문서 너비 = viewport 너비 = 1900px, 로드 번들 `/assets/index-CqgbMCKB.js`. |
| 실행 범위와 한계 | 운영 DB·Edge·환경 설정 쓰기 0건. 운영 경기 생성·플레이·XP 검증은 실행하지 않았다. 운영 최초 DB 지연 원인 및 패링+정정의 새 보급/버리기 정책은 미해결이다. |
| 이전 버전 복구 후보 | `dpl_EZfFVEe8Y9GqHXoeZwCMSknvdyeT` / `58705c8561caf0a7859651125f1ef235b2372271`. 복구는 실행하지 않았다. |

후속 문서 기록은 Git 자동 배포가 차단된 기존 검토 브랜치 `codex/wiki-race-playtest-followup-20261129`에만 보존하며 main을 추가 변경하지 않는다. 아래 준비 절차와 과거 검증 이력은 당시 판단 근거로 보존한다.

---

## 배포 전 준비 기록 (보존)

2026-11-29 KST. 이 문서는 **검토 및 실행 준비 기록**이다. 현재 승인은 검토 브랜치·격리 CI까지이며 main 병합, Production 배포, 운영 DB·Edge·환경 설정 변경은 실행하지 않는다. [PR #71](https://github.com/Yu-HsH/wiki/pull/71)의 후속 검증 결과를 아래 조건에 대조한 뒤, 정확한 배포 대상과 복구 대상을 제시한다. [AGENTS.md §1·§1.1](../../AGENTS.md)에 따라 main 반영은 사용자 노출을 포함한 건별 승인 대상이며, 이번 배포 승인 대상은 프런트만이다. 운영 DB·RPC·RLS·Edge·입장 정책·환경 변수 변경은 포함하지 않는다.

## 1. 판단과 소스 기준

**프런트 단독 변경의 격리 사전 검증을 통과했다.** 기존 75개 migration/RPC를 사용하는 형태이며 신규 서버 배포를 요구하지 않는다. CI7에서 기본 종합 회귀, 프런트·UI, 별도 public RPC/75→76 리허설과 **baseline/presence-review × 3/8인 실제 15분 네 조합**이 모두 통과했다. 아래 actual JSON과 독립 DB 검토로 범위를 확인했다. 프런트 배포 승인 검토에 제시할 근거가 마련됐으며, main 반영·Production 배포는 아직 실행하지 않았다. 운영 장애의 최초 원인 해결, 운영 SQL 후보 적용 승인, hosted WSS·폰트·OS 백그라운드 전체 재현을 뜻하지 않는다.

| 구분 | 정확한 기준과 의미 |
| --- | --- |
| 운영 기준 | `58705c8561caf0a7859651125f1ef235b2372271` (PR #70). 2026-11-29 20:41:06 KST 읽기 전용 재조회에서 원격 main과 READY Production이 이 SHA였다. 프로젝트 `wiki` / `prj_bmRdtuQ8meNKkKiYNJjqnGYg8eQS`, 배포 `dpl_EZfFVEe8Y9GqHXoeZwCMSknvdyeT`, [고유 URL](https://wiki-3ht8hoak0-yu-hshs-projects.vercel.app/). 운영 도메인 `wiki-dusky-one.vercel.app`을 포함한 alias 3개가 연결됐다. 배포 직전 다시 확인한다. |
| 기존 CI 통과 소스 | `37c67219484d7ced423b3bf854a7a43a63c3e282`, tree `dd289bd6dd1441b9448bbb3e8dc72fd51b2f8889`. 5개 workflow 성공의 역사적 기준이다. |
| 이 독립 검토의 입력 | `3f42d768482b760071883f5d9b198477dcf589cc`, tree `17d59bbf1df2c5f8b4eaa59a39578f58ee2db351`. 위 CI 소스에서 결과 문서와 복구 하니스의 소스 계측만 바뀌었고 앱 코드는 동일하다. |
| 순수 75개 CI1 통과 소스 | PR head `4f010b342de136cd249520ff2dfd25d3ee7f4bde`, Actions checkout `c779f7fb21dfb1e95b55b9214ffc42537c8aac47`. 두 tree는 `56095062f2ba05277a2691aa7fe0b1db078cda94`로 동일하다. [baseline run 46248941449](https://github.com/Yu-HsH/wiki/actions/runs/46248941449) success. |
| 순수 75개 CI2 통과 소스 | PR head `e0c5fb63fc7fd999d9a1287ed7f06e9fad508c93`, Actions checkout `e30018f004c6021fb71981b1a172cb61ff3c93ff`, tree `f4cf1555dfe0bbb2a231e658e22e93a59808540c`. [baseline run 46249753987](https://github.com/Yu-HsH/wiki/actions/runs/46249753987) success. |
| 순수 75개 CI3 통과 소스 | PR head `0a3fe88cdbc8a2d45911c3d43563bcf5dd88521c`, Actions checkout `5dc78ad270bab3e9f0d84dbe856998e4da735ec3`, tree `3e41789cb7d951e1350391c2d6c481d5b8b1b2b1`. [baseline run 46250248271](https://github.com/Yu-HsH/wiki/actions/runs/46250248271) success. CI3 UI 및 public RPC 리허설도 같은 checkout/tree 기준이다. |
| 순수 75개 CI4 통과 소스 | PR head `d141927d28b9f5b3681304020d13b6c1e44550a1`, Actions checkout `c2a919ff7bb0f84f1c648bec6caf69bcfdb16297`, tree `1afd1cfecd65ecaa18a4683f3432e6253df7bbb2`. source와 checkout의 tree가 동일하다. [baseline run 46251661784](https://github.com/Yu-HsH/wiki/actions/runs/46251661784) success. CI4 UI 및 public RPC 리허설도 같은 checkout/tree 기준이다. |
| 순수 75개 CI5 통과 소스 | PR head `5f3743702e7436ebcef7bd310127e1075d811beb`, Actions checkout `00fcd6cd35565418eddde780062dc9bb0b7df41a`, 동일 tree `e1a434e97f3ca853f188e5b433de7c31ec8afc39`. [baseline run 46253875342](https://github.com/Yu-HsH/wiki/actions/runs/46253875342) success. |
| CI6 검증 소스 | PR head `f9eb92f7d70bf9c9ea4c7fde49ffb33ad788949d`, Actions checkout `e6ab016bd80af8eb2cd1d551164a975b8d6841d5`, 동일 tree `a7dff24aa0b5b33e8184bbea654382b7e0769c55`. [baseline run 46255185656](https://github.com/Yu-HsH/wiki/actions/runs/46255185656) success. UI·public·지속 검사도 같은 checkout/tree를 기록했다. |
| 최신 CI7 실행 소스 | PR head `07b307b8e1392281c40a90455eae69731614cff1`, Actions checkout `83c76f664c52d9bc185c6f6b973c28fbd2b4f6ed`, 동일 tree `7b6c998b392bbe2917194c6d8729c6dc4125e54a`. [baseline run 46257226792](https://github.com/Yu-HsH/wiki/actions/runs/46257226792), UI 4개 workflow, public 리허설과 지속 검사 네 조합이 success다. source/checkout tree 일치를 Git API 및 actual JSON으로 확인했다. |
| 검증 이후 문서 HEAD | 최종 결과를 기록하는 문서 전용 커밋은 위 CI7 실행 소스와 구분한다. 문서 커밋 자체에서 같은 runtime 검사를 새로 실행했다고 표시하지 않는다. 앱·하니스·빌드 설정이 추가 변경되지 않았다면 runtime 근거는 `07b307b8`에 유지하고, 최종 문서 HEAD 및 실제 main 반영 SHA는 별도 기록한다. |
| 최종 배포 후보 | CI1 이후 CI7까지 변경은 하니스·서버 후보 설명·검증 문서이며 앱 코드는 동일하다. CI7 실행 근거는 위 source/checkout/tree다. 결과 문서만 반영하는 후속 HEAD와 실제 main 반영 SHA는 구분해 고정한다. 배포 전 최종 후보에서 앱·하니스·빌드 설정이 CI7 뒤 추가 변경되지 않았는지 대조한다. |
| main 반영 후 | 실제 merge/squash SHA와 그 tree를 기록한다. PR head·Actions의 임시 merge SHA·실제 main SHA는 서로 다를 수 있다. Vercel의 Git source가 실제 main SHA인지 별도로 확인한다. |

## 2. 기존 서버와의 호환성 검토

`58705c8..3f42d76`의 Git diff를 기준으로 확인했다. `supabase/migrations` 75개, `supabase/functions`, `package.json`, `package-lock.json`, `supabaseClient.js`, `services/duelV4Service.js`는 변경이 없다.

통합 담당의 **2026-11-29 18:35:12 KST 운영 읽기 전용 조회**에서 프로젝트 `ctdpyrmitljgrcgfvndn`은 migration 75개, presence helper 없음, PostgreSQL 17.6이었다. 기존 두 reader의 소유자 `ink_product_owner`와 ACL도 기존 상태였다. 경기 RPC를 호출하지 않고 이력·함수 메타데이터만 확인했다. 아래 **grant/legacy 두 함수의 exact SHA-256은 최신 CI7 public RPC 리허설의 75개 기준 적용 전 함수와 각각 일치**했다. 줄바꿈을 정규화한 별도 값으로 일치를 대신하지 않았으며, 운영 적용 창에서는 다시 확인한다.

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

새 환경 변수나 값 변경은 필요하지 않다. **현재 Production의 비밀이 아닌 기능 플래그와 빌드 명령을 보존한다.** 독립 소스 검토 뒤 통합 담당이 2026-11-29 KST에 Vercel `get_project`·`get_deployment`와 `decrypt:false` 환경 목록을 읽기 전용 재조회했다. 아래 현재 값은 그 프로젝트 설정 관찰이다. 과거 READY 번들에 인라인된 실제 값까지 입증한 것은 아니다. 키·토큰은 조회하지 않았다. 암호화된 `VITE_SUPABASE_URL`의 실제 연결 대상은 응답으로 확정하지 못했으므로 별도로 미확정이다. 20:41:06 KST 조회에서 기존 READY 배포의 빌드 로그로 공개 App/index chunk 경로를 확인했지만 번들 내용을 회수하지 못해 현재 origin 바인딩을 입증하지 못했다. 이를 배포 URL의 HTTP 404로 판정하지 않는다.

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
2. **순수 75개 기준과 지속 플레이 구분.** CI1~CI7 기본 S5 workflow에서 presence 후보 적용 없이 75개 migration, pgTAP, 실제 v4/S5 완주·재경기를 확인했다. CI7 별도 15분 검사는 baseline/presence-review × 3/8인 네 조합 모두 성공했다. 아래 실제 시간·이동·아이템·오류/복구와 독립 DB 검토를 보존한다. CI6 review 3인 실패와 CI7에서 사용되지 않은 우회 분기의 한계도 남긴다. review-SQL 성공을 baseline 성공으로 대신하지 않는다.
3. **검증 증거 연결.** 아래 CI7의 Node 963/963·build, Chromium 키온/힌트/로비 9화면과 fixture 패링 9회, 별도 실제 모바일 패링을 연결한다. 검색·링크·시작 DOM 11/11은 앱 코드가 동일한 앞선 SHA의 기록을 재사용하며 이번 자동 workflow에서 새로 실행된 검사로 표시하지 않는다. 고정 문서의 4분 응답 오류 복구와 15분 지속 플레이·운영 DB 원인 재현도 구분한다. [PR CI 기록](../qa/WIKI-RACE-PR71-CI-2026-11-29.md)
4. **현재 운영 기준 재확인.** 연결된 Vercel 팀/프로젝트 `wiki`, 연결 저장소 `Yu-HsH/wiki`, Production branch `main`, 활성 alias와 READY deployment ID·Git SHA·빌드 시각을 기록한다. 실제 Production 플래그와 기존 Supabase 연결 대상도 값 노출 없이 대조한다. `58705c8` 이후 운영 기준이 바뀌었으면 최신 기준에 대한 호환성을 다시 검토한다.
5. **복구 대상 고정.** 현재 확보한 후보는 `dpl_EZfFVEe8Y9GqHXoeZwCMSknvdyeT` / `58705c8`이다. 배포 직전에도 같은 READY Production이 정상 서비스를 제공하는지, 이력·RPC·빌드 설정과 호환되는지 다시 확인한다. 단순히 과거 문서의 deployment ID를 복사하지 않는다.
6. **검토 브랜치 Preview 차단 유지.** [vercel.json](../../vercel.json)의 `codex/wiki-race-playtest-followup-20261129: false`를 유지한다. 2026-11-29 20:41:06 KST 재조회에서 review head `07b307b8`의 해당 브랜치 배포는 0건이었고, 새로운 검토 push 뒤에도 확인한다. 이 설정은 해당 Git branch의 자동 배포 차단이다. 기존 Preview 삭제나 수동/CLI 배포 금지를 대신하지 않으므로 검토를 위해 별도 Vercel 배포를 만들지 않는다. 지정하지 않은 branch는 기본 배포 대상이므로, `main` 병합은 실제 Production 노출 단계다. [Vercel Git 설정](https://vercel.com/docs/project-configuration/git-configuration)

### 순수 75개 종합 검사 실제 결과

CI1~CI7 일곱 실행의 초기 migration 적용 로그는 각각 **75개**이며 presence SQL apply·verify·helper 경합 단계는 모두 실제 **`skipped`**다. 각각 pgTAP **41파일·1,728검사**, 일반 1:1·3인 완주/재경기, v4 실제 공격·모바일 패링·완주·F5·재경기, S5 3·4·8인 완주·순위/XP·F5·재경기를 통과했다. 실행 명령은 인자 없는 기본 `verify-s5-duel-v4-browser-ci.mjs`이며 15분 sustained 모드가 아니다. 로컬 계정·문서·입장 fixture를 사용했고 운영 DB는 사용하지 않았다. 최신 CI7의 산출물 업로드와 Docker 정리까지 success다.

| 실행 / job | 실제 hold | 503/PGRST003 주입 | 오류 해제 후 복구 | 산출물 |
| --- | ---: | --- | ---: | --- |
| [CI1 46248941449](https://github.com/Yu-HsH/wiki/actions/runs/46248941449) / `141302458248` | 240.514초 | 45.002~60.002초, 4회 | 4.023초 | [15305620632](https://github.com/Yu-HsH/wiki/actions/runs/46248941449/artifacts/15305620632) |
| [CI2 46249753987](https://github.com/Yu-HsH/wiki/actions/runs/46249753987) / `141305061833` | 240.525초 | 45.001~60.002초, 4회 | 4.022초 | [15305597966](https://github.com/Yu-HsH/wiki/actions/runs/46249753987/artifacts/15305597966) |
| [CI3 46250248271](https://github.com/Yu-HsH/wiki/actions/runs/46250248271) / `141306612727` | 240.522초 | 45.001~60.001초, 4회 | 5.532초 | [15305494388](https://github.com/Yu-HsH/wiki/actions/runs/46250248271/artifacts/15305494388) |
| [CI4 46251661784](https://github.com/Yu-HsH/wiki/actions/runs/46251661784) / `141311023871` | 240.518초 | 45.000~60.001초, 4회 | 4.528초 | [15306347786](https://github.com/Yu-HsH/wiki/actions/runs/46251661784/artifacts/15306347786) |
| [CI5 46253875342](https://github.com/Yu-HsH/wiki/actions/runs/46253875342) / `141317995434` | 240.532초 | 45.001~60.002초, 4회 | 3.525초 | [15307074030](https://github.com/Yu-HsH/wiki/actions/runs/46253875342/artifacts/15307074030) |
| [CI6 46255185656](https://github.com/Yu-HsH/wiki/actions/runs/46255185656) / `141322083621` | 240.519초 | 45.000~60.000초, 4회 | 4.026초 | [15307368659](https://github.com/Yu-HsH/wiki/actions/runs/46255185656/artifacts/15307368659) |
| [CI7 46257226792](https://github.com/Yu-HsH/wiki/actions/runs/46257226792) / `141328510436` | 240.516초 | 45.000~60.000초, 4회 | 3.523초 | [15309530083](https://github.com/Yu-HsH/wiki/actions/runs/46257226792/artifacts/15309530083) |

모두 세 참가자의 문서 missing/changed **0**, 최대 동시 STATE **각 1**, invalidScopes **0**, 복구 후 보급 round **3~10**, 실제 목표 클릭 **각 1회**, 완주·재경기 true다. CI1~CI4 및 CI6에서는 hold 뒤 종료 구간의 player 3 STATE 한 건이 HTTP 200 후 requestfailed/unreadable로 기록됐고, CI5에서는 player 1·3에 각 한 건이 기록됐다. CI6의 해당 요청은 242.236~242.629초로 240.519초 active hold 이후다. CI7은 player 3의 242.270~242.721초 STATE 요청 한 건이 HTTP status `null` 상태로 실패했고 unreadableResponses는 0이다. 역시 240.516초 active hold 이후이며, CI6의 HTTP 200/unreadable 1과 구분한다. 따라서 전체 수명을 통틀어 요청 오류가 0이었다고 표시하지 않는다. 고정 문서를 유지한 응답 오류 복구 검사이며 실제 DB 경합·15분 연속 이동/아이템 사용·운영 WSS 장애 재현을 입증하지 않는다.

아티팩트 이름은 `s5-v4-isolated-docker-browser-evidence`, JSON 경로는 `s5-v4-browser/s5-3-live-recovery.json`이다. 각 JSON의 checkout/tree는 위 소스 표와 일치하고 `trackedChanges: []`다. `uncommitted: true`는 검사 중 생성한 untracked 캡처를 뜻한다. 다운로드한 ZIP의 SHA-256도 GitHub 메타데이터와 일치했다.

| ZIP | SHA-256 |
| --- | --- |
| CI1 | `c9a52053727d622c4a32b25dab607fdc4225de6e2f304ec836d290731854d769` |
| CI2 | `41ff2750a00df7463ed1e8c0584a18e7c912348901702f1e6174c429d85cb021` |
| CI3 | `08b2b357eb85e597968cf27d7ecffee7ef387d4c4e87872bdaa2f1e628190663` |
| CI4 | `d3acc7b212ee31fe8ecaf261104bbaf6d04454ac8f377bb53fdbb81288cb0e6a` |
| CI5 | `bd6c218cf9fc88c33966de60e502fd733add3be1b7a0f96a86cb7b0f1272f9ea` |
| CI6 | `1e90b98ac2abf115fde5639056e49f5ada4c4afacf5dafc595c28e7a27df19b9` |
| CI7 | `d8c8ff86c2c2af8f4713d85482cead9d54048be83a60ba20d13f38d222593a93` |

### CI5~CI7 프런트·UI 자동 검사

아래 CI5·CI6·CI7 run은 모두 위 표의 각 source/checkout/tree 기준 success다. CI1~CI4에서도 같은 범위가 통과했다. 앱과 UI 하니스가 동일하므로 자동 실행 결과를 확인했으며 추가 수동 UI 재시험은 수행하지 않았다.

| 범위 | CI5 run | CI6 run | CI7 run | 실제 확인 내용 |
| --- | --- | --- | --- | --- |
| Frontend | [46253875355](https://github.com/Yu-HsH/wiki/actions/runs/46253875355) | [46255185648](https://github.com/Yu-HsH/wiki/actions/runs/46255185648) | [46257226856](https://github.com/Yu-HsH/wiki/actions/runs/46257226856) | Node 963/963, Production build |
| Goal | [46253875369](https://github.com/Yu-HsH/wiki/actions/runs/46253875369) | [46255185646](https://github.com/Yu-HsH/wiki/actions/runs/46255185646) | [46257226820](https://github.com/Yu-HsH/wiki/actions/runs/46257226820) | 실제 Chromium 390px 목표 설명 초기 열림·접기·문서 링크 callback |
| Kion | [46253875388](https://github.com/Yu-HsH/wiki/actions/runs/46253875388) | [46255185660](https://github.com/Yu-HsH/wiki/actions/runs/46255185660) | [46257226826](https://github.com/Yu-HsH/wiki/actions/runs/46257226826) | 이미지 URL 10/10, picker 4개 viewport, 아이템 로비/경기 9화면·패링 실클릭 9회·가로 넘침 없음 |
| Integrated | [46253875353](https://github.com/Yu-HsH/wiki/actions/runs/46253875353) | [46255185721](https://github.com/Yu-HsH/wiki/actions/runs/46255185721) | [46257226791](https://github.com/Yu-HsH/wiki/actions/runs/46257226791) | 로비 6개·경기 4개 viewport, 키온 회귀 20/20, 전체 963/963, 기본 OFF 및 키온 ON build |

CI5 [item fixture artifact 15307137181](https://github.com/Yu-HsH/wiki/actions/runs/46253875388/artifacts/15307137181)의 다운로드 ZIP SHA-256은 `caeabefc198b6af5d6ab3fcfafaf3c2966ffab32d84482b0af011d6036102ec4`로 확인했다. CI6 [artifact 15306889349](https://github.com/Yu-HsH/wiki/actions/runs/46255185660/artifacts/15306889349)의 GitHub 게시 digest는 `2aa7972623735a68ca3c6d73e6f840dfb20bda1a4226fb9a6ceae365b4cdf8a2`, CI7 [artifact 15309030447](https://github.com/Yu-HsH/wiki/actions/runs/46257226826/artifacts/15309030447)은 `3c53b132c0907ea80fd84d385c06bfd36d29e87fa77fa443c5c855f82cdfa969`다. CI6·CI7 JSON은 완료 job 로그에서 읽었고 CI5·CI4 결과와 완전히 동일하여 ZIP/이미지를 다시 내려받지 않았다. 게시 digest 확인과 다운로드 해시 검증을 구분한다.

### 별도 public RPC·75→76 리허설

CI5 [job 141317995800](https://github.com/Yu-HsH/wiki/actions/runs/46253875361/job/141317995800), CI6 [job 141322084155](https://github.com/Yu-HsH/wiki/actions/runs/46255185701/job/141322084155), CI7 [job 141328510536](https://github.com/Yu-HsH/wiki/actions/runs/46257226827/job/141328510536)이 각각 해당 source/checkout/tree에서 success다. CI3·CI4의 동일 범위 성공에 이어 재확인한 결과이며, 확장 workflow 전체의 성공을 뜻하지 않는다.

최신 CI7 [public 검증 기록](../../server-proposals/s5-presence-contention-20261129/ci7-validation.json)은 적용 전 75개 기준 grant/legacy 두 함수 exact SHA가 운영 읽기 관찰과 각각 일치함을 기록했다. 실제 계정 3개·경기 방 1개·커밋된 이동/receipt가 있는 격리 DB에서 CLI **75→76**과 **83개 테이블의 행 수·내용 지문 보존**을 확인했다. 기존 public wrapper·legacy 함수·소유자/권한·RLS/policy를 보존했고, public RPC 잠금 대기/후보 조회·동일 요청 재시도·공급/진행 일관성이 통과했다. 후보 STATE는 presence 잠금 유지 중 **29.149ms**, action 잠금 유지 중 **20.582ms**에 응답했다. 격리 fixture의 관찰값이며 운영 성능 보장이 아니다.

복구 리허설은 트랜잭션 안에서 캡처한 원본 함수·보안 설정과 데이터 보존을 확인한 뒤 **ROLLBACK하여 후보 함수와 76개 이력을 유지**했다. 운영 DB를 75개로 되돌린 실행이 아니다. blocker 종료·임시 소유자 역할 해제·루트 75개 파일 불변과 Docker 정리도 확인했다. 공급 기한을 앞당긴 합성 fixture 검사이므로 자연 시간 지속 플레이나 운영 최초 지연 원인 재현을 대신하지 않는다. 이 결과가 프런트 배포에 운영 SQL 적용을 자동 포함하지 않는다.

| 실행 | artifact | 다운로드 ZIP SHA-256 |
| --- | --- | --- |
| CI5 | [15307211306](https://github.com/Yu-HsH/wiki/actions/runs/46253875361/artifacts/15307211306) | `7d14803ba6b94d9475c43c08a163c59b99beb17e44d2e6990384922f41a53c5e` |
| CI6 | [15307467319](https://github.com/Yu-HsH/wiki/actions/runs/46255185701/artifacts/15307467319) | `f540df1b6b24b3a438fdebb2a880344e264461c88c449bddf9376a2431acc7f8` |
| CI7 | [15308670724](https://github.com/Yu-HsH/wiki/actions/runs/46257226827/artifacts/15308670724) | `63607d19fd1ae29bae2e5c69c204f8fadf35295fc42b9d27658ccec13dcc24a5` |

### CI7 실제 15분 지속 플레이: 네 조합 통과

[확장 run 46257226827](https://github.com/Yu-HsH/wiki/actions/runs/46257226827)의 public job과 sustained 네 job이 모두 success다. 지속 검사는 source `07b307b8` / checkout `83c76f6` / tree `7b6c998`의 각 actual JSON에서 `outcome: passed`, `itemUseObserved: true`, `finishAndRematch: true`를 확인했다. 전체 근거는 [CI7 최종 검증 JSON](../qa/WIKI-RACE-PR71-CI7-VALIDATION-2026-11-29.json)에 보존한다. 문서 전용 후속 HEAD를 실제 실행 SHA로 바꾸어 쓰지 않는다.

| DB 조건·인원 | 결과·실제 본 검사 시간 | 실제 링크 이동 합계 | 자연 grant / 전체 소비 grant | 산출물 |
| --- | --- | ---: | ---: | --- |
| baseline 75 · 3인 | PASS · 900.261초 | 329 | 22 / 16 | [artifact 15308563943](https://github.com/Yu-HsH/wiki/actions/runs/46257226827/artifacts/15308563943) |
| baseline 75 · 8인 | PASS · 900.613초 | 881 | 35 / 20 | [artifact 15309282417](https://github.com/Yu-HsH/wiki/actions/runs/46257226827/artifacts/15309282417) |
| presence-review · 3인 | PASS · 900.290초 | 329 | 11 / 5 | [artifact 15308858428](https://github.com/Yu-HsH/wiki/actions/runs/46257226827/artifacts/15308858428) |
| presence-review · 8인 | PASS · 900.316초 | 877 | 44 / 31 | [artifact 15308892294](https://github.com/Yu-HsH/wiki/actions/runs/46257226827/artifacts/15308892294) |

22개 참가자 세션이 각각 15개 분 구간 모두에서 실제 문서 이동을 수행했다. 각 조합에서 자연 보급과 아이템 소비를 관측했지만, 모든 참가자가 아이템을 소비한 것은 아니다. `naturalGrants`는 source_round가 있는 지급, `consumedGrants`는 보상·탈취 등을 포함한 전체 소비이므로 두 수의 차이를 보유 슬롯 수로 해석하지 않는다. 표의 `finalServer` 계측은 목표 클릭 전이며, 뒤이은 실제 목표 이동·완주 결과/순위/XP·F5·재경기와 기존 결과 불변은 별도 완주 검사가 통과한 결과다.

| 조합 | STATE 503 주입 / 해제 후 복구 | WS 차단 해제 후 복구 | native freeze / 복귀 후 복구 |
| --- | --- | ---: | ---: |
| baseline 3인 | 4회 / 2.255초 | 8.008초 | 12007.7ms / 251ms |
| baseline 8인 | 5회 / 6.301초 | 8.015초 | 12035.3ms / 506ms |
| presence-review 3인 | 4회 / 2.003초 | 8.011초 | 12007.5ms / 502ms |
| presence-review 8인 | 5회 / 3.504초 | 7.769초 | 12057.2ms / 255ms |

모두 HTTP 오류·native 복귀 뒤 실제 후속 이동, WS 차단 중 STATE fallback과 이동, 재연결 후 참가자 간 키온 전달을 확인했다. native hidden/freeze/resume 이벤트는 trusted, freeze 중 timer tick은 0, 동일 문서·loader를 유지했고 본부하 완료 전 main-frame navigation은 없었다. 사전 12초 native 검사는 본 15분 시간에서 제외했다. timeout은 네 조합 모두 0이다. 이는 격리 Chromium의 CDP lifecycle과 loopback `ws` 조건으로, 운영 `wss`나 OS 백그라운드 제한 전체의 재현은 아니다.

독립 DB 검토는 총 **64개 기록 스냅샷**에서 환경 variant·함수 지문·참가자 진행과 문서 일치, 중복 product/engine 요청·이동 step 0, 진행 역행 없음과 각 참가자의 클라이언트 MOVED/서버 이동 수 일치를 확인했다. 관측된 동시 STATE·room 조회는 참가자별 최대 각 1, invalid scope·상충 receipt는 0이었다. 이 집계 검사는 모든 grant/FK의 원시 행을 보존한 전수 검사가 아니며, 별도 public 리허설의 통제된 공급/receipt 검증과 구분한다.

**전체 오류 0인 실행은 아니다.** 본 15분에서 주입한 503 외 STATE HTTP 오류는 없었지만 document `22023`은 baseline 3인 1건·8인 25건이었다. 각각 12ms 및 18~113ms 뒤 document 200과 후속 MOVED를 확인했다. baseline 8인에는 본게임 문서 요청 취소 1건도 있었고, 종료 구간의 일부 STATE 요청 취소를 별도로 보존했다. baseline 8인의 STATE `P0001` 한 건은 **900.613초의 15분 부하 종료 후, 904.051~904.113초 목표 완주 전환 중** 발생했다. 전체 방의 finished 상태는 그 뒤 907.044초 응답에서 관측됐다. 같은 이전 scope의 후속 정상 STATE는 없었으며, finished-room·재경기 성공은 별도 증거다. 원시 DB 예외 메시지가 없어 정확한 원인을 확정하지 않는다.

네 조합의 `startDetourMoves`와 실제 시작 문서 우회 선택은 모두 **0**이었다. 새 하니스 분기는 정적 검토만 통과했고 이번 실행에서 실제 사용은 관측하지 못했다. CI6의 함정 경로 실패가 같은 조건으로 재현·해결됐다고 주장하지 않는다. 자연 아이템 추첨이 조합마다 다르므로 이 수치를 SQL 후보의 인과적 성능 개선 비교로 사용하지 않는다. 같은 우연한 분기를 얻기 위한 추가 무작위 재실행은 하지 않았다.

| sustained ZIP | 독립 검토에서 provider digest와 대조한 SHA-256 |
| --- | --- |
| baseline 3인 · 15308563943 | `44736c98ac3ce2dd554dd3634afac21f585bf98db4491b0eb96390f8aa7a2f2a` |
| baseline 8인 · 15309282417 | `dfd503d414c5c3cba7130f9f06b9599849b2df23e761f0afd284867c37e4a94d` |
| presence-review 3인 · 15308858428 | `11fdc96b2b66cf90e02501da0bd50a028857d0a3e4193729a12d4211d50646ed` |
| presence-review 8인 · 15308892294 | `6c9d5dac730eb99da7d1398dff5a495b8cf93713153dfd2e4c185f76e64c0284` |

### CI6 실제 15분 지속 플레이: 이전 실행 기록

[확장 run 46255185701](https://github.com/Yu-HsH/wiki/actions/runs/46255185701)은 **세 조합 성공·한 조합 실패**다. 아래 수치는 각 actual JSON 기준이며 모두 checkout `e6ab016` / tree `a7dff24`와 tracked 변경 없음으로 기록됐다. 사전 검사는 본 15분 시간에 포함하지 않았다.

| DB 조건·인원 | 결과·실제 본 검사 시간 | 실제 링크 이동 합계 | 최종 소비 grant | 매분 이동·아이템·완주 |
| --- | --- | ---: | ---: | --- |
| baseline 75 · 3인 | PASS · 900.155초 | 327 | 15 | 전원 15개 분 구간 이동, itemUseObserved·finishAndRematch true |
| baseline 75 · 8인 | PASS · 900.757초 | 875 | 52 | 전원 15개 분 구간 이동, itemUseObserved·finishAndRematch true |
| presence-review · 8인 | PASS · 900.254초 | 876 | 27 | 전원 15개 분 구간 이동, itemUseObserved·finishAndRematch true |
| presence-review · 3인 | FAIL · 267.578초에서 중단 | 67 | 최종 집계 미도달 | NO_REAL_MOVE_AFTER_STATE_RECOVERY, 완주 미도달 |

성공한 세 조합은 실제 STATE 응답 오류 주입 후 자동 복구·후속 이동, loopback WebSocket 연결 차단 중 STATE fallback과 이동, 연결 복구 후 참가자 간 키온 전달, 본게임 12초 native hidden/freeze/resume 뒤 동일 문서·자동 복구·후속 이동 및 실제 완주/재경기를 확인했다. native 이벤트는 trusted이며 freeze 중 timer tick은 0, 완료 전 main-frame navigation도 없었다. 이는 격리 Chromium/로컬 ws 조건이며 운영 wss·OS 백그라운드 상태 전체를 재현했다는 의미가 아니다. Review 8인 [artifact 15307994580](https://github.com/Yu-HsH/wiki/actions/runs/46255185701/artifacts/15307994580)의 ZIP SHA-256은 `18b2507c7ea195cf6417c803d6818a889ada791ac697f57aa1e8922d56cc0ce3`다.

성공한 조합도 전체 오류 0을 뜻하지 않는다. baseline 3/8인 본게임에서 document `22023` 응답이 합계 8건 있었으나 18~60ms 뒤 document 200과 후속 실제 이동을 확인했다. baseline 8인의 STATE `P0001` 한 건은 900.757초 본부하 완료 뒤 905.645초 완주 단계에서 발생했고 원인은 추가 검토 중이다. 이 종료 경계 오류를 본게임 15분 실패로 옮겨 적거나 성공 기록에서 삭제하지 않는다.

실패한 review 3인은 앱 부팅과 실제 경기 12초 native 사전 검사를 통과했다. 26.546초 TRAP_STOPPED 이후 하니스가 두 순환 문서만 선택해 봉인된 출구에 머물렀고, 200초 HTTP 장애 후 222.125초에 STATE·문서는 정상 복구됐지만 후속 실제 이동이 없었다. **연결 복구 실패로 단정하지 않으며, 이 조합을 통과로 바꾸어 표시하지 않는다.** CI7은 기존 루프를 우선하되 서버 목표를 제외한 실제 시작 후보의 활성 DOM 링크로 우회하도록 하니스만 보정한다. 봉인 해제·RPC/SQL 이동 우회는 추가하지 않고 15분·매분 이동·오류 후 이동·완주 단언을 유지한다. 후속 CI7의 네 조합은 위와 같이 통과했으나 이 우회 분기 자체의 실제 사용은 관측하지 못했다.

이전 실패도 구분한다. CI2는 실제 freeze 미관측, CI4는 약 613~615초의 navigation/probe 소실, CI5는 room 생성 전 빈 화면으로 본 15분에 도달하지 못했다. CI6는 같은 candidate mode의 build+loopback preview, 실제 경기 사전 검사, exact 외부 폰트 CSS 2개를 로컬 빈 CSS로 제공하는 fixture로 부팅·native 경로를 통과했다. 외부 HTTPS/폰트 네트워크는 계속 차단하므로 hosted 폰트의 정상 로드·최종 글꼴 배치를 검증하지 않았다. 외부 CSS 차단이 CI5 빈 화면을 일으킨 경로는 코드상 근거가 있으나 당시 pageerror가 없어 현장에서 직접 확정한 원인은 아니다. [확장 검증 기록](../qa/WIKI-RACE-PR71-EXPANDED-VALIDATION-2026-11-29.md)

역사적 `37c6721` 실DB 성공은 **75 migrations + 당시 review SQL**이었다. 위 CI1~CI7 기본 종합 검사는 **75개만 적용한 별도 성공**이다. 순수 75 환경·후보 적용 환경·지속 검사의 수치와 판정을 섞지 않는다. 현재 패링+정정 슬롯 조합/버리기 정책은 미해결이며, 프런트 배포가 이 정책이나 운영 장애의 최초 DB 지연을 해결한다고 안내하지 않는다.

## 5. 승인된 배포 창에서 실행할 절차

앞 절의 확인 결과와 **최종 main 반영 대상·복구 deployment**가 확정되면 AGENTS.md §1.1의 건별 사용자 노출 승인을 받은 프런트 변경 범위에서 진행한다. DB·Edge·환경 변경 승인은 별도이며 포함하지 않는다. 이 문서 작성 단계에서는 main 반영·Production 배포를 실행하지 않는다.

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
