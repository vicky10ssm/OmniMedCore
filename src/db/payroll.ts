// Employees, shifts, attendance and payroll calculations.
//
// Money is stored as integer paise. Payroll is always snapshotted when a month
// is finalised; paid payslips are append-only (payments cannot be unmarked or
// edited). Salary payments are tracked here and intentionally not posted into
// the Expenses module (owner decision).

import type { DataSource } from "./index";
import { writeAudit } from "./audit";
import { getDeviceId, now, uuid } from "./helpers";
import { getCurrentTenantId, tenantAnd } from "./tenant";
import type {
  AttendanceRow,
  AttendanceStatus,
  EmployeeRosterRow,
  EmployeeRow,
  EmployeeStatus,
  EmploymentType,
  PayType,
  PayrollAdjustmentKind,
  PayrollAdjustmentRow,
  PayrollRunRow,
  PayslipLine,
  PayslipRow,
  SalaryComponentRow,
  SalaryStructureRow,
  ShiftRow,
} from "./types";

export const ATTENDANCE_STATUSES: {
  value: AttendanceStatus;
  label: string;
  short: string;
}[] = [
  { value: "present", label: "Present", short: "P" },
  { value: "absent", label: "Absent", short: "A" },
  { value: "half_day", label: "Half day", short: "½" },
  { value: "paid_leave", label: "Paid leave", short: "PL" },
  { value: "unpaid_leave", label: "Unpaid leave", short: "UL" },
  { value: "weekly_off", label: "Weekly off", short: "WO" },
  { value: "holiday", label: "Holiday", short: "H" },
];

export const PAY_TYPE_LABELS: Record<PayType, string> = {
  monthly: "Monthly",
  daily: "Daily wage",
  hourly: "Hourly",
};

export const EMPLOYMENT_TYPE_LABELS: Record<EmploymentType, string> = {
  full_time: "Full-time",
  part_time: "Part-time",
  contract: "Contract",
  intern: "Intern",
};

export const EMPLOYEE_STATUS_LABELS: Record<EmployeeStatus, string> = {
  active: "Active",
  inactive: "Inactive",
  left: "Left",
};

export const PAYSLIP_PAYMENT_MODES = ["bank", "cash", "upi", "card", "cheque"] as const;

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// ---------- date / month helpers ----------
export function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function localDateKey(ts = now()): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function parseMonth(month: string): { year: number; monthIndex: number; days: number } {
  const match = /^(\d{4})-(\d{2})$/.exec(month.trim());
  if (!match) throw new Error("Invalid month");
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  if (monthIndex < 0 || monthIndex > 11) throw new Error("Invalid month");
  return { year, monthIndex, days: new Date(year, monthIndex + 1, 0).getDate() };
}

export function monthLabel(month: string): string {
  const { year, monthIndex } = parseMonth(month);
  return new Date(year, monthIndex, 1).toLocaleDateString("en-IN", {
    month: "long",
    year: "numeric",
  });
}

export function todayMonth(): string {
  return localDateKey().slice(0, 7);
}

export function monthKeyOf(date: string): string {
  return date.slice(0, 7);
}

export function eachDateOfMonth(month: string): string[] {
  const { year, monthIndex, days } = parseMonth(month);
  const out: string[] = [];
  for (let day = 1; day <= days; day += 1) {
    out.push(`${year}-${pad2(monthIndex + 1)}-${pad2(day)}`);
  }
  return out;
}

export function weekdayOfDate(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d).getDay();
}

export function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

export function formatDateLabel(date: string): string {
  if (!isIsoDate(date)) return date || "—";
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

export function weekdayLabel(date: string): string {
  return DAY_NAMES[weekdayOfDate(date)] ?? "";
}

export const DAY_OPTIONS = DAY_NAMES.map((label, value) => ({ value, label }));

// ---------- shift helpers ----------
function parseTimeMinutes(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return hours * 60 + minutes;
}

export function shiftDurationMinutes(shift: {
  start_time: string;
  end_time: string;
  break_minutes: number;
}): number {
  const start = parseTimeMinutes(shift.start_time);
  const end = parseTimeMinutes(shift.end_time);
  if (start === null || end === null) return 0;
  let span = end - start;
  if (span <= 0) span += 24 * 60;
  return Math.max(0, span - Math.max(0, Number(shift.break_minutes) || 0));
}

export function parseWeeklyOffDays(value: string): number[] {
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) {
      return [...new Set(parsed.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6))];
    }
  } catch {
    // fall through
  }
  return [0];
}

export function weeklyOffLabel(value: string): string {
  const days = parseWeeklyOffDays(value);
  if (days.length === 0) return "No fixed weekly off";
  if (days.length === 7) return "All days off";
  return days.map((day) => DAY_NAMES[day]).join(", ");
}

export function formatHours(minutes: number): string {
  if (!minutes) return "0h";
  const hours = Math.floor(minutes / 60);
  const mins = Math.round(minutes % 60);
  return mins ? `${hours}h ${mins}m` : `${hours}h`;
}

export function formatDays(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

// ---------- employee / shift CRUD ----------
export interface EmployeeInput {
  id?: string;
  employeeCode: string;
  name: string;
  phone: string;
  email: string;
  address: string;
  gender: string;
  dateOfBirth: string;
  dateOfJoining: string;
  dateOfLeaving: string;
  department: string;
  designation: string;
  employmentType: EmploymentType;
  status: EmployeeStatus;
  defaultShiftId: string;
  bankName: string;
  bankAccount: string;
  ifsc: string;
  pan: string;
  uan: string;
  esiNumber: string;
  notes: string;
}

export async function saveEmployee(
  db: DataSource,
  input: EmployeeInput,
  userId: string
): Promise<{ id: string }> {
  const [tenantClause, tenantParams] = tenantAnd();
  const name = input.name.trim();
  const code = input.employeeCode.trim().toUpperCase();
  if (!name) throw new Error("Employee name is required");
  if (input.dateOfJoining && !isIsoDate(input.dateOfJoining)) {
    throw new Error("Invalid joining date");
  }
  if (input.dateOfLeaving && !isIsoDate(input.dateOfLeaving)) {
    throw new Error("Invalid leaving date");
  }
  if (input.dateOfBirth && !isIsoDate(input.dateOfBirth)) {
    throw new Error("Invalid date of birth");
  }
  if (
    input.dateOfJoining &&
    input.dateOfLeaving &&
    input.dateOfLeaving < input.dateOfJoining
  ) {
    throw new Error("Leaving date cannot be before joining date");
  }
  const status: EmployeeStatus = ["active", "inactive", "left"].includes(input.status)
    ? input.status
    : "active";
  const employmentType: EmploymentType = [
    "full_time",
    "part_time",
    "contract",
    "intern",
  ].includes(input.employmentType)
    ? input.employmentType
    : "full_time";

  if (code) {
    const duplicate = await db.get<{ id: string }>(
      `SELECT id FROM employees
       WHERE deleted = 0 AND upper(trim(employee_code)) = ? ${tenantClause}`,
      [code, ...tenantParams]
    );
    if (duplicate && duplicate.id !== input.id) {
      throw new Error("An employee with this code already exists");
    }
  }

  const ts = now();
  const tenantId = getCurrentTenantId();
  const deviceId = getDeviceId();
  const values = [
    code,
    name,
    input.phone.trim(),
    input.email.trim(),
    input.address.trim(),
    input.gender.trim(),
    input.dateOfBirth,
    input.dateOfJoining,
    input.dateOfLeaving,
    input.department.trim(),
    input.designation.trim(),
    employmentType,
    status,
    input.defaultShiftId,
    input.bankName.trim(),
    input.bankAccount.trim(),
    input.ifsc.trim().toUpperCase(),
    input.pan.trim().toUpperCase(),
    input.uan.trim(),
    input.esiNumber.trim(),
    input.notes.trim(),
  ];

  return db.tx(async () => {
    let id = input.id ?? "";
    if (id) {
      await db.run(
        `UPDATE employees
         SET employee_code = ?, name = ?, phone = ?, email = ?, address = ?,
             gender = ?, date_of_birth = ?, date_of_joining = ?, date_of_leaving = ?,
             department = ?, designation = ?, employment_type = ?, status = ?,
             default_shift_id = ?, bank_name = ?, bank_account = ?, ifsc = ?,
             pan = ?, uan = ?, esi_number = ?, notes = ?, updated_at = ?, dirty = 1
         WHERE id = ? ${tenantClause}`,
        [...values, ts, id, ...tenantParams]
      );
    } else {
      id = uuid();
      await db.run(
        `INSERT INTO employees
           (id, employee_code, name, phone, email, address, gender, date_of_birth,
            date_of_joining, date_of_leaving, department, designation, employment_type,
            status, default_shift_id, bank_name, bank_account, ifsc, pan, uan,
            esi_number, notes, created_at, updated_at, device_id, dirty, deleted, tenant_id)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,0,?)`,
        [id, ...values, ts, ts, deviceId, tenantId]
      );
    }
    await writeAudit(db, {
      userId,
      action: input.id ? "employee.update" : "employee.create",
      entity: "employee",
      entityId: id,
      detail: `${code ? `${code} · ` : ""}${name}${input.designation.trim() ? ` · ${input.designation.trim()}` : ""}${
        input.department.trim() ? ` · ${input.department.trim()}` : ""
      }`,
    });
    return { id };
  });
}

export interface ShiftInput {
  id?: string;
  name: string;
  startTime: string;
  endTime: string;
  breakMinutes: number;
  weeklyOffDays: number[];
  isActive: boolean;
  notes: string;
}

export async function saveShift(
  db: DataSource,
  input: ShiftInput,
  userId: string
): Promise<{ id: string }> {
  const [tenantClause, tenantParams] = tenantAnd();
  const name = input.name.trim();
  if (!name) throw new Error("Shift name is required");
  if (parseTimeMinutes(input.startTime) === null || parseTimeMinutes(input.endTime) === null) {
    throw new Error("Enter valid shift start and end times");
  }
  const breakMinutes = Math.max(0, Math.round(Number(input.breakMinutes) || 0));
  if (breakMinutes > 24 * 60) throw new Error("Break minutes are too large");
  const weeklyOffDays = [
    ...new Set(input.weeklyOffDays.filter((n) => Number.isInteger(n) && n >= 0 && n <= 6)),
  ].sort();
  const ts = now();
  return db.tx(async () => {
    let id = input.id ?? "";
    if (id) {
      await db.run(
        `UPDATE shifts
         SET name = ?, start_time = ?, end_time = ?, break_minutes = ?,
             weekly_off_days = ?, is_active = ?, notes = ?, updated_at = ?, dirty = 1
         WHERE id = ? ${tenantClause}`,
        [
          name,
          input.startTime.trim(),
          input.endTime.trim(),
          breakMinutes,
          JSON.stringify(weeklyOffDays),
          input.isActive ? 1 : 0,
          input.notes.trim(),
          ts,
          id,
          ...tenantParams,
        ]
      );
    } else {
      id = uuid();
      await db.run(
        `INSERT INTO shifts
           (id, name, start_time, end_time, break_minutes, weekly_off_days, is_active,
            notes, created_at, updated_at, device_id, dirty, deleted, tenant_id)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,1,0,?)`,
        [
          id,
          name,
          input.startTime.trim(),
          input.endTime.trim(),
          breakMinutes,
          JSON.stringify(weeklyOffDays),
          input.isActive ? 1 : 0,
          input.notes.trim(),
          ts,
          ts,
          getDeviceId(),
          getCurrentTenantId(),
        ]
      );
    }
    await writeAudit(db, {
      userId,
      action: input.id ? "shift.update" : "shift.create",
      entity: "shift",
      entityId: id,
      detail: `${name} · ${input.startTime}-${input.endTime} · break ${breakMinutes}m · off ${
        weeklyOffDays.length ? weeklyOffDays.map((d) => DAY_NAMES[d]).join("/") : "none"
      }${input.isActive ? "" : " · inactive"}`,
    });
    return { id };
  });
}

// ---------- salary structures ----------
export interface SalaryComponentInput {
  name: string;
  kind: PayrollAdjustmentKind;
  calcType: "fixed" | "percent";
  amountPaise: number;
  percentBp: number;
}

export interface SalaryStructureInput {
  employeeId: string;
  effectiveFrom: string;
  payType: PayType;
  basePayPaise: number;
  overtimeRatePaise: number;
  notes: string;
  components: SalaryComponentInput[];
}

export interface SalaryStructureWithComponents extends SalaryStructureRow {
  components: SalaryComponentRow[];
}

export async function listSalaryHistory(
  db: DataSource,
  employeeId: string
): Promise<SalaryStructureWithComponents[]> {
  const [tenantClause, tenantParams] = tenantAnd();
  const structures = await db.all<SalaryStructureRow>(
    `SELECT * FROM salary_structures
     WHERE employee_id = ? AND deleted = 0 ${tenantClause}
     ORDER BY effective_from DESC, created_at DESC`,
    [employeeId, ...tenantParams]
  );
  const components = await db.all<SalaryComponentRow>(
    `SELECT * FROM salary_components
     WHERE employee_id = ? AND deleted = 0 ${tenantClause}
     ORDER BY sort_order, created_at`,
    [employeeId, ...tenantParams]
  );
  return structures.map((structure) => ({
    ...structure,
    components: components.filter(
      (component) => component.effective_from === structure.effective_from
    ),
  }));
}

export async function isMonthFinalized(db: DataSource, month: string): Promise<boolean> {
  const [tenantClause, tenantParams] = tenantAnd();
  const row = await db.get<{ id: string }>(
    `SELECT id FROM payroll_runs WHERE month = ? AND deleted = 0 ${tenantClause} LIMIT 1`,
    [month, ...tenantParams]
  );
  return Boolean(row);
}

export async function saveSalaryStructure(
  db: DataSource,
  input: SalaryStructureInput,
  userId: string
): Promise<{ id: string }> {
  const [tenantClause, tenantParams] = tenantAnd();
  if (!input.employeeId) throw new Error("Select an employee");
  if (!isIsoDate(input.effectiveFrom)) throw new Error("Effective date is required");
  const payType: PayType = ["monthly", "daily", "hourly"].includes(input.payType)
    ? input.payType
    : "monthly";
  const base = Math.max(0, Math.round(Number(input.basePayPaise) || 0));
  const overtime = Math.max(0, Math.round(Number(input.overtimeRatePaise) || 0));
  if (Number.isNaN(base) || Number.isNaN(overtime)) throw new Error("Invalid salary amount");
  if (await isMonthFinalized(db, input.effectiveFrom.slice(0, 7))) {
    throw new Error("Payroll for this effective month is already finalized");
  }
  const employee = await db.get<EmployeeRow>(
    `SELECT * FROM employees WHERE id = ? AND deleted = 0 ${tenantClause}`,
    [input.employeeId, ...tenantParams]
  );
  if (!employee) throw new Error("Employee not found");

  const cleanComponents = input.components
    .map((component, index) => ({
      name: component.name.trim(),
      kind: component.kind === "deduction" ? ("deduction" as const) : ("earning" as const),
      calcType: component.calcType === "percent" ? ("percent" as const) : ("fixed" as const),
      amountPaise: Math.max(0, Math.round(Number(component.amountPaise) || 0)),
      percentBp: Math.max(0, Math.round(Number(component.percentBp) || 0)),
      index,
    }))
    .filter(
      (component) =>
        component.name &&
        (component.calcType === "percent" ? component.percentBp > 0 : component.amountPaise > 0)
    );
  for (const component of cleanComponents) {
    if (component.calcType === "percent" && component.percentBp > 10000) {
      throw new Error(`${component.name}: percentage cannot exceed 100%`);
    }
  }

  const ts = now();
  const deviceId = getDeviceId();
  const tenantId = getCurrentTenantId();

  return db.tx(async () => {
    const existing = await db.get<{ id: string }>(
      `SELECT id FROM salary_structures
       WHERE employee_id = ? AND effective_from = ? AND deleted = 0 ${tenantClause}
       ORDER BY created_at DESC LIMIT 1`,
      [input.employeeId, input.effectiveFrom, ...tenantParams]
    );
    let structureId = existing?.id ?? "";
    if (structureId) {
      await db.run(
        `UPDATE salary_structures
         SET pay_type = ?, base_pay_paise = ?, overtime_rate_paise = ?, notes = ?,
             updated_at = ?, dirty = 1
         WHERE id = ? ${tenantClause}`,
        [payType, base, overtime, input.notes.trim(), ts, structureId, ...tenantParams]
      );
      await db.run(
        `UPDATE salary_components SET deleted = 1, updated_at = ?, dirty = 1
         WHERE employee_id = ? AND effective_from = ? ${tenantClause}`,
        [ts, input.employeeId, input.effectiveFrom, ...tenantParams]
      );
    } else {
      structureId = uuid();
      await db.run(
        `INSERT INTO salary_structures
           (id, employee_id, effective_from, pay_type, base_pay_paise, overtime_rate_paise,
            notes, created_at, updated_at, device_id, dirty, deleted, tenant_id)
         VALUES (?,?,?,?,?,?,?,?,?,?,1,0,?)`,
        [
          structureId,
          input.employeeId,
          input.effectiveFrom,
          payType,
          base,
          overtime,
          input.notes.trim(),
          ts,
          ts,
          deviceId,
          tenantId,
        ]
      );
    }

    for (const component of cleanComponents) {
      await db.run(
        `INSERT INTO salary_components
           (id, employee_id, effective_from, name, kind, calc_type, amount_paise, percent_bp,
            sort_order, created_at, updated_at, device_id, dirty, deleted, tenant_id)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,0,?)`,
        [
          uuid(),
          input.employeeId,
          input.effectiveFrom,
          component.name,
          component.kind,
          component.calcType,
          component.calcType === "fixed" ? component.amountPaise : 0,
          component.calcType === "percent" ? component.percentBp : 0,
          component.index,
          ts,
          ts,
          deviceId,
          tenantId,
        ]
      );
    }

    await writeAudit(db, {
      userId,
      action: "salary.structure.save",
      entity: "employee",
      entityId: input.employeeId,
      detail: `${employee.name} · effective ${input.effectiveFrom} · ${PAY_TYPE_LABELS[payType]} · base ₹${(
        base / 100
      ).toFixed(2)} · ${cleanComponents.length} component(s)`,
    });
    return { id: structureId };
  });
}

// ---------- roster helpers ----------
async function getEmployeeOrThrow(
  db: DataSource,
  employeeId: string,
  tenantClause: string,
  tenantParams: string[]
): Promise<EmployeeRow> {
  const employee = await db.get<EmployeeRow>(
    `SELECT * FROM employees WHERE id = ? AND deleted = 0 ${tenantClause}`,
    [employeeId, ...tenantParams]
  );
  if (!employee) throw new Error("Employee not found");
  return employee;
}

export async function saveRosterCell(
  db: DataSource,
  input: { employeeId: string; date: string; shiftId: string | null; note?: string },
  userId: string
): Promise<void> {
  const [tenantClause, tenantParams] = tenantAnd();
  if (!isIsoDate(input.date)) throw new Error("Invalid roster date");
  if (await isMonthFinalized(db, monthKeyOf(input.date))) {
    throw new Error("Payroll for this month is finalized; roster is locked");
  }
  const employee = await getEmployeeOrThrow(db, input.employeeId, tenantClause, tenantParams);
  const ts = now();
  const existing = await db.get<{ id: string }>(
    `SELECT id FROM employee_roster
     WHERE employee_id = ? AND date = ? AND deleted = 0 ${tenantClause}
     ORDER BY updated_at DESC LIMIT 1`,
    [input.employeeId, input.date, ...tenantParams]
  );
  let detail = "";
  await db.tx(async () => {
    if (input.shiftId === null) {
      if (existing) {
        await db.run(
          `UPDATE employee_roster SET deleted = 1, updated_at = ?, dirty = 1
           WHERE id = ? ${tenantClause}`,
          [ts, existing.id, ...tenantParams]
        );
      }
      detail = `${employee.name} · ${input.date} · default schedule`;
    } else if (input.shiftId === "") {
      if (existing) {
        await db.run(
          `UPDATE employee_roster SET shift_id = '', note = ?, updated_at = ?, dirty = 1
           WHERE id = ? ${tenantClause}`,
          [input.note?.trim() ?? "", ts, existing.id, ...tenantParams]
        );
      } else {
        await db.run(
          `INSERT INTO employee_roster
             (id, employee_id, date, shift_id, note, created_at, updated_at, device_id, dirty, deleted, tenant_id)
           VALUES (?,?,?,'',?,?,?,?,1,0,?)`,
          [
            uuid(),
            input.employeeId,
            input.date,
            input.note?.trim() ?? "",
            ts,
            ts,
            getDeviceId(),
            getCurrentTenantId(),
          ]
        );
      }
      detail = `${employee.name} · ${input.date} · Weekly Off`;
    } else {
      const shift = await db.get<ShiftRow>(
        `SELECT * FROM shifts WHERE id = ? AND deleted = 0 ${tenantClause}`,
        [input.shiftId, ...tenantParams]
      );
      if (!shift) throw new Error("Shift not found");
      if (existing) {
        await db.run(
          `UPDATE employee_roster SET shift_id = ?, note = ?, updated_at = ?, dirty = 1
           WHERE id = ? ${tenantClause}`,
          [input.shiftId, input.note?.trim() ?? "", ts, existing.id, ...tenantParams]
        );
      } else {
        await db.run(
          `INSERT INTO employee_roster
             (id, employee_id, date, shift_id, note, created_at, updated_at, device_id, dirty, deleted, tenant_id)
           VALUES (?,?,?,?,?,?,?,?,1,0,?)`,
          [
            uuid(),
            input.employeeId,
            input.date,
            input.shiftId,
            input.note?.trim() ?? "",
            ts,
            ts,
            getDeviceId(),
            getCurrentTenantId(),
          ]
        );
      }
      detail = `${employee.name} · ${input.date} · ${shift.name}`;
    }
    await writeAudit(db, {
      userId,
      action: "roster.update",
      entity: "employee",
      entityId: input.employeeId,
      detail,
    });
  });
}

export async function clearRosterMonth(
  db: DataSource,
  month: string,
  employeeIds: string[],
  userId: string
): Promise<number> {
  const [tenantClause, tenantParams] = tenantAnd();
  if (await isMonthFinalized(db, month)) {
    throw new Error("Payroll for this month is finalized; roster is locked");
  }
  if (employeeIds.length === 0) return 0;
  const dates = eachDateOfMonth(month);
  const first = dates[0];
  const last = dates[dates.length - 1];
  const ts = now();
  let changed = 0;
  await db.tx(async () => {
    for (const employeeId of employeeIds) {
      const rows = await db.all<{ id: string }>(
        `SELECT id FROM employee_roster
         WHERE employee_id = ? AND date >= ? AND date <= ? AND deleted = 0 ${tenantClause}`,
        [employeeId, first, last, ...tenantParams]
      );
      if (rows.length === 0) continue;
      await db.run(
        `UPDATE employee_roster SET deleted = 1, updated_at = ?, dirty = 1
         WHERE employee_id = ? AND date >= ? AND date <= ? AND deleted = 0 ${tenantClause}`,
        [ts, employeeId, first, last, ...tenantParams]
      );
      changed += rows.length;
    }
    if (changed > 0) {
      await writeAudit(db, {
        userId,
        action: "roster.clear_month",
        entity: "employee_roster",
        entityId: month,
        detail: `${month}: cleared ${changed} roster override(s)`,
      });
    }
  });
  return changed;
}

export async function bulkAssignRoster(
  db: DataSource,
  input: {
    employeeIds: string[];
    fromDate: string;
    toDate: string;
    shiftId: string;
    weekdays: number[];
    note?: string;
  },
  userId: string
): Promise<number> {
  const [tenantClause, tenantParams] = tenantAnd();
  if (!isIsoDate(input.fromDate) || !isIsoDate(input.toDate) || input.toDate < input.fromDate) {
    throw new Error("Enter a valid date range");
  }
  if (input.employeeIds.length === 0) throw new Error("Select at least one employee");
  if (!input.shiftId) throw new Error("Select a shift");
  const shift = await db.get<ShiftRow>(
    `SELECT * FROM shifts WHERE id = ? AND deleted = 0 ${tenantClause}`,
    [input.shiftId, ...tenantParams]
  );
  if (!shift) throw new Error("Shift not found");
  const weekdays = new Set(
    input.weekdays.filter((n) => Number.isInteger(n) && n >= 0 && n <= 6)
  );
  if (weekdays.size === 0) throw new Error("Select at least one weekday");

  const dates: string[] = [];
  for (
    let cursor = new Date(`${input.fromDate}T12:00:00`);
    localDateKey(cursor.getTime()) <= input.toDate;
    cursor.setDate(cursor.getDate() + 1)
  ) {
    const key = localDateKey(cursor.getTime());
    if (key >= input.fromDate && weekdays.has(weekdayOfDate(key))) dates.push(key);
  }
  if (dates.length === 0) return 0;

  for (const date of dates) {
    if (await isMonthFinalized(db, monthKeyOf(date))) {
      throw new Error(`Payroll for ${monthKeyOf(date)} is finalized; roster is locked`);
    }
  }

  const ts = now();
  let written = 0;
  await db.tx(async () => {
    for (const employeeId of input.employeeIds) {
      await getEmployeeOrThrow(db, employeeId, tenantClause, tenantParams);
      for (const date of dates) {
        const existing = await db.get<{ id: string }>(
          `SELECT id FROM employee_roster
           WHERE employee_id = ? AND date = ? AND deleted = 0 ${tenantClause}
           LIMIT 1`,
          [employeeId, date, ...tenantParams]
        );
        if (existing) {
          await db.run(
            `UPDATE employee_roster SET shift_id = ?, note = ?, updated_at = ?, dirty = 1
             WHERE id = ? ${tenantClause}`,
            [input.shiftId, input.note?.trim() ?? "", ts, existing.id, ...tenantParams]
          );
        } else {
          await db.run(
            `INSERT INTO employee_roster
               (id, employee_id, date, shift_id, note, created_at, updated_at, device_id, dirty, deleted, tenant_id)
             VALUES (?,?,?,?,?,?,?,?,1,0,?)`,
            [
              uuid(),
              employeeId,
              date,
              input.shiftId,
              input.note?.trim() ?? "",
              ts,
              ts,
              getDeviceId(),
              getCurrentTenantId(),
            ]
          );
        }
        written += 1;
      }
    }
    await writeAudit(db, {
      userId,
      action: "roster.bulk_assign",
      entity: "employee_roster",
      entityId: input.fromDate,
      detail: `${input.employeeIds.length} employee(s) · ${input.fromDate} to ${input.toDate} · ${shift.name} · ${dates.length} day(s) each`,
    });
  });
  return written;
}

// ---------- attendance ----------
export interface AttendanceInput {
  employeeId: string;
  date: string;
  status: AttendanceStatus;
  shiftId: string;
  checkIn: string;
  checkOut: string;
  workedMinutes: number;
  overtimeMinutes: number;
  note: string;
}

const ATTENDANCE_VALUES = new Set(ATTENDANCE_STATUSES.map((s) => s.value));

export async function saveAttendance(
  db: DataSource,
  input: AttendanceInput,
  userId: string
): Promise<void> {
  const [tenantClause, tenantParams] = tenantAnd();
  if (!isIsoDate(input.date)) throw new Error("Invalid attendance date");
  if (!ATTENDANCE_VALUES.has(input.status)) throw new Error("Invalid attendance status");
  if (await isMonthFinalized(db, monthKeyOf(input.date))) {
    throw new Error("Payroll for this month is finalized; attendance is locked");
  }
  const employee = await getEmployeeOrThrow(db, input.employeeId, tenantClause, tenantParams);
  let worked = Math.max(0, Math.round(Number(input.workedMinutes) || 0));
  const overtime = Math.max(0, Math.round(Number(input.overtimeMinutes) || 0));
  if (checkInOutInvalid(input.checkIn, input.checkOut)) {
    throw new Error("Check-out must be after check-in on the same day");
  }
  if (worked === 0 && input.checkIn.trim() && input.checkOut.trim()) {
    const start = parseTimeMinutes(input.checkIn);
    const end = parseTimeMinutes(input.checkOut);
    if (start !== null && end !== null) worked = Math.max(0, end - start);
  }
  const ts = now();
  const existing = await db.get<{ id: string }>(
    `SELECT id FROM attendance
     WHERE employee_id = ? AND date = ? AND deleted = 0 ${tenantClause}
     ORDER BY updated_at DESC LIMIT 1`,
    [input.employeeId, input.date, ...tenantParams]
  );
  await db.tx(async () => {
    if (existing) {
      await db.run(
        `UPDATE attendance
         SET status = ?, shift_id = ?, check_in = ?, check_out = ?, worked_minutes = ?,
             overtime_minutes = ?, note = ?, updated_at = ?, dirty = 1
         WHERE id = ? ${tenantClause}`,
        [
          input.status,
          input.shiftId,
          input.checkIn.trim(),
          input.checkOut.trim(),
          worked,
          overtime,
          input.note.trim(),
          ts,
          existing.id,
          ...tenantParams,
        ]
      );
    } else {
      await db.run(
        `INSERT INTO attendance
           (id, employee_id, date, status, shift_id, check_in, check_out, worked_minutes,
            overtime_minutes, note, created_at, updated_at, device_id, dirty, deleted, tenant_id)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1,0,?)`,
        [
          uuid(),
          input.employeeId,
          input.date,
          input.status,
          input.shiftId,
          input.checkIn.trim(),
          input.checkOut.trim(),
          worked,
          overtime,
          input.note.trim(),
          ts,
          ts,
          getDeviceId(),
          getCurrentTenantId(),
        ]
      );
    }
    await writeAudit(db, {
      userId,
      action: "attendance.mark",
      entity: "employee",
      entityId: input.employeeId,
      detail: `${employee.name} · ${input.date} · ${
        ATTENDANCE_STATUSES.find((s) => s.value === input.status)?.label ?? input.status
      }${overtime ? ` · OT ${formatHours(overtime)}` : ""}`,
    });
  });
}

function checkInOutInvalid(checkIn: string, checkOut: string): boolean {
  if (!checkIn.trim() || !checkOut.trim()) return false;
  const start = parseTimeMinutes(checkIn);
  const end = parseTimeMinutes(checkOut);
  if (start === null || end === null) return true;
  return end <= start;
}

export async function clearAttendance(
  db: DataSource,
  employeeId: string,
  date: string,
  userId: string
): Promise<void> {
  const [tenantClause, tenantParams] = tenantAnd();
  if (await isMonthFinalized(db, monthKeyOf(date))) {
    throw new Error("Payroll for this month is finalized; attendance is locked");
  }
  const employee = await getEmployeeOrThrow(db, employeeId, tenantClause, tenantParams);
  const ts = now();
  await db.tx(async () => {
    await db.run(
      `UPDATE attendance SET deleted = 1, updated_at = ?, dirty = 1
       WHERE employee_id = ? AND date = ? AND deleted = 0 ${tenantClause}`,
      [ts, employeeId, date, ...tenantParams]
    );
    await writeAudit(db, {
      userId,
      action: "attendance.clear",
      entity: "employee",
      entityId: employeeId,
      detail: `${employee.name} · ${date} · cleared`,
    });
  });
}

export interface RosterContext {
  shifts: Map<string, ShiftRow>;
  rosterByKey: Map<string, EmployeeRosterRow>;
}

export function scheduledShiftFor(
  employee: EmployeeRow,
  date: string,
  context: RosterContext
): { shift: ShiftRow | null; isOff: boolean; fromRoster: boolean } {
  const roster = context.rosterByKey.get(`${employee.id}|${date}`);
  if (roster) {
    if (roster.shift_id === "") return { shift: null, isOff: true, fromRoster: true };
    const shift = context.shifts.get(roster.shift_id) ?? null;
    return { shift, isOff: !shift, fromRoster: true };
  }
  const shift = employee.default_shift_id
    ? context.shifts.get(employee.default_shift_id) ?? null
    : null;
  if (!shift) return { shift: null, isOff: false, fromRoster: false };
  return {
    shift,
    isOff: parseWeeklyOffDays(shift.weekly_off_days).includes(weekdayOfDate(date)),
    fromRoster: false,
  };
}

export function resolveWorkedMinutes(
  status: AttendanceStatus,
  storedWorkedMinutes: number,
  shift: ShiftRow | null
): number {
  if (storedWorkedMinutes > 0) return storedWorkedMinutes;
  const shiftMinutes = shift ? shiftDurationMinutes(shift) : 0;
  if (status === "present") return shiftMinutes;
  if (status === "half_day") return Math.round(shiftMinutes / 2);
  if (status === "paid_leave") return shiftMinutes;
  return 0;
}

export async function fillUnmarkedPresent(
  db: DataSource,
  month: string,
  employeeIds: string[],
  userId: string
): Promise<number> {
  const [tenantClause, tenantParams] = tenantAnd();
  if (await isMonthFinalized(db, month)) {
    throw new Error("Payroll for this month is finalized; attendance is locked");
  }
  const dates = eachDateOfMonth(month);
  const employees = await db.all<EmployeeRow>(
    `SELECT * FROM employees WHERE deleted = 0 ${tenantClause} ORDER BY name`,
    tenantParams
  );
  const shifts = new Map(
    (
      await db.all<ShiftRow>(
        `SELECT * FROM shifts WHERE deleted = 0 ${tenantClause}`,
        tenantParams
      )
    ).map((shift) => [shift.id, shift])
  );
  const rosterRows = await db.all<EmployeeRosterRow>(
    `SELECT * FROM employee_roster
     WHERE date >= ? AND date <= ? AND deleted = 0 ${tenantClause}`,
    [dates[0], dates[dates.length - 1], ...tenantParams]
  );
  const rosterByKey = new Map(
    rosterRows.map((row) => [`${row.employee_id}|${row.date}`, row])
  );
  const context: RosterContext = { shifts, rosterByKey };
  const attendanceRows = await db.all<AttendanceRow>(
    `SELECT * FROM attendance
     WHERE date >= ? AND date <= ? AND deleted = 0 ${tenantClause}`,
    [dates[0], dates[dates.length - 1], ...tenantParams]
  );
  const taken = new Set(attendanceRows.map((row) => `${row.employee_id}|${row.date}`));
  const wanted = new Set(employeeIds);
  const ts = now();
  let count = 0;
  await db.tx(async () => {
    for (const employee of employees) {
      if (wanted.size > 0 && !wanted.has(employee.id)) continue;
      if (employee.status === "inactive") continue;
      for (const date of dates) {
        if (employee.date_of_joining && date < employee.date_of_joining) continue;
        if (employee.date_of_leaving && date > employee.date_of_leaving) continue;
        if (taken.has(`${employee.id}|${date}`)) continue;
        const schedule = scheduledShiftFor(employee, date, context);
        if (schedule.isOff) continue;
        await db.run(
          `INSERT INTO attendance
             (id, employee_id, date, status, shift_id, check_in, check_out, worked_minutes,
              overtime_minutes, note, created_at, updated_at, device_id, dirty, deleted, tenant_id)
           VALUES (?,?,?,'present','', '', '', 0, 0, 'Bulk marked present', ?, ?, ?, 1, 0, ?)`,
          [
            uuid(),
            employee.id,
            date,
            ts,
            ts,
            getDeviceId(),
            getCurrentTenantId(),
          ]
        );
        count += 1;
      }
    }
    if (count > 0) {
      await writeAudit(db, {
        userId,
        action: "attendance.bulk_present",
        entity: "attendance",
        entityId: month,
        detail: `${month}: marked ${count} unmarked day(s) present`,
      });
    }
  });
  return count;
}

// ---------- payroll adjustments ----------
export interface PayrollAdjustmentInput {
  employeeId: string;
  month: string;
  kind: PayrollAdjustmentKind;
  name: string;
  amountPaise: number;
  note: string;
}

export async function savePayrollAdjustment(
  db: DataSource,
  input: PayrollAdjustmentInput,
  userId: string
): Promise<void> {
  const [tenantClause, tenantParams] = tenantAnd();
  parseMonth(input.month);
  if (!input.employeeId) throw new Error("Select an employee");
  const name = input.name.trim();
  if (!name) throw new Error("Adjustment name is required");
  if (!Number.isFinite(input.amountPaise) || input.amountPaise <= 0) {
    throw new Error("Adjustment amount must be positive");
  }
  if (await isMonthFinalized(db, input.month)) {
    throw new Error("Payroll for this month is already finalized");
  }
  const employee = await getEmployeeOrThrow(db, input.employeeId, tenantClause, tenantParams);
  const ts = now();
  await db.tx(async () => {
    await db.run(
      `INSERT INTO payroll_adjustments
         (id, employee_id, month, kind, name, amount_paise, note, created_at, updated_at,
          device_id, dirty, deleted, tenant_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,1,0,?)`,
      [
        uuid(),
        input.employeeId,
        input.month,
        input.kind === "deduction" ? "deduction" : "earning",
        name,
        Math.round(input.amountPaise),
        input.note.trim(),
        ts,
        ts,
        getDeviceId(),
        getCurrentTenantId(),
      ]
    );
    await writeAudit(db, {
      userId,
      action: "payroll.adjustment.add",
      entity: "employee",
      entityId: input.employeeId,
      detail: `${employee.name} · ${input.month} · ${input.kind} ${name} · ₹${(
        input.amountPaise / 100
      ).toFixed(2)}`,
    });
  });
}

export async function deletePayrollAdjustment(
  db: DataSource,
  id: string,
  userId: string
): Promise<void> {
  const [tenantClause, tenantParams] = tenantAnd();
  const row = await db.get<PayrollAdjustmentRow>(
    `SELECT * FROM payroll_adjustments WHERE id = ? AND deleted = 0 ${tenantClause}`,
    [id, ...tenantParams]
  );
  if (!row) throw new Error("Adjustment not found");
  if (await isMonthFinalized(db, row.month)) {
    throw new Error("Payroll for this month is already finalized");
  }
  const ts = now();
  await db.tx(async () => {
    await db.run(
      `UPDATE payroll_adjustments SET deleted = 1, updated_at = ?, dirty = 1
       WHERE id = ? ${tenantClause}`,
      [ts, id, ...tenantParams]
    );
    await writeAudit(db, {
      userId,
      action: "payroll.adjustment.remove",
      entity: "employee",
      entityId: row.employee_id,
      detail: `${row.month} · removed ${row.kind} ${row.name}`,
    });
  });
}

// ---------- payroll preview / finalise ----------
export interface PayrollStatusSummary {
  present: number;
  absent: number;
  halfDay: number;
  paidLeave: number;
  unpaidLeave: number;
  weeklyOff: number;
  holiday: number;
  unmarked: number;
}

export interface PayrollPreviewRow {
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  department: string;
  designation: string;
  employmentType: EmploymentType;
  status: EmployeeStatus;
  payType: PayType;
  effectiveFrom: string;
  basePayPaise: number;
  overtimeRatePaise: number;
  paidUnits: number;
  totalDays: number;
  workedMinutes: number;
  overtimeMinutes: number;
  summary: PayrollStatusSummary;
  baseEarnedPaise: number;
  overtimePaise: number;
  earnings: PayslipLine[];
  deductions: PayslipLine[];
  grossPaise: number;
  deductionsPaise: number;
  netPaise: number;
  adjustments: PayrollAdjustmentRow[];
  warnings: string[];
}

export interface PayrollPreview {
  month: string;
  days: string[];
  rows: PayrollPreviewRow[];
  totals: {
    employeeCount: number;
    paidUnits: number;
    overtimeMinutes: number;
    grossPaise: number;
    deductionsPaise: number;
    netPaise: number;
  };
}

function eligibleForMonth(employee: EmployeeRow, lastDate: string, firstDate: string): boolean {
  if (employee.status === "inactive") return false;
  if (employee.date_of_joining && employee.date_of_joining > lastDate) return false;
  if (employee.status === "left") {
    if (!employee.date_of_leaving || employee.date_of_leaving < firstDate) return false;
  }
  return true;
}

export async function computePayrollPreview(
  db: DataSource,
  month: string
): Promise<PayrollPreview> {
  const [tenantClause, tenantParams] = tenantAnd();
  const { days } = parseMonth(month);
  const dates = eachDateOfMonth(month);
  const firstDate = dates[0];
  const lastDate = dates[dates.length - 1];

  const allEmployees = await db.all<EmployeeRow>(
    `SELECT * FROM employees WHERE deleted = 0 ${tenantClause} ORDER BY name`,
    tenantParams
  );
  const employees = allEmployees.filter((employee) =>
    eligibleForMonth(employee, lastDate, firstDate)
  );

  const shifts = new Map(
    (
      await db.all<ShiftRow>(
        `SELECT * FROM shifts WHERE deleted = 0 ${tenantClause}`,
        tenantParams
      )
    ).map((shift) => [shift.id, shift])
  );
  const rosterRows = await db.all<EmployeeRosterRow>(
    `SELECT * FROM employee_roster
     WHERE date >= ? AND date <= ? AND deleted = 0 ${tenantClause}`,
    [firstDate, lastDate, ...tenantParams]
  );
  const rosterByKey = new Map(
    rosterRows.map((row) => [`${row.employee_id}|${row.date}`, row])
  );
  const context: RosterContext = { shifts, rosterByKey };

  const attendanceRows = await db.all<AttendanceRow>(
    `SELECT * FROM attendance
     WHERE date >= ? AND date <= ? AND deleted = 0 ${tenantClause}`,
    [firstDate, lastDate, ...tenantParams]
  );
  const attendanceByKey = new Map(
    attendanceRows.map((row) => [`${row.employee_id}|${row.date}`, row])
  );

  const structures = await db.all<SalaryStructureRow>(
    `SELECT * FROM salary_structures
     WHERE effective_from <= ? AND deleted = 0 ${tenantClause}
     ORDER BY effective_from DESC, created_at DESC`,
    [lastDate, ...tenantParams]
  );
  const components = await db.all<SalaryComponentRow>(
    `SELECT * FROM salary_components
     WHERE effective_from <= ? AND deleted = 0 ${tenantClause}
     ORDER BY sort_order, created_at`,
    [lastDate, ...tenantParams]
  );
  const adjustmentRows = await db.all<PayrollAdjustmentRow>(
    `SELECT * FROM payroll_adjustments WHERE month = ? AND deleted = 0 ${tenantClause}
     ORDER BY created_at`,
    [month, ...tenantParams]
  );

  const rows: PayrollPreviewRow[] = [];
  for (const employee of employees) {
    const warnings: string[] = [];
    const structure = structures.find((row) => row.employee_id === employee.id) ?? null;
    const structureComponents = structure
      ? components.filter(
          (component) =>
            component.employee_id === employee.id &&
            component.effective_from === structure.effective_from
        )
      : [];
    const adjustments = adjustmentRows.filter((row) => row.employee_id === employee.id);
    if (!structure) warnings.push("No salary structure");

    const payType: PayType = structure?.pay_type ?? "monthly";
    const basePay = structure?.base_pay_paise ?? 0;
    const overtimeRate = structure?.overtime_rate_paise ?? 0;

    const summary: PayrollStatusSummary = {
      present: 0,
      absent: 0,
      halfDay: 0,
      paidLeave: 0,
      unpaidLeave: 0,
      weeklyOff: 0,
      holiday: 0,
      unmarked: 0,
    };
    let workedMinutes = 0;
    let overtimeMinutes = 0;

    for (const date of dates) {
      if (employee.date_of_joining && date < employee.date_of_joining) continue;
      if (employee.date_of_leaving && date > employee.date_of_leaving) continue;
      const schedule = scheduledShiftFor(employee, date, context);
      const attendance = attendanceByKey.get(`${employee.id}|${date}`);
      let status: AttendanceStatus | "unmarked";
      if (attendance) status = attendance.status;
      else if (schedule.isOff) status = "weekly_off";
      else status = "unmarked";

      if (status === "present") summary.present += 1;
      else if (status === "absent") summary.absent += 1;
      else if (status === "half_day") summary.halfDay += 1;
      else if (status === "paid_leave") summary.paidLeave += 1;
      else if (status === "unpaid_leave") summary.unpaidLeave += 1;
      else if (status === "weekly_off") summary.weeklyOff += 1;
      else if (status === "holiday") summary.holiday += 1;
      else summary.unmarked += 1;

      if (attendance) {
        const shift =
          (attendance.shift_id ? shifts.get(attendance.shift_id) : null) ??
          schedule.shift;
        workedMinutes += resolveWorkedMinutes(
          attendance.status,
          attendance.worked_minutes,
          shift ?? null
        );
        overtimeMinutes += Math.max(0, attendance.overtime_minutes || 0);
      }
    }

    if (summary.unmarked > 0) {
      warnings.push(`${summary.unmarked} unmarked day(s) treated as LOP`);
    }

    let paidUnits = 0;
    let baseEarned = 0;
    if (payType === "monthly") {
      paidUnits =
        summary.present +
        summary.halfDay * 0.5 +
        summary.paidLeave +
        summary.weeklyOff +
        summary.holiday;
      baseEarned = Math.round((basePay * paidUnits) / days);
    } else if (payType === "daily") {
      paidUnits = summary.present + summary.halfDay * 0.5 + summary.paidLeave;
      baseEarned = Math.round(basePay * paidUnits);
    } else {
      paidUnits = Math.round((workedMinutes / 60) * 100) / 100;
      baseEarned = Math.round((basePay * workedMinutes) / 60);
      if (workedMinutes === 0 && summary.present + summary.halfDay > 0) {
        warnings.push("No shift hours available for hourly pay");
      }
    }

    const overtimePaise =
      overtimeRate > 0 && overtimeMinutes > 0
        ? Math.round((overtimeRate * overtimeMinutes) / 60)
        : 0;

    const earnings: PayslipLine[] = [];
    if (baseEarned > 0) earnings.push({ name: "Basic pay", amount_paise: baseEarned });
    if (overtimePaise > 0) {
      earnings.push({
        name: `Overtime (${formatHours(overtimeMinutes)})`,
        amount_paise: overtimePaise,
      });
    }
    const deductions: PayslipLine[] = [];
    for (const component of structureComponents) {
      const amount =
        component.calc_type === "fixed"
          ? component.amount_paise
          : Math.round((baseEarned * component.percent_bp) / 10000);
      if (amount <= 0) continue;
      if (component.kind === "earning") {
        earnings.push({ name: component.name, amount_paise: amount });
      } else {
        deductions.push({ name: component.name, amount_paise: amount });
      }
    }
    for (const adjustment of adjustments) {
      if (adjustment.kind === "earning") {
        earnings.push({ name: adjustment.name, amount_paise: adjustment.amount_paise });
      } else {
        deductions.push({ name: adjustment.name, amount_paise: adjustment.amount_paise });
      }
    }

    const gross = earnings.reduce((sum, line) => sum + line.amount_paise, 0);
    const totalDeductions = deductions.reduce((sum, line) => sum + line.amount_paise, 0);
    const net = gross - totalDeductions;
    if (net < 0) warnings.push("Deductions exceed gross pay");

    rows.push({
      employeeId: employee.id,
      employeeCode: employee.employee_code,
      employeeName: employee.name,
      department: employee.department,
      designation: employee.designation,
      employmentType: employee.employment_type,
      status: employee.status,
      payType,
      effectiveFrom: structure?.effective_from ?? "",
      basePayPaise: basePay,
      overtimeRatePaise: overtimeRate,
      paidUnits: Math.round(paidUnits * 100) / 100,
      totalDays: days,
      workedMinutes,
      overtimeMinutes,
      summary,
      baseEarnedPaise: baseEarned,
      overtimePaise,
      earnings,
      deductions,
      grossPaise: gross,
      deductionsPaise: totalDeductions,
      netPaise: net,
      adjustments,
      warnings,
    });
  }

  return {
    month,
    days: dates,
    rows,
    totals: {
      employeeCount: rows.length,
      paidUnits: Math.round(rows.reduce((sum, row) => sum + row.paidUnits, 0) * 100) / 100,
      overtimeMinutes: rows.reduce((sum, row) => sum + row.overtimeMinutes, 0),
      grossPaise: rows.reduce((sum, row) => sum + row.grossPaise, 0),
      deductionsPaise: rows.reduce((sum, row) => sum + row.deductionsPaise, 0),
      netPaise: rows.reduce((sum, row) => sum + row.netPaise, 0),
    },
  };
}

export async function finalizePayroll(
  db: DataSource,
  month: string,
  userId: string
): Promise<{ runId: string; employeeCount: number; netPaise: number }> {
  const [tenantClause, tenantParams] = tenantAnd();
  parseMonth(month);
  return db.tx(async () => {
    const existing = await db.get<{ id: string }>(
      `SELECT id FROM payroll_runs WHERE month = ? AND deleted = 0 ${tenantClause}`,
      [month, ...tenantParams]
    );
    if (existing) throw new Error("Payroll for this month is already finalized");
    const preview = await computePayrollPreview(db, month);
    if (preview.rows.length === 0) throw new Error("No eligible employees for this month");
    const missing = preview.rows.filter((row) => row.warnings.includes("No salary structure"));
    if (missing.length > 0) {
      throw new Error(
        `Add a salary structure for: ${missing
          .map((row) => row.employeeName)
          .join(", ")}`
      );
    }
    const negative = preview.rows.filter((row) => row.netPaise < 0);
    if (negative.length > 0) {
      throw new Error(
        `Deductions exceed gross pay for: ${negative.map((row) => row.employeeName).join(", ")}`
      );
    }

    const ts = now();
    const runId = uuid();
    const tenantId = getCurrentTenantId();
    const deviceId = getDeviceId();
    await db.run(
      `INSERT INTO payroll_runs
         (id, month, status, employee_count, gross_paise, deductions_paise, net_paise,
          finalized_at, finalized_by, notes, created_at, updated_at, device_id, dirty, deleted, tenant_id)
       VALUES (?,?,'finalized',?,?,?,?,?,?,'',?,?,?,1,0,?)`,
      [
        runId,
        month,
        preview.rows.length,
        preview.totals.grossPaise,
        preview.totals.deductionsPaise,
        preview.totals.netPaise,
        ts,
        userId,
        ts,
        ts,
        deviceId,
        tenantId,
      ]
    );
    for (const row of preview.rows) {
      await db.run(
        `INSERT INTO payslips
           (id, run_id, employee_id, employee_code, employee_name, department, designation,
            pay_type, month, paid_units, total_days, worked_minutes, overtime_minutes,
            base_earned_paise, earnings_json, deductions_json, gross_paise, deductions_paise,
            net_paise, paid_at, payment_mode, payment_reference, payment_note, created_at,
            updated_at, device_id, dirty, deleted, tenant_id)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,'','','',?,?,?,1,0,?)`,
        [
          uuid(),
          runId,
          row.employeeId,
          row.employeeCode,
          row.employeeName,
          row.department,
          row.designation,
          row.payType,
          month,
          row.paidUnits,
          row.totalDays,
          row.workedMinutes,
          row.overtimeMinutes,
          row.baseEarnedPaise,
          JSON.stringify(row.earnings),
          JSON.stringify(row.deductions),
          row.grossPaise,
          row.deductionsPaise,
          row.netPaise,
          ts,
          ts,
          deviceId,
          tenantId,
        ]
      );
    }
    await writeAudit(db, {
      userId,
      action: "payroll.finalize",
      entity: "payroll_run",
      entityId: runId,
      detail: `${month}: ${preview.rows.length} employee(s) · gross ₹${(
        preview.totals.grossPaise / 100
      ).toFixed(2)} · net ₹${(preview.totals.netPaise / 100).toFixed(2)}`,
    });
    return {
      runId,
      employeeCount: preview.rows.length,
      netPaise: preview.totals.netPaise,
    };
  });
}

export async function getPayrollRun(
  db: DataSource,
  month: string
): Promise<{ run: PayrollRunRow | null; payslips: PayslipRow[] }> {
  const [tenantClause, tenantParams] = tenantAnd();
  const run =
    (await db.get<PayrollRunRow>(
      `SELECT * FROM payroll_runs WHERE month = ? AND deleted = 0 ${tenantClause}`,
      [month, ...tenantParams]
    )) ?? null;
  if (!run) return { run: null, payslips: [] };
  const payslips = await db.all<PayslipRow>(
    `SELECT * FROM payslips WHERE run_id = ? AND deleted = 0 ${tenantClause}
     ORDER BY employee_name COLLATE NOCASE`,
    [run.id, ...tenantParams]
  );
  return { run, payslips };
}

export interface MarkPayslipPaidInput {
  payslipId: string;
  paidAt: number;
  mode: string;
  reference: string;
  note: string;
}

export async function markPayslipPaid(
  db: DataSource,
  input: MarkPayslipPaidInput,
  userId: string
): Promise<void> {
  const [tenantClause, tenantParams] = tenantAnd();
  const payslip = await db.get<PayslipRow>(
    `SELECT * FROM payslips WHERE id = ? AND deleted = 0 ${tenantClause}`,
    [input.payslipId, ...tenantParams]
  );
  if (!payslip) throw new Error("Payslip not found");
  if (payslip.paid_at) throw new Error("This payslip is already marked paid");
  if (!PAYSLIP_PAYMENT_MODES.includes(input.mode as (typeof PAYSLIP_PAYMENT_MODES)[number])) {
    throw new Error("Select a valid payment mode");
  }
  if (!Number.isFinite(input.paidAt) || input.paidAt <= 0) {
    throw new Error("Enter a valid payment date");
  }
  const ts = now();
  await db.tx(async () => {
    await db.run(
      `UPDATE payslips
       SET paid_at = ?, payment_mode = ?, payment_reference = ?, payment_note = ?,
           updated_at = ?, dirty = 1
       WHERE id = ? AND paid_at IS NULL ${tenantClause}`,
      [
        Math.round(input.paidAt),
        input.mode,
        input.reference.trim(),
        input.note.trim(),
        ts,
        input.payslipId,
        ...tenantParams,
      ]
    );
    await writeAudit(db, {
      userId,
      action: "payroll.payslip.paid",
      entity: "payslip",
      entityId: input.payslipId,
      detail: `${payslip.month} · ${payslip.employee_name} · ₹${(
        payslip.net_paise / 100
      ).toFixed(2)} · ${input.mode}${input.reference.trim() ? ` · ${input.reference.trim()}` : ""}`,
    });
  });
}

// ---------- display helpers ----------
export function parsePayslipLines(value: string): PayslipLine[] {
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((line) => ({
        name: String(line?.name ?? ""),
        amount_paise: Number(line?.amount_paise ?? 0),
      }))
      .filter((line) => line.name);
  } catch {
    return [];
  }
}

export function payslipUnitsLabel(payType: PayType, paidUnits: number, workedMinutes?: number): string {
  if (payType === "hourly") {
    const minutes = workedMinutes ?? Math.round(paidUnits * 60);
    return `${formatHours(minutes)} worked`;
  }
  if (payType === "daily") return `${formatDays(paidUnits)} paid day(s)`;
  return `${formatDays(paidUnits)} paid day(s)`;
}

export function shiftTimeLabel(shift: Pick<ShiftRow, "start_time" | "end_time" | "break_minutes">): string {
  const mins = shiftDurationMinutes(shift);
  return `${shift.start_time}–${shift.end_time} · ${formatHours(mins)}`;
}

/** Amount in words for payslips, Indian numbering (integer paise). */
export function amountInWords(paise: number): string {
  const ones = [
    "",
    "One",
    "Two",
    "Three",
    "Four",
    "Five",
    "Six",
    "Seven",
    "Eight",
    "Nine",
    "Ten",
    "Eleven",
    "Twelve",
    "Thirteen",
    "Fourteen",
    "Fifteen",
    "Sixteen",
    "Seventeen",
    "Eighteen",
    "Nineteen",
  ];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
  const twoDigits = (n: number): string => {
    if (n < 20) return ones[n];
    const ten = Math.floor(n / 10);
    const one = n % 10;
    return `${tens[ten]}${one ? ` ${ones[one]}` : ""}`;
  };
  const threeDigits = (n: number): string => {
    const hundred = Math.floor(n / 100);
    const rest = n % 100;
    const parts: string[] = [];
    if (hundred) parts.push(`${ones[hundred]} Hundred`);
    if (rest) parts.push(twoDigits(rest));
    return parts.join(" ");
  };
  const wholeRupees = Math.floor(Math.max(0, Math.round(paise)) / 100);
  const paisePart = Math.max(0, Math.round(paise)) % 100;
  if (wholeRupees === 0 && paisePart === 0) return "Zero Rupees Only";
  const groups: string[] = [];
  const crore = Math.floor(wholeRupees / 10000000);
  const lakh = Math.floor((wholeRupees % 10000000) / 100000);
  const thousand = Math.floor((wholeRupees % 100000) / 1000);
  const rest = wholeRupees % 1000;
  if (crore) groups.push(`${threeDigits(crore)} Crore`);
  if (lakh) groups.push(`${threeDigits(lakh)} Lakh`);
  if (thousand) groups.push(`${threeDigits(thousand)} Thousand`);
  if (rest) groups.push(threeDigits(rest));
  const rupeeWords = groups.join(" ").trim();
  const paiseWords = paisePart ? ` and ${twoDigits(paisePart)} Paise` : "";
  return `Rupees ${rupeeWords || "Zero"}${paiseWords} Only`;
}
