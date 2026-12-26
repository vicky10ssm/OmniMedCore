// Employees module: staff directory, flexible shift templates and roster,
// monthly attendance register, configurable salary components and payroll.
//
// Operators can manage the employee directory (non-salary fields), shifts,
// roster and attendance. Salary structures, payroll runs, payslips and
// payslip payments are administrator-only. Read-only monitor/licence mode
// hides every write control but keeps viewing and payslip printing.

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useAuth } from "../auth/AuthContext";
import { useMonitor } from "../app/MonitorContext";
import { getDb } from "../db";
import { formatDate, formatDateTime, formatINR } from "../db/helpers";
import { tenantAnd } from "../db/tenant";
import { getSettings } from "../db/settings";
import { printA4 } from "../db/print";
import {
  ATTENDANCE_STATUSES,
  DAY_OPTIONS,
  EMPLOYEE_STATUS_LABELS,
  EMPLOYMENT_TYPE_LABELS,
  PAY_TYPE_LABELS,
  PAYSLIP_PAYMENT_MODES,
  amountInWords,
  bulkAssignRoster,
  clearAttendance,
  clearRosterMonth,
  computePayrollPreview,
  deletePayrollAdjustment,
  eachDateOfMonth,
  fillUnmarkedPresent,
  finalizePayroll,
  formatDateLabel,
  formatHours,
  getPayrollRun,
  isMonthFinalized,
  listSalaryHistory,
  localDateKey,
  markPayslipPaid,
  monthLabel,
  parsePayslipLines,
  parseWeeklyOffDays,
  payslipUnitsLabel,
  saveAttendance,
  saveEmployee,
  savePayrollAdjustment,
  saveRosterCell,
  saveSalaryStructure,
  saveShift,
  scheduledShiftFor,
  shiftDurationMinutes,
  shiftTimeLabel,
  todayMonth,
  weekdayLabel,
  weeklyOffLabel,
  type EmployeeInput,
  type PayrollPreview,
  type PayrollPreviewRow,
  type RosterContext,
  type SalaryComponentInput,
  type SalaryStructureWithComponents,
} from "../db/payroll";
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
  PayslipRow,
  ShiftRow,
} from "../db/types";
import {
  Btn,
  Card,
  EmptyState,
  ErrorNote,
  Icon,
  Labeled,
  Modal,
  PageHeader,
  Select,
  TextInput,
  inputCls,
} from "../ui/kit";
import {
  PrintLetterheadHint,
  PrintPageStyle,
  PRINT_LETTERHEAD_KEYS,
  printLetterheadHideClass,
  readInvoicePrintLetterhead,
} from "../ui/printLetterhead";

type Tab = "employees" | "roster" | "attendance" | "payroll";

const SUGGESTED_DEPARTMENTS = [
  "Nursing",
  "Laboratory",
  "Pharmacy",
  "Radiology",
  "Front Desk",
  "Administration",
  "Emergency",
  "ICU",
  "Ward",
  "Housekeeping",
  "Accounts",
];

const STATUS_PILL: Record<string, string> = {
  active: "bg-emerald-50 text-emerald-700",
  inactive: "bg-slate-100 text-slate-500",
  left: "bg-rose-50 text-rose-600",
};

const ATTENDANCE_STYLE: Record<string, string> = {
  present: "bg-emerald-100 text-emerald-800",
  absent: "bg-rose-100 text-rose-700",
  half_day: "bg-amber-100 text-amber-800",
  paid_leave: "bg-sky-100 text-sky-800",
  unpaid_leave: "bg-orange-100 text-orange-800",
  weekly_off: "bg-slate-100 text-slate-500",
  holiday: "bg-violet-100 text-violet-700",
};

function attendanceShort(status: AttendanceStatus): string {
  return ATTENDANCE_STATUSES.find((item) => item.value === status)?.short ?? "?";
}

function attendanceLabel(status: AttendanceStatus): string {
  return ATTENDANCE_STATUSES.find((item) => item.value === status)?.label ?? status;
}

function paiseInput(paise: number): string {
  return (paise / 100).toFixed(2).replace(/\.00$/, "");
}

function percentInput(bp: number): string {
  return (bp / 100).toFixed(2).replace(/\.00$/, "");
}

function shortShift(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "?";
  const words = trimmed.split(/\s+/);
  if (words.length > 1) return words.map((w) => w[0]).join("").slice(0, 4).toUpperCase();
  return trimmed.slice(0, 4).toUpperCase();
}

function toEpochFromDateInput(date: string): number {
  return new Date(`${date}T12:00:00`).getTime();
}

export default function Employees() {
  const { user } = useAuth();
  const { monitor } = useMonitor();
  const isAdmin = user?.role === "admin";
  const [tab, setTab] = useState<Tab>("employees");
  const [employees, setEmployees] = useState<EmployeeRow[]>([]);
  const [shifts, setShifts] = useState<ShiftRow[]>([]);
  const [month, setMonth] = useState(todayMonth());
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");

  const loadCore = async () => {
    const db = await getDb();
    const [tenantClause, tenantParams] = tenantAnd();
    setEmployees(
      await db.all<EmployeeRow>(
        `SELECT * FROM employees WHERE deleted = 0 ${tenantClause} ORDER BY name COLLATE NOCASE`,
        tenantParams
      )
    );
    setShifts(
      await db.all<ShiftRow>(
        `SELECT * FROM shifts WHERE deleted = 0 ${tenantClause}
         ORDER BY is_active DESC, name COLLATE NOCASE`,
        tenantParams
      )
    );
    setLoaded(true);
  };

  useEffect(() => {
    void loadCore().catch((err) =>
      setError(err instanceof Error ? err.message : "Could not load employees")
    );
  }, []);

  useEffect(() => {
    if (tab === "payroll" && !isAdmin) setTab("employees");
  }, [tab, isAdmin]);

  const tabs: { id: Tab; label: string }[] = [
    { id: "employees", label: "Employees" },
    { id: "roster", label: "Shifts & Roster" },
    { id: "attendance", label: "Attendance" },
    ...(isAdmin ? [{ id: "payroll" as Tab, label: "Payroll" }] : []),
  ];

  return (
    <>
      <PageHeader
        title="Employees"
        subtitle="Staff records, flexible shifts and roster, attendance and payroll."
      />
      <ErrorNote message={error} />
      <div className="mb-4 flex flex-wrap gap-1 rounded-lg border border-slate-200 bg-white p-1 shadow-sm">
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
              tab === item.id
                ? "bg-teal-700 text-white"
                : "text-slate-600 hover:bg-slate-50"
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>
      {!loaded ? (
        <Card className="p-8 text-center text-sm text-slate-400">Loading…</Card>
      ) : tab === "employees" ? (
        <EmployeeDirectory
          employees={employees}
          shifts={shifts}
          loaded={loaded}
          monitor={monitor}
          isAdmin={isAdmin}
          userId={user?.id ?? ""}
          reloadCore={loadCore}
        />
      ) : tab === "roster" ? (
        <RosterTab
          employees={employees}
          shifts={shifts}
          month={month}
          setMonth={setMonth}
          monitor={monitor}
          userId={user?.id ?? ""}
          reloadCore={loadCore}
        />
      ) : tab === "attendance" ? (
        <AttendanceTab
          employees={employees}
          shifts={shifts}
          month={month}
          setMonth={setMonth}
          monitor={monitor}
          userId={user?.id ?? ""}
        />
      ) : (
        <PayrollTab
          month={month}
          setMonth={setMonth}
          monitor={monitor}
          userId={user?.id ?? ""}
        />
      )}
    </>
  );
}

// ===================================================================
// Employees directory
// ===================================================================

interface EmployeeForm {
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

function emptyEmployeeForm(): EmployeeForm {
  return {
    employeeCode: "",
    name: "",
    phone: "",
    email: "",
    address: "",
    gender: "",
    dateOfBirth: "",
    dateOfJoining: localDateKey(),
    dateOfLeaving: "",
    department: "",
    designation: "",
    employmentType: "full_time",
    status: "active",
    defaultShiftId: "",
    bankName: "",
    bankAccount: "",
    ifsc: "",
    pan: "",
    uan: "",
    esiNumber: "",
    notes: "",
  };
}

function EmployeeDirectory({
  employees,
  shifts,
  monitor,
  isAdmin,
  userId,
  reloadCore,
}: {
  employees: EmployeeRow[];
  shifts: ShiftRow[];
  loaded: boolean;
  monitor: boolean;
  isAdmin: boolean;
  userId: string;
  reloadCore: () => Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | EmployeeStatus>("all");
  const [deptFilter, setDeptFilter] = useState("all");

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<EmployeeRow | null>(null);
  const [form, setForm] = useState<EmployeeForm>(emptyEmployeeForm());
  const [formError, setFormError] = useState("");
  const [busy, setBusy] = useState(false);
  const [salaryFor, setSalaryFor] = useState<EmployeeRow | null>(null);

  const departments = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const name of [
      ...SUGGESTED_DEPARTMENTS,
      ...employees.map((employee) => employee.department.trim()).filter(Boolean),
    ]) {
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(name);
    }
    return list;
  }, [employees]);

  const activeDepartments = useMemo(() => {
    const seen = new Set<string>();
    for (const employee of employees) {
      if (employee.department.trim()) seen.add(employee.department.trim());
    }
    return [...seen].sort((a, b) => a.localeCompare(b));
  }, [employees]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return employees.filter((employee) => {
      if (statusFilter !== "all" && employee.status !== statusFilter) return false;
      if (deptFilter !== "all" && employee.department !== deptFilter) return false;
      if (!q) return true;
      return (
        employee.name.toLowerCase().includes(q) ||
        employee.employee_code.toLowerCase().includes(q) ||
        employee.department.toLowerCase().includes(q) ||
        employee.designation.toLowerCase().includes(q) ||
        employee.phone.includes(q)
      );
    });
  }, [employees, query, statusFilter, deptFilter]);

  const openNew = () => {
    setEditing(null);
    setForm(emptyEmployeeForm());
    setFormError("");
    setModalOpen(true);
  };

  const openEdit = (employee: EmployeeRow) => {
    setEditing(employee);
    setForm({
      employeeCode: employee.employee_code,
      name: employee.name,
      phone: employee.phone,
      email: employee.email,
      address: employee.address,
      gender: employee.gender,
      dateOfBirth: employee.date_of_birth,
      dateOfJoining: employee.date_of_joining,
      dateOfLeaving: employee.date_of_leaving,
      department: employee.department,
      designation: employee.designation,
      employmentType: employee.employment_type,
      status: employee.status,
      defaultShiftId: employee.default_shift_id,
      bankName: employee.bank_name,
      bankAccount: employee.bank_account,
      ifsc: employee.ifsc,
      pan: employee.pan,
      uan: employee.uan,
      esiNumber: employee.esi_number,
      notes: employee.notes,
    });
    setFormError("");
    setModalOpen(true);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!userId) return;
    setBusy(true);
    setFormError("");
    try {
      const db = await getDb();
      const input: EmployeeInput = {
        id: editing?.id,
        employeeCode: form.employeeCode,
        name: form.name,
        phone: form.phone,
        email: form.email,
        address: form.address,
        gender: form.gender,
        dateOfBirth: form.dateOfBirth,
        dateOfJoining: form.dateOfJoining,
        dateOfLeaving: form.dateOfLeaving,
        department: form.department,
        designation: form.designation,
        employmentType: form.employmentType,
        status: form.status,
        defaultShiftId: form.defaultShiftId,
        bankName: isAdmin ? form.bankName : editing?.bank_name ?? "",
        bankAccount: isAdmin ? form.bankAccount : editing?.bank_account ?? "",
        ifsc: isAdmin ? form.ifsc : editing?.ifsc ?? "",
        pan: isAdmin ? form.pan : editing?.pan ?? "",
        uan: isAdmin ? form.uan : editing?.uan ?? "",
        esiNumber: isAdmin ? form.esiNumber : editing?.esi_number ?? "",
        notes: form.notes,
      };
      await saveEmployee(db, input, userId);
      setModalOpen(false);
      await reloadCore();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not save employee");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 p-3">
          <div className="relative min-w-[200px] flex-1">
            <Icon
              name="search"
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
            />
            <TextInput
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name, code, department, designation, phone…"
              className="pl-9"
            />
          </div>
          <div className="w-44">
            <Select
              value={deptFilter}
              onChange={(e) => setDeptFilter(e.target.value)}
            >
              <option value="all">All departments</option>
              {activeDepartments.map((department) => (
                <option key={department} value={department}>
                  {department}
                </option>
              ))}
            </Select>
          </div>
          <div className="w-36">
            <Select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as "all" | EmployeeStatus)}
            >
              <option value="all">All statuses</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
              <option value="left">Left</option>
            </Select>
          </div>
          {!monitor && (
            <Btn variant="primary" onClick={openNew}>
              <Icon name="plus" className="h-4 w-4" /> Add employee
            </Btn>
          )}
        </div>

        {filtered.length === 0 ? (
          <EmptyState
            message={employees.length === 0 ? "No employees yet" : "No employees match these filters"}
            hint={
              employees.length === 0
                ? "Add your staff, assign shifts, mark attendance and run payroll. Operators can manage staff, shifts and attendance; salary and payroll are administrator-only."
                : "Try a different search, department or status."
            }
            action={
              employees.length === 0 && !monitor ? (
                <Btn variant="primary" onClick={openNew}>
                  <Icon name="plus" className="h-4 w-4" /> Add employee
                </Btn>
              ) : undefined
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                  <th className="px-4 py-2.5">Code</th>
                  <th className="px-4 py-2.5">Employee</th>
                  <th className="px-4 py-2.5">Department</th>
                  <th className="px-4 py-2.5">Designation</th>
                  <th className="px-4 py-2.5">Type</th>
                  <th className="px-4 py-2.5">Status</th>
                  {!monitor && <th className="px-4 py-2.5 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody>
                {filtered.map((employee) => (
                  <tr
                    key={employee.id}
                    className={`border-b border-slate-100 last:border-0 ${
                      employee.status === "active" ? "" : "bg-slate-50/60"
                    }`}
                  >
                    <td className="num px-4 py-2.5 text-xs text-slate-500">
                      {employee.employee_code || "—"}
                    </td>
                    <td className="px-4 py-2.5">
                      <p className="font-medium">{employee.name}</p>
                      <p className="text-[11px] text-slate-400">
                        {employee.phone || employee.email || "—"}
                      </p>
                    </td>
                    <td className="px-4 py-2.5 text-slate-600">{employee.department || "—"}</td>
                    <td className="px-4 py-2.5 text-slate-600">{employee.designation || "—"}</td>
                    <td className="px-4 py-2.5 text-xs text-slate-500">
                      {EMPLOYMENT_TYPE_LABELS[employee.employment_type]}
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                          STATUS_PILL[employee.status] ?? STATUS_PILL.inactive
                        }`}
                      >
                        {EMPLOYEE_STATUS_LABELS[employee.status]}
                      </span>
                    </td>
                    {!monitor && (
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        {isAdmin && (
                          <Btn variant="ghost" onClick={() => setSalaryFor(employee)}>
                            Salary
                          </Btn>
                        )}
                        <Btn variant="ghost" onClick={() => openEdit(employee)}>
                          Edit
                        </Btn>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {filtered.length > 0 && (
          <p className="border-t border-slate-100 px-4 py-2 text-xs text-slate-400">
            {filtered.length} of {employees.length} employee(s)
            {isAdmin ? "" : " · Salary and payroll are administrator-only"}
          </p>
        )}
      </Card>

      <Modal
        open={modalOpen}
        title={editing ? "Edit employee" : "Add employee"}
        onClose={() => setModalOpen(false)}
        wide
      >
        <form onSubmit={submit} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Labeled label="Employee name *">
              <TextInput
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                autoFocus
              />
            </Labeled>
            <Labeled label="Employee code">
              <TextInput
                value={form.employeeCode}
                onChange={(e) => setForm({ ...form, employeeCode: e.target.value })}
                placeholder="e.g. EMP-001"
              />
            </Labeled>
            <Labeled label="Phone">
              <TextInput
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
              />
            </Labeled>
            <Labeled label="Email">
              <TextInput
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
              />
            </Labeled>
            <Labeled label="Department">
              <TextInput
                value={form.department}
                onChange={(e) => setForm({ ...form, department: e.target.value })}
                list="employee-departments"
                placeholder="e.g. Nursing"
              />
              <datalist id="employee-departments">
                {departments.map((department) => (
                  <option key={department} value={department} />
                ))}
              </datalist>
            </Labeled>
            <Labeled label="Designation">
              <TextInput
                value={form.designation}
                onChange={(e) => setForm({ ...form, designation: e.target.value })}
                placeholder="e.g. Staff Nurse"
              />
            </Labeled>
            <Labeled label="Employment type">
              <Select
                value={form.employmentType}
                onChange={(e) =>
                  setForm({ ...form, employmentType: e.target.value as EmploymentType })
                }
              >
                {(Object.keys(EMPLOYMENT_TYPE_LABELS) as EmploymentType[]).map((type) => (
                  <option key={type} value={type}>
                    {EMPLOYMENT_TYPE_LABELS[type]}
                  </option>
                ))}
              </Select>
            </Labeled>
            <Labeled label="Status">
              <Select
                value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value as EmployeeStatus })}
              >
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
                <option value="left">Left</option>
              </Select>
            </Labeled>
            <Labeled label="Date of joining">
              <TextInput
                type="date"
                value={form.dateOfJoining}
                onChange={(e) => setForm({ ...form, dateOfJoining: e.target.value })}
              />
            </Labeled>
            <Labeled label="Date of leaving">
              <TextInput
                type="date"
                value={form.dateOfLeaving}
                onChange={(e) => setForm({ ...form, dateOfLeaving: e.target.value })}
              />
            </Labeled>
            <Labeled label="Date of birth">
              <TextInput
                type="date"
                value={form.dateOfBirth}
                onChange={(e) => setForm({ ...form, dateOfBirth: e.target.value })}
              />
            </Labeled>
            <Labeled label="Gender">
              <Select
                value={form.gender}
                onChange={(e) => setForm({ ...form, gender: e.target.value })}
              >
                <option value="">—</option>
                <option value="Male">Male</option>
                <option value="Female">Female</option>
                <option value="Other">Other</option>
              </Select>
            </Labeled>
            <Labeled label="Default shift">
              <Select
                value={form.defaultShiftId}
                onChange={(e) => setForm({ ...form, defaultShiftId: e.target.value })}
              >
                <option value="">No default shift</option>
                {shifts.map((shift) => (
                  <option key={shift.id} value={shift.id}>
                    {shift.name}
                    {shift.is_active === 1 ? "" : " (inactive)"} · {shift.start_time}–{shift.end_time}
                  </option>
                ))}
              </Select>
            </Labeled>
            <Labeled label="Address">
              <TextInput
                value={form.address}
                onChange={(e) => setForm({ ...form, address: e.target.value })}
              />
            </Labeled>
          </div>

          {isAdmin && (
            <div className="rounded-lg border border-slate-200 p-3">
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                Bank & statutory details (administrator only)
              </p>
              <div className="grid gap-3 sm:grid-cols-3">
                <Labeled label="Bank name">
                  <TextInput
                    value={form.bankName}
                    onChange={(e) => setForm({ ...form, bankName: e.target.value })}
                  />
                </Labeled>
                <Labeled label="Bank account">
                  <TextInput
                    value={form.bankAccount}
                    onChange={(e) => setForm({ ...form, bankAccount: e.target.value })}
                  />
                </Labeled>
                <Labeled label="IFSC">
                  <TextInput
                    value={form.ifsc}
                    onChange={(e) => setForm({ ...form, ifsc: e.target.value })}
                  />
                </Labeled>
                <Labeled label="PAN">
                  <TextInput
                    value={form.pan}
                    onChange={(e) => setForm({ ...form, pan: e.target.value })}
                  />
                </Labeled>
                <Labeled label="UAN">
                  <TextInput
                    value={form.uan}
                    onChange={(e) => setForm({ ...form, uan: e.target.value })}
                  />
                </Labeled>
                <Labeled label="ESI number">
                  <TextInput
                    value={form.esiNumber}
                    onChange={(e) => setForm({ ...form, esiNumber: e.target.value })}
                  />
                </Labeled>
              </div>
            </div>
          )}

          <Labeled label="Notes">
            <textarea
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              rows={2}
              className={inputCls}
            />
          </Labeled>

          <ErrorNote message={formError} />
          <div className="flex justify-end gap-2">
            <Btn onClick={() => setModalOpen(false)}>Cancel</Btn>
            <Btn type="submit" variant="primary" disabled={busy}>
              {busy ? "Saving…" : editing ? "Save changes" : "Add employee"}
            </Btn>
          </div>
        </form>
      </Modal>

      {salaryFor && (
        <SalaryStructureModal
          employee={salaryFor}
          monitor={monitor}
          userId={userId}
          onClose={() => setSalaryFor(null)}
        />
      )}
    </>
  );
}

// ===================================================================
// Salary structures modal
// ===================================================================

interface SalaryComponentDraft {
  key: string;
  name: string;
  kind: PayrollAdjustmentKind;
  calcType: "fixed" | "percent";
  value: string;
}

function SalaryStructureModal({
  employee,
  monitor,
  userId,
  onClose,
}: {
  employee: EmployeeRow;
  monitor: boolean;
  userId: string;
  onClose: () => void;
}) {
  const [history, setHistory] = useState<SalaryStructureWithComponents[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [effectiveFrom, setEffectiveFrom] = useState(`${todayMonth()}-01`);
  const [payType, setPayType] = useState<PayType>("monthly");
  const [basePay, setBasePay] = useState("");
  const [overtimeRate, setOvertimeRate] = useState("");
  const [notes, setNotes] = useState("");
  const [components, setComponents] = useState<SalaryComponentDraft[]>([]);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    const db = await getDb();
    setHistory(await listSalaryHistory(db, employee.id));
    setLoading(false);
  };

  useEffect(() => {
    void load().catch((err) => {
      setError(err instanceof Error ? err.message : "Could not load salary");
      setLoading(false);
    });
  }, [employee.id]);

  const startNew = () => {
    setEditingId(null);
    setEffectiveFrom(`${todayMonth()}-01`);
    setPayType("monthly");
    setBasePay("");
    setOvertimeRate("");
    setNotes("");
    setComponents([]);
    setFormOpen(true);
    setError("");
  };

  const startEdit = (structure: SalaryStructureWithComponents) => {
    setEditingId(structure.id);
    setEffectiveFrom(structure.effective_from);
    setPayType(structure.pay_type);
    setBasePay(paiseInput(structure.base_pay_paise));
    setOvertimeRate(paiseInput(structure.overtime_rate_paise));
    setNotes(structure.notes);
    setComponents(
      structure.components.map((component) => ({
        key: component.id,
        name: component.name,
        kind: component.kind,
        calcType: component.calc_type,
        value:
          component.calc_type === "percent"
            ? percentInput(component.percent_bp)
            : paiseInput(component.amount_paise),
      }))
    );
    setFormOpen(true);
    setError("");
  };

  const addComponent = () => {
    setComponents((current) => [
      ...current,
      {
        key: crypto.randomUUID(),
        name: "",
        kind: "earning",
        calcType: "fixed",
        value: "",
      },
    ]);
  };

  const patchComponent = (key: string, patch: Partial<SalaryComponentDraft>) => {
    setComponents((current) =>
      current.map((component) => (component.key === key ? { ...component, ...patch } : component))
    );
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!userId) return;
    setBusy(true);
    setError("");
    try {
      const db = await getDb();
      const parsedComponents: SalaryComponentInput[] = components.map((component) => {
        const amount = Number(component.value || 0);
        return {
          name: component.name,
          kind: component.kind,
          calcType: component.calcType,
          amountPaise:
            component.calcType === "fixed" && Number.isFinite(amount)
              ? Math.round(amount * 100)
              : 0,
          percentBp:
            component.calcType === "percent" && Number.isFinite(amount)
              ? Math.round(amount * 100)
              : 0,
        };
      });
      await saveSalaryStructure(
        db,
        {
          employeeId: employee.id,
          effectiveFrom,
          payType,
          basePayPaise: Math.round(Number(basePay || 0) * 100),
          overtimeRatePaise: Math.round(Number(overtimeRate || 0) * 100),
          notes,
          components: parsedComponents,
        },
        userId
      );
      setFormOpen(false);
      setEditingId(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save salary structure");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      title={`Salary structure — ${employee.name}`}
      onClose={onClose}
      wide
    >
      <div className="space-y-4">
        <ErrorNote message={error} />
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs text-slate-500">
            Salary is effective-dated. Base pay is prorated by attendance; percentage components are
            calculated on earned base pay; fixed earning/deduction components apply in full for the
            run. Special cases can use per-run adjustments before payroll is finalized.
          </p>
          {!monitor && !formOpen && (
            <Btn variant="primary" onClick={startNew}>
              <Icon name="plus" className="h-4 w-4" /> Add structure
            </Btn>
          )}
        </div>

        {loading ? (
          <p className="text-sm text-slate-400">Loading…</p>
        ) : history.length === 0 ? (
          <p className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-400">
            No salary structure yet.
          </p>
        ) : (
          <div className="space-y-2">
            {history.map((structure) => (
              <div
                key={structure.id}
                className="rounded-lg border border-slate-200 p-3 text-sm"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="font-medium">
                      Effective {formatDateLabel(structure.effective_from)} ·{" "}
                      {PAY_TYPE_LABELS[structure.pay_type]} · {formatINR(structure.base_pay_paise)}
                    </p>
                    <p className="text-xs text-slate-500">
                      Overtime rate: {structure.overtime_rate_paise > 0
                        ? `${formatINR(structure.overtime_rate_paise)}/hour`
                        : "not set"}
                      {structure.notes ? ` · ${structure.notes}` : ""}
                    </p>
                  </div>
                  {!monitor && (
                    <Btn variant="ghost" onClick={() => startEdit(structure)}>
                      Edit
                    </Btn>
                  )}
                </div>
                {structure.components.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {structure.components.map((component) => (
                      <span
                        key={component.id}
                        className={`rounded-full px-2 py-0.5 text-xs ${
                          component.kind === "earning"
                            ? "bg-emerald-50 text-emerald-700"
                            : "bg-rose-50 text-rose-600"
                        }`}
                      >
                        {component.name}:{" "}
                        {component.calc_type === "percent"
                          ? `${percentInput(component.percent_bp)}% of base`
                          : formatINR(component.amount_paise)}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {formOpen && !monitor && (
          <form onSubmit={submit} className="space-y-3 rounded-lg border border-slate-200 p-3">
            <p className="text-sm font-semibold">
              {editingId ? "Edit salary structure" : "New salary structure"}
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Labeled label="Effective from *">
                <TextInput
                  type="date"
                  value={effectiveFrom}
                  disabled={Boolean(editingId)}
                  onChange={(e) => setEffectiveFrom(e.target.value)}
                />
              </Labeled>
              <Labeled label="Pay basis">
                <Select value={payType} onChange={(e) => setPayType(e.target.value as PayType)}>
                  {(Object.keys(PAY_TYPE_LABELS) as PayType[]).map((type) => (
                    <option key={type} value={type}>
                      {PAY_TYPE_LABELS[type]}
                    </option>
                  ))}
                </Select>
              </Labeled>
              <Labeled
                label={
                  payType === "monthly"
                    ? "Monthly base pay (₹) *"
                    : payType === "daily"
                      ? "Daily wage (₹) *"
                      : "Hourly wage (₹) *"
                }
              >
                <TextInput
                  value={basePay}
                  onChange={(e) => setBasePay(e.target.value)}
                  inputMode="decimal"
                  placeholder="0.00"
                />
              </Labeled>
              <Labeled label="Overtime rate (₹ / hour)">
                <TextInput
                  value={overtimeRate}
                  onChange={(e) => setOvertimeRate(e.target.value)}
                  inputMode="decimal"
                  placeholder="0.00"
                />
              </Labeled>
            </div>

            <div className="rounded-lg bg-slate-50 p-3">
              <div className="mb-2 flex items-center justify-between">
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Earnings & deductions
                </p>
                <Btn variant="ghost" onClick={addComponent}>
                  <Icon name="plus" className="h-3.5 w-3.5" /> Add component
                </Btn>
              </div>
              {components.length === 0 ? (
                <p className="py-2 text-xs text-slate-400">
                  No components. Add HRA, allowances, PF, ESI, professional tax, TDS or any custom
                  fixed / percentage component.
                </p>
              ) : (
                <div className="space-y-2">
                  {components.map((component) => (
                    <div
                      key={component.key}
                      className="grid items-end gap-2 sm:grid-cols-[1fr_110px_140px_120px_36px]"
                    >
                      <TextInput
                        value={component.name}
                        onChange={(e) =>
                          patchComponent(component.key, { name: e.target.value })
                        }
                        placeholder="Component name (e.g. HRA)"
                      />
                      <Select
                        value={component.kind}
                        onChange={(e) =>
                          patchComponent(component.key, {
                            kind: e.target.value as PayrollAdjustmentKind,
                          })
                        }
                      >
                        <option value="earning">Earning</option>
                        <option value="deduction">Deduction</option>
                      </Select>
                      <Select
                        value={component.calcType}
                        onChange={(e) =>
                          patchComponent(component.key, {
                            calcType: e.target.value as "fixed" | "percent",
                          })
                        }
                      >
                        <option value="fixed">Fixed ₹</option>
                        <option value="percent">% of base</option>
                      </Select>
                      <TextInput
                        value={component.value}
                        onChange={(e) =>
                          patchComponent(component.key, { value: e.target.value })
                        }
                        inputMode="decimal"
                        placeholder={component.calcType === "percent" ? "%" : "₹"}
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setComponents((current) =>
                            current.filter((item) => item.key !== component.key)
                          )
                        }
                        className="rounded p-2 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                        title="Remove component"
                      >
                        <Icon name="x" className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <Labeled label="Notes">
              <TextInput value={notes} onChange={(e) => setNotes(e.target.value)} />
            </Labeled>
            <div className="flex justify-end gap-2">
              <Btn
                onClick={() => {
                  setFormOpen(false);
                  setEditingId(null);
                }}
              >
                Cancel
              </Btn>
              <Btn type="submit" variant="primary" disabled={busy}>
                {busy ? "Saving…" : "Save salary structure"}
              </Btn>
            </div>
          </form>
        )}

        <div className="flex justify-end">
          <Btn onClick={onClose}>Close</Btn>
        </div>
      </div>
    </Modal>
  );
}

// ===================================================================
// Shifts & roster tab
// ===================================================================

function RosterTab({
  employees,
  shifts,
  month,
  setMonth,
  monitor,
  userId,
  reloadCore,
}: {
  employees: EmployeeRow[];
  shifts: ShiftRow[];
  month: string;
  setMonth: (month: string) => void;
  monitor: boolean;
  userId: string;
  reloadCore: () => Promise<void>;
}) {
  const [rosterRows, setRosterRows] = useState<EmployeeRosterRow[]>([]);
  const [locked, setLocked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [query, setQuery] = useState("");
  const [deptFilter, setDeptFilter] = useState("all");

  const dates = useMemo(() => eachDateOfMonth(month), [month]);
  const firstDate = dates[0];
  const lastDate = dates[dates.length - 1];

  const [shiftOpen, setShiftOpen] = useState(false);
  const [shiftEditing, setShiftEditing] = useState<ShiftRow | null>(null);
  const [shiftForm, setShiftForm] = useState({
    name: "",
    startTime: "09:00",
    endTime: "18:00",
    breakMinutes: "0",
    weeklyOffDays: [0] as number[],
    isActive: true,
    notes: "",
  });
  const [shiftError, setShiftError] = useState("");
  const [busy, setBusy] = useState(false);

  const [bulkShiftId, setBulkShiftId] = useState("");
  const [bulkFrom, setBulkFrom] = useState(firstDate);
  const [bulkTo, setBulkTo] = useState(lastDate);
  const [bulkWeekdays, setBulkWeekdays] = useState<number[]>([1, 2, 3, 4, 5, 6]);

  const [cell, setCell] = useState<{ employee: EmployeeRow; date: string } | null>(null);
  const [cellValue, setCellValue] = useState("__default");
  const [cellNote, setCellNote] = useState("");
  const [cellError, setCellError] = useState("");
  const [cellBusy, setCellBusy] = useState(false);

  useEffect(() => {
    setBulkFrom(firstDate);
    setBulkTo(lastDate);
  }, [firstDate, lastDate]);

  const loadRoster = async () => {
    const db = await getDb();
    const [tenantClause, tenantParams] = tenantAnd();
    setRosterRows(
      await db.all<EmployeeRosterRow>(
        `SELECT * FROM employee_roster
         WHERE date >= ? AND date <= ? AND deleted = 0 ${tenantClause}`,
        [firstDate, lastDate, ...tenantParams]
      )
    );
    setLocked(await isMonthFinalized(db, month));
    setLoading(false);
  };

  useEffect(() => {
    setLoading(true);
    void loadRoster().catch((err) => {
      setError(err instanceof Error ? err.message : "Could not load roster");
      setLoading(false);
    });
  }, [month]);

  const departments = useMemo(
    () => [...new Set(employees.map((e) => e.department.trim()).filter(Boolean))].sort(),
    [employees]
  );

  const filteredEmployees = useMemo(() => {
    const q = query.trim().toLowerCase();
    return employees.filter((employee) => {
      if (employee.status === "inactive") return false;
      if (deptFilter !== "all" && employee.department !== deptFilter) return false;
      if (!q) return true;
      return (
        employee.name.toLowerCase().includes(q) ||
        employee.employee_code.toLowerCase().includes(q) ||
        employee.department.toLowerCase().includes(q)
      );
    });
  }, [employees, query, deptFilter]);

  const rosterByKey = useMemo(
    () => new Map(rosterRows.map((row) => [`${row.employee_id}|${row.date}`, row])),
    [rosterRows]
  );

  const context: RosterContext = useMemo(
    () => ({
      shifts: new Map(shifts.map((shift) => [shift.id, shift])),
      rosterByKey,
    }),
    [shifts, rosterByKey]
  );

  const openShift = (shift: ShiftRow | null) => {
    if (shift) {
      setShiftEditing(shift);
      setShiftForm({
        name: shift.name,
        startTime: shift.start_time,
        endTime: shift.end_time,
        breakMinutes: String(shift.break_minutes),
        weeklyOffDays: parseWeeklyOffDays(shift.weekly_off_days),
        isActive: shift.is_active === 1,
        notes: shift.notes,
      });
    } else {
      setShiftEditing(null);
      setShiftForm({
        name: "",
        startTime: "09:00",
        endTime: "18:00",
        breakMinutes: "0",
        weeklyOffDays: [0],
        isActive: true,
        notes: "",
      });
    }
    setShiftError("");
    setShiftOpen(true);
  };

  const submitShift = async (e: FormEvent) => {
    e.preventDefault();
    if (!userId) return;
    setBusy(true);
    setShiftError("");
    try {
      const db = await getDb();
      await saveShift(
        db,
        {
          id: shiftEditing?.id,
          name: shiftForm.name,
          startTime: shiftForm.startTime,
          endTime: shiftForm.endTime,
          breakMinutes: Number(shiftForm.breakMinutes || 0),
          weeklyOffDays: shiftForm.weeklyOffDays,
          isActive: shiftForm.isActive,
          notes: shiftForm.notes,
        },
        userId
      );
      setShiftOpen(false);
      await reloadCore();
    } catch (err) {
      setShiftError(err instanceof Error ? err.message : "Could not save shift");
    } finally {
      setBusy(false);
    }
  };

  const openCell = (employee: EmployeeRow, date: string) => {
    const existing = rosterByKey.get(`${employee.id}|${date}`);
    setCell({ employee, date });
    setCellValue(existing ? (existing.shift_id === "" ? "__off" : existing.shift_id) : "__default");
    setCellNote(existing?.note ?? "");
    setCellError("");
  };

  const saveCell = async () => {
    if (!cell || !userId) return;
    setCellBusy(true);
    setCellError("");
    try {
      const db = await getDb();
      await saveRosterCell(
        db,
        {
          employeeId: cell.employee.id,
          date: cell.date,
          shiftId: cellValue === "__default" ? null : cellValue === "__off" ? "" : cellValue,
          note: cellNote,
        },
        userId
      );
      setCell(null);
      await loadRoster();
    } catch (err) {
      setCellError(err instanceof Error ? err.message : "Could not save roster");
    } finally {
      setCellBusy(false);
    }
  };

  const applyBulk = async () => {
    if (!userId) return;
    setError("");
    setMessage("");
    if (!bulkShiftId) return setError("Select a shift to assign");
    if (filteredEmployees.length === 0) return setError("No employees in the current filter");
    if (
      !window.confirm(
        `Assign this shift to ${filteredEmployees.length} employee(s) from ${formatDateLabel(
          bulkFrom
        )} to ${formatDateLabel(bulkTo)}? Existing roster overrides on those dates are replaced.`
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      const db = await getDb();
      const count = await bulkAssignRoster(
        db,
        {
          employeeIds: filteredEmployees.map((employee) => employee.id),
          fromDate: bulkFrom,
          toDate: bulkTo,
          shiftId: bulkShiftId,
          weekdays: bulkWeekdays,
          note: "Bulk roster",
        },
        userId
      );
      setMessage(`Roster assigned to ${filteredEmployees.length} employee(s) · ${count} day(s)`);
      await loadRoster();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not assign roster");
    } finally {
      setBusy(false);
    }
  };

  const clearOverrides = async () => {
    if (!userId) return;
    if (!window.confirm(`Clear all roster overrides for ${monthLabel(month)}?`)) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const db = await getDb();
      const count = await clearRosterMonth(
        db,
        month,
        filteredEmployees.map((employee) => employee.id),
        userId
      );
      setMessage(`Cleared ${count} roster override(s)`);
      await loadRoster();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not clear roster");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <ErrorNote message={error} />
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 p-3">
          <div>
            <h2 className="text-sm font-semibold">Shift templates</h2>
            <p className="text-xs text-slate-500">
              Flexible timings including overnight shifts, break minutes and weekly-off days.
            </p>
          </div>
          {!monitor && (
            <Btn variant="primary" onClick={() => openShift(null)}>
              <Icon name="plus" className="h-4 w-4" /> Add shift
            </Btn>
          )}
        </div>
        {shifts.length === 0 ? (
          <EmptyState
            message="No shifts yet"
            hint="Create shift templates such as General 09:00–18:00, Morning, Evening or Night, with their weekly-off days."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                  <th className="px-4 py-2">Shift</th>
                  <th className="px-4 py-2">Timing</th>
                  <th className="px-4 py-2">Break</th>
                  <th className="px-4 py-2">Weekly off</th>
                  <th className="px-4 py-2">Status</th>
                  {!monitor && <th className="px-4 py-2 text-right">Action</th>}
                </tr>
              </thead>
              <tbody>
                {shifts.map((shift) => (
                  <tr
                    key={shift.id}
                    className={`border-b border-slate-100 last:border-0 ${
                      shift.is_active === 1 ? "" : "bg-slate-50/60 text-slate-400"
                    }`}
                  >
                    <td className="px-4 py-2.5 font-medium">{shift.name}</td>
                    <td className="num px-4 py-2.5 text-xs text-slate-600">
                      {shiftTimeLabel(shift)}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-500">
                      {shift.break_minutes} min
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-500">
                      {weeklyOffLabel(shift.weekly_off_days)}
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                          shift.is_active === 1
                            ? "bg-emerald-50 text-emerald-700"
                            : "bg-slate-100 text-slate-500"
                        }`}
                      >
                        {shift.is_active === 1 ? "Active" : "Inactive"}
                      </span>
                    </td>
                    {!monitor && (
                      <td className="px-4 py-2.5 text-right">
                        <Btn variant="ghost" onClick={() => openShift(shift)}>
                          Edit
                        </Btn>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card>
        <div className="flex flex-wrap items-end gap-2 border-b border-slate-200 p-3">
          <Labeled label="Roster month">
            <TextInput type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
          </Labeled>
          <div className="relative min-w-[170px] flex-1">
            <Labeled label="Search employee">
              <TextInput
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Name or code…"
              />
            </Labeled>
          </div>
          <Labeled label="Department" className="w-40">
            <Select
              value={deptFilter}
              onChange={(e) => setDeptFilter(e.target.value)}
            >
              <option value="all">All departments</option>
              {departments.map((department) => (
                <option key={department} value={department}>
                  {department}
                </option>
              ))}
            </Select>
          </Labeled>
        </div>

        <div className="border-b border-slate-200 p-3">
          {!monitor && !locked && (
            <div className="grid items-end gap-2 sm:grid-cols-[minmax(150px,1fr)_130px_130px_1fr_auto]">
              <Labeled label="Bulk assign shift">
                <Select
                  value={bulkShiftId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setBulkShiftId(id);
                    const shift = shifts.find((s) => s.id === id);
                    if (shift) {
                      const offDays = new Set(parseWeeklyOffDays(shift.weekly_off_days));
                      setBulkWeekdays([0, 1, 2, 3, 4, 5, 6].filter((d) => !offDays.has(d)));
                    }
                  }}
                >
                  <option value="">Select shift…</option>
                  {shifts
                    .filter((shift) => shift.is_active === 1)
                    .map((shift) => (
                      <option key={shift.id} value={shift.id}>
                        {shift.name} ({shift.start_time}–{shift.end_time})
                      </option>
                    ))}
                </Select>
              </Labeled>
              <Labeled label="From">
                <TextInput
                  type="date"
                  value={bulkFrom}
                  min={firstDate}
                  max={lastDate}
                  onChange={(e) => setBulkFrom(e.target.value)}
                />
              </Labeled>
              <Labeled label="To">
                <TextInput
                  type="date"
                  value={bulkTo}
                  min={firstDate}
                  max={lastDate}
                  onChange={(e) => setBulkTo(e.target.value)}
                />
              </Labeled>
              <div>
                <p className="mb-1 text-xs font-medium text-slate-600">Working weekdays</p>
                <div className="flex flex-wrap gap-1">
                  {DAY_OPTIONS.map((day) => (
                    <label
                      key={day.value}
                      className="flex items-center gap-1 rounded border border-slate-200 px-1.5 py-1 text-[11px] text-slate-600"
                    >
                      <input
                        type="checkbox"
                        checked={bulkWeekdays.includes(day.value)}
                        onChange={(e) =>
                          setBulkWeekdays((current) =>
                            e.target.checked
                              ? [...current, day.value]
                              : current.filter((value) => value !== day.value)
                          )
                        }
                        className="h-3.5 w-3.5 accent-teal-700"
                      />
                      {day.label}
                    </label>
                  ))}
                </div>
              </div>
              <div className="flex gap-2">
                <Btn variant="primary" onClick={() => void applyBulk()} disabled={busy}>
                  Assign
                </Btn>
                <Btn variant="ghost" onClick={() => void clearOverrides()} disabled={busy}>
                  Clear overrides
                </Btn>
              </div>
            </div>
          )}
          {locked && (
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
              Payroll for {monthLabel(month)} is finalized. Roster is locked for viewing only.
            </p>
          )}
          {message && (
            <p className="mt-2 rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-700">
              {message}
            </p>
          )}
          <p className="mt-2 text-xs text-slate-400">
            Click a day cell to override the shift or mark Weekly Off. Unassigned cells follow the
            employee&apos;s default shift and its weekly-off days.
          </p>
        </div>

        {loading ? (
          <p className="p-6 text-center text-sm text-slate-400">Loading roster…</p>
        ) : filteredEmployees.length === 0 ? (
          <EmptyState message="No employees to roster" hint="Add employees first." />
        ) : (
          <div className="overflow-x-auto">
            <table className="border-collapse text-xs">
              <thead>
                <tr>
                  <th className="sticky left-0 z-10 min-w-[200px] border-b border-r border-slate-200 bg-slate-50 px-3 py-2 text-left text-[11px] font-medium uppercase tracking-wide text-slate-500">
                    Employee
                  </th>
                  {dates.map((date) => (
                    <th
                      key={date}
                      className="w-9 border-b border-slate-200 bg-slate-50 px-0 py-1 text-center font-medium text-slate-500"
                    >
                      <span className="block text-[11px] leading-3">{Number(date.slice(-2))}</span>
                      <span className="block text-[9px] leading-3 text-slate-400">
                        {weekdayLabel(date).slice(0, 1)}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filteredEmployees.map((employee) => (
                  <tr key={employee.id} className="border-b border-slate-100 last:border-0">
                    <td className="sticky left-0 z-10 border-r border-slate-200 bg-white px-3 py-1.5">
                      <p className="max-w-[190px] truncate font-medium text-slate-700">
                        {employee.name}
                      </p>
                      <p className="text-[10px] text-slate-400">
                        {employee.department || "—"}
                      </p>
                    </td>
                    {dates.map((date) => {
                      const override = rosterByKey.get(`${employee.id}|${date}`);
                      const schedule = scheduledShiftFor(employee, date, context);
                      let display = "·";
                      let style = "bg-white text-slate-300";
                      let title = `${employee.name} · ${formatDateLabel(date)} · default`;
                      if (override) {
                        if (override.shift_id === "") {
                          display = "OFF";
                          style = "bg-rose-50 text-rose-600 font-medium";
                          title = `${employee.name} · ${formatDateLabel(date)} · Weekly Off (override)`;
                        } else {
                          const shift = shifts.find((item) => item.id === override.shift_id);
                          display = shift ? shortShift(shift.name) : "?";
                          style = "bg-teal-50 text-teal-700 font-medium";
                          title = `${employee.name} · ${formatDateLabel(date)} · ${
                            shift?.name ?? "Shift"
                          } (override)`;
                        }
                      } else if (schedule.shift) {
                        display = schedule.isOff ? "WO" : shortShift(schedule.shift.name);
                        style = schedule.isOff
                          ? "bg-slate-50 text-slate-400"
                          : "bg-slate-50 text-slate-500";
                        title = `${employee.name} · ${formatDateLabel(date)} · ${schedule.shift.name}${
                          schedule.isOff ? " · weekly off" : ""
                        }`;
                      } else if (employee.default_shift_id) {
                        display = "?";
                      }
                      return (
                        <td key={date} className="p-0.5 text-center">
                          <button
                            type="button"
                            title={title}
                            disabled={monitor || locked}
                            onClick={() => openCell(employee, date)}
                            className={`h-7 w-8 rounded border border-transparent p-0 text-[10px] ${style} ${
                              monitor || locked ? "cursor-default" : "hover:border-teal-500"
                            }`}
                          >
                            {display}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal
        open={shiftOpen}
        title={shiftEditing ? "Edit shift" : "Add shift"}
        onClose={() => setShiftOpen(false)}
      >
        <form onSubmit={submitShift} className="space-y-3">
          <Labeled label="Shift name *">
            <TextInput
              value={shiftForm.name}
              onChange={(e) => setShiftForm({ ...shiftForm, name: e.target.value })}
              placeholder="e.g. General, Morning, Night"
              autoFocus
            />
          </Labeled>
          <div className="grid gap-3 sm:grid-cols-3">
            <Labeled label="Start time *">
              <TextInput
                type="time"
                value={shiftForm.startTime}
                onChange={(e) => setShiftForm({ ...shiftForm, startTime: e.target.value })}
              />
            </Labeled>
            <Labeled label="End time *">
              <TextInput
                type="time"
                value={shiftForm.endTime}
                onChange={(e) => setShiftForm({ ...shiftForm, endTime: e.target.value })}
              />
            </Labeled>
            <Labeled label="Break (minutes)">
              <TextInput
                value={shiftForm.breakMinutes}
                inputMode="numeric"
                onChange={(e) => setShiftForm({ ...shiftForm, breakMinutes: e.target.value })}
              />
            </Labeled>
          </div>
          <div>
            <p className="mb-1 text-xs font-medium text-slate-600">Weekly off days</p>
            <div className="flex flex-wrap gap-2">
              {DAY_OPTIONS.map((day) => (
                <label
                  key={day.value}
                  className="flex items-center gap-1.5 rounded border border-slate-200 px-2 py-1 text-xs text-slate-600"
                >
                  <input
                    type="checkbox"
                    checked={shiftForm.weeklyOffDays.includes(day.value)}
                    onChange={(e) =>
                      setShiftForm({
                        ...shiftForm,
                        weeklyOffDays: e.target.checked
                          ? [...shiftForm.weeklyOffDays, day.value]
                          : shiftForm.weeklyOffDays.filter((value) => value !== day.value),
                      })
                    }
                    className="h-4 w-4 accent-teal-700"
                  />
                  {day.label}
                </label>
              ))}
            </div>
            <p className="mt-1 text-[11px] text-slate-400">
              Overnight shifts are supported: an end time earlier than start time is treated as the
              next day.
            </p>
          </div>
          <label className="flex items-center gap-2 text-sm text-slate-600">
            <input
              type="checkbox"
              checked={shiftForm.isActive}
              onChange={(e) => setShiftForm({ ...shiftForm, isActive: e.target.checked })}
              className="h-4 w-4 accent-teal-700"
            />
            Active for new roster assignments
          </label>
          <Labeled label="Notes">
            <TextInput
              value={shiftForm.notes}
              onChange={(e) => setShiftForm({ ...shiftForm, notes: e.target.value })}
            />
          </Labeled>
          <ErrorNote message={shiftError} />
          <div className="flex justify-end gap-2">
            <Btn onClick={() => setShiftOpen(false)}>Cancel</Btn>
            <Btn type="submit" variant="primary" disabled={busy}>
              {busy ? "Saving…" : shiftEditing ? "Save shift" : "Add shift"}
            </Btn>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(cell)}
        title={cell ? `${cell.employee.name} · ${formatDateLabel(cell.date)}` : "Roster"}
        onClose={() => setCell(null)}
      >
        {cell && (
          <div className="space-y-3">
            <p className="text-xs text-slate-500">
              {weekdayLabel(cell.date)} ·{" "}
              {cellValue === "__default"
                ? "Default schedule follows the employee's default shift and its weekly-off days."
                : "This date gets the selected override."}
            </p>
            <Labeled label="Roster assignment">
              <Select
                value={cellValue}
                disabled={monitor || locked}
                onChange={(e) => setCellValue(e.target.value)}
              >
                <option value="__default">Default schedule</option>
                <option value="__off">Weekly Off (OFF)</option>
                {shifts.map((shift) => (
                  <option key={shift.id} value={shift.id}>
                    {shift.name}
                    {shift.is_active === 1 ? "" : " (inactive)"} · {shift.start_time}–{shift.end_time}
                  </option>
                ))}
              </Select>
            </Labeled>
            <Labeled label="Note">
              <TextInput
                value={cellNote}
                disabled={monitor || locked}
                onChange={(e) => setCellNote(e.target.value)}
              />
            </Labeled>
            <ErrorNote message={cellError} />
            <div className="flex justify-end gap-2">
              <Btn onClick={() => setCell(null)}>Close</Btn>
              {!monitor && !locked && (
                <Btn
                  variant="primary"
                  disabled={cellBusy}
                  onClick={() => void saveCell()}
                >
                  {cellBusy ? "Saving…" : "Save roster"}
                </Btn>
              )}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

// ===================================================================
// Attendance tab
// ===================================================================

function AttendanceTab({
  employees,
  shifts,
  month,
  setMonth,
  monitor,
  userId,
}: {
  employees: EmployeeRow[];
  shifts: ShiftRow[];
  month: string;
  setMonth: (month: string) => void;
  monitor: boolean;
  userId: string;
}) {
  const [attendanceRows, setAttendanceRows] = useState<AttendanceRow[]>([]);
  const [rosterRows, setRosterRows] = useState<EmployeeRosterRow[]>([]);
  const [locked, setLocked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [deptFilter, setDeptFilter] = useState("all");
  const [busy, setBusy] = useState(false);

  const dates = useMemo(() => eachDateOfMonth(month), [month]);
  const firstDate = dates[0];
  const lastDate = dates[dates.length - 1];

  const [cell, setCell] = useState<{
    employee: EmployeeRow;
    date: string;
    existing: AttendanceRow | null;
    schedule: { shift: ShiftRow | null; isOff: boolean };
  } | null>(null);
  const [form, setForm] = useState({
    status: "present" as AttendanceStatus,
    shiftId: "",
    checkIn: "",
    checkOut: "",
    workedMinutes: "",
    overtimeMinutes: "",
    note: "",
  });
  const [cellError, setCellError] = useState("");
  const [cellBusy, setCellBusy] = useState(false);

  const load = async () => {
    const db = await getDb();
    const [tenantClause, tenantParams] = tenantAnd();
    setAttendanceRows(
      await db.all<AttendanceRow>(
        `SELECT * FROM attendance
         WHERE date >= ? AND date <= ? AND deleted = 0 ${tenantClause}`,
        [firstDate, lastDate, ...tenantParams]
      )
    );
    setRosterRows(
      await db.all<EmployeeRosterRow>(
        `SELECT * FROM employee_roster
         WHERE date >= ? AND date <= ? AND deleted = 0 ${tenantClause}`,
        [firstDate, lastDate, ...tenantParams]
      )
    );
    setLocked(await isMonthFinalized(db, month));
    setLoading(false);
  };

  useEffect(() => {
    setLoading(true);
    void load().catch((err) => {
      setError(err instanceof Error ? err.message : "Could not load attendance");
      setLoading(false);
    });
  }, [month]);

  const context: RosterContext = useMemo(
    () => ({
      shifts: new Map(shifts.map((shift) => [shift.id, shift])),
      rosterByKey: new Map(rosterRows.map((row) => [`${row.employee_id}|${row.date}`, row])),
    }),
    [shifts, rosterRows]
  );

  const attendanceByKey = useMemo(
    () => new Map(attendanceRows.map((row) => [`${row.employee_id}|${row.date}`, row])),
    [attendanceRows]
  );

  const departments = useMemo(
    () => [...new Set(employees.map((e) => e.department.trim()).filter(Boolean))].sort(),
    [employees]
  );

  const visibleEmployees = useMemo(
    () =>
      employees.filter((employee) => {
        if (employee.status === "inactive") return false;
        if (employee.date_of_joining && employee.date_of_joining > lastDate) return false;
        if (
          employee.status === "left" &&
          (!employee.date_of_leaving || employee.date_of_leaving < firstDate)
        ) {
          return false;
        }
        return deptFilter === "all" || employee.department === deptFilter;
      }),
    [employees, deptFilter, firstDate, lastDate]
  );

  const openCell = (employee: EmployeeRow, date: string) => {
    const existing = attendanceByKey.get(`${employee.id}|${date}`) ?? null;
    const schedule = scheduledShiftFor(employee, date, context);
    setCell({ employee, date, existing, schedule });
    setForm({
      status: existing
        ? existing.status
        : schedule.isOff
          ? "weekly_off"
          : "present",
      shiftId: existing?.shift_id || schedule.shift?.id || "",
      checkIn: existing?.check_in ?? "",
      checkOut: existing?.check_out ?? "",
      workedMinutes:
        existing && existing.worked_minutes > 0 ? String(existing.worked_minutes) : "",
      overtimeMinutes:
        existing && existing.overtime_minutes > 0 ? String(existing.overtime_minutes) : "",
      note: existing?.note ?? "",
    });
    setCellError("");
  };

  const saveCell = async () => {
    if (!cell || !userId) return;
    setCellBusy(true);
    setCellError("");
    try {
      const db = await getDb();
      await saveAttendance(
        db,
        {
          employeeId: cell.employee.id,
          date: cell.date,
          status: form.status,
          shiftId: form.shiftId,
          checkIn: form.checkIn,
          checkOut: form.checkOut,
          workedMinutes: Math.round(Number(form.workedMinutes || 0)),
          overtimeMinutes: Math.round(Number(form.overtimeMinutes || 0)),
          note: form.note,
        },
        userId
      );
      setCell(null);
      await load();
    } catch (err) {
      setCellError(err instanceof Error ? err.message : "Could not save attendance");
    } finally {
      setCellBusy(false);
    }
  };

  const clearCell = async () => {
    if (!cell?.existing || !userId) return;
    setCellBusy(true);
    setCellError("");
    try {
      const db = await getDb();
      await clearAttendance(db, cell.employee.id, cell.date, userId);
      setCell(null);
      await load();
    } catch (err) {
      setCellError(err instanceof Error ? err.message : "Could not clear attendance");
    } finally {
      setCellBusy(false);
    }
  };

  const fillPresent = async () => {
    if (!userId) return;
    if (visibleEmployees.length === 0) return;
    if (
      !window.confirm(
        `Mark all unmarked non-off days as Present for ${visibleEmployees.length} employee(s) in ${monthLabel(
          month
        )}?`
      )
    ) {
      return;
    }
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const db = await getDb();
      const count = await fillUnmarkedPresent(
        db,
        month,
        visibleEmployees.map((employee) => employee.id),
        userId
      );
      setMessage(`${count} day(s) marked present`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not fill attendance");
    } finally {
      setBusy(false);
    }
  };

  const readOnly = monitor || locked;

  return (
    <div className="space-y-4">
      <ErrorNote message={error} />
      <Card>
        <div className="flex flex-wrap items-end gap-2 border-b border-slate-200 p-3">
          <Labeled label="Attendance month">
            <TextInput type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
          </Labeled>
          <Labeled label="Department" className="w-40">
            <Select
              value={deptFilter}
              onChange={(e) => setDeptFilter(e.target.value)}
            >
              <option value="all">All departments</option>
              {departments.map((department) => (
                <option key={department} value={department}>
                  {department}
                </option>
              ))}
            </Select>
          </Labeled>
          {!readOnly && (
            <Btn variant="primary" onClick={() => void fillPresent()} disabled={busy}>
              <Icon name="check" className="h-4 w-4" /> Mark unmarked days present
            </Btn>
          )}
          <div className="ml-auto flex flex-wrap gap-1.5 text-[10px]">
            {ATTENDANCE_STATUSES.map((status) => (
              <span
                key={status.value}
                className={`rounded px-1.5 py-0.5 ${ATTENDANCE_STYLE[status.value]}`}
                title={status.label}
              >
                {status.short} = {status.label}
              </span>
            ))}
            <span className="rounded border border-dashed border-slate-300 px-1.5 py-0.5 text-slate-400">
              — = unmarked
            </span>
          </div>
        </div>
        {locked && (
          <p className="border-b border-amber-100 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            Payroll for {monthLabel(month)} is finalized. Attendance is locked for viewing only.
          </p>
        )}
        {message && (
          <p className="border-b border-emerald-100 bg-emerald-50 px-3 py-2 text-xs text-emerald-700">
            {message}
          </p>
        )}

        {loading ? (
          <p className="p-6 text-center text-sm text-slate-400">Loading attendance…</p>
        ) : visibleEmployees.length === 0 ? (
          <EmptyState message="No employees for this month" hint="Add employees or change the department filter." />
        ) : (
          <div className="overflow-x-auto">
            <table className="border-collapse text-xs">
              <thead>
                <tr>
                  <th className="sticky left-0 z-10 min-w-[200px] border-b border-r border-slate-200 bg-slate-50 px-3 py-2 text-left text-[11px] font-medium uppercase tracking-wide text-slate-500">
                    Employee
                  </th>
                  {dates.map((date) => (
                    <th
                      key={date}
                      className="w-9 border-b border-slate-200 bg-slate-50 px-0 py-1 text-center font-medium text-slate-500"
                    >
                      <span className="block text-[11px] leading-3">{Number(date.slice(-2))}</span>
                      <span className="block text-[9px] leading-3 text-slate-400">
                        {weekdayLabel(date).slice(0, 1)}
                      </span>
                    </th>
                  ))}
                  <th className="border-b border-slate-200 bg-slate-50 px-2 py-1 text-left text-[10px] font-medium text-slate-500">
                    Summary
                  </th>
                </tr>
              </thead>
              <tbody>
                {visibleEmployees.map((employee) => {
                  const counts = {
                    present: 0,
                    absent: 0,
                    half_day: 0,
                    paid_leave: 0,
                    unpaid_leave: 0,
                    weekly_off: 0,
                    holiday: 0,
                    unmarked: 0,
                  };
                  return (
                    <tr key={employee.id} className="border-b border-slate-100 last:border-0">
                      <td className="sticky left-0 z-10 border-r border-slate-200 bg-white px-3 py-1.5">
                        <p className="max-w-[190px] truncate font-medium text-slate-700">
                          {employee.name}
                        </p>
                        <p className="text-[10px] text-slate-400">
                          {employee.department || "—"}
                        </p>
                      </td>
                      {dates.map((date) => {
                        const row = attendanceByKey.get(`${employee.id}|${date}`);
                        const schedule = scheduledShiftFor(employee, date, context);
                        let statusKey: AttendanceStatus | "unmarked" | null = null;
                        let display = "—";
                        let style = "bg-white text-slate-300 border-dashed border-slate-200";
                        if (row) {
                          statusKey = row.status;
                          display = attendanceShort(row.status);
                          style = ATTENDANCE_STYLE[row.status] ?? "";
                        } else if (schedule.isOff) {
                          statusKey = "weekly_off";
                          display = "WO";
                          style = "bg-slate-50 text-slate-400";
                        }
                        if (statusKey === null) counts.unmarked += 1;
                        else counts[statusKey] += 1;
                        const titleParts = [
                          `${employee.name} · ${formatDateLabel(date)}`,
                          row
                            ? attendanceLabel(row.status)
                            : schedule.isOff
                              ? "Weekly Off (scheduled)"
                              : "Unmarked",
                          row?.note ? `Note: ${row.note}` : "",
                        ].filter(Boolean);
                        return (
                          <td key={date} className="p-0.5 text-center">
                            <button
                              type="button"
                              title={titleParts.join(" · ")}
                              onClick={() => openCell(employee, date)}
                              className={`h-7 w-8 rounded border p-0 text-[10px] transition-colors ${style} hover:border-teal-500`}
                            >
                              {display}
                            </button>
                          </td>
                        );
                      })}
                      <td className="px-2 py-1 text-[10px] leading-4 text-slate-500">
                        <span className="text-emerald-700">P{counts.present}</span>{" "}
                        <span className="text-rose-600">A{counts.absent}</span>{" "}
                        <span className="text-amber-700">½{counts.half_day}</span>{" "}
                        <span className="text-sky-700">PL{counts.paid_leave}</span>{" "}
                        <span className="text-orange-700">UL{counts.unpaid_leave}</span>{" "}
                        <span className="text-slate-500">WO{counts.weekly_off}</span>{" "}
                        <span className="text-violet-700">H{counts.holiday}</span>{" "}
                        <span className="text-slate-400">—{counts.unmarked}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="border-t border-slate-100 px-4 py-2 text-xs text-slate-400">
          Scheduled weekly offs are paid days for monthly staff and count as weekly off automatically.
          Unmarked working days are treated as loss of pay at payroll; use the bulk mark button or
          mark days individually.
        </p>
      </Card>

      <Modal
        open={Boolean(cell)}
        title={cell ? `${cell.employee.name} · ${formatDateLabel(cell.date)}` : "Attendance"}
        onClose={() => setCell(null)}
      >
        {cell && (
          <div className="space-y-3">
            <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
              Scheduled:{" "}
              <b>
                {cell.schedule.isOff
                  ? "Weekly Off"
                  : cell.schedule.shift
                    ? `${cell.schedule.shift.name} · ${cell.schedule.shift.start_time}–${cell.schedule.shift.end_time}`
                    : "No shift assigned"}
              </b>
              {cell.schedule.shift && !cell.schedule.isOff
                ? ` · ${formatHours(shiftDurationMinutes(cell.schedule.shift))} after break`
                : ""}
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Labeled label="Status">
                <Select
                  value={form.status}
                  disabled={readOnly}
                  onChange={(e) =>
                    setForm({ ...form, status: e.target.value as AttendanceStatus })
                  }
                >
                  {ATTENDANCE_STATUSES.map((status) => (
                    <option key={status.value} value={status.value}>
                      {status.label}
                    </option>
                  ))}
                </Select>
              </Labeled>
              <Labeled label="Shift (for hours / record)">
                <Select
                  value={form.shiftId}
                  disabled={readOnly}
                  onChange={(e) => setForm({ ...form, shiftId: e.target.value })}
                >
                  <option value="">No shift</option>
                  {shifts.map((shift) => (
                    <option key={shift.id} value={shift.id}>
                      {shift.name} ({shift.start_time}–{shift.end_time})
                    </option>
                  ))}
                </Select>
              </Labeled>
              <Labeled label="Check-in">
                <TextInput
                  type="time"
                  value={form.checkIn}
                  disabled={readOnly}
                  onChange={(e) => setForm({ ...form, checkIn: e.target.value })}
                />
              </Labeled>
              <Labeled label="Check-out">
                <TextInput
                  type="time"
                  value={form.checkOut}
                  disabled={readOnly}
                  onChange={(e) => setForm({ ...form, checkOut: e.target.value })}
                />
              </Labeled>
              <Labeled label="Worked minutes (blank = shift default)">
                <TextInput
                  value={form.workedMinutes}
                  inputMode="numeric"
                  disabled={readOnly}
                  placeholder="e.g. 480"
                  onChange={(e) => setForm({ ...form, workedMinutes: e.target.value })}
                />
              </Labeled>
              <Labeled label="Overtime minutes">
                <TextInput
                  value={form.overtimeMinutes}
                  inputMode="numeric"
                  disabled={readOnly}
                  placeholder="0"
                  onChange={(e) => setForm({ ...form, overtimeMinutes: e.target.value })}
                />
              </Labeled>
            </div>
            <Labeled label="Note">
              <TextInput
                value={form.note}
                disabled={readOnly}
                onChange={(e) => setForm({ ...form, note: e.target.value })}
              />
            </Labeled>
            <ErrorNote message={cellError} />
            <div className="flex flex-wrap justify-end gap-2">
              {cell.existing && !readOnly && (
                <Btn variant="danger" disabled={cellBusy} onClick={() => void clearCell()}>
                  Clear attendance
                </Btn>
              )}
              <Btn onClick={() => setCell(null)}>Close</Btn>
              {!readOnly && (
                <Btn variant="primary" disabled={cellBusy} onClick={() => void saveCell()}>
                  {cellBusy ? "Saving…" : "Save attendance"}
                </Btn>
              )}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

// ===================================================================
// Payroll tab (administrator only)
// ===================================================================

function PayrollTab({
  month,
  setMonth,
  monitor,
  userId,
}: {
  month: string;
  setMonth: (month: string) => void;
  monitor: boolean;
  userId: string;
}) {
  const [preview, setPreview] = useState<PayrollPreview | null>(null);
  const [run, setRun] = useState<PayrollRunRow | null>(null);
  const [payslips, setPayslips] = useState<PayslipRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const [adjustFor, setAdjustFor] = useState<PayrollPreviewRow | null>(null);
  const [adjustments, setAdjustments] = useState<PayrollAdjustmentRow[]>([]);
  const [adjName, setAdjName] = useState("");
  const [adjKind, setAdjKind] = useState<PayrollAdjustmentKind>("earning");
  const [adjAmount, setAdjAmount] = useState("");
  const [adjNote, setAdjNote] = useState("");
  const [adjError, setAdjError] = useState("");
  const [adjBusy, setAdjBusy] = useState(false);

  const [payslipFor, setPayslipFor] = useState<PayslipRow | null>(null);
  const [payFor, setPayFor] = useState<PayslipRow | null>(null);
  const [payDate, setPayDate] = useState(localDateKey());
  const [payMode, setPayMode] = useState<string>("bank");
  const [payRef, setPayRef] = useState("");
  const [payNote, setPayNote] = useState("");
  const [payError, setPayError] = useState("");
  const [payBusy, setPayBusy] = useState(false);

  const load = async () => {
    const db = await getDb();
    const { run: existingRun, payslips: existingPayslips } = await getPayrollRun(db, month);
    if (existingRun) {
      setRun(existingRun);
      setPayslips(existingPayslips);
      setPreview(null);
    } else {
      setRun(null);
      setPayslips([]);
      setPreview(await computePayrollPreview(db, month));
    }
    setLoading(false);
  };

  useEffect(() => {
    setLoading(true);
    setMessage("");
    void load().catch((err) => {
      setError(err instanceof Error ? err.message : "Could not load payroll");
      setLoading(false);
    });
  }, [month]);

  const reloadAdjustments = async (employeeId: string) => {
    const db = await getDb();
    const [tenantClause, tenantParams] = tenantAnd();
    setAdjustments(
      await db.all<PayrollAdjustmentRow>(
        `SELECT * FROM payroll_adjustments
         WHERE month = ? AND employee_id = ? AND deleted = 0 ${tenantClause}
         ORDER BY created_at`,
        [month, employeeId, ...tenantParams]
      )
    );
  };

  const openAdjust = async (row: PayrollPreviewRow) => {
    setAdjustFor(row);
    setAdjName("");
    setAdjKind("earning");
    setAdjAmount("");
    setAdjNote("");
    setAdjError("");
    try {
      await reloadAdjustments(row.employeeId);
    } catch (err) {
      setAdjError(err instanceof Error ? err.message : "Could not load adjustments");
    }
  };

  const addAdjustment = async () => {
    if (!adjustFor || !userId) return;
    setAdjBusy(true);
    setAdjError("");
    try {
      const db = await getDb();
      await savePayrollAdjustment(
        db,
        {
          employeeId: adjustFor.employeeId,
          month,
          kind: adjKind,
          name: adjName,
          amountPaise: Math.round(Number(adjAmount || 0) * 100),
          note: adjNote,
        },
        userId
      );
      setAdjName("");
      setAdjAmount("");
      setAdjNote("");
      await reloadAdjustments(adjustFor.employeeId);
      await load();
      const refreshed = (await computePayrollPreview(db, month)).rows.find(
        (row) => row.employeeId === adjustFor.employeeId
      );
      if (refreshed) setAdjustFor(refreshed);
    } catch (err) {
      setAdjError(err instanceof Error ? err.message : "Could not add adjustment");
    } finally {
      setAdjBusy(false);
    }
  };

  const removeAdjustment = async (id: string) => {
    if (!adjustFor || !userId) return;
    setAdjBusy(true);
    setAdjError("");
    try {
      const db = await getDb();
      await deletePayrollAdjustment(db, id, userId);
      await reloadAdjustments(adjustFor.employeeId);
      await load();
      const refreshed = (await computePayrollPreview(db, month)).rows.find(
        (row) => row.employeeId === adjustFor.employeeId
      );
      if (refreshed) setAdjustFor(refreshed);
    } catch (err) {
      setAdjError(err instanceof Error ? err.message : "Could not remove adjustment");
    } finally {
      setAdjBusy(false);
    }
  };

  const finalize = async () => {
    if (!userId) return;
    if (
      !window.confirm(
        `Finalize payroll for ${monthLabel(
          month
        )}? Payslips will be generated and attendance, roster, salary and adjustments for the month will be locked.`
      )
    ) {
      return;
    }
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const db = await getDb();
      const result = await finalizePayroll(db, month, userId);
      setMessage(
        `Payroll finalized for ${result.employeeCount} employee(s) · net ${formatINR(
          result.netPaise
        )}`
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not finalize payroll");
    } finally {
      setBusy(false);
    }
  };

  const openPay = (payslip: PayslipRow) => {
    setPayFor(payslip);
    setPayDate(localDateKey());
    setPayMode("bank");
    setPayRef("");
    setPayNote("");
    setPayError("");
  };

  const submitPay = async () => {
    if (!payFor || !userId) return;
    setPayBusy(true);
    setPayError("");
    try {
      const db = await getDb();
      await markPayslipPaid(
        db,
        {
          payslipId: payFor.id,
          paidAt: toEpochFromDateInput(payDate),
          mode: payMode,
          reference: payRef,
          note: payNote,
        },
        userId
      );
      setPayFor(null);
      await load();
    } catch (err) {
      setPayError(err instanceof Error ? err.message : "Could not mark payslip paid");
    } finally {
      setPayBusy(false);
    }
  };

  const missingSalary = preview
    ? preview.rows.filter((row) => row.warnings.includes("No salary structure"))
    : [];
  const negativeNet = preview ? preview.rows.filter((row) => row.netPaise < 0) : [];
  const unmarkedRows = preview
    ? preview.rows.filter((row) => row.summary.unmarked > 0)
    : [];
  const blocked = missingSalary.length > 0 || negativeNet.length > 0;

  const paidCount = payslips.filter((payslip) => payslip.paid_at != null).length;
  const paidNet = payslips
    .filter((payslip) => payslip.paid_at != null)
    .reduce((sum, payslip) => sum + payslip.net_paise, 0);

  return (
    <div className="space-y-4">
      <ErrorNote message={error} />
      <Card>
        <div className="flex flex-wrap items-end gap-2 border-b border-slate-200 p-3">
          <Labeled label="Payroll month">
            <TextInput type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
          </Labeled>
          {run && (
            <div className="ml-auto rounded-full bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-700">
              Finalized · {formatDateTime(run.finalized_at)}
            </div>
          )}
          {!run && !monitor && (
            <Btn
              className="ml-auto"
              variant="primary"
              disabled={busy || loading || !preview || preview.rows.length === 0 || blocked}
              onClick={() => void finalize()}
            >
              {busy ? "Finalizing…" : "Finalize payroll"}
            </Btn>
          )}
        </div>
        {run && (
          <p className="border-b border-slate-100 px-3 py-2 text-xs text-slate-500">
            Payroll is locked. Attendance, roster, salary structures and adjustments for{" "}
            {monthLabel(month)} cannot be changed. Mark payslips paid as you disburse salaries.
            Salary payments are tracked here and are not posted to the Expenses module.
          </p>
        )}
        {message && (
          <p className="border-b border-emerald-100 bg-emerald-50 px-3 py-2 text-xs text-emerald-700">
            {message}
          </p>
        )}

        {loading ? (
          <p className="p-6 text-center text-sm text-slate-400">Calculating payroll…</p>
        ) : run ? (
          <div className="p-3">
            <div className="grid gap-3 sm:grid-cols-4">
              <PayStat label="Employees" value={String(run.employee_count)} />
              <PayStat label="Gross pay" value={formatINR(run.gross_paise)} />
              <PayStat label="Deductions" value={formatINR(run.deductions_paise)} />
              <PayStat label="Net payable" value={formatINR(run.net_paise)} tone="teal" />
            </div>
            <div className="mt-3 flex flex-wrap gap-2 text-xs text-slate-500">
              <span className="rounded-full bg-slate-100 px-2.5 py-1">
                Paid {paidCount} of {payslips.length} payslip(s)
              </span>
              <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-emerald-700">
                Paid net {formatINR(paidNet)}
              </span>
              <span className="rounded-full bg-amber-50 px-2.5 py-1 text-amber-700">
                Unpaid net {formatINR(Math.max(0, run.net_paise - paidNet))}
              </span>
            </div>
          </div>
        ) : preview ? (
          <div className="p-3">
            <div className="grid gap-3 sm:grid-cols-4">
              <PayStat label="Employees" value={String(preview.totals.employeeCount)} />
              <PayStat label="Gross pay" value={formatINR(preview.totals.grossPaise)} />
              <PayStat label="Deductions" value={formatINR(preview.totals.deductionsPaise)} />
              <PayStat label="Net payable" value={formatINR(preview.totals.netPaise)} tone="teal" />
            </div>
            {(missingSalary.length > 0 || negativeNet.length > 0 || unmarkedRows.length > 0) && (
              <div className="mt-3 space-y-1 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
                {missingSalary.length > 0 && (
                  <p>
                    <b>Salary structure missing:</b>{" "}
                    {missingSalary.map((row) => row.employeeName).join(", ")}. Add a salary
                    structure before finalizing.
                  </p>
                )}
                {negativeNet.length > 0 && (
                  <p>
                    <b>Deductions exceed gross:</b>{" "}
                    {negativeNet.map((row) => row.employeeName).join(", ")}. Adjust before
                    finalizing.
                  </p>
                )}
                {unmarkedRows.length > 0 && (
                  <p>
                    <b>Unmarked attendance:</b>{" "}
                    {unmarkedRows
                      .map((row) => `${row.employeeName} (${row.summary.unmarked})`)
                      .join(", ")}
                    . Unmarked working days are treated as loss of pay; review the Attendance tab.
                  </p>
                )}
              </div>
            )}
          </div>
        ) : null}
      </Card>

      {!loading && run && (
        <Card>
          <div className="border-b border-slate-200 p-3">
            <h2 className="text-sm font-semibold">Payslips — {monthLabel(month)}</h2>
            <p className="text-xs text-slate-500">
              Print a payslip, mark it paid with the mode and reference, or review payment details.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                  <th className="px-4 py-2.5">Employee</th>
                  <th className="px-4 py-2.5">Pay basis</th>
                  <th className="px-4 py-2.5 text-right">Gross</th>
                  <th className="px-4 py-2.5 text-right">Deductions</th>
                  <th className="px-4 py-2.5 text-right">Net pay</th>
                  <th className="px-4 py-2.5">Payment</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {payslips.map((payslip) => (
                  <tr key={payslip.id} className="border-b border-slate-100 last:border-0">
                    <td className="px-4 py-2.5">
                      <p className="font-medium">{payslip.employee_name}</p>
                      <p className="text-[11px] text-slate-400">
                        {[payslip.employee_code, payslip.department, payslip.designation]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-500">
                      {PAY_TYPE_LABELS[payslip.pay_type]} ·{" "}
                      {payslipUnitsLabel(payslip.pay_type, payslip.paid_units, payslip.worked_minutes)}
                    </td>
                    <td className="num px-4 py-2.5 text-right">
                      {formatINR(payslip.gross_paise)}
                    </td>
                    <td className="num px-4 py-2.5 text-right text-slate-500">
                      {formatINR(payslip.deductions_paise)}
                    </td>
                    <td className="num px-4 py-2.5 text-right font-semibold">
                      {formatINR(payslip.net_paise)}
                    </td>
                    <td className="px-4 py-2.5 text-xs">
                      {payslip.paid_at ? (
                        <>
                          <span className="rounded-full bg-emerald-50 px-2 py-0.5 font-medium text-emerald-700">
                            Paid
                          </span>
                          <span className="mt-1 block text-slate-500">
                            {formatDate(payslip.paid_at)} · {payslip.payment_mode}
                            {payslip.payment_reference ? ` · ${payslip.payment_reference}` : ""}
                          </span>
                        </>
                      ) : (
                        <span className="rounded-full bg-amber-50 px-2 py-0.5 font-medium text-amber-700">
                          Unpaid
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      <Btn variant="ghost" onClick={() => setPayslipFor(payslip)}>
                        <Icon name="printer" className="h-3.5 w-3.5" /> Payslip
                      </Btn>
                      {!payslip.paid_at && !monitor && (
                        <Btn variant="primary" onClick={() => openPay(payslip)}>
                          Mark paid
                        </Btn>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {!loading && preview && (
        <Card>
          <div className="border-b border-slate-200 p-3">
            <h2 className="text-sm font-semibold">Payroll preview — {monthLabel(month)}</h2>
            <p className="text-xs text-slate-500">
              Calculated from attendance, default shifts/roster, salary structure and adjustments.
              Finalize to generate locked payslips.
            </p>
          </div>
          {preview.rows.length === 0 ? (
            <EmptyState message="No eligible employees" hint="Add active employees first." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                    <th className="px-4 py-2.5">Employee</th>
                    <th className="px-4 py-2.5">Pay basis</th>
                    <th className="px-4 py-2.5 text-right">Paid units</th>
                    <th className="px-4 py-2.5 text-right">Gross</th>
                    <th className="px-4 py-2.5 text-right">Deductions</th>
                    <th className="px-4 py-2.5 text-right">Net pay</th>
                    <th className="px-4 py-2.5">Notes</th>
                    <th className="px-4 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((row) => (
                    <tr key={row.employeeId} className="border-b border-slate-100 last:border-0">
                      <td className="px-4 py-2.5">
                        <p className="font-medium">{row.employeeName}</p>
                        <p className="text-[11px] text-slate-400">
                          {[row.employeeCode, row.department, row.designation]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-500">
                        {PAY_TYPE_LABELS[row.payType]}
                        <span className="block text-[10px] text-slate-400">
                          {row.effectiveFrom
                            ? `effective ${formatDateLabel(row.effectiveFrom)}`
                            : "no structure"}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-right text-xs text-slate-600">
                        {payslipUnitsLabel(row.payType, row.paidUnits, row.workedMinutes)}
                        {row.payType === "monthly" && (
                          <span className="block text-[10px] text-slate-400">
                            of {row.totalDays} days
                          </span>
                        )}
                        {row.overtimeMinutes > 0 && (
                          <span className="block text-[10px] text-slate-400">
                            OT {formatHours(row.overtimeMinutes)}
                          </span>
                        )}
                      </td>
                      <td className="num px-4 py-2.5 text-right">{formatINR(row.grossPaise)}</td>
                      <td className="num px-4 py-2.5 text-right text-slate-500">
                        {formatINR(row.deductionsPaise)}
                      </td>
                      <td className="num px-4 py-2.5 text-right font-semibold">
                        {formatINR(row.netPaise)}
                      </td>
                      <td className="max-w-[220px] px-4 py-2.5 text-[11px] text-amber-700">
                        {row.warnings.length > 0 ? row.warnings.join(" · ") : "—"}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        {!monitor && (
                          <Btn variant="ghost" onClick={() => void openAdjust(row)}>
                            Adjust
                            {row.adjustments.length > 0 ? ` (${row.adjustments.length})` : ""}
                          </Btn>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t border-slate-200 bg-slate-50 text-sm font-semibold">
                    <td className="px-4 py-2.5" colSpan={3}>
                      Totals · {preview.totals.employeeCount} employee(s)
                    </td>
                    <td className="num px-4 py-2.5 text-right">
                      {formatINR(preview.totals.grossPaise)}
                    </td>
                    <td className="num px-4 py-2.5 text-right">
                      {formatINR(preview.totals.deductionsPaise)}
                    </td>
                    <td className="num px-4 py-2.5 text-right">
                      {formatINR(preview.totals.netPaise)}
                    </td>
                    <td colSpan={2} />
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </Card>
      )}

      <Modal
        open={Boolean(adjustFor)}
        title={adjustFor ? `Payroll adjustments — ${adjustFor.employeeName}` : "Adjustments"}
        onClose={() => setAdjustFor(null)}
      >
        {adjustFor && (
          <div className="space-y-3">
            <p className="text-xs text-slate-500">
              One-off earnings or deductions for {monthLabel(month)}. Use these for incentives,
              arrears, advances, canteen or other exceptions. They are available only before
              payroll is finalized.
            </p>
            {adjustments.length === 0 ? (
              <p className="rounded-lg border border-dashed border-slate-300 p-3 text-center text-xs text-slate-400">
                No adjustments for this employee.
              </p>
            ) : (
              <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 text-sm">
                {adjustments.map((adjustment) => (
                  <li key={adjustment.id} className="flex items-center justify-between gap-2 px-3 py-2">
                    <span>
                      <span
                        className={`mr-1.5 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                          adjustment.kind === "earning"
                            ? "bg-emerald-50 text-emerald-700"
                            : "bg-rose-50 text-rose-600"
                        }`}
                      >
                        {adjustment.kind}
                      </span>
                      {adjustment.name}
                      {adjustment.note ? (
                        <span className="block text-[11px] text-slate-400">{adjustment.note}</span>
                      ) : null}
                    </span>
                    <span className="flex items-center gap-2">
                      <span className="num font-medium">
                        {formatINR(adjustment.amount_paise)}
                      </span>
                      {!monitor && (
                        <button
                          type="button"
                          disabled={adjBusy}
                          onClick={() => void removeAdjustment(adjustment.id)}
                          className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                          title="Remove adjustment"
                        >
                          <Icon name="x" className="h-4 w-4" />
                        </button>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {!monitor && (
              <div className="rounded-lg bg-slate-50 p-3">
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Add adjustment
                </p>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Labeled label="Name *">
                    <TextInput
                      value={adjName}
                      onChange={(e) => setAdjName(e.target.value)}
                      placeholder="e.g. Overtime incentive, Advance recovery"
                    />
                  </Labeled>
                  <Labeled label="Kind">
                    <Select
                      value={adjKind}
                      onChange={(e) => setAdjKind(e.target.value as PayrollAdjustmentKind)}
                    >
                      <option value="earning">Earning (+)</option>
                      <option value="deduction">Deduction (−)</option>
                    </Select>
                  </Labeled>
                  <Labeled label="Amount (₹) *">
                    <TextInput
                      value={adjAmount}
                      onChange={(e) => setAdjAmount(e.target.value)}
                      inputMode="decimal"
                      placeholder="0.00"
                    />
                  </Labeled>
                  <Labeled label="Note">
                    <TextInput value={adjNote} onChange={(e) => setAdjNote(e.target.value)} />
                  </Labeled>
                </div>
                <ErrorNote message={adjError} />
                <div className="mt-2 flex justify-end">
                  <Btn variant="primary" disabled={adjBusy} onClick={() => void addAdjustment()}>
                    {adjBusy ? "Saving…" : "Add adjustment"}
                  </Btn>
                </div>
              </div>
            )}
            <div className="flex justify-end">
              <Btn onClick={() => setAdjustFor(null)}>Close</Btn>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(payFor)}
        title={payFor ? `Mark paid — ${payFor.employee_name}` : "Mark paid"}
        onClose={() => setPayFor(null)}
      >
        {payFor && (
          <div className="space-y-3">
            <p className="text-xs text-slate-500">
              Net payable: <b>{formatINR(payFor.net_paise)}</b> for {monthLabel(payFor.month)}.
              Recording payment is final and cannot be edited; salary payments are not added to the
              Expenses module.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Labeled label="Payment date *">
                <TextInput
                  type="date"
                  value={payDate}
                  onChange={(e) => setPayDate(e.target.value)}
                />
              </Labeled>
              <Labeled label="Mode">
                <Select value={payMode} onChange={(e) => setPayMode(e.target.value)}>
                  {PAYSLIP_PAYMENT_MODES.map((mode) => (
                    <option key={mode} value={mode}>
                      {mode.toUpperCase()}
                    </option>
                  ))}
                </Select>
              </Labeled>
              <Labeled label="Reference / UTR / cheque no.">
                <TextInput value={payRef} onChange={(e) => setPayRef(e.target.value)} />
              </Labeled>
              <Labeled label="Note">
                <TextInput value={payNote} onChange={(e) => setPayNote(e.target.value)} />
              </Labeled>
            </div>
            <ErrorNote message={payError} />
            <div className="flex justify-end gap-2">
              <Btn onClick={() => setPayFor(null)}>Cancel</Btn>
              <Btn variant="primary" disabled={payBusy} onClick={() => void submitPay()}>
                {payBusy ? "Saving…" : "Mark paid"}
              </Btn>
            </div>
          </div>
        )}
      </Modal>

      {payslipFor && <PayslipPrintModal payslip={payslipFor} onClose={() => setPayslipFor(null)} />}
    </div>
  );
}

function PayStat({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: "teal";
}) {
  return (
    <div className="rounded-lg border border-slate-200 p-3">
      <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className={`num mt-1 text-lg font-semibold ${tone === "teal" ? "text-teal-700" : ""}`}>
        {value}
      </p>
    </div>
  );
}

// ===================================================================
// Printable payslip modal
// ===================================================================

function PayslipPrintModal({
  payslip,
  onClose,
}: {
  payslip: PayslipRow;
  onClose: () => void;
}) {
  const [lab, setLab] = useState<Record<string, string>>({});

  useEffect(() => {
    document.body.classList.add("printing-report");
    return () => document.body.classList.remove("printing-report");
  }, []);

  useEffect(() => {
    void (async () => {
      const db = await getDb();
      setLab(
        await getSettings(db, [
          "lab_name",
          "lab_address",
          "lab_phone",
          "lab_gstin",
          "logo_data",
          ...PRINT_LETTERHEAD_KEYS,
        ])
      );
    })();
  }, []);

  const earnings = parsePayslipLines(payslip.earnings_json);
  const deductions = parsePayslipLines(payslip.deductions_json);
  const printConfig = readInvoicePrintLetterhead(lab);

  return (
    <div className="print-modal fixed inset-0 z-40 overflow-y-auto bg-slate-900/50 p-0 sm:p-6">
      <PrintPageStyle config={printConfig} />
      <div className="mx-auto w-full max-w-3xl">
        <div className="no-print flex items-center justify-between gap-2 rounded-t-xl bg-white px-4 py-2.5">
          <span className="text-sm font-medium">Payslip preview — {payslip.employee_name}</span>
          <div className="flex gap-2">
            <Btn onClick={onClose}>Close</Btn>
            <Btn variant="primary" onClick={printA4}>
              <Icon name="printer" className="h-4 w-4" /> Print payslip
            </Btn>
          </div>
        </div>
        <div className="no-print bg-white px-4 pb-2">
          <PrintLetterheadHint config={printConfig} />
        </div>

        <div className="print-area bg-white p-8 shadow-xl sm:rounded-b-xl print:shadow-none">
          <div className="flex items-start justify-between gap-6 border-b border-slate-300 pb-3">
            <div className={`flex items-start gap-3 ${printLetterheadHideClass(printConfig)}`}>
              {lab.logo_data && (
                <img
                  src={lab.logo_data}
                  alt=""
                  className="max-h-16 max-w-28 shrink-0 object-contain"
                />
              )}
              <div>
                <h1 className="text-lg font-bold uppercase tracking-wide">
                  {lab.lab_name || "Hospital"}
                </h1>
                {lab.lab_address && (
                  <p className="mt-1 whitespace-pre-line text-xs text-slate-600">
                    {lab.lab_address}
                  </p>
                )}
                <p className="mt-1 text-xs text-slate-600">
                  {lab.lab_phone && `Phone: ${lab.lab_phone}`}
                  {lab.lab_gstin && ` | GSTIN: ${lab.lab_gstin}`}
                </p>
              </div>
            </div>
            <div className="ml-auto text-right">
              <p className="text-sm font-bold uppercase tracking-widest text-slate-700">Payslip</p>
              <p className="mt-1 text-xs font-semibold">{monthLabel(payslip.month)}</p>
              <p className="mt-0.5 text-[10px] text-slate-500">
                Employee code: {payslip.employee_code || "—"}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4 border-b border-slate-200 py-3 text-xs">
            <div>
              <p className="font-semibold text-slate-500">Employee</p>
              <p className="mt-0.5 text-sm font-semibold">{payslip.employee_name}</p>
              <p className="text-slate-600">
                {[payslip.designation, payslip.department].filter(Boolean).join(" · ") || "—"}
              </p>
            </div>
            <div className="text-right">
              <p className="font-semibold text-slate-500">Pay summary</p>
              <p className="mt-0.5">
                {PAY_TYPE_LABELS[payslip.pay_type]} ·{" "}
                {payslipUnitsLabel(payslip.pay_type, payslip.paid_units, payslip.worked_minutes)}
              </p>
              {payslip.pay_type === "monthly" && (
                <p className="text-slate-500">Total month days: {payslip.total_days}</p>
              )}
              {payslip.overtime_minutes > 0 && (
                <p className="text-slate-500">
                  Overtime: {formatHours(payslip.overtime_minutes)}
                </p>
              )}
            </div>
          </div>

          <div className="grid gap-4 py-4 sm:grid-cols-2">
            <div>
              <p className="mb-1 border-b border-slate-200 pb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Earnings
              </p>
              <table className="w-full text-xs">
                <tbody>
                  {earnings.length === 0 ? (
                    <tr>
                      <td className="py-1 text-slate-400">No earnings</td>
                    </tr>
                  ) : (
                    earnings.map((line, index) => (
                      <tr key={`${line.name}-${index}`} className="border-b border-slate-100">
                        <td className="py-1.5 pr-2 text-slate-600">{line.name}</td>
                        <td className="num py-1.5 text-right">{formatINR(line.amount_paise)}</td>
                      </tr>
                    ))
                  )}
                  <tr className="font-semibold">
                    <td className="py-2 pr-2">Gross earnings</td>
                    <td className="num py-2 text-right">{formatINR(payslip.gross_paise)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div>
              <p className="mb-1 border-b border-slate-200 pb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Deductions
              </p>
              <table className="w-full text-xs">
                <tbody>
                  {deductions.length === 0 ? (
                    <tr>
                      <td className="py-1 text-slate-400">No deductions</td>
                    </tr>
                  ) : (
                    deductions.map((line, index) => (
                      <tr key={`${line.name}-${index}`} className="border-b border-slate-100">
                        <td className="py-1.5 pr-2 text-slate-600">{line.name}</td>
                        <td className="num py-1.5 text-right">{formatINR(line.amount_paise)}</td>
                      </tr>
                    ))
                  )}
                  <tr className="font-semibold">
                    <td className="py-2 pr-2">Total deductions</td>
                    <td className="num py-2 text-right">{formatINR(payslip.deductions_paise)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <div className="ml-auto w-full max-w-sm rounded-lg bg-slate-50 p-3 text-sm">
            <div className="flex justify-between border-b border-slate-200 pb-2">
              <span className="text-slate-500">Gross earnings</span>
              <span className="num">{formatINR(payslip.gross_paise)}</span>
            </div>
            <div className="flex justify-between border-b border-slate-200 py-2">
              <span className="text-slate-500">Total deductions</span>
              <span className="num">{formatINR(payslip.deductions_paise)}</span>
            </div>
            <div className="flex justify-between pt-2 text-base font-bold">
              <span>Net payable</span>
              <span className="num">{formatINR(payslip.net_paise)}</span>
            </div>
            <p className="mt-1 text-[10px] text-slate-500">
              {amountInWords(payslip.net_paise)}
            </p>
          </div>

          <div className="mt-4 border-t border-slate-200 pt-3 text-xs text-slate-600">
            {payslip.paid_at ? (
              <p>
                Paid on <b>{formatDate(payslip.paid_at)}</b> via{" "}
                <b className="uppercase">{payslip.payment_mode}</b>
                {payslip.payment_reference ? ` · Ref ${payslip.payment_reference}` : ""}
                {payslip.payment_note ? ` · ${payslip.payment_note}` : ""}
              </p>
            ) : (
              <p className="font-medium text-amber-700">Payment pending</p>
            )}
          </div>

          <div className="mt-10 flex items-end justify-between text-[10px] text-slate-500">
            <p>This is a system-generated payslip.</p>
            <div className="text-right">
              <p className="mb-8">For {lab.lab_name || "Hospital"}</p>
              <p className="border-t border-slate-400 pt-1">Authorised signatory</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
