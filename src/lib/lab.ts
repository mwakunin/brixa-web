import type { paths } from "@/lib/api/schema";

import { ApiError, failureText } from "@/lib/api/refusal";
import { en } from "@/strings/en";

/** The lab's work (`GET /lab/worklist`). */
export type Worklist = paths["/lab/worklist"]["get"]["responses"][200]["content"]["application/json"];
/** An order's tests of one specimen type, waiting to be collected. */
export type ToCollect = Worklist["toCollect"][number];
/** A specimen in the lab, as the worklist and a collection give it. */
export type Specimen = Worklist["inLab"][number];
export type SpecimenTest = Specimen["tests"][number];
/** An analyte a test's result may give, with the range its value will be judged against. */
export type AnalyteToGive = SpecimenTest["analytes"][number];
/** A result, as entered, and as the worklist lists those to verify. */
export type LabResult = Worklist["toVerify"][number];
/** A result released or verified, with its order's result slip once issued. */
export type Acted = paths["/lab-results/{id}/release"]["post"]["responses"][200]["content"]["application/json"];
export type EnterBody = NonNullable<paths["/specimens/{id}/results"]["post"]["requestBody"]>["content"]["application/json"];
export type Told = NonNullable<NonNullable<paths["/lab-results/{id}/release"]["post"]["requestBody"]>["content"]["application/json"]["told"]>;
export type SpecimenType = ToCollect["specimenType"];
export type Flag = NonNullable<LabResult["values"][number]["flag"]>;

const words = en.lab;

/** What is typed for a specimen's results, by analyte: a number as typed, a choice's answer, or text. */
export type Typed = Record<string, string>;

const typedIn = (typed: Typed, analyteId: string) => typed[analyteId]?.trim() ?? "";

/** The tests a press sends: those still without a result that have anything typed, in the specimen's order. */
export function testsTyped(tests: SpecimenTest[], typed: Typed): SpecimenTest[] {
  return tests.filter(test => test.result === null && test.analytes.some(analyte => typedIn(typed, analyte.id) !== ""));
}

/** How many digits a number is sure to keep as typed: more may be rounded, or a tiny number become 0. */
const DIGITS_KEPT = 15;

/**
 * A number as typed: a decimal comma is a point. A comma before exactly
 * three digits may be a thousand's ("1,000", as the cashier's desk reads
 * it), so it is asked for again, never guessed at: a result a thousand times
 * too small is still a valid number, which nothing after this would catch.
 * So is one with more digits than are kept, which would be sent as another.
 */
function typedNumber(text: string): number | "comma" | "digits" | null {
  if (/^-?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(text) || /^-?\d+,\d{3}$/.test(text))
    return "comma";
  if (!/^-?\d+(?:[.,]\d+)?$/.test(text))
    return null;
  return text.replace(/\D/g, "").length > DIGITS_KEPT ? "digits" : Number(text.replace(",", "."));
}

/**
 * What one test's result sends (`POST /specimens/{id}/results`), or what
 * must be put right first, by analyte: each number and choice the test
 * needs, a number where one is typed. What was left blank is not sent.
 */
export function valuesBody(test: SpecimenTest, typed: Typed): { ok: true; body: EnterBody } | { ok: false; problems: Record<string, string> } {
  const problems: Record<string, string> = {};
  const values: EnterBody["values"] = [];
  for (const analyte of test.analytes) {
    const text = typedIn(typed, analyte.id);
    if (text === "") {
      if (analyte.required)
        problems[analyte.id] = analyte.resultType === "choice" ? words.problems.missingChoice : words.problems.missingNumber(analyte.name);
      continue;
    }
    if (analyte.resultType === "numeric") {
      const value = typedNumber(text);
      if (typeof value !== "number")
        problems[analyte.id] = value === "comma" ? words.problems.comma : value === "digits" ? words.problems.digits : words.problems.notNumber;
      else
        values.push({ analyteId: analyte.id, value });
    }
    else {
      values.push({ analyteId: analyte.id, value: text });
    }
  }
  return Object.keys(problems).length > 0 ? { ok: false, problems } : { ok: true, body: { orderItemId: test.orderItemId, values } };
}

/** Why the results go out unverified: "Alone on duty" in one press, or the reason typed. Never filled in. */
export type Reason = { kind: "alone" } | { kind: "other"; text: string } | null;

export function reasonText(reason: Reason): string | null {
  if (reason === null)
    return null;
  if (reason.kind === "alone")
    return words.aloneOnDuty;
  return reason.text.trim() || null;
}

/** Who was told of a critical value, as typed. Nothing is chosen for the person. */
export interface ToldDraft {
  name: string;
  how: Told["how"] | null;
  when: { kind: "now" } | { kind: "at"; time: string; /** The day it was given on: the press that sends it may come after midnight. */ date: string } | null;
}

export const emptyTold: ToldDraft = { name: "", how: null, when: null };

export type ToldField = "name" | "how" | "when";

/**
 * Who was told, as a release or a verification sends it: who and how, and
 * the time, on the day it was given, when it was not just now (in
 * Nairobi's time, +03:00).
 * Whether the time is past is the API's to say.
 */
export function toldBody(draft: ToldDraft): { ok: true; told: Told } | { ok: false; problems: Partial<Record<ToldField, string>> } {
  const problems: Partial<Record<ToldField, string>> = {};
  const name = draft.name.trim();
  if (name === "")
    problems.name = words.problems.toldName;
  if (draft.how === null)
    problems.how = words.problems.toldHow;
  const given = draft.when?.kind === "at" ? draft.when : null;
  const time = given?.time.trim() ?? null;
  if (draft.when === null)
    problems.when = words.problems.toldWhen;
  else if (time !== null && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))
    problems.when = words.problems.toldTime;
  if (Object.keys(problems).length > 0 || draft.how === null)
    return { ok: false, problems };
  return { ok: true, told: { name, how: draft.how, ...(given ? { at: `${given.date}T${time}:00+03:00` } : {}) } };
}

/** Results to check, from one specimen: another's to verify, or yours saved for a second person, to release. */
export interface CheckGroup {
  specimenId: string;
  mode: "verify" | "release";
  results: LabResult[];
}

/**
 * A specimen as the list now has it. The list drops one once every test on
 * it has a result, and one with a result is never rejected: so once dropped,
 * a result still listed to verify is as listed there, and any other is
 * verified. It stays as it was known while the list says nothing of it: one
 * not listed yet, or dropped with no result known, as a rejected one is.
 * `known` are the results entered or released from here, by order item.
 */
export function asListed(specimen: Specimen, list: Worklist | undefined, listedBefore: boolean, known: Record<string, LabResult>): Specimen {
  const listed = list?.inLab.find(one => one.id === specimen.id);
  if (listed || !list || !listedBefore)
    return listed ?? specimen;
  const pending = new Map(list.toVerify.filter(result => result.specimenId === specimen.id).map(result => [result.orderItemId, result]));
  const resulted = ({ orderItemId, result }: SpecimenTest) => pending.get(orderItemId) ?? known[orderItemId] ?? result;
  if (!specimen.tests.some(resulted))
    return specimen;
  return {
    ...specimen,
    tests: specimen.tests.map(test => ({
      ...test,
      result: { id: resulted(test)?.id ?? "", status: pending.get(test.orderItemId)?.status ?? "verified" },
    })),
  };
}

/** Who entered the results to check: everyone who did, once each. */
export function enteredByWords(results: LabResult[]): string {
  const names = new Map(results.map(({ enteredBy }) => [enteredBy.membershipId, enteredBy.name]));
  return words.enteredBy([...names.values()].join(", "));
}

/**
 * The worklist's results not yet verified, as this lab member can act on
 * them, by specimen: those another entered, to verify; those they saved for
 * a second person, to release themselves. Those they released wait for
 * someone else, and are only counted.
 */
export function checkGroups(results: LabResult[], me: string): { toCheck: CheckGroup[]; waiting: number } {
  const toCheck: CheckGroup[] = [];
  let waiting = 0;
  for (const result of results) {
    const mine = result.enteredBy.membershipId === me;
    if (mine && result.status === "released") {
      waiting += 1;
      continue;
    }
    const mode = mine ? "release" : "verify";
    const group = toCheck.find(known => known.specimenId === result.specimenId && known.mode === mode);
    if (group)
      group.results.push(result);
    else
      toCheck.push({ specimenId: result.specimenId, mode, results: [result] });
  }
  return { toCheck, waiting };
}

/** The usual range in words, as the API gives it for the patient: "usual 12 to 16". */
export function rangeWords(range: AnalyteToGive["range"]): string | null {
  if (!range)
    return null;
  if (range.low !== null && range.high !== null)
    return words.usual(String(range.low), String(range.high));
  if (range.low !== null)
    return words.usualFrom(String(range.low));
  return range.high !== null ? words.usualTo(String(range.high)) : null;
}

/** The API's flag on a value, by word, kind of badge and icon: a critical one is act now, the rest outside the usual range. */
export function flagShown(flag: Flag | null): { kind: "now" | "range"; word: string; icon: "down" | "up" | "mark" | "warning" } | null {
  if (flag === null)
    return null;
  if (flag === "critical_low" || flag === "critical_high")
    return { kind: "now", word: words.flags[flag], icon: "warning" };
  return { kind: "range", word: words.flags[flag], icon: flag === "low" ? "down" : flag === "high" ? "up" : "mark" };
}

/** A value as entered: a number with its unit, an answer or text as it is. */
export function valueWords(value: Pick<LabResult["values"][number], "resultType" | "value" | "unit">): string {
  return value.resultType === "numeric" && value.unit ? `${value.value} ${value.unit}` : String(value.value);
}

/** Who asked for the tests: the clinician, the outside doctor and their facility, or the patient. */
export function askedByWords(requestedBy: ToCollect["requestedBy"]): string {
  if (requestedBy === null)
    return words.askedBySelf;
  return requestedBy.facility ? words.askedByOutside(requestedBy.name, requestedBy.facility) : words.askedBy(requestedBy.name);
}

/** The main button, by how many results it releases. */
export function releaseLabel(count: number): string {
  return count === 1 ? words.releaseOne : count === 2 ? words.releaseBoth : words.releaseMany(count);
}

/**
 * What a refused lab write says to the person at the desk. The API words
 * its own refusals about the values and the time told for the lab (on
 * `values` and `told.at`), and those are shown as they are; any other field
 * not valid gets our sentence.
 */
export function labRefusalText(error: unknown): string {
  if (error instanceof ApiError && error.refusal.kind === "invalid") {
    const ours = error.refusal.issues.filter(issue => (issue.path === "values" || issue.path === "told.at") && issue.message !== "");
    if (ours.length > 0)
      return ours.map(issue => issue.message).join(" ");
  }
  return failureText(error);
}
