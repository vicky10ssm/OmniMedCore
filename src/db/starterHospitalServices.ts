// Starter hospital service catalogue.
//
// The hospital service sheet is only useful if a new centre does not have to
// invent the common charges from scratch, so every tenant receives this
// starter list additively on boot. Prices are deliberately left at ₹0 and GST
// at 0%: each centre must edit its own rates, GST and SAC before billing.
//
// Seeding is idempotent and additive:
// - missing services are inserted per tenant on boot
// - existing services are matched by seed id, code or case-insensitive name
// - deleted, renamed or custom services are never overwritten or resurrected
// - later catalogue releases can add more services without touching local edits

import { getDeviceId, now } from "./helpers";

export interface StarterHospitalServiceStore {
  all<T>(sql: string, params?: unknown[]): Promise<T[]>;
  run(sql: string, params?: unknown[]): Promise<void>;
}

export interface StarterHospitalService {
  code: string;
  name: string;
  category: string;
}

/** Common IPD/hospital charges across Room, Nursing, Consultation, Procedure, Consumable and Other. */
export const STARTER_HOSPITAL_SERVICES: StarterHospitalService[] = [
  // ---- Room / bed charges (usually per day) ----
  { code: "GW", name: "General Ward bed charge", category: "Room" },
  { code: "SP", name: "Semi-Private Room bed charge", category: "Room" },
  { code: "PVT", name: "Private Room bed charge", category: "Room" },
  { code: "DELUXE", name: "Deluxe Room bed charge", category: "Room" },
  { code: "ICU", name: "ICU bed charge", category: "Room" },
  { code: "HDU", name: "HDU bed charge", category: "Room" },
  { code: "NICU", name: "NICU bed charge", category: "Room" },
  { code: "ISOL", name: "Isolation Room bed charge", category: "Room" },
  { code: "DAYCARE", name: "Day-care bed charge", category: "Room" },

  // ---- Nursing ----
  { code: "NUR", name: "Nursing care", category: "Nursing" },
  { code: "NURICU", name: "ICU nursing care", category: "Nursing" },
  { code: "NURDAY", name: "Day-care nursing", category: "Nursing" },
  { code: "NURPRO", name: "Procedure room assistance", category: "Nursing" },

  // ---- Consultation ----
  { code: "CONGGP", name: "General Physician consultation", category: "Consultation" },
  { code: "CONSSP", name: "Specialist consultation", category: "Consultation" },
  { code: "CONSFOLLOW", name: "Follow-up consultation", category: "Consultation" },
  { code: "WARDVISIT", name: "Ward visit / rounds", category: "Consultation" },
  { code: "SURGCONS", name: "Surgeon consultation", category: "Consultation" },
  { code: "ANAESCONS", name: "Anaesthetist consultation", category: "Consultation" },
  { code: "DIETCONS", name: "Dietician consultation", category: "Consultation" },

  // ---- Procedure / therapy ----
  { code: "MINPROC", name: "Minor procedure", category: "Procedure" },
  { code: "MAJPROC", name: "Major procedure", category: "Procedure" },
  { code: "OT", name: "Operation theatre charges", category: "Procedure" },
  { code: "DRESS", name: "Wound dressing", category: "Procedure" },
  { code: "SUTURE", name: "Suturing", category: "Procedure" },
  { code: "INJ", name: "Injection administration", category: "Procedure" },
  { code: "IVADMIN", name: "IV fluids administration", category: "Procedure" },
  { code: "NEB", name: "Nebulisation", category: "Procedure" },
  { code: "CATH", name: "Urinary catheterisation", category: "Procedure" },
  { code: "ECG", name: "ECG", category: "Procedure" },
  { code: "OXYGEN", name: "Oxygen therapy (per hour)", category: "Procedure" },
  { code: "VENTILATOR", name: "Ventilator support (per day)", category: "Procedure" },
  { code: "DIALYSIS", name: "Dialysis session", category: "Procedure" },
  { code: "BLOODTRANS", name: "Blood transfusion", category: "Procedure" },
  { code: "ENEMA", name: "Enema", category: "Procedure" },
  { code: "RYLE", name: "Ryle's tube feeding", category: "Procedure" },
  { code: "PHYSIO", name: "Physiotherapy session", category: "Procedure" },

  // ---- Consumables ----
  { code: "CONSSYR", name: "Syringe and needle", category: "Consumable" },
  { code: "CONSIVSET", name: "IV infusion set", category: "Consumable" },
  { code: "CONSGLOVE", name: "Examination gloves", category: "Consumable" },
  { code: "CONSDRESS", name: "Dressing pack", category: "Consumable" },
  { code: "CONSSUTURE", name: "Suture material", category: "Consumable" },
  { code: "CONSCATH", name: "Foley catheter kit", category: "Consumable" },
  { code: "CONSIVFLUID", name: "IV fluid", category: "Consumable" },
  { code: "CONSBLOODSET", name: "Blood transfusion set", category: "Consumable" },

  // ---- Other ----
  { code: "AMBULANCE", name: "Ambulance service", category: "Other" },
  { code: "REG", name: "Registration charge", category: "Other" },
];

function seedId(tenantId: string, code: string): string {
  return `service-seed-${tenantId}-${code.trim().toLowerCase()}`;
}

export async function ensureStarterHospitalServices(
  store: StarterHospitalServiceStore
): Promise<void> {
  const tenants = await store.all<{ id: string }>(
    "SELECT id FROM tenants WHERE deleted = 0"
  );
  const ts = now();
  const deviceId = getDeviceId();

  for (const tenant of tenants) {
    // Include soft-deleted rows: a locally deleted starter service must not be
    // resurrected on the next boot.
    const existing = await store.all<{
      id: string;
      code: string;
      name: string;
    }>(
      "SELECT id, code, name FROM hospital_services WHERE tenant_id = ?",
      [tenant.id]
    );
    const ids = new Set(existing.map((row) => row.id));
    const codes = new Set(
      existing.map((row) => row.code.trim().toLowerCase()).filter(Boolean)
    );
    const names = new Set(
      existing.map((row) => row.name.trim().toLowerCase()).filter(Boolean)
    );

    let inserted = 0;
    for (const service of STARTER_HOSPITAL_SERVICES) {
      const code = service.code.trim().toLowerCase();
      const name = service.name.trim().toLowerCase();
      if (ids.has(seedId(tenant.id, service.code)) || codes.has(code) || names.has(name)) {
        continue;
      }
      try {
        await store.run(
          `INSERT OR IGNORE INTO hospital_services
             (id, code, name, category, price_paise, gst_rate_bp, sac_code, is_active,
              created_at, updated_at, device_id, dirty, deleted, tenant_id)
           VALUES (?,?,?,?,0,0,'9993',1,?,?,?,1,0,?)`,
          [
            seedId(tenant.id, service.code),
            service.code,
            service.name,
            service.category,
            ts,
            ts,
            deviceId,
            tenant.id,
          ]
        );
        ids.add(seedId(tenant.id, service.code));
        codes.add(code);
        names.add(name);
        inserted += 1;
      } catch (error) {
        console.warn(
          `Could not add starter hospital service ${service.name} (${service.code}) for tenant ${tenant.id}`,
          error
        );
      }
    }
    if (inserted > 0) {
      console.info(
        `Starter hospital services: added ${inserted} service(s) for tenant ${tenant.id}`
      );
    }
  }
}
