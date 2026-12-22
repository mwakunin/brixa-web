/**
 * Counting the pharmacy's shelves (board 18), apart from the screens that
 * show it: a sheet's lines, what was typed and not yet kept, and what came of
 * a count. The count is blind: the API keeps back what it expects until the
 * count is finished, and works out the differences itself.
 */
import type { paths } from "@/lib/api/schema";
import type { MembershipRole } from "@/lib/facility";
import type { ItemListed } from "@/lib/stores";

import { levelTyped } from "@/lib/stores";

type Ok<Path extends keyof paths> = paths[Path]["get"] extends { responses: { 200: { content: { "application/json": infer Body } } } } ? Body : never;

export type Take = Ok<"/stock-takes/{id}">;
export type TakeLine = Take["lines"][number];
export type TakeListed = Ok<"/stock-takes">["takes"][number];
export type ItemBatch = Ok<"/stock-items/{id}/batches">["batches"][number];
export type StockAdjustment = Ok<"/stock-adjustments">["adjustments"][number];

/** Who counts the pharmacy: the API's `TRANSFER_STAFF`. A nurse counts a ward's store, and the pilot has none. */
export function mayCount(roles: readonly MembershipRole[]): boolean {
  return roles.some(role => role === "pharmacist" || role === "pharm_tech" || role === "storekeeper");
}

/** Whether a controlled drug is on the sheet: a pharmacist finishes the count then, before a witness. The API decides. */
export function countsControlled(lines: readonly Pick<TakeLine, "code">[], items: readonly Pick<ItemListed, "code" | "drug">[]): boolean {
  const controlled = new Set(items.filter(item => item.drug?.controlled).map(item => item.code));
  return lines.some(line => controlled.has(line.code));
}

/** The lines whose item or batch holds every word typed; all of them when nothing is typed. */
export function linesFound<Line extends Pick<TakeLine, "name" | "code" | "batchNumber">>(lines: readonly Line[], typed: string): Line[] {
  const words = typed.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return lines.filter((line) => {
    const said = `${line.name} ${line.code} ${line.batchNumber ?? ""}`.toLowerCase();
    return words.every(word => said.includes(word));
  });
}

/** The lines nobody has counted yet: nought is a count. */
export function uncounted<Line extends Pick<TakeLine, "counted">>(lines: readonly Line[]): Line[] {
  return lines.filter(line => line.counted === null);
}

/** What was typed beside each batch and is not kept yet, by batch. */
export type CountDrafts = Readonly<Record<string, string>>;

/** How many were counted, as typed: a whole number, nought included. Null for anything else. */
export function countTyped(typed: string): number | null {
  return levelTyped(typed);
}

/** Whether what is typed beside a line must be put right: something that is not a whole number. */
export function countProblem(typed: string | undefined): boolean {
  return typed !== undefined && typed.trim() !== "" && countTyped(typed) === null;
}

/**
 * The counts to keep now: of the batches typed and left (`left`), each whole
 * number that is not the one kept already. One typed again as it was is no
 * new count: kept again, it would be held against what the shelf should
 * have now, not when it was counted.
 */
export function countsToKeep(drafts: CountDrafts, left: ReadonlySet<string>, lines: readonly Pick<TakeLine, "batchId" | "counted">[]): { batchId: string; quantity: number }[] {
  return lines.flatMap(({ batchId, counted }) => {
    const quantity = left.has(batchId) && drafts[batchId] !== undefined ? countTyped(drafts[batchId]) : null;
    return quantity === null || quantity === counted ? [] : [{ batchId, quantity }];
  });
}

/** What was typed and is still to keep or to put right, once `lines` were read: what they hold already is forgotten. */
export function draftsLeft(drafts: CountDrafts, lines: readonly Pick<TakeLine, "batchId" | "counted">[]): CountDrafts {
  const counted = new Map(lines.map(line => [line.batchId, line.counted]));
  return Object.fromEntries(Object.entries(drafts).filter(([batchId, typed]) => typed.trim() !== "" && (countTyped(typed) === null || countTyped(typed) !== counted.get(batchId))));
}

/**
 * What is typed on one count's sheet and not kept yet, and the save under
 * way. It outlives the sheet shown: a count waiting behind a save that got
 * no answer is still there when the sheet is opened again.
 */
export class CountTyping {
  private typed: CountDrafts = {};
  private saving: Promise<boolean> | null = null;
  private last = false;
  private readonly watchers = new Set<() => void>();
  /** The batches whose box was left: what is typed there is to be kept. */
  readonly left = new Set<string>();

  readonly drafts = (): CountDrafts => this.typed;

  readonly watch = (changed: () => void): (() => void) => {
    this.watchers.add(changed);
    return () => void this.watchers.delete(changed);
  };

  /** Whether finishing the count waits for the last boxes to be kept, whichever showing of the sheet it was pressed on. */
  readonly keepingLast = (): boolean => this.last;

  change(next: CountDrafts): void {
    this.typed = next;
    this.tell();
  }

  /** Finish was pressed, and waits for the save; or it waits no longer. */
  keepLast(waits: boolean): void {
    this.last = waits;
    this.tell();
  }

  private tell(): void {
    [...this.watchers].forEach(changed => changed());
  }

  /** These were kept: forgotten. Another box may be half typed, and stays. */
  kept(batchIds: readonly string[]): void {
    batchIds.forEach(batchId => this.left.delete(batchId));
    this.change(Object.fromEntries(Object.entries(this.typed).filter(([batchId]) => !batchIds.includes(batchId))));
  }

  /** Runs `keepAll`, or joins the one under way, whichever showing of the sheet began it. */
  save(keepAll: () => Promise<boolean>): Promise<boolean> {
    this.saving ??= keepAll().finally(() => {
      this.saving = null;
    });
    return this.saving;
  }
}

/** This tab's sheets being typed on: in memory only, like everything the API returned. */
const sheets = new Map<string, CountTyping>();

/** What is typed on the sheet of the count `takeId`, the same each time it is shown. */
export function typingOn(takeId: string): CountTyping {
  const known = sheets.get(takeId) ?? new CountTyping();
  sheets.set(takeId, known);
  return known;
}

/** The lines of a finished count that differ from what was expected. */
export function differing<Line extends Pick<TakeLine, "difference">>(lines: readonly Line[]): Line[] {
  return lines.filter(line => line.difference !== null && line.difference !== 0);
}

/** The stock items of these lines, each once: for counting them again. */
export function itemIdsOf(lines: readonly Pick<TakeLine, "code">[], items: readonly Pick<ItemListed, "id" | "code">[]): string[] {
  const codes = new Set(lines.map(line => line.code));
  return items.filter(item => codes.has(item.code)).map(item => item.id);
}

/** What came of a count: still counted, cancelled, nothing differed, or where its correction stands. */
export type CountOutcome = "counting" | "cancelled" | "matched" | "waiting" | "corrected" | "rejected" | "withdrawn" | "sent";

/**
 * What came of a count, from its correction when it is among those read.
 * `sent` when it is not (an old one, or before they are read): it was asked
 * for, and nothing more is claimed.
 */
export function countOutcome(take: Pick<TakeListed, "status" | "adjustmentId">, correction: Pick<StockAdjustment, "status"> | undefined): CountOutcome {
  if (take.status !== "submitted")
    return take.status;
  if (take.adjustmentId === null)
    return "matched";
  if (!correction)
    return "sent";
  return ({ pending: "waiting", approved: "corrected", rejected: "rejected", withdrawn: "withdrawn" } as const)[correction.status];
}
