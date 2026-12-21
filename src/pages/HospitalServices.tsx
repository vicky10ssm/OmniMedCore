// Hospital service catalogue: the charges posted to an admission's hospital bill.
// Services are tenant-wide, editable by operators and administrators, and are
// deactivated rather than deleted so historical charges keep their reference.

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useAuth } from "../auth/AuthContext";
import { useMonitor } from "../app/MonitorContext";
import { getDb } from "../db";
import { writeAudit } from "../db/audit";
import { formatINR, getDeviceId, now, uuid } from "../db/helpers";
import { getCurrentTenantId, tenantAnd } from "../db/tenant";
import type { HospitalServiceRow } from "../db/types";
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
} from "../ui/kit";

const SUGGESTED_CATEGORIES = [
  "Room",
  "Nursing",
  "Procedure",
  "Consultation",
  "Consumable",
];

const GST_OPTIONS = ["0", "5", "12", "18"];

interface ServiceFormState {
  code: string;
  name: string;
  category: string;
  price: string;
  gst: string;
  sac: string;
}

const EMPTY_FORM: ServiceFormState = {
  code: "",
  name: "",
  category: "Room",
  price: "",
  gst: "0",
  sac: "9993",
};

export default function HospitalServices() {
  const { user } = useAuth();
  const { monitor } = useMonitor();
  const [rows, setRows] = useState<HospitalServiceRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "inactive">("all");

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<HospitalServiceRow | null>(null);
  const [form, setForm] = useState<ServiceFormState>(EMPTY_FORM);
  const [formError, setFormError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = async () => {
    const db = await getDb();
    const [tenantClause, tenantParams] = tenantAnd();
    setRows(
      await db.all<HospitalServiceRow>(
        `SELECT * FROM hospital_services WHERE deleted = 0 ${tenantClause}
         ORDER BY category COLLATE NOCASE, name COLLATE NOCASE`,
        tenantParams
      )
    );
    setLoaded(true);
  };

  useEffect(() => {
    void load().catch((e) =>
      setError(e instanceof Error ? e.message : "Could not load hospital services")
    );
  }, []);

  const categories = useMemo(() => {
    const seen = new Set<string>();
    for (const row of rows) {
      const category = row.category.trim();
      if (category) seen.add(category);
    }
    return [...seen].sort((a, b) => a.localeCompare(b));
  }, [rows]);

  const categorySuggestions = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const name of [...SUGGESTED_CATEGORIES, ...categories]) {
      const key = name.trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(name);
    }
    return out;
  }, [categories]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((r) => {
      if (categoryFilter !== "all" && r.category !== categoryFilter) return false;
      if (statusFilter === "active" && r.is_active !== 1) return false;
      if (statusFilter === "inactive" && r.is_active === 1) return false;
      if (!q) return true;
      return (
        r.name.toLowerCase().includes(q) ||
        r.code.toLowerCase().includes(q) ||
        r.category.toLowerCase().includes(q) ||
        r.sac_code.toLowerCase().includes(q)
      );
    });
  }, [rows, query, categoryFilter, statusFilter]);

  const counts = useMemo(
    () => ({
      total: rows.length,
      active: rows.filter((r) => r.is_active === 1).length,
      unpriced: rows.filter((r) => r.is_active === 1 && r.price_paise === 0).length,
    }),
    [rows]
  );

  const openNew = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setFormError("");
    setModalOpen(true);
  };

  const openEdit = (row: HospitalServiceRow) => {
    setEditing(row);
    setForm({
      code: row.code,
      name: row.name,
      category: row.category || "Room",
      price: (row.price_paise / 100).toFixed(2),
      gst: String(row.gst_rate_bp / 100),
      sac: row.sac_code || "9993",
    });
    setFormError("");
    setModalOpen(true);
  };

  const gstChoices = useMemo(() => {
    const current = form.gst.trim();
    if (!current || GST_OPTIONS.includes(current)) return GST_OPTIONS;
    return [...GST_OPTIONS, current].sort((a, b) => Number(a) - Number(b));
  }, [form.gst]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!user) return;
    const name = form.name.trim();
    const category = form.category.trim() || "Room";
    const code = form.code.trim().toUpperCase();
    const price = Number(form.price || 0);
    const gst = Number(form.gst || 0);
    const sac = form.sac.trim();
    if (!name) return setFormError("Service name is required");
    if (!Number.isFinite(price) || price < 0) return setFormError("Enter a valid price");
    if (!Number.isFinite(gst) || gst < 0 || gst > 100) {
      return setFormError("GST must be between 0 and 100");
    }
    setBusy(true);
    setFormError("");
    try {
      const db = await getDb();
      const [tenantClause, tenantParams] = tenantAnd();
      if (code) {
        const duplicate = await db.get<{ id: string }>(
          `SELECT id FROM hospital_services
           WHERE deleted = 0 AND upper(trim(code)) = ? ${tenantClause}`,
          [code, ...tenantParams]
        );
        if (duplicate && duplicate.id !== editing?.id) {
          setFormError("A service with this code already exists");
          return;
        }
      }
      const ts = now();
      const pricePaise = Math.round(price * 100);
      const gstBp = Math.round(gst * 100);
      if (editing) {
        await db.tx(async () => {
          await db.run(
            `UPDATE hospital_services
             SET code = ?, name = ?, category = ?, price_paise = ?, gst_rate_bp = ?,
                 sac_code = ?, updated_at = ?, dirty = 1
             WHERE id = ? ${tenantClause}`,
            [
              code,
              name,
              category,
              pricePaise,
              gstBp,
              sac,
              ts,
              editing.id,
              ...tenantParams,
            ]
          );
          await writeAudit(db, {
            userId: user.id,
            action: "hospital.service.update",
            entity: "hospital_service",
            entityId: editing.id,
            detail: `${name}${code ? ` (${code})` : ""} · ${category} · ₹${price.toFixed(
              2
            )} · GST ${gst}% · SAC ${sac || "—"}`,
          });
        });
      } else {
        const id = uuid();
        await db.tx(async () => {
          await db.run(
            `INSERT INTO hospital_services
               (id, code, name, category, price_paise, gst_rate_bp, sac_code, is_active,
                created_at, updated_at, device_id, dirty, deleted, tenant_id)
             VALUES (?,?,?,?,?,?,?,1,?,?,?,1,0,?)`,
            [
              id,
              code,
              name,
              category,
              pricePaise,
              gstBp,
              sac,
              ts,
              ts,
              getDeviceId(),
              getCurrentTenantId(),
            ]
          );
          await writeAudit(db, {
            userId: user.id,
            action: "hospital.service.create",
            entity: "hospital_service",
            entityId: id,
            detail: `${name}${code ? ` (${code})` : ""} · ${category} · ₹${price.toFixed(
              2
            )} · GST ${gst}% · SAC ${sac || "—"}`,
          });
        });
      }
      setModalOpen(false);
      await load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not save service");
    } finally {
      setBusy(false);
    }
  };

  const toggleActive = async (row: HospitalServiceRow) => {
    if (!user) return;
    const nextActive = row.is_active === 1 ? 0 : 1;
    if (
      nextActive === 0 &&
      !window.confirm(`Deactivate ${row.name}? It will disappear from new hospital bills.`)
    ) {
      return;
    }
    setError("");
    try {
      const db = await getDb();
      const [tenantClause, tenantParams] = tenantAnd();
      const ts = now();
      await db.tx(async () => {
        await db.run(
          `UPDATE hospital_services
           SET is_active = ?, updated_at = ?, dirty = 1
           WHERE id = ? ${tenantClause}`,
          [nextActive, ts, row.id, ...tenantParams]
        );
        await writeAudit(db, {
          userId: user.id,
          action:
            nextActive === 1
              ? "hospital.service.reactivate"
              : "hospital.service.deactivate",
          entity: "hospital_service",
          entityId: row.id,
          detail: `${row.name}${row.code ? ` (${row.code})` : ""}`,
        });
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update service");
    }
  };

  return (
    <>
      <PageHeader
        title="Hospital Services"
        subtitle="Charges posted to an admission's hospital bill — room, nursing, procedure, consultation or consumable."
        actions={
          !monitor && (
            <Btn variant="primary" onClick={openNew}>
              <Icon name="plus" className="h-4 w-4" /> Add service
            </Btn>
          )
        }
      />

      <ErrorNote message={error} />

      {loaded && counts.unpriced > 0 && (
        <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
          <b>{counts.unpriced}</b> active service{counts.unpriced === 1 ? "" : "s"} still have a
          ₹0.00 price. Starter services are pre-loaded at ₹0 — click <b>Edit</b> to set your
          centre&apos;s price, GST and SAC before billing.
        </p>
      )}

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
              placeholder="Search code, name, category or SAC…"
              className="pl-9"
            />
          </div>
          <Select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="w-44"
          >
            <option value="all">All categories</option>
            {categories.map((category) => (
              <option key={category} value={category}>
                {category}
              </option>
            ))}
          </Select>
          <Select
            value={statusFilter}
            onChange={(e) =>
              setStatusFilter(e.target.value as "all" | "active" | "inactive")
            }
            className="w-36"
          >
            <option value="all">All statuses</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </Select>
        </div>

        {loaded && filtered.length === 0 ? (
          <EmptyState
            message={
              rows.length === 0
                ? "No hospital services yet"
                : "No services match these filters"
            }
            hint={
              rows.length === 0
                ? "Add the charges your hospital bills use — room, nursing, procedure, consultation or consumable. Operators and administrators can manage this list."
                : "Try a different search, category or status."
            }
            action={
              !monitor && rows.length === 0 ? (
                <Btn variant="primary" onClick={openNew}>
                  <Icon name="plus" className="h-4 w-4" /> Add service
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
                  <th className="px-4 py-2.5">Service</th>
                  <th className="px-4 py-2.5">Category</th>
                  <th className="px-4 py-2.5 text-right">Price</th>
                  <th className="px-4 py-2.5 text-right">GST</th>
                  <th className="px-4 py-2.5">SAC</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((row) => (
                  <tr
                    key={row.id}
                    className={`border-b border-slate-100 last:border-0 ${
                      row.is_active === 1 ? "" : "bg-slate-50/60 text-slate-400"
                    }`}
                  >
                    <td className="num px-4 py-2.5 text-xs text-slate-500">
                      {row.code || "—"}
                    </td>
                    <td className="px-4 py-2.5 font-medium">{row.name}</td>
                    <td className="px-4 py-2.5 text-slate-600">{row.category || "—"}</td>
                    <td className="num px-4 py-2.5 text-right">
                      {formatINR(row.price_paise)}
                    </td>
                    <td className="num px-4 py-2.5 text-right">
                      {row.gst_rate_bp / 100}%
                    </td>
                    <td className="num px-4 py-2.5 text-xs text-slate-500">
                      {row.sac_code || "—"}
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                          row.is_active === 1
                            ? "bg-emerald-50 text-emerald-700"
                            : "bg-slate-100 text-slate-500"
                        }`}
                      >
                        {row.is_active === 1 ? "Active" : "Inactive"}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      {monitor ? (
                        <span className="text-xs text-slate-400">Read-only</span>
                      ) : (
                        <>
                          <Btn variant="ghost" onClick={() => openEdit(row)}>
                            Edit
                          </Btn>
                          <Btn variant="ghost" onClick={() => void toggleActive(row)}>
                            {row.is_active === 1 ? "Deactivate" : "Reactivate"}
                          </Btn>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {loaded && (
          <p className="border-t border-slate-100 px-4 py-2 text-xs text-slate-400">
            {counts.active} active of {counts.total} services · changes apply to new charges;
            services posted on existing bills keep their recorded description and price.
          </p>
        )}
      </Card>

      <Modal
        open={modalOpen}
        title={editing ? "Edit hospital service" : "Add hospital service"}
        onClose={() => setModalOpen(false)}
      >
        <form onSubmit={submit} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Labeled label="Service name *">
              <TextInput
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="e.g. General Ward bed charge"
                autoFocus
              />
            </Labeled>
            <Labeled label="Code">
              <TextInput
                value={form.code}
                onChange={(e) => setForm({ ...form, code: e.target.value })}
                placeholder="e.g. GW"
              />
            </Labeled>
            <Labeled label="Category">
              <TextInput
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
                list="hospital-service-categories"
                placeholder="Room / Nursing / Procedure"
              />
              <datalist id="hospital-service-categories">
                {categorySuggestions.map((category) => (
                  <option key={category} value={category} />
                ))}
              </datalist>
            </Labeled>
            <Labeled label="Price (₹) *">
              <TextInput
                value={form.price}
                onChange={(e) => setForm({ ...form, price: e.target.value })}
                inputMode="decimal"
                placeholder="0.00"
              />
            </Labeled>
            <Labeled label="GST %">
              <Select
                value={form.gst}
                onChange={(e) => setForm({ ...form, gst: e.target.value })}
              >
                {gstChoices.map((rate) => (
                  <option key={rate} value={rate}>
                    {rate}%
                  </option>
                ))}
              </Select>
            </Labeled>
            <Labeled label="SAC">
              <TextInput
                value={form.sac}
                onChange={(e) => setForm({ ...form, sac: e.target.value })}
                placeholder="9993"
              />
            </Labeled>
          </div>
          <ErrorNote message={formError} />
          <div className="flex justify-end gap-2">
            <Btn onClick={() => setModalOpen(false)}>Cancel</Btn>
            <Btn type="submit" variant="primary" disabled={busy}>
              {busy ? "Saving…" : editing ? "Save changes" : "Add service"}
            </Btn>
          </div>
        </form>
      </Modal>
    </>
  );
}
