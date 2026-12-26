---
name: DiagBill Employees and Payroll
description: Use when changing employee records, shifts, roster, attendance, salary structures, payroll calculations, payslips, salary payment marking, or the Employees module visibility/licensing.
---

# OmniMed Core Employees and Payroll

The `employees` module lives under **Staff → Employees** (`/employees`). It is a licensed module
included in all standard editions and available in Custom licences; administrators can still hide or
show it in **Settings → Modules & logo**.

## Read first

- `../../../src/db/payroll.ts` — all business rules and calculations
- `../../../src/pages/Employees.tsx` — directory, salary structure, roster, attendance and payroll tabs
- `../../../src/db/schema.ts` — migration 30 (current schema 30)
- `../../../src/db/types.ts` — employee/shift/attendance/payslip row types
- `../../../src/app/modules.ts`, `../../../src/licensing/types.ts`, `../../../license-portal/server.mjs`
- `../../../docs/product-capabilities.md`, `../../../docs/licensing-and-editions.md`

## Role and read-only rules

- Operators: manage non-salary employee fields, shift templates, roster and attendance.
- Administrators only: salary structures, payroll preview/finalisation, per-run adjustments,
  payslips/payslip printing? (payslip viewing/printing is inside Payroll tab, admin-only),
  marking payslips paid, and bank/statutory employee fields.
- Monitor build and post-grace licence mode (`useMonitor().monitor`) hide every write control while
  keeping viewing and payslip printing. `employees` is in `READ_ONLY_MODULES`.
- Salary payments are tracked in payroll only. Do **not** post payslips into the Expenses table or
  cash-profit dashboard without an explicit new owner decision.

## Data model invariants

- Schema 30 tables: `shifts`, `employees`, `salary_structures`, `salary_components`,
  `employee_roster`, `attendance`, `payroll_adjustments`, `payroll_runs`, `payslips`. Every table
  is tenant-scoped and listed in `TENANT_TABLES` (also in both local self-heal lists).
- Dates are local `YYYY-MM-DD` strings; months are `YYYY-MM`; timestamps (`paid_at`,
  `finalized_at`, audit) are epoch ms. Money is integer paise.
- Employee code is optional but unique case-insensitively when entered, per tenant and ignoring
  deleted rows. Department is flexible free text with suggestions.
- Shifts support overnight timing (`end <= start` adds 24h), break minutes and any set of weekly
  off weekdays (`weekly_off_days` JSON array, 0=Sun … 6=Sat).
- Roster rows: `shift_id` non-empty = shift override; empty string = **OFF**; no row = follow the
  employee's default shift and its weekly-off days.
- Attendance statuses: `present`, `absent`, `half_day`, `paid_leave`, `unpaid_leave`, `weekly_off`,
  `holiday`. Missing attendance on a scheduled off day = weekly off; missing on a working day =
  unmarked (treated as LOP and warned). `fillUnmarkedPresent` skips scheduled off days and stores
  empty `shift_id` so later roster changes apply to the hours until an explicit cell save snapshots
  a shift.
- Worked minutes: explicit `worked_minutes` wins; else check-in/check-out difference when both
  given; else for hourly `resolveWorkedMinutes` derives present=shift duration, half=half shift,
  paid leave=shift duration, others 0. Overnight check-in/out pairs are not inferred from times;
  use the shift template or enter minutes explicitly.
- Salary structures are effective-dated per employee; components are matched by employee +
  effective date. Editing an existing effective date replaces its components (soft-deleted).
  Components: `fixed` amount or `percent` of earned base, `earning` or `deduction`.
- Pay calculations (keep a dedicated formula test if changing):
  - Monthly: `paidUnits = present + 0.5*half + paid_leave + weekly_off + holiday`; base earned =
    `round(base * paidUnits / calendarDaysInMonth)`.
  - Daily: `paidUnits = present + 0.5*half + paid_leave`; base earned = `round(dayWage * paidUnits)`.
  - Hourly: base earned = `round(hourlyWage * workedMinutes / 60)`; `paidUnits` is hours (2 dp).
  - Overtime = `round(overtimeMinutes * overtimeRatePaise / 60)` when rate > 0.
  - Percent components apply to earned base (`round(baseEarned * percentBp / 10000)`); fixed
    earning/deduction components apply in full. Fixed adjustments add/remove after components.
  - Net = gross − deductions. Finalisation blocks rows with net < 0 or missing salary structure.
- Payroll finalisation snapshots payslips (`earnings_json`, `deductions_json`, paid units, worked
  and overtime minutes, gross/deductions/net). After finalisation the month is locked: attendance,
  roster, monthly adjustments and salary structures effective in that month must reject writes.
- Paid payslips are append-only: `paid_at`/`payment_mode`/`payment_reference`/`payment_note` can be
  set once by an administrator and cannot be cleared or marked again. Corrections belong to a
  later month's adjustments.
- Audit actions: `employee.create/update`, `shift.create/update`, `salary.structure.save`,
  `roster.update/bulk_assign/clear_month`, `attendance.mark/clear/bulk_present`,
  `payroll.adjustment.add/remove`, `payroll.finalize`, `payroll.payslip.paid`.

## What is not implemented

No PF/ESI/professional-tax/TDS statutory filing, challans or returns; no biometric/device import;
no leave requests/balances or approvals; no loans/advances ledger beyond monthly adjustments; no
full HRMS (recruitment, appraisal, gratuity/bonus, cost-centre allocation). Do not claim statutory
compliance or auto-posting into Expenses.

## Minimum acceptance flows

- Monthly employee with roster/default shift + weekly off, bulk present, absent/half-day overrides,
  overtime, percent/fixed components and monthly adjustments → amounts and payslip lines match.
- Daily wage employee pays only paid days (no weekly-off/holiday pay).
- Hourly employee uses shift hours (including an overnight shift) or explicit worked minutes.
- Missing salary structure blocks finalisation; after adding it, finalisation creates one payslip
  per eligible employee and locks attendance/roster/adjustments/salary for that month.
- Mark payslip paid persists mode/reference; second mark fails; audit events exist.
- Operator UI has no Salary buttons or Payroll tab and cannot open Payroll by URL role; operator can
  still edit non-salary fields, shifts, roster and attendance.
- Monitor/post-grace mode renders the page and payslip print but hides all write controls.

Run `npm run check`, both production builds, and Rust tests after changes.
