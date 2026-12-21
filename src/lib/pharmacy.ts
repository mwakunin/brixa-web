/**
 * The pharmacy's desk, apart from the screens that show it: what can be
 * given of each medicine, from what, how many, and what a press prepares.
 * The API works out the rest, and refuses: what is owed, the price, the
 * batches taken, and who may give it.
 */
import type { paths } from "@/lib/api/schema";

import { ApiError, failureText } from "@/lib/api/refusal";
import { businessDate, clockTime, dayWithin, printedDate } from "@/lib/dates";
import { mayBeThousands, tooManyDigits } from "@/lib/typed-number";
import { en } from "@/strings/en";

const words = en.pharmacy;

export type Worklist = paths["/pharmacy/worklist"]["get"]["responses"][200]["content"]["application/json"];
export type Waiting = Worklist["waiting"][number];
export type Dispense = Worklist["prepared"][number];
export type Prescription = paths["/pharmacy/prescriptions/{id}"]["get"]["responses"][200]["content"]["application/json"];
export type Medicine = Prescription["medicines"][number];
export type Product = Medicine["products"][number];
export type Batch = Product["batches"][number];
export type Quote = paths["/dispenses/quote"]["post"]["responses"][200]["content"]["application/json"];
export type PrepareBody = paths["/dispenses"]["post"]["requestBody"]["content"]["application/json"];
export type PrepareLine = PrepareBody["lines"][number];
export type NotSuppliedBody = paths["/order-items/{id}/not-supplied"]["post"]["requestBody"]["content"]["application/json"];
export type NotSuppliedReason = NotSuppliedBody["reason"];

/** The reasons a medicine is not supplied, in the order the screen offers them. */
export const NOT_SUPPLIED_REASONS = ["out_of_stock", "patient_declined", "buying_elsewhere", "other"] as const satisfies readonly NotSuppliedReason[];

/** What is chosen and typed for one medicine, kept while the pharmacy works on others. */
export interface MedicineDraft {
  /** The product chosen, which what is typed is of. Nothing chosen yet: the one that can be given, if there is just one. */
  stockItemId?: string;
  /** Whether it is left out, for now. What was chosen and typed stays. */
  notNow?: boolean;
  /** How many, as typed. Nothing typed yet: what is owed, where that is known. */
  quantity?: string;
  /** The batch chosen, instead of the one that expires first. */
  batchId?: string | null;
  /** Whether this finishes the medicine, when that cannot be worked out. */
  finishes?: boolean;
  /** Why it is not supplied, once that is being said. */
  notSupplied?: NotSuppliedDraft | null;
}

export interface NotSuppliedDraft { reason: NotSuppliedReason | null; note: string }

export type Drafts = Record<string, MedicineDraft>;

export const emptyMedicine: MedicineDraft = {};

// ---------------------------------------------------------------------------
// In words
// ---------------------------------------------------------------------------

/** A unit's name for more than one. A measure ("mL", "g") has no other. */
function plural(unit: string): string {
  if (/[^aeiou]y$/.test(unit))
    return `${unit.slice(0, -1)}ies`;
  return /(?:ch|sh|x)$/.test(unit) ? `${unit}es` : unit.endsWith("s") ? unit : `${unit}s`;
}

/** A unit as a sentence says it: a word in small letters, a measure as it is ("mL", "IU"). */
const isWord = (unit: string) => /^[a-z]{4,}$/i.test(unit);

export function unitName(unit: string, quantity = 1): string {
  if (!isWord(unit))
    return unit;
  return quantity === 1 ? unit.toLowerCase() : plural(unit.toLowerCase());
}

/** So many of a unit: "1 tablet", "24 tablets", "5 mL". */
export function unitsOf(quantity: number, unit: string): string {
  return `${quantity} ${unitName(unit, quantity)}`;
}

/** The quantity field's name: "Tablets to give", "Bottles to give", "mL to give". */
export function toGiveLabel(unit: string): string {
  const name = unitName(unit, 2);
  return words.toGive(isWord(unit) ? name.charAt(0).toUpperCase() + name.slice(1) : name);
}

/** How a medicine is taken: "4 tablets, twice a day, for 3 days." */
export function directions(medicine: Pick<Medicine, "doseAmount" | "doseUnit" | "route" | "frequency" | "durationDays">): string {
  const dose = [unitsOf(medicine.doseAmount, medicine.doseUnit), words.routes[medicine.route]].filter(Boolean).join(" ");
  return `${[dose, words.frequencies[medicine.frequency], medicine.durationDays === null ? null : words.forDays(medicine.durationDays)].filter(Boolean).join(", ")}.`;
}

/** How many to give in all, and what is given already: "Give 14 tablets: 10 of 24 are given already." */
export function toGiveWords(medicine: Medicine): string {
  if (medicine.givenOtherUnits)
    return words.givenOtherUnits;
  const owed = unitsOf(owedOf(medicine), medicine.doseUnit);
  return medicine.given > 0 ? words.giveRest(owed, medicine.given, medicine.quantity) : words.give(owed);
}

/** A batch's number and when it expires, each when there is one. */
export function batchLine(batch: Pick<Batch, "batchNumber" | "expiresOn">): string {
  const parts = [batch.batchNumber, batch.expiresOn && words.batchExpires(printedDate(batch.expiresOn))].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : words.noBatchNumber;
}

/** When something was done, at the end of a sentence: "at 11:02", "yesterday at 16:40". */
export function whenWords(at: string, today: string): string {
  const moment = new Date(at);
  const day = businessDate(moment);
  return day === today ? words.at(clockTime(moment)) : words.dayAt(dayWithin(day, today), clockTime(moment));
}

/** Several things in a sentence: "A", "A and B", "A, B and C". */
function joined(parts: string[]): string {
  const last = parts.at(-1) ?? "";
  return parts.length < 2 ? last : words.and(parts.slice(0, -1).join(", "), last);
}

/** What was handed over, and when: "24 tablets of Coartem 20/120 tablets, at 11:20." */
export function handedOverWords(dispense: Pick<Dispense, "lines" | "handedOver">, now: Date): string {
  const given = dispense.lines.map(line => words.sentLine(unitsOf(line.quantity, line.baseUnit), line.name));
  return words.handedOverLines(joined(given), clockTime(dispense.handedOver ? new Date(dispense.handedOver.at) : now));
}

/** The medicines a hand-over did not finish: they stay on the list. Nothing when it finished each. */
export function restWords(dispense: Pick<Dispense, "lines">): string | null {
  const rest = dispense.lines.filter(line => !line.completes).map(line => line.description);
  return rest.length > 0 ? words.restStays(joined(rest)) : null;
}

// ---------------------------------------------------------------------------
// What can be given
// ---------------------------------------------------------------------------

/**
 * Where a medicine stands for whoever prepares: already prepared, a
 * pharmacist's to prepare, not stocked here, or theirs to give.
 */
export function givable(medicine: Pick<Medicine, "prepared" | "needsPharmacist" | "products">): "prepared" | "pharmacist" | "not_stocked" | "give" {
  if (medicine.prepared)
    return "prepared";
  if (medicine.needsPharmacist)
    return "pharmacist";
  return medicine.products.length === 0 ? "not_stocked" : "give";
}

/** Whether there is some of a product to give, at a price. */
export const canGive = (product: Product) => product.onHand > 0 && product.unitPriceCents !== null;

/** A medicine's products as they are offered: those that can be given first, then those with no price yet, then those with none left. */
export function productsShown(products: readonly Product[]): Product[] {
  const rank = (product: Product) => (canGive(product) ? 0 : product.onHand > 0 ? 1 : 2);
  return [...products].sort((a, b) => rank(a) - rank(b));
}

/** The product what is typed is of: the one chosen, else the only one that can be given. */
function productTyped(medicine: Pick<Medicine, "products">, draft: MedicineDraft): Product | null {
  if (draft.stockItemId !== undefined)
    return medicine.products.find(product => product.stockItemId === draft.stockItemId) ?? null;
  const possible = medicine.products.filter(canGive);
  return possible.length === 1 ? possible[0] : null;
}

/** The product to give. Null when the medicine is left out for now, or none is chosen yet. */
export function productChosen(medicine: Pick<Medicine, "products">, draft: MedicineDraft): Product | null {
  return draft.notNow ? null : productTyped(medicine, draft);
}

/** What choosing a product changes. Another is counted, and held, apart: nothing typed for the first is carried to it. */
export function choosing(medicine: Pick<Medicine, "products">, draft: MedicineDraft, product: Product): Partial<MedicineDraft> {
  const chosen = { stockItemId: product.stockItemId, notNow: false };
  return productTyped(medicine, draft)?.stockItemId === product.stockItemId ? chosen : { ...chosen, quantity: undefined, batchId: null, finishes: undefined };
}

/** The batch chosen of a product, while it still has it. */
export function batchOf(product: Product, draft: MedicineDraft): Batch | null {
  return product.batches.find(batch => batch.batchId === draft.batchId) ?? null;
}

/** Whether the batch chosen is one the product no longer has: what was not chosen is never taken for it, so it is asked about again. */
export function batchGone(product: Product, draft: MedicineDraft): boolean {
  return Boolean(draft.batchId) && batchOf(product, draft) === null;
}

/** Whether the batch that expires first, with none chosen, does not hold all of a quantity: the API takes the rest from the next to expire. */
export function spansBatches(product: Pick<Product, "batches">, draft: MedicineDraft, typed: string): boolean {
  const [first, next] = product.batches;
  const chosen = product.batches.some(batch => batch.batchId === draft.batchId);
  return !chosen && next !== undefined && (wholeNumber(typed) ?? 0) > first.onHand;
}

/** Whether a product is counted as the prescription is, so what is owed is known. Not once some went out in another unit. */
export function countedAlike(medicine: Medicine, product: Product): boolean {
  return product.baseUnit.toLowerCase() === medicine.doseUnit.toLowerCase() && !medicine.givenOtherUnits;
}

/** What is still to be given, in whole units, as the API counts it. */
export function owedOf(medicine: Pick<Medicine, "quantity" | "given">): number {
  return Math.ceil(medicine.quantity - medicine.given);
}

/** The quantity in the field: as typed, else what is owed and on hand. Empty where it cannot be worked out. */
export function quantityShown(medicine: Medicine, product: Product, draft: MedicineDraft): string {
  if (draft.quantity !== undefined)
    return draft.quantity;
  return countedAlike(medicine, product) ? String(Math.min(owedOf(medicine), batchOf(product, draft)?.onHand ?? product.onHand)) : "";
}

/** The most the API takes on one line. */
const MOST = 100_000;

/** A quantity as typed: a whole number from one to the most a line takes, or nothing, which is asked for again. */
function wholeNumber(typed: string): number | null {
  const text = typed.trim();
  if (!/^\d+$/.test(text) || mayBeThousands(text) || tooManyDigits(text))
    return null;
  const quantity = Number(text);
  return quantity > 0 && quantity <= MOST ? quantity : null;
}

// ---------------------------------------------------------------------------
// What a press prepares
// ---------------------------------------------------------------------------

export interface MedicineProblems { product?: string; quantity?: string; batch?: string; finishes?: string }

/** One medicine as it is sent to be prepared, in words: shown while there is no answer, whatever the form says since. */
export interface SaidLine { medicine: string; product: string; quantity: string }

export interface ToPrepare {
  lines: PrepareLine[];
  said: SaidLine[];
  problems: Record<string, MedicineProblems>;
  /** Whether there is something to send, with nothing to put right first. */
  ready: boolean;
}

/** Whether a prescription has more than one medicine that can be given, so each may be left for now. */
export function severalToGive(prescription: Pick<Prescription, "medicines">): boolean {
  return prescription.medicines.filter(medicine => givable(medicine) === "give" && medicine.products.some(canGive)).length > 1;
}

/** What preparing the prescription as it is filled in sends, or what must be put right first: then nothing is sent of it. */
export function toPrepare(prescription: Pick<Prescription, "medicines">, drafts: Drafts): ToPrepare {
  const lines: PrepareLine[] = [];
  const said: SaidLine[] = [];
  const problems: Record<string, MedicineProblems> = {};
  const several = severalToGive(prescription);
  for (const medicine of prescription.medicines) {
    const draft = drafts[medicine.orderItemId] ?? emptyMedicine;
    if (givable(medicine) !== "give" || draft.notSupplied || draft.notNow)
      continue;
    const product = productChosen(medicine, draft);
    if (!product) {
      // One that could be given is decided on, never left out because nobody noticed it.
      if (medicine.products.some(canGive))
        problems[medicine.orderItemId] = { product: several ? words.problems.productOrNot : words.problems.product };
      continue;
    }
    const alike = countedAlike(medicine, product);
    const quantity = wholeNumber(quantityShown(medicine, product, draft));
    const found: MedicineProblems = {};
    if (quantity === null)
      found.quantity = words.problems.quantity;
    else if (alike && quantity > owedOf(medicine))
      found.quantity = words.problems.more(unitsOf(owedOf(medicine), product.baseUnit));
    if (batchGone(product, draft))
      found.batch = words.problems.batch;
    if (!alike && draft.finishes === undefined)
      found.finishes = words.problems.finishes;
    if (quantity === null || Object.keys(found).length > 0) {
      problems[medicine.orderItemId] = found;
      continue;
    }
    const batch = batchOf(product, draft);
    lines.push({
      orderItemId: medicine.orderItemId,
      stockItemId: product.stockItemId,
      ...(batch ? { batches: [{ batchId: batch.batchId, quantity }] } : { quantity }),
      ...(alike ? {} : { complete: draft.finishes }),
    });
    said.push({ medicine: medicine.description, product: product.name, quantity: unitsOf(quantity, product.baseUnit) });
  }
  const ready = lines.length > 0 && Object.keys(problems).length === 0;
  return ready ? { lines, said, problems, ready } : { lines: [], said: [], problems, ready };
}

/** What is typed of a prescription once some of it is prepared: the rest stays, and what was left for then is left no longer. */
export function draftsAfter(drafts: Drafts, dispense: Pick<Dispense, "lines">): Drafts {
  const prepared = new Set(dispense.lines.map(line => line.orderItemId));
  return Object.fromEntries(Object.entries(drafts)
    .filter(([orderItemId]) => !prepared.has(orderItemId))
    .map(([orderItemId, draft]) => [orderItemId, draft.notNow ? { ...draft, notNow: false } : draft]));
}

/** The problems worth showing before the press: with what was typed or chosen, not with what nobody has filled in yet. */
export function shownEarly(problems: MedicineProblems | undefined, draft: MedicineDraft): MedicineProblems {
  return {
    ...(problems?.quantity && draft.quantity?.trim() ? { quantity: problems.quantity } : {}),
    ...(problems?.batch ? { batch: problems.batch } : {}),
  };
}

export type NotSupplied = { ok: true; body: NotSuppliedBody } | { ok: false; problems: { reason?: string; note?: string } };

/** What saying a medicine is not supplied sends, or what must be put right first. */
export function notSuppliedBody(draft: NotSuppliedDraft): NotSupplied {
  if (draft.reason === null)
    return { ok: false, problems: { reason: words.problems.reason } };
  if (draft.reason !== "other")
    return { ok: true, body: { reason: draft.reason } };
  const note = reasonTyped(draft.note);
  return note !== null ? { ok: true, body: { reason: "other", note } } : { ok: false, problems: { note: words.problems.note } };
}

/** A reason as the API takes one: 3 to 200 characters. Nothing for anything else, which is asked for again. */
export function reasonTyped(typed: string): string | null {
  const reason = typed.trim();
  return reason.length >= 3 && reason.length <= 200 ? reason : null;
}

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

/**
 * What was dealt with from here: preparations handed over or cancelled, and
 * medicines marked not supplied. None can be undone, so each is off what is
 * shown from its answer on, whatever a read that failed, or was sent before
 * it, still has.
 */
export interface Ended { dispenses: ReadonlySet<string>; medicines: ReadonlySet<string> }

export const nothingEnded: Ended = { dispenses: new Set(), medicines: new Set() };

/** The list, without what was handed over or cancelled from here. */
export function withoutEnded(list: Worklist | undefined, ended: Ended): Worklist | undefined {
  return list && { ...list, prepared: list.prepared.filter(dispense => !ended.dispenses.has(dispense.id)) };
}

/** What was answered here, and when the list had last been read then. */
export interface Answered { answer: Dispense; since: number }

/** The answers the list has not been read since: it is read again after each, and has them once that read is in. */
export function answersSince(answers: readonly Answered[], readAt: number): Dispense[] {
  return answers.filter(one => one.since === readAt).map(one => one.answer);
}

/** The list with one answer in it. */
function withAnswer(list: Worklist, answer: Dispense): Worklist {
  const lineOf = new Map(answer.lines.map(line => [line.orderItemId, line]));
  const rest = list.prepared.filter(dispense => dispense.id !== answer.id);
  return {
    ...list,
    prepared: answer.status === "prepared" ? [...rest, list.prepared.find(dispense => dispense.id === answer.id) ?? answer] : rest,
    waiting: list.waiting.map((waiting) => {
      if (waiting.orderId !== answer.orderId)
        return waiting;
      const medicines = waiting.medicines
        .filter(medicine => !(answer.status === "handed_over" && lineOf.get(medicine.orderItemId)?.completes))
        .map(medicine => (lineOf.has(medicine.orderItemId) ? { ...medicine, prepared: answer.status === "prepared", stockFlag: null } : medicine));
      return { ...waiting, medicines };
    }).filter(waiting => waiting.medicines.length > 0),
  };
}

/**
 * The list with what was answered here since it was read, in turn, so that
 * what was prepared, handed over or cancelled is where it now belongs, though
 * the read that would say so fails: whoever pressed it may be with another
 * patient by then, with no other way to it.
 */
export function withAnswers(list: Worklist | undefined, answers: readonly Dispense[]): Worklist | undefined {
  return list && answers.reduce(withAnswer, list);
}

/** A prescription, without what was marked not supplied from here. */
export function stillToGive<One extends Pick<Prescription, "medicines">>(prescription: One, ended: Ended): One {
  return { ...prescription, medicines: prescription.medicines.filter(medicine => !ended.medicines.has(medicine.orderItemId)) };
}

/** Whether a prescription has a medicine not yet prepared. One wholly prepared waits to be handed over, and is listed there. */
export function toFill(waiting: Pick<Waiting, "medicines">): boolean {
  return waiting.medicines.some(medicine => !medicine.prepared);
}

/** The prescription to prepare next: the one that has waited longest, as the list gives them, other than the one in front of the pharmacy. */
export function nextToFill(list: Worklist | undefined, orderId: string | null = null): Waiting | null {
  return list?.waiting.find(waiting => toFill(waiting) && waiting.orderId !== orderId) ?? null;
}

/** How many of a prescription's medicines the shelf is out of, or low on. */
export function flagged(waiting: Pick<Waiting, "medicines">): { out: number; low: number } {
  const count = (flag: "out" | "low") => waiting.medicines.filter(medicine => medicine.stockFlag === flag).length;
  return { out: count("out"), low: count("low") };
}

// ---------------------------------------------------------------------------
// What the API refuses
// ---------------------------------------------------------------------------

/**
 * Whether handing a dispense over needs a witness (gap 46, board 20): one of
 * its medicines is a controlled drug, as the prescription read says. The API
 * decides, and refuses one handed over without (`witness_needed`).
 */
export function needsWitness(dispense: Pick<Dispense, "lines">, prescription: Pick<Prescription, "medicines"> | undefined): boolean {
  return dispense.lines.some(line => prescription?.medicines.some(medicine => medicine.orderItemId === line.orderItemId && medicine.controlled) ?? false);
}

/** Whether a hand-over was refused for want of a witness: a drug made controlled since the prescription was read, or a read that failed. */
export function witnessRefused(error: unknown): boolean {
  return error instanceof ApiError && error.refusal.kind === "refused" && error.refusal.code === "witness_needed";
}

/** The line a refusal begins with: a place in what was sent, which nobody at the desk sees. */
const LINE = /^Line (\d+): /;

/** A refusal as the desk says it: the API's words, without the line they begin with. */
export function pharmacyRefusal(error: unknown): string {
  return failureText(error).replace(LINE, "");
}

/** The medicine a refusal is about, of those sent, and what it says. Null when it is about none of them. */
export function refusedAt(error: unknown, lines: readonly Pick<PrepareLine, "orderItemId">[]): { orderItemId: string; text: string } | null {
  if (!(error instanceof ApiError) || (error.refusal.kind !== "refused" && error.refusal.kind !== "not_allowed"))
    return null;
  const said = LINE.exec(failureText(error))?.[1];
  const line = error.refusal.kind === "refused" && typeof error.refusal.fields.line === "number" ? error.refusal.fields.line : Number(said);
  const about = lines[line - 1];
  return about ? { orderItemId: about.orderItemId, text: pharmacyRefusal(error) } : null;
}
