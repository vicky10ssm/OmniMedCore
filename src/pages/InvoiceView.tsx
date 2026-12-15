import { useEffect, useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { useMonitor } from "../app/MonitorContext";
import { getDb } from "../db";
import { formatDate, formatDateTime, formatINR, rupeesToPaise } from "../db/helpers";
import { referrerLabel, referrerOptionLabel } from "../db/referrer";
import {
  addPayment,
  amendInvoice,
  cancelInvoice,
  computeLine,
  computeTotals,
  type BillLineInput,
  type PaymentMode,
} from "../db/invoicing";
import { printA4, printThermal } from "../db/print";
import { getSettings } from "../db/settings";
import { tenantAnd } from "../db/tenant";
import type {
  DoctorRow,
  InvoiceItemRow,
  InvoiceRow,
  PackageRow,
  PatientRow,
  PaymentRow,
  TestRow,
} from "../db/types";
import {
  Btn,
  Card,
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
import { StatusPill } from "./Invoices";

const MODES: { value: PaymentMode; label: string }[] = [
  { value: "cash", label: "Cash" },
  { value: "upi", label: "UPI" },
  { value: "card", label: "Card" },
  { value: "bank", label: "Bank transfer" },
];

interface CatalogOption {
  kind: "test" | "package";
  id: string;
  name: string;
  category: string;
  price_paise: number;
  gst_rate_bp: number;
}

interface AmendLineDraft {
  key: string;
  id?: string;
  item_type: "test" | "package";
  test_id: string;
  package_id: string;
  description: string;
  gst_rate_bp: number;
  qty: string;
  rate: string;
  discount: string;
}

export default function InvoiceView() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const { user } = useAuth();
  const { monitor } = useMonitor();
  const canAmendInvoice =
    !monitor && (user?.role === "admin" || user?.role === "operator");
  const isAdmin = user?.role === "admin";

  const [invoice, setInvoice] = useState<InvoiceRow | null>(null);
  const [items, setItems] = useState<InvoiceItemRow[]>([]);
  const [payments, setPayments] = useState<PaymentRow[]>([]);
  const [patient, setPatient] = useState<PatientRow | null>(null);
  const [doctor, setDoctor] = useState<DoctorRow | null>(null);
  const [lab, setLab] = useState<Record<string, string>>({});
  const [loaded, setLoaded] = useState(false);

  const [payOpen, setPayOpen] = useState(false);
  const [payAmount, setPayAmount] = useState("");
  const [payMode, setPayMode] = useState<PaymentMode>("cash");
  const [payError, setPayError] = useState("");
  const [busy, setBusy] = useState(false);

  const [amendOpen, setAmendOpen] = useState(false);
  const [amendLines, setAmendLines] = useState<AmendLineDraft[]>([]);
  const [amendDoctors, setAmendDoctors] = useState<DoctorRow[]>([]);
  const [amendCatalog, setAmendCatalog] = useState<CatalogOption[]>([]);
  const [amendCatalogQuery, setAmendCatalogQuery] = useState("");
  const [amendDoctorId, setAmendDoctorId] = useState("");
  const [amendNotes, setAmendNotes] = useState("");
  const [amendError, setAmendError] = useState("");
  const [amendBusy, setAmendBusy] = useState(false);

  const load = async () => {
    if (!id) return;
    const db = await getDb();
    const [tenantClause, tenantParams] = tenantAnd();
    const inv = await db.get<InvoiceRow>(
      `SELECT * FROM invoices WHERE id = ? ${tenantClause}`,
      [id, ...tenantParams]
    );
    if (!inv) {
      setLoaded(true);
      return;
    }
    setInvoice(inv);
    setItems(
      await db.all<InvoiceItemRow>(
        `SELECT * FROM invoice_items WHERE invoice_id = ? AND deleted = 0 ${tenantClause} ORDER BY line_no`,
        [id, ...tenantParams]
      )
    );
    setPayments(
      await db.all<PaymentRow>(
        `SELECT * FROM payments WHERE invoice_id = ? AND deleted = 0 ${tenantClause} ORDER BY paid_at`,
        [id, ...tenantParams]
      )
    );
    setPatient(
      (await db.get<PatientRow>(
        `SELECT * FROM patients WHERE id = ? ${tenantClause}`,
        [inv.patient_id, ...tenantParams]
      )) ?? null
    );
    if (inv.doctor_id) {
      setDoctor(
        (await db.get<DoctorRow>(
          `SELECT * FROM doctors WHERE id = ? ${tenantClause}`,
          [inv.doctor_id, ...tenantParams]
        )) ?? null
      );
    }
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
    setLoaded(true);
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useEffect(() => {
    if (loaded && invoice && params.get("print") === "1") {
      const t = setTimeout(() => printA4(), 400);
      return () => clearTimeout(t);
    }
  }, [loaded, invoice, params]);

  const paid = payments.reduce((s, p) => s + p.amount_paise, 0);
  const balance = invoice ? Math.max(0, invoice.total_paise - paid) : 0;
  const printConfig = readInvoicePrintLetterhead(lab);

  const openPayment = () => {
    setPayAmount((balance / 100).toFixed(2));
    setPayMode("cash");
    setPayError("");
    setPayOpen(true);
  };

  const submitPayment = async () => {
    if (!invoice) return;
    setBusy(true);
    setPayError("");
    try {
      const db = await getDb();
      await addPayment(
        db,
        invoice.id,
        rupeesToPaise(Number(payAmount) || 0),
        payMode,
        "",
        user?.id ?? ""
      );
      setPayOpen(false);
      await load();
    } catch (err) {
      setPayError(err instanceof Error ? err.message : "Could not record payment");
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async () => {
    if (!invoice) return;
    const reason = window.prompt(
      "Cancellation reason (invoice stays in the books, marked cancelled):"
    );
    if (!reason || !reason.trim()) return;
    if (!window.confirm(`Cancel invoice ${invoice.invoice_no}?`)) return;
    try {
      const db = await getDb();
      await cancelInvoice(db, invoice.id, reason, user?.id ?? "");
      await load();
    } catch (err) {
      setPayError(err instanceof Error ? err.message : "Could not cancel");
    }
  };

  const openAmend = async () => {
    if (!invoice) return;
    setAmendLines(
      items.map((item) => ({
        key: item.id,
        id: item.id,
        item_type: item.item_type,
        test_id: item.test_id,
        package_id: item.package_id,
        description: item.description,
        gst_rate_bp: item.gst_rate_bp,
        qty: String(item.qty),
        rate: (item.unit_price_paise / 100).toFixed(2),
        discount:
          item.amount_paise > item.taxable_paise
            ? ((item.amount_paise - item.taxable_paise) / 100).toFixed(2)
            : "",
      }))
    );
    setAmendDoctorId(invoice.doctor_id || "");
    setAmendNotes(invoice.notes || "");
    setAmendCatalogQuery("");
    setAmendError("");
    try {
      const db = await getDb();
      const [tenantClause, tenantParams] = tenantAnd();
      const [tests, pkgs, doctors] = await Promise.all([
        db.all<TestRow>(
          `SELECT * FROM tests
           WHERE deleted = 0 AND is_active = 1 ${tenantClause}
           ORDER BY name`,
          tenantParams
        ),
        db.all<PackageRow>(
          `SELECT * FROM packages
           WHERE deleted = 0 AND is_active = 1 ${tenantClause}
           ORDER BY name`,
          tenantParams
        ),
        db.all<DoctorRow>(
          `SELECT * FROM doctors
           WHERE deleted = 0 AND is_active = 1 ${tenantClause}
           ORDER BY name`,
          tenantParams
        ),
      ]);
      setAmendCatalog([
        ...tests.map((test) => ({
          kind: "test" as const,
          id: test.id,
          name: test.name,
          category: test.category,
          price_paise: test.price_paise,
          gst_rate_bp: test.gst_rate_bp,
        })),
        ...pkgs.map((pkg) => ({
          kind: "package" as const,
          id: pkg.id,
          name: pkg.name,
          category: "Package",
          price_paise: pkg.price_paise,
          gst_rate_bp: pkg.gst_rate_bp,
        })),
      ]);
      setAmendDoctors(doctors);
      setAmendOpen(true);
    } catch (err) {
      setPayError(err instanceof Error ? err.message : "Could not load the amendment form");
    }
  };

  const amendBillLines: BillLineInput[] = useMemo(
    () =>
      amendLines.map((line) => ({
        item_type: line.item_type,
        test_id: line.test_id,
        package_id: line.package_id,
        description: line.description,
        qty: Math.max(1, Number(line.qty) || 1),
        unit_price_paise: rupeesToPaise(Number(line.rate) || 0),
        gst_rate_bp: line.gst_rate_bp,
        discount_paise: rupeesToPaise(Number(line.discount) || 0),
      })),
    [amendLines]
  );
  const amendTotals = useMemo(() => computeTotals(amendBillLines), [amendBillLines]);
  const amendBelowPaid = amendTotals.total < paid;
  const amendCatalogMatches = amendCatalogQuery.trim()
    ? amendCatalog
        .filter((item) => {
          const q = amendCatalogQuery.trim().toLowerCase();
          return (
            item.name.toLowerCase().includes(q) ||
            item.category.toLowerCase().includes(q)
          );
        })
        .slice(0, 8)
    : [];

  const addAmendCatalogItem = (option: CatalogOption) => {
    setAmendLines((current) => {
      const existing = current.find(
        (line) =>
          line.item_type === option.kind &&
          line.test_id + line.package_id === option.id
      );
      if (existing) {
        return current.map((line) =>
          line.key === existing.key
            ? { ...line, qty: String(Math.max(1, Number(line.qty) || 1) + 1) }
            : line
        );
      }
      return [
        ...current,
        {
          key: `new-${option.kind}-${option.id}-${current.length}`,
          item_type: option.kind,
          test_id: option.kind === "test" ? option.id : "",
          package_id: option.kind === "package" ? option.id : "",
          description: option.name,
          gst_rate_bp: option.gst_rate_bp,
          qty: "1",
          rate: (option.price_paise / 100).toFixed(2),
          discount: "",
        },
      ];
    });
    setAmendCatalogQuery("");
  };

  const patchAmendLine = (key: string, patch: Partial<AmendLineDraft>) => {
    setAmendLines((current) =>
      current.map((line) => (line.key === key ? { ...line, ...patch } : line))
    );
  };

  const removeAmendLine = (key: string) => {
    setAmendLines((current) => current.filter((line) => line.key !== key));
  };

  const submitAmend = async () => {
    if (!invoice) return;
    if (amendLines.length === 0) {
      setAmendError("Add at least one test or package to the bill");
      return;
    }
    if (amendBelowPaid && !isAdmin) {
      setAmendError(
        "The amended total is below payments already collected. Ask an administrator to amend this bill, or refund/cancel and reissue it."
      );
      return;
    }
    setAmendBusy(true);
    setAmendError("");
    try {
      const db = await getDb();
      await amendInvoice(db, {
        invoiceId: invoice.id,
        doctorId: amendDoctorId,
        notes: amendNotes,
        lines: amendLines.map((line, index) => ({
          ...amendBillLines[index],
          id: line.id,
        })),
        userId: user?.id ?? "",
      });
      setAmendOpen(false);
      await load();
    } catch (err) {
      setAmendError(err instanceof Error ? err.message : "Could not amend the bill");
    } finally {
      setAmendBusy(false);
    }
  };

  if (!loaded) {
    return (
      <>
        <PageHeader title="Invoice" />
        <Card className="p-10 text-center text-sm text-slate-400">Loading…</Card>
      </>
    );
  }

  if (!invoice) {
    return (
      <>
        <PageHeader title="Invoice not found" />
        <Link to="/invoices">
          <Btn>
            <Icon name="arrowLeft" className="h-4 w-4" /> Back to invoices
          </Btn>
        </Link>
      </>
    );
  }

  return (
    <>
      <PrintPageStyle config={printConfig} />
      <div className="no-print">
        <PageHeader
          title={`Invoice ${invoice.invoice_no}`}
          subtitle={`${invoice.patient_name} · ${formatDate(invoice.invoice_date)}`}
          actions={
            <>
              <Link to="/invoices">
                <Btn>
                  <Icon name="arrowLeft" className="h-4 w-4" /> Back
                </Btn>
              </Link>
              <Btn onClick={printA4}>
                <Icon name="printer" className="h-4 w-4" /> Print A4
              </Btn>
              <Btn onClick={printThermal} title="Print a receipt on an 80mm thermal roll">
                <Icon name="printer" className="h-4 w-4" /> Thermal 80mm
              </Btn>
              {canAmendInvoice && invoice.status !== "cancelled" && (
                <Btn onClick={() => void openAmend()} title="Edit this bill without changing its number">
                  <Icon name="edit" className="h-4 w-4" /> Amend bill
                </Btn>
              )}
              {!monitor && invoice.status !== "cancelled" && balance > 0 && (
                <Btn variant="primary" onClick={openPayment}>
                  <Icon name="rupee" className="h-4 w-4" /> Collect payment
                </Btn>
              )}
              {!monitor && invoice.status !== "cancelled" && user?.role === "admin" && (
                <Btn variant="danger" onClick={() => void handleCancel()}>
                  Cancel invoice
                </Btn>
              )}
            </>
          }
        />
        <PrintLetterheadHint config={printConfig} />
        <div className="mb-4 flex flex-wrap items-center gap-3 text-sm">
          <StatusPill status={invoice.status} />
          <span className="text-slate-500">
            Paid {formatINR(paid)} of {formatINR(invoice.total_paise)}
          </span>
          {invoice.status === "cancelled" && invoice.cancel_reason && (
            <span className="text-rose-600">
              Reason: {invoice.cancel_reason}
            </span>
          )}
        </div>
        <ErrorNote message={payError} />
      </div>

      {/* Printable invoice */}
      <div className="print-area mx-auto max-w-3xl rounded-xl border border-slate-200 bg-white p-8 shadow-sm print:max-w-none print:rounded-none print:border-0 print:p-0 print:shadow-none">
        <div className="flex items-start justify-between gap-6 border-b border-slate-300 pb-4">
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
                {lab.lab_name || "Diagnostic Centre"}
              </h1>
              {lab.lab_address && (
                <p className="mt-1 whitespace-pre-line text-xs text-slate-600">
                  {lab.lab_address}
                </p>
              )}
              <p className="mt-1 text-xs text-slate-600">
                {lab.lab_phone && `Phone: ${lab.lab_phone}`}
                {lab.lab_gstin && ` · GSTIN: ${lab.lab_gstin}`}
              </p>
            </div>
          </div>
          <div className="ml-auto text-right">
            <p className="text-sm font-bold uppercase tracking-widest text-slate-700">
              Invoice
            </p>
            <p className="num mt-1 whitespace-nowrap text-sm font-semibold">
              {invoice.invoice_no}{" "}
              <span className="text-xs font-normal text-slate-600">
                · {formatDate(invoice.invoice_date)}
              </span>
            </p>
            {invoice.status === "cancelled" && (
              <p className="mt-1 text-xs font-bold uppercase text-rose-600">
                Cancelled
              </p>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4 py-3 text-xs">
          <div>
            <p className="font-semibold text-slate-500">Billed to</p>
            <p className="mt-0.5 text-sm font-semibold">{invoice.patient_name}</p>
            {patient?.phone && <p className="text-slate-600">{patient.phone}</p>}
            {patient?.age != null && (
              <p className="text-slate-600">
                {patient.age} years{patient.gender ? ` · ${patient.gender}` : ""}
              </p>
            )}
          </div>
          <div className="text-right">
            <p className="font-semibold text-slate-500">Referred by</p>
            <p className="mt-0.5 text-sm">{referrerLabel(doctor)}</p>
          </div>
        </div>

        <table className="w-full border-t border-slate-300 text-xs">
          <thead>
            <tr className="border-b border-slate-300 text-left text-[10px] uppercase tracking-wide text-slate-500">
              <th className="py-1.5 pr-2">#</th>
              <th className="py-1.5 pr-2">Description</th>
              <th className="py-1.5 pr-2 text-right">Qty</th>
              <th className="py-1.5 pr-2 text-right">Rate</th>
              <th className="py-1.5 pr-2 text-right">Taxable</th>
              <th className="py-1.5 pr-2 text-right">GST%</th>
              <th className="py-1.5 pr-2 text-right">CGST</th>
              <th className="py-1.5 pr-2 text-right">SGST</th>
              <th className="py-1.5 text-right">Amount</th>
            </tr>
          </thead>
          <tbody>
            {items.map((it, i) => (
              <tr key={it.id} className="border-b border-slate-100">
                <td className="num py-1.5 pr-2 text-slate-500">{i + 1}</td>
                <td className="py-1.5 pr-2">
                  {it.description}
                  {it.item_type === "package" && (
                    <span className="ml-1 text-[10px] text-slate-400">(package)</span>
                  )}
                </td>
                <td className="num py-1.5 pr-2 text-right">{it.qty}</td>
                <td className="num py-1.5 pr-2 text-right">
                  {formatINR(it.unit_price_paise)}
                </td>
                <td className="num py-1.5 pr-2 text-right">
                  {formatINR(it.taxable_paise)}
                </td>
                <td className="num py-1.5 pr-2 text-right">
                  {it.gst_rate_bp / 100}%
                </td>
                <td className="num py-1.5 pr-2 text-right">{formatINR(it.cgst_paise)}</td>
                <td className="num py-1.5 pr-2 text-right">{formatINR(it.sgst_paise)}</td>
                <td className="num py-1.5 text-right font-medium">
                  {formatINR(it.taxable_paise + it.cgst_paise + it.sgst_paise)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="mt-3 flex justify-end">
          <dl className="w-64 space-y-1 text-xs">
            <SummaryRow label="Subtotal" value={formatINR(invoice.subtotal_paise)} />
            {invoice.discount_paise > 0 && (
              <SummaryRow
                label="Discount"
                value={`− ${formatINR(invoice.discount_paise)}`}
              />
            )}
            <SummaryRow label="Taxable value" value={formatINR(invoice.taxable_paise)} />
            <SummaryRow label="CGST" value={formatINR(invoice.cgst_paise)} />
            <SummaryRow label="SGST" value={formatINR(invoice.sgst_paise)} />
            {invoice.round_off_paise !== 0 && (
              <SummaryRow
                label="Round off"
                value={formatINR(invoice.round_off_paise)}
              />
            )}
            <div className="flex justify-between border-t border-slate-300 pt-1.5 text-sm font-bold">
              <dt>Total</dt>
              <dd className="num">{formatINR(invoice.total_paise)}</dd>
            </div>
            <div className="flex justify-between text-slate-600">
              <dt>Paid</dt>
              <dd className="num">{formatINR(paid)}</dd>
            </div>
            <div className="flex justify-between font-medium">
              <dt>Balance due</dt>
              <dd className={`num ${balance > 0 ? "text-rose-600" : "text-emerald-600"}`}>
                {formatINR(balance)}
              </dd>
            </div>
          </dl>
        </div>

        {invoice.notes && (
          <p className="mt-3 border-t border-slate-200 pt-2 text-xs text-slate-600">
            Note: {invoice.notes}
          </p>
        )}

        <div className="thermal-hide mt-8 flex items-end justify-between text-[10px] text-slate-500">
          <p>
            Payment mode:{" "}
            {payments.length === 0
              ? invoice.status === "cancelled"
                ? "—"
                : "Credit"
              : payments
                  .map((p) =>
                    p.amount_paise < 0
                      ? `refund (${p.mode}) ${formatINR(-p.amount_paise)}`
                      : `${p.mode} ${formatINR(p.amount_paise)}`
                  )
                  .join(", ")}
          </p>
          <div className="text-right">
            <p className="mb-8">For {lab.lab_name || "Diagnostic Centre"}</p>
            <p className="border-t border-slate-400 pt-1">Authorised signatory</p>
          </div>
        </div>
      </div>

      {payments.length > 0 && (
        <Card className="no-print mt-4 p-4">
          <h2 className="mb-2 text-sm font-semibold">Payments received</h2>
          <ul className="divide-y divide-slate-100 text-sm">
            {payments.map((p) => (
              <li key={p.id} className="flex items-center justify-between py-2">
                <span className="capitalize text-slate-600">
                  {p.amount_paise < 0 ? `Refund · ${p.mode}` : p.mode} ·{" "}
                  {formatDateTime(p.paid_at)}
                </span>
                <span
                  className={`num font-medium ${
                    p.amount_paise < 0 ? "text-rose-600" : ""
                  }`}
                >
                  {p.amount_paise < 0
                    ? `− ${formatINR(-p.amount_paise)}`
                    : formatINR(p.amount_paise)}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Modal open={payOpen} title="Collect payment" onClose={() => setPayOpen(false)}>
        <div className="space-y-3">
          <p className="text-sm text-slate-500">
            Outstanding balance: <b>{formatINR(balance)}</b>
          </p>
          <Labeled label="Amount received (₹)">
            <TextInput
              value={payAmount}
              inputMode="decimal"
              autoFocus
              onChange={(e) => setPayAmount(e.target.value)}
            />
          </Labeled>
          <Labeled label="Mode">
            <Select
              value={payMode}
              onChange={(e) => setPayMode(e.target.value as PaymentMode)}
            >
              {MODES.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </Select>
          </Labeled>
          <ErrorNote message={payError} />
          <div className="flex justify-end gap-2">
            <Btn onClick={() => setPayOpen(false)}>Cancel</Btn>
            <Btn variant="primary" onClick={() => void submitPayment()} disabled={busy}>
              {busy ? "Saving…" : `Receive ${payAmount ? `₹${payAmount}` : ""}`}
            </Btn>
          </div>
        </div>
      </Modal>

      <Modal
        open={amendOpen}
        title={`Amend ${invoice.invoice_no}`}
        onClose={() => setAmendOpen(false)}
        wide
      >
        <div className="space-y-3">
          <p className="text-xs text-slate-500">
            Change quantities, rates, discounts, doctor or notes, and add tests. The invoice number
            and date stay the same. A line can only be removed while its linked sample is still
            expected and no result has been entered.
          </p>

          <div className="grid gap-3 sm:grid-cols-2">
            <Labeled label="Referring doctor / hospital (optional)">
              <Select
                value={amendDoctorId}
                onChange={(event) => setAmendDoctorId(event.target.value)}
              >
                <option value="">— Self / walk-in —</option>
                {amendDoctors.map((doctor) => (
                  <option key={doctor.id} value={doctor.id}>
                    {referrerOptionLabel(doctor)}
                  </option>
                ))}
              </Select>
            </Labeled>
            <Labeled label="Notes">
              <TextInput
                value={amendNotes}
                onChange={(event) => setAmendNotes(event.target.value)}
                placeholder="Optional"
              />
            </Labeled>
          </div>

          <Labeled label="Add test or package">
            <TextInput
              value={amendCatalogQuery}
              onChange={(event) => setAmendCatalogQuery(event.target.value)}
              placeholder="Type to search your rate list…"
            />
          </Labeled>
          {amendCatalogMatches.length > 0 && (
            <div className="overflow-hidden rounded-lg border border-slate-200">
              {amendCatalogMatches.map((option) => (
                <button
                  key={`${option.kind}-${option.id}`}
                  type="button"
                  onClick={() => addAmendCatalogItem(option)}
                  className="flex w-full items-center justify-between gap-3 border-b border-slate-100 px-3 py-2 text-left text-sm last:border-0 hover:bg-slate-50"
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{option.name}</span>
                    <span className="text-xs text-slate-400">{option.category}</span>
                  </span>
                  <span className="num shrink-0 text-slate-600">
                    {formatINR(option.price_paise)}
                  </span>
                </button>
              ))}
            </div>
          )}

          <div className="overflow-x-auto">
            {amendLines.length === 0 ? (
              <p className="rounded-lg border border-dashed border-slate-200 px-3 py-6 text-center text-sm text-slate-400">
                No items on this bill
              </p>
            ) : (
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-[11px] font-medium uppercase tracking-wide text-slate-500">
                    <th className="py-2 pr-2">Item</th>
                    <th className="w-14 py-2 pr-2">Qty</th>
                    <th className="w-24 py-2 pr-2">Rate ₹</th>
                    <th className="w-24 py-2 pr-2">Disc ₹</th>
                    <th className="w-16 py-2 pr-2">GST</th>
                    <th className="w-24 py-2 pr-2 text-right">Amount</th>
                    <th className="w-8" />
                  </tr>
                </thead>
                <tbody>
                  {amendLines.map((line, index) => {
                    const totalsLine = computeLine(amendBillLines[index]);
                    return (
                      <tr key={line.key} className="border-b border-slate-100 last:border-0">
                        <td className="max-w-[220px] py-2 pr-2">
                          <p className="truncate font-medium">{line.description}</p>
                          <p className="text-[11px] text-slate-400">
                            {line.item_type === "package"
                              ? "Package"
                              : line.id
                                ? "Existing test"
                                : "New test"}
                          </p>
                        </td>
                        <td className="py-2 pr-2">
                          <input
                            className={`${inputCls} px-2 py-1`}
                            value={line.qty}
                            inputMode="numeric"
                            onChange={(event) =>
                              patchAmendLine(line.key, { qty: event.target.value })
                            }
                          />
                        </td>
                        <td className="py-2 pr-2">
                          <input
                            className={`${inputCls} px-2 py-1`}
                            value={line.rate}
                            inputMode="decimal"
                            onChange={(event) =>
                              patchAmendLine(line.key, { rate: event.target.value })
                            }
                          />
                        </td>
                        <td className="py-2 pr-2">
                          <input
                            className={`${inputCls} px-2 py-1`}
                            value={line.discount}
                            inputMode="decimal"
                            placeholder="0"
                            onChange={(event) =>
                              patchAmendLine(line.key, { discount: event.target.value })
                            }
                          />
                        </td>
                        <td className="num py-2 pr-2 text-slate-500">
                          {line.gst_rate_bp / 100}%
                        </td>
                        <td className="num py-2 pr-2 text-right font-medium">
                          {formatINR(totalsLine.taxable + totalsLine.tax)}
                        </td>
                        <td className="py-2 text-right">
                          <button
                            type="button"
                            onClick={() => removeAmendLine(line.key)}
                            className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                            title="Remove line"
                          >
                            <Icon name="x" className="h-4 w-4" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          <div className="rounded-lg bg-slate-50 p-3 text-sm">
            <div className="flex justify-between">
              <span className="text-slate-500">Subtotal</span>
              <span className="num">{formatINR(amendTotals.subtotal)}</span>
            </div>
            {amendTotals.discount > 0 && (
              <div className="flex justify-between">
                <span className="text-slate-500">Discount</span>
                <span className="num">− {formatINR(amendTotals.discount)}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span className="text-slate-500">Taxable value</span>
              <span className="num">{formatINR(amendTotals.taxable)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">CGST</span>
              <span className="num">{formatINR(amendTotals.cgst)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">SGST</span>
              <span className="num">{formatINR(amendTotals.sgst)}</span>
            </div>
            <div className="mt-1 flex justify-between border-t border-slate-200 pt-1 font-semibold">
              <span>New total</span>
              <span className="num">{formatINR(amendTotals.total)}</span>
            </div>
            <p className="mt-2 text-xs text-slate-500">
              Already collected: <b>{formatINR(paid)}</b>
            </p>
          </div>

          {amendBelowPaid && (
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
              {isAdmin
                ? `Administrator override: the new total is below payments already collected. Saving records a refund of ${formatINR(
                    paid - amendTotals.total
                  )}, so Paid becomes ${formatINR(amendTotals.total)}. Pay out the refund to the patient.`
                : "The new total is below payments already collected. Ask an administrator to amend this bill, or refund/cancel and reissue it."}
            </p>
          )}
          <ErrorNote message={amendError} />
          <div className="flex justify-end gap-2">
            <Btn onClick={() => setAmendOpen(false)} disabled={amendBusy}>
              Cancel
            </Btn>
            <Btn
              variant="primary"
              onClick={() => void submitAmend()}
              disabled={amendBusy || (amendBelowPaid && !isAdmin) || amendLines.length === 0}
            >
              {amendBusy ? "Saving…" : "Save amendment"}
            </Btn>
          </div>
        </div>
      </Modal>
    </>
  );
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between">
      <dt className="text-slate-500">{label}</dt>
      <dd className="num">{value}</dd>
    </div>
  );
}
