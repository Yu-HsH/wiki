# PR #74 보상·공개 프로필 프런트 운영 배포

- 기록일: **2026-11-30 (Asia/Seoul)**
- 최종 운영 확인: **2026-11-30 11:46:58 KST**
- 승인: 사용자 **“확인하고 검토,병합배포하자”**
- 판정: **최종 검토·main 병합·Production READY·운영 브라우저 확인 완료**
- [PR #74](https://github.com/Yu-HsH/wiki/pull/74) · [구조화된 배포 증거](PR74-PRODUCTION-RELEASE-2026-11-30.json)

## 1. 배포한 소스와 대상

보상 목표에서 획득 조건·미리보기·장착으로 이어지는 안내, 로비·랭킹의 장착 아이콘·프레임·칭호·배경 표시, 아이템 사용 안내를 배포했다. 사용자의 기존 보유·장착 기록과 서버의 장착 응답을 사용하며, 보상 지급 및 아이템 소비 규칙은 변경하지 않았다.

| 항목 | 확인값 |
|---|---|
| 검토·CI 소스 HEAD | `8a26e0cf9c51595254dd8f7adc39b2ac0e10b54e` |
| 실제 main 병합 커밋 | `7b94095ac7d8ae9e40e08bfd2e67efc7f178a39f` |
| PR 병합 시각 | 2026-11-30 **11:37:26 KST** |
| 두 커밋의 동일한 tree | `73eecfd66e801555396b3e95558296bed9546b92` |
| Vercel 프로젝트 | `wiki` / `prj_bmRdtuQ8meNKkKiYNJjqnGYg8eQS` |
| Vercel 팀 | `team_ibaAj9uLxTfdfrMcfxfrmOrf` |
| Production 배포 ID | `dpl_9ZJFUHg3LX2vGtEkeaF5LFoNVJmm` |
| 배포 생성 | 2026-11-30 **11:37:29.131 KST** |
| Production READY | 2026-11-30 **11:37:37.842 KST** |
| 고유 배포 URL | https://wiki-4e9jqxg3l-yu-hshs-projects.vercel.app/ |
| 운영 서비스 URL | https://wiki-dusky-one.vercel.app/ |

GitHub merge API로 PR을 병합했다. 검증 소스와 병합 커밋의 파일 트리가 같음을 확인했으며, Vercel Git source가 실제 main 병합 커밋을 가리키는 것을 확인했다. 아래 세 Production alias도 모두 새 배포를 가리킨다.

- `wiki-dusky-one.vercel.app`
- `wiki-yu-hshs-projects.vercel.app`
- `wiki-git-main-yu-hshs-projects.vercel.app`

## 2. 배포 전 검토와 CI

**검증 수치 기준: 2026-11-30, 소스 `8a26e0c`.** 해당 HEAD의 실행 대상 workflow **6개가 모두 success**였다. 별도 조건의 지속 플레이·마이그레이션 리허설은 skipped이며 통과 개수에 포함하지 않았다.

| GitHub Actions | 결과와 범위 |
|---|---|
| [Frontend PR checks](https://github.com/Yu-HsH/wiki/actions/runs/46338612649) | **977/977 테스트·production build 통과** |
| [Kion integrated release gate](https://github.com/Yu-HsH/wiki/actions/runs/46338612595) | 통합 검증 통과 |
| [Kion lobby PR-3 checks](https://github.com/Yu-HsH/wiki/actions/runs/46338612611) | 로비 검증 통과 |
| [Kion emotes responsive browser QA](https://github.com/Yu-HsH/wiki/actions/runs/46338612589) | 반응형 브라우저 검증 통과 |
| [S5 group and duel v4 isolated Docker gate](https://github.com/Yu-HsH/wiki/actions/runs/46338612651) | 기존 migration 기준 격리 DB의 **41파일·1,729 pgTAP 검사**, 실제 v4 먹물 공격·패링·완주/XP·F5·재경기, S5 3·4·8인 경기와 복구 검증 통과 |
| [Postrelease rematch target isolated verification](https://github.com/Yu-HsH/wiki/actions/runs/46338612780) | 별도 재경기 SQL 후보를 적용한 **폐기 가능한 테스트 DB**에서 목표 재선택·재시작 검증 통과. 해당 SQL을 운영에 적용한 결과가 아니다 |
| [S5 sustained play and migration rehearsal](https://github.com/Yu-HsH/wiki/actions/runs/46338612597) | 이번 실행 조건에서는 **skipped** |

초기 CI는 버튼 이름을 `사용`으로 찾던 기존 검사 때문에 중단됐다. `8a26e0c`에서 이름이 `아이템 사용`인 패널의 정확한 `사용하기` 버튼을 누르도록 수정했고, 이후 실제 공격·패링·완주·재경기 검사가 통과했다. 검사 기준이나 제품 동작을 낮추거나 우회하지 않았다.

최종 소스 검토에서는 현재 계정 보유 목록을 통한 보상 링크 검증, 명시적 장착과 서버 응답 확인, 화면 이탈·계정 전환 뒤 늦은 응답의 분리, 기존 공개 카드 RPC 사용, 기존 아이템 사용 가능 조건을 확인했다. 검토 fixture는 개발 serve 전용 설정으로 분리돼 있고 production 진입점에서 가져오지 않는다. 기존 [보상 흐름·모바일 fixture QA](../qa/REWARD-DISCOVERY-IDENTITY-2026-11-30.md)는 그 문서에 명시된 소스·환경 범위의 증거로 보존한다.

## 3. 실제 운영 브라우저 확인

로그인된 Chrome에서 운영 서비스에 접속해 다음을 확인했다. 실제 문서가 로드한 앱 번들은 **`/assets/index-BG4wgpyy.js`**였다.

| 확인 동작 | 관찰 결과 |
|---|---|
| HOME 다음 보상 목표 | 실제 진행도와 다음 보상 안내 표시 |
| 획득 방법 이동 | `/achievements?goal=daily_participation`으로 이동하고 활성 요소가 `ARTICLE#achievement-daily_participation`임을 확인 |
| 본인 보유 프레임 미리보기 | 명시적인 장착 버튼과 로비·랭킹 예시 표시. 실제 장착 프레임은 그대로 유지 |
| 랭킹 | 공개 카드 RPC 로드 뒤 현재 칭호·프레임과 레벨 표시 |
| PLAY·새로고침 | 모드 안내 표시, `/ranking`과 `/play` 새로고침 통과 |
| 콘솔 | 관찰한 확인 과정의 warning/error 목록 모두 빈 배열 |
| 기본 화면 폭 | viewport 1900px / 문서 scrollWidth 1900px |
| 좁은 화면 프로필 | 390px 요청이 실제 500px로 제한됨. **실제 clientWidth/scrollWidth 500/500px** 확인 |

![실제 운영 HOME의 보상 목표 화면](pr74-production-2026-11-30/home-reward-live.jpg)

이 캡처는 실제 운영 브라우저 화면이다. 운영 확인에서 **320px·390px를 실측했다고 기록하지 않는다.** 그 폭의 기존 증거는 별도 통제 fixture와 CI 결과다. 운영 장착 쓰기, 새 경기 생성·플레이, XP 생성은 실행하지 않았다.

최종 **11:46:58 KST** 확인에서 PR은 closed/merged였고 main은 위 병합 커밋을 유지했다. 새 Production 배포의 Vercel error/fatal 로그를 **11:31:58.703–11:46:58.703 KST** 범위로 조회한 결과는 `No logs found for the specified criteria`였다. 정적 Vite 배포의 해당 필터에서 일치 항목이 없다는 뜻이며, 브라우저·DB의 포괄적 모니터링이나 장기 무오류를 뜻하지 않는다. 운영 Supabase 로그는 조회하지 않았다.

운영 HOME 캡처는 원본 JPEG **1900×891px, 70,950 bytes**이며 SHA-256은 `7eeb1545748cb60d82ac0441813ea8a74bbb9d3db18dea9d4ac090abef771925`다. 당시 문서의 clientHeight는 900px였고 캡처 이미지 높이는 891px이므로 두 값을 구분한다.

## 4. 적용 범위와 복구 후보

운영 DB·마이그레이션·RPC/RLS·Edge Function·환경 설정은 변경하지 않았다. Postrelease CI의 별도 SQL 후보를 운영에 적용하지 않았고, S5 보상 지급의 기존 `awaiting_policy`도 유지한다. 같은 문서 안의 장착 확인 알림을 추가한 것이며 다른 탭·다른 사용자 세션의 실시간 구독을 새로 추가한 것은 아니다.

배포 직전 READY였던 **`dpl_6VDLd7iQUxjxn75Ap4XFfK3xMc7m`**, main **`9acce1c0fd33bb130317ba9901661fdec7e77889`**, https://wiki-jpoy9gv7k-yu-hshs-projects.vercel.app/ 를 복구 후보로 보존한다. 복구는 실행하지 않았다.

이 문서와 `CURRENT.md`의 최신 항목은 병합된 main을 기준으로 작성한 후속 기록이다. Git 자동 배포가 차단된 기존 검토 브랜치 `codex/reward-discovery-identity-20261130`에 보존하며, 문서 보존을 위해 main을 다시 변경하거나 추가 운영 배포를 만들지 않는다. `CURRENT.md`의 이전 항목과 역사적 §3 push 표는 과거 증거로 그대로 남긴다.
