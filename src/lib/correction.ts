import type { paths } from "@/lib/api/schema";
import type { EnterBody, LabResult, Specimen, SpecimenTest, Typed } from "@/lib/lab";
import type { ResultDraft } from "@/lib/lab-press";
import type { ReasonPick, ReasonProblem } from "@/lib/reasons";

import { valuesBody } from "@/lib/lab";
import { emptyResultDraft, RANK } from "@/lib/lab-press";
import { NO_REASON, reasonLine, reasonProblem } from "@/lib/reasons";
import { asTyped } from "@/lib/typed-number";
import { en } from "@/strings/en";

const words = en.lab.correction;

/**
 * Correcting a finished result (board 10): the specimen is found by its lab
 * number, or the patient's, any day; opened with each test's current result
 * in full; and one test at a time is entered again, with why, then released
 * alone or saved for a second person, as any result is.
 */

/** A specimen found (`GET /lab/specimens?q=`), as the worklist lists one. */
export type Found = paths["/lab/specimens"]["get"]["responses"][200]["content"]["application/json"]["specimens"][number];
/** A specimen opened (`GET /specimens/{id}`): as found, with each test's current result in full. */
export type Opened = paths["/specimens/{id}"]["get"]["responses"][200]["content"]["application/json"];

/** Where a specimen found stands, as its row says it. */
export type FoundStatus = keyof typeof words.status;

/** Rejected; any test still without a result is in the lab; any saved and not sent; all verified; else with the doctor. */
export function foundStatus(specimen: Pick<Found, "status" | "tests">): FoundStatus {
  if (specimen.status === "rejected")
    return "rejected";
  const results = specimen.tests.map(test => test.result);
  if (results.some(result => result === null))
    return "inLab";
  if (results.some(result => result?.status === "entered"))
    return "saved";
  return results.every(result => result?.status === "verified") ? "verified" : "sent";
}

export type CorrectionReason = keyof typeof words.reasons;

/** The reasons offered, in the order the board gives them. */
export const correctionReasons = Object.entries(words.reasons).map(([value, label]) => ({ value: value as CorrectionReason, label }));

/** The longest words that fit the API's one line of 200 with the longest reason before them. */
export const CORRECTION_NOTE_MAX = 170;

/** Why, as the API keeps it with the result: one line, the choice and what was typed; Other is what was typed. */
export const correctionLine = (pick: ReasonPick<CorrectionReason> & { code: CorrectionReason }): string =>
  reasonLine(pick, "other", code => words.reasons[code]);

/** The tests with a result to correct, each with its current result. */
export function correctable(specimen: Opened): { test: SpecimenTest; result: LabResult }[] {
  return specimen.tests.flatMap((test) => {
    const result = specimen.results.find(known => known.orderItemId === test.orderItemId);
    return result ? [{ test, result }] : [];
  });
}

/** A result's values as typed, to correct from: the form starts as it was sent, each number in full. */
export const asSent = (result: LabResult): Typed =>
  Object.fromEntries(result.values.map(value => [value.analyteId, typeof value.value === "number" ? asTyped(value.value) : value.value]));

/** What is chosen and typed to correct one specimen's results, kept by the desk while the lab works on others. */
export interface CorrectDraft {
  /** The test being corrected, by order item: one at a time. None until one is chosen. */
  test: string | null;
  why: ReasonPick<CorrectionReason>;
  /** The values typed, the release's reason and who was told, as for a first result (`lib/lab-press.ts`). */
  result: ResultDraft;
  /** The result as read when the draft began: one read further on overtakes it, until this desk enters one of its own. */
  from: Pick<LabResult, "version" | "status"> | null;
}

export const emptyCorrectDraft: CorrectDraft = { test: null, why: NO_REASON, result: emptyResultDraft, from: null };

/** The draft for a test chosen: its values as sent, to correct from. */
export const begun = (test: SpecimenTest, result: LabResult): CorrectDraft => ({
  test: test.orderItemId,
  why: NO_REASON,
  result: { ...emptyResultDraft, typed: asSent(result) },
  from: { version: result.version, status: result.status },
});

/**
 * The draft to correct the chosen test from, as the specimen is read now:
 * begun from its result when the draft was for another test, and begun
 * again when the result it began from, or what this desk entered for it
 * since, has been overtaken: corrected again or verified by someone else,
 * so it is never shown as it was. A read from before what this desk entered overtakes nothing, and a
 * press waiting for its answer keeps its draft. Begun again, it keeps what the last press here was
 * refused: one a later press put away stays away, and one said stays said.
 */
export function draftFor(draft: CorrectDraft, chosen: { test: SpecimenTest; result: LabResult } | null, waits: boolean): CorrectDraft {
  if (!chosen)
    return draft;
  if (draft.test !== chosen.test.orderItemId)
    return begun(chosen.test, chosen.result);
  const known = draft.result.results[chosen.test.orderItemId] ?? draft.from;
  const read = chosen.result;
  const overtaken = known !== undefined && (read.version > known.version || (read.version === known.version && RANK[read.status] > RANK[known.status]));
  if (!overtaken || waits || draft.result.pressing)
    return draft;
  const again = begun(chosen.test, read);
  return { ...again, result: { ...again.result, refused: draft.result.refused } };
}

/**
 * The specimen as the result's press sees it (`lib/lab-press.ts`): the one
 * test being corrected, with no result yet, so what is typed for it is
 * entered again, and nothing else on the specimen is touched.
 */
export const correcting = (specimen: Specimen, test: SpecimenTest): Specimen => ({ ...specimen, tests: [{ ...test, result: null }] });

/** Whether what is typed gives the values the result already has: nothing would be corrected. */
export function unchanged(test: SpecimenTest, typed: Typed, from: LabResult): boolean {
  const body = valuesBody(test, typed);
  if (!body.ok)
    return false;
  const same = (value: EnterBody["values"][number]) => from.values.some(was => was.analyteId === value.analyteId && was.value === value.value);
  return body.body.values.length === from.values.length && body.body.values.every(same);
}

/** What stops a correction being sent: no reason, Other with nothing typed, or nothing changed. */
export interface CorrectionProblems { why?: ReasonProblem; unchanged?: true }

export function correctionProblems(test: SpecimenTest, typed: Typed, from: LabResult, why: ReasonPick<CorrectionReason>): CorrectionProblems {
  const problems: CorrectionProblems = {};
  const reason = reasonProblem(why, "other");
  if (reason)
    problems.why = reason;
  if (unchanged(test, typed, from))
    problems.unchanged = true;
  return problems;
}

/** Whom to tell now, by who asked for the tests: the clinician, the outside doctor, or the patient who asked. */
export function tellWords(requestedBy: Found["requestedBy"], patientName: string): string {
  const first = patientName.split(" ")[0] ?? patientName;
  if (requestedBy === null)
    return words.tellPatient(first);
  return requestedBy.facility ? words.tellOutside(requestedBy.name, requestedBy.facility, first) : words.tell(requestedBy.name, first);
}

/** Where the correction reaches the one who asked: the doctor's results to review for a clinician here; no list for an outside doctor or the patient. */
export function reviewWords(requestedBy: Found["requestedBy"], patientName: string): string {
  return requestedBy !== null && requestedBy.facility === null ? words.howReview(patientName.split(" ")[0] ?? patientName) : words.howNotReviewed;
}
