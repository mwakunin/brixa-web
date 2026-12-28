/**
 * The Lab tests desk (from the Rules board, unsketched), apart from the
 * screens that show it: each lab item on the price list set up as a test
 * doctors can order, with the results it gives, and each number's usual
 * ranges and critical limits. Nothing is filled in for the hospital: every
 * range is typed by its own lab. The API decides, and refuses.
 */
import type { paths } from "@/lib/api/schema";
import type { PricedItem } from "@/lib/prices";
import type { Category } from "@/lib/staff";

import { ApiError, failureText } from "@/lib/api/refusal";
import { asTyped, mayBeThousands, tooManyDigits } from "@/lib/typed-number";
import { en } from "@/strings/en";

type BodyOf<Path extends keyof paths, Method extends "patch" | "post" | "put"> = paths[Path][Method] extends { requestBody: { content: { "application/json": infer Body } } } ? Body : never;

export type LabTest = paths["/lab-tests"]["get"]["responses"][200]["content"]["application/json"]["tests"][number];
/** One result a test gives: a number, one answer of a list, or words. */
export type Result = LabTest["analytes"][number];
export type Range = Result["ranges"][number];
export type ResultKind = Result["resultType"];
export type SpecimenType = LabTest["specimenType"];
export type NewTestBody = BodyOf<"/lab-tests", "post">;
export type NewResultBody = BodyOf<"/lab-tests/{id}/analytes", "post">;
export type TestBody = BodyOf<"/lab-tests/{id}", "patch">;
export type ResultBody = BodyOf<"/lab-analytes/{id}", "patch">;

const words = en.labTests;

export const SPECIMENS = ["blood", "urine", "stool", "sputum", "swab", "csf", "body_fluid", "other"] as const satisfies readonly SpecimenType[];
export const RESULT_KINDS = ["numeric", "choice", "text"] as const satisfies readonly ResultKind[];
export const WHO = ["any", "female", "male"] as const satisfies readonly Range["sex"][];

/** The most the API takes: of results on a test, of ranges on a number, of answers on a list, and of each line's letters. */
export const MOST = { results: 60, ranges: 40, answers: 20, name: 120, unit: 20, answer: 60 } as const;

// ---------------------------------------------------------------------------
// Ages
// ---------------------------------------------------------------------------

/** What an age may be given in, longest first, and how many days each is. The API keeps ages in days. */
const DAYS_IN = { years: 365.25, months: 30.4375, weeks: 7, days: 1 } as const;
export type AgeUnit = keyof typeof DAYS_IN;
export const AGE_UNITS = ["days", "weeks", "months", "years"] as const satisfies readonly AgeUnit[];

/** The oldest age the API takes, in days. */
const OLDEST = 54_750;

const daysOf = (count: number, unit: AgeUnit) => Math.round(count * DAYS_IN[unit]);

/** An age in days as it would be typed: in the longest unit that gives back exactly those days, so nothing kept is shown as a little more or less. */
export function ageTyped(days: number): { count: string; unit: AgeUnit } {
  for (const unit of ["years", "months", "weeks"] as const) {
    const count = Math.round(days / DAYS_IN[unit]);
    if (count > 0 && daysOf(count, unit) === days)
      return { count: String(count), unit };
  }
  return { count: String(days), unit: "days" };
}

/** An age in days, in words: "12 years". */
function ageWords(days: number): string {
  const { count, unit } = ageTyped(days);
  return words.age(Number(count), unit);
}

// ---------------------------------------------------------------------------
// What is typed
// ---------------------------------------------------------------------------

/** A usual range as typed: for whom, from which age up to which, and its low and high. An age left empty is from birth, or every age after. */
export interface RangeDraft {
  who: Range["sex"];
  from: string;
  fromUnit: AgeUnit;
  to: string;
  toUnit: AgeUnit;
  low: string;
  high: string;
}

export interface AnswerDraft { text: string; notNormal: boolean }

/** A result as typed. What does not fit its kind is kept while another is chosen, and never sent. */
export interface ResultDraft {
  name: string;
  kind: ResultKind | null;
  unit: string;
  criticalLow: string;
  criticalHigh: string;
  ranges: RangeDraft[];
  answers: AnswerDraft[];
}

export interface TestDraft {
  specimen: SpecimenType | null;
  sensitive: Category | null;
  /** In the order the result slip prints them. */
  results: ResultDraft[];
}

export const emptyRange = (): RangeDraft => ({ who: "any", from: "", fromUnit: "years", to: "", toUnit: "years", low: "", high: "" });
export const emptyAnswer = (): AnswerDraft => ({ text: "", notNormal: false });
export const emptyResult = (): ResultDraft => ({ name: "", kind: null, unit: "", criticalLow: "", criticalHigh: "", ranges: [emptyRange()], answers: [emptyAnswer(), emptyAnswer()] });

/** A test with one result, named as the test is, as most are. */
export const emptyTest = (name: string): TestDraft => ({ specimen: null, sensitive: null, results: [{ ...emptyResult(), name }] });

/** What must be put right, by the field's place in what is typed: "results.0.ranges.1.low". */
export type Problems = Record<string, string>;

/** Those of the problems found at the last press that still stand, in their words now: each goes as it is put right, and none is added while typing. */
export function problemsLeft(found: Problems, now: Problems): Problems {
  return Object.fromEntries(Object.entries(now).filter(([place]) => place in found));
}

/** The list with the thing at `at` moved one place earlier: the order the slip prints. */
export function movedUp<Thing>(list: readonly Thing[], at: number): Thing[] {
  if (at <= 0 || at >= list.length)
    return [...list];
  return [...list.slice(0, at - 1), list[at], list[at - 1], ...list.slice(at + 1)];
}

/** Nothing typed in the range at all, so it is left out: a number need have none. */
const untouched = (range: RangeDraft) => [range.from, range.to, range.low, range.high].every(text => text.trim() === "");

// ---------------------------------------------------------------------------
// Checking it
// ---------------------------------------------------------------------------

/** A number typed, or why it is not one: a comma that may be a thousand's is asked for again, never guessed at. */
function numberChecked(typed: string): { value: number | null } | { problem: string } {
  const text = typed.trim();
  if (text === "")
    return { value: null };
  if (mayBeThousands(text))
    return { problem: en.numbers.comma };
  if (tooManyDigits(text))
    return { problem: en.numbers.digits };
  if (!/^-?\d+(?:[.,]\d{1,6})?$/.test(text))
    return { problem: words.problems.number };
  return { value: Number(text.replace(",", ".")) };
}

function ageChecked(typed: string, unit: AgeUnit): { value: number | null } | { problem: string } {
  const text = typed.trim();
  if (text === "")
    return { value: null };
  if (!/^\d{1,5}$/.test(text) || daysOf(Number(text), unit) > OLDEST)
    return { problem: words.problems.age };
  return { value: daysOf(Number(text), unit) };
}

/** Whether two ranges cover a patient in common: the API refuses it, without saying which two. */
function overlap(a: Range, b: Range): boolean {
  return (a.sex === "any" || b.sex === "any" || a.sex === b.sex)
    && a.ageFromDays < (b.ageToDays ?? Infinity)
    && b.ageFromDays < (a.ageToDays ?? Infinity);
}

function rangesChecked(drafts: readonly RangeDraft[], at: string, problems: Problems): Range[] {
  const ranges: { range: Range; place: number }[] = [];
  for (const [place, draft] of drafts.entries()) {
    if (untouched(draft))
      continue;
    const field = (name: string) => `${at}.ranges.${place}.${name}`;
    const before = Object.keys(problems).length;
    const read = (name: "from" | "to" | "low" | "high", checked: { value: number | null } | { problem: string }) => {
      if ("value" in checked)
        return checked.value;
      problems[field(name)] = checked.problem;
      return null;
    };
    const from = read("from", ageChecked(draft.from, draft.fromUnit)) ?? 0;
    const to = read("to", ageChecked(draft.to, draft.toUnit));
    const low = read("low", numberChecked(draft.low));
    const high = read("high", numberChecked(draft.high));
    if (Object.keys(problems).length > before)
      continue;
    if (to !== null && to <= from)
      problems[field("to")] = words.problems.ageOrder;
    if (low === null && high === null)
      problems[field("low")] = words.problems.rangeEmpty;
    else if (low !== null && high !== null && low >= high)
      problems[field("high")] = words.problems.rangeOrder;
    if (Object.keys(problems).length > before)
      continue;
    const range: Range = { sex: draft.who, ageFromDays: from, ageToDays: to, low, high };
    const other = ranges.find(known => overlap(known.range, range));
    if (other)
      problems[field("who")] = words.problems.rangeOverlap(other.place + 1);
    ranges.push({ range, place });
  }
  return ranges.map(one => one.range);
}

function answersChecked(drafts: readonly AnswerDraft[], at: string, problems: Problems): { choices: string[]; abnormalChoices: string[] } {
  const seen = new Set<string>();
  const choices: string[] = [];
  const abnormalChoices: string[] = [];
  for (const [place, draft] of drafts.entries()) {
    const text = draft.text.trim();
    if (text === "")
      continue;
    if (seen.has(text.toLowerCase()))
      problems[`${at}.answers.${place}`] = words.problems.answerTwice;
    seen.add(text.toLowerCase());
    choices.push(text);
    if (draft.notNormal)
      abnormalChoices.push(text);
  }
  if (choices.length < 2) {
    const blank = drafts.findIndex(draft => draft.text.trim() === "");
    problems[`${at}.answers.${Math.max(blank, 0)}`] = words.problems.answersFew;
  }
  return { choices, abnormalChoices };
}

/** A result without the code the API knows it by, which nobody is asked for. */
type Uncoded = { name: string } & (
  | { resultType: "numeric"; unit: string | null; criticalLow: number | null; criticalHigh: number | null; ranges: Range[] }
  | { resultType: "choice"; choices: string[]; abnormalChoices: string[] }
  | { resultType: "text" }
);

/** A result as it would be sent, noting in `problems` what must be put right first. */
function resultChecked(draft: ResultDraft, at: string, taken: readonly string[], problems: Problems): Uncoded | null {
  const name = draft.name.trim();
  if (name === "")
    problems[`${at}.name`] = words.problems.name;
  else if (taken.some(other => other.trim().toLowerCase() === name.toLowerCase()))
    problems[`${at}.name`] = words.problems.nameTwice;
  if (draft.kind === null) {
    problems[`${at}.kind`] = words.problems.kind;
    return null;
  }
  if (draft.kind === "text")
    return { name, resultType: "text" };
  if (draft.kind === "choice")
    return { name, resultType: "choice", ...answersChecked(draft.answers, at, problems) };
  const limit = (field: "criticalLow" | "criticalHigh") => {
    const checked = numberChecked(draft[field]);
    if ("value" in checked)
      return checked.value;
    problems[`${at}.${field}`] = checked.problem;
    return null;
  };
  const [criticalLow, criticalHigh] = [limit("criticalLow"), limit("criticalHigh")];
  if (criticalLow !== null && criticalHigh !== null && criticalLow >= criticalHigh)
    problems[`${at}.criticalHigh`] = words.problems.criticalOrder;
  return { name, resultType: "numeric", unit: draft.unit.trim() || null, criticalLow, criticalHigh, ranges: rangesChecked(draft.ranges, at, problems) };
}

const CODE_MOST = 16;

/** The code the API knows a result by, made from its name: "White cells" is WHITE-CELLS. Unlike any of `taken`. */
export function codeFor(name: string, taken: ReadonlySet<string>): string {
  const plain = name.normalize("NFKD").replace(/[\u0300-\u036F]/g, "").toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-+/, "");
  const cut = (most: number) => plain.slice(0, most).replace(/-+$/, "") || "RESULT";
  let code = cut(CODE_MOST);
  for (let copy = 2; taken.has(code); copy++)
    code = `${cut(CODE_MOST - String(copy).length - 1)}-${copy}`;
  return code;
}

type Checked<Body> = { problems: Problems } | { body: Body };

/** A new test, as it is sent on its item, or what must be put right first. */
export function newTestChecked(itemId: string, draft: TestDraft): Checked<NewTestBody> {
  const problems: Problems = {};
  if (draft.specimen === null)
    problems.specimen = words.problems.specimen;
  const codes = new Set<string>();
  const analytes: NewResultBody[] = [];
  for (const [place, one] of draft.results.entries()) {
    const result = resultChecked(one, `results.${place}`, draft.results.slice(0, place).map(other => other.name), problems);
    if (!result)
      continue;
    const code = codeFor(result.name, codes);
    codes.add(code);
    analytes.push({ code, ...result });
  }
  if (Object.keys(problems).length > 0 || draft.specimen === null)
    return { problems };
  return { body: { billableItemId: itemId, specimenType: draft.specimen, ...(draft.sensitive ? { sensitiveCategory: draft.sensitive } : {}), analytes } };
}

/** The place of a result's fields when it is changed or added alone. */
export const ALONE = "result";

/** One more result for a test, or what must be put right first. */
export function newResultChecked(test: Pick<LabTest, "analytes">, draft: ResultDraft): Checked<NewResultBody> {
  const problems: Problems = {};
  const result = resultChecked(draft, ALONE, test.analytes.map(other => other.name), problems);
  if (Object.keys(problems).length > 0 || !result)
    return { problems };
  return { body: { code: codeFor(result.name, new Set(test.analytes.map(other => other.code))), ...result } };
}

// ---------------------------------------------------------------------------
// Changing a result
// ---------------------------------------------------------------------------

/** A result as it would be typed again. */
export function resultTyped(result: Result): ResultDraft {
  const number = (value: number | null) => (value === null ? "" : asTyped(value));
  return {
    name: result.name,
    kind: result.resultType,
    unit: result.unit ?? "",
    criticalLow: number(result.criticalLow),
    criticalHigh: number(result.criticalHigh),
    ranges: result.ranges.length === 0
      ? [emptyRange()]
      : result.ranges.map((range) => {
          const from = range.ageFromDays === 0 ? null : ageTyped(range.ageFromDays);
          const to = range.ageToDays === null ? null : ageTyped(range.ageToDays);
          return { who: range.sex, from: from?.count ?? "", fromUnit: from?.unit ?? "years", to: to?.count ?? "", toUnit: to?.unit ?? "years", low: number(range.low), high: number(range.high) };
        }),
    answers: (result.choices ?? []).map(text => ({ text, notNormal: result.abnormalChoices?.includes(text) ?? false })),
  };
}

const sameList = (a: readonly string[] | null, b: readonly string[]) => JSON.stringify(a ?? []) === JSON.stringify(b);
const inOrder = (ranges: readonly Range[]) => ranges.map(range => JSON.stringify([range.sex, range.ageFromDays, range.ageToDays, range.low, range.high])).sort();

/** What a change to a result sends: its own fields, and its ranges, which are replaced as a whole; each only when changed. */
export interface ResultChange { body: ResultBody | null; ranges: Range[] | null }

/**
 * What was changed in a result, against `base`, as it was when it was
 * opened: what another person saved meanwhile in a field not touched here
 * is never put back. `others` are the names of the test's other results.
 *
 * `rangesSent` says an earlier press sent ranges and was then refused: they
 * may have been saved before what followed them was, so `base` no longer says
 * what the API holds. The ranges as typed are then always sent.
 */
export function resultChange(base: Result, draft: ResultDraft, others: readonly string[], rangesSent = false): { kind: "nothing" } | { kind: "problems"; problems: Problems } | ({ kind: "change" } & ResultChange) {
  const problems: Problems = {};
  const result = resultChecked({ ...draft, kind: base.resultType }, ALONE, others, problems);
  if (Object.keys(problems).length > 0 || !result)
    return { kind: "problems", problems };
  const body: ResultBody = {};
  let ranges: Range[] | null = null;
  if (result.name !== base.name)
    body.name = result.name;
  if (result.resultType === "numeric") {
    if (result.unit !== base.unit)
      body.unit = result.unit;
    if (result.criticalLow !== base.criticalLow)
      body.criticalLow = result.criticalLow;
    if (result.criticalHigh !== base.criticalHigh)
      body.criticalHigh = result.criticalHigh;
    if (rangesSent || !sameList(inOrder(result.ranges), inOrder(base.ranges)))
      ranges = result.ranges;
  }
  // The answers go with which of them are not normal: each of those must be among them.
  if (result.resultType === "choice" && !(sameList(base.choices, result.choices) && sameList([...base.abnormalChoices ?? []].sort(), [...result.abnormalChoices].sort()))) {
    body.choices = result.choices;
    body.abnormalChoices = result.abnormalChoices;
  }
  const changed = Object.keys(body).length > 0;
  return changed || ranges ? { kind: "change", body: changed ? body : null, ranges } : { kind: "nothing" };
}

// ---------------------------------------------------------------------------
// Changing the test
// ---------------------------------------------------------------------------

/** The specimen and the private mark as chosen; one not chosen is left out, and follows the record. */
export interface TestEdits { specimen?: SpecimenType; sensitive?: Category | null }

/** The edits that still differ from the record. */
export function testEditsLeft(test: Pick<LabTest, "specimenType" | "sensitiveCategory">, edits: TestEdits): TestEdits {
  return {
    ...(edits.specimen !== undefined && edits.specimen !== test.specimenType ? { specimen: edits.specimen } : {}),
    ...(edits.sensitive !== undefined && edits.sensitive !== test.sensitiveCategory ? { sensitive: edits.sensitive } : {}),
  };
}

/** The change to send, or nothing. */
export function testChange(test: Pick<LabTest, "specimenType" | "sensitiveCategory">, edits: TestEdits): TestBody | null {
  const left = testEditsLeft(test, edits);
  if (Object.keys(left).length === 0)
    return null;
  return { ...(left.specimen !== undefined ? { specimenType: left.specimen } : {}), ...(left.sensitive !== undefined ? { sensitiveCategory: left.sensitive } : {}) };
}

// ---------------------------------------------------------------------------
// Reading them
// ---------------------------------------------------------------------------

/** A test with its item, which gives its price and whether it is still on the price list. */
export interface TestListed { test: LabTest; item: PricedItem | null }

/**
 * What the desk lists: the lab items on the price list that are not tests
 * yet, which no doctor can order; the tests in use; and those not, by the
 * lab's choice or because their item is off the price list. By name, those
 * matching what is typed: a word anywhere in the name, or the code.
 */
export function testsListed(items: readonly PricedItem[], tests: readonly LabTest[], find: string): { toSetUp: PricedItem[]; inUse: TestListed[]; notInUse: TestListed[] } {
  const typed = find.trim().toLowerCase();
  const matches = (one: { name: string; code: string }) => one.name.toLowerCase().includes(typed) || one.code.toLowerCase().startsWith(typed);
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  const setUp = new Set(tests.map(test => test.billableItemId));
  const itemOf = new Map(items.map(item => [item.id, item]));
  const listed = tests.filter(matches).sort(byName).map(test => ({ test, item: itemOf.get(test.billableItemId) ?? null }));
  const offered = ({ test, item }: TestListed) => test.isActive && item?.isActive !== false;
  return {
    toSetUp: items.filter(item => item.category === "lab" && item.isActive && !setUp.has(item.id) && matches(item)).sort(byName),
    inUse: listed.filter(offered),
    notInUse: listed.filter(one => !offered(one)),
  };
}

/** Whom a range is for: "Everyone", "Female, 12 years and over". */
export function rangeWho(range: Pick<Range, "sex" | "ageFromDays" | "ageToDays">): string {
  const { ageFromDays: from, ageToDays: to } = range;
  const ages = to === null
    ? from === 0 ? null : words.ageFrom(ageWords(from))
    : from === 0 ? words.ageUnder(ageWords(to)) : words.ageBetween(ageWords(from), ageWords(to));
  return [words.who[range.sex], ages].filter(Boolean).join(", ");
}

/** A range's numbers with their unit: "12 to 16 g/dL". */
export function rangeNumbers(range: Pick<Range, "low" | "high">, unit: string | null): string {
  const [low, high] = [range.low, range.high].map(value => (value === null ? null : asTyped(value)));
  const text = low !== null && high !== null ? words.between(low, high) : low !== null ? words.orMore(low) : words.orLess(high ?? "");
  return unit ? `${text} ${unit}` : text;
}

/** What is critical, in words, or nothing when no limit is set. */
export function criticalWords(result: Pick<Result, "criticalLow" | "criticalHigh" | "unit">): string | null {
  const [low, high] = [result.criticalLow, result.criticalHigh].map(value => (value === null ? null : [asTyped(value), result.unit].filter(Boolean).join(" ")));
  if (low !== null && high !== null)
    return words.criticalBoth(low, high);
  return low !== null ? words.criticalBelow(low) : high !== null ? words.criticalAbove(high) : null;
}

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

const OURS = ["already_a_test", "not_a_lab_item", "code_taken", "last_analyte", "no_analytes", "too_many_analytes", "ranges_overlap"] as const;

/** A refusal in words: the API's about its catalogue, which calls a result an analyte, in the desk's own. */
export function labTestsRefusal(error: unknown): string {
  if (error instanceof ApiError && error.refusal.kind === "refused") {
    const { code } = error.refusal;
    const ours = OURS.find(one => one === code);
    if (ours)
      return words.refusals[ours];
  }
  return failureText(error);
}
