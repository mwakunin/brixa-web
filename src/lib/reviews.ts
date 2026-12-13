import type { paths } from "@/lib/api/schema";
import type { Consultation } from "@/lib/consultation";
import type { ReasonPick, ReasonProblem } from "@/lib/reasons";

import { ApiError } from "@/lib/api/refusal";
import { businessDate, clockTime, dayWithin, printedDay } from "@/lib/dates";
import { printedPhone } from "@/lib/phone";
import { en } from "@/strings/en";

const words = en.reviews;

/** A result to review (`GET /results-to-review`): released or verified, and not marked read by anyone yet. */
export type ToReview = paths["/results-to-review"]["get"]["responses"][200]["content"]["application/json"]["results"][number];
/** What was done about a result, said when it is marked read (`POST /lab-results/{id}/reviewed`). */
export type ReviewBody = NonNullable<paths["/lab-results/{id}/reviewed"]["post"]["requestBody"]>["content"]["application/json"];
export type ReviewAction = NonNullable<ReviewBody["action"]>;
export type Reviewed = paths["/lab-results/{id}/reviewed"]["post"]["responses"][201]["content"]["application/json"];
type PatientRecord = paths["/patients/{id}"]["get"]["responses"][200]["content"]["application/json"];

/** Whose results the list shows: everyone's, since whoever is on duty reads, or the tests you ordered. */
export type Whose = "all" | "mine";

/** Whether a result is not normal: a value outside its range, a choice marked abnormal, or a critical value. */
export const notNormal = (row: Pick<ToReview, "abnormal" | "hasCritical">) => row.abnormal || row.hasCritical;

/**
 * Whether what was done must be said: a result not normal, of a patient gone
 * home. One still here is seen about it. A refusal saying it must be
 * (`action_needed`) is believed: the visit closed since it was read.
 */
export function actionNeeded(row: Pick<ToReview, "abnormal" | "hasCritical" | "visitOpen">, refused: unknown = null): boolean {
  if (refused instanceof ApiError && refused.refusal.kind === "refused" && refused.refusal.code === "action_needed")
    return true;
  return notNormal(row) && !row.visitOpen;
}

/** A result as listed, still here only while the visit's read says so too: a visit closes for good, and either read may be the later. */
export function asRead<Row extends Pick<ToReview, "visitOpen">>(row: Row, visit: { encounter: { status: string } } | undefined): Row {
  return visit ? { ...row, visitOpen: row.visitOpen && visit.encounter.status === "open" } : row;
}

/** The repeat-safe action of marking a result read. */
export const reviewAction = (resultId: string) => `review:${resultId}`;

/** What stops a result being marked read: what was done not said when it must be, or Something else with nothing typed. */
export function reviewProblem(pick: ReasonPick<ReviewAction>, needed: boolean): ReasonProblem | null {
  if (pick.code === null)
    return needed ? "choose" : null;
  return pick.code === "other" && pick.note.trim() === "" ? "say" : null;
}

/**
 * Whether a refusal says the result is no longer one to mark read: someone
 * marked it read first (`already_reviewed`), or it is not a result sent out
 * (`not_reviewable`). Pressing again could not change that. A 404 says no
 * such thing: the API answers one for a facility it does not know too.
 */
export function reviewOver(error: unknown): boolean {
  return error instanceof ApiError && error.refusal.kind === "refused" && ["already_reviewed", "not_reviewable"].includes(error.refusal.code);
}

/** What marking it read sends: what was done, if said, with anything typed. */
export function reviewBody(pick: ReasonPick<ReviewAction>): ReviewBody {
  const note = pick.note.trim();
  return { ...(pick.code ? { action: pick.code } : {}), ...(note ? { note } : {}) };
}

/** When the lab sent it, in the list: the time today, else the day and the time. */
export function resultedWhen(at: string, today: string): string {
  const when = new Date(at);
  const day = businessDate(when);
  return day === today ? clockTime(when) : en.dates.dayAndTime(dayWithin(day, today), clockTime(when));
}

/** The visit the result is of: its day, its kind, and whether it is closed. */
export function visitWords(encounter: Consultation["encounter"], today: string): string {
  const day = printedDay(businessDate(new Date(encounter.startedAt)), today);
  return words.visit(day, words.kinds[encounter.kind], words.visitStatus[encounter.status]);
}

/** The visit's diagnoses still standing, as the doctor gave them: main first. */
export function diagnosisWords(diagnoses: Consultation["diagnoses"]): string {
  const standing = diagnoses.filter(diagnosis => diagnosis.endedAt === null).sort((a, b) => (a.rank === b.rank ? 0 : a.rank === "principal" ? -1 : 1));
  if (standing.length === 0)
    return words.noDiagnosis;
  return standing.map(diagnosis => words.diagnosis(diagnosis.title, diagnosis.certainty === "confirmed")).join("; ");
}

/** How to reach the patient to call them back: their phone, else the first contact's with one. */
export function phoneOf(record: Pick<PatientRecord, "phone" | "contacts">): { label: string; phone: string } {
  if (record.phone)
    return { label: words.phone, phone: printedPhone(record.phone) };
  const contact = record.contacts.find(one => one.phone);
  if (contact?.phone)
    return { label: words.phoneOf(contact.relationship, contact.name), phone: printedPhone(contact.phone) };
  return { label: words.phone, phone: words.noPhone };
}

/**
 * Every page of the results to review. The API pages the rows before taking
 * out those the reader may not see, which it counts as `restricted`: so the
 * next page starts after both, and a page is the last once it holds fewer
 * than `size` of them together.
 */
export async function allPages<Row>(read: (offset: number) => Promise<{ results: Row[]; restricted: number }>, size: number): Promise<{ results: Row[]; restricted: number }> {
  const results: Row[] = [];
  let restricted = 0;
  for (;;) {
    const page = await read(results.length + restricted);
    results.push(...page.results);
    restricted += page.restricted;
    if (page.results.length + page.restricted < size)
      return { results, restricted };
  }
}
