import { describe, expect, it } from "vitest";

import type { PriceAsked } from "./pharmacy-press";
import type { Drafts, Medicine, Prescription, Quote } from "./pharmacy";

import { ApiError } from "./api/refusal";
import { fillWork, pressEnded, pressSeen, type PressedWork, pressing } from "./pharmacy-press";

const medicine = (orderItemId: string, over: Partial<Medicine> = {}) => ({
  orderItemId,
  description: `Medicine ${orderItemId}`,
  doseUnit: "tablet",
  quantity: 24,
  given: 0,
  givenOtherUnits: false,
  prepared: false,
  needsPharmacist: false,
  products: [{ stockItemId: `s-${orderItemId}`, code: "X", name: `Product ${orderItemId}`, baseUnit: "tablet", unitPriceCents: 250, onHand: 100, batches: [] }],
  ...over,
}) as unknown as Medicine;
const prescription = (...medicines: Medicine[]) => ({ orderId: "o-1", store: { id: "st-1", name: "Pharmacy" }, medicines }) as unknown as Prescription;
const one = prescription(medicine("a"));
const body = (quantity = 24) => ({ orderId: "o-1", storeId: "st-1", lines: [{ orderItemId: "a", stockItemId: "s-a", quantity }] });
const quote = { lines: [{ orderItemId: "a", amountCents: 60000 }], totalCents: 60000 } as unknown as Quote;
const none: PriceAsked = { body: null, asking: false, quote: undefined, error: null };
const nothing = { prepare: null, notSupplied: null };
const work = (price: Partial<PriceAsked> = {}, over: { prescription?: Prescription | null; drafts?: Drafts; waiting?: Parameters<typeof fillWork>[0]["waiting"] } = {}) =>
  fillWork({ prescription: one, drafts: {}, waiting: nothing, ...over, price: { ...none, ...price } });

describe("the price", () => {
  it("is asked for exactly what a press would prepare, from the pharmacy shown", () => {
    expect(work().body).toEqual(body());
    expect(work({}, { drafts: { a: { quantity: "6" } } }).body).toEqual(body(6));
  });

  it("is asked for nothing while something is to be put right, or all of it is left out", () => {
    expect(work({}, { drafts: { a: { quantity: "" } } }).body).toBeNull();
    expect(work({}, { drafts: { a: { notNow: true } } }).body).toBeNull();
    expect(work({}, { prescription: null }).body).toBeNull();
  });

  it("stays on the form while what it was asked of is sent", () => {
    expect(work({ body: body(), quote }, { waiting: { prepare: { body: body(), said: [] }, notSupplied: null } }).priced).toBe(quote);
  });

  it("is known only once it is of what is on the form now", () => {
    expect(work({ body: body(), quote }).priced).toBe(quote);
    expect(work({ body: body(6), quote }).priced).toBeNull();
    // Asked again, as after the shelf was read again: the last answer may no longer hold.
    expect(work({ body: body(), quote, asking: true }).priced).toBeNull();
  });
});

describe("the main button", () => {
  it("prepares once the price is known, and not before", () => {
    expect(work().button).toBe("wait_for_price");
    expect(work({ body: body(), asking: true }).button).toBe("wait_for_price");
    expect(work({ body: body(6), quote }).button).toBe("wait_for_price");
    expect(work({ body: body(), quote }).button).toBe("prepare");
  });

  it("waits when the price was refused, which preparing would be too, or could not be asked", () => {
    const refused = new ApiError({ kind: "refused", code: "not_enough_stock", message: "Line 1: Not enough", fields: { line: 1 } }, 409);
    expect(work({ body: body(), error: refused })).toMatchObject({ button: "stopped", priceRefused: { orderItemId: "a", text: "Not enough" }, priceFailed: null });
    const offline = new TypeError("offline");
    expect(work({ body: body(), error: offline })).toMatchObject({ button: "stopped", priceRefused: null, priceFailed: offline });
    // Asked again and not answered, the last answer is not shown as if it were today's.
    expect(work({ body: body(), quote, error: offline })).toMatchObject({ button: "stopped", priced: null });
    // Of another form: this one is still to be asked about.
    expect(work({ body: body(6), error: refused })).toMatchObject({ button: "wait_for_price", priceRefused: null, priceFailed: null });
    expect(work({ body: body(), error: offline, asking: true })).toMatchObject({ button: "wait_for_price", priceFailed: null });
  });

  it("says a price refused for the whole of it, though it names no medicine", () => {
    const closed = new ApiError({ kind: "refused", code: "visit_closed", message: "This visit is closed", fields: {} }, 409);
    expect(work({ body: body(), error: closed }).priceRefused).toEqual({ orderItemId: null, text: "This visit is closed" });
    const lapsed = new ApiError({ kind: "not_allowed", code: "licence_expired", message: "Your licence has lapsed" }, 403);
    expect(work({ body: body(), error: lapsed }).priceRefused).toEqual({ orderItemId: null, text: "Your licence has lapsed" });
  });

  it("points at what must be put right", () => {
    expect(work({}, { drafts: { a: { quantity: "two" } } }).button).toBe("problems");
    expect(work({}, { drafts: { a: { notNow: true } } }).button).toBe("problems");
  });

  it("is not there when nothing can be prepared, whoever looks", () => {
    expect(work({}, { prescription: prescription(medicine("a", { prepared: true })) }).button).toBe("none");
    expect(work({}, { prescription: prescription(medicine("a", { needsPharmacist: true })) }).button).toBe("none");
    expect(work({}, { prescription: prescription(medicine("a", { products: [] })) }).button).toBe("none");
    expect(work({}, { prescription: prescription(medicine("a", { products: [{ ...medicine("a").products[0], onHand: 0 }] })) }).button).toBe("none");
    expect(work({}, { prescription: null }).button).toBe("none");
  });

  it("is not there once every medicine was dealt with here, though the read that would say so failed", () => {
    expect(work({}, { prescription: prescription() }).button).toBe("none");
  });

  it("sends again what waits for its answer, as it was sent, whatever a read since says", () => {
    const said = [{ medicine: "Medicine a", product: "Product a", quantity: "24 tablets" }];
    const prepare = { body: body(), said };
    const gone = work({}, { prescription: null, waiting: { prepare, notSupplied: null } });
    expect([gone.button, gone.sent]).toEqual(["again", { kind: "prepare", said }]);
    const changed = work({ body: body(6), quote }, { drafts: { a: { quantity: "6" } }, waiting: { prepare, notSupplied: null } });
    expect([changed.button, changed.sent, changed.held]).toEqual(["again", { kind: "prepare", said }, true]);
  });

  it("sends again a medicine marked not supplied too, before anything is prepared", () => {
    const notSupplied = { orderItemId: "a", medicine: "Medicine a", body: { reason: "out_of_stock" as const } };
    const waits = work({ body: body(), quote }, { waiting: { prepare: null, notSupplied } });
    expect([waits.button, waits.sent, waits.held]).toEqual(["again", { kind: "not_supplied", medicine: "Medicine a", reason: "Out of stock" }, true]);
    const other = { ...notSupplied, body: { reason: "other" as const, note: "Given at the ward" } };
    expect(work({}, { waiting: { prepare: null, notSupplied: other } }).sent).toEqual({ kind: "not_supplied", medicine: "Medicine a", reason: "Given at the ward" });
  });
});

describe("the work pressed here", () => {
  const a = pressing<string>({}, "a", "work a");
  const refusedOf = (known: PressedWork<string>) => Object.values(known).filter(one => one.refused).map(one => one.work);

  it("stays within reach while its answer is missing, and no longer once it is done", () => {
    expect(a).toEqual({ a: { work: "work a", refused: false } });
    expect(pressEnded(a, "a", "no_answer", false)).toEqual(a);
    expect(pressEnded(a, "a", "no_answer", true)).toEqual(a);
    expect(pressEnded(a, "a", "done", false)).toEqual({});
    expect(pressEnded(a, "a", "done", true)).toEqual({});
  });

  it("stays when it was refused with nobody looking, until it is looked at", () => {
    const refused = pressEnded(a, "a", "refused", false);
    expect(refusedOf(refused)).toEqual(["work a"]);
    expect(pressSeen(refused, "b")).toEqual(refused);
    expect(pressSeen(refused, "a")).toEqual({});
    // Looked at as it was refused, it is seen already.
    expect(pressEnded(a, "a", "refused", true)).toEqual({});
  });

  it("is not seen by being looked at while its answer is missing", () => {
    expect(pressSeen(a, "a")).toEqual(a);
  });

  it("is pressed again as a new press, its refusal over", () => {
    expect(refusedOf(pressing(pressEnded(a, "a", "refused", false), "a", "work a"))).toEqual([]);
  });

  it("is each its own", () => {
    const two = pressing(a, "b", "work b");
    expect(Object.keys(two)).toEqual(["a", "b"]);
    expect(Object.keys(pressEnded(two, "a", "done", false))).toEqual(["b"]);
    expect(refusedOf(pressEnded(two, "b", "refused", false))).toEqual(["work b"]);
    // An answer to work that is no longer kept changes nothing.
    expect(pressEnded(two, "c", "refused", false)).toEqual(two);
  });
});
