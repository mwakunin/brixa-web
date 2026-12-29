import { describe, expect, it } from "vitest";

import type { PriceChange, PricedItem, PricesDraft } from "./prices";

import { ApiError } from "@/lib/api/refusal";

import { approvedSince, askedAgain, askedPrices, DECIDED_SHOWN, emptyPrices, fromDay, ITEMS_SHOWN, itemsFound, mayKeepPrices, medicineRefusal, newItemChecked, newMedicineChecked, priceCents, pricesChecked, printedTaken, REASON_NOTE_MAX, requestsListed, toggled, typedPrice } from "./prices";

const TODAY = "2026-12-22";

const item = (over: Partial<PricedItem>): PricedItem => ({ id: "i-1", code: "LAB-FBC", name: "Full blood count", category: "lab", isActive: true, printedName: null, cashPriceCents: 80_000, nextCashPriceCents: null, nextCashPriceFrom: null, baseUnit: null, packSize: null, ...over });
const change = (over: Partial<PriceChange>): PriceChange => ({
  id: "c-1",
  status: "pending",
  effectiveFrom: "2026-12-23",
  reason: "Supplier's price",
  requestedBy: "m-1",
  requestedByName: "Paul Mwangi",
  requestedAt: "2026-12-22T06:30:00.000Z",
  decidedBy: null,
  decidedByName: null,
  decidedAt: null,
  rejectionReason: null,
  rejectionNote: null,
  lines: [{ billableItemId: "i-1", code: "LAB-FBC", name: "Full blood count", unitPriceCents: 90_000 }],
  ...over,
}) as PriceChange;
const draft = (over: Partial<PricesDraft>): PricesDraft => ({ ...emptyPrices(TODAY), lines: [{ itemId: "i-1", typed: "900" }], why: { code: "supplier", note: "" }, ...over });

describe("who keeps the prices", () => {
  it("is finance and the administrator, as the API's keepers", () => {
    expect(mayKeepPrices(["finance_manager"])).toBe(true);
    expect(mayKeepPrices(["facility_admin", "nurse"])).toBe(true);
    expect(mayKeepPrices(["cashier", "pharmacist"])).toBe(false);
  });
});

describe("a price typed", () => {
  it("is shillings, with up to two decimals, as cents", () => {
    expect([priceCents("900"), priceCents("1,200"), priceCents("2.5"), priceCents(" 0 ")]).toEqual([90_000, 120_000, 250, 0]);
  });

  it("is asked again for anything else, or more than the API takes", () => {
    expect([priceCents(""), priceCents("-5"), priceCents("2.505"), priceCents("KES 900"), priceCents("10000001")]).toEqual([null, null, null, null, null]);
    expect(priceCents("10000000")).toBe(1_000_000_000);
  });

  it("is typed again as it was: 900, 2.5", () => {
    expect([typedPrice(90_000), typedPrice(250), typedPrice(5)]).toEqual(["900", "2.5", "0.05"]);
  });
});

describe("new prices", () => {
  it("start tomorrow, with nothing chosen", () => {
    expect(emptyPrices(TODAY)).toEqual({ lines: [], from: "2026-12-23", why: { code: null, note: "" }, newItem: null, newMedicine: null });
  });

  it("take an item chosen, and give it back chosen again", () => {
    const once = toggled(emptyPrices(TODAY), "i-1");
    expect(once.lines).toEqual([{ itemId: "i-1", typed: "" }]);
    expect(toggled(once, "i-1").lines).toEqual([]);
  });

  it("asked for again, add the request's prices, keeping what was typed for an item already in", () => {
    const again = askedAgain(draft({}), change({ lines: [
      { billableItemId: "i-1", code: "LAB-FBC", name: "Full blood count", unitPriceCents: 95_000, baseUnit: null, packSize: null },
      { billableItemId: "i-2", code: "LAB-BG", name: "Blood group", unitPriceCents: 30_050, baseUnit: null, packSize: null },
    ] }));
    expect(again.lines).toEqual([{ itemId: "i-1", typed: "900" }, { itemId: "i-2", typed: "300.5" }]);
  });

  it("are sent with each price in cents, the day and why as one line", () => {
    expect(pricesChecked(draft({ why: { code: "sha", note: "  2027  tariff " } }), TODAY)).toEqual({
      body: { effectiveFrom: "2026-12-23", reason: "SHA tariff: 2027 tariff", lines: [{ billableItemId: "i-1", unitPriceCents: 90_000 }] },
    });
    expect(pricesChecked(draft({ from: TODAY, why: { code: "other", note: "New supplier" } }), TODAY)).toEqual({
      body: { effectiveFrom: TODAY, reason: "New supplier", lines: [{ billableItemId: "i-1", unitPriceCents: 90_000 }] },
    });
  });

  it("say what to put right: nothing chosen, a price, a day past or half typed, and why", () => {
    expect(pricesChecked(draft({ lines: [], from: "2026-12-21", why: { code: null, note: "" } }), TODAY)).toEqual({ problems: { nothing: true, from: true, why: "choose", lines: {} } });
    expect(pricesChecked(draft({ lines: [{ itemId: "i-1", typed: "nine" }, { itemId: "i-2", typed: "300" }], from: "2026-1", why: { code: "other", note: " " } }), TODAY)).toEqual({ problems: { from: true, why: "say", lines: { "i-1": true } } });
  });

  it("ask for more than two letters with Other, as the API does", () => {
    expect(pricesChecked(draft({ why: { code: "other", note: "ok" } }), TODAY)).toEqual({ problems: { why: "short", lines: {} } });
  });

  it("leave room for the longest reason chosen within the API's 300", () => {
    expect(REASON_NOTE_MAX).toBe(300 - "Supplier's price".length - 2);
  });
});

describe("a medicine not on the list", () => {
  const drug = { code: "GE10002", genericName: "Paracetamol", strength: "500 mg", form: "Tablet", doseUnit: "tablet", route: "oral", controlledSchedule: null, controlled: false } as const;
  const typed = { find: "para", drug, name: " Panadol \"Extra\", 500 mg ", code: "panadol-500", unit: "tablet", pack: "1,000" };

  it("is sent as an item sheet of one row, with no price, a comma or a quote in its name kept", () => {
    expect(newMedicineChecked(typed, [])).toEqual({ row: {
      code: "PANADOL-500",
      csv: "code,name,category,drug_code,base_unit,pack_size,unit_price\r\n\"PANADOL-500\",\"Panadol \"\"Extra\"\", 500 mg\",\"drug\",\"GE10002\",\"tablet\",\"1000\",\"\"\r\n",
    } });
  });

  it("says what to put right", () => {
    expect(newMedicineChecked({ find: "", drug: null, name: "P", code: "-x", unit: " ", pack: "0" }, [])).toEqual({ problems: { drug: true, name: true, code: "shape", unit: true, pack: true } });
    expect(newMedicineChecked({ ...typed, pack: "2.5" }, [])).toEqual({ problems: { pack: true } });
  });

  it("is not added under a code on the list already, which would leave its name out", () => {
    expect(newMedicineChecked(typed, [{ code: "PANADOL-500", name: "Panadol" }])).toEqual({ problems: { code: { takenBy: "Panadol" } } });
  });

  it("says what the API found wrong with it, without the sheet's words", () => {
    const refused = (fields: Record<string, unknown>) => new ApiError({ kind: "refused", code: "has_problems", message: "1 row has problems; nothing was imported", fields }, 409);
    expect(medicineRefusal(refused({ rows: [{ problems: ["drug_code: GE1 is not a current catalogue drug"] }] }))).toBe("GE1 is not a current catalogue drug.");
    expect(medicineRefusal(refused({}))).toBe("1 row has problems; nothing was imported");
  });
});

describe("an item not on the list", () => {
  const typed = { name: " Wound dressing, large ", code: "proc-dr/2", kind: "procedure" as const, printed: "" };

  it("is sent with its code in capitals, and what bills print only when typed", () => {
    expect(newItemChecked(typed)).toEqual({ body: { name: "Wound dressing, large", code: "PROC-DR/2", category: "procedure" } });
    expect(newItemChecked({ ...typed, printed: " Clinic service " })).toEqual({ body: { name: "Wound dressing, large", code: "PROC-DR/2", category: "procedure", printedName: "Clinic service" } });
  });

  it("says what to put right", () => {
    expect(newItemChecked({ name: "W", code: "-x", kind: null, printed: "y" })).toEqual({ problems: { name: true, code: true, kind: true, printed: true } });
    expect("problems" in newItemChecked({ ...typed, code: "A".repeat(25) })).toBe(true);
  });

  it("prints its name when nothing is typed for bills", () => {
    expect([printedTaken(""), printedTaken(" Clinic test "), printedTaken("x")]).toEqual([null, "Clinic test", undefined]);
  });
});

describe("what is asked for an item already", () => {
  it("is what waits for approval, soonest first: one approved comes with the item", () => {
    const asked = askedPrices([
      change({ id: "c-3", effectiveFrom: "2027-01-01" }),
      change({ id: "c-1", effectiveFrom: "2026-12-30" }),
      change({ id: "c-2", status: "approved", effectiveFrom: "2026-12-24" }),
      change({ id: "c-5", status: "rejected" }),
      change({ id: "c-6", status: "withdrawn" }),
    ]);
    expect(asked.get("i-1")?.map(one => [one.changeId, one.from])).toEqual([["c-1", "2026-12-30"], ["c-3", "2027-01-01"]]);
    expect(asked.has("i-2")).toBe(false);
  });
});

describe("the requests listed", () => {
  it("are those waiting, oldest first, then the latest decided", () => {
    const decided = Array.from({ length: DECIDED_SHOWN + 2 }, (_, n) => change({ id: `d-${n}`, status: "approved", decidedAt: `2026-12-${String(10 + n).padStart(2, "0")}T08:00:00.000Z` }));
    const listed = requestsListed([
      change({ id: "w-2", requestedAt: "2026-12-22T08:00:00.000Z" }),
      ...decided,
      change({ id: "w-1", requestedAt: "2026-12-21T08:00:00.000Z" }),
    ]);
    expect(listed.waiting.map(one => one.id)).toEqual(["w-1", "w-2"]);
    expect(listed.decided.map(one => one.id)).toEqual(["d-4", "d-3", "d-2"]);
  });
});

describe("the price list found", () => {
  const items = [
    item({}),
    item({ id: "i-2", code: "LAB-BS", name: "Blood sugar", cashPriceCents: 20_000 }),
    item({ id: "i-3", code: "LAB-HIV", name: "HIV test", printedName: "Clinic test" }),
    item({ id: "i-4", code: "OLD-1", name: "Blood film", isActive: false }),
  ];

  it("is every item still in use whose name, code or printed name has every word, by name", () => {
    expect(itemsFound(items, "blood").shown.map(one => one.id)).toEqual(["i-2", "i-1"]);
    expect(itemsFound(items, "lab count").shown.map(one => one.id)).toEqual(["i-1"]);
    expect(itemsFound(items, "clinic").shown.map(one => one.id)).toEqual(["i-3"]);
    expect(itemsFound(items, "").total).toBe(3);
  });

  it("shows the first few, and says how many more", () => {
    const many = Array.from({ length: ITEMS_SHOWN + 5 }, (_, n) => item({ id: `m-${n}`, name: `Item ${String(n).padStart(3, "0")}` }));
    const found = itemsFound(many, "item");
    expect([found.shown.length, found.total]).toEqual([ITEMS_SHOWN, ITEMS_SHOWN + 5]);
  });
});

describe("the day new prices start", () => {
  it("is said as today, tomorrow, or the date", () => {
    expect([fromDay(TODAY, TODAY), fromDay("2026-12-23", TODAY), fromDay("2027-01-01", TODAY), fromDay("2026-12-30", TODAY)]).toEqual(["today", "tomorrow", "1 January 2027", "30 December"]);
  });
});

describe("approvedSince", () => {
  it("says when a request waiting at the last read is approved now, by anyone", () => {
    expect(approvedSince([change({})], [change({ status: "approved" })])).toBe(true);
  });

  it("says when an approved request is new to the list", () => {
    expect(approvedSince([], [change({ status: "approved" })])).toBe(true);
  });

  it("is quiet on the first read, when nothing changed, and when a request is rejected or withdrawn", () => {
    expect(approvedSince(undefined, [change({ status: "approved" })])).toBe(false);
    expect(approvedSince([change({ status: "approved" })], [change({ status: "approved" })])).toBe(false);
    expect(approvedSince([change({})], [change({ status: "rejected" })])).toBe(false);
    expect(approvedSince([change({})], [])).toBe(false);
  });
});
