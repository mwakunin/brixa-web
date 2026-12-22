/**
 * Writing stock off, or putting it right (board 19), apart from the screens
 * that show it: a request as typed and as sent, and which requests the desk
 * lists. Nothing on the shelf moves until someone else approves, and the API
 * refuses: how much a batch holds, which has expired, who may ask.
 */
import type { paths } from "@/lib/api/schema";
import type { StockAdjustment, TakeListed } from "@/lib/counts";
import type { MembershipRole } from "@/lib/facility";
import type { StockBatch, StockItem } from "@/lib/stores";

import { ApiError } from "@/lib/api/refusal";
import { levelTyped, storesRefusal } from "@/lib/stores";

export type AskBody = NonNullable<paths["/stock-adjustments"]["post"]["requestBody"]>["content"]["application/json"];
export type WriteOffKind = AskBody["kind"];

/** What happened, in the board's order. */
export const KINDS = ["expired", "damaged", "lost", "found", "correction", "other"] as const satisfies readonly WriteOffKind[];

/** Which way a kind moves stock: off the shelf, back onto it, or either, said line by line. */
export function wayOf(kind: WriteOffKind): "off" | "on" | "either" {
  if (kind === "found")
    return "on";
  return kind === "correction" || kind === "other" ? "either" : "off";
}

/** Who asks for stock to be written off: the API's `TRANSFER_STAFF`. */
export function mayWriteOff(roles: readonly MembershipRole[]): boolean {
  return roles.some(role => role === "pharmacist" || role === "pharm_tech" || role === "storekeeper");
}

/** Who prints a disposal form: the API's `DOCUMENT_READERS`. */
export function mayPrintDisposal(roles: readonly MembershipRole[]): boolean {
  return roles.some(role => role === "pharmacist" || role === "storekeeper" || role === "facility_admin" || role === "finance_manager" || role === "auditor");
}

/** One batch of a request other than for expired stock, as typed. */
export interface LineDraft {
  /** Which line this is on the screen, kept as others are added or taken away. */
  key: string;
  stockItemId: string;
  batchId: string;
  quantity: string;
  /** Back onto the shelf, for the kinds that move stock either way. */
  onto: boolean;
}

/** A request, as typed. */
export interface WriteOffDraft {
  kind: WriteOffKind;
  /** How many to take off of each expired batch, once typed: all that nobody asked for yet, until then. */
  expired: Readonly<Record<string, string>>;
  lines: LineDraft[];
  note: string;
  /** Who saw a controlled drug taken off the shelf: a membership, or "" for none chosen. */
  witness: string;
}

let lines = 0;

export function emptyLine(): LineDraft {
  lines += 1;
  return { key: `write-off-${lines}`, stockItemId: "", batchId: "", quantity: "", onto: false };
}

/** A new request: for what has expired, which the desk lists by itself. */
export function emptyWriteOff(): WriteOffDraft {
  return { kind: "expired", expired: {}, lines: [emptyLine()], note: "", witness: "" };
}

/** How many of each batch wait to be taken off already, by batch: asked for, and not decided. */
export function askedOff(adjustments: readonly Pick<StockAdjustment, "status" | "lines">[]): Map<string, number> {
  const asked = new Map<string, number>();
  for (const { batchId, quantity } of adjustments.filter(one => one.status === "pending").flatMap(one => one.lines)) {
    if (quantity < 0)
      asked.set(batchId, (asked.get(batchId) ?? 0) - quantity);
  }
  return asked;
}

/** An expired batch still on the shelf, with how many are to be taken off. */
export interface ExpiredLine {
  item: Pick<StockItem, "stockItemId" | "name" | "code" | "baseUnit">;
  batch: StockBatch;
  /** Asked for already, and not decided. */
  asked: number;
  /** As typed, or what is offered: "" to leave it out. */
  quantity: string;
  /** A controlled drug, for a pharmacist to ask for: left out for anyone else. */
  barred: boolean;
}

/** Whoever asks, and what they may ask for: a controlled drug is a pharmacist's. */
export interface Asker { pharmacist: boolean; controlled: ReadonlySet<string> }

/** The expired batches on the shelf, each offered whole but for what is asked for already. */
export function expiredLines(stock: readonly StockItem[], asked: ReadonlyMap<string, number>, typed: WriteOffDraft["expired"], asker: Asker): ExpiredLine[] {
  return stock.flatMap(item => item.batches.filter(batch => batch.expired && batch.onHand > 0).map((batch) => {
    const barred = asker.controlled.has(item.stockItemId) && !asker.pharmacist;
    const already = asked.get(batch.batchId) ?? 0;
    const left = batch.onHand - already;
    return { item, batch, asked: already, barred, quantity: barred ? "" : (typed[batch.batchId] ?? (left > 0 ? String(left) : "")) };
  }));
}

/** Whether nothing is to be taken off of an expired batch: left empty, or nought. */
export function leftOut(line: Pick<ExpiredLine, "quantity">): boolean {
  return line.quantity.trim() === "" || levelTyped(line.quantity) === 0;
}

export type LineProblem = "item" | "batch" | "quantity" | "barred";

/** What must be put right before a request is sent: its own, and each line's by its key (an expired batch's by its id). */
export interface WriteOffProblems {
  /** Every expired batch is left out. */
  nothing?: true;
  note?: "say" | "short";
  witness?: true;
  lines: Record<string, LineProblem>;
}

/** Whether a controlled drug is to be taken off the shelf: someone else sees it. */
export function needsWitness(draft: WriteOffDraft, expired: readonly ExpiredLine[], controlled: ReadonlySet<string>): boolean {
  if (draft.kind === "expired")
    return expired.some(line => !leftOut(line) && controlled.has(line.item.stockItemId));
  const way = wayOf(draft.kind);
  return way !== "on" && draft.lines.some(line => controlled.has(line.stockItemId) && (way === "off" || !line.onto));
}

/**
 * The request as sent (`POST /stock-adjustments`), with each line's key in
 * the order sent, or what must be put right first. `witnessed` when the
 * witness is shown, so must be chosen.
 */
export function writeOffChecked(draft: WriteOffDraft, expired: readonly ExpiredLine[], storeId: string, asker: Asker, witnessed: boolean): { body: AskBody; keys: string[] } | { problems: WriteOffProblems } {
  const problems: WriteOffProblems = { lines: {} };
  const sent: { key: string; batchId: string; quantity: number }[] = [];
  if (draft.kind === "expired") {
    for (const line of expired) {
      if (leftOut(line))
        continue;
      const quantity = levelTyped(line.quantity);
      if (quantity === null)
        problems.lines[line.batch.batchId] = "quantity";
      else
        sent.push({ key: line.batch.batchId, batchId: line.batch.batchId, quantity: -quantity });
    }
    if (sent.length === 0 && Object.keys(problems.lines).length === 0)
      problems.nothing = true;
  }
  else {
    const way = wayOf(draft.kind);
    for (const line of draft.lines) {
      const quantity = levelTyped(line.quantity);
      const problem = line.stockItemId === ""
        ? "item"
        : asker.controlled.has(line.stockItemId) && !asker.pharmacist
          ? "barred"
          : line.batchId === "" ? "batch" : quantity === null || quantity === 0 ? "quantity" : null;
      if (problem)
        problems.lines[line.key] = problem;
      else
        sent.push({ key: line.key, batchId: line.batchId, quantity: way === "on" || (way === "either" && line.onto) ? quantity! : -quantity! });
    }
  }
  const note = draft.note.trim();
  if (note === "" ? draft.kind === "other" : note.length < 3)
    problems.note = note === "" ? "say" : "short";
  if (witnessed && draft.witness === "")
    problems.witness = true;
  if (problems.nothing || problems.note || problems.witness || Object.keys(problems.lines).length > 0)
    return { problems };
  return {
    body: {
      storeId,
      kind: draft.kind,
      ...(note === "" ? {} : { reason: note }),
      ...(witnessed ? { witnessId: draft.witness } : {}),
      lines: sent.map(({ batchId, quantity }) => ({ batchId, quantity })),
    },
    keys: sent.map(line => line.key),
  };
}

/** The line a refusal is about, by its key, and what it says. Null when it is about the request as a whole. */
export function refusedLine(error: unknown, keys: readonly string[]): { key: string; text: string } | null {
  if (!(error instanceof ApiError) || error.refusal.kind !== "refused")
    return null;
  const line = error.refusal.fields.line ?? Number(/^Line (\d+): /.exec(error.refusal.message)?.[1]);
  const key = typeof line === "number" ? keys[line - 1] : undefined;
  return key === undefined ? null : { key, text: storesRefusal(error) };
}

/** The requests this desk lists: every one but a count's correction, which the Counts desk shows. */
export function ownRequests(adjustments: readonly StockAdjustment[], takes: readonly Pick<TakeListed, "adjustmentId">[]): StockAdjustment[] {
  const counted = new Set(takes.map(take => take.adjustmentId));
  return adjustments.filter(one => !counted.has(one.id));
}
