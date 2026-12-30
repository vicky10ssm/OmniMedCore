# OmniMed Core

**Diagnostics | Pharmacy | Hospital**

OmniMed Core is a modular, offline-first billing and care-operations application for diagnostic
centres, standalone pharmacies and small hospitals. It is one codebase with licensed editions and
tenant-scoped configuration.

> **Status: pilot / pre-production.** A Tauri Windows installer, SQLCipher encryption at rest,
> encrypted backup/restore and local CSV export are implemented for the pilot release. Windows hardware
> fingerprinting, DPAPI licence storage and clock-rollback high-water checks are implemented; the hosted
> licence portal and live ABDM exchange are not yet released. See the deployment and productionization
> documents before promising production availability.

## Editions

| Edition | Modules |
| --- | --- |
| Diagnostics | Patients, billing, invoices, dues, samples, reports, tests/packages, doctors, expenses, employees, compliance |
| Pharmacy | Patients, pharmacy, expenses, employees, compliance |
| Hospital | Patients, admissions, Hospital Services catalogue, generic IPD service billing, expenses, employees, compliance |
| Complete | All current modules |
| Custom | Vendor-approved module subset |

Staff/HR is flexible in both places: a licence includes Employees for all standard editions
(Custom can select it) and administrators can still switch the module off or on per clinic in
Settings → Modules & logo.

Effective modules are:

```text
licensed modules ∩ clinic-enabled modules
```

Disabling Employees in Settings hides it from navigation and blocks its routes; Dashboard and
Settings remain administrator-only. For Enabled modules, operators can manage employee records
(non-salary fields), shift templates, roster and attendance; salary structures, payroll runs,
payslips and salary payments are administrator-only. Terminal operators do not see the Dashboard,
Settings, Radiologists/Pathologists admin catalogues, Compliance or the Expenses profitability card.

## Current capabilities

- Patient registration, search and shared patient identity
- GST billing, invoices, payments, dues, bill amendment by operators and admins before lab work starts, cancellation and A4/80 mm printing; below-collected amendments are administrator-only and record the excess as a refund entry
- Doctors & hospitals catalogue with a **Type** field (Doctor, Hospital, Self / walk-in); billing and printed reports label the selection from that type
- **Save & enter results** opens both pathology and X-ray work for the new invoice
- Administrator-only back-dated bill date at creation; pathology and X-ray reports inherit the same clinical date, while actual release timestamps remain recorded
- Invoice list filters by status, period, search and diagnostic category, including package component categories
- Multi-test invoices can be printed as one combined report or one report per test; each completed pathology test can also print immediately from its row
- A4 reports and invoices can independently print with the built-in centre header or on the centre's own pre-printed letterhead with configurable margins
- Long A4 reports paginate across multiple pages without clipping or dropping parameters; the full pathology report header (letterhead, report details, patient details, referrer and column headings) repeats on every printed page
- Printed report signatures can be shown or hidden when the pre-printed stationery already carries the signature
- Test/package catalogue with GST and specimen metadata
- Broad starter library: 187 pathology tests and 43 X-ray/radiography exams, with editable prices and reference intervals
- 386 starter pathology parameter templates; every pathology test has a result parameter, filled reference intervals with numeric limits for Low/High flags, sex/age variants where relevant, and complex-report subfields
- Report parameters support printable sections; CBC separates Complete Blood Count from Differential Leucocyte Count, and other panels use clinical sections such as Bilirubin/Liver Enzymes/Proteins and Renal Profile/Electrolytes/Minerals
- 27 combined starter health-check packages combining pathology and X-ray tests
- Parameter-based pathology reporting with a sample-grouped **Bench**, inline accept/reject/recollect, batch accept/print, normal-only batch release, **Fill normal**, CSV/TSV analyser result import, amendment history, and **Release & print**
- X-ray/radiology reports with clinical history, findings, impression and configurable disclaimer,
  using administrator-uploaded radiologist signatures selected by the operator
- Sample accession, collection, receipt, acceptance/rejection and disposal
- Disposal is blocked until every linked test has complete entered results
- Hospital admissions, ward/bed, discharge summary, Hospital Services catalogue (47 starter services seeded at ₹0 for every tenant, editable locally) and generic IPD service charges/payments/printing
- Pharmacy medicine, batch/expiry stock, receipt, dispensing, GST receipt and cancellation
- Employees: staff directory, flexible shift templates (including overnight and multiple weekly-off days),
  monthly roster overrides and bulk assignment, attendance register (present/absent/half day/paid or
  unpaid leave/weekly off/holiday, optional in/out times, worked minutes and overtime), configurable
  effective-dated salary structures on monthly/daily/hourly pay with fixed or percentage earnings and
  deductions, per-run adjustments, administrator-only payroll finalisation with payslips and
  append-only paid marking; operators manage non-salary employee details, shifts, roster and
  attendance; salary payments are tracked in payroll and are not posted to Expenses
- Expenses with multi-module attribution (Pathology, X-ray, Pharmacy, Hospital, General/shared), audit evidence and a read-only monitoring build
- Administrator dashboard with live local Overview, Billing, Diagnostics, Expenses, Pharmacy and Hospital views, preset 1/7/30/90-day and custom date ranges, dependency-free charts, CSV export and print
- Diagnostics tab includes **Money by diagnostic category**: Pathology vs X-ray billed and collected for the selected period; mixed pathology + X-ray bills are split proportionally by line value, package value is split equally across component tests, refunds reduce collected and cancelled bills are excluded
- Administrator-only Radiologists and Pathologists catalogues under Diagnostics; both support multiple people with scanned signatures, and the selected person is snapshotted onto the issued report
- SQLCipher-encrypted desktop database with the key held in Windows Credential Manager
- Automatic pre-upgrade and pre-migration database backups, plus daily encrypted snapshots with 7/4/12 retention, optional USB/OneDrive copy, manual backup and validated restore
- Signed Diagnostics/Pharmacy/Hospital/Complete/Custom licences with tenant/hardware fingerprint binding,
  DPAPI storage, clock high-water checks, 30-day grace and read-only mode after grace
- Vendor licence portal for issue, download, renewal and revocation
- Decoupled local CSV export into a Google Drive sync folder, with a sidebar badge showing the real pending CSV queue count
- Optional external Google dashboard kit (`google-dashboard/`) that validates exported full snapshots, loads an allowlisted reporting subset into BigQuery, and serves read-only Looker Studio views without changing or depending on the desktop app
- Unique transaction CSVs with masked patient IDs, local retry queue and no network calls
- Full daily/on-demand snapshots with one CSV per table, including patients and all business modules

Referral commissions are intentionally not offered. They are removed from navigation, doctor forms and
new invoice accrual because commission/inducement visibility can create compliance and ethics risk.

## Requirements

- Windows 10/11 64-bit for the target deployment
- Node.js **24.22.0** for development
- npm
- A modern browser for the development build
- WebView2 for the Tauri desktop build
- Rust stable MSVC and Visual Studio Build Tools for desktop compilation (see `DESKTOP_BUILD.md`)

Node versions are pinned in `.node-version` and `.nvmrc`.

## Setup

```powershell
cd C:\dev\medicore
npm ci
npm run dev
```

The development server prints the local URL. A production-style local preview:

```powershell
npm run build
npm run preview -- --port 4173 --host 127.0.0.1 --strictPort
```

First-run bootstrap credentials:

```text
admin / admin123
```

The app forces a password change on first sign-in. The synthetic demo seed is available only in DEV
through Settings → Modules & logo or `window.__diagbillSeedDemo()`.

## Checks and builds

```powershell
npm run check
npm run check:dashboard
npm run build
npm run build:monitor
```

`npm run check` covers TypeScript, migration scenarios, static tenant-scope checks and the external
Google-dashboard kit tests.

Run the parameter-catalogue audit against a JSON export from a running app:

```powershell
npm run check:catalogue -- <catalogue.json>
```

It fails on duplicate catalogue entries, blank references, invalid limits, or a numeric parameter whose
range-like reference has no numeric limits. See `RELEASE_TESTING.md` for the export workflow.

### Windows desktop build

The Tauri v2 desktop shell uses a native SQLCipher connection whose key is stored in Windows
Credential Manager. Rust/MSVC are required to build the native app/installer. Follow [DESKTOP_BUILD.md](DESKTOP_BUILD.md)
for prerequisites, verification and installer steps.

```powershell
npm run desktop:dev
npm run tauri build
```

Pushing a tag such as `v0.4.1` triggers `.github/workflows/release.yml`, which builds the Windows
installers and publishes them to GitHub Releases.

## Licence portal

```powershell
$env:MEDICORE_PORTAL_ADMIN_TOKEN = "use-a-long-random-secret"
npm run license:portal
```

Open `http://127.0.0.1:8787`. The portal is vendor-only and binds to localhost. It is not a public
customer portal and has not been hardened for internet exposure.

Environment template: `license-portal/.env.example`. The server reads process environment variables;
it does not automatically load `.env` files.

## Repository structure

```text
src/
  app/          runtime mode, branding, module configuration
  auth/         login, TOTP, password hashing
  db/           schema, migrations, persistence, billing, demo seed
  licensing/    signed licence verification and runtime entitlement
  pages/        terminal and shared application screens
  ui/           layout, navigation, route guards and UI kit
docs/           buyer, product, architecture, deployment and licensing documentation
src-tauri/      Tauri v2 shell, native SQLCipher commands and Windows bundle config
license-portal/ vendor licence administration portal
scripts/        migration, tenant-scope and build support checks
.opencode/      project-local agent skills and workflows
COMPLIANCE.md   NABL/ISO/ABDM evidence and gap matrix
FEATURE_DECISIONS.md  product decisions and build log
```

## Security and secrets

Never commit:

- `license-portal/keys/private-key.pem`
- `license-portal/data/licenses.json`
- `.env` files
- local databases or real patient data
- signing certificates or portal admin tokens

The private signing key belongs only to the vendor portal. The application ships only the public
verification key.

See [SECURITY.md](SECURITY.md).

## Documentation

- [docs/README.md](docs/README.md) — documentation map
- [docs/product-capabilities.md](docs/product-capabilities.md) — ready/pilot/unavailable features
- [docs/architecture.md](docs/architecture.md) - architecture and local export design
- [docs/licensing-and-editions.md](docs/licensing-and-editions.md) — editions, activation and grace
- [docs/licensing-process.md](docs/licensing-process.md) — sales-to-renewal operating procedure
- [docs/deployment-and-readiness.md](docs/deployment-and-readiness.md) — deployment gates
- [docs/productionization-plan.md](docs/productionization-plan.md) — production workstreams
- [PRODUCTION_COMMERCIAL_READINESS.md](PRODUCTION_COMMERCIAL_READINESS.md) - current done/pending status and commercial release gates
- [CLIENT_INSTALLATION_RUNBOOK.md](CLIENT_INSTALLATION_RUNBOOK.md) - end-to-end offline client installation, backup, local CSV export, acceptance and rollback
- [LOCAL_CSV_EXPORT.md](LOCAL_CSV_EXPORT.md) - Google Drive transaction outbox, full all-module snapshots, masking, secret exclusions and retry behavior
- [DASHBOARD.md](DASHBOARD.md) - in-app administrator dashboard metrics, views, export/print and limits
- [LETTERHEAD_PRINTING.md](LETTERHEAD_PRINTING.md) - printing A4 invoices and reports on pre-printed centre stationery
- [GOOGLE_DASHBOARD.md](GOOGLE_DASHBOARD.md) - optional external Google Sheets/BigQuery/Looker Studio dashboard on exported CSVs
- [BACKUP_RESTORE.md](BACKUP_RESTORE.md) - pre-upgrade/pre-migration backups, local snapshots, retention, optional USB/OneDrive copy and restore
- [RELEASE_TESTING.md](RELEASE_TESTING.md) - automated and manual database-safety gate run before every release
- [ENCRYPTION.md](ENCRYPTION.md) - SQLCipher, Windows Credential Manager key storage and migration
- [code-signing/README.md](code-signing/README.md) - local self-signed certificate and client trust setup
- [COMPLIANCE.md](COMPLIANCE.md) — compliance evidence and gaps

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) before changing code or data rules.

## Current limitations

- Locally self-signed NSIS/MSI installers have been built and verified; publicly trusted code signing, clean-machine acceptance and distribution are still pending
- Browser/development builds still use IndexedDB; the packaged desktop app uses SQLCipher
- Desktop snapshots are SQLCipher-encrypted, but key export/import and cross-machine restore are not yet
  implemented; the daily schedule runs only while the desktop app is open
- No cloud backup or unattended Windows scheduled backup task
- Licence storage is DPAPI-protected and hardware-bound on Windows; backend entitlement enforcement
  outside the desktop UI is still pending
- No hosted/hardened vendor portal
- Google Drive exports are one-way; they are not live sync, import, remote monitoring or backups
- Operational reporting is available in the in-app administrator dashboard; a Google Sheets/BigQuery/Looker Studio dashboard remains an optional external design for cross-centre, remote or archival reporting and is documented in [GOOGLE_DASHBOARD.md](GOOGLE_DASHBOARD.md)
- Full snapshots contain patient and clinical data; protect the Google Drive folder accordingly
- The export schedulers run only while the desktop app is open; they are not OS services
- No live ABDM/ABHA exchange
- No full HIS, insurance/TPA, nursing chart, pharmacy procurement or controlled-drug workflow
- No referral commissions
- Not a NABL-certified or ISO-certified product
