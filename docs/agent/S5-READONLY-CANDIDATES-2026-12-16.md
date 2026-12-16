# 룰렛 읽기 전용 후보 판정: 실측과 검증 정산

2026-12-16 KST. 격리 브랜치 `investigate/s5-db78-load-20261211`.

## 판단

**D는 성공한 강화 룰렛의 처리 시간 개선 후보다. 추가 메모리 절감은 입증하지 못했고, 메모리 P0는 미해결이다.** A는 중복 사전 실행 제거, C는 수동·자동 dispatcher 공통 본체, D는 안전 조건을 만족하는 후보의 읽기 전용 판정이다. 이번 비교는 A / A+C / A+C+D이며 B는 포함하지 않았다.

- D−C의 연결별 최종 익명 RSS는 같은 block에서 `+4 / +52 / −80 KiB`였다. 방향이 섞이고 차이가 작다. PostgreSQL 내부 used는 모든 block에서 약 `+0.34 MiB` 증가했다.
- 같은 block·부모 추첨의 성공 효과1 시간은 paired 중앙값 `−77.352ms`, 효과2는 `−145.382ms`였다. 각 18쌍 모두 D가 빨랐다.
- 운영 설정·게임 규칙·main·배포는 변경하지 않았다. 운영 적용용 migration이 아닌 격리 제안과 검증 결과다.

## 실행과 재시도

| 실행 | 소스 커밋 | 결과 |
|---|---|---|
| [49704662722](https://github.com/Yu-HsH/wiki/actions/runs/49704662722), `[s5-readonly]` | `f18cba27b926fd5d2def785e72b6bfcf04d8fe20` | 6작업 중 RDM·RC4·RD4·RC6·RD6 성공. 최초 RDP는 새 호출계수 검사에서 실패했으며 실패 증거 보존. |
| [49706005555](https://github.com/Yu-HsH/wiki/actions/runs/49706005555), `[s5-readonly-parity]` | `c128736e5029e7b95c1c83b798d5f01e3aecd4c5` | RDP 전체 성공. |

최초 RDP는 기존 258실행을 통과한 뒤 `pg_stat_xact_user_functions`의 이전 누적 호출을 helper의 새 호출로 잘못 해석했다. 원본 34회와 후보 10회가 남은 누적값 44를 0과 비교한 계측 오류였다. 재시도는 **테스트 observer의 호출 전후 차이 계산과 CURRENT만 수정**했다. SQL04와 성능 측정 경로는 그대로이며, 최초 성능 5작업을 재측정 결과로 바꾸지 않았다. 재실행에서는 165개 계수 구간을 전후 차이로 재검산했다.

실패를 포함한 **7개 artifact 모두** 원래 285개 함수의 정의·metadata·ACL 복원에서 `changed=[]`, `extra=[]`, `identical=true`였다. 7작업의 스택 제거 단계도 성공했고 원본 ZIP digest를 대조했다. 기준 main은 `e16028f4fdf6ab328bd10c7b0c5484f618330054`다.

## D 구현과 경계

`server-proposals/s5-roulette-light-20261215/04-readonly-candidates.sql`을 A→C→D 순서로 설치한다. `s5_ci_auto_readonly_v1(ink_members_v1,uuid,integer,text[],timestamptz)`는 item/target별 boolean map을 반환한다. **키 부재는 원본 execute-and-rollback probe를 사용한다는 뜻**이다. 기존 아이템·target 순서, 제외 목록, 실제 선택 효과 실행, `P1A01` rollback 처리를 보존했다.

공통 guard는 현재 actor 재조회, 인증·binding·부모 시각·isolation, 모든 playing player의 공급 round, due 공격, 만료 처리 trap, legacy modifier, 임시 slot, counter 및 중복 제약을 확인한다. Ink/censor/lost_link/shield는 검증된 판정을 사용하고 parry/correction/undo는 증명되는 불가 조건만 줄인다. 나머지는 원본 probe다. 가상 grant는 `source_round=NULL`이라 pending modifier를 받지 않는 기존 trigger 규칙도 고정했다.

helper는 owner `ink_product_owner`, SECURITY INVOKER, 빈 search_path, **VOLATILE**, 소유자 전용 ACL이다. 첫 효과 뒤 같은 SQL 안에서 바뀐 상태를 읽어야 하므로 STABLE로 선언하지 않았다. anon/authenticated/service_role의 직접 접근 거절과 EXECUTE 부재를 확인했다. 순수 조회에서 예외가 나면 map 전체를 폐기하고 원본 loop가 원래 오류 순서를 재현한다. 따라서 열거당 읽기 전용 subtransaction 1개는 남고 실제 실행의 catch 범위는 바뀌지 않는다.

private caller는 정상 공개 dispatcher처럼 세션 행 잠금을 보유하고 기본 deferred receipt FK 모드를 사용해야 한다. 임의 owner 호출이 제약을 immediate로 바꾼 경우까지 보장하지 않는다. 소스 지문·PG17.6·local socket·trigger·ACL guard가 있으며, 원복은 원래 후보 함수 복원 후 helper 제거다.

## 연결별 성능·잔류 메모리

DB78·PostgreSQL17.6·2CPU·512MiB에서 8인 fixture의 83테이블·sequence를 매 호출 전 복원했다. 순서를 세 번 회전하며 조건당 새 PID 3개, PID당 룰렛17+이동6+강화먹물6, 총 **측정 동작 261건**을 COMMIT했다. 준비 조회와 계측은 이 동작 수에 포함하지 않는다. 다음 자연 보급 경계 후 모든 PID의 공개 warmup을 수행했고 dispatcher 로드를 확인했다.

| 조건별 중앙값 | A | A+C | A+C+D |
|---|---:|---:|---:|
| 시작 익명 RSS MiB | 14.0430 | 14.1211 | 14.2188 |
| 룰렛 뒤 익명 RSS MiB | 31.9922 | 30.6602 | 30.6602 |
| 이동·먹물 뒤 최종 익명 RSS MiB | 32.0898 | 30.7773 | 30.7461 |
| 최종 내부 used MiB | 14.4816 | 13.5425 | 13.8871 |
| 성공 효과1 SQL ms, n=18 | 247.705 | 239.453 | 158.550 |
| 성공 효과2 SQL ms, n=18 | 408.230 | 394.744 | 250.681 |

첫 함수 계측 9회는 시간 통계에서 제외했다. D/C paired 시간비 중앙값은 효과1 `0.6617`, 효과2 `0.6385`로 각각 약 33.8%, 36.1% 감소했다. 성공36쌍을 포함한 warm48쌍의 item/code/target이 같았다. 48건은 3PID에 반복된16부모이며 독립 backend48개가 아니다. n=18 nearest-rank p95는 관측 최대값이므로 운영 꼬리 지연 추정으로 확대하지 않는다.

최종 RSS의 조건별 중앙값 차이 `−32KiB`와 **paired 차이 중앙값 `+4KiB`**는 다른 통계다. D의 시작 RSS가 C보다 `+112 / 0 / +392KiB` 높아 시작 대비 증가분만으로 D 절감을 판단하면 안 된다. 최종 내부 used는 `+356,000 / +361,360 / +357,488 bytes`, reserved는 `+0.466 / +0.614 / +0.475MiB`였다. 새 helper 본체는 backend마다 used92,456/reserved131,072bytes이고 CachedPlanQuery·CachedPlanSource도 늘었다. 메모리 절감 근거는 이번에도 C에 있다.

실제 tracked roulette에서 후보 probe는 `67→20 / 34→10 / 61→20`, 합계 **162→50(−69.1%)**였다. helper5회는 실제5ordinal과 일치해 전면 fallback만으로 동등성을 통과한 상황은 아니다. 이 수치는 처리 작업 감소를 설명하며 peak·누수·전체 DB 메모리 절감을 뜻하지 않는다.

## 동등성·읽기 전용·재전송

| 검사 | 완료 결과 |
|---|---|
| 기존 룰렛43 + dispatcher43상황 × 3조건 | 258실행·172전체 상태 비교·258지연 제약 검사 |
| 새 후보45상황 × 원본/D | 90실행·45비교, 양성518·음성99판정, 의도적 fallback16상황 |
| READ ONLY helper | 45호출, invocation별 writing executor 증가0 |
| 완전 covered 후보배열 READ ONLY | 27회: 비어 있지 않은 배열25 + 빈 배열2, executor 증가0 |
| 같은 SQL에서 첫 변경 뒤 재판정 | 2실행·1비교, VOLATILE 가시성 확인 |
| 저장 원자료 comparator 재실행 | **172+45+1=218 상태 비교**, 자기검사23건, 후보 no-change snapshot135건 |
| 공개 요청 | 최초13 + 동일 재전송13 + 충돌13 =39호출, 3조건×실패/성공1/성공2의9조합 |
| 잠금·시각·역할 | 실제 행 잠금6회, 수동 잠금 후 시각·자동 부모 시각 보존, 역할3개 직접 접근 거절 |

후보 순서와 오류, 공격 도착·공급 미납·만료 경계·modifier·제약 충돌·동일 statement 가시성을 검사했다. 공개 재전송 동일 응답·행 불변과 충돌 `22023 PRODUCT_REQUEST_REUSED`는 CI에서 확인했다. 일부 replay/역할 no-change는 CI assertion으로 보존되고 별도 전체 transcript는 없다. 저장 snapshot 재비교는 기존 comparator의 재실행이며 별도 알고리즘 증명은 아니다. 고정 시각·합성 fixture의 시간은 성능 통계에 넣지 않았다.

## 두 방 동시 HTTP

A+C/A+C+D × API pool4/6의 4작업으로 **4명 방2개, 총8명**을 동시에 검사했다. 합계640행동은 이동576+룰렛64건이며 수락628, 규칙 거절11(`STUNNED`7·`TRAP_STOPPED`4), 별도 동시성 거절 `STALE_DOCUMENT`1건이다. 룰렛64건 모두 처리되고 grant가 해당 receipt로 한 번씩 소비됐다.

기록된 RPC/전송·신원·응답 오류는0, 유효한 상태 조회는1,912건(메모리 관측 전1,088·관측 중824)이었다. 원시 HTTP status를 별도 계측한 결과는 아니다. cgroup 관측 창은 **8.837–13.483초**, 약200ms 간격이며 준비·보급 대기를 포함한 전체 모듈 시간과 구분한다. 그 짧은 창에서 OOM/kill counter 증가와 postmaster/API PID 교체는 없었다.

자연 추첨·실행기·노출 경로가 다른 네 작업의 최고 메모리나 HTTP 시간을 인과적 순위로 해석하지 않는다. 여러 방에서도 메모리 증가와 대기 분석이 필요하며, 8인 방2개·장시간 Realtime·최대 수용 방 수·운영 pool 설정을 검증한 결과가 아니다.

## 근거와 다음 우선순위

보고서 `Wiki_Race_Readonly_Candidates_2026-12-16.html`과 증거 묶음의 `analysis/{gates-audit,memory-audit,rooms-audit,snapshot-recomparison}.json`, `provenance.json`, `retry-source-manifest.json`을 함께 보존한다. 해제한 작업공간에서는 이 분석 파일이 `readonly-analysis/`에 있다. 상세 메모리 해석은 `memory-interpretation.md`다. 최초 실패 artifact도 삭제하지 않는다.

- SQL04 SHA-256: `06390efc888b19b1c1c6308d800bf1c939d7955e4a6f1d940b204c147d074209`
- RDM 원본 `combined-RDM-db78-49704662722/s5-load-burst/report.json`: `22fcd4b1f7f210453ab199cd3c53dd98f6dfe98389be15a938272b1a2a593b70`
- 성공 RDP 원본 `combined-RDP-db78-49706005555/s5-load-burst/report.json`: `abdcc64fc8583b6e3402424c263d67eb072c47b9ba683cc8368277bf686aa611`

**P0 후속은 연결에 남는 SQL plan 집합과 연결 수명·idle 회수의 실측이다.** 동일 쿼리 순서·부하와 고정된 연결 상한·shared_buffers에서 메모리 회수량, 재연결 비용, 다른 방 대기를 함께 비교해야 한다. D는 검증된 latency 채택 후보로 보존하되 메모리 해법으로 승격하지 않는다. 이번 정산에 운영 적용·main 병합·배포는 없다.
