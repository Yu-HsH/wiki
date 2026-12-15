# 수동·자동 공통 처리 본체: 세 조건 실측 정산

2026-12-15 KST. 기준 커밋 `9b973d098629d801720f7b06b6f507401cd62f6e`.

## 판단과 범위

사용자 요청으로 A, A+B, A+C를 비교했다. A는 강화 룰렛의 중복 사전 실행 제거, B는 보수적인 후보 필터, C는 수동·자동 dispatcher의 공통 본체다. **A+B도 결합 가능하여 세 조건을 모두 실측했다. A+B+C는 이번 범위에 없다.**

- A+C는 같은 블록의 최종 연결별 익명 RSS가 A보다 `0.879 / 0.840 / 0.941 MiB` 작았다. 작은 메모리 개선이 확인된 후속 채택 후보다. A는 변경 범위가 더 좁은 대안이다.
- A+B는 추가 지연 이득이 효과 수에 따라 엇갈렸고 메모리 절감도 없었다. 현재 측정으로 B의 추가 복잡도를 정당화하기 어렵다.
- **메모리 P0는 미해결이다.** 연결당 약 0.9MiB, 최종 RSS 약 3% 감소를 DB 전체 한도·장시간 OOM 해결로 확대하지 않는다.
- 작업은 `investigate/s5-db78-load-20261211`의 격리 제안·검증에 한정했다. 운영 설정·게임 규칙·main 변경 없음. 이 문서는 검증된 부모를 가리키는 후속 문서 전용 커밋이다.

## 실행 근거

| 실행 | 커밋 | 결과 |
|---|---|---|
| [49448160214](https://github.com/Yu-HsH/wiki/actions/runs/49448160214) | `993afe24abc1c1a0aa752d3e475b105cf8cf28e9` | DCM: 새 PID 9개, 261개 동작 COMMIT, PASS |
| [49449429332](https://github.com/Yu-HsH/wiki/actions/runs/49449429332) | `7b9a862d59893cf9af3be38e55b640fbf55755de` | 4인 방 2개·풀 4/6, DA4/DB4/DC4/DA6/DB6/DC6 모두 PASS |
| [49449498270](https://github.com/Yu-HsH/wiki/actions/runs/49449498270) | `9b973d098629d801720f7b06b6f507401cd62f6e` | DCP: 룰렛·dispatcher 규칙, 잠금·권한·재전송 PASS |

8개 작업 모두 원래 285개 함수 정의·metadata·ACL 복원에서 `changed=[]`, `extra=[]`, `identical=true`를 확인하고 임시 스택을 제거했다. 원본 ZIP은 GitHub의 SHA-256 digest와 일치했다. 이번 세 단계에는 실패 실행이나 후보 SQL 수정 재실행이 없었다.

## C 구현

격리 SQL은 `server-proposals/s5-roulette-light-20261215/03-shared-dispatch.sql`이다.

공통 함수 `ink_product_engine.s5_ci_dispatch_core_v1(boolean,timestamptz,uuid,uuid,jsonb,text,uuid,text,jsonb)`에 기존 수동 `ink_s4_dispatch_v1_grant`는 `false,NULL::timestamptz`, 자동 `ink_s5_phase1_auto_dispatch_v1`은 `true,p_parent_at`으로 연결된다. 외부 클라이언트가 자동 모드를 선택하는 API는 추가하지 않았다.

수동 시각은 **세션 행 잠금 이후** 기존 `dispatch_now_v1`에서 계산하고 자동 효과는 부모 시각을 유지한다. 자동 진입 조건과 SQL NULL 동작, 수동 보상 명령, 수동 R14 제한/자동 예외, 재전송 우선순위, 시각 역행 진단 이름을 보존했다.

helper는 owner `ink_product_owner`, SECURITY INVOKER, 빈 search_path, 소유자 전용 ACL이다. anon/authenticated/service_role 실행 권한은 없다. 소스·버전·local socket·owner·ACL guard를 통과해야 설치된다. 원복 시 두 원본 진입점 정의를 먼저 복원하고 helper를 제거한다. 운영에 바로 실행할 마이그레이션이 아니다.

A/B SQL은 변경하지 않았다. 향후 A+B+C를 별도 시험한다면 B의 원본 자동 dispatcher 지문 guard 때문에 B를 C보다 먼저 설치해야 한다.

## 연결별 실측

PostgreSQL 17.6, DB 2 CPU·512MiB, shared_buffers 224MiB. 8인 초기 데이터 83테이블·sequence를 매 호출 전에 복원했다. 세 조건의 순서를 세 번 회전시키고 각 조건에 새 PID 3개를 사용했다. PID당 룰렛 17회 + 일반 이동 6회 + 강화 먹물 6회, 총 261동작을 COMMIT했다.

| 조건별 중앙값 | A | A+B | A+C |
|---|---:|---:|---:|
| 시작 익명 RSS MiB | 14.176 | 14.176 | 14.262 |
| 룰렛 뒤 익명 RSS MiB | 31.641 | 31.879 | 30.820 |
| 이동·먹물까지 종료 익명 RSS MiB | 31.852 | 32.082 | 30.910 |
| 시작 대비 RSS 증가 MiB | 17.723 | 18.023 | 16.738 |
| 종료 PostgreSQL 내부 used MiB | 14.471 | 14.531 | 13.529 |
| 강화 효과 1개 SQL ms, n=18 | 373.206 | 382.992 | 365.610 |
| 강화 효과 2개 SQL ms, n=18 | 779.647 | 768.689 | 778.892 |
| 수동 이동 SQL ms, n=18 | 25.314 | 24.766 | 25.174 |
| 수동 강화 먹물 SQL ms, n=18 | 10.999 | 10.418 | 9.979 |

룰렛 153회 중 첫 함수 호출 계측 9회는 시간 비교에서 제외했다. 같은 블록·부모 추첨에서 후보−A 시간 차이 중앙값은 A+B 효과1 `+8.328ms`, 효과2 `−11.186ms`; A+C 효과1 `−5.129ms`, 효과2 `−12.809ms`였다. 후보별 성공 36쌍의 item/code/target이 일치했다. 나머지 12쌍은 자동 효과 없는 실패 추첨이다. 각 쌍의 차이를 먼저 계산한 중앙값이므로 조건별 중앙값끼리 뺀 결과와 다르다.

큰 중앙값 악화는 보이지 않았지만 A+C 효과1 p95/최대는 539.372ms, A는 498.149ms였다. n=18의 nearest-rank p95는 최대값이다. 꼬리 지연 비열등성을 입증한 결과가 아니다. 이전 실행의 절대 시간과 직접 비교하지 않는다. 수동 공개 RPC도 socket 내부 시간이며 HTTP/풀 대기/브라우저 시간과 섞지 않는다.

### 시작점 차이와 실제 절감 범위

첫 A·A+B 시작 관측은 다음 보급 전, 첫 A+C와 이후 관측은 보급 시각 후였다. 데이터 복원은 시계를 되돌리지 않는다. 준비용 공개 상태 조회가 보급 이후 작업자 checkpoint와 수동 dispatcher를 사용한 것으로 해석된다. 첫 A+C의 시작 RSS는 A보다 2.586MiB 높았다. 초기 조회 호출 추적이 없으므로 소스·시각이 뒷받침하는 추론이며 그 차이 전부를 특정 함수에 귀속하지 않는다. 따라서 최종 절대 RSS를 주 판단값으로 사용했다.

처리기 함수 본체 context used 합은 `470,472 → 269,984 bytes`, 약 42.6% 감소했지만 이는 약 0.191MiB다. **42.6%는 처리기 본체만의 비율이고, 전체 연결 RSS 감소는 약 3%다.** 최종 CachedPlanSource 중앙 개수는 A 889 / A+B 896 / A+C 812였다. 함수별 compiled context와 전체 SQL plan context는 관측 범위가 다르다. 전체 계획 메모리를 공통 함수에 전부 귀속하거나 RSS와 내부 used를 더하지 않는다.

## 두 방 동시 HTTP

각 조건은 **4명인 방 2개, 총 8명**이며 독립 실행기에서 20웨이브·160행동을 보냈다. 총 960행동 = 이동 864 + 룰렛 96건. 룰렛 96건 모두 처리되어 해당 receipt로 96개 grant가 한 번씩 소비됨을 확인했다.

- 수락 이동 832건. 규칙 거절 31건(`CENSORED_LINK` 12, `STUNNED` 14, `TRAP_STOPPED` 5), `STALE_DOCUMENT` 1건 별도.
- 기록된 RPC/전송·신원·결과 오류 0건. 유효한 상태 조회 2,760건. 원시 HTTP 상태 코드는 계측하지 않았다.
- 실제 cgroup 메모리 관측은 조건별 8.232–14.093초, 약 200ms 간격이다. 준비·보급 대기를 포함한 모듈 시간과 다르다.
- A+C·풀6은 강화 성공과 자동 효과 0회였다. 낮은 최고 276.73MiB를 C의 메모리 절감으로 해석하지 않는다. 특정 함수가 모든 PID에서 로드됐는지까지 추적한 결과는 아니다.
- A+C·풀4에서 한 방에만 강화 효과2개가 나온 두 웨이브의 **다른 방 이동 8건**은 중앙 73.15ms, 최대 645.28ms였다. 모두 수락됐지만 여러 방의 긴 응답 문제가 해결됐다고 판정할 수 없다. 풀 대기/행 잠금/CPU 시간은 따로 분해하지 않았다.
- 자연 추첨·ID·실행기·상태가 서로 달라 HTTP 시간이나 전체 메모리를 인과적 순위로 해석하지 않는다. 8인 방 두 개, 장시간 Realtime, 최대 방 수는 검증하지 않았다.

## 동등성·재전송·권한

| 검사 | 결과 |
|---|---|
| 룰렛 43상황 × 3조건 | 129실행·A 기준 86비교·지연 제약 129검사 PASS |
| 수동/자동 dispatcher 43상황 × 3조건 | 129실행·A 기준 86비교·지연 제약 129검사 PASS |
| 저장된 원자료 재계산 | 동일 comparator로 172상태 비교 및 자기검사 23건 PASS |
| 실제 공개 요청 | 첫 요청 18건의 동일 재전송·충돌 payload 검사, 3조건 × 실패/성공1/성공2의 9조합 모두 포함 |
| 실제 잠금 | holder/actor/observer 분리, 관측된 세션 행 잠금 6건, 수동 잠금 후 시각·자동 부모 시각 정확히 보존 |
| 직접 접근·EXECUTE ACL | anon/authenticated/service_role 3건 직접 접근 `42501` 거절 및 EXECUTE 권한 부재 |

총 86상황·258실행·172전체 상태 비교다. 직접 dispatcher는 보상 claim/discard/FIFO/만료, 정상 이동/공격/방어/worker, NULL·오입력·버전·소유권·R14·시각 역행·재전송을 포함한다. 전체 83테이블·행 관계·sequence를 비교했다. 원자료 재계산은 같은 comparator를 재실행한 것이며 별도 알고리즘으로 증명했다는 뜻은 아니다.

실제 공개 재전송은 동일 응답·행/순번 불변, 충돌 `22023 PRODUCT_REQUEST_REUSED`를 확인했다. 직접 역할 호출은 schema USAGE에서 먼저 차단될 수 있으므로 직접 접근 거절로 표현하며 EXECUTE 부재는 별도 검사했다. 고정 시각 비교의 시간은 성능 통계에서 제외했고 시계 함수는 각 ROLLBACK 후 원래 정의와 일치했다. 실제 잠금 검사는 원래 시계를 사용했다.

## 후속 가설과 재현

A+C는 작은 절감 후보이고 P0 해법은 아니다. 다음 가설은 후보 판정에서 전체 변경 경로를 실행했다가 되돌리는 동작과 연결별 큰 SQL 계획 집합을 줄이는 **읽기 전용 후보 판정**이다. 상태 정리·공격 도착·보상·순서 규칙의 동등성 설계와 실측이 별도로 필요하다.

보고서: `Wiki_Race_Dispatch_Core_Comparison_2026-12-15.html`. 원자료: `Wiki_Race_Dispatch_Core_Evidence_2026-12-15.zip`.

재현 workflow selector: `[s5-dispatch-memory]`, `[s5-dispatch-parity]`, `[s5-dispatch-rooms]`, memory+parity의 `[s5-dispatch-core]`. 고정 격리 브랜치·DB78·local socket·컨테이너 제한 guard를 유지한다. 증거 ZIP에는 원본 아티팩트와 감사/재계산 스크립트를, 저장소에는 후보 SQL과 하니스를 보존한다.
