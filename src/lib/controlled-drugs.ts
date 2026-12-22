/**
 * The controlled-drug register (board 20), apart from the screens that show
 * it: how the list names each drug, and how each entry reads. The API writes
 * the register from what is received, given out, counted and written off;
 * nothing is typed into it.
 */
import type { paths } from "@/lib/api/schema";
import type { MembershipRole } from "@/lib/facility";
import type { ItemListed, StockItem } from "@/lib/stores";

import { grouped, unitsCounted } from "@/lib/stores";
import { en } from "@/strings/en";

type Ok<Path extends keyof paths> = paths[Path]["get"] extends { responses: { 200: { content: { "application/json": infer Body } } } } ? Body : never;

export type ControlledDrug = Ok<"/controlled-drugs">["drugs"][number];
export type Register = Ok<"/controlled-register">;
export type RegisterLine = Register["lines"][number];

const words = en.controlledDrugs;

/** The days a register is shown for, both `YYYY-MM-DD` and both included. */
export interface Days { from: string; to: string }

/** Who adds a drug to the controlled list: a pharmacist, as the API says. */
export function mayAddControlled(roles: readonly MembershipRole[]): boolean {
  return roles.includes("pharmacist");
}

/** Why a drug is controlled: its national schedule, or who added it here. */
export function listedAs(drug: Pick<ControlledDrug, "schedule" | "addedByName">): string {
  return drug.schedule === null ? words.addedHere(drug.addedByName) : words.schedule(drug.schedule);
}

/** What the register says a store holds of a drug now: nothing before its first entry there. */
export function balanceIn(drug: Pick<ControlledDrug, "stores">, storeId: string): number {
  return drug.stores.find(store => store.storeId === storeId)?.balance ?? 0;
}

/** The unit a drug is counted in: a controlled drug's items all have the one. Null when it is not stocked. */
export function unitOf(items: readonly Pick<ItemListed, "drug" | "baseUnit">[], drugCode: string): string | null {
  return items.find(item => item.drug?.code === drugCode)?.baseUnit ?? null;
}

/** So many of a drug, in its unit once that is known: "46 tablets", "46". */
export function quantitySaid(quantity: number, unit: string | null): string {
  return unit === null ? grouped(quantity) : unitsCounted(quantity, unit);
}

/** The items of a drug that a store holds, for one count of them all: the register keeps one page for the drug. */
export function countable(items: readonly Pick<ItemListed, "id" | "drug">[], stock: readonly Pick<StockItem, "stockItemId">[], drugCode: string): string[] {
  const held = new Set(stock.map(item => item.stockItemId));
  return items.filter(item => item.drug?.code === drugCode && held.has(item.id)).map(item => item.id);
}

/** What an entry records: "Received, MO-12, from MEDS Kenya, DN 88213". */
export function entrySaid(line: RegisterLine): string {
  if (line.count)
    return words.counted(line.count.number, line.count.counted, line.count.expected);
  const what = line.adjustment ? words.adjusted(line.adjustment.kind, line.quantityOut > 0) : words.kinds[line.kind];
  return [what, line.batchNumber, line.supplier && words.from(line.supplier), line.supplierReference, line.adjustment?.reason].filter(Boolean).join(", ");
}

/** A person with the licence they held then: "Faith Atieno, PPB 4471". */
export function personSaid(person: RegisterLine["recordedBy"]): string {
  return [person?.name, person?.licence].filter(Boolean).join(", ");
}

/** Who made an entry, and who saw it. */
export function peopleSaid(line: Pick<RegisterLine, "recordedBy" | "witness">): string {
  return [personSaid(line.recordedBy), line.witness && words.witness(line.witness)].filter(Boolean).join("; ");
}

export type DayProblem = "day" | "order" | "ahead";

/** What must be put right before the register is read for these days. */
export function rangeChecked({ from, to }: Days, today: string): Partial<Record<keyof Days, DayProblem>> {
  if (from === "" || to === "")
    return { ...(from === "" && { from: "day" }), ...(to === "" && { to: "day" }) };
  if (to > today)
    return { to: "ahead" };
  return from > to ? { to: "order" } : {};
}

/** Whether entries were made since the register was read: shown to today, it must end on the balance now. */
export function movedOn(register: Pick<Register, "balanceBefore"> & { lines: readonly Pick<RegisterLine, "balance">[] }, to: string, today: string, balance: number): boolean {
  return to === today && (register.lines.at(-1)?.balance ?? register.balanceBefore) !== balance;
}
