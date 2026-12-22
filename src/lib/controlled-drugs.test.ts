import { describe, expect, it } from "vitest";

import type { ControlledDrug, RegisterLine } from "./controlled-drugs";
import type { ItemListed } from "./stores";

import { balanceIn, countable, entrySaid, listedAs, mayAddControlled, movedOn, peopleSaid, rangeChecked, unitOf } from "./controlled-drugs";

const drug = (over: Partial<ControlledDrug>): ControlledDrug => ({ code: "MOR-10", genericName: "Morphine", strength: "10 mg", form: "Tablet", schedule: "I", addedAt: null, addedByName: null, stores: [{ storeId: "s-1", storeName: "Pharmacy", balance: 46 }], ...over });
const line = (over: Partial<RegisterLine>): RegisterLine => ({
  at: "2026-11-04T06:10:00.000Z",
  kind: "receipt",
  batchNumber: "MO-12",
  expiresOn: "2027-11-30",
  quantityIn: 40,
  quantityOut: 0,
  balance: 60,
  patient: null,
  patientHidden: false,
  prescriber: null,
  recordedBy: { name: "Faith Atieno", licence: "PPB 4471" },
  supplier: null,
  supplierReference: null,
  adjustment: null,
  witness: null,
  count: null,
  ...over,
});
const item = (id: string, code: string | null, over: Partial<ItemListed> = {}) => ({ id, baseUnit: "tablet", isActive: true, drug: code === null ? null : { code }, ...over }) as ItemListed;

describe("a controlled drug in the list", () => {
  it("says its national schedule, or who added it here", () => {
    expect(listedAs(drug({}))).toBe("Schedule I");
    expect(listedAs(drug({ schedule: null, addedAt: "2026-12-01T08:00:00.000Z", addedByName: "Faith Atieno" }))).toBe("Added here by Faith Atieno");
    expect(listedAs(drug({ schedule: null, addedAt: "2026-12-01T08:00:00.000Z" }))).toBe("Added here");
  });

  it("has the balance of the store's own page, and none before its first entry", () => {
    expect(balanceIn(drug({ stores: [{ storeId: "s-2", storeName: "Ward", balance: 3 }, { storeId: "s-1", storeName: "Pharmacy", balance: 46 }] }), "s-1")).toBe(46);
    expect(balanceIn(drug({ stores: [] }), "s-1")).toBe(0);
  });

  it("is counted in its items' one unit, a retired item's too, and has none when it is not stocked", () => {
    expect(unitOf([item("i-1", "AMX"), item("i-2", "MOR-10", { baseUnit: "ampoule", isActive: false })], "MOR-10")).toBe("ampoule");
    expect(unitOf([item("i-1", null)], "MOR-10")).toBeNull();
  });

  it("is counted as every item of it the store holds", () => {
    expect(countable([item("i-1", "MOR-10"), item("i-2", "AMX"), item("i-3", "MOR-10"), item("i-4", "MOR-10")], [{ stockItemId: "i-1" }, { stockItemId: "i-2" }, { stockItemId: "i-3" }], "MOR-10")).toEqual(["i-1", "i-3"]);
  });

  it("is added by a pharmacist only", () => {
    expect(mayAddControlled(["pharmacist"])).toBe(true);
    expect(mayAddControlled(["facility_admin", "pharm_tech", "storekeeper"])).toBe(false);
  });
});

describe("a register entry", () => {
  it("says a receipt's batch, supplier and delivery note", () => {
    expect(entrySaid(line({ supplier: "MEDS Kenya", supplierReference: "DN 88213" }))).toBe("Received, MO-12, from MEDS Kenya, DN 88213");
  });

  it("says what was given out, and what came back", () => {
    expect(entrySaid(line({ kind: "dispense" }))).toBe("Given out, MO-12");
    expect(entrySaid(line({ kind: "dispense_cancelled" }))).toBe("Cancelled before it was handed over, MO-12");
    expect(entrySaid(line({ kind: "dispense_returned" }))).toBe("Brought back, MO-12");
  });

  it("says what was found on a count, and the book's figure only when it differed", () => {
    expect(entrySaid(line({ kind: "count", batchNumber: null, count: { number: "STK-1", counted: 46, expected: 46 } }))).toBe("Counted, STK-1: 46 in the cupboard");
    expect(entrySaid(line({ kind: "count", batchNumber: null, count: { number: "STK-1", counted: 44, expected: 46 } }))).toBe("Counted, STK-1: 44 in the cupboard, 46 in the book");
  });

  it("says which way stock was put right, and why", () => {
    expect(entrySaid(line({ kind: "adjustment", quantityIn: 0, quantityOut: 1, adjustment: { kind: "damaged", reason: "Ampoule dropped" } }))).toBe("Written off: damaged, MO-12, Ampoule dropped");
    expect(entrySaid(line({ kind: "adjustment", adjustment: { kind: "found", reason: null } }))).toBe("Put back: found, MO-12");
    expect(entrySaid(line({ kind: "adjustment", adjustment: { kind: "correction", reason: null } }))).toBe("Corrected after a count, MO-12");
  });

  it("says who wrote it, with the licence they had, and the witness", () => {
    expect(peopleSaid(line({ witness: "Rose Nyambura" }))).toBe("Faith Atieno, PPB 4471; witness Rose Nyambura");
    expect(peopleSaid(line({ recordedBy: { name: "Faith Atieno", licence: null } }))).toBe("Faith Atieno");
    expect(peopleSaid(line({ recordedBy: null }))).toBe("");
  });
});

describe("the days shown", () => {
  const today = "2026-12-21";

  it("are both needed, in order, and none ahead of today", () => {
    expect(rangeChecked({ from: "2026-12-01", to: today }, today)).toEqual({});
    expect(rangeChecked({ from: today, to: today }, today)).toEqual({});
    expect(rangeChecked({ from: "", to: "" }, today)).toEqual({ from: "day", to: "day" });
    expect(rangeChecked({ from: "2026-12-10", to: "2026-12-09" }, today)).toEqual({ to: "order" });
    expect(rangeChecked({ from: "2026-12-01", to: "2026-12-22" }, today)).toEqual({ to: "ahead" });
  });
});

describe("entries made since the register was read", () => {
  const shown = { balanceBefore: 20, lines: [line({ balance: 46 })] };

  it("are told from the balance now, when the days shown run to today", () => {
    expect(movedOn(shown, "2026-12-21", "2026-12-21", 46)).toBe(false);
    expect(movedOn(shown, "2026-12-21", "2026-12-21", 44)).toBe(true);
    expect(movedOn({ balanceBefore: 20, lines: [] }, "2026-12-21", "2026-12-21", 20)).toBe(false);
  });

  it("say nothing of days gone by", () => {
    expect(movedOn(shown, "2026-11-30", "2026-12-21", 44)).toBe(false);
  });
});
