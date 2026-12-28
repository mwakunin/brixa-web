import type { MembershipRole } from "@/lib/facility";

/**
 * The desks: one screen per job, each the landing place of the roles that do
 * that job. A person lands on their first desk and switches to their others
 * from the header. Only the desks built so far are listed.
 *
 * Which desk someone sees is a convenience: the API checks every call.
 */
export const DESKS = [
  { id: "front-desk", path: "/front-desk", roles: ["records_clerk"] },
  { id: "triage", path: "/triage", roles: ["nurse"] },
  { id: "consultation", path: "/consultation", roles: ["doctor", "clinical_officer"] },
  // Results back after the patient went home, read by whichever clinician is on duty.
  { id: "results", path: "/results-to-review", roles: ["doctor", "clinical_officer"] },
  { id: "lab", path: "/lab", roles: ["lab_tech", "lab_supervisor"] },
  { id: "pharmacy", path: "/pharmacy", roles: ["pharmacist", "pharm_tech"] },
  { id: "cashier", path: "/cashier", roles: ["cashier"] },
  // Those who decide requests: never the one who asked (rule 24). Someone standing in for one of them has it too.
  { id: "approvals", path: "/approvals", roles: ["finance_manager", "facility_admin"], standIn: true },
  // The staff here: their roles, licences and private records, invitations and stand-ins. The administrator's alone.
  { id: "staff", path: "/staff", roles: ["facility_admin"] },
  // The hospital's details, its triage points and clinics, and its stores: set up by the administrator alone.
  { id: "setup", path: "/setup", roles: ["facility_admin"] },
  // The tests doctors can order, with their usual ranges: kept by the lab supervisor and the administrator, as the API has it.
  { id: "lab-tests", path: "/lab-tests", roles: ["lab_supervisor", "facility_admin"] },
  // Putting a payment right: finance and the administrator, never a stand-in, who decides requests only.
  { id: "money", path: "/money", roles: ["finance_manager", "facility_admin"] },
  // New prices, asked for by finance or the administrator and approved by the other (rule 24): never a stand-in, who decides requests only.
  { id: "prices", path: "/prices", roles: ["finance_manager", "facility_admin"] },
  // The figures finance and the administrator review, and the auditor checks: no patient is named in them.
  { id: "reports", path: "/reports", roles: ["finance_manager", "facility_admin", "auditor"] },
  // The pharmacy's stock: its shelves, what comes in, counting it and writing it off. The pharmacist and the technician land on the pharmacy first.
  { id: "stock", path: "/stock", roles: ["storekeeper", "pharmacist", "pharm_tech", "facility_admin"] },
  { id: "deliveries", path: "/deliveries", roles: ["storekeeper", "pharmacist", "pharm_tech", "facility_admin"] },
  { id: "counts", path: "/counts", roles: ["storekeeper", "pharmacist", "pharm_tech", "facility_admin"] },
  { id: "write-offs", path: "/write-offs", roles: ["storekeeper", "pharmacist", "pharm_tech", "facility_admin"] },
  // The register names patients: the pharmacist keeps it, and the administrator reads it.
  { id: "controlled-drugs", path: "/controlled-drugs", roles: ["pharmacist", "facility_admin"] },
] as const satisfies readonly { id: string; path: `/${string}`; roles: readonly MembershipRole[]; standIn?: true }[];

export type Desk = (typeof DESKS)[number];

/**
 * The desks a person's roles here give them, in the order they are listed,
 * and Approvals to someone standing in today for a role that decides
 * (`standingIn` of `GET /me/facilities`).
 */
export function desksFor(roles: readonly MembershipRole[], standingIn: readonly { forRole: MembershipRole }[] = []): Desk[] {
  return DESKS.filter(desk => desk.roles.some(role => roles.includes(role) || ("standIn" in desk && standingIn.some(stand => stand.forRole === role))));
}

/** The desk a page belongs to, if it is one. */
export function deskAt(pathname: string): Desk | null {
  return DESKS.find(desk => pathname === desk.path || pathname.startsWith(`${desk.path}/`)) ?? null;
}
