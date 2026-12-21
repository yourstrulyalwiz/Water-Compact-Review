# Safe compact appends

For the 45-field v5.1 handoff, isolated rehearsal and accepted-action date updates, see [V51.md](V51.md).

These tools append data to the **existing active dataset**. They do not activate
datasets, change existing rows, create human reviews, or run schema migrations.
Never replace production with development data.

## October production batch completed — 2026-11-05

The authorized production data-only append completed and passed the existing
verification command. Production now contains **817 candidates, 14 documents,
and 242 review events** in the unchanged active dataset
`water-compacts-v5-baseline-01`. All predecessor row hashes across all 33 tables
match the fresh pre-append inventory, including all review decisions/comments.
The ten production PDF hashes were confirmed by the owner's deployed checker
report before applying. No schema change or UI change was made by this append.

Batch: `water-compacts-append-20261020-ten-countries-v1`.
Package fingerprint:
`70c2790c3fc07527eb8beac1062000a464d9e41547cd4a128018cf10f41e06e3`.
The post-append read-only plan returns `already-applied`, with no further additions.
Do not create a new batch key or modify the package to run it again.

Private evidence is retained under
`generated-artifacts/append-tests/production-approved/`: production PDF report,
fresh before/after inventories, preflight summary, apply/verify logs and
`completion.json`. The verified pre-append backup is archived in private storage
under `production-backups/2026-11-05T05-32-53-126Z/`.

The operational gates below record the procedure used, not outstanding blockers.
Future batches need a new manifest, a fresh target inventory and backup coverage.
The one-off backup rehearsal helper pins the original 252-candidate, single-batch
state and must not be run unchanged against this now-expanded production dataset.

## Package and assets

The October package is assembled at `source_package/append-20261020/`.
Originals are not in Git. All 51 package files are retained in private App Storage,
under `compact-append/<package fingerprint>` within the configured private directory.
The exact PDFs are materialized at the manifest's paths and copied by the existing
API build into `dist/documents/`; no new public storage route is introduced.

From the workspace root (pnpm filter commands run in `scripts/`):

```sh
pnpm --filter @workspace/scripts compact:v5:append:validate \
  --manifest ../source_package/append-20261020/append-manifest.json
pnpm --filter @workspace/scripts compact:v5:append:prepare \
  --manifest ../source_package/append-20261020/append-manifest.json
```

For a fresh checkout, restore into a new empty directory, then validate and prepare:

```sh
pnpm --filter @workspace/scripts compact:v5:append:restore \
  --expected-package-sha256 70c2790c3fc07527eb8beac1062000a464d9e41547cd4a128018cf10f41e06e3 \
  --output ../source_package/append-20261020
```

Do this **before building/publishing**. Missing PDFs block apply. Never publish a
checkout with only database rows and no PDF assets. Keep original file names and
SHA256SUMS.json unchanged. Future packages must use the same validated format,
new batch keys, unique countries/IDs and supported country constraints.

## Development

Apply `artifacts/api-server/migrations/004_compact_v5_append.sql` through the
development migration process only. It discovers the relevant constraint names,
extends country checks, permits multiple batches, and leaves immutable triggers
and data untouched. Original migration 003 is unchanged.

Run plan with an explicit dataset and a new private inventory file:

```sh
pnpm --filter @workspace/scripts compact:v5:append:plan \
  --manifest ../source_package/append-20261020/append-manifest.json \
  --environment development --dataset water-compacts-v5-baseline-01 \
  --inventory ../generated-artifacts/append-before.json
```

Review the database identity, existing batches, constraints, counts and proposed
deltas. Then use the same arguments with `compact:v5:append:apply`, adding:

```text
--expected-database <database name from plan>
--expected-package-sha256 <fingerprint from validate>
```

`compact:v5:append:verify` uses the same manifest, environment, dataset, inventory
and expected fingerprint. Verification compares all previously inventoried rows
by primary key and complete server-side row hash; it allows new rows, but never
modifications/removal of old rows. Inventories contain hashes, not review text.
Keep them private and retain them with the operational backup.

Apply is one transaction with a dataset advisory lock and active-pointer share
lock. Conflicts abort the batch. Deferred constraints and content checks run
before commit. A completed matching batch is verified and returns `already-applied`,
including after later human decisions and assessment revisions. Existing-country
overlap or a changed fingerprint requires investigation, never an upsert.

## Production approval gate — historical pre-append evidence

The owner reports applying migration 004 through the production SQL console.
Fresh read-only checks and the existing production plan on 2026-11-05 confirm
both provenance columns, the new unique batch index, removal of the single-batch
rule, all three 14-country checks, and the expanded candidate-ID pattern.
The active dataset remains `water-compacts-v5-baseline-01`, with 252 candidates,
four documents and 242 review events. The schema prerequisite is satisfied.
No production data append has been performed.

Fresh plan and complete-row preservation inventory:
`generated-artifacts/append-tests/production-resume/{plan.log,before.json}`.
The validated package proposes 565 candidates, 10 documents, 10 analysis runs,
723 evidence rows, 813 candidate/evidence links, 3,691 rectangles, 142
relationships, 615 crosswalks, 282 scan-log rows, 380 QA rows, and 565 initial
assessments. It creates no human reviews or comments.

A refreshed all-schema backup at 2026-11-05 05:32:53 UTC was archived privately
and restored into an isolated local database. All 33 complete-row inventories
and column/constraint/trigger/function definitions matched. Its inventory also
matches the fresh plan inventory. Ownership/grants were not certified.

Remaining gate: all ten local PDF hashes match; the latest successful production
build logs confirm copying source PDFs into `dist/documents/`. Authenticated
production PDF-byte availability remains unverified: requests to the private
production documents route receive a Replit sign-in redirect. Do not treat the
build log, workspace PDF checks, or login HTML as a deployed-PDF hash check.
See `PRODUCTION_APPEND_OPERATOR_CHECKS.md` for current evidence and owner commands.

The read-only `/api/append-readiness/october-2026` endpoint is now implemented
and locally verified against all ten bundled PDF hashes, independently of database
document rows. After publishing, use an authorized production browser to check
`ready: true` and `verified_documents: 10` with the pinned batch/package fingerprint.
Until that production result is obtained, the local endpoint result does not
resolve the production asset gate. The endpoint never triggers an import.

1. Confirm the deployed database/schema and API use the same active dataset.
2. Take an all-schema recoverable backup and test a restore in isolation; keep
   an access-controlled review export. Development restore tests are not a
   substitute for a production backup.
3. Recheck the live schema prerequisites. They now pass following the owner's
   schema operation; an empty Publish diff is no longer the append blocker.
   Never perform additional DDL from the append command, startup, or build.
4. Prepare and publish the code/assets separately, then check original countries
   and exact PDF route hashes. A login page with HTTP 200 is not a PDF check.
5. In an approved operator environment with the deployment's actual connection,
   explicitly configure `COMPACT_APPEND_TARGET_ENV=production`. Run `plan` with
   `--environment production`, checking the database identity and dataset.
6. After explicit approval, run **data-only** apply with the pinned inventory,
   database, fingerprint, `--production-approved --backup-restore-verified`.
   These flags attest operator approval/backup work; they do not create a backup.
7. Run verify and API/export/PDF smoke checks. No production connection is copied
   into source, logs, build commands, or this document.

Before commit, errors roll back. After commit, do not delete a batch or restore an
old backup over later reviews: use a separately reviewed roll-forward recovery.

## Tests performed

Full typecheck, frontend/API production builds, package checksums/source mapping,
and isolated PostgreSQL tests passed. The isolated database was restored from a
development dump, not from production. Tests cover failed-transaction rollback,
concurrent jobs, full append content, original-row preservation, repeat import
after later reviews/revisions, mismatched batch/target, and pagination beyond 500
including duplicate/network errors and legacy responses.

The integration test at `src/append/append.test.ts` deliberately uses only a
disposable localhost PostgreSQL database on port 55432 named `compact_append_test`.
Restore a fresh development fixture there and apply migration 004 before running:
`cd scripts && pnpm exec tsx src/append/append.test.ts`.
Never point it at production. Development highlight review passed; production
PDF acceptance and the production data-only apply remain operational gates.
The real-production backup restore and append rehearsal subsequently passed;
see `PRODUCTION_READINESS.md` for the evidence and remaining visual check.
