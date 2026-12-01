# S5 그룹 아이템전 DB 잠금 경합 수정 후보 — 2026-12-01

**상태:** 격리 DB 76에 SQL 후보 적용 및 1,729 DB assertions 통과. Forward-only 77 전체 재생은 별도 검증 중. 운영 SQL/Edge/환경을 변경하지 않음. 기준 GitHub main `14a4199` / 운영 DB 76개 migration.

## 재발 증거
2026-12-01 11:30 KST 4인 게임은 동일 room의 20개 페이지 캐시, 약 10분 동안 문서 이동 기록 1건으로 확인됨. 11:32~11:36 KST 운영 PostgreSQL statement timeout과 group_item RPC 500, 힌트 30초대 지연이 관측됨. `ink_product.read_match_state_v1_grant`의 접속상태 UPSERT, `ink_product.advance_due_room_v1`과 `ink_s3_lock_v1` 호출이 직접 관측됨.

## 후보 분할
1. 기존 저장소 `docs/ops/sql/s5_presence_contention.review.sql`을 **그대로** 적용: S5 phase2에만 `touch_match_presence_v1` (최근 2초 갱신 조기 반환, SKIP LOCKED, 신규 INSERT 25ms 락 제한) 사용. pre-phase2/legacy는 기존 UPSERT 유지. 앱 권한·소유권 확대 없음.
2. `phase2_state_before_read.sql`: 실제 공개 RPC를 받는 wrapper 한 곳에서 phase2에 한해 **due settle → 1회 state**로 순서를 바꾼다. 기존 phase2의 **state → settle → 2차 state**를 제거한다. 비 phase2 코드는 기존 순서 보존. 동일 함수 signature/definer/search_path/ACL·스키마 유지.

## 76개 migration 재생
GitHub main에는 75개만 있으나 운영에는 76번째 `20261129150457_duel_v4_rematch_target_reset`이 있다. 격리 DB에서 승인된 PR #72의 함수 후보와 운영 메타데이터를 대조한 뒤 76개로 만든다. 운영 DB의 실데이터를 복제하지 않는다.

## 검증/승인 기준
- 신규 SQL apply 및 기존 function ACL/definer 동일, 기존 정확히 한 번 receipt/보급·종료·힌트·v4 동작 보존
- 로컬 pgTAP 전체, 2연결 잠금 경합, v4 및 S5 3/4/8 계정 인증 브라우저, 보급 20·45·70초, 공격/패링·XP·F5·재경기
- 운영 장애 당시 장시간 복구/5분 힌트/84개 이상 위키 캐시와 다중 경기 경합은 추가 게이트
- 기존 SQL candidate는 테스트 목적으로만; SQL 마이그레이션 파일로 승격 및 운영 적용은 별도 승인.
- 사용자에게 운영 DB를 변경했다고 말하지 않는다.

## 검증 및 경계
- Local PostgreSQL 17 with 76 migrations reproduces production-approved duel_v4.run_command MD5 e10637379714ae762d2731aa439e033e.
- Presence review candidate applied on disposable DB and its 1/1 dedicated presence/pre-phase2/phase2 regression passed.
- Phase2 state wrapper candidate applied using temporary CREATE privilege on public schema, then fully restored inside one transaction; original owner and ACL preserved.
- pgTAP 41 files / 1,729 assertions PASS; browser QA and forward migration replay are separate gates, not implied.
- CLI-created migration 20261201094219_s5_phase2_presence_and_state_pressure_v1.sql is the release candidate. No production SQL approval.
