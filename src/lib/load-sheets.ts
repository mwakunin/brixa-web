/**
 * The three sheets loaded before go-live (board 20b, and gap 51), apart from
 * the screen that loads them: the item list with its prices, the opening
 * stock, and the paper register's patient list. The
 * API reads each one, checks every row and says what is wrong with it; this
 * only turns the file chosen into text, and orders the answer for reading.
 */
import type { paths } from "@/lib/api/schema";
import type { MembershipRole } from "@/lib/facility";
import type { NoteListed } from "@/lib/stores";

type Checked<Path extends "/stock-items/import/preview" | "/stores/{id}/opening-stock/preview" | "/patients/import/preview"> = paths[Path]["post"]["responses"][200]["content"]["application/json"];

export type ItemsCheck = Checked<"/stock-items/import/preview">;
export type ItemRow = ItemsCheck["rows"][number];
export type ItemsLoaded = paths["/stock-items/import"]["post"]["responses"][201]["content"]["application/json"];
export type OpeningCheck = Checked<"/stores/{id}/opening-stock/preview">;
export type OpeningRow = OpeningCheck["rows"][number];
export type OpeningLoaded = paths["/stores/{id}/opening-stock"]["post"]["responses"][201]["content"]["application/json"];
export type PatientsCheck = Checked<"/patients/import/preview">;
export type PatientRow = PatientsCheck["rows"][number];
export type PatientsLoaded = paths["/patients/import"]["post"]["responses"][201]["content"]["application/json"];

/** Which sheet, and what the API takes of it: its header (`IMPORT_HEADER`, `OPENING_HEADER`, `PATIENT_HEADER`) and its longest text. */
export const SHEETS = {
  items: { file: "item-list.csv", header: ["code", "name", "category", "drug_code", "base_unit", "pack_size", "unit_price"], longest: 2_000_000 },
  opening: { file: "opening-stock.csv", header: ["code", "batch_number", "expires_on", "quantity", "unit_cost"], longest: 1_000_000 },
  patients: { file: "patient-list.csv", header: ["name", "sex", "age", "seen_on", "phone", "op_number", "residence"], longest: 3_000_000 },
} as const;

export type SheetKind = keyof typeof SHEETS;

/** A sheet chosen: its name, what it says, and which choice it was, so the same file corrected and chosen again is checked again. */
export interface Sheet {
  id: number;
  name: string;
  csv: string;
}

export type SheetProblem = "none" | "not_csv" | "empty" | "too_long" | "unreadable";

/** Who loads them: the API gives both to the administrator alone. */
export function mayLoadSheets(roles: readonly MembershipRole[]): boolean {
  return roles.includes("facility_admin");
}

/** The blank sheet, its header alone, as an address to download it from. */
export function blankSheet(kind: SheetKind): string {
  return `data:text/csv;charset=utf-8,${encodeURIComponent(`${SHEETS[kind].header.join(",")}\r\n`)}`;
}

/**
 * A CSV file's text. A spreadsheet saves it as UTF-8, or in Windows' own
 * letters when it is Excel's plain "CSV": read as UTF-8, a name with an
 * accent or a dash would then lose it without a word.
 */
export function sheetText(bytes: ArrayBuffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  }
  catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

let choices = 0;

/** The file chosen, read, or why it cannot be sent to be checked. */
export async function readSheet(kind: SheetKind, file: Pick<File, "name" | "arrayBuffer">): Promise<{ sheet: Sheet } | { problem: SheetProblem }> {
  if (!/\.csv$/i.test(file.name))
    return { problem: "not_csv" };
  let csv: string;
  try {
    csv = sheetText(await file.arrayBuffer());
  }
  catch {
    // Moved, or changed on the disk since it was chosen.
    return { problem: "unreadable" };
  }
  if (csv.trim() === "")
    return { problem: "empty" };
  if (csv.length > SHEETS[kind].longest)
    return { problem: "too_long" };
  choices += 1;
  return { sheet: { id: choices, name: file.name, csv } };
}

/** The rows to put right first, then the rest, each in the sheet's order. */
export function toPutRightFirst<Row extends { problems: string[] }>(rows: readonly Row[]): Row[] {
  return [...rows.filter(row => row.problems.length > 0), ...rows.filter(row => row.problems.length === 0)];
}

/**
 * Whether a store's opening stock can still be loaded, by its deliveries:
 * it is loaded once, before anything has come in. The API decides, and
 * knows of every other movement.
 */
export function openingStands(notes: readonly NoteListed[]): { kind: "open" } | { kind: "loaded"; note: NoteListed } | { kind: "moved" } {
  const note = notes.find(one => one.kind === "opening");
  if (note)
    return { kind: "loaded", note };
  return notes.length > 0 ? { kind: "moved" } : { kind: "open" };
}

/** The day the prices start, when it can be asked for: today or later. Null while it is empty, half typed or past. */
export function startDay(typed: string, today: string): string | null {
  return /^\d{4}-\d{2}-\d{2}$/.test(typed) && typed >= today ? typed : null;
}
