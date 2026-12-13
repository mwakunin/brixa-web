import type { paths } from "@/lib/api/schema";
import type { ReasonPick } from "@/lib/reasons";

import { businessDate } from "@/lib/dates";
import { NO_REASON } from "@/lib/reasons";
import { en } from "@/strings/en";

/** An adjustment as listed (`GET /adjustments`): a waiver, or another kind the screens do not ask for yet. */
export type Adjustment = paths["/adjustments"]["get"]["responses"][200]["content"]["application/json"]["adjustments"][number];

const isWaiver = (adjustment: Adjustment) => adjustment.kind === "waiver";

/** Why a waiver is rejected, as the in-charge chooses it. */
export type Rejection = NonNullable<Adjustment["rejectionReason"]>;

/** A decision, as sent: a rejection says why. */
export type Deciding = { decision: "approve" } | { decision: "reject"; why: { reason: Rejection; note?: string } };

/** A rejection's reason as it was sent, for the panel shown again while it waits or after a refusal; else nothing chosen. */
export function sentWhy(sent: Deciding | null): ReasonPick<Rejection> {
  return sent?.decision === "reject" ? { code: sent.why.reason, note: sent.why.note ?? "" } : NO_REASON;
}

/** The waivers waiting for the in-charge's decision, the longest waiting first (the API lists the newest first). */
export function waitingWaivers(listed: readonly Adjustment[]): Adjustment[] {
  return listed
    .filter(adjustment => isWaiver(adjustment) && adjustment.status === "pending")
    .sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));
}

/** The waivers approved or rejected on `today`, Nairobi's, the latest decided first. */
export function decidedToday(listed: readonly Adjustment[], today: string): Adjustment[] {
  return listed
    .filter(adjustment => isWaiver(adjustment)
      && (adjustment.status === "approved" || adjustment.status === "rejected")
      && adjustment.decidedAt !== null
      && businessDate(new Date(adjustment.decidedAt)) === today)
    .sort((a, b) => (b.decidedAt ?? "").localeCompare(a.decidedAt ?? ""));
}

/** Who a waiver is for, as the in-charge's screen names it: the patient, or the payer's bill it is on. */
export function waiverFor(adjustment: Adjustment): string {
  return adjustment.patient?.name ?? en.waivers.payerBill;
}
