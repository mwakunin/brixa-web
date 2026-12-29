/**
 * The pharmacy's stock (boards 15 and 16), apart from the screens that show
 * it: which store, finding an item, and a delivery as typed and as sent. The
 * API works out the rest, and refuses: what is on the shelf and its value,
 * what needs attention, and whether a delivery may be received.
 */
import type { paths } from "@/lib/api/schema";
import type { MembershipRole } from "@/lib/facility";

import { ApiError, failureText } from "@/lib/api/refusal";
import { daysFrom } from "@/lib/dates";
import { centsFromAmount } from "@/lib/money";
import { unitName } from "@/lib/pharmacy";
import { en } from "@/strings/en";

type Ok<Path extends keyof paths, Method extends "get" | "post"> = paths[Path][Method] extends { responses: { 200: { content: { "application/json": infer Body } } } } ? Body : never;
type Made<Path extends keyof paths> = paths[Path]["post"] extends { responses: { 201: { content: { "application/json": infer Body } } } } ? Body : never;

export type Store = Ok<"/stores", "get">["stores"][number];
export type StockItem = Ok<"/stores/{id}/stock", "get">["items"][number];
export type StockBatch = StockItem["batches"][number];
export type Alerts = Ok<"/stock-alerts", "get">;
export type ItemListed = Ok<"/stock-items", "get">["items"][number];
export type NoteListed = Ok<"/goods-received", "get">["notes"][number];
export type Note = Ok<"/goods-received/{id}", "get">;
export type Received = Made<"/goods-received">;
export type ReceiveBody = NonNullable<paths["/goods-received"]["post"]["requestBody"]>["content"]["application/json"];

/**
 * The store the pharmacy's stock is in: its active pharmacy, else its one
 * active store. The pilot has one store, the pharmacy (2026-12-03), so there
 * is nothing to choose; null when none is set up.
 */
export function pharmacyStore(stores: readonly Store[]): Store | null {
  const active = stores.filter(store => store.isActive);
  return active.find(store => store.kind === "pharmacy") ?? (active.length === 1 ? active[0] : null);
}

/** A store in the middle of a sentence: "the pharmacy", else its name. */
export function storeSaid(store: Pick<Store, "kind" | "name">): string {
  return store.kind === "pharmacy" ? en.deliveries.thePharmacy : store.name;
}

/** The items whose name or code holds every word typed, in the store's order. Nothing typed finds nothing. */
export function itemsFound<Item extends { name: string; code: string }>(items: readonly Item[], typed: string): Item[] {
  const words = typed.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0)
    return [];
  return items.filter((item) => {
    const said = `${item.name} ${item.code}`.toLowerCase();
    return words.every(word => said.includes(word));
  });
}

/** A whole number as typed: "0", "2", "1,000" or "1 000". Null for anything else: "1,5" may be meant as a decimal. */
function wholeTyped(typed: string): number | null {
  const text = typed.trim();
  return /^(?:\d+|\d{1,3}(?:[, ]\d{3})+)$/.test(text) ? Number(text.replace(/[, ]/g, "")) : null;
}

/** A reorder level as typed: a whole number of base units, zero for never. Null for anything else. */
export function levelTyped(typed: string): number | null {
  const level = wholeTyped(typed);
  return level !== null && level < 1_000_000_000 ? level : null;
}

/** A whole number above zero, as typed: "2", "1,000". Null for anything else. */
function countTyped(typed: string): number | null {
  const count = wholeTyped(typed);
  return count !== null && count > 0 && count <= 1_000_000_000 ? count : null;
}

/** Who receives a delivery, and reverses a line of one typed wrong: the API's `RECEIVERS`. */
export function mayReceive(roles: readonly MembershipRole[]): boolean {
  return roles.some(role => role === "pharmacist" || role === "pharm_tech" || role === "storekeeper");
}

/** Who sets a reorder level: the API's `STOCK_KEEPERS`. */
export function maySetLevels(roles: readonly MembershipRole[]): boolean {
  return roles.some(role => role === "pharmacist" || role === "storekeeper" || role === "facility_admin");
}

/** A drug from the catalogue, whose every batch is known by its number and expiry, as the API asks. */
export function isDrug(item: Pick<ItemListed, "drug"> | undefined): boolean {
  return (item?.drug ?? null) !== null;
}

/** A whole number with its thousands marked: "1,000". */
export function grouped(count: number): string {
  return count.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** So many of an item's unit: "1,000 tablets", "5 mL". */
export function unitsCounted(quantity: number, unit: string): string {
  return `${grouped(quantity)} ${unitName(unit, quantity)}`;
}

/** What a delivery line's total cost covers, by what is typed so far: "For all 5 packs: 500 tablets". */
export function costCovers(line: Pick<LineDraft, "quantity" | "inPacks">, item: Pick<ItemListed, "baseUnit" | "packSize"> | undefined): string {
  const said = en.deliveries.costCovers;
  const count = countTyped(line.quantity);
  if (!item || count === null)
    return said.nothingYet;
  if (!line.inPacks)
    return said.loose(unitsCounted(count, item.baseUnit));
  const units = unitsCounted(count * item.packSize, item.baseUnit);
  return count === 1 ? said.onePack(units) : said.packs(grouped(count), units);
}

/** The days before its expiry within which a batch is received with a warning: the API's (`EXPIRY_WARNING_DAYS`). */
const WARNING_DAYS = 90;

/**
 * The days a batch typed on a delivery has left, when the API will take it
 * with a warning, for the clerk to decide before receiving it. Null for a
 * batch with longer, or one already expired, which the API refuses.
 */
export function daysLeftIfSoon(expiresOn: string, today: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expiresOn))
    return null;
  const left = daysFrom(today, expiresOn);
  return left >= 0 && left < WARNING_DAYS ? left : null;
}

/** One line of a delivery, as typed. */
export interface LineDraft {
  /** Which line this is on the screen, kept as others are added or taken away. */
  key: string;
  stockItemId: string;
  batchNumber: string;
  expiresOn: string;
  /** How many, as typed: whole packs, or loose units of the item's base unit. */
  quantity: string;
  inPacks: boolean;
  /** The line's cost as the delivery note shows it, in shillings. */
  cost: string;
}

/** A delivery, as typed. */
export interface DeliveryDraft {
  supplier: string;
  reference: string;
  receivedOn: string;
  /** Who checked it against its note: a membership, or "" for none chosen. */
  checkedBy: string;
  lines: LineDraft[];
}

let lines = 0;

/** A new line, nothing chosen or typed: packs, as deliveries mostly come. */
export function emptyLine(): LineDraft {
  lines += 1;
  return { key: `line-${lines}`, stockItemId: "", batchNumber: "", expiresOn: "", quantity: "", inPacks: true, cost: "" };
}

/** A new delivery, received today, with one line to fill. */
export function emptyDelivery(today: string): DeliveryDraft {
  return { supplier: "", reference: "", receivedOn: today, checkedBy: "", lines: [emptyLine()] };
}

export type LineProblem = "item" | "batch" | "expiry" | "quantity" | "cost";
export type DeliveryProblem = "supplier" | "receivedOn" | "checkedBy";

/** What must be put right before a delivery is sent: each field's problem, the delivery's and each line's by its key. */
export interface DeliveryProblems {
  delivery: Partial<Record<DeliveryProblem, true>>;
  lines: Record<string, Partial<Record<LineProblem, true>>>;
}

/**
 * The delivery as sent (`POST /goods-received`), or what must be put right
 * first. A drug's line needs its batch and expiry, as the API asks; whether
 * an expiry is past, or too soon, is the API's to say.
 */
export function deliveryChecked(draft: DeliveryDraft, items: readonly ItemListed[], storeId: string, today: string): { body: ReceiveBody } | { problems: DeliveryProblems } {
  const problems: DeliveryProblems = { delivery: {}, lines: {} };
  const supplier = draft.supplier.trim();
  if (supplier === "")
    problems.delivery.supplier = true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.receivedOn) || draft.receivedOn > today)
    problems.delivery.receivedOn = true;
  if (draft.checkedBy === "")
    problems.delivery.checkedBy = true;
  const sent: ReceiveBody["lines"] = [];
  for (const line of draft.lines) {
    const found: Partial<Record<LineProblem, true>> = {};
    const item = items.find(one => one.id === line.stockItemId);
    if (!item)
      found.item = true;
    const batchNumber = line.batchNumber.trim();
    if (isDrug(item) && batchNumber === "")
      found.batch = true;
    if (isDrug(item) && line.expiresOn === "")
      found.expiry = true;
    const count = countTyped(line.quantity);
    if (count === null)
      found.quantity = true;
    const cents = centsFromAmount(line.cost);
    if (cents === null)
      found.cost = true;
    if (Object.keys(found).length > 0) {
      problems.lines[line.key] = found;
      continue;
    }
    sent.push({
      stockItemId: line.stockItemId,
      ...(batchNumber === "" ? {} : { batchNumber }),
      ...(line.expiresOn === "" ? {} : { expiresOn: line.expiresOn }),
      ...(line.inPacks ? { packs: count! } : { units: count! }),
      totalCostCents: cents!,
    });
  }
  if (Object.keys(problems.delivery).length > 0 || Object.keys(problems.lines).length > 0)
    return { problems };
  const reference = draft.reference.trim();
  return {
    body: {
      storeId,
      supplier,
      ...(reference === "" ? {} : { supplierReference: reference }),
      receivedOn: draft.receivedOn,
      checkedBy: draft.checkedBy,
      lines: sent,
    },
  };
}

/** The line a refusal begins with: a place in what was sent, which nobody at the desk sees. */
const LINE = /^Line (\d+): /;

/** A refusal as the desk says it: the API's words, without the line they begin with. */
export function storesRefusal(error: unknown): string {
  return failureText(error).replace(LINE, "");
}

/** The line of a delivery a refusal is about, by its key, and what it says. Null when it is about none of them. */
export function refusedLine(error: unknown, draft: Pick<DeliveryDraft, "lines">): { key: string; text: string } | null {
  if (!(error instanceof ApiError) || error.refusal.kind !== "refused")
    return null;
  const line = typeof error.refusal.fields.line === "number" ? error.refusal.fields.line : Number(LINE.exec(error.refusal.message)?.[1]);
  const about = draft.lines[line - 1];
  return about ? { key: about.key, text: storesRefusal(error) } : null;
}

/** The lines a received delivery warns of, each with the item and batch it names: one expiring soon. */
export function receivedWarnings(received: Pick<Received, "warnings" | "items">): { line: number; name: string; batchNumber: string | null; expiresOn: string }[] {
  return received.warnings.flatMap((warning) => {
    const item = received.items.find(one => one.line === warning.line);
    return item ? [{ line: warning.line, name: item.name, batchNumber: item.batchNumber, expiresOn: warning.expiresOn }] : [];
  });
}
