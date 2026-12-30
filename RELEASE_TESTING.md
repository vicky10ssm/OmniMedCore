# Release testing and database-safety gate

Last updated: 10 November 2026  
Applies to: every OmniMed Core Windows release  
Related: [PRE_RELEASE_CHECKLIST.md](PRE_RELEASE_CHECKLIST.md), [BACKUP_RESTORE.md](BACKUP_RESTORE.md), [ENCRYPTION.md](ENCRYPTION.md)

This document records the automated and manual checks used to protect the core SQLCipher database
across releases. Tick the release checklist only after these checks have run on the merged release
commit.

## 1. Automated release gate

Run from the repository root on the merged `main` commit:

```powershell
npm run check
npm run build
npm run build:monitor
cargo test --lib --locked --manifest-path src-tauri/Cargo.toml
```

After the release notes and checksum file are written, run the release-time documentation check:

```powershell
npm run check:docs:release
```

What each command covers:

| Command | Scope |
| --- | --- |
| `npm run check` | TypeScript typecheck, migration harness, tenant-scope lint, documentation consistency |
| `npm run check:docs` | Version/schema references, changelog entry, required documents and doc links |
| `npm run check:docs:release` | Release notes and checksum file for the current version |
| `npm run check:catalogue <json>` | Every exported test/parameter: duplicates, blank references, invalid or missing numeric limits |
| `npm run check:dashboard` | External Google dashboard kit: CSV/manifest validation, PII allowlist, fail-closed activation and no app coupling |
| `npm run build` | Production terminal bundle |
| `npm run build:monitor` | Read-only monitor bundle |
| `cargo test --lib` | SQLCipher, backup validation, snapshot retention, export safety, pre-upgrade backup |

CI (`.github/workflows/ci.yml`) runs `npm run check`, `cargo test --lib --locked`, `npm run build`
and `npm run build:monitor` on every pull request and push to `main`.

A red gate blocks the release. Do not sign or publish around a failure.

## 1a. Documentation gate

`npm run check:docs` runs as part of `npm run check` and fails when:

- `package.json`, `package-lock.json`, `Cargo.toml`, `Cargo.lock` and `tauri.conf.json` disagree on the
  version.
- The latest migration version in `src/db/schema.ts` does not match the documented schema version.
- `docs/README.md`, `docs/architecture.md`, `docs/productionization-plan.md`,
  `docs/deployment-and-readiness.md`, `PRODUCTION_COMMERCIAL_READINESS.md`, `LOCAL_CSV_EXPORT.md` or the
  test-catalogue skill carry stale version/schema references.
- The top `CHANGELOG.md` release heading does not match the current version.
- Required documents or documentation links are missing.

`npm run check:docs:release` additionally requires `release/v<version>/RELEASE_NOTES.md` and
`SHA256SUMS.txt`, and checks that the notes mention the version, schema/upgrade guidance and backup
instructions.

## 1b. Parameter catalogue audit

Command: `npm run check:catalogue <catalogue.json>`

The JSON is exported from a running app with
`.opencode/skills/diagbill-test-catalogue/scripts/export-catalogue.js`. The audit fails when:

- a pathology test has no parameter, or an X-ray has parameters
- a test code or name is duplicated, or a parameter name repeats within a test
- a parameter has a blank reference range
- `ref_min` is greater than `ref_max`
- a numeric parameter has a range-like reference (`7.35-7.45`, `<150`, `>90`, `-2 to +2`) but null limits

Warnings are limited to deliberate exceptions: fluid-specific differentials, IGF-1 chart references,
FiO2 room air and qualitative/method-specific numeric codes. A release must report **0 errors** and only
those known warnings. The audit also verifies the startup backfill on an upgraded database, because it
runs against the live catalogue rather than a source file.

## 1c. External Google dashboard kit

Command: `npm run check:dashboard`

The tests in `google-dashboard/test/` cover the read-only ingestion contract:

- strict CSV quoting, formula-guard removal and malformed-input rejection
- manifest path/table/header validation and row-count matching
- allowlist removal of patient names, notes and authentication secrets
- newest-snapshot selection, fail-closed table loading and idempotent activation
- a guard that the desktop sync source has no dashboard import, `fetch` call or cloud URL

Before deploying the kit, run a local dry run against a copy of the export folder:

```powershell
node google-dashboard/src/main.mjs --source local `
  --folder "%USERPROFILE%\My Drive\OmniMed Core\outbox\full-export" `
  --dry-run
```

The kit is external. Its failure or absence must never block an OmniMed Core release or change billing,
reporting, backups or the monitor.

## 2. Migration harness

Command: `npm run check:migrations`

It runs migrations against synthetic databases in `sql.js` and verifies:

| Scenario | Database risk covered |
| --- | --- |
| Migration versions strictly increasing | Duplicate or out-of-order migrations cannot ship |
| Fresh database: migrate + seed | New installations reach the current schema and seed data |
| Existing v2 database: upgrade in place | Old databases upgrade through every historical migration |
| Idempotent: migrate twice | Re-running migrations does not fail or duplicate data |
| Self-heal: partially applied migration | A half-applied upgrade is repaired on the next boot |
| Legacy rows adopted by the default tenant | Old unscoped rows remain visible after upgrade |
| Adoption uses `DEFAULT_TENANT_ID` | The repair migration uses the application's real tenant ID |
| No semicolons inside SQL comments | The statement splitter cannot cut SQL at the wrong point |
| Tolerant migration applies every statement | One failing `ALTER` does not silently skip later statements |
| Migration 25 pathologist seed | Legacy settings become catalogue rows exactly once |
| Migration 26 report date | Historically added `report_orders.report_date`; it was overwritten and is restored by migration 29 |
| Migration 27 referral source | Historical migration retained; schema 28 reverts the invoice columns |
| Migration 28 doctor type | Doctors gain `type`; legacy invoices lose the unused referral columns |
| Migration 29 restored report date | Fresh databases gain `report_orders.report_date`; upgraded databases keep the existing column |
| Migration 30 employees/payroll | Fresh and existing databases gain the nine tenant-scoped employee/shift/attendance/payroll tables |
| Migration 21 GST reset | Historical GST corrections remain deterministic |

The harness also checks that fresh databases have the expected starter test catalogue and that tenant
columns exist on every tenant-owned table.

## 3. Rust database and encryption tests

Command: `cargo test --lib --locked --manifest-path src-tauri/Cargo.toml`

Relevant tests:

| Test | Database risk covered |
| --- | --- |
| `sqlcipher_round_trip_and_plain_export` | A plaintext database can be exported to SQLCipher, reopened with the key and read back |
| `validation_rejects_missing_core_tables` | A backup missing required tables is rejected |
| `snapshot_retention_keeps_daily_weekly_monthly_sets` | Daily/weekly/monthly retention does not delete the wrong snapshots |
| `full_snapshot_is_tenant_scoped_and_omits_auth_secrets` | Full exports stay tenant-scoped and exclude password/TOTP data |
| `writes_a_new_unique_csv_and_never_overwrites` | Export files cannot overwrite earlier output |
| `rejects_path_traversal_and_malformed_filenames` | Export filenames cannot escape the target folder |
| `pre_upgrade_backup_copies_database_and_sidecars` | A version change copies the database plus WAL/SHM sidecars before opening |
| `pre_upgrade_backup_is_skipped_for_the_same_version` | Restarting the same version does not create duplicate backups |
| `first_run_with_an_existing_database_creates_an_unknown_backup` | The first release with the version marker also protects an existing file |
| `first_run_without_a_database_records_the_version` | A fresh install records the version without creating an empty backup |
| `version_change_without_a_database_records_the_version` | A version change with no database file does not fail startup |
| `dpapi_round_trip_protects_payload` / tamper test | Licence and runtime state remain DPAPI-protected |
| `clock_rollback_is_rejected` | Clock rollback protection still works |
| `machine_identity_smoke` | Hardware identity smoke test; hardware-dependent and marked ignored by default |
| `cached_identity_absorbs_wmi_fallback_switches` | Transient WMI timeout does not change a resolved Device ID |
| `preferred_identity_keeps_a_licence_issued_for_the_fallback` | A volume-serial licence stays selected when WMI later works |
| `identity_state_round_trip_is_dpapi_protected` | The stable identity cache is DPAPI-protected, not plain JSON |

## 4. Automatic database backups

The desktop app now has four independent protection layers.

### 4.1 Pre-upgrade backup

Location:

```text
%APPDATA%\in.medicore.desktop\Backups\
pre-upgrade-<from>-to-<to>-<epoch>.db
```

- Runs in Rust before the database is opened or encrypted/migrated.
- Copies the main database and its `-wal` / `-shm` sidecars.
- Triggers when the stored last-run version differs from the running app version.
- A missing version marker on an existing database is treated as `unknown` and still creates a backup,
  so the first release that introduces the marker is protected.
- If the copy fails, the database open fails with an error. The app does not continue into an
  unprotected upgrade.
- The last-run version marker is `last-run-version.txt` in the same application-data directory.

### 4.2 Pre-migration backup

- The TypeScript data layer checkpoints WAL and calls `backup_database` before applying a schema
  migration when the database schema is older than the current build.
- File pattern: `pre-migration-v<schema>-<epoch>.db`.
- This is a second safety net focused on schema changes.

### 4.3 Daily snapshots

- 7 daily, 4 weekly and 12 monthly encrypted snapshots while the app is open.
- Optional second copy to a user-selected USB/OneDrive folder.
- Retention applies only to `MediCore-daily-*`, `MediCore-weekly-*` and `MediCore-monthly-*`.
- Pre-upgrade, pre-migration and pre-restore copies are never deleted by that retention policy.

### 4.4 Pre-restore safety copy

- Before replacing the active database, restore writes `pre-restore-<epoch>.db`.
- Restore validates the selected file first: open check, `PRAGMA quick_check`, schema version and
  required core tables.
- A failure to copy the safety file now aborts the restore instead of being ignored.

## 5. Manual release verification

Run after the automated gate passes.

### 5.1 Documentation and release notes

1. Update `CHANGELOG.md` with the new version.
2. Update README, capability docs, architecture, backup/upgrade guidance and the relevant skills.
3. Write `release/v<version>/RELEASE_NOTES.md` with the version, schema/migration notes and backup
   instructions.
4. After the installers and `SHA256SUMS.txt` exist, run `npm run check:docs:release`.
5. Confirm the release notes describe how to roll back and where the pre-upgrade backup is written.

### 5.2 Build and signing

1. Build from the merged `main` commit, not a dirty worktree.
2. Confirm `package.json`, `tauri.conf.json` and the tag version match.
3. Build the NSIS and MSI installers.
4. Sign the app, NSIS installer and MSI.
5. Verify all signatures return `Valid` with thumbprint `1180CA1A9509C9E968DED5E4274C89410AC52584`.
6. Extract the MSI and verify the embedded `medicore.exe` signature and file version.

### 5.3 Install-over smoke test

1. Install the new build over the previous release.
2. Confirm the installed `ProductVersion` matches the release.
3. Launch the app and confirm it responds.
4. Confirm the database opens without a boot error.
5. Open the core screens and confirm data is present: Dashboard, Patients, Invoices, Samples, Reports,
   Tests & Packages, Pharmacy, Admissions, Expenses and Settings.
6. Confirm the current schema version is recorded in `meta.schema_version`.
7. As an administrator, create a bill with a past **Bill date**, confirm the saved invoice keeps that
   date, and confirm an amendment cannot change it. Confirm an operator cannot see or submit a past date.
8. Confirm new pathology and X-ray report orders carry the same `report_date`, print with that clinical
   date, and still store the actual release time in `reported_at`.
9. As an admin, change the report date from report entry and confirm all tests on that invoice update and
   `report.report_date` is audited. Confirm an operator has no report-date control.
10. Use **Save & enter results** and confirm Reports opens filtered to the invoice with both pathology and
   X-ray orders.
11. In Invoices, filter by each category and confirm mixed bills appear under every category they contain.
12. Create doctor, hospital and self-type entries in Doctors & hospitals; confirm billing labels and the
    invoice/report referrer follow the selected type. Confirm the invoice title reads **Invoice**.
13. Create an invoice with one pathology and one X-ray test; complete the pathology result, release and
    print it before the X-ray result exists.
14. As an operator, amend an invoice under the work-free rules and confirm the change saves.
15. On a fully paid invoice, apply a retrospective discount as an administrator so the new total is
    below the amount collected. Confirm the warning shows the refund amount, Save records a red
    **Refund** entry in Payments received, Paid equals the new total, and audit shows both
    `invoice.amend` (admin override) and `payment.refund`. Confirm an operator cannot save the same
    amendment.

16. Open **Hospital Services** under Hospital as an operator and as an administrator: add a service,
    edit its price/GST/SAC, reject a duplicate code, deactivate it and confirm it disappears from the
    admission bill's service dropdown, then reactivate it. Confirm audit events
    `hospital.service.create/update/deactivate/reactivate`, and that existing posted charges keep
    their recorded description and price. Confirm read-only monitor shows the list without write
    controls.
17. Fresh install: confirm **Hospital Services** already lists 47 starter services across Room,
    Nursing, Consultation, Procedure, Consumable and Other. Confirm the amber ₹0 notice appears, a
    ₹0 service shows the bill warning, editing a starter price persists after restart, and restarting
    the app does not duplicate services. On an existing install, confirm 47 starter services are added
    once without touching locally edited or deleted services.
18. **Employees module:** confirm **Employees** appears under Staff, is listed in Settings →
    Modules & logo and can be hidden/shown there (route blocks when hidden).
    - As an operator add/edit an employee (bank/statutory fields absent) and confirm you can create
      shifts (including an overnight shift), bulk-assign roster, mark attendance and use bulk mark
      present; confirm Salary buttons and the Payroll tab are absent.
    - As an administrator add effective-dated monthly, daily and hourly salary structures with
      fixed and % components, assign a roster override, mark attendance (present/absent/half day/
      paid leave/weekly off/holiday and overtime), add monthly earning/deduction adjustments, and
      verify the preview amounts and warnings.
    - Confirm finalisation is blocked when a salary structure is missing or deductions exceed gross;
      finalise payroll and confirm payslips are generated, attendance/roster/adjustments/salary are
      locked for the month, and the monthly Payslip prints on centre letterhead with earnings,
      deductions, net pay and amount in words.
    - Mark a payslip paid (mode/reference/note); confirm it cannot be marked again, salary payments
      do not appear in Expenses, and audit events are written.
    - Confirm operator/monitor/post-grace read-only modes cannot edit attendance/payroll and that a
      pre-0.37 licence shows Employees as **Not licensed** until reissued.
19. **Multi-page pathology report header:** create or open a completed pathology report with enough
    parameters to span at least 3 A4 pages and print/print-to-PDF it. Confirm every page shows the
    complete header (centre name/logo/address/accreditation as configured, Report/Amended Report,
    invoice/version/date, patient details, referrer) plus the Investigation/Parameter, Result, Unit
    and Reference range column headings; confirm the disclaimer/signature appear only at the end, no
    parameters are missing, and pre-printed letterhead mode still repeats the non-identity header.
    Also confirm a doctor saved as “Dr. Name” prints as “Dr. Name”, never “Dr. Dr. Name”.

20. **Diagnostic revenue split:** as administrator open Dashboard → Diagnostics. Confirm **Money by
    diagnostic category** shows Pathology and X-ray Billed (invoices dated in period) and Collected
    (payments received in period) for the selected range. Verify a mixed Pathology + X-ray invoice
    splits proportionally by line value, a pathology-only and xray-only invoice land in their own
    rows, a cancelled invoice is excluded, and a retrospective refund on an x-ray bill reduces X-ray
    collected. Confirm custom non-pathology/non-X-ray categories appear under Other only when present,
    and bucket sums reconcile with diagnostics billed/collected.

### 5.4 Backup verification

1. Confirm the new `pre-upgrade-*.db` file exists in the backup folder after a version-changing launch.
2. On a test profile or disposable copy, validate the backup through **Settings → Device & sync →
   Backup & restore**.
3. Confirm the restored copy passes `PRAGMA quick_check` and retains invoice, patient and report counts.
4. Confirm a same-version restart does not create another pre-upgrade backup.
5. Delete disposable test backups after verification.

### 5.5 Release evidence

Record in the release notes or internal release record:

```text
Version:
Schema:
Commit:
Tag:
npm run check:
cargo test --lib:
Terminal build:
Monitor build:
Signatures:
Pre-upgrade backup filename:
Install-over version:
Smoke-test result:
```

## 6. Known limits

- CI uses synthetic databases, not a copy of a real production database.
- There is no automated table-by-table row-count diff between the previous and new release.
- The pre-upgrade backup protects the database file, not the Windows Credential Manager key. The key
  must remain available on the same Windows user profile.
- Daily snapshots and the pre-upgrade backup run only while the application is installed and started;
  they are not an OS-level scheduled service.
- The automatic backup is not a substitute for the customer's documented backup policy. Release notes
  still tell customers to take a backup before every upgrade.

## 7. Future hardening

1. Keep a fixture database from the previous release and upgrade a copy in CI with SQLCipher, then
   assert `quick_check`, schema version and core-table row counts.
2. Add a release command such as `npm run db:rehearse -- <backup-file>` to run the new build against a
   copy without touching the live database.
3. Add a table-by-table row-count and checksum comparison report to the release evidence.
