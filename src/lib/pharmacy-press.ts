/**
 * What the pharmacy's prescription panel may do at any moment, and what the
 * desk keeps of the work pressed, apart from what shows them
 * (`pharmacy-press.test.ts`).
 *
 * Three rules hold of a prescription:
 * - a write with no answer is sent again first, as it was sent: what it
 *   prepared or marked is shown from what was sent, as a read since may no
 *   longer list it;
 * - nothing is prepared before its price is known, for exactly what is on
 *   the form, so the patient hears it first. What the price is refused,
 *   preparing would be too;
 * - the API prices, counts and refuses. The panel adds nothing up.
 */
import { ApiError } from "@/lib/api/refusal";
import { canGive, type Drafts, givable, type NotSuppliedBody, pharmacyRefusal, type PrepareBody, type Prescription, type Quote, refusedAt, type SaidLine, toPrepare, type ToPrepare } from "@/lib/pharmacy";
import { en } from "@/strings/en";

const words = en.pharmacy;

// ---------------------------------------------------------------------------
// The work pressed at the desk
// ---------------------------------------------------------------------------

/**
 * The work pressed here, by key, kept within reach until what came of it was
 * seen: while its answer is missing, though the list may no longer have it;
 * and once refused with nobody looking, until it is looked at. Watched
 * meanwhile, as the action store forgets an ended action nothing watches.
 */
export type PressedWork<Work> = Record<string, { work: Work; refused: boolean }>;

/** A press begins on the work at this key. */
export function pressing<Work>(known: PressedWork<Work>, at: string, work: Work): PressedWork<Work> {
  return { ...known, [at]: { work, refused: false } };
}

const without = <Work>(known: PressedWork<Work>, at: string): PressedWork<Work> => Object.fromEntries(Object.entries(known).filter(([key]) => key !== at));

/** A press ended. `looking`: whether the work is what the desk shows, so what came of it is seen. */
export function pressEnded<Work>(known: PressedWork<Work>, at: string, outcome: "done" | "refused" | "no_answer", looking: boolean): PressedWork<Work> {
  const pressed = known[at];
  if (!pressed || outcome === "no_answer")
    return known;
  return outcome === "refused" && !looking ? { ...known, [at]: { ...pressed, refused: true } } : without(known, at);
}

/** The work is looked at: a refusal on it is seen. */
export function pressSeen<Work>(known: PressedWork<Work>, at: string): PressedWork<Work> {
  return known[at]?.refused ? without(known, at) : known;
}

// ---------------------------------------------------------------------------
// A prescription to prepare
// ---------------------------------------------------------------------------

/** A preparation as it is sent, with what it says in words. */
export interface PrepareSent { body: PrepareBody; said: SaidLine[] }

/** A medicine marked not supplied, as it is sent. */
export interface NotSuppliedSent { orderItemId: string; medicine: string; body: NotSuppliedBody }

/** The price last asked for: of what, whether it is being asked, and the answer. */
export interface PriceAsked { body: PrepareBody | null; asking: boolean; quote: Quote | undefined; error: unknown }

/** What was sent and has no answer, in words. */
export type Sent = { kind: "prepare"; said: SaidLine[] } | { kind: "not_supplied"; medicine: string; reason: string };

export interface FillWork {
  /** What the form as it is prepares, and what must be put right. */
  of: ToPrepare;
  /** What a press prepares, and the price is asked of: nothing until it can be sent. Not asked of while something waits (`sent`). */
  body: PrepareBody | null;
  sent: Sent | null;
  /** Whether the form is held, as sent. */
  held: boolean;
  /** The price of what is on the form now. */
  priced: Quote | null;
  /** Why the API will not prepare what is on the form now, and which medicine of it, if one. */
  priceRefused: { orderItemId: string | null; text: string } | null;
  /** Why the price of what is on the form now could not be asked. */
  priceFailed: unknown;
  /** What the main button does: none when nothing here can be prepared. */
  button: "again" | "none" | "problems" | "wait_for_price" | "stopped" | "prepare";
}

const same = (a: PrepareBody | null, b: PrepareBody | null) => JSON.stringify(a) === JSON.stringify(b);

/** Whether a failure is the API refusing what was asked, not failing to answer. */
const refusal = (error: unknown) => error instanceof ApiError && (error.refusal.kind === "refused" || error.refusal.kind === "not_allowed");

function sentOf(waiting: { prepare: PrepareSent | null; notSupplied: NotSuppliedSent | null }): Sent | null {
  if (waiting.prepare)
    return { kind: "prepare", said: waiting.prepare.said };
  if (!waiting.notSupplied)
    return null;
  const { medicine, body } = waiting.notSupplied;
  return { kind: "not_supplied", medicine, reason: body.note ?? words.reasons[body.reason] };
}

/** Where a prescription's panel stands: what it would prepare, its price, what waits, and what the main button does. */
export function fillWork({ prescription, drafts, waiting, price }: {
  /** As it was last read: nothing while it is being opened, or once nothing is left of it. */
  prescription: Prescription | null;
  drafts: Drafts;
  waiting: { prepare: PrepareSent | null; notSupplied: NotSuppliedSent | null };
  price: PriceAsked;
}): FillWork {
  const of = prescription ? toPrepare(prescription, drafts) : { lines: [], said: [], problems: {}, ready: false };
  const sent = sentOf(waiting);
  const body = prescription && of.ready ? { orderId: prescription.orderId, storeId: prescription.store.id, lines: of.lines } : null;
  const answered = body !== null && !price.asking && same(body, price.body);
  const priced = answered && price.error === null ? price.quote ?? null : null;
  const refused = answered && refusal(price.error);
  const possible = prescription?.medicines.some(medicine => givable(medicine) === "give" && medicine.products.some(canGive)) ?? false;
  const button = sent
    ? "again"
    : !possible
        ? "none"
        : body === null
          ? "problems"
          : priced
            ? "prepare"
            : answered && price.error !== null ? "stopped" : "wait_for_price";
  return {
    of,
    body,
    sent,
    held: sent !== null,
    priced,
    priceRefused: refused ? refusedAt(price.error, body.lines) ?? { orderItemId: null, text: pharmacyRefusal(price.error) } : null,
    priceFailed: answered && price.error !== null && !refused ? price.error : null,
    button,
  };
}
