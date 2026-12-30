import type { paths } from "@/lib/api/schema";
import type { Charge } from "@/lib/cashier";

import { businessDate } from "@/lib/dates";
import { centsFromShillings } from "@/lib/money";
import { codedReason, NO_REASON, type ReasonPick, reasonLine, reasonProblem } from "@/lib/reasons";
import { en } from "@/strings/en";

/*
 * A payment found and put right (board 13): by the cashier who asks, and on
 * the Money desk, where finance and the administrator do it.
 */

export type FoundPayment = paths["/payments"]["get"]["responses"][200]["content"]["application/json"]["payments"][number];
export type PaymentRecord = paths["/payments/{id}"]["get"]["responses"][200]["content"]["application/json"];
export type PaymentMethod = PaymentRecord["method"];
export type ReversalReason = paths["/payments/{id}/reversals"]["post"]["requestBody"]["content"]["application/json"]["reason"];
export type Refund = paths["/refunds"]["get"]["responses"][200]["content"]["application/json"]["refunds"][number];
export type PaymentReversal = paths["/payment-reversals"]["get"]["responses"][200]["content"]["application/json"]["reversals"][number];
export type Invoice = paths["/invoices/{id}"]["get"]["responses"][200]["content"]["application/json"];

/** Which bank payments the Money desk lists: not looked for yet, not on the bank's statement, or found on it. */
export type BankPaymentsShown = NonNullable<NonNullable<paths["/bank-payments"]["get"]["parameters"]["query"]>["show"]>;
export type BankPayments = paths["/bank-payments"]["get"]["responses"][200]["content"]["application/json"];
export type BankPayment = BankPayments["payments"][number];
export type BankOutcome = paths["/payments/{id}/bank-checks"]["post"]["requestBody"]["content"]["application/json"]["outcome"];
export type UnrecordedPrompt = paths["/mpesa/unrecorded-callbacks"]["get"]["responses"][200]["content"]["application/json"]["callbacks"][number];
export type PromptOutcome = paths["/mpesa/unrecorded-callbacks/{id}/replay"]["post"]["responses"][200]["content"]["application/json"]["outcome"];

export const BANK_PAYMENTS_SHOWN: readonly BankPaymentsShown[] = ["waiting", "not_found", "found"];

/** The bank payments a `?bank=` in the address asks for; null when it asks for none. */
export function bankParam(value: string | null): BankPaymentsShown | null {
  return BANK_PAYMENTS_SHOWN.find(shown => shown === value) ?? null;
}

export const REVERSAL_REASONS: readonly ReversalReason[] = ["wrong_patient", "wrong_amount", "recorded_twice", "other"];

/** What is wrong with a payment: each puts it right its own way. */
export type PutRight = "reverse" | "move" | "refund" | "credit" | "release" | "allow_code";

/**
 * What a search sends: the words typed, and the day when one is given. The
 * API finds a receipt, an M-Pesa code or a patient's number whole, and
 * names only with the day: null until two letters are typed, as it asks.
 */
export function paymentSearch(typed: string, on: string): { q: string; on?: string } | null {
  const q = typed.trim().replace(/\s+/g, " ");
  if (q.length < 2)
    return null;
  return on ? { q, on } : { q };
}

/** A payment's bills it still counts on. */
export function liveAllocations(payment: PaymentRecord): PaymentRecord["allocations"] {
  return payment.allocations.filter(allocation => allocation.reversedAt === null);
}

/** A line of a bill a credit note may take off, as the bill gives it. */
export interface CreditLine {
  /** Unique on the screen: the bill and the line's place on it. */
  id: string;
  invoiceId: string;
  invoiceNumber: string;
  description: string;
  amountCents: number;
}

/** The lines of the bills a payment counts on: those finalised, with something charged. */
export function creditLines(invoices: readonly Invoice[]): CreditLine[] {
  return invoices
    .filter(invoice => invoice.status === "finalised")
    .flatMap(invoice => invoice.lines
      .map((line, at) => ({ id: `${invoice.id}:${at}`, invoiceId: invoice.id, invoiceNumber: invoice.number ?? "", description: line.description, amountCents: line.amountCents }))
      .filter(line => line.amountCents > 0));
}

/** A charge of the visit no bill asks for yet: cancelled at once, not credited. */
export interface UnbilledCharge {
  /** Unique on the screen beside the `CreditLine`s. */
  id: string;
  chargeId: string;
  description: string;
  amountCents: number;
}

/** The charges standing on a payment's visits, with something charged, that no bill asks for yet. */
export function unbilledCharges(charges: readonly Charge[]): UnbilledCharge[] {
  return charges
    .filter(charge => charge.cancelledAt === null && charge.invoiceId === null && charge.amountCents > 0)
    .map(charge => ({ id: `charge:${charge.id}`, chargeId: charge.id, description: charge.name, amountCents: charge.amountCents }));
}

export type PaymentRefund = PaymentRecord["refunds"][number];

/** A payment's refunds a cashier has started paying out and not recorded: finance or the in-charge may release them. */
export function heldPayouts(payment: PaymentRecord): PaymentRefund[] {
  return payment.refunds.filter(refund => refund.payoutStartedAt !== null && refund.paidAt === null && refund.reversedAt === null);
}

/** The receipt to print, while it counts: a reversed payment's no longer does. */
export function receiptOf(payment: PaymentRecord): string | null {
  return payment.reversedAt === null ? payment.documentId : null;
}

/** The slip to print of a payment's refund, once it is paid out and while it counts. */
export function slipOf(payment: PaymentRecord, refundId: string): string | null {
  const refund = payment.refunds.find(one => one.id === refundId);
  return refund && refund.paidAt !== null && refund.reversedAt === null ? refund.documentId : null;
}

/** Whether a payment's code could be allowed once more: it stands, has one from the bank or M-Pesa, and is not allowed already. */
export function codeCanBeAllowed(payment: PaymentRecord): boolean {
  return payment.reversedAt === null && payment.reference !== null && payment.codeAllowed === null && ["bank", "mpesa_c2b", "mpesa_stk"].includes(payment.method);
}

/** What is chosen and typed to put a payment right, kept as it is while the panel is open. */
export interface PutRightDraft {
  choice: PutRight | null;
  /** Why it is reversed. */
  why: ReasonPick<ReversalReason>;
  /** The bill it is wrongly on: one of its allocations. */
  allocationId: string | null;
  /** The charge to credit, a `CreditLine`'s id, or to cancel, an `UnbilledCharge`'s. */
  lineId: string | null;
  /** The payout to release, when the payment has more than one held. */
  refundId: string | null;
  /** In shillings, as typed; null until something is, when it is all the payment has left. */
  amount: string | null;
  /** Why it is taken off a bill, given back, credited, cancelled or released. */
  reason: string;
}

export const emptyPutRight: PutRightDraft = { choice: null, why: NO_REASON, allocationId: null, lineId: null, refundId: null, amount: null, reason: "" };

/** What is sent: on the Money desk, done or asked for; at the cashier, asked for. */
export type PutRightSend
  = | { kind: "reverse"; reason: string }
    | { kind: "ask_reversal"; reason: ReversalReason; note?: string }
    | { kind: "move"; allocationId: string; reason: string }
    | { kind: "refund"; amountCents: number; reason: string }
    | { kind: "credit"; invoiceId: string; amountCents: number; reason: string }
    | { kind: "cancel_charge"; chargeId: string; reason: string }
    | { kind: "release"; refundId: string; reason: string }
    | { kind: "allow_code"; reason: string };

export type PutRightField = "choice" | "why" | "bill" | "line" | "payout" | "amount" | "reason";

/** The amount to give back, as typed, or until it is, all the payment has left. */
export function refundAmount(draft: PutRightDraft, unallocatedCents: number): string {
  return draft.amount ?? String(unallocatedCents / 100);
}

/**
 * What to send for the draft, or what must be put right first. The cashier
 * asks for a reversal, with its reason as a code; the Money desk reverses
 * it, with the reason in words. A billed charge is credited whole, its name
 * kept in the reason; one not billed yet is cancelled. A payout held is
 * released, the only one or the one chosen. A code is allowed for one more
 * payment, when one transfer paid for two. The API checks the rest: an
 * amount larger than what is left, a payment taken by whoever reverses it,
 * a reason too short.
 */
export function putRightFor(draft: PutRightDraft, { asks, unallocatedCents, lines, unbilled = [], held = [] }: {
  asks: boolean;
  unallocatedCents: number;
  lines: readonly CreditLine[];
  unbilled?: readonly UnbilledCharge[];
  held?: readonly PaymentRefund[];
}): { ok: true; send: PutRightSend } | { ok: false; problems: Partial<Record<PutRightField, string>> } {
  const words = en.money;
  const reason = draft.reason.trim().replace(/\s+/g, " ");
  switch (draft.choice) {
    case null:
      return { ok: false, problems: { choice: words.choose } };
    case "reverse": {
      const problem = reasonProblem(draft.why, "other");
      if (problem || draft.why.code === null)
        return { ok: false, problems: { why: problem === "say" ? words.sayWhy : words.chooseWhy } };
      const why = { ...draft.why, code: draft.why.code };
      return asks
        ? { ok: true, send: { kind: "ask_reversal", ...codedReason(why) } }
        : { ok: true, send: { kind: "reverse", reason: reasonLine(why, "other", code => words.reasons[code]) } };
    }
    case "move": {
      const problems: Partial<Record<PutRightField, string>> = {};
      if (!draft.allocationId)
        problems.bill = words.chooseBill;
      if (!reason)
        problems.reason = words.sayReason;
      return draft.allocationId && reason ? { ok: true, send: { kind: "move", allocationId: draft.allocationId, reason } } : { ok: false, problems };
    }
    case "refund": {
      const amountCents = centsFromShillings(refundAmount(draft, unallocatedCents));
      const problems: Partial<Record<PutRightField, string>> = {};
      if (!amountCents)
        problems.amount = words.amountProblem;
      if (!reason)
        problems.reason = words.sayReason;
      return amountCents && reason ? { ok: true, send: { kind: "refund", amountCents, reason } } : { ok: false, problems };
    }
    case "credit": {
      const line = lines.find(known => known.id === draft.lineId);
      const charge = unbilled.find(known => known.id === draft.lineId);
      const problems: Partial<Record<PutRightField, string>> = {};
      if (!line && !charge)
        problems.line = words.chooseCharge;
      if (!reason)
        problems.reason = words.sayReason;
      if (!reason || (!line && !charge))
        return { ok: false, problems };
      return line
        ? { ok: true, send: { kind: "credit", invoiceId: line.invoiceId, amountCents: line.amountCents, reason: words.creditReason(line.description, reason) } }
        : { ok: true, send: { kind: "cancel_charge", chargeId: charge!.chargeId, reason } };
    }
    case "release": {
      const refund = held.length === 1 ? held[0] : held.find(known => known.id === draft.refundId);
      const problems: Partial<Record<PutRightField, string>> = {};
      if (!refund)
        problems.payout = words.choosePayout;
      if (!reason)
        problems.reason = words.sayReason;
      return refund && reason ? { ok: true, send: { kind: "release", refundId: refund.id, reason } } : { ok: false, problems };
    }
    case "allow_code":
      return reason ? { ok: true, send: { kind: "allow_code", reason } } : { ok: false, problems: { reason: words.sayReason } };
  }
}

export type RefundMethod = paths["/refunds/{id}/pay"]["post"]["requestBody"]["content"]["application/json"]["method"];

export const REFUND_METHODS: readonly RefundMethod[] = ["cash", "mpesa", "card", "bank"];

/** How a refund is given back, as chosen and typed. */
export interface RefundPayDraft {
  method: RefundMethod | null;
  reference: string;
}

export const NO_REFUND_PAY: RefundPayDraft = { method: null, reference: "" };

/**
 * What paying a refund out sends, or what must be put right first: cash
 * from the drawer, with nothing typed; M-Pesa, card and bank paid outside
 * the app, with their reference.
 */
/** Where a refund to pay out stands for this cashier: nobody has started it, they have, or another cashier has. */
export type PayoutStage = "open" | "mine" | "theirs";

export function payoutStage(refund: Pick<Refund, "payoutStartedBy">, membershipId: string): PayoutStage {
  if (refund.payoutStartedBy === null)
    return "open";
  return refund.payoutStartedBy === membershipId ? "mine" : "theirs";
}

/** What a press on the payout panel sends: start it, release it, or pay it out. */
export type PayoutSend = { step: "start" } | { step: "release" } | { step: "pay"; pay: { method: RefundMethod; reference?: string } };

/**
 * What the main button sends, or what must be put right first. A payout not
 * started yet is started first, whatever the way, with nothing typed
 * (decided 2026-12-24; it was M-Pesa and bank only); once started, the
 * cashier records it, with its reference but for cash, or by another way.
 */
export function payoutFor(draft: RefundPayDraft, stage: Exclude<PayoutStage, "theirs">): { ok: true; send: PayoutSend } | { ok: false; problems: Partial<Record<"method" | "reference", string>> } {
  if (stage === "open" && draft.method !== null)
    return { ok: true, send: { step: "start" } };
  const result = refundPayFor(draft);
  return result.ok ? { ok: true, send: { step: "pay", pay: result.pay } } : result;
}

export function refundPayFor(draft: RefundPayDraft): { ok: true; pay: { method: RefundMethod; reference?: string } } | { ok: false; problems: Partial<Record<"method" | "reference", string>> } {
  const words = en.cashier.refunds;
  if (draft.method === null)
    return { ok: false, problems: { method: words.chooseHow } };
  if (draft.method === "cash")
    return { ok: true, pay: { method: "cash" } };
  const reference = draft.reference.trim().replace(/\s+/g, " ");
  return reference ? { ok: true, pay: { method: draft.method, reference } } : { ok: false, problems: { reference: words.typeReference } };
}

/** A request the cashier made, to give money back or to reverse a payment, as their own list shows it. */
export interface MyRequest {
  type: "refund" | "payment_reversal";
  id: string;
  requestedBy: string;
  receiptNumber: string;
  patientName: string | null;
  amountCents: number;
  status: "pending" | "approved" | "rejected";
  requestedAt: string;
  decidedAt: string | null;
  decidedByName: string | null;
  rejectionReason: Refund["rejectionReason"];
  rejectionNote: string | null;
}

/**
 * The cashier's own requests: those waiting, the longest waiting first, each
 * to withdraw; and those decided today, the latest first, a rejected one
 * with why. Withdrawn ones, and those decided on another day, are left out.
 */
export function myRequests(refunds: readonly Refund[], reversals: readonly PaymentReversal[], membershipId: string, today: string): { waiting: MyRequest[]; decided: MyRequest[] } {
  const mine = [
    ...refunds.map(refund => asMine("refund", refund)),
    ...reversals.map(reversal => asMine("payment_reversal", reversal)),
  ].filter((request): request is MyRequest => request.requestedBy === membershipId && request.status !== "withdrawn");
  return {
    waiting: mine.filter(request => request.status === "pending").sort((a, b) => a.requestedAt.localeCompare(b.requestedAt)),
    decided: mine
      .filter(request => request.status !== "pending" && request.decidedAt !== null && businessDate(new Date(request.decidedAt)) === today)
      .sort((a, b) => b.decidedAt!.localeCompare(a.decidedAt!)),
  };
}

function asMine(type: MyRequest["type"], request: Refund | PaymentReversal): Omit<MyRequest, "status"> & { status: Refund["status"] } {
  return {
    type,
    id: request.id,
    requestedBy: request.requestedBy,
    receiptNumber: request.receiptNumber,
    patientName: request.patient?.name ?? null,
    amountCents: request.amountCents,
    status: request.status,
    requestedAt: request.requestedAt,
    decidedAt: request.decidedAt,
    decidedByName: request.decidedByName,
    rejectionReason: request.rejectionReason,
    rejectionNote: request.rejectionNote,
  };
}
