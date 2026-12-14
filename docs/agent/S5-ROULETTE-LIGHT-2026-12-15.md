# 2026-12-15 강화 룰렛 경량화·중복 제거 실측 정산

기준 커밋 `f6670fcd4d7e6ffd12c5ae3a397a48bfc06cb334`.

## 결론 및 현재 상태

**A(중복 실행 제거)를 우선 개선 후보로 유지한다. DB 메모리 증가 P0는 미해결이다.** A의 성공 추첨 DB 내부 지연 중앙값은 약 48–49% 줄었고, 연결당 잔류 익명 RSS 감소는 확인되지 않았다. B(보수적 후보 필터)의 추가 이득은 작고 일관되지 않아 A에 묶어 채택할 근거가 부족하다.

작업은 `investigate/s5-db78-load-20261211`의 opt-in 격리 제안과 하니스에만 있다. 운영 설정·게임 규칙·main·운영 migration/Edge를 변경하지 않았다. 운영 main 확인값은 `e16028f4fdf6ab328bd10c7b0c5484f618330054`다. 이 문서와 CURRENT를 정산하는 후속 커밋은 문서 전용이다.

## 후보 구현

- `server-proposals/s5-roulette-light-20261215/01-single-pass.sql`: enhanced roulette 성공만 선택. 동일한 사전 실행 한 벌을 제거하고 기존 실제 적용 순서를 중첩 subtransaction에서 한 번 수행한다. 후보 부재만 기존 실패 응답으로 변환하며 예상하지 못한 오류는 전파한다. 둘째 효과 실패 시 첫 효과·소비도 롤백한다. 기존 normal/weakened/miss 경로와 joker router는 그대로다.
- `02-filter.sql`: 현재 시점에 도래한 공격이 없을 때만 확실한 correction/shield/undo 제외 조건을 적용하며, 기존 parry 불가 조건과 차례 안에서의 정렬된 target 조회 재사용을 포함한다. 남은 후보는 기존 실제 실행·롤백 검사로 검증하고 첫 효과 뒤 후보는 다시 계산한다.
- 원본 함수 해시·owner·ACL·metadata를 확인한 뒤 적용한다. helper는 소유자 전용이며 PUBLIC/anon/authenticated/service_role 실행을 허용하지 않는다. 모든 시험 뒤 catalog와 SQL을 복원한다.

## 같은 초기 상태에서 4조건 비교

[RLM/RLP 실행 49361271494](https://github.com/Yu-HsH/wiki/actions/runs/49361271494), 기준 `998e6db5fb477df2104a17f21944fcc1b3af9eb5`.

PG 17.6 / DB 2 CPU·512 MiB / shared_buffers 224 MiB. 8인 fixture, 새 PID 조건당 3개, PID당 17회 COMMIT = 204회. 첫 12회는 track_functions 계측으로 구분한다. 나머지 192회의 조건당 분포는 효과 1개 18·2개 18·실패 추첨 12다. 83테이블+순번 snapshot을 매 호출 전에 복원한다. DB 내부 socket 시간이며 HTTP 대기는 포함하지 않는다.

| 조건 | 효과 1개 중앙값 ms | 효과 2개 중앙값 ms | 잔류 익명 RSS 증가 중앙값 MiB | 종료 익명 RSS 중앙값 MiB |
|---|---:|---:|---:|---:|
| 기존 | 363.492 | 585.774 | 17.684 | 31.691 |
| A 중복 제거 | 189.713 | 297.420 | 17.391 | 31.766 |
| B 경량 필터 | 362.291 | 577.667 | 17.645 | 32.000 |
| A+B | 186.627 | 291.373 | 17.910 | 32.098 |

같은 `(block,parent)`을 맞춘 A의 성공 36쌍 전부가 빨랐다. 비율 중앙값은 0.5037768515 / 0.5077814292다. 첫 계측의 효과 2개에서 auto_execute 126→63, auto_candidates 4→2회다. A 대비 A+B의 짝별 차이는 1개 +0.847ms(11/18쌍 느림), 2개 −3.4965ms(12/18쌍 빠름)다. 이 차이와 조건별 중앙값 차이는 서로 다른 통계다.

계획·PL/pgSQL 함수 관련 4개 메모리 컨텍스트 그룹은 조건별 중앙값 기준 내부 used 증가의 약 86.8–87.3%를 차지한다. 같은 함수·SQL 경로가 한 번 이상 로드되므로 반복 제거가 메모리를 크게 줄이지 못했다는 설명과 맞지만, 해당 그룹을 RssAnon 전부와 동일시하지 않는다. 순간 최고치·누수·OOM 해결 검사는 아니다. 효과별 고유 부모 추첨은 6개를 3 PID에서 반복했다.

## 여러 방 동시 요청

[실행 49362884237](https://github.com/Yu-HsH/wiki/actions/runs/49362884237), 기준 `0119062f2413763d46c6e5c64f22b52ee679daa1`.

**4인 방 2개, 총 8명**이 하나의 REST pool 4/6개를 공유한다. 각 조건 20묶음·160행동, 기존 보유 grant 16개를 한 번만 강화 roulette으로 바꾼 뒤 각각 한 번 사용한다. 실패에 따른 약화는 유지한다. 첫·둘째 보급과 source_round도 보존했다.

전체 960행동 = roulette 96 + move 864. roulette 96건 모두 처리, move 822건 수락, 서버가 규칙 거절로 응답한 41건(CENSORED_LINK 15 / TRAP_STOPPED 7 / STUNNED 19)과 STALE_DOCUMENT 1건. RPC·transport·identity 오류 0, STATE 읽기 2,768건 유효. 각 거절의 실제 효과 원인을 전부 원장으로 재입증한 것은 아니며 원시 HTTP 상태코드별 집계도 아니다. 최초 grant 96개의 before/after/final 소유자·세션·epoch·서버 receipt가 일치한다.

| 셀 | 강화 성공 효과 1개 HTTP 중앙값 ms | 효과 2개 HTTP 중앙값 ms | DB 표본 최고 MiB |
|---|---:|---:|---:|
| RO4 | 335.9 (n=5) | 519.0 (n=4) | 306.30 |
| RS4 | 175.3 (n=5) | 264.0 (n=1) | 278.92 |
| RC4 | 278.2 (n=3) | 504.7 (n=3) | 284.89 |
| RO6 | 436.7 (n=2) | 694.5 (n=4) | 347.77 |
| RS6 | 230.8 (n=1) | 430.0 (n=1) | 301.21 |
| RC6 | 211.1 (n=3) | 342.1 (n=4) | 344.50 |

RO=기존, RS=A, RC=A+B, 숫자는 pool. 표본당 실행기·추첨·효과 종류·누적 게임 상태가 달라 정밀한 인과 효과나 pool 우열을 이 표로 판단하지 않는다. 특히 RS6은 강화 성공이 2건뿐이다.

한쪽 방에서만 실제 강화 효과가 나온 묶음의 다른 방 이동은 대부분 중앙값 약 41–62ms였지만 RC4 효과 2개는 174.716ms(이동 8건/묶음 2개)였다. RC4 이동 전용 묶음에도 최대 819.713ms가 있어 원인을 분리하지 못했다. 이상치를 제외하지 않았다. RS4 효과 2개의 같은 방 21.4ms는 수락 1건뿐이고 다른 2건은 거절되어 개선 주장에 쓰지 않는다.

총 시나리오 약 30~33초, cgroup 관측은 준비 이후 9.651~12.667초·약 200ms 간격이다. OOM·OOM kill·한도 도달 이벤트 증가와 DB restart, API PID 교체는 0이다. **20분 안정성/8인 방 두 개/최대 방 수를 검증한 결과가 아니다.** RS6의 낮은 peak는 강화 성공 2건에 종료 RSS >30MiB PID가 2/6개인 점과 함께 봐야 한다. RO6·RC6은 5/6개다. 30MiB는 관측 기준이며 함수 실행을 PID별로 귀속한 증명은 아니다.

## 규칙 동등성·제약·재전송

[최종 실행 49364622224](https://github.com/Yu-HsH/wiki/actions/runs/49364622224), 기준 `f6670fcd4d7e6ffd12c5ae3a397a48bfc06cb334`.

- 43상황 × 4조건 = 172실행, 기존 대비 129대조 PASS. 83테이블·전역 sequence 1개, 실제 게임 시각/대상/보상/상태/순서 비교. 새 UUID는 관계를 유지한 일대일 치환, 감사 시각만 실행구간 검증 뒤 정규화한다.
- 지연 FK 등 `SET CONSTRAINTS ALL IMMEDIATE` 검사 172/172 PASS. inner-handler 비교의 synthetic parent receipt는 별도 savepoint 안에서만 만든 뒤 롤백해 비교 결과를 변경하지 않는다.
- 첫/둘째 후보 부재, 둘째 effect exception, 일반/약화 성공·실패, 아이템 종류·버전·소유권·입력 거절, 보호/기절/검열/기한 도래·미도래 공격 등 포함. 후보 목록 8상태 일치.
- 비교기 결함 주입 자체 검사 23개 PASS. trial3 원자료에 대한 독립 Python 대조 129/129, 테이블 hash 1,520·행 hash 15,328·receipt payload hash 5,832 재검증. 반복 누적 수치다. trial3 실제 선택 효과 10종이며 이후 실행은 자연 부모 추첨에 따라 선택 coverage가 달라진다.
- 앞선 실제 RPC replay 2건은 우연히 모두 실패 추첨이므로 성공 경로 보완이 필요했다. 최종 검사는 모든 4조건에서 효과 1개 성공·2개 성공·실패 12조합을 채웠다. 최초 요청 17회 각각 같은 요청 replay·다른 payload 재사용 거절·83테이블 지문 및 sequence 불변 PASS. 원래 entropy를 사용하고 각 조건 최대 32회로 한정한다.
- 전체 source/meta/ACL 복원 후 원본 함수 285개 일치, 임시 스택 정리 성공.

## 보존한 실패

- 49358827424 / 7f468a2: 원본 17호출 뒤 설치 guard의 오래된 router hash 불일치. 비교 제외.
- 49360205297 / b5548a6: RLM/RLP 두 작업 모두 동일 source guard에서 중단. 비교 제외.
- 최신 migration 변환을 다시 대조해 정확한 hash로 수정했고 보호 검사는 유지했다. 처음 오류가 cleanup에서 덮이는 하니스도 primary SQL 진단을 보존하도록 고쳤다. 실패 ZIP도 증거 묶음에 보존했다.
- 49361271494 이후 후보 SQL은 동일하다. 후속 커밋은 두 방 하니스 source-count/receipt 검증, deferred FK, 성공 replay coverage를 보강했다.

## 남은 P0와 후속 판단

1. A를 latency 개선 후보로 분리 유지한다. B는 일관된 추가 효과가 없어 채택 보류.
2. 메모리는 **미해결**. 연결 수를 낮춘 표본의 낮은 peak와 코드 경량화의 메모리 효과를 구분한다. 모든 pool PID가 같은 무거운 경로를 거친 조건과 장시간·더 많은 총인원 검사가 필요하다.
3. 다음 코드 가설은 (a) 수동/자동 dispatcher 공통 본체 공유, (b) 후보 가능 여부를 read-only로 판정해 선택된 효과만 실제 실행이다. (a)는 수백 줄 공통 코드가 있지만 timestamp·R14·권한·허용 명령 차이를 보존해야 한다. (b)는 실제 경기에서 모든 아이템을 사용하면 하위 함수가 결국 로드될 수 있다. 둘 다 이번 절감 실측에 포함되지 않았고, 캐시의 함수별 기여도부터 좁혀야 한다.
4. 원본 migration 수정, 운영 pool 변경, prod apply/merge/deploy는 하지 않았다. 이 문서는 그 승인 요청도 아니다.

## 증거 파일

- `Wiki_Race_Roulette_Optimization_2026-12-15.html`: 방법·전수 표·해석·실패·제한 포함 보고서.
- `Wiki_Race_Roulette_Optimization_Evidence_2026-12-15.zip`: GitHub 원본 ZIP과 SHA-256, 재검산 Python/JSON, 독립 감사, 그림. 코드 저장소 자체는 중복 저장하지 않는다.
- 재계산: `python analysis/recompute.py`. 독립 감사: `python analysis/unpack_raw.py`, `python results-audit.py`, `python multiroom-audit.py`.
