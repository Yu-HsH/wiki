# PR #72 운영 반영 기록

2026-11-30 KST. 사용자 “그 전건 승인할게”는 직전 제안인 **키온 프런트·재경기 목표 초기화 운영 반영**과 **방어 3종 합계 한 개 정책 구현**을 승인했다. 이 기록은 실제 완료한 PR #72 배포만 다룬다. [원본 증거 JSON](PR72-PRODUCTION-RELEASE-2026-11-30.json).

## 결과

- **운영 주소:** <https://wiki-dusky-one.vercel.app/>
- **배포:** `dpl_6VDLd7iQUxjxn75Ap4XFfK3xMc7m`, Production **READY**, 2026-11-30 **00:05:41.766 KST**.
- **고유 배포:** <https://wiki-jpoy9gv7k-yu-hshs-projects.vercel.app/>
- **main:** `9acce1c0fd33bb130317ba9901661fdec7e77889` ([PR #72](https://github.com/Yu-HsH/wiki/pull/72)). 승인·검증 source `d31ba7557d21126d422976e1052ef4e62a8d9cfa`와 tree `e9a54300cc864ace07d31d00cf6d53eacd3a4899`가 같다.
- **DB:** Supabase `ctdpyrmitljgrcgfvndn`에 새 forward migration **20261129150457_duel_v4_rematch_target_reset** 한 개 적용. 기존 75개 version/name은 모두 그대로이며 이력 76개다.
- **운영 진입:** Chrome에서 홈 → PLAY → `/play` 새로고침 성공. 00:07:53.183 KST 확인 시 콘솔 오류·경고 0건, viewport/document 너비 각각1900px, 실제 앱 bundle `/assets/index-Dw70b_-Z.js`.

세 alias `wiki-dusky-one.vercel.app`, `wiki-yu-hshs-projects.vercel.app`, `wiki-git-main-yu-hshs-projects.vercel.app` 모두 위 새 배포를 가리켰다. main 병합 직전에는 PR head/base와 실행 대상6개 CI success·별도 sustained workflow skipped를 다시 확인했다.

## DB 적용과 보존

적용 직전 운영의 `duel_v4.run_command(...)` 원문6268bytes를 직접 읽어 개행 정규화 없이 보관했다. 원문 SHA-256은 `c577cd5fc56ddb1f3e426fc714aafeb4a7af7973a5648c8f2ba7840008a8edc9`이며 이전 CI의 실제 원본과 일치한다.

검증된 candidate SHA `f325562ca88971c0500fb7d77f3f1a53921e24725aac6925f00582cb1ca8aff8`를 byte-identical로 넣은 단일 DO statement에 사전·사후 검증을 덧붙여 `apply_migration`으로 등록했다. 제출 SQL SHA는 `f0a266be990545e352b773cde9f57fdf1efd80b3c1d951abeec0ff326c14f8f2`다. wrapper는75개 이력/최신버전, 함수 exact SHA·보안 속성을 확인하고, 변경 후 정확한 INSERT 한 곳 교체 결과와 CI 기대 SHA를 검사한다. 실패하면 문장 전체가 취소된다.

새 연결의 적용 후 SELECT에서 함수 SHA **`d8df2a7fc4c7ddf122a25a47456897f91961026dc1f2965edbaf89b0f6fe5f73`**, owner `postgres`, ACL `{postgres=X/postgres}`, invoker, 빈 search_path, volatility/parallel 보존을 확인했다. `public`·`duel_v4`·`ink_product`의 다른214개 함수 정의·보안 fingerprint도 전후 동일하다. DB의 모든 schema를 감사했다는 뜻은 아니다.

이 변경은 **새로 생성하는 v4 재경기**의 이전 목표 복사만 제거한다. 기존 방·이미 선택한 목표·원본 결과·XP를 보정하거나 삭제하는 DML은 없다. 운영 테스트 경기 생성이나 게임 RPC는 실행하지 않았으며, 실제 경기 검증은 [기존 격리 CI 기록](../qa/POSTRELEASE-FEEDBACK-2026-11-29.md)에 해당한다.

### 실제 원문과 이력 동기화

- [등록한 실제 migration 원문](../../server-proposals/duel-rematch-target-reset-20261129/production-release/20261129150457_duel_v4_rematch_target_reset.sql)
- [복원용 운영 원본 함수](../../server-proposals/duel-rematch-target-reset-20261129/production-release/original-run-command.sql)

버전은 서버가 실제 발급한 값이다. 기존 migration 파일을 수정하거나 이력을 repair하지 않았다. 현재 main의 root migration75는 **과거 기준75 검증**에 사용되고, 여러 회귀가75와 후보 재적용을 명시 검사한다. 실제76 파일은 위 경로에 우선 보존한다. root 이력에 편입할 후속 작업에서는 과거75 검증과 현재76 검증을 분리해 조정해야 한다. 이 기록만으로 root migrations가76으로 동기화됐다고 주장하지 않는다. 방어 후보의 새 CI는 이 실제76 파일을 disposable 작업 디렉터리에 추가해 검증한다.

## 복구 준비

프런트 이전 배포는 `dpl_5dG4bv3JSUeKUuNwB6GJGoi9HKWo` / main `2eb9be429ed267c3555c46bd0838aba84ba25858`다. DB 복구가 필요하면 현재 함수가 위 적용 후 SHA·보안 속성과 같은지 확인한 후, 보관된 원문을 새 보정 forward migration으로 복원한다. 기존 이력 삭제·room backfill은 하지 않는다. 복구 실행은 없었다.

## 별도 진행 범위

방어 합계 한 개 제한은 승인된 구현 작업으로 진행 중이며 이 배포에 포함되지 않는다. 새 보상·아이템 안내 개선은 [실제 코드 감사와 제안](../qa/REWARD-DISCOVERABILITY-2026-11-30.md) 단계다. 새 보상 지급, 업적 조건 변경, S5 업적 지급 정책 확정은 이 배포에 포함되지 않는다.
