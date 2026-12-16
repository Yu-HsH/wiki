# S5 memory and latency release package

2026-12-16 KST. Source baseline: investigation commit `51832f29c2c443380fc94a0b61048998d5123dfc`.

This is a new release package for the selected A+C+D+E combination and the
state/trap/terminal/forced-frame prerequisites. It does not edit the old
local-only proposal scripts. It does not include candidate B, targeted-link F,
the investigation frontend memoization, API pool settings, or plan-mode changes.

## Exact scope

- Twelve existing functions retain their identities, owners, ACLs, signatures,
  security modes and settings. Their source changes; the four E policy
  functions also change language from SQL to PL/pgSQL.
- Four new helpers have the same names and definition bytes as the measured
  candidate. They are owned by `ink_product_owner`, are `SECURITY INVOKER`, and
  are not executable by PUBLIC, anon, authenticated or service_role. The trap
  first-choice helper retains its original SQL/STABLE characteristics; the
  other three are PL/pgSQL.
- The existing public wrapper remains `SECURITY DEFINER` and owner-only. No
  public signature or client EXECUTE privilege is added.
- All sixteen expected final `pg_get_functiondef` hashes match the previous
  runtime evidence. Helper names retaining `s5_ci_` preserve this identity;
  they do not install fault injection, fixed randomness, a test clock or new
  game rules.
- The forward and reverse bodies are static. The source builder runs locally
  without a database and rejects changed source/dependency hashes.

## Baseline and history

The current production catalog was queried read-only on 2026-12-16. It has 78
migrations through `20261210160548`, PostgreSQL 17.6, and matches the captured
target definitions, D dependencies, owner membership and trigger contract.
`main` has only 75 migration files; it is not a complete DB78 replay baseline.
The isolated workflow supplies the already approved 76, 77 and hosted 78 files
before this package is considered.

The two names were created by Supabase CLI 2.114.0 `migration new`:

| State | Count | Last version | Version-list SHA-256 |
| --- | ---: | --- | --- |
| Baseline | 78 | 20261210160548 | 949489aefd53b986f83e0ad3196f10244f0a5295e1a886fa6de481842d0a0ac5 |
| Installed | 79 | 20261216124839 | b7097392a761a06ff24247c2b7a24eaf6bd55c31c9d701da79b7844228a58cdd |
| Restored | 80 | 20261216124842 | e917cf1a5a992569b0138b78da7ec3fccef77ceb5fb26734279bd897e25b73ec |

Neither SQL file writes migration history. The CLI records each successful
migration. Restore is a new forward migration: it reinstates the twelve DB78
definitions and removes the four helpers while keeping both history rows.
Apply and restore refuse a different history or a partially changed catalog.

## Atomicity and limited executor

Each file contains one atomic DO statement. The executor must be the ordinary,
non-superuser `postgres`, with the verified original owner membership:
`supabase_admin` granted ADMIN but neither INHERIT nor SET. The package first
validates all preconditions as postgres, then temporarily creates a separate
SET-only membership granted by postgres inside the atomic statement. It switches to
`ink_product_owner`, changes the exact definitions, resets the original role,
and removes only that newly granted membership. The existing public wrapper
requires CREATE on its schema even when the executor owns the function. The
baseline deliberately grants its owner only public USAGE. The package therefore
checks that the owner has no public CREATE and postgres has its grant option,
temporarily grants only public CREATE inside the same atomic statement, and
revokes it before commit. It compares all memberships, role definitions and
full schema ACLs with their exact pre-operation values. No public CREATE
capability is retained on either successful application or rollback.

The same statement verifies every affected function and reviewed dependency,
the unchanged application trigger contract, and the full existing function
catalog. Only the selected source fields and four language fields may differ;
only the four known helper OIDs may appear or disappear. Any mismatch aborts
the statement, including its DDL and temporary capability changes.

## Local rehearsal interface

All mutating JavaScript entry points require the exact disposable socket
container, unlinked project, approved investigation push workflow and absence
of remote DB credentials. They copy the checked SQL bytes to the local
migration directory and call the pinned CLI with `migration up --local`.

```bash
python3 scripts/s5-release-package-build.py
node scripts/s5-release-package.mjs apply --local-only
node scripts/s5-release-package.mjs verify --local-only
node scripts/s5-release-package.mjs restore --local-only
```

`S5_RELEASE_PACKAGE_MANIFEST` may only be
`server-proposals/s5-memory-latency-release-20261216/manifest.json`.
`S5_PACKAGE_NEGATIVE_PROBES=1` additionally checks an injected failure immediately
after the temporary public CREATE grant, a failure while running as the owner,
a failure just before transaction commit, and refusal to repeat each already
applied direction. Every failed transaction must leave
the complete function catalog, roles, schema privileges and history identical.
The actual migration bytes are not modified by these probes.

The read-only `assertInstalledReleasePackage(container)` export verifies the
installed 79-row history, exact twelve changed definitions and four helpers,
all 45 dependency records, trigger contract, ACLs and role capability cleanup.
It returns stable package/manifest/history identities for the browser and
controlled-load runners. Verifying at workload boundaries avoids synchronous
diagnostic queries during measured request bursts.

## Evidence and release status

The authoring manifest proves source identity, not successful execution of this
new migration package. The workflow must record real 78→79→80 application,
rollback probes, regression results and browser/load results before the package
is called verified. The ordinary main frontend is used for browser validation.
The earlier natural mixed-item pool4 coverage hold remains in force; no new
package or source check can turn that older run into a pass.

This directory has not been applied to production. No operating pool setting,
shared buffer, game timing, item selection or active match data is changed by
the package authoring work.

## First package rehearsal failure retained

Actions run `49803342529`, source `c97fd401a7aa88921e6d5dc688173a6ccf733e64`,
failed before the first migration committed. PCK reached the public wrapper
replacement while executing as `ink_product_owner` and PostgreSQL returned
`permission denied for schema public`. The earlier restricted-role rehearsal
had covered the private state/trap functions; it had not packaged the terminal
public wrapper under that role. P4S/P6S likewise stopped at package application
and do not provide performance results. The original failure artifacts remain
separate. The corrective package change is the scoped, fully reversed schema
capability above; all sixteen product-function definition hashes are unchanged.
