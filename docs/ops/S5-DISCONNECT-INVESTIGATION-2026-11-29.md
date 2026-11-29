# S5 group item disconnect investigation

## Scope and result

Baseline: `58705c8561caf0a7859651125f1ef235b2372271` (PR #70), inspected on
2026-11-29. Production project: `ctdpyrmitljgrcgfvndn`. All production inspection
was read-only: log queries, advisors, catalog definitions, row metadata and
statistics. No gameplay RPC, identity impersonation, production write, migration
or configuration change was executed for this investigation.

The reported room `C401884C8F11` suffered a server-side database timeout incident.
It was not only a client-side disconnected label. Database statement failures
were followed by PostgREST connection-pool acquisition failures and Realtime
subscription failures. The initial source of the database latency is not yet
proved. There is direct evidence that state reads waited on presence-row locks,
and that latency propagated into other reads and writes.

All user-facing times below are Korea Standard Time (UTC+09:00). The matching
room's scheduled start was `2026-11-29T02:49:20.070513Z`, or **11:49:20 KST**.
The screenshot filename was insufficient to determine the timezone; the room
record, session and matching API error window established the investigation
window.

## Observed incident evidence

Read-only Supabase log queries covered `2026-11-29T02:45:00Z` through
`2026-11-29T03:15:00Z` (**11:45–12:15 KST**). Counts below are project log counts
in that window, not deduplicated requests or a claim that each entry belongs to
the same room.

| Evidence | Count / observed value | Meaning |
| --- | ---: | --- |
| PostgreSQL `canceling statement due to statement timeout`, SQLSTATE `57014` | 54 | Actual database statements exceeded their timeout |
| PostgREST `PGRST003` | 7 | API requests could not acquire a pooled database connection in time |
| Realtime `IncreaseSubscriptionConnectionPool: Too many database timeouts` | 3 | The Realtime service also encountered database timeout pressure |
| Realtime subscription RPC `:timeout` | 2 | Subscription establishment was affected |
| PostgreSQL statement timeouts by minute, 11:52–11:56 KST | 5 / 9 / 12 / 19 / 9 | Matches the progressively worsening user report |

The PostgREST log stream also contains statement-timeout messages. They are not
added to the PostgreSQL count because they can represent the same failures.

### Discriminating log contexts

- **11:52:23.619 KST:** `act_group_items_product_v1` waited on the room tuple
  during `SELECT ... FROM ink_product.rooms ... FOR UPDATE`. It acquired the
  lock after approximately 1,958 ms. This demonstrates contention before the
  first recorded timeout; it does not identify the original holder's slow work.
- **11:52:44.704 KST:** the first statement timeout occurred while building
  `get_group_item_s4_state_v1`. The stack included `ink_s3_binding_v1` and
  `ink_s4_matches_v1` during SQL-function startup, followed by
  `read_match_state_v1_grant` and the public state wrapper. A stack location is
  where cancellation was observed; it is not a measurement of that subquery's
  elapsed cost.
- **11:52:51 KST onward:** concurrent state requests waited on the
  `ink_s3_presence_v1` primary-key conflict inside
  `read_match_state_v1_grant`. The log contains the existing
  `INSERT ... ON CONFLICT DO UPDATE ... WHERE observed_at < ... - interval
  '2 seconds'` statement. Suppressing the update with that `WHERE` does not
  prevent the conflicting row from being locked.
- **11:54–11:56 KST:** failures spread across room reads, due-work checks,
  state projections, item actions, hints, pool acquisition and Realtime.
  Presence-row lock waits are one observed part of this chain; most timeout
  stack contexts were not a presence lock operation.

The room roster marks an otherwise playing member as disconnected after its
stored presence is over 15 seconds old. Thus the screenshots can follow from
failed heartbeat transactions even when the browser still has a network
connection.

## Read-only runtime and statistics checks

Runtime at inspection was PostgreSQL `17.6.1.104`, project status
`ACTIVE_HEALTHY`. The health advisor returned no current lint. Neither proves
that the earlier incident window was healthy.

| Setting / statistic | Observed | Limit of inference |
| --- | --- | --- |
| `jit` | `off` | JIT is not supported as the cause by current configuration |
| `authenticated` / `authenticator` statement timeout | 8 seconds | Consistent with observed state timeouts and the client request timeout |
| `authenticator` lock timeout | 8 seconds | Lock waiting can occupy nearly the full request lifetime |
| `max_connections` | 60 | Does not reveal historical active connections or CPU usage |
| `pg_stat_statements.track` | `top` | Internal function SQL has no separate execution timing here |
| `track_functions` | `none` | Function self-time cannot be recovered from current function statistics |

Cumulative `pg_stat_statements` statistics (reset date
`2026-09-28T06:15:35.413592Z`, not just the incident) included:

| API statement | Calls | Mean execution | Maximum execution | Shared blocks read |
| --- | ---: | ---: | ---: | ---: |
| S5 item state | 1,359 | 254.9 ms | 7,836.6 ms | 0 |
| S5 room state, main normalized statement | 5,753 | 36.2 ms | 5,840.7 ms | 0 |
| S5 item action | 95 | 462.9 ms | 5,132.1 ms | 4 |

These aggregates include prior activity and are not per-room timings. Zero
shared-block reads for these state/room statements does not establish that all
system I/O was idle; it makes a missing cache for their ordinary table reads an
unsupported explanation.

The relevant production data was small at inspection: approximately 3 engine
sessions, 9 engine members, 409 receipts, 9 presence rows, 222 S5 snapshots and
31 S5 documents. Advisor missing-index notices exist, but these counts and
timeout contexts do not justify an index-only root-cause claim.

API log throughput did not demonstrate a sudden request-count spike. Before
the game, 11:46–11:48 KST had 243–257 edge log entries per minute; 11:50–11:51 had
149–197; the severe interval had 44–103. Failed requests are not consistently
represented in the edge stream, so these are observed log entries, not complete
arrival counts. Falling throughput is compatible with stuck requests and pool
exhaustion. Historical CPU/memory and exact per-query latency remain unknown.

## Code path that amplifies latency

Relevant code:

- `components/group-items-jungle/ProductGroupItemsRoute.jsx`: a room signal
  wakes the room reader and item-state listeners. Fallback is 750 ms and the
  connected heartbeat is 4,500 ms in the inspected baseline.
- `components/group-items-jungle/GroupItemsJungle.jsx`: an in-flight refresh
  coalesces another request but immediately runs the queued refresh in
  `finally`, including after a recoverable failure.
- `services/itemRaceRecovery.js`: the scoped reader coalesces concurrent work
  and can schedule one trailing read; there is no failure backoff in the
  inspected baseline.
- `supabase/migrations/20261120024414_group_items_s5.sql`:
  `read_match_state_v1_grant` and its legacy variant update presence before
  building a large state projection. The public state path reads state,
  advances due work, and can read state again in one transaction.
- `supabase/migrations/20261126142100_s5_lobby_and_recipient_followup.sql`:
  wrappers retain the public membership and scope checks. Match start creates
  engine members but does not seed every presence row.
- `supabase/migrations/20261127093952_s5_rematch_result_invitation.sql`: the
  roster's 15-second disconnected threshold uses stored presence timestamps.

The presence update is therefore not an independent heartbeat transaction.
Its lock can remain held while the same request assembles state and advances
the match. An overlapping request for the same participant can then wait for
that lock. Repeated requests during slow responses keep pressure on a service
that is already struggling. This is a demonstrated contention mechanism and a
reasonable mitigation target; it does not prove what first made the database
slow.

## Review candidate and validation required

`docs/ops/sql/s5_presence_contention.review.sql` is a review candidate, not an
applied production migration. The current candidate changes presence work only
inside the grant reader when `ink_product_engine.ink_s5_phase2_enabled_v1` is true:

1. If the existing heartbeat is less than two seconds old, return before
   taking a row lock.
2. Update an older existing row through `FOR UPDATE SKIP LOCKED`.
3. Preserve first-read creation, using a helper-local 25 ms lock timeout
   for a simultaneous initial insert or table lock. Only
   `lock_not_available` is caught. Other database errors propagate.
4. Keep the helper private to the existing owner. Preserve the legacy reader
   unchanged and retain the original UPSERT for grant rooms without phase2.
   Preserve room/actor checks, public signatures, item receipts and due-work order.

The initial candidate also changed the legacy reader. Independent review found
that non-phase2 supply eligibility uses presence within ten seconds, while its
latest-round-only supply processing differs from phase2 catch-up. Skipping a
heartbeat can therefore alter legacy eligibility and timing. Restricting only
by the grant reader name would not be enough: that reader also serves rooms
without phase2. The candidate was narrowed to the explicit phase2 policy check.

This is **not a production fix already applied or a validated migration**.
The 25 ms setting is a timeout per lock acquisition, not an upper bound for
the whole helper or public RPC. It intentionally allows a heartbeat to be skipped when
another transaction owns the row; the next successful read must refresh it.
The change still leaves successful presence writes inside the outer state
transaction, so it is a limited mitigation. It does not address CPU starvation,
other row-lock contention or duplicate state projection work if those are
material contributors.

Before promotion, run the pinned CLI `2.114.0` command
`npx supabase migration new s5_presence_contention` and copy the reviewed SQL to
the generated filename. This follows the repository's existing review-to-CLI
practice in `docs/ops/KION-EMOTES-PR2.md`; do not invent a migration timestamp.
Use an isolated database and explicit transactions for the candidate.

Required checks before deployment:

- Existing and absent presence rows: first read creates one, immediate reads
  do not change it, and later helper writes advance it. Do not infer global
  timestamp monotonicity across existing action dispatch from helper-only tests.
- Two connections: while one transaction holds a presence-row lock, a second
  helper call skips that row. A competing initial insert exercises the helper's
  per-lock timeout and leaves the caller transaction usable. The harness checks
  helper return within 500 ms, not an entire public state RPC time limit.
  Release the first transaction and confirm subsequent heartbeat recovery.
- Confirm the caller's `lock_timeout` is unchanged after both the success and
  caught-timeout paths; helper execution is denied to browser roles.
- Preserve outsider, wrong-room, wrong-epoch, terminal member, receipt replay,
  supply and attack-boundary tests. The current authority-before-advance order
  must remain intact.
- Exercise three independent players for at least the formerly failing
  duration, including sustained navigation and items, websocket loss,
  fallback, background/resume and retries. Record state/room latency, error
  counts and supply advancement; a mock-transport test is insufficient to
  establish database recovery.

No local PostgreSQL/Docker runtime was available during the initial investigation.
The user subsequently approved review-branch publication and isolated CI.
PR #71 at `f1dbf6e` ran PostgreSQL 17.6.1.158: the initial candidate applied,
its rollback regression passed, and all 41 pgTAP files / 1,728 assertions passed.
That result belongs to the initial, broader candidate. The second run at
`9642c61e7f1b3fb378dfe9d727ac9a177db46157`, also on 2026-11-29, separately passed
the phase2-only candidate, rollback probe, all 41 pgTAP files / 1,728 assertions,
and actual duel plus S5 3/4/8-player finish/rematch browser checks. The new
two-connection harness stopped at fixture creation: `ink_sessions_v1_test_only_check`
requires `test_only=false`. Correcting that fixture field does not change the
product SQL candidate. The third run at
`37c67219484d7ced423b3bf854a7a43a63c3e282` passed the full workflow, including
the corrected two-connection fixture and four-minute client recovery check.

The actual two-connection results were 0.940 ms for a recent heartbeat with no
retained row lock, 0.833 ms when skipping a locked stale row, and 25.477 ms for
an uncommitted competing first insert. The caller retained its 900 ms lock
timeout and a usable transaction; creation and later updates succeeded after
the other transaction released the lock. Browser roles could not invoke the
private helper. These are measurements of the helper under selected isolated
conditions, not a public RPC latency guarantee.

Three authenticated Chromium clients stayed active for 240.515 seconds. One
client received four injected 503/PGRST003 responses during a 15-second window.
All three were observed recovered 3.525 seconds after fault release, preserving
the article. Subsequent natural supply decisions advanced from round 3 through
round 10, then each player completed a real goal click, finish and rematch.
The measurement did not exercise sustained navigation or item attacks during
the hold, an 8-player long hold, WebSocket loss, background/resume, production
load, or the original database lock/pool exhaustion. See the SHA-specific
evidence in `docs/qa/WIKI-RACE-PR71-CI-2026-11-29.md`.
End-to-end production recovery remains unverified. Deployment requires the
separate production approval specified in `AGENTS.md` §1.

`docs/ops/sql/s5_presence_contention.verify.sql` is a direct, rollback-only
regression candidate for an empty, migrated **local** database. It checks
initial creation, no rewrite inside the throttle window, a stale heartbeat
refresh, caller timeout restoration, unchanged receipt/state counters,
outsider/session/binding denial and due supply progression. It requires an
explicit `app.s5_presence_review=local-only` setting and refuses a database
with existing S5 rooms, sessions or entry policies. It is not a concurrent
session test. `scripts/verify-s5-presence-concurrency-ci.mjs` separately tests
the helper with committed synthetic rows and two psql connections after the
ordinary suites, inside the fixed disposable Docker database. This does not
prove full public read/action projection consistency. The separate browser
check supports only its documented four-minute client-recovery scenario.

Initial local source verification on 2026-11-29, baseline `58705c8` plus the
then-uncommitted files, matched four original reader definitions (grant/legacy,
fresh/existing branches). The narrowed candidate replaces only the grant
heartbeat with a phase2 guard and preserves legacy function bytes. Source
matching is distinct from SQL execution and lock behavior verification.

## Reproducible read-only log queries

Use the project and exact UTC window above with the Supabase log query tool:

```sql
select source, event_message, count() as entries
from logs
where (source='postgres_logs'
       and event_message='canceling statement due to statement timeout')
   or (source='postgrest_logs' and position(event_message,'PGRST003')>0)
   or source='realtime_logs'
group by source,event_message
order by source,entries desc
```

```sql
select timestamp,event_message,log_attributes['parsed.context'] as context
from logs
where source='postgres_logs'
  and (position(event_message,'statement timeout')>0
       or position(event_message,'still waiting')>0)
order by timestamp
limit 100
```

The investigation inspected only function definitions and metadata for public
state RPCs. Do not execute a public state RPC as a supposedly read-only probe:
the inspected implementation writes presence and advances match state.
