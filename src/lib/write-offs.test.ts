import { describe, expect, it } from "vitest";

import type { StockAdjustment } from "./counts";
import type { StockItem } from "./stores";
import type { WriteOffDraft } from "./write-offs";

import { ApiError } from "./api/refusal";
import { askedOff, emptyLine, emptyWriteOff, expiredLines, mayPrintDisposal, mayWriteOff, needsWitness, ownRequests, refusedLine, writeOffChecked } from "./write-offs";

const batch = (over: Partial<StockItem["batches"][number]>): StockItem["batches"][number] => ({ batchId: "b-1", batchNumber: "AX-118", expiresOn: "2026-11-30", expired: true, onHand: 40, valueCents: 20_000, ...over });
const item = (over: Partial<StockItem>): StockItem => ({ stockItemId: "i-1", code: "AMX-250", name: "Amoxicillin 250 mg capsules", baseUnit: "capsule", packSize: 100, onHand: 40, valueCents: 20_000, reorderLevel: null, batches: [batch({})], ...over });
const stock = [
  item({ batches: [batch({}), batch({ batchId: "b-2", batchNumber: "AX-200", expired: false }), batch({ batchId: "b-3", onHand: 0 })] }),
  item({ stockItemId: "i-2", code: "MOR-10", name: "Morphine 10 mg/ml ampoules", baseUnit: "ampoule", batches: [batch({ batchId: "b-4", batchNumber: "MO-1", onHand: 5 })] }),
];
const pharmacist = { pharmacist: true, controlled: new Set(["i-2"]) };
const storekeeper = { ...pharmacist, pharmacist: false };
const none = new Map<string, number>();
const draft = (over: Partial<WriteOffDraft>): WriteOffDraft => ({ ...emptyWriteOff(), ...over });
const line = (over: Partial<WriteOffDraft["lines"][number]>) => ({ ...emptyLine(), stockItemId: "i-1", batchId: "b-1", quantity: "2", ...over });
const request = (over: Partial<StockAdjustment>) => ({ id: "a-1", status: "pending", lines: [], ...over }) as StockAdjustment;
const requestLine = (batchId: string, quantity: number) => ({ batchId, quantity }) as StockAdjustment["lines"][number];

describe("the expired batches", () => {
  it("are those past their date and still on the shelf, each offered whole", () => {
    expect(expiredLines(stock, none, {}, pharmacist).map(one => [one.batch.batchId, one.quantity])).toEqual([["b-1", "40"], ["b-4", "5"]]);
  });

  it("offer only what nobody asked for yet, and nothing once it is all asked for", () => {
    const asked = askedOff([
      request({ lines: [requestLine("b-1", -30), requestLine("b-4", -5)] }),
      request({ status: "rejected", lines: [requestLine("b-1", -10)] }),
      request({ lines: [requestLine("b-1", 7)] }),
    ]);
    expect(expiredLines(stock, asked, {}, pharmacist).map(one => [one.asked, one.quantity])).toEqual([[30, "10"], [5, ""]]);
  });

  it("keep what was typed, emptied too", () => {
    expect(expiredLines(stock, none, { "b-1": "12", "b-4": "" }, pharmacist).map(one => one.quantity)).toEqual(["12", ""]);
  });

  it("leave a controlled drug out for anyone but a pharmacist", () => {
    expect(expiredLines(stock, none, {}, storekeeper).map(one => [one.barred, one.quantity])).toEqual([[false, "40"], [true, ""]]);
  });
});

describe("a write-off of what expired, as sent", () => {
  const checked = (typed: Record<string, string>, over: Partial<WriteOffDraft> = {}, witnessed = false) => {
    const asked = draft({ expired: typed, ...over });
    return writeOffChecked(asked, expiredLines(stock, none, typed, pharmacist), "st-1", pharmacist, witnessed);
  };

  it("takes off what is typed, without a batch left empty or at nought", () => {
    expect(checked({ "b-4": "0" })).toEqual({ body: { storeId: "st-1", kind: "expired", lines: [{ batchId: "b-1", quantity: -40 }] }, keys: ["b-1"] });
    expect(checked({ "b-1": "" }, { witness: "m-2", note: " In the red bin " }, true)).toEqual({ body: { storeId: "st-1", kind: "expired", reason: "In the red bin", witnessId: "m-2", lines: [{ batchId: "b-4", quantity: -5 }] }, keys: ["b-4"] });
  });

  it("is not sent with nothing to take off, or something that is not a whole number", () => {
    expect(checked({ "b-1": "", "b-4": "" })).toEqual({ problems: { nothing: true, lines: {} } });
    expect(checked({ "b-1": "2.5" })).toEqual({ problems: { lines: { "b-1": "quantity" } } });
  });

  it("asks who saw a controlled drug taken off, and not when it is left out", () => {
    const needs = (typed: Record<string, string>) => needsWitness(draft({ expired: typed }), expiredLines(stock, none, typed, pharmacist), pharmacist.controlled);
    expect(needs({})).toBe(true);
    expect(needs({ "b-4": "" })).toBe(false);
    expect(checked({}, {}, true)).toEqual({ problems: { witness: true, lines: {} } });
  });
});

describe("any other request, as sent", () => {
  const checked = (over: Partial<WriteOffDraft>, asker = pharmacist) => writeOffChecked(draft(over), [], "st-1", asker, false);
  const quantities = (over: Partial<WriteOffDraft>) => {
    const sent = checked(over);
    return "body" in sent ? sent.body.lines.map(one => one.quantity) : sent.problems;
  };

  it("takes off what was damaged or lost, and puts back what was found", () => {
    // `onto` was said for another kind: these say their own way.
    expect(quantities({ kind: "damaged", lines: [line({ onto: true })] })).toEqual([-2]);
    expect(quantities({ kind: "lost", lines: [line({})] })).toEqual([-2]);
    expect(quantities({ kind: "found", lines: [line({})] })).toEqual([2]);
  });

  it("goes the way each line says when it was counted wrong", () => {
    expect(quantities({ kind: "correction", lines: [line({}), line({ batchId: "b-2", onto: true })] })).toEqual([-2, 2]);
  });

  it("says what is missing on each line", () => {
    const wrong = [line({ stockItemId: "", batchId: "" }), line({ batchId: "" }), line({ quantity: "0" }), line({ quantity: "two" })];
    expect(checked({ kind: "damaged", lines: wrong })).toEqual({ problems: { lines: { [wrong[0].key]: "item", [wrong[1].key]: "batch", [wrong[2].key]: "quantity", [wrong[3].key]: "quantity" } } });
  });

  it("is a pharmacist's to ask for a controlled drug", () => {
    const morphine = line({ stockItemId: "i-2", batchId: "b-4" });
    expect(checked({ kind: "found", lines: [morphine] }, storekeeper)).toEqual({ problems: { lines: { [morphine.key]: "barred" } } });
    expect("body" in checked({ kind: "found", lines: [morphine] })).toBe(true);
  });

  it("needs words for Other alone, and more than two letters whenever there are some", () => {
    expect(checked({ kind: "other", lines: [line({})] })).toMatchObject({ problems: { note: "say" } });
    expect(checked({ kind: "lost", lines: [line({})], note: "ok" })).toMatchObject({ problems: { note: "short" } });
    expect("body" in checked({ kind: "other", lines: [line({})], note: "Given to the ward" })).toBe(true);
  });

  it("needs a witness when a controlled drug goes off the shelf, not back on", () => {
    const morphine = line({ stockItemId: "i-2", batchId: "b-4" });
    const needs = (kind: WriteOffDraft["kind"], onto = false) => needsWitness(draft({ kind, lines: [{ ...morphine, onto }] }), [], pharmacist.controlled);
    expect([needs("damaged"), needs("damaged", true), needs("found"), needs("correction"), needs("correction", true)]).toEqual([true, true, false, true, false]);
  });
});

describe("a refusal", () => {
  const refused = (message: string, fields: Record<string, unknown> = {}) => new ApiError({ kind: "refused", message, code: "x", fields }, 409);

  it("is said on the line it is about, without its place in what was sent", () => {
    expect(refusedLine(refused("Line 2: That batch has not expired", { line: 2 }), ["b-1", "b-4"])).toEqual({ key: "b-4", text: "That batch has not expired" });
    expect(refusedLine(refused("Line 1: No such batch"), ["b-1"])?.key).toBe("b-1");
  });

  it("is the whole request's otherwise", () => {
    expect(refusedLine(refused("A witness is needed"), ["b-1"])).toBeNull();
    expect(refusedLine(new TypeError("x"), ["b-1"])).toBeNull();
  });
});

describe("the desk's requests", () => {
  it("are every one but a count's correction", () => {
    expect(ownRequests([request({}), request({ id: "a-2" })], [{ adjustmentId: "a-2" }, { adjustmentId: null }]).map(one => one.id)).toEqual(["a-1"]);
  });

  it("are asked for by the stores' staff, and their forms printed by those the API lets", () => {
    expect([mayWriteOff(["storekeeper"]), mayWriteOff(["pharm_tech"]), mayWriteOff(["facility_admin"])]).toEqual([true, true, false]);
    expect([mayPrintDisposal(["pharmacist"]), mayPrintDisposal(["facility_admin"]), mayPrintDisposal(["pharm_tech"])]).toEqual([true, true, false]);
  });
});
