import type { paths } from "@/lib/api/schema";
import type { ReasonPick } from "@/lib/reasons";

import { NO_REASON } from "@/lib/reasons";

type Listed = paths["/approvals"]["get"]["responses"][200]["content"]["application/json"];

/** A price change asked for, with each new price (`GET /price-changes`). */
export type PriceChange = paths["/price-changes"]["get"]["responses"][200]["content"]["application/json"]["changes"][number];

/** A request to decide, or one decided, as Approvals lists it (`GET /approvals`). */
export type Approval = Listed["waiting"][number];
export type ApprovalType = Approval["type"];
/** How many of a type wait, whatever page was read. */
export type TypeCount = Listed["types"][number];

/** Why a request is rejected, as the approver chooses it. */
export type Rejection = NonNullable<Approval["rejectionReason"]>;

/** A decision, as sent: a rejection says why; a private record opened is reviewed, with a note if wanted. */
export type Deciding
  = | { decision: "approve" }
    | { decision: "reject"; why: { reason: Rejection; note?: string } }
    | { decision: "review"; note?: string };

/**
 * The types this screen decides, in the order its filters show them: money,
 * prices, stock and private records.
 */
export const SHOWN_TYPES = ["waiver", "credit_note", "write_off", "adjustment_reversal", "refund", "payment_reversal", "price_change", "stock_adjustment", "break_glass"] as const satisfies readonly ApprovalType[];

export type ShownType = (typeof SHOWN_TYPES)[number];

export function isShown(type: ApprovalType): type is ShownType {
  return (SHOWN_TYPES as readonly ApprovalType[]).includes(type);
}

/** Which way a stock change goes, by what it is worth: off the shelf, back onto it, or neither when it comes to nothing. */
export function stockWay(approval: Pick<Approval, "amountCents">): "off" | "on" | "even" {
  const cents = approval.amountCents ?? 0;
  return cents < 0 ? "off" : cents > 0 ? "on" : "even";
}

/** The filters: each type shown that the person decides, with how many wait, in the screen's order. */
export function typeFilters(types: readonly TypeCount[]): { type: ShownType; waiting: number }[] {
  return SHOWN_TYPES.flatMap((type) => {
    const counted = types.find(count => count.type === type);
    return counted ? [{ type, waiting: counted.waiting }] : [];
  });
}

/** The filters offered: a type with something waiting, and the one chosen, even once nothing of it waits. */
export function offeredFilters(filters: readonly { type: ShownType; waiting: number }[], only: ShownType | null) {
  return filters.filter(filter => filter.waiting > 0 || filter.type === only);
}

/**
 * What waits for this person, of the types shown and the filter chosen: a
 * locked record opened first, as it is looked at now; then the longest
 * waiting first (the API lists the newest first).
 */
export function waitingQueue(waiting: readonly Approval[], locked: ReadonlySet<string>, only: ShownType | null): Approval[] {
  const isLocked = (approval: Approval) => approval.type === "break_glass" && locked.has(approval.id);
  return waiting
    .filter(approval => isShown(approval.type) && (only === null || approval.type === only))
    .sort((a, b) => Number(isLocked(b)) - Number(isLocked(a)) || a.requestedAt.localeCompare(b.requestedAt));
}

/** What was decided, of the types shown and the filter chosen, the latest first, as the API lists it. */
export function decidedList(decided: readonly Approval[], only: ShownType | null): Approval[] {
  return decided.filter(approval => isShown(approval.type) && (only === null || approval.type === only));
}

/** A rejection's reason as it was sent, for the panel shown again while it waits or after a refusal; else nothing chosen. */
export function sentWhy(sent: Deciding | null): ReasonPick<Rejection> {
  return sent?.decision === "reject" ? { code: sent.why.reason, note: sent.why.note ?? "" } : NO_REASON;
}

/** A review's note as it was sent, for the same; else nothing typed. */
export function sentNote(sent: Deciding | null): string {
  return sent?.decision === "review" ? (sent.note ?? "") : "";
}
