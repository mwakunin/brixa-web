import { describe, expect, it } from "vitest";

import type { Charge } from "./cashier";

import { bankParam, codeCanBeAllowed, creditLines, emptyPutRight, heldPayouts, type Invoice, myRequests, NO_REFUND_PAY, paymentSearch, type PaymentRecord, type PaymentReversal, payoutFor, payoutStage, putRightFor, receiptOf, type Refund, refundPayFor, slipOf, unbilledCharges } from "./payments";

const ME = "00000000-0000-4000-8000-00000000000a";
const OTHER = "00000000-0000-4000-8000-00000000000b";

function refund(over: Partial<Refund>): Refund {
  return {
    id: "r1",
    paymentId: "p1",
    receiptNumber: "RCT-2026-000870",
    patient: { id: "pt1", name: "Samuel Mutua", opNumber: "OP-000409" },
    documentId: null,
    number: null,
    amountCents: 30_000,
    reason: "Paid twice",
    status: "pending",
    requestedBy: ME,
    requestedByName: "Joyce Mwangi",
    requestedAt: "2026-12-20T09:05:00.000Z",
    decidedBy: null,
    decidedByName: null,
    decidedAt: null,
    payoutStartedBy: null,
    payoutStartedByName: null,
    payoutStartedAt: null,
    rejectionReason: null,
    rejectionNote: null,
    paidBy: null,
    paidByName: null,
    paidAt: null,
    method: null,
    reference: null,
    reversedAt: null,
    reversalReason: null,
    ...over,
  };
}

function reversal(over: Partial<PaymentReversal>): PaymentReversal {
  return {
    id: "v1",
    paymentId: "p2",
    receiptNumber: "RCT-2026-000874",
    amountCents: 220_000,
    method: "mpesa_c2b",
    reference: "QK72HD91XZ",
    receivedAt: "2026-12-20T08:32:00.000Z",
    receivedBy: ME,
    receivedByName: "Joyce Mwangi",
    patient: { id: "pt2", name: "Amina Njeri", opNumber: null },
    reason: "wrong_patient",
    note: null,
    status: "pending",
    requestedBy: ME,
    requestedByName: "Joyce Mwangi",
    requestedAt: "2026-12-20T08:40:00.000Z",
    decidedBy: null,
    decidedByName: null,
    decidedAt: null,
    rejectionReason: null,
    rejectionNote: null,
    ...over,
  };
}

describe("a search for a payment", () => {
  it("is the words typed, from two letters, with the day when one is given", () => {
    expect(paymentSearch(" q", "")).toBeNull();
    expect(paymentSearch("  qk72hd91xz ", "")).toEqual({ q: "qk72hd91xz" });
    expect(paymentSearch("Amina   Njeri", "2026-12-20")).toEqual({ q: "Amina Njeri", on: "2026-12-20" });
  });
});

describe("the cashier's own requests", () => {
  // 2026-12-20 in Nairobi runs from 2026-12-19T21:00Z.
  const today = "2026-12-20";

  it("are those waiting, the longest waiting first, and those decided today, the latest first", () => {
    const { waiting, decided } = myRequests(
      [
        refund({ id: "waits-later", requestedAt: "2026-12-20T09:05:00.000Z" }),
        refund({ id: "rejected-today", status: "rejected", decidedAt: "2026-12-20T10:00:00.000Z", rejectionReason: "talk_first" }),
        refund({ id: "approved-yesterday", status: "approved", decidedAt: "2026-12-19T20:59:00.000Z" }),
        refund({ id: "withdrawn", status: "withdrawn" }),
        refund({ id: "someone-else's", requestedBy: OTHER }),
      ],
      [
        reversal({ id: "waits-first", requestedAt: "2026-12-20T08:40:00.000Z" }),
        reversal({ id: "approved-today", status: "approved", decidedAt: "2026-12-19T21:00:00.000Z" }),
      ],
      ME,
      today,
    );
    expect(waiting.map(request => [request.type, request.id])).toEqual([["payment_reversal", "waits-first"], ["refund", "waits-later"]]);
    expect(decided.map(request => [request.type, request.id, request.status])).toEqual([["refund", "rejected-today", "rejected"], ["payment_reversal", "approved-today", "approved"]]);
  });
});

describe("the lines a credit note may take off", () => {
  function invoice(over: Partial<Invoice>): Invoice {
    return {
      id: "i1",
      encounterId: "e1",
      kind: "interim",
      status: "finalised",
      number: "INV-2026-000518",
      accountKind: "patient",
      payerName: null,
      totalCents: 130_000,
      paidCents: 130_000,
      balanceCents: 0,
      createdAt: "2026-12-20T08:00:00.000Z",
      finalisedAt: "2026-12-20T08:00:00.000Z",
      voidedAt: null,
      voidReason: null,
      lines: [
        { code: "CON-GEN", description: "Consultation, General clinic", quantity: "1", unitPriceCents: 50_000, amountCents: 50_000, serviceDate: "2026-12-20" },
        { code: "FREE", description: "Dressing, no charge", quantity: "1", unitPriceCents: 0, amountCents: 0, serviceDate: "2026-12-20" },
        { code: "FBC", description: "Full blood count", quantity: "1", unitPriceCents: 80_000, amountCents: 80_000, serviceDate: "2026-12-20" },
      ],
      adjustments: [],
      ...over,
    };
  }

  it("are each finalised bill's lines with something charged, each told apart by its bill and place", () => {
    expect(creditLines([invoice({}), invoice({ id: "void", status: "void" })])).toEqual([
      { id: "i1:0", invoiceId: "i1", invoiceNumber: "INV-2026-000518", description: "Consultation, General clinic", amountCents: 50_000 },
      { id: "i1:2", invoiceId: "i1", invoiceNumber: "INV-2026-000518", description: "Full blood count", amountCents: 80_000 },
    ]);
  });
});

describe("what putting a payment right sends", () => {
  const lines = [{ id: "i1:2", invoiceId: "i1", invoiceNumber: "INV-2026-000518", description: "Full blood count", amountCents: 80_000 }];
  const at = { asks: false, unallocatedCents: 30_000, lines };

  it("asks what is wrong first", () => {
    expect(putRightFor(emptyPutRight, at)).toEqual({ ok: false, problems: { choice: "Choose what is wrong" } });
  });

  it("reverses with the reason in words on the Money desk, and asks with its code at the cashier", () => {
    const draft = { ...emptyPutRight, choice: "reverse" as const, why: { code: "wrong_patient" as const, note: " Amina Karanja's " } };
    expect(putRightFor(draft, at)).toEqual({ ok: true, send: { kind: "reverse", reason: "Wrong patient: Amina Karanja's" } });
    expect(putRightFor(draft, { ...at, asks: true })).toEqual({ ok: true, send: { kind: "ask_reversal", reason: "wrong_patient", note: "Amina Karanja's" } });
    expect(putRightFor({ ...draft, why: { code: "other", note: "" } }, at)).toEqual({ ok: false, problems: { why: "Say what is wrong." } });
    expect(putRightFor({ ...draft, why: { code: null, note: "" } }, at)).toEqual({ ok: false, problems: { why: "Choose why." } });
  });

  it("gives back all that is left until an amount is typed, with why", () => {
    const draft = { ...emptyPutRight, choice: "refund" as const, reason: "Paid twice" };
    expect(putRightFor(draft, at)).toEqual({ ok: true, send: { kind: "refund", amountCents: 30_000, reason: "Paid twice" } });
    expect(putRightFor({ ...draft, amount: "100" }, at)).toEqual({ ok: true, send: { kind: "refund", amountCents: 10_000, reason: "Paid twice" } });
    expect(putRightFor({ ...draft, amount: "1.50", reason: " " }, at)).toEqual({ ok: false, problems: { amount: "Type an amount in whole shillings.", reason: "Say why, in a few words." } });
  });

  it("takes it off the bill chosen, with why", () => {
    const draft = { ...emptyPutRight, choice: "move" as const };
    expect(putRightFor(draft, at)).toEqual({ ok: false, problems: { bill: "Choose the bill.", reason: "Say why, in a few words." } });
    expect(putRightFor({ ...draft, allocationId: "a1", reason: "Paid for another visit" }, at)).toEqual({ ok: true, send: { kind: "move", allocationId: "a1", reason: "Paid for another visit" } });
  });

  it("credits a charge whole, its name kept with why", () => {
    const draft = { ...emptyPutRight, choice: "credit" as const, reason: "Not done" };
    expect(putRightFor(draft, at)).toEqual({ ok: false, problems: { line: "Choose the charge." } });
    expect(putRightFor({ ...draft, lineId: "i1:2" }, at)).toEqual({ ok: true, send: { kind: "credit", invoiceId: "i1", amountCents: 80_000, reason: "Full blood count: Not done" } });
  });

  it("cancels a charge not billed yet, with why", () => {
    const unbilled = [{ id: "charge:c9", chargeId: "c9", description: "Urine test", amountCents: 30_000 }];
    const draft = { ...emptyPutRight, choice: "credit" as const, lineId: "charge:c9", reason: " Not  done " };
    expect(putRightFor(draft, { ...at, unbilled })).toEqual({ ok: true, send: { kind: "cancel_charge", chargeId: "c9", reason: "Not done" } });
    expect(putRightFor({ ...draft, reason: "" }, { ...at, unbilled })).toEqual({ ok: false, problems: { reason: "Say why, in a few words." } });
  });

  it("releases the payout held, or the one chosen of several, with why", () => {
    const refund = (id: string) => ({ id, amountCents: 60_000, status: "approved" as const, documentId: null, number: null, payoutStartedByName: "Akinyi Otieno", payoutStartedAt: "2026-12-20T08:00:00.000Z", paidAt: null, reversedAt: null });
    const draft = { ...emptyPutRight, choice: "release" as const, reason: "Gone home" };
    expect(putRightFor(draft, { ...at, held: [refund("r1")] })).toEqual({ ok: true, send: { kind: "release", refundId: "r1", reason: "Gone home" } });
    expect(putRightFor(draft, { ...at, held: [refund("r1"), refund("r2")] })).toEqual({ ok: false, problems: { payout: "Choose the payout." } });
    expect(putRightFor({ ...draft, refundId: "r2" }, { ...at, held: [refund("r1"), refund("r2")] })).toEqual({ ok: true, send: { kind: "release", refundId: "r2", reason: "Gone home" } });
  });
});

describe("a payment's papers, printed again", () => {
  const paid = { id: "r1", amountCents: 60_000, status: "approved" as const, documentId: "slip", number: "RFD-2026-000012", payoutStartedByName: "Akinyi Otieno", payoutStartedAt: "2026-12-20T08:00:00.000Z", paidAt: "2026-12-20T08:05:00.000Z", reversedAt: null };
  const payment = { documentId: "receipt", reversedAt: null, refunds: [paid] } as unknown as PaymentRecord;

  it("gives the receipt until the payment is reversed", () => {
    expect(receiptOf(payment)).toBe("receipt");
    expect(receiptOf({ ...payment, reversedAt: "2026-12-20T09:05:00.000Z" })).toBeNull();
  });

  it("gives a refund's slip once it is paid out, until it is reversed", () => {
    expect(slipOf(payment, "r1")).toBe("slip");
    expect(slipOf({ ...payment, refunds: [{ ...paid, paidAt: null, documentId: null, number: null }] }, "r1")).toBeNull();
    expect(slipOf({ ...payment, refunds: [{ ...paid, reversedAt: "2026-12-20T09:05:00.000Z" }] }, "r1")).toBeNull();
    expect(slipOf(payment, "r2")).toBeNull();
  });
});

describe("a code allowed once more", () => {
  const payment = { method: "bank", reference: "FT1234", reversedAt: null, codeAllowed: null } as PaymentRecord;

  it("is offered for a standing bank or M-Pesa payment, until it is allowed", () => {
    expect(codeCanBeAllowed(payment)).toBe(true);
    expect(codeCanBeAllowed({ ...payment, method: "mpesa_stk" })).toBe(true);
    expect(codeCanBeAllowed({ ...payment, method: "card" })).toBe(false);
    expect(codeCanBeAllowed({ ...payment, method: "cash", reference: null })).toBe(false);
    expect(codeCanBeAllowed({ ...payment, reversedAt: "2026-12-20T09:05:00.000Z" })).toBe(false);
    expect(codeCanBeAllowed({ ...payment, codeAllowed: { byName: "Grace Wanjiru", at: "2026-12-20T09:05:00.000Z" } })).toBe(false);
  });

  it("is sent with why", () => {
    const at = { asks: false, unallocatedCents: 0, lines: [] };
    expect(putRightFor({ ...emptyPutRight, choice: "allow_code" }, at)).toEqual({ ok: false, problems: { reason: "Say why, in a few words." } });
    expect(putRightFor({ ...emptyPutRight, choice: "allow_code", reason: " Paid for  two children " }, at)).toEqual({ ok: true, send: { kind: "allow_code", reason: "Paid for two children" } });
  });
});

describe("the bank payments the address asks for", () => {
  it("are one of the three lists, or none", () => {
    expect(["waiting", "not_found", "found", "1", "", null].map(bankParam)).toEqual(["waiting", "not_found", "found", null, null, null]);
  });
});

describe("the charges of a payment's visit not billed yet", () => {
  function charge(over: Partial<Charge>): Charge {
    return { id: "c1", code: "URINE", name: "Urine test", category: "lab", quantity: "1.000", unitPriceCents: 30_000, amountCents: 30_000, serviceDate: "2026-12-20", bedDay: false, manualReason: null, capturedAt: "2026-12-20T08:00:00.000Z", cancelledAt: null, cancellationReason: null, invoiceId: null, invoiceNumber: null, ...over };
  }

  it("are those standing, charged, and on no live bill", () => {
    expect(unbilledCharges([
      charge({}),
      charge({ id: "billed", invoiceId: "i1", invoiceNumber: "INV-2026-000518" }),
      charge({ id: "draft", invoiceId: "i2" }),
      charge({ id: "cancelled", cancelledAt: "2026-12-20T09:00:00.000Z" }),
      charge({ id: "free", amountCents: 0 }),
    ])).toEqual([{ id: "charge:c1", chargeId: "c1", description: "Urine test", amountCents: 30_000 }]);
  });
});

describe("a payment's payouts held", () => {
  it("are its refunds started and neither paid out nor undone", () => {
    const base = { amountCents: 60_000, status: "approved" as const, documentId: null, number: null, payoutStartedByName: null, payoutStartedAt: null, paidAt: null, reversedAt: null };
    const started = { payoutStartedByName: "Akinyi Otieno", payoutStartedAt: "2026-12-20T08:00:00.000Z" };
    const payment = { refunds: [
      { ...base, id: "open" },
      { ...base, ...started, id: "held" },
      { ...base, ...started, id: "paid", paidAt: "2026-12-20T09:00:00.000Z" },
    ] } as PaymentRecord;
    expect(heldPayouts(payment).map(refund => refund.id)).toEqual(["held"]);
  });
});

describe("a refund's payout", () => {
  it("is open, the cashier's own, or another cashier's", () => {
    expect(payoutStage({ payoutStartedBy: null }, "m1")).toBe("open");
    expect(payoutStage({ payoutStartedBy: "m1" }, "m1")).toBe("mine");
    expect(payoutStage({ payoutStartedBy: "m2" }, "m1")).toBe("theirs");
  });

  it("is started first, whatever the way, with nothing typed, then paid with its reference", () => {
    expect(payoutFor({ method: "mpesa", reference: "" }, "open")).toEqual({ ok: true, send: { step: "start" } });
    expect(payoutFor({ method: "bank", reference: "FT1" }, "open")).toEqual({ ok: true, send: { step: "start" } });
    expect(payoutFor({ method: "mpesa", reference: "" }, "mine")).toEqual({ ok: false, problems: { reference: "Type the reference." } });
    expect(payoutFor({ method: "mpesa", reference: "SKL4H7XQ2P" }, "mine")).toEqual({ ok: true, send: { step: "pay", pay: { method: "mpesa", reference: "SKL4H7XQ2P" } } });
  });

  it("is started first in cash or card too, then paid, cash with nothing typed", () => {
    expect(payoutFor({ method: "cash", reference: "" }, "open")).toEqual({ ok: true, send: { step: "start" } });
    expect(payoutFor({ method: "card", reference: "AUTH 4455" }, "open")).toEqual({ ok: true, send: { step: "start" } });
    expect(payoutFor({ method: "cash", reference: "QK72" }, "mine")).toEqual({ ok: true, send: { step: "pay", pay: { method: "cash" } } });
    expect(payoutFor({ method: "card", reference: "AUTH 4455" }, "mine")).toEqual({ ok: true, send: { step: "pay", pay: { method: "card", reference: "AUTH 4455" } } });
    expect(payoutFor({ method: "card", reference: "" }, "mine")).toEqual({ ok: false, problems: { reference: "Type the reference." } });
  });

  it("asks how before it is started", () => {
    expect(payoutFor({ method: null, reference: "" }, "open")).toEqual({ ok: false, problems: { method: "Choose how it is given back." } });
  });
});

describe("paying a refund out", () => {
  it("asks how first", () => {
    expect(refundPayFor(NO_REFUND_PAY)).toEqual({ ok: false, problems: { method: "Choose how it is given back." } });
  });

  it("is cash from the drawer with nothing typed, whatever was typed for another way", () => {
    expect(refundPayFor({ method: "cash", reference: "QK72" })).toEqual({ ok: true, pay: { method: "cash" } });
  });

  it("is M-Pesa, card or bank with the reference typed", () => {
    expect(refundPayFor({ method: "mpesa", reference: "  " })).toEqual({ ok: false, problems: { reference: "Type the reference." } });
    expect(refundPayFor({ method: "bank", reference: " FT 123  45 " })).toEqual({ ok: true, pay: { method: "bank", reference: "FT 123 45" } });
  });
});
