# PR #71 운영 배포 기록 — 2026-11-29

**결과: 프런트엔드 운영 배포 완료, Production `READY`, 운영 홈·PLAY·직접 새로고침 확인 완료.** 사용자의 “좋아. 운영에 배포하자.” 승인에 따라 PR #71을 main에 병합하고 기존 Git 연동 배포를 확인했다. 운영 DB·Edge Function·환경 변수는 변경하지 않았다.

- 운영: <https://wiki-dusky-one.vercel.app/>
- PR: <https://github.com/Yu-HsH/wiki/pull/71>
- [실측 JSON](PR71-PRODUCTION-RELEASE-2026-11-29.json) · [사전 배포·복구 계획](PR71-FRONTEND-RELEASE-PLAN-2026-11-29.md) · [이전 격리 검증 이력](../qa/WIKI-RACE-PR71-EXPANDED-VALIDATION-2026-11-29.md)

## 1. 승인 소스와 실제 배포

| 항목 | 확인값 |
| --- | --- |
| 승인된 PR HEAD | `5a3b1a2b718c6a9efe45fa98ffd129dd015d0f6b` |
| 해당 HEAD의 실제 Actions checkout | `e361f5a2c5d96ccab0fd9554ff4302ffb121a73f` |
| 실제 main merge commit | `2eb9be429ed267c3555c46bd0838aba84ba25858` |
| 세 소스의 공통 tree | `f4412f81415d20705d40acdd4e2466a1f0f4ddde` |
| Vercel 프로젝트 | `wiki` / `prj_bmRdtuQ8meNKkKiYNJjqnGYg8eQS` |
| 배포 ID | `dpl_5dG4bv3JSUeKUuNwB6GJGoi9HKWo` |
| 배포 URL | <https://wiki-mtkaco974-yu-hshs-projects.vercel.app> |
| 배포 대상·상태 | `production` / `READY` |
| 배포 Git source | `main` / `2eb9be429ed267c3555c46bd0838aba84ba25858` |
| 빌드 시작 | 2026-11-29 **21:23:51.247 KST** |
| READY | 2026-11-29 **21:23:59.198 KST** |
| alias 오류 | 없음 (`aliasError: null`) |

[산출물] PR을 Ready for review로 바꾼 뒤 승인 HEAD가 그대로임을 확인하고 `expected_head_sha`를 지정해 merge했다. 원격 main을 fetch하여 실제 merge commit의 tree가 승인 HEAD 및 CI checkout tree와 같음을 검증했다. 수동·CLI 배포는 추가하지 않았다. 위 시각은 Vercel의 `buildingAt`·`ready`에서 KST로 변환했다.

### 운영 도메인 연결

다음 세 alias를 각각 조회했고 모두 `dpl_5dG4bv3JSUeKUuNwB6GJGoi9HKWo`를 가리켰다.

| 도메인 | 결과 |
| --- | --- |
| `wiki-dusky-one.vercel.app` | 새 Production 연결 확인 |
| `wiki-yu-hshs-projects.vercel.app` | 새 Production 연결 확인 |
| `wiki-git-main-yu-hshs-projects.vercel.app` | 새 Production 연결 확인 |

## 2. 반영한 범위

로비 참가자별 키온 표시와 크기, 경기 중 고정 키온 위치, 그룹 로비의 참가자·검색/준비 영역 비율, 첫 문서 준비와 카운트다운 연결, 고정 검색·링크 도구 패널, 힌트 표시 및 저주 발신 성공 알림을 반영했다. 그룹 연결 복구에서는 중복 상태 조회와 실패 재시도 간격, 퇴장 시 요청 취소, receipt 복구 순서 및 복구 뒤 이동 잠금 처리를 개선했다. 구현별 근거와 이전 검증은 [변경·검증 보고서](../qa/WIKI-RACE-PLAYTEST-FOLLOWUP-2026-11-29.md)에 있다.

`supabase/migrations` 75개, `supabase/functions`, `package.json`, `package-lock.json`, `supabaseClient.js`, `services/duelV4Service.js`는 이전 운영 main `58705c8`과 동일하다. 기존 RPC 이름·인자 계약을 유지하며 presence SQL 후보는 앱의 신규 의존성이 아니다. 이번 배포에 서버 SQL·Edge·환경 변경은 포함하지 않았다.

## 3. 배포 직전 최신 HEAD 검증

**아래 수치는 2026-11-29 승인 HEAD `5a3b1a2`에서 실행된 자동 CI의 결과다.** 실제 checkout은 `e361f5a2`, tree는 `f4412f8`이다. 이전 CI7(`07b307b`) 수치와 별도로 기록한다. 여섯 workflow 및 그 안의 모든 job이 최종 `success`였다.

| 검사 | 실행 | 결과 |
| --- | --- | --- |
| Node·Vite | [46259315359](https://github.com/Yu-HsH/wiki/actions/runs/46259315359) | 963/963 통과, 실패 0, build 성공 |
| 목표 설명 UI | [46259315343](https://github.com/Yu-HsH/wiki/actions/runs/46259315343) | success |
| 키온 통합·실제 카드·클릭 보호 | [46259315309](https://github.com/Yu-HsH/wiki/actions/runs/46259315309) | 두 job success |
| 키온 반응형 | [46259315306](https://github.com/Yu-HsH/wiki/actions/runs/46259315306) | success |
| 기존 75개 DB 종합 | [46259315329](https://github.com/Yu-HsH/wiki/actions/runs/46259315329) | pgTAP 41파일/1,728검사, 일반·v4·S5 회귀 success |
| 15분 지속 플레이·SQL 격리 리허설 | [46259315324](https://github.com/Yu-HsH/wiki/actions/runs/46259315324) | 15분 네 조합과 별도 public RPC 리허설 success |

기존 75개 DB 종합에서는 presence 후보의 apply·verify·경합 세 단계를 실제로 건너뛰었다. v4 공격·모바일 패링·완주·F5·재경기와 S5 3·4·8인 완주·XP·F5·재경기를 확인했다. UI fixture 9화면 역시 최신 HEAD job 로그에서 확인했다. 최신 실행의 원본 artifact ID·ZIP/JSON SHA-256·job 단계는 실측 JSON에 보존했다.

### 실제 15분 네 조합

| DB 조건 | 인원 | 실제 실행 | 정상 이동 | 자연 보급 / 소비 |
| --- | ---: | ---: | ---: | ---: |
| 기존 75개 | 3 | 900.354초 | 328회 | 17 / 11 |
| 기존 75개 | 8 | 900.248초 | 875회 | 64 / 49 |
| presence 후보 격리 적용 | 3 | 900.281초 | 329회 | 13 / 9 |
| presence 후보 격리 적용 | 8 | 900.519초 | 870회 | 70 / 54 |

합계 정상 이동 **2,402회**, 자연 아이템 소비 **123회**다. 네 조합 모두 모든 참가자의 매분 실제 이동, HTTP·WebSocket 장애 해제 후 복구, 실제 브라우저 freeze/resume, 최종 서버 정합성, 완주·재경기를 통과했다. 중복 요청·이동은 0, STATE/ROOM 동시 요청 최대치는 각각 1, 잘못된 scope는 0이었다. 검사 시작 시 tracked 변경과 untracked 경로 모두 0이었다.

최신 기존 DB 8인 실행에서 선호 링크가 비활성화됐을 때 출발 문서로 우회하는 실제 DOM 클릭·서버 `MOVED`를 **2회** 확인했고 이후 순환 문서로 복귀했다. 우회 목적지는 목표 문서가 아니었다. 이전 CI7의 “우회 분기 실제 미관측” 기록은 당시 결과로 남기고 이번 추가 관측으로 보완한다. 특정 효과 DB 행의 identity까지 입증한 것으로 확대하지 않는다.

기존 DB 3인·8인에서는 주입하지 않은 document `400/22023`이 각각 6·14회 관측됐다. 후보 조건 두 조합은 0회였으며 네 조합의 active 구간에서 주입하지 않은 STATE HTTP 오류는 없었다. 이전 CI7의 terminal `P0001`을 이번 최신 HEAD에서 다시 관측했다고 기록하지 않는다. 성공 판정이 이 오류 기록이나 최초 운영 DB 지연 원인의 미확정을 지우지는 않는다.

별도 public RPC 리허설은 데이터가 있는 75→76 적용, 83개 테이블 데이터·권한·legacy 보존, 잠금 중 STATE 응답, action/동일 요청 경합의 이동 1회·receipt 1개, 원본 함수·권한 복구 및 정리까지 통과했다. **이 SQL은 운영에 적용하지 않았다.**

## 4. 운영 DB·설정 확인

2026-11-29 **21:22:14.546268 KST**에 운영 프로젝트 `ctdpyrmitljgrcgfvndn`에서 metadata SELECT 1회와 migration 목록 조회 1회만 실행했다.

- PostgreSQL 17.6, migration 75개, 최신 `20261128075609` 확인.
- `touch_match_presence_v1` 없음 확인.
- grant/legacy reader 두 함수의 exact SHA-256, 소유자, owner-only ACL, invoker 및 빈 search path가 이전 운영 기준과 일치.
- 운영 경기 RPC·사용자 데이터 읽기·DDL·데이터 쓰기·Edge 배포·환경 변경·인증정보 읽기 0.

Production의 공개 기능 플래그는 아이템 진입 관련 세 값 `1`, 키온 room/race 두 값 `true`를 그대로 보존했다. 비밀값을 복호화하지 않았다. 이 읽기 전용 사전 확인은 실제 운영 경기 복구 검사를 대신하지 않는다.

## 5. 배포 후 운영 브라우저 확인

2026-11-29 **21:29:37.450 KST**, 연결된 Chrome의 새 탭에서 실제 운영 도메인을 확인했다.

| 확인 항목 | 관찰 결과 |
| --- | --- |
| 홈 화면 | 헤더·홈 본문 정상 렌더 |
| PLAY 이동 | 싱글·1:1·그룹 세 모드 카드와 버튼 렌더 |
| `/play` 직접 새로고침 | 정상 로딩, `document.readyState=complete` |
| 브라우저 console | 조회한 error/warn 없음 |
| 기본 화면 너비 | viewport 1,900px, document 1,900px — 가로 넘침 없음 |
| 실제 로드한 앱 script | `/assets/index-CqgbMCKB.js` |

기존 로그인 세션으로 화면만 확인했고 인증정보를 읽지 않았다. 홈 위키백과 노트의 알찬 글에는 콘텐츠 조회 fallback 문구가 관측됐다. 새 방·경기·아이템 action·완주·XP를 만들거나 검증하지 않았다. 반응형 경기 화면의 근거는 위 배포 전 격리 CI이며 이번 운영 화면 확인은 기본 viewport 범위다.

![운영 배포 후 PLAY 화면](assets/pr71-production-play-20261129.jpg)

## 6. 복구 대상과 후속 상태

배포 직전의 READY Production을 복구 후보로 고정했다.

| 항목 | 값 |
| --- | --- |
| 이전 deployment | `dpl_EZfFVEe8Y9GqHXoeZwCMSknvdyeT` |
| 이전 main | `58705c8561caf0a7859651125f1ef235b2372271` |
| 이전 배포 URL | <https://wiki-3ht8hoak0-yu-hshs-projects.vercel.app> |
| 실제 복구 실행 | 없음 |

운영 최초 DB 지연 원인의 확정과 서버 후보 적용은 후속 범위다. 패링+정정 조합의 새 보급·버리기·재추첨 정책도 이번 배포에서 바꾸지 않았다. 개선한 프런트의 연결 복구와 서버 최초 장애 원인의 해결을 같은 완료 판정으로 기록하지 않는다.

이 배포 기록과 CURRENT는 실제 main `2eb9be4`를 부모로 하는 문서 커밋에 보존한다. 기록은 기존 자동 배포 차단 검토 브랜치 `codex/wiki-race-playtest-followup-20261129`에 저장하며, 문서만을 위한 추가 main 반영이나 Production 재배포는 하지 않는다. `AGENTS.md`의 향후 운영 변경 승인 규칙은 그대로 유지한다.
