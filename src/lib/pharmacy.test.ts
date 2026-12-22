import { describe, expect, it } from "vitest";

import type { Dispense, Drafts, Medicine, MedicineDraft, Prescription, Product, Waiting, Worklist } from "./pharmacy";

import { ApiError } from "./api/refusal";
import { answersSince, batchGone, batchLine, choosing, directions, draftsAfter, emptyMedicine, flagged, givable, handedOverWords, needsWitness, nextToFill, notSuppliedBody, owedOf, pharmacyRefusal, productChosen, productsShown, quantityShown, reasonTyped, refusedAt, restWords, shownEarly, spansBatches, stillToGive, toFill, toGiveLabel, toGiveWords, toPrepare, unitsOf, whenWords, withAnswers, withoutEnded, witnessRefused } from "./pharmacy";

const product = (code: string, onHand = 100, over: Partial<Product> = {}): Product => ({ stockItemId: `s-${code}`, code, name: code, baseUnit: "tablet", unitPriceCents: 250, onHand, batches: onHand > 0 ? [{ batchId: `b-${code}`, batchNumber: `B-${code}`, expiresOn: "2027-08-31", onHand }] : [], ...over });
const medicine = (over: Partial<Medicine> = {}): Medicine => ({
  orderItemId: "m-1",
  drugCode: "AL",
  description: "Artemether / lumefantrine 20 mg / 120 mg, tablet",
  doseAmount: 4,
  doseUnit: "tablet",
  route: "oral",
  frequency: "bd",
  durationDays: 3,
  instructions: null,
  allergyOverrideReason: null,
  quantity: 24,
  given: 0,
  givenOtherUnits: false,
  prepared: false,
  controlledSchedule: null,
  controlled: false,
  needsPharmacist: false,
  stockFlag: null,
  products: [product("A")],
  ...over,
});
const prescription = (...medicines: Medicine[]) => ({ orderId: "o-1", store: { id: "st-1", name: "Pharmacy" }, medicines }) as unknown as Prescription;
const draft = (over: Partial<MedicineDraft> = {}): MedicineDraft => ({ ...emptyMedicine, ...over });

describe("how a medicine is taken, in words", () => {
  it("says the dose, how often and for how long", () => {
    expect(directions(medicine())).toBe("4 tablets, twice a day, for 3 days.");
    expect(directions(medicine({ doseAmount: 1, durationDays: 1, frequency: "od" }))).toBe("1 tablet, once a day, for 1 day.");
    expect(directions(medicine({ doseAmount: 1.5, frequency: "tds", durationDays: 5 }))).toBe("1.5 tablets, three times a day, for 5 days.");
  });

  it("leaves out what was not given: the days of a single dose, or of one taken when needed", () => {
    expect(directions(medicine({ doseAmount: 1, frequency: "stat", durationDays: null }))).toBe("1 tablet, once only, now.");
    expect(directions(medicine({ doseAmount: 2, frequency: "prn", durationDays: null }))).toBe("2 tablets, when needed.");
  });

  it("says how it goes in when it is not by mouth, and keeps units that have no plural as they are", () => {
    expect(directions(medicine({ doseAmount: 5, doseUnit: "mL", frequency: "tds", durationDays: 5 }))).toBe("5 mL, three times a day, for 5 days.");
    expect(directions(medicine({ doseAmount: 1, doseUnit: "vial", route: "im", frequency: "od", durationDays: 2 }))).toBe("1 vial into a muscle, once a day, for 2 days.");
    expect(directions(medicine({ doseAmount: 2, doseUnit: "drop", route: "ophthalmic", frequency: "qid", durationDays: 7 }))).toBe("2 drops into the eye, four times a day, for 7 days.");
    expect([unitsOf(1, "tablet"), unitsOf(0, "tablet"), unitsOf(1.5, "tablet"), unitsOf(3, "mL"), unitsOf(2, "Sachet"), unitsOf(3, "suppository"), unitsOf(2, "patch"), unitsOf(1, "MU"), unitsOf(4, "units")]).toEqual(["1 tablet", "0 tablets", "1.5 tablets", "3 mL", "2 sachets", "3 suppositories", "2 patches", "1 MU", "4 units"]);
    expect([toGiveLabel("tablet"), toGiveLabel("Bottle"), toGiveLabel("mL")]).toEqual(["Tablets to give", "Bottles to give", "mL to give"]);
  });
});

describe("how many to give, in words", () => {
  it("says all of it, or what is left once some is given", () => {
    expect(toGiveWords(medicine())).toBe("Give 24 tablets.");
    expect(toGiveWords(medicine({ given: 10 }))).toBe("Give 14 tablets: 10 of 24 are given already.");
    expect(toGiveWords(medicine({ doseUnit: "mL", quantity: 75 }))).toBe("Give 75 mL.");
  });

  it("does not count what went out in another unit", () => {
    expect(toGiveWords(medicine({ givenOtherUnits: true, given: 4 }))).toBe("Some is given already, counted in another unit.");
  });
});

describe("when something was done", () => {
  it("is the time today, and the day too before today, by Nairobi's clock", () => {
    expect(whenWords("2026-12-01T08:02:00.000Z", "2026-12-01")).toBe("at 11:02");
    expect(whenWords("2026-11-30T21:30:00.000Z", "2026-12-01")).toBe("at 00:30");
    expect(whenWords("2026-11-30T13:40:00.000Z", "2026-12-01")).toBe("yesterday at 16:40");
    expect(whenWords("2026-11-21T13:40:00.000Z", "2026-12-01")).toBe("21 November at 16:40");
  });
});

describe("what was handed over, in words", () => {
  const line = (name: string, quantity: number, completes = true) => ({ name, quantity, baseUnit: "tablet", completes, description: `${name} as prescribed` });
  const dispense = (lines: unknown[], handedOver: { byName: string; at: string } | null = { byName: "Faith", at: "2026-12-01T08:20:00.000Z" }) => ({ lines, handedOver }) as unknown as Dispense;
  const now = new Date("2026-12-01T09:00:00.000Z");

  it("names each product, how many, and when, as the API answered", () => {
    expect(handedOverWords(dispense([line("Coartem", 24)]), now)).toBe("24 tablets of Coartem, at 11:20.");
    expect(handedOverWords(dispense([line("Coartem", 24), line("Panadol", 1)]), now)).toBe("24 tablets of Coartem and 1 tablet of Panadol, at 11:20.");
    expect(handedOverWords(dispense([line("A", 1), line("B", 2), line("C", 3)], null), now)).toBe("1 tablet of A, 2 tablets of B and 3 tablets of C, at 12:00.");
  });

  it("says what stays on the list, when anything does", () => {
    expect(restWords(dispense([line("Coartem", 24)]))).toBeNull();
    expect(restWords(dispense([line("Coartem", 10, false), line("Panadol", 1)]))).toBe("The rest stays on the list: Coartem as prescribed.");
  });
});

describe("what can be done with a medicine", () => {
  it("is nothing while it is prepared, whatever else is so", () => {
    expect(givable(medicine({ prepared: true, needsPharmacist: true, products: [] }))).toBe("prepared");
  });

  it("needs a pharmacist when it is controlled and this member is not one", () => {
    expect(givable(medicine({ needsPharmacist: true, products: [] }))).toBe("pharmacist");
  });

  it("is not stocked when there is no product of it, and can be given otherwise, though none is left", () => {
    expect(givable(medicine({ products: [] }))).toBe("not_stocked");
    expect(givable(medicine({ products: [product("A", 0)] }))).toBe("give");
  });
});

describe("the products to choose from", () => {
  it("are those that can be given first, each kind by code, as the API lists them", () => {
    const shown = productsShown([product("A", 0), product("B", 5, { unitPriceCents: null }), product("C"), product("D")]);
    expect(shown.map(one => one.code)).toEqual(["C", "D", "B", "A"]);
  });

  it("are chosen for the pharmacist only when just one can be given", () => {
    expect(productChosen(medicine({ products: [product("A", 0), product("B")] }), draft())?.code).toBe("B");
    expect(productChosen(medicine({ products: [product("A"), product("B")] }), draft())).toBeNull();
    // Nothing in stock, or nothing priced: nothing to choose.
    expect(productChosen(medicine({ products: [product("A", 0)] }), draft())).toBeNull();
    expect(productChosen(medicine({ products: [product("A", 9, { unitPriceCents: null })] }), draft())).toBeNull();
  });

  it("stay as chosen, or as left out, until the product is gone from the list", () => {
    const products = [product("A"), product("B")];
    expect(productChosen(medicine({ products }), draft({ stockItemId: "s-B" }))?.code).toBe("B");
    expect(productChosen(medicine({ products: [product("A")] }), draft({ notNow: true }))).toBeNull();
    expect(productChosen(medicine({ products }), draft({ notNow: true, stockItemId: "s-B" }))).toBeNull();
    expect(productChosen(medicine({ products: [product("A")] }), draft({ stockItemId: "s-B" }))).toBeNull();
  });
});

describe("choosing a product", () => {
  const two = medicine({ products: [product("A"), product("B")] });

  it("begins again with another, as nothing typed for the first is of the second", () => {
    expect(choosing(two, draft({ stockItemId: "s-A", quantity: "10", batchId: "b-A", finishes: true }), two.products[1]!)).toEqual({ stockItemId: "s-B", notNow: false, quantity: undefined, batchId: null, finishes: undefined });
  });

  it("keeps what was typed for it, chosen again after Not now", () => {
    expect(choosing(two, draft({ stockItemId: "s-A", quantity: "10", notNow: true }), two.products[0]!)).toEqual({ stockItemId: "s-A", notNow: false });
    // Chosen by itself, as the only one, it is the same product.
    const one = medicine();
    expect(choosing(one, draft({ quantity: "10", notNow: true }), one.products[0]!)).toEqual({ stockItemId: "s-A", notNow: false });
  });
});

describe("what is typed, once some of it is prepared", () => {
  const typed: Drafts = { "m-1": { quantity: "10", stockItemId: "s-A" }, "m-2": { quantity: "6", stockItemId: "s-X", batchId: "b-X", notNow: true }, "m-3": { notSupplied: { reason: "other", note: "Given at" } } };

  it("is forgotten for what was prepared alone, and what was left for then is no longer", () => {
    expect(draftsAfter(typed, { lines: [{ orderItemId: "m-1" }] as Dispense["lines"] })).toEqual({
      "m-2": { quantity: "6", stockItemId: "s-X", batchId: "b-X", notNow: false },
      "m-3": { notSupplied: { reason: "other", note: "Given at" } },
    });
  });
});

describe("what is dealt with here", () => {
  const ended = { dispenses: new Set(["d-1"]), medicines: new Set(["m-1"]) };

  it("is off the list at once, whatever a read that failed, or was sent before, still has", () => {
    const list = { waiting: [{ orderId: "o-1" }], prepared: [{ id: "d-1" }, { id: "d-2" }], stockIn: null } as unknown as Worklist;
    expect(withoutEnded(list, ended)).toEqual({ ...list, prepared: [{ id: "d-2" }] });
    expect(withoutEnded(undefined, ended)).toBeUndefined();
  });

  it("is off the prescription at once, however many are left", () => {
    const of = prescription(medicine(), medicine({ orderItemId: "m-2" }));
    expect(stillToGive(of, ended).medicines.map(one => one.orderItemId)).toEqual(["m-2"]);
    expect(stillToGive(prescription(medicine()), ended).medicines).toEqual([]);
  });
});

describe("what was answered here since the list was read", () => {
  const waiting = (orderId: string, ...medicines: Partial<Medicine>[]) => ({ orderId, medicines: medicines.map(one => medicine(one)) });
  const list = (of: unknown[], ...prepared: string[]) => ({ waiting: of, prepared: prepared.map(id => ({ id })), stockIn: null }) as unknown as Worklist;
  const answer = (status: Dispense["status"], ...lines: { orderItemId: string; completes?: boolean }[]) => ({ id: "d-1", status, orderId: "o-1", lines: lines.map(line => ({ completes: true, ...line })) }) as unknown as Dispense;
  const preparedOf = (found: Worklist | undefined) => found?.prepared.map(dispense => dispense.id);
  const medicinesOf = (found: Worklist | undefined) => found?.waiting.map(one => [one.orderId, one.medicines.map(known => [known.orderItemId, known.prepared])]);
  const two = waiting("o-1", { orderItemId: "a", stockFlag: "low" }, { orderItemId: "b" });
  const other = waiting("o-2", { orderItemId: "c" });

  it("has what was prepared ready to hand over, and no longer to prepare, once", () => {
    const found = withAnswers(list([two, other]), [answer("prepared", { orderItemId: "a" })]);
    expect(preparedOf(found)).toEqual(["d-1"]);
    expect(medicinesOf(found)).toEqual([["o-1", [["a", true], ["b", false]]], ["o-2", [["c", false]]]]);
    expect(found?.waiting[0].medicines[0].stockFlag).toBeNull();
    // A read that has it already has it as it is.
    expect(preparedOf(withAnswers(list([two], "d-1"), [answer("prepared", { orderItemId: "a" })]))).toEqual(["d-1"]);
  });

  it("has what was cancelled to prepare again, and no longer to hand over", () => {
    const found = withAnswers(list([waiting("o-1", { orderItemId: "a", prepared: true }, { orderItemId: "b", prepared: true })], "d-1", "d-2"), [answer("cancelled", { orderItemId: "a" })]);
    expect([preparedOf(found), medicinesOf(found)]).toEqual([["d-2"], [["o-1", [["a", false], ["b", true]]]]]);
  });

  it("has the rest of what was handed over to prepare, and what it finished on no list", () => {
    const both = waiting("o-1", { orderItemId: "a", prepared: true }, { orderItemId: "b", prepared: true });
    const part = withAnswers(list([both, other], "d-1"), [answer("handed_over", { orderItemId: "a" }, { orderItemId: "b", completes: false })]);
    expect([preparedOf(part), medicinesOf(part)]).toEqual([[], [["o-1", [["b", false]]], ["o-2", [["c", false]]]]]);
    const all = withAnswers(list([both, other], "d-1"), [answer("handed_over", { orderItemId: "a" }, { orderItemId: "b" })]);
    expect(medicinesOf(all)).toEqual([["o-2", [["c", false]]]]);
  });

  it("takes each answer in turn", () => {
    const answers = [answer("prepared", { orderItemId: "a" }), answer("cancelled", { orderItemId: "a" })];
    expect([preparedOf(withAnswers(list([two]), answers)), medicinesOf(withAnswers(list([two]), answers))]).toEqual([[], [["o-1", [["a", false], ["b", false]]]]]);
  });

  it("changes nothing of a list with none, or not read yet", () => {
    const known = list([two], "d-2");
    expect(withAnswers(known, [])).toEqual(known);
    expect(withAnswers(undefined, [answer("prepared", { orderItemId: "a" })])).toBeUndefined();
  });

  it("keeps an answer only until the list is read again", () => {
    const first = { answer: answer("prepared", { orderItemId: "a" }), since: 100 };
    const second = { answer: answer("cancelled", { orderItemId: "a" }), since: 200 };
    expect(answersSince([first, second], 200)).toEqual([second.answer]);
    expect(answersSince([first], 101)).toEqual([]);
  });
});

describe("the batch that expires first", () => {
  const batch = (batchNumber: string, onHand: number) => ({ batchId: `b-${batchNumber}`, batchNumber, expiresOn: "2027-08-31", onHand });
  const of = (...batches: ReturnType<typeof batch>[]) => product("A", batches.reduce((sum, one) => sum + one.onHand, 0), { batches });

  it("says when it does not hold what is to be given: the rest comes from the next", () => {
    expect(spansBatches(of(batch("ONE", 6), batch("TWO", 90)), draft(), "24")).toBe(true);
    expect(spansBatches(of(batch("ONE", 24), batch("TWO", 90)), draft(), "24")).toBe(false);
  });

  it("says nothing of a batch chosen, of the only one, or of a quantity not yet one", () => {
    expect(spansBatches(of(batch("ONE", 6), batch("TWO", 90)), draft({ batchId: "b-TWO" }), "24")).toBe(false);
    expect(spansBatches(of(batch("ONE", 6)), draft(), "24")).toBe(false);
    expect(spansBatches(of(batch("ONE", 6), batch("TWO", 90)), draft(), "")).toBe(false);
    expect(spansBatches(of(), draft(), "24")).toBe(false);
  });
});

describe("how many to give", () => {
  it("is what is still owed, no more than is on the shelf or in the batch chosen", () => {
    expect(quantityShown(medicine({ given: 10 }), product("A"), draft())).toBe("14");
    expect(quantityShown(medicine(), product("A", 8), draft())).toBe("8");
    const two = product("A", 100, { batches: [{ batchId: "b-1", batchNumber: "ONE", expiresOn: "2027-01-31", onHand: 6 }, { batchId: "b-2", batchNumber: "TWO", expiresOn: "2027-08-31", onHand: 94 }] });
    expect(quantityShown(medicine(), two, draft({ batchId: "b-1" }))).toBe("6");
    expect(quantityShown(medicine(), two, draft({ batchId: "b-2" }))).toBe("24");
  });

  it("is whole, as the API rounds it up, and what was typed once it was", () => {
    expect(owedOf(medicine({ quantity: 7.5, given: 2 }))).toBe(6);
    expect(quantityShown(medicine(), product("A"), draft({ quantity: "" }))).toBe("");
    expect(quantityShown(medicine(), product("A"), draft({ quantity: "6" }))).toBe("6");
  });

  it("is asked for when it is counted in another unit, or some went out in another", () => {
    expect(quantityShown(medicine({ doseUnit: "mL" }), product("A", 9, { baseUnit: "bottle" }), draft())).toBe("");
    expect(quantityShown(medicine({ givenOtherUnits: true }), product("A"), draft())).toBe("");
    expect(quantityShown(medicine({ doseUnit: "Tablet" }), product("A"), draft())).toBe("24");
  });
});

describe("what a press prepares", () => {
  const one = prescription(medicine());

  it("is each medicine with a product, its quantity and, when one was chosen, its batch", () => {
    const of = toPrepare(one, {});
    expect(of).toEqual({ lines: [{ orderItemId: "m-1", stockItemId: "s-A", quantity: 24 }], said: [{ medicine: medicine().description, product: "A", quantity: "24 tablets" }], problems: {}, ready: true });
    expect(toPrepare(one, { "m-1": draft({ batchId: "b-A", quantity: "5" }) }).lines).toEqual([{ orderItemId: "m-1", stockItemId: "s-A", batches: [{ batchId: "b-A", quantity: 5 }] }]);
  });

  it("leaves out what cannot be given now: prepared, for a pharmacist, not stocked, or put aside", () => {
    const of = toPrepare(prescription(
      medicine({ orderItemId: "p", prepared: true }),
      medicine({ orderItemId: "c", needsPharmacist: true }),
      medicine({ orderItemId: "n", products: [] }),
      medicine({ orderItemId: "a" }),
    ), { a: draft({ notNow: true, quantity: "two" }) });
    expect(of).toEqual({ lines: [], said: [], problems: {}, ready: false });
  });

  it("asks about a medicine with several products and none chosen: it is given from one, or left for now, never forgotten", () => {
    const several = prescription(medicine(), medicine({ orderItemId: "m-2", products: [product("X"), product("Y")] }));
    const of = toPrepare(several, {});
    expect([of.lines, of.ready, of.problems]).toEqual([[], false, { "m-2": { product: "Choose what to give it from, or Not now." } }]);
    expect(toPrepare(several, { "m-2": draft({ stockItemId: "s-X" }) }).lines.map(line => line.stockItemId)).toEqual(["s-A", "s-X"]);
    expect(toPrepare(several, { "m-2": draft({ notNow: true }) }).lines.map(line => line.stockItemId)).toEqual(["s-A"]);
    // Alone on its prescription, it cannot be left for now.
    expect(toPrepare(prescription(medicine({ products: [product("X"), product("Y")] })), {}).problems).toEqual({ "m-1": { product: "Choose what to give it from." } });
  });

  it("asks again about one whose product is no longer listed, rather than leave it out", () => {
    expect(toPrepare(prescription(medicine(), medicine({ orderItemId: "m-2" })), { "m-2": draft({ stockItemId: "s-gone" }) }).problems).toEqual({ "m-2": { product: expect.any(String) } });
  });

  it("leaves out, without asking, one with nothing on the shelf that can be given", () => {
    const of = toPrepare(prescription(medicine(), medicine({ orderItemId: "m-2", products: [product("X", 0), product("Y", 5, { unitPriceCents: null })] })), {});
    expect([of.lines.length, of.problems]).toEqual([1, {}]);
  });

  it("asks again for a quantity that is not a whole number, is none, or is more than is owed, and sends nothing", () => {
    for (const typed of ["", "0", "-3", "2.5", "1,000", "two", "1e3", "١٢", "9999999", "25", "100001", "1".repeat(30)]) {
      const of = toPrepare(one, { "m-1": draft({ quantity: typed }) });
      expect([typed, of.lines, of.ready, typeof of.problems["m-1"]?.quantity]).toEqual([typed, [], false, "string"]);
    }
    expect(toPrepare(one, { "m-1": draft({ quantity: " 24 " }) }).lines).toEqual([{ orderItemId: "m-1", stockItemId: "s-A", quantity: 24 }]);
  });

  it("sends none of them while one is to be put right", () => {
    const of = toPrepare(prescription(medicine(), medicine({ orderItemId: "m-2" })), { "m-2": draft({ quantity: "0" }) });
    expect([of.lines, of.ready, Object.keys(of.problems)]).toEqual([[], false, ["m-2"]]);
  });

  it("asks whether it finishes the medicine when that cannot be worked out, and how many, however many are owed", () => {
    const bottle = prescription(medicine({ doseUnit: "mL", quantity: 75, products: [product("A", 9, { baseUnit: "bottle" })] }));
    expect(toPrepare(bottle, {}).problems["m-1"]).toEqual({ quantity: expect.any(String), finishes: expect.any(String) });
    expect(toPrepare(bottle, { "m-1": draft({ quantity: "1" }) }).problems["m-1"]).toEqual({ finishes: expect.any(String) });
    expect(toPrepare(bottle, { "m-1": draft({ quantity: "1", finishes: false }) })).toMatchObject({ lines: [{ orderItemId: "m-1", stockItemId: "s-A", quantity: 1, complete: false }], said: [{ quantity: "1 bottle" }], ready: true });
    expect(toPrepare(bottle, { "m-1": draft({ quantity: "200", finishes: true }) }).lines).toMatchObject([{ quantity: 200, complete: true }]);
    // No more than the API takes on one line.
    expect(toPrepare(bottle, { "m-1": draft({ quantity: "100000", finishes: true }) }).ready).toBe(true);
    expect(toPrepare(bottle, { "m-1": draft({ quantity: "100001", finishes: true }) }).problems["m-1"]).toEqual({ quantity: expect.any(String) });
    // Where it can, it is not asked, and nothing left over from another product is sent.
    expect(toPrepare(one, { "m-1": draft({ finishes: false }) }).lines).toEqual([{ orderItemId: "m-1", stockItemId: "s-A", quantity: 24 }]);
  });

  it("leaves out a medicine while it is being said why it is not supplied", () => {
    const of = toPrepare(prescription(medicine(), medicine({ orderItemId: "m-2" })), { "m-2": draft({ notSupplied: { reason: null, note: "" } }) });
    expect(of.lines.map(line => line.orderItemId)).toEqual(["m-1"]);
    // Turned back from, it is given again.
    expect(toPrepare(one, { "m-1": draft({ notSupplied: null }) }).lines).toHaveLength(1);
  });

  it("points early only at what was typed, never at what is not filled in yet", () => {
    const wrong = { quantity: "no", finishes: "say" };
    expect(shownEarly(wrong, draft({ quantity: "2.5" }))).toEqual({ quantity: "no" });
    expect(shownEarly(wrong, draft({ quantity: " " }))).toEqual({});
    expect(shownEarly(wrong, draft())).toEqual({});
    expect(shownEarly(undefined, draft({ quantity: "2" }))).toEqual({});
    // A batch that is gone was chosen: that it is gone is said at once.
    expect(shownEarly({ batch: "gone", finishes: "say" }, draft())).toEqual({ batch: "gone" });
    expect(shownEarly({ batch: "gone", quantity: "no" }, draft({ quantity: "2.5" }))).toEqual({ batch: "gone", quantity: "no" });
  });

  it("asks again about a batch the product no longer has, or of another: what was not chosen is never taken for it", () => {
    const gone = toPrepare(one, { "m-1": draft({ batchId: "b-gone", quantity: "5" }) });
    expect([gone.lines, gone.ready, gone.problems]).toEqual([[], false, { "m-1": { batch: "That batch is no longer on the shelf. Choose again." } }]);
    // Chosen again: another, or those that expire first.
    expect(toPrepare(one, { "m-1": draft({ batchId: "b-A", quantity: "5" }) }).ready).toBe(true);
    expect(toPrepare(one, { "m-1": draft({ batchId: null, quantity: "5" }) }).lines).toEqual([{ orderItemId: "m-1", stockItemId: "s-A", quantity: 5 }]);
    expect(toPrepare(one, { "m-1": draft({ batchId: "b-gone", notNow: true }) }).problems).toEqual({});
  });

  it("gives no quantity by itself from a batch that is gone", () => {
    expect(quantityShown(medicine(), product("A"), draft({ batchId: "b-gone" }))).toBe("24");
    expect(batchGone(product("A"), draft({ batchId: "b-gone" }))).toBe(true);
    expect([batchGone(product("A"), draft()), batchGone(product("A"), draft({ batchId: null })), batchGone(product("A"), draft({ batchId: "b-A" }))]).toEqual([false, false, false]);
  });
});

describe("a medicine not supplied", () => {
  it("needs a reason, and a note with another reason alone", () => {
    expect(notSuppliedBody({ reason: null, note: "" })).toEqual({ ok: false, problems: { reason: expect.any(String) } });
    expect(notSuppliedBody({ reason: "out_of_stock", note: "left from before" })).toEqual({ ok: true, body: { reason: "out_of_stock" } });
    expect(notSuppliedBody({ reason: "other", note: "  " })).toEqual({ ok: false, problems: { note: expect.any(String) } });
    expect(notSuppliedBody({ reason: "other", note: " ab " })).toEqual({ ok: false, problems: { note: expect.any(String) } });
    expect(notSuppliedBody({ reason: "other", note: "x".repeat(201) })).toEqual({ ok: false, problems: { note: expect.any(String) } });
    expect(notSuppliedBody({ reason: "other", note: " Given at the ward " })).toEqual({ ok: true, body: { reason: "other", note: "Given at the ward" } });
  });
});

describe("a reason typed", () => {
  it("is 3 to 200 characters, without the spaces around it", () => {
    expect([reasonTyped("  ab "), reasonTyped(" abc "), reasonTyped("x".repeat(200)), reasonTyped("x".repeat(201))]).toEqual([null, "abc", "x".repeat(200), null]);
  });
});

describe("the pharmacy's list", () => {
  const waiting = (...medicines: Partial<Medicine>[]) => ({ orderId: "o-1", medicines: medicines.map(one => medicine(one)) }) as unknown as Waiting;

  it("is to fill while a medicine of it is not prepared, whoever is to hand over the rest", () => {
    expect([toFill(waiting({})), toFill(waiting({ prepared: true })), toFill(waiting({ prepared: true }, {}))]).toEqual([true, false, true]);
  });

  it("goes on to the prescription that has waited longest with something to prepare", () => {
    const list = (...waitings: Waiting[]) => ({ waiting: waitings, prepared: [] }) as unknown as Worklist;
    const first = waiting({});
    expect(nextToFill(list(waiting({ prepared: true }), first, waiting({})))).toBe(first);
    expect(nextToFill(list(waiting({ prepared: true })))).toBeNull();
    expect(nextToFill(undefined)).toBeNull();
    // Not the one just finished, which a list read before may still have.
    const second = { ...waiting({}), orderId: "o-2" };
    expect(nextToFill(list(first, second), "o-1")).toBe(second);
    expect(nextToFill(list(first), "o-1")).toBeNull();
  });

  it("counts what is out of stock and running low", () => {
    expect(flagged(waiting({ stockFlag: "out" }, { stockFlag: "low" }, { stockFlag: "low" }, {}))).toEqual({ out: 1, low: 2 });
  });
});

describe("a batch, in words", () => {
  it("says its number and when it expires, each when there is one", () => {
    expect(batchLine({ batchNumber: "AL-2291", expiresOn: "2027-08-31" })).toBe("AL-2291 · expires 31 August 2027");
    expect(batchLine({ batchNumber: null, expiresOn: "2027-08-31" })).toBe("expires 31 August 2027");
    expect(batchLine({ batchNumber: "AL-2291", expiresOn: null })).toBe("AL-2291");
    expect(batchLine({ batchNumber: null, expiresOn: null })).toBe("No batch number");
  });
});

describe("a refusal", () => {
  const refused = (fields: Record<string, unknown>, message = "Line 2: The store does not hold that much of it in date") => new ApiError({ kind: "refused", code: "not_enough_stock", message, fields }, 409);
  const lines = [{ orderItemId: "m-1" }, { orderItemId: "m-2" }];

  it("is about the medicine of the line it names, and says no line number, which nobody sees", () => {
    expect(refusedAt(refused({ line: 2 }), lines)).toEqual({ orderItemId: "m-2", text: "The store does not hold that much of it in date" });
  });

  it("names a medicine for a controlled one too, which the API answers as not allowed", () => {
    const error = new ApiError({ kind: "not_allowed", code: "controlled_dispenser", message: "Line 1: A controlled drug is dispensed by a pharmacist with a pharmacy licence" }, 403);
    expect(refusedAt(error, lines)).toEqual({ orderItemId: "m-1", text: "A controlled drug is dispensed by a pharmacist with a pharmacy licence" });
  });

  it("is about none when it names no line, or one that was not sent", () => {
    expect(refusedAt(refused({}, "This visit is closed"), lines)).toBeNull();
    expect(refusedAt(refused({ line: 9 }), lines)).toBeNull();
    expect(refusedAt(new TypeError("offline"), lines)).toBeNull();
  });

  it("otherwise says what the API did, without the line it begins with", () => {
    expect(pharmacyRefusal(refused({ line: 2 }))).toBe("The store does not hold that much of it in date");
    expect(pharmacyRefusal(refused({}, "This visit is closed"))).toBe("This visit is closed");
    expect(pharmacyRefusal(new TypeError("x"))).toBe("No connection. Check the network and try again.");
  });
});

describe("a witness to a hand-over", () => {
  const lines = (...orderItemIds: string[]) => ({ lines: orderItemIds.map(orderItemId => ({ orderItemId })) }) as unknown as Dispense;
  const morphine = medicine({ orderItemId: "m-2", controlled: true, controlledSchedule: "I" });

  it("is needed when a medicine handed over is a controlled drug", () => {
    expect(needsWitness(lines("m-1", "m-2"), prescription(medicine(), morphine))).toBe(true);
    expect(needsWitness(lines("m-2"), prescription(morphine))).toBe(true);
  });

  it("is not needed for medicines that are not, nor for a controlled one not handed over now", () => {
    expect(needsWitness(lines("m-1"), prescription(medicine(), morphine))).toBe(false);
    expect(needsWitness(lines("m-1"), prescription(medicine()))).toBe(false);
  });

  it("is not known before the prescription is read: the API's refusal asks for one then", () => {
    expect(needsWitness(lines("m-2"), undefined)).toBe(false);
    const refusal = (code: string) => new ApiError({ kind: "refused", code, message: "A controlled drug is witnessed: choose who saw it", fields: {} }, 409);
    expect(witnessRefused(refusal("witness_needed"))).toBe(true);
    expect(witnessRefused(refusal("witness_not_found"))).toBe(false);
    expect(witnessRefused(new TypeError("x"))).toBe(false);
  });
});
