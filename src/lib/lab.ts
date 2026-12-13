import type { paths } from "@/lib/api/schema";

import { ApiError, failureText } from "@/lib/api/refusal";
import { businessDate, clockTime, dayWithin, printedDate } from "@/lib/dates";
import { reasonLine } from "@/lib/reasons";
import { mayBeThousands, tooManyDigits } from "@/lib/typed-number";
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
/** Why a specimen cannot be tested. */
export type Rejection = NonNullable<Specimen["rejectionReason"]>;
/** A specimen rejected (`POST /specimens/{id}/reject`): what is sent. */
export type RejectBody = NonNullable<paths["/specimens/{id}/reject"]["post"]["requestBody"]>["content"]["application/json"];
export type Flag = NonNullable<LabResult["values"][number]["flag"]>;

const words = en.lab;

/** What is typed for a specimen's results, by analyte: a number as typed, a choice's answer, or text. */
export type Typed = Record<string, string>;

const typedIn = (typed: Typed, analyteId: string) => typed[analyteId]?.trim() ?? "";

/** The tests a press sends: those still without a result that have anything typed, in the specimen's order. */
export function testsTyped(tests: SpecimenTest[], typed: Typed): SpecimenTest[] {
  return tests.filter(test => test.result === null && test.analytes.some(analyte => typedIn(typed, analyte.id) !== ""));
}

/**
 * A number as typed: a decimal comma is a point. One whose comma may be a
 * thousand's, or with more digits than are kept, is asked for again: it
 * would be sent as another number, and a valid one, which nothing after
 * this would catch.
 */
function typedNumber(text: string): number | null {
  if (mayBeThousands(text) || tooManyDigits(text))
    return null;
  return /^-?\d+(?:[.,]\d+)?$/.test(text) ? Number(text.replace(",", ".")) : null;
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
      if (value === null)
        problems[analyte.id] = mayBeThousands(text) ? en.numbers.comma : tooManyDigits(text) ? en.numbers.digits : words.problems.notNumber;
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
  when: { kind: "now"; /** The moment it was pressed, by the API's clock; none while that is not known. */ at: string | null } | { kind: "at"; time: string; /** Its day, by the API's time as it was given: the press that sends it may come after midnight. None while that was not known. */ date: string | null } | null;
}

export const emptyTold: ToldDraft = { name: "", how: null, when: null };

export type ToldField = "name" | "how" | "when";

/** How long after midnight a time to come may be yesterday's: the calls of a night, not a slip typed by day. */
const YESTERDAYS_MS = 6 * 3_600_000;

/**
 * The day a typed time of a call is on. It is yesterday's when that was no
 * more than six hours ago, so it is still to come today: a call made before
 * midnight and recorded after it. Any other time to come is today's: up to
 * five minutes ahead the API records it as now, and refuses it further
 * ahead, so a slip is never taken for yesterday's.
 */
export function callDay(time: string, now: Date): string {
  const today = businessDate(now);
  const yesterday = businessDate(new Date(now.getTime() - 86_400_000));
  return now.getTime() - Date.parse(`${yesterday}T${time}:00+03:00`) <= YESTERDAYS_MS ? yesterday : today;
}

const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

/**
 * Who was told, with the day of a time given while the API's was not known,
 * once it is: it is the same call whenever it is sent, and sent again.
 */
export function withDay(told: ToldDraft, now: Date | null): ToldDraft {
  const { when } = told;
  return when?.kind === "at" && when.date === null && now && TIME.test(when.time)
    ? { ...told, when: { ...when, date: callDay(when.time, now) } }
    : told;
}

/** The day shown beside a typed time, when it is not today: the one it is sent with, and its date when what today is cannot be told. */
export function callDayShown(when: { kind: "at"; time: string; date: string | null }, now: Date | null): string | null {
  const day = when.date ?? (now && callDay(when.time, now));
  if (!day || !now)
    return day && printedDate(day);
  const today = businessDate(now);
  return day === today ? null : dayWithin(day, today);
}

/**
 * Who was told, as a release or a verification sends it: who and how, and
 * when. Just now is the moment it was pressed, however late the request
 * arrives; a time given is on its day (`withDay`), in Nairobi's time
 * (+03:00), never by the desk's own clock: while the API's time is not
 * known, only just now is sent, with no time, for the API to take as the
 * moment it arrives. Whether the time is past is the API's to say.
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
  else if (time !== null && !TIME.test(time))
    problems.when = words.problems.toldTime;
  if (Object.keys(problems).length > 0 || draft.how === null)
    return { ok: false, problems };
  if (given && !given.date)
    return { ok: false, problems: { when: words.problems.toldUnknown } };
  const at = given ? `${given.date}T${time}:00+03:00` : draft.when?.kind === "now" ? draft.when.at : null;
  return { ok: true, told: { name, how: draft.how, ...(at ? { at } : {}) } };
}

/** Results to check, from one specimen: another's to verify, or yours saved for a second person, to release. */
export interface CheckGroup {
  specimenId: string;
  mode: "verify" | "release";
  results: LabResult[];
}

/**
 * The specimen chosen, as the worklist lists it now, if it does: one to give
 * results, in the lab; one to reject, in the lab or, once rejected, to take
 * again. One rejected here stays rejected while a list read before the
 * rejection still has it in the lab: what a press on it keeps must say so.
 */
export function chosenListed(chosen: { kind: "specimen" | "reject"; specimen: Specimen }, list: Pick<Worklist, "inLab" | "toRecollect"> | undefined): Specimen | undefined {
  const { id, status } = chosen.specimen;
  const where = chosen.kind === "specimen" ? list?.inLab : [...list?.toRecollect ?? [], ...status === "rejected" ? [] : list?.inLab ?? []];
  return where?.find(specimen => specimen.id === id);
}

/** The API's answer to taking a sample again that was taken again already, at another computer: nothing is left to take. */
export const retakenBefore = (error: unknown): boolean =>
  error instanceof ApiError && error.refusal.kind === "refused" && error.refusal.code === "already_recollected";

/** A specimen chosen for its results as the list has it to take again: rejected since, here or at another computer. */
export const retakeListed = (specimen: Specimen, list: Pick<Worklist, "toRecollect"> | undefined): Specimen | undefined =>
  list?.toRecollect.find(again => again.id === specimen.id);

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

/** Who was told of a critical value, once recorded: with the day, for a call before today. */
export function toldWords(told: NonNullable<LabResult["told"]>, today: string): string {
  const [at, how] = [new Date(told.at), words.toldHowWords[told.how]];
  const date = businessDate(at);
  return date === today ? words.toldRecorded(told.name, how, clockTime(at)) : words.toldRecordedOn(told.name, how, dayWithin(date, today), clockTime(at));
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

/** Whom to ask when the patient cannot be reached to give a sample again: the clinician who asked, if one of ours, a nurse or the front desk. */
export function reachWords(requestedBy: ToCollect["requestedBy"]): string {
  return requestedBy && !requestedBy.facility ? words.reachAsk(requestedBy.name) : words.reachAskDesk;
}

/** Why a specimen was rejected, in words: the reason, with what was added, or for Something else what was typed alone. */
export function rejectedWhy({ rejectionReason, rejectionNote }: Pick<Specimen, "rejectionReason" | "rejectionNote">): string {
  if (rejectionReason === null)
    return "";
  return reasonLine({ code: rejectionReason, note: rejectionNote ?? "" }, "other", code => words.rejections[code]);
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
