import { describe, expect, it } from "vitest";

import { type Approval, decidedList, offeredFilters, sentNote, sentWhy, stockWay, typeFilters, waitingQueue } from "./approvals";

function approval(over: Partial<Approval>): Approval {
  return {
    type: "waiver",
    id: "00000000-0000-4000-8000-000000000001",
    requestedBy: "00000000-0000-4000-8000-000000000005",
    requestedByName: "Joyce Mwangi",
    requestedAt: "2026-12-20T07:40:00.000Z",
    patient: { id: "00000000-0000-4000-8000-000000000004", name: "Samuel Mutua", opNumber: "OP-000409" },
    amountCents: 50_000,
    reference: "INV-2026-000512",
    reason: "Cannot pay",
    status: "pending",
    decidedBy: null,
    decidedByName: null,
    decidedAt: null,
    standingIn: null,
    rejectionReason: null,
    rejectionNote: null,
    ...over,
  };
}

describe("the filters", () => {
  it("are the types shown that the person decides, in the screen's order, each with how many wait", () => {
    expect(typeFilters([
      { type: "price_change", waiting: 1 },
      { type: "break_glass", waiting: 2 },
      { type: "refund", waiting: 0 },
      { type: "waiver", waiting: 3 },
      { type: "stock_adjustment", waiting: 4 },
    ])).toEqual([{ type: "waiver", waiting: 3 }, { type: "refund", waiting: 0 }, { type: "price_change", waiting: 1 }, { type: "stock_adjustment", waiting: 4 }, { type: "break_glass", waiting: 2 }]);
  });

  it("are offered for a type with something waiting, and for the one chosen once nothing of it waits", () => {
    const filters = [{ type: "waiver", waiting: 3 }, { type: "refund", waiting: 0 }, { type: "write_off", waiting: 0 }] as const;
    expect(offeredFilters(filters, null)).toEqual([{ type: "waiver", waiting: 3 }]);
    expect(offeredFilters(filters, "refund")).toEqual([{ type: "waiver", waiting: 3 }, { type: "refund", waiting: 0 }]);
  });
});

describe("what waits", () => {
  it("is a locked record opened first, then the longest waiting first", () => {
    const later = approval({ id: "later", requestedAt: "2026-12-20T09:00:00.000Z" });
    const earlier = approval({ id: "earlier", type: "refund", requestedAt: "2026-12-20T07:00:00.000Z" });
    const opened = approval({ id: "opened", type: "break_glass", requestedAt: "2026-12-20T08:00:00.000Z" });
    const locked = approval({ id: "locked", type: "break_glass", requestedAt: "2026-12-20T10:00:00.000Z" });
    expect(waitingQueue([later, locked, opened, earlier], new Set(["locked"]), null).map(a => a.id)).toEqual(["locked", "earlier", "opened", "later"]);
  });

  it("holds money, prices and stock alike, and keeps to the filter chosen", () => {
    const waiver = approval({ id: "waiver" });
    const prices = approval({ id: "prices", type: "price_change", patient: null });
    const stock = approval({ id: "stock", type: "stock_adjustment", patient: null });
    const refund = approval({ id: "refund", type: "refund" });
    expect(waitingQueue([waiver, prices, stock, refund], new Set(), null).map(a => a.id)).toEqual(["waiver", "prices", "stock", "refund"]);
    expect(waitingQueue([waiver, prices, stock, refund], new Set(), "stock_adjustment").map(a => a.id)).toEqual(["stock"]);
  });

  it("does not put first a locked id that is not a record opened", () => {
    const later = approval({ id: "later", requestedAt: "2026-12-20T09:00:00.000Z" });
    const earlier = approval({ id: "earlier", requestedAt: "2026-12-20T07:00:00.000Z" });
    expect(waitingQueue([later, earlier], new Set(["later"]), null).map(a => a.id)).toEqual(["earlier", "later"]);
  });
});

describe("what was decided", () => {
  it("is as the API lists it, the latest first, of the types shown and the filter chosen", () => {
    const refund = approval({ id: "refund", type: "refund", status: "approved" });
    const prices = approval({ id: "prices", type: "price_change", status: "approved" });
    const waiver = approval({ id: "waiver", status: "rejected" });
    expect(decidedList([refund, prices, waiver], null).map(a => a.id)).toEqual(["refund", "prices", "waiver"]);
    expect(decidedList([refund, prices, waiver], "waiver").map(a => a.id)).toEqual(["waiver"]);
  });
});

describe("a stock change", () => {
  it("goes the way its value does: off the shelf, back onto it, or neither", () => {
    expect([-145_000, 2_000, 0, null].map(amountCents => stockWay({ amountCents }))).toEqual(["off", "on", "even", "even"]);
  });
});

describe("a decision, shown again", () => {
  it("gives a rejection's reason as it was sent; nothing chosen for anything else", () => {
    expect(sentWhy({ decision: "reject", why: { reason: "other", note: "Flows: ask the patient first" } })).toEqual({ code: "other", note: "Flows: ask the patient first" });
    expect(sentWhy({ decision: "reject", why: { reason: "talk_first" } })).toEqual({ code: "talk_first", note: "" });
    expect(sentWhy({ decision: "approve" })).toEqual({ code: null, note: "" });
    expect(sentWhy(null)).toEqual({ code: null, note: "" });
  });

  it("gives a review's note as it was sent; nothing typed for anything else", () => {
    expect(sentNote({ decision: "review", note: "Asked them" })).toBe("Asked them");
    expect(sentNote({ decision: "review" })).toBe("");
    expect(sentNote({ decision: "approve" })).toBe("");
    expect(sentNote(null)).toBe("");
  });
});
