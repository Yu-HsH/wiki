# Defense inventory cap — frontend work and independent v4 source review

## Scope and status

- Worktree: `/workspace/scratch/a07c793a5025/wiki-defense-cap` on baseline `a29ccd381c4391b524439c5b833d8b4b3c3d20dc`.
- Reviewed policy: `docs/qa/DEFENSE-INVENTORY-POLICY-2026-11-29.md`, D01–D16.
- Independently reviewed `server-proposals/defense-inventory-cap-20261130/v4-candidate.sql` without changing it. No blocking source defect found in the acquisition boundaries or frontend contract.
- Frontend/helper/DOM changes are present in the shared worktree. Focused missing v4 SQL regression cases were added at the implementation agent's request, then ownership returned.
- Actual SQL application, pgTAP, real two-connection serialization and authenticated browser evidence remain the CI/release gate. This report does not claim those passed locally.

## Frontend contract

New `utils/defenseInventoryPolicy.js` derives choices from current unused slotted grants. It enables the cap only for exact `inventoryPolicy === 'defense-cap-v1'`; omitted/unknown policy preserves old UI behavior. The defense group is `parry`, `shield`, `correction`; `undo` remains exploration. Tiers do not affect counting.

New `components/wiki-race/race/ItemRewardActions.jsx` is shared by `pages/DuelV4Page.jsx` and `components/group-items-jungle/Phase2Panels.jsx`.

- One defense + empty slot + defense reward: free-slot claim disabled, existing defense replacement enabled and explained.
- Defense + nondefense + defense reward: only the existing defense is a valid replacement.
- Legacy two defenses + defense reward: every new-defense claim/replacement disabled; existing items remain intact and usable.
- Legacy two defenses + nondefense reward: explicit replacement remains possible.
- Discard remains available; expired/FIFO/version handling is preserved by the existing parent/controller contracts.
- Disabled choices reference their explanatory rule with `aria-describedby`; no new overlay, request or polling was added.

Stable browser selectors:

```css
[data-testid="item-reward-actions"]
[data-reward-action="claim"]
[data-reward-action="replace"][data-replace-grant-id="<actual grant id>"]
[data-reward-action="discard"]
```

Both modes explicitly map `DEFENSE_LIMIT_REACHED` to the defense rule message. It is a domain rejection, not a connection error.

S5 `s5UiContract.js` reads the marker from actor-state `body.inventoryPolicy` only when `body.phase2Policy === true`. `authoritySession.js:175–185` replaces current state only from a decoded full state response. Its short receipts at `187–192,291–306` are returned separately. `GroupItemsJungle.jsx:343–368` stores the receipt separately and refreshes state. A short receipt therefore does not erase the inventory policy marker.

## Independent v4 source conclusions

| Concern | Finding and evidence |
| --- | --- |
| Final claim atomicity | Candidate `108–123` changes replacement debit to an ownership-checked slot read, tests feasibility excluding only that validated replacement, then consumes and delivers. Original `resolve_duel_v4_reward` in `20261120113647_duel_v4_reward_queue.sql:272–310` retains room `FOR UPDATE`, membership, FIFO, lifetime, inventory token and request replay checks. A defense conflict returns a domain receipt before debit. |
| Legacy two-defense replacement | `defense_held` excludes at most the one explicit grant (`v4-candidate.sql:5–17`). Another held defense still blocks a new defense. Nondefense bypasses the cap. No backfill/delete/retiering of old grants exists. |
| Automatic FIFO delivery | Candidate `94–106` applies a final insertion guard and exits automatic delivery on a conflicting disclosed head. It neither throws from the ordinary automatic loop nor skips the head or redraws its identity. |
| Regular supply | Candidate `68–72` filters the original eligible catalog before selection. Original supply round/timing/slot and modifier consumption code at `20261120104117_duel_items_v4.sql:183–207` is retained. |
| Thief with no eligible target | Candidate `74–78` adds eligibility beside the existing effective-tier filter. Original activation `20261120104117_duel_items_v4.sql:686–697` rejects no candidate before the success roll and before either source or thief consumption. Normal thief still accepts any target tier; enhanced/weakened still require a matching effective tier. |
| Thief atomicity and replay | Public `act_duel_v4` retains the room lock and request receipt; its `run_command` domain exception block rolls back activation changes (`20261120104117_duel_items_v4.sql:918–957`). Existing tick/presence advancement still follows its original rules. |
| Roulette pool and weights | Candidate `19–37` delegates unchanged when unrestricted. When defense is ineligible, it retains relative nondefense category weights `25:25:10:15`; weakened retains only attack/exploration at `1:1`. Passing the first draw as `excluded` blocks the entire defense group on draw two if draw one was defense, and still excludes the identical first item otherwise. Original success probability and returned reward tiers at `20261120113647_duel_v4_reward_queue.sql:177–208` are unchanged. |
| Enhanced shield rewards | Both attack and trap branches use the recipient-aware draw (`v4-candidate.sql:87–92`). Existing one-origin candidate deduplication remains in `offer_rewards`. Active effects are not counted as inventory. |
| Automatic temporary grants | No table-wide insertion constraint was introduced. The original `automatic_effect` creates and consumes a temporary grant in one transaction and remains eligible while another defense is held. Only lasting rewards use the final acquisition guard. |
| Lock order | Both normal actions/state advancement and explicit reward claim retain the existing room lock before mutation. Source supports serialization; actual two-connection lock-wait evidence is still required for D13. |
| Privileges and rollback | New helpers revoke public/anon/authenticated/service-role execute. Patch helper requires each expected snippet exactly once and checks existing owner/ACL/security/search-path/volatility/parallel metadata before/after replacement (`v4-candidate.sql:39–66`). All original migration files remain untouched. Runtime restore/ACL checks remain CI responsibility. |

## Focused SQL regression additions

In `server-proposals/defense-inventory-cap-20261130/v4-regression.sql`:

- `127–130`: actual public weakened roulette with held defense; two distinct normal-tier rewards only from attack/exploration.
- `147–174`: actual public thief for normal/enhanced/weakened; mismatched-tier nondefense rejection for enhanced/weakened with no debit; normal can transfer weakened nondefense; exact source ID/effective tier; successful request replay does not consume twice.
- `183–185`: same request ID with changed replacement payload raises `22023 / REQUEST_ID_REUSED` and leaves the bag/card unchanged.
- `241–256`: actual enhanced roulette eligibility probes with a held defense; one or two committed automatic children; all child grants consumed; every newly created grant is attributable to a committed child or delivered reward, so rolled-back probes leave no grants; two enhanced nondefense rewards and only one lasting defense.
- `258–262`: expired reward rejects before consuming an explicitly selected defense replacement.

Every pgTAP assertion is emitted via `SELECT` or `RETURN NEXT`; none is hidden in `PERFORM`. Existing `no_plan()` and transaction rollback remain.

## Local validation evidence

1. `node --test tests/defenseInventoryPolicy.test.js tests/s5ItemActions.test.js` — **11/11 passed** (8 new policy/contract tests + 3 existing S5 action tests).
2. Exact DOM command:

   ```sh
   WIKI_REVIEW_DOM_MODULE=/workspace/scratch/a07c793a5025/recovery-test-runtime/node_modules/jsdom/lib/api.js node tests/defenseInventoryPolicy.dom.mjs
   ```

   **11/11 passed**, including final accessibility changes. It bundles actual source, mounts real React components, clicks the permitted/blocked actions and checks actual callback payloads. It covers actual S5 phase-2 rendering and legacy gating. It does not claim real layout or DB behavior.

   Artifact: `/workspace/scratch/a07c793a5025/wiki-defense-cap/.temp/defense-inventory-cap/reward-actions-dom-results.json`.

3. `npm run build` — passed, Vite 8.3.8 / 401 modules / 829ms; existing large chunk and react-router `use client` warnings remain. This build preceded the final small `useId`/`aria-describedby` addition, which the final DOM run compiled; final CI build should cover the combined head.
4. `git diff --check` — passed after frontend and focused SQL-test additions.

Local `node_modules -> ../wiki/node_modules` is an untracked task-created symlink, retained only for the tooling environment. Do not stage it.

## Remaining release evidence

- Apply both candidates on disposable database and run newly extended v4 + S5 regressions, including base suites.
- D13 actual two-client lock contention in both relevant orders and no duplicate lasting defense / partial debit.
- Real authenticated v4 two-user and S5 three-user browser paths using the stable selectors above.
- Verify candidate restore, existing RPC owners/ACL/search paths and original non-policy mode behavior.
- Build and tests on the final combined commit, not only this uncommitted intermediate worktree.

No production mutation, commit or push was performed by this agent.
