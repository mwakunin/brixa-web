/**
 * New prices (board 22), apart from the screens that show them: what is
 * typed, what is sent, and which requests and items the desk lists. A price
 * changes only once someone else approves it, from the day asked for; until
 * then every desk charges today's. The API refuses: a day already past, a
 * retired item, the same person approving their own.
 */
import type { paths } from "@/lib/api/schema";
import type { PriceChange } from "@/lib/approvals";
import type { Drug } from "@/lib/consultation";
import type { MembershipRole } from "@/lib/facility";
import type { ReasonPick, ReasonProblem } from "@/lib/reasons";

import { ApiError, failureText } from "@/lib/api/refusal";
import { addDays, printedDateThisYear } from "@/lib/dates";
import { SHEETS, startDay } from "@/lib/load-sheets";
import { centsFromAmount } from "@/lib/money";
import { NO_REASON, reasonLine, reasonProblem } from "@/lib/reasons";
import { asTyped } from "@/lib/typed-number";
import { en } from "@/strings/en";

/** An item of the catalogue, with today's cash price and the next one approved (`GET /billable-items`). */
export type PricedItem = paths["/billable-items"]["get"]["responses"][200]["content"]["application/json"]["items"][number];
export type ItemKind = PricedItem["category"];
export type { PriceChange };
export type PricesBody = NonNullable<paths["/price-changes"]["post"]["requestBody"]>["content"]["application/json"];
export type NewItemBody = NonNullable<paths["/billable-items"]["post"]["requestBody"]>["content"]["application/json"];

/** Who keeps the prices, and asks for new ones: the API's `PRICE_KEEPERS`, never someone standing in. */
export function mayKeepPrices(roles: readonly MembershipRole[]): boolean {
  return roles.some(role => role === "finance_manager" || role === "facility_admin");
}

/**
 * The kinds of item added here: those any desk can charge once priced, and
 * a consultation fee, charged once it is chosen for its clinic on Setup. A
 * lab test needs the lab's setup, and a medicine its stock item from the
 * item sheet.
 */
export const NEW_ITEM_KINDS = ["consultation", "procedure", "service", "other"] as const satisfies readonly ItemKind[];
export type NewItemKind = (typeof NEW_ITEM_KINDS)[number];

/** The most the API takes as one price: KES 10,000,000. */
const MOST_PRICE_CENTS = 1_000_000_000;

/** A price typed, in shillings with up to two decimals ("900", "2.50", "1,200"), as cents; nothing for anything else. */
export function priceCents(typed: string): number | null {
  const cents = centsFromAmount(typed);
  return cents !== null && cents <= MOST_PRICE_CENTS ? cents : null;
}

/** A price as it would be typed again: "900", "2.5". */
export function typedPrice(cents: number): string {
  return asTyped(cents / 100);
}

/** Why the prices change, in one press (board 22): sent as one line of words. */
export const REASONS = ["supplier", "sha", "yearly", "other"] as const;
export type PriceReason = (typeof REASONS)[number];

/** The longest reason the API takes, and the shortest. */
const REASON_LENGTH = { min: 3, max: 300 } as const;

/** The words that may be typed after the reason chosen: the line, less the longest choice and ": ". */
export const REASON_NOTE_MAX = REASON_LENGTH.max - Math.max(...REASONS.map(code => en.prices.reasons[code].length)) - 2;

/** One item of a request, as typed: its new price. */
export interface PriceLineDraft {
  itemId: string;
  typed: string;
}

/** An item not on the list yet, as typed. */
export interface NewItemDraft {
  name: string;
  code: string;
  kind: NewItemKind | null;
  /** What bills print in place of its name: "" prints the name. */
  printed: string;
}

export const EMPTY_NEW_ITEM: NewItemDraft = { name: "", code: "", kind: null, printed: "" };

/** A medicine not on the list yet, as typed. */
export interface NewMedicineDraft {
  find: string;
  /** What it is, chosen from the drug list. */
  drug: Drug | null;
  name: string;
  code: string;
  unit: string;
  pack: string;
}

export const EMPTY_NEW_MEDICINE: NewMedicineDraft = { find: "", drug: null, name: "", code: "", unit: "", pack: "" };

/** A request for new prices, as typed. */
export interface PricesDraft {
  lines: PriceLineDraft[];
  /** The day they start: `YYYY-MM-DD`, or as half typed. */
  from: string;
  why: ReasonPick<PriceReason>;
  /** An item being added, or null with its form put away. */
  newItem: NewItemDraft | null;
  /** A medicine being added, the same way. */
  newMedicine: NewMedicineDraft | null;
}

/** A new request, from tomorrow as drawn: someone else has today to approve it, which they cannot once its day has passed. */
export function emptyPrices(today: string): PricesDraft {
  return { lines: [], from: addDays(today, 1), why: NO_REASON, newItem: null, newMedicine: null };
}

/** The request with an item in it, or taken out when it was in. */
export function toggled(draft: PricesDraft, itemId: string): PricesDraft {
  return draft.lines.some(line => line.itemId === itemId)
    ? { ...draft, lines: draft.lines.filter(line => line.itemId !== itemId) }
    : { ...draft, lines: [...draft.lines, { itemId, typed: "" }] };
}

/**
 * A request rejected or withdrawn, asked for again: its prices added to
 * what is typed. An item typed already keeps what was typed.
 */
export function askedAgain(draft: PricesDraft, change: Pick<PriceChange, "lines">): PricesDraft {
  const typed = new Set(draft.lines.map(line => line.itemId));
  const added = change.lines.filter(line => !typed.has(line.billableItemId)).map(line => ({ itemId: line.billableItemId, typed: typedPrice(line.unitPriceCents) }));
  return { ...draft, lines: [...draft.lines, ...added] };
}

/** What must be put right before new prices are asked for: the request's own, and each line's by its item. */
export interface PricesProblems {
  nothing?: true;
  from?: true;
  why?: ReasonProblem | "short";
  lines: Record<string, true>;
}

export function hasProblems(problems: PricesProblems): boolean {
  return Boolean(problems.nothing || problems.from || problems.why) || Object.keys(problems.lines).length > 0;
}

/** The request as the API takes it, or what to put right first. */
export function pricesChecked(draft: PricesDraft, today: string): { problems: PricesProblems } | { body: PricesBody } {
  const problems: PricesProblems = { lines: {} };
  if (draft.lines.length === 0)
    problems.nothing = true;
  const lines = draft.lines.map((line) => {
    const cents = priceCents(line.typed);
    if (cents === null)
      problems.lines[line.itemId] = true;
    return { billableItemId: line.itemId, unitPriceCents: cents ?? 0 };
  });
  const from = startDay(draft.from, today);
  if (from === null)
    problems.from = true;
  const unsaid = reasonProblem(draft.why, "other");
  const reason = unsaid === null ? reasonLine({ ...draft.why, code: draft.why.code! }, "other", code => en.prices.reasons[code]) : "";
  if (unsaid !== null)
    problems.why = unsaid;
  else if (reason.length < REASON_LENGTH.min)
    problems.why = "short";
  return hasProblems(problems) ? { problems } : { body: { effectiveFrom: from!, reason, lines } };
}

/** What must be put right before an item is added. */
export interface NewItemProblems {
  name?: true;
  code?: true;
  kind?: true;
  printed?: true;
}

const ONE_LINE = /^[^\r\n]*$/;
const CODE = /^[A-Z0-9][A-Z0-9./-]{0,23}$/;

/** A name, as the API takes one: one line of 2 to 120. */
function nameTaken(typed: string): string | null {
  const name = typed.trim();
  return name.length >= 2 && name.length <= 120 && ONE_LINE.test(name) ? name : null;
}

/** What bills print as typed: null prints the item's own name, and undefined cannot be sent. */
export function printedTaken(typed: string): string | null | undefined {
  return typed.trim() === "" ? null : (nameTaken(typed) ?? undefined);
}

/** The item as the API takes it, or what to put right first. The code is sent as the API keeps it, in capitals. */
export function newItemChecked(draft: NewItemDraft): { problems: NewItemProblems } | { body: NewItemBody } {
  const problems: NewItemProblems = {};
  const name = nameTaken(draft.name);
  const code = draft.code.trim().toUpperCase();
  const printed = printedTaken(draft.printed);
  if (name === null)
    problems.name = true;
  if (!CODE.test(code))
    problems.code = true;
  if (draft.kind === null)
    problems.kind = true;
  if (printed === undefined)
    problems.printed = true;
  if (Object.keys(problems).length > 0)
    return { problems };
  return { body: { name: name!, code, category: draft.kind!, ...(printed ? { printedName: printed } : {}) } };
}

/** What must be put right before a medicine is added. */
export interface NewMedicineProblems {
  drug?: true;
  name?: true;
  code?: "shape" | { takenBy: string };
  unit?: true;
  pack?: true;
}

/** A medicine as it is sent: the item sheet with one row, and the code to find it by once added. */
export interface NewMedicineRow { code: string; csv: string }

/** The most of its unit the API takes in one pack. */
const MOST_IN_PACK = 1_000_000;

const quoted = (field: string) => `"${field.replaceAll("\"", "\"\"")}"`;

/**
 * The medicine as an item sheet of one row, with no price, or what to put
 * right first. A code on the list already is said here: the API would
 * take the row as the item it has, and leave the name typed out.
 */
export function newMedicineChecked(draft: NewMedicineDraft, items: readonly Pick<PricedItem, "code" | "name">[]): { problems: NewMedicineProblems } | { row: NewMedicineRow } {
  const problems: NewMedicineProblems = {};
  const name = nameTaken(draft.name);
  const code = draft.code.trim().toUpperCase();
  const unit = draft.unit.trim();
  const pack = draft.pack.replace(/[\s,]/g, "");
  const taken = items.find(item => item.code === code);
  if (draft.drug === null)
    problems.drug = true;
  if (name === null)
    problems.name = true;
  if (!CODE.test(code))
    problems.code = "shape";
  else if (taken)
    problems.code = { takenBy: taken.name };
  if (unit.length < 1 || unit.length > 20 || !ONE_LINE.test(unit))
    problems.unit = true;
  if (!/^\d+$/.test(pack) || Number(pack) < 1 || Number(pack) > MOST_IN_PACK)
    problems.pack = true;
  if (Object.keys(problems).length > 0)
    return { problems };
  const row = [code, name!, "drug", draft.drug!.code, unit, String(Number(pack)), ""];
  return { row: { code, csv: `${SHEETS.items.header.join(",")}\r\n${row.map(quoted).join(",")}\r\n` } };
}

/** Why a medicine was not added: what the API found wrong with its row, without the sheet's column names, else its message. */
export function medicineRefusal(error: unknown): string {
  const rows = error instanceof ApiError && error.refusal.kind === "refused" ? error.refusal.fields.rows as { problems: string[] }[] | undefined : undefined;
  const found = (rows ?? []).flatMap(row => row.problems).map(problem => problem.replace(/^[a-z_]+: /, ""));
  return found.length > 0 ? found.map(problem => `${problem.charAt(0).toUpperCase()}${problem.slice(1)}.`).join(" ") : failureText(error);
}

/** A price asked for an item already, waiting for approval. */
export interface AskedPrice {
  changeId: string;
  cents: number;
  from: string;
}

/**
 * The prices waiting for approval for each item, read from the requests the
 * API lists (its latest 100), soonest first. One approved from a later day
 * comes with the item itself (`nextCashPriceCents`).
 */
export function askedPrices(changes: readonly PriceChange[]): Map<string, AskedPrice[]> {
  const asked = new Map<string, AskedPrice[]>();
  for (const change of changes) {
    if (change.status !== "pending")
      continue;
    for (const line of change.lines) {
      const known = asked.get(line.billableItemId) ?? [];
      known.push({ changeId: change.id, cents: line.unitPriceCents, from: change.effectiveFrom });
      asked.set(line.billableItemId, known);
    }
  }
  for (const known of asked.values())
    known.sort((a, b) => a.from.localeCompare(b.from));
  return asked;
}

/**
 * Whether a read of the requests shows one approved that was not at the
 * last read, by whoever approved it: the price list then has a new price,
 * now or from a later day, to be read again. Not on the first read.
 */
export function approvedSince(before: readonly PriceChange[] | undefined, now: readonly PriceChange[]): boolean {
  if (before === undefined)
    return false;
  const approved = new Set(before.filter(change => change.status === "approved").map(change => change.id));
  return now.some(change => change.status === "approved" && !approved.has(change.id));
}

/** How many decided requests the desk shows: the latest few, as the rest are history. */
export const DECIDED_SHOWN = 3;

/** The requests waiting, oldest first, and the latest decided, newest first. */
export function requestsListed(changes: readonly PriceChange[]): { waiting: PriceChange[]; decided: PriceChange[] } {
  const decidedAt = (change: PriceChange) => change.decidedAt ?? change.requestedAt;
  return {
    waiting: changes.filter(change => change.status === "pending").sort((a, b) => a.requestedAt.localeCompare(b.requestedAt)),
    decided: changes.filter(change => change.status !== "pending").sort((a, b) => decidedAt(b).localeCompare(decidedAt(a))).slice(0, DECIDED_SHOWN),
  };
}

/** How many items the list shows at once: the rest are found by typing. */
export const ITEMS_SHOWN = 60;

/**
 * The items found for what is typed, by every word, in the name, the code
 * or what bills print, by name; a retired item is never offered, as no
 * price can be asked for it.
 */
export function itemsFound(items: readonly PricedItem[], typed: string): { shown: PricedItem[]; total: number } {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  const found = items
    .filter(item => item.isActive)
    .filter((item) => {
      const text = [item.name, item.code, item.printedName ?? ""].join(" ").toLowerCase();
      return words.every(word => text.includes(word));
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  return { shown: found.slice(0, ITEMS_SHOWN), total: found.length };
}

/** The day new prices start, as said at the desk: "today", "tomorrow", or the date. */
export function fromDay(date: string, today: string): string {
  if (date === today)
    return en.prices.today;
  if (date === addDays(today, 1))
    return en.prices.tomorrow;
  return printedDateThisYear(date, today);
}
