import { describe, expect, it } from "vitest";

import type { LabTest, Result, ResultDraft, TestDraft } from "./lab-tests";
import type { PricedItem } from "./prices";

import { en } from "@/strings/en";

import { ApiError } from "./api/refusal";
import {
  ageTyped,
  codeFor,
  criticalWords,
  emptyRange,
  emptyResult,
  emptyTest,
  labTestsRefusal,
  movedUp,
  newResultChecked,
  newTestChecked,
  problemsLeft,
  rangeNumbers,
  rangeWho,
  resultChange,
  resultTyped,
  testChange,
  testsListed,
} from "./lab-tests";

const words = en.labTests;
const ITEM = "11111111-1111-4111-8111-111111111111";

const number = (fields: Partial<ResultDraft> = {}): ResultDraft => ({ ...emptyResult(), name: "Haemoglobin", kind: "numeric", unit: "g/dL", ranges: [], ...fields });
const range = (fields: Partial<ReturnType<typeof emptyRange>>) => ({ ...emptyRange(), ...fields });
const test = (...results: ResultDraft[]): TestDraft => ({ specimen: "blood", sensitive: null, results });
const problemsOf = (checked: object) => ("problems" in checked ? checked.problems : null);
const bodyOf = (draft: TestDraft) => {
  const checked = newTestChecked(ITEM, draft);
  if ("problems" in checked)
    throw new Error(JSON.stringify(checked.problems));
  return checked.body;
};
const rangesOf = (...ranges: ReturnType<typeof range>[]) => {
  const [result] = bodyOf(test(number({ ranges }))).analytes;
  return result.resultType === "numeric" ? result.ranges : undefined;
};

const HB: Result = {
  id: "a-hb",
  code: "HB",
  name: "Haemoglobin",
  resultType: "numeric",
  unit: "g/dL",
  choices: null,
  abnormalChoices: null,
  criticalLow: 7,
  criticalHigh: null,
  isActive: true,
  ranges: [
    { sex: "female", ageFromDays: 4383, ageToDays: null, low: 12, high: 16 },
    { sex: "male", ageFromDays: 4383, ageToDays: null, low: 13, high: 17.5 },
    { sex: "any", ageFromDays: 0, ageToDays: 4383, low: 11, high: 14 },
  ],
};
const MPS: Result = { ...HB, id: "a-mps", code: "MPS", name: "Malaria parasites", resultType: "choice", unit: null, criticalLow: null, ranges: [], choices: ["Negative", "Positive"], abnormalChoices: ["Positive"] };

describe("a new test", () => {
  it("starts with one result named as the test, and says each thing missing", () => {
    expect(emptyTest("Malaria test").results.map(one => one.name)).toEqual(["Malaria test"]);
    expect(problemsOf(newTestChecked(ITEM, emptyTest("Malaria test")))).toEqual({ "specimen": words.problems.specimen, "results.0.kind": words.problems.kind });
    expect(problemsOf(newTestChecked(ITEM, test(number({ name: "  " }))))).toEqual({ "results.0.name": words.problems.name });
  });

  it("sends its results in order, each with a code made from its name, and leaves out what does not fit the kind", () => {
    const draft = test(
      number({ criticalLow: "7", ranges: [range({ low: "12", high: "16,5" })] }),
      { ...emptyResult(), name: "Film", kind: "choice", unit: "left over", answers: [{ text: " Normal ", notNormal: false }, { text: "", notNormal: true }, { text: "Abnormal", notNormal: true }] },
      { ...emptyResult(), name: "Comment", kind: "text" },
    );
    expect(bodyOf({ ...draft, sensitive: "hiv" })).toEqual({
      billableItemId: ITEM,
      specimenType: "blood",
      sensitiveCategory: "hiv",
      analytes: [
        { code: "HAEMOGLOBIN", name: "Haemoglobin", resultType: "numeric", unit: "g/dL", criticalLow: 7, criticalHigh: null, ranges: [{ sex: "any", ageFromDays: 0, ageToDays: null, low: 12, high: 16.5 }] },
        { code: "FILM", name: "Film", resultType: "choice", choices: ["Normal", "Abnormal"], abnormalChoices: ["Abnormal"] },
        { code: "COMMENT", name: "Comment", resultType: "text" },
      ],
    });
    expect(bodyOf(draft)).not.toHaveProperty("sensitiveCategory");
  });

  it("refuses two results of one name, however written", () => {
    expect(problemsOf(newTestChecked(ITEM, test(number(), number({ name: "haemoglobin " }))))).toEqual({ "results.1.name": words.problems.nameTwice });
  });

  it("asks for at least two answers, each once", () => {
    const answers = (...texts: string[]) => test({ ...emptyResult(), name: "Film", kind: "choice", answers: texts.map(text => ({ text, notNormal: false })) });
    expect(problemsOf(newTestChecked(ITEM, answers("Positive", "")))).toEqual({ "results.0.answers.1": words.problems.answersFew });
    expect(problemsOf(newTestChecked(ITEM, answers("Positive", "Negative", "positive")))).toEqual({ "results.0.answers.2": words.problems.answerTwice });
  });
});

describe("a number's ranges and limits", () => {
  it("may be none at all: a range left untouched is not sent", () => {
    expect(rangesOf(emptyRange())).toEqual([]);
  });

  it("asks again for a number that may be a thousand's, has too many digits or decimals, or is not one", () => {
    const low = (text: string) => problemsOf(newTestChecked(ITEM, test(number({ ranges: [range({ low: text })] }))));
    expect(low("1,000")).toEqual({ "results.0.ranges.0.low": en.numbers.comma });
    expect(low("1234567890123456")).toEqual({ "results.0.ranges.0.low": en.numbers.digits });
    expect(low("0.1234567")).toEqual({ "results.0.ranges.0.low": words.problems.number });
    expect(low("12-16")).toEqual({ "results.0.ranges.0.low": words.problems.number });
    expect(low("-2")).toBeNull();
  });

  it("asks for a low, a high or both, the low below the high", () => {
    const found = (fields: Partial<ReturnType<typeof emptyRange>>) => problemsOf(newTestChecked(ITEM, test(number({ ranges: [range(fields)] }))));
    expect(found({ from: "12" })).toEqual({ "results.0.ranges.0.low": words.problems.rangeEmpty });
    expect(found({ low: "16", high: "12" })).toEqual({ "results.0.ranges.0.high": words.problems.rangeOrder });
    expect(found({ low: "12", high: "12" })).toEqual({ "results.0.ranges.0.high": words.problems.rangeOrder });
    expect(found({ high: "5" })).toBeNull();
  });

  it("sends ages in days, and asks for ages that are whole, in order, and not past 149 years", () => {
    expect(rangesOf(range({ from: "28", fromUnit: "days", to: "1", toUnit: "years", low: "1" }))).toEqual([{ sex: "any", ageFromDays: 28, ageToDays: 365, low: 1, high: null }]);
    const found = (fields: Partial<ReturnType<typeof emptyRange>>) => problemsOf(newTestChecked(ITEM, test(number({ ranges: [range({ low: "1", ...fields })] }))));
    expect(found({ from: "1.5" })).toEqual({ "results.0.ranges.0.from": words.problems.age });
    expect(found({ to: "150" })).toEqual({ "results.0.ranges.0.to": words.problems.age });
    expect(found({ from: "12", to: "12" })).toEqual({ "results.0.ranges.0.to": words.problems.ageOrder });
    expect(found({ to: "0" })).toEqual({ "results.0.ranges.0.to": words.problems.ageOrder });
    expect(found({ to: "149" })).toBeNull();
  });

  it("says which range covers the same patients: everyone meets both sexes, and one may start on the day another ends", () => {
    const found = (...ranges: ReturnType<typeof range>[]) => problemsOf(newTestChecked(ITEM, test(number({ ranges }))));
    expect(found(range({ who: "female", low: "12" }), range({ who: "male", low: "13" }))).toBeNull();
    expect(found(range({ to: "12", low: "11" }), range({ who: "female", from: "12", low: "12" }), range({ who: "male", from: "12", low: "13" }))).toBeNull();
    expect(found(range({ who: "male", low: "13" }), range({ low: "12" }))).toEqual({ "results.0.ranges.1.who": words.problems.rangeOverlap(1) });
    // The blank one between them is not counted out of its place.
    expect(found(emptyRange(), range({ low: "13" }), range({ from: "5", low: "12" }))).toEqual({ "results.0.ranges.2.who": words.problems.rangeOverlap(2) });
  });

  it("asks for the lower critical limit below the higher", () => {
    expect(problemsOf(newTestChecked(ITEM, test(number({ criticalLow: "20", criticalHigh: "7" }))))).toEqual({ "results.0.criticalHigh": words.problems.criticalOrder });
  });
});

describe("the code a result is known by", () => {
  it("is made from its name, at most 16 letters, and unlike the others", () => {
    expect(codeFor("White cells", new Set())).toBe("WHITE-CELLS");
    expect(codeFor("Hématocrite (%)", new Set())).toBe("HEMATOCRITE");
    expect(codeFor("Mean corpuscular haemoglobin", new Set())).toBe("MEAN-CORPUSCULAR");
    expect(codeFor("Mean corpuscular volume", new Set(["MEAN-CORPUSCULAR"]))).toBe("MEAN-CORPUSCUL-2");
    expect(codeFor("β", new Set())).toBe("RESULT");
    expect(codeFor("γ", new Set(["RESULT"]))).toBe("RESULT-2");
  });
});

describe("ages as typed", () => {
  it("give back exactly the days kept, in the longest unit that does", () => {
    expect([1, 7, 28, 30, 365, 4383].map(ageTyped)).toEqual([
      { count: "1", unit: "days" },
      { count: "1", unit: "weeks" },
      { count: "4", unit: "weeks" },
      { count: "1", unit: "months" },
      { count: "1", unit: "years" },
      { count: "12", unit: "years" },
    ]);
    // Set through the API as 12 years of 365 days: shown as it is, never rounded to 12 years.
    expect(ageTyped(4380)).toEqual({ count: "4380", unit: "days" });
  });
});

describe("changing a result", () => {
  it("opened and saved untouched, changes nothing, whatever order its ranges are in", () => {
    expect(resultChange(HB, resultTyped(HB), [])).toEqual({ kind: "nothing" });
    expect(resultChange({ ...HB, ranges: [...HB.ranges].reverse() }, resultTyped(HB), [])).toEqual({ kind: "nothing" });
    expect(resultChange(MPS, resultTyped(MPS), [])).toEqual({ kind: "nothing" });
    const words365 = { ...HB, ranges: [{ sex: "any" as const, ageFromDays: 4380, ageToDays: null, low: 1e-6, high: null }] };
    expect(resultChange(words365, resultTyped(words365), [])).toEqual({ kind: "nothing" });
  });

  it("sends only what changed: a limit alone, or the ranges as a whole", () => {
    const typed = resultTyped(HB);
    expect(resultChange(HB, { ...typed, criticalLow: "6.5" }, [])).toEqual({ kind: "change", body: { criticalLow: 6.5 }, ranges: null });
    expect(resultChange(HB, { ...typed, criticalLow: "" }, [])).toEqual({ kind: "change", body: { criticalLow: null }, ranges: null });
    expect(resultChange(HB, { ...typed, ranges: [range({ low: "12" })] }, [])).toEqual({ kind: "change", body: null, ranges: [{ sex: "any", ageFromDays: 0, ageToDays: null, low: 12, high: null }] });
    expect(resultChange(HB, { ...typed, ranges: [] }, [])).toEqual({ kind: "change", body: null, ranges: [] });
    // Sent before and maybe saved: put back as they were, they are still sent.
    expect(resultChange(HB, typed, [], true)).toEqual({ kind: "change", body: null, ranges: HB.ranges });
  });

  it("sends the answers with which are not normal", () => {
    const typed = resultTyped(MPS);
    expect(resultChange(MPS, { ...typed, answers: [...typed.answers, { text: "Invalid", notNormal: true }] }, [])).toEqual({ kind: "change", body: { choices: ["Negative", "Positive", "Invalid"], abnormalChoices: ["Positive", "Invalid"] }, ranges: null });
    expect(resultChange(MPS, { ...typed, answers: typed.answers.map(one => ({ ...one, notNormal: false })) }, [])).toEqual({ kind: "change", body: { choices: ["Negative", "Positive"], abnormalChoices: [] }, ranges: null });
  });

  it("finds problems first, under its own place, and refuses another result's name", () => {
    expect(problemsOf(resultChange(HB, { ...resultTyped(HB), name: "White cells" }, ["White cells"]))).toEqual({ "result.name": words.problems.nameTwice });
  });

  it("one more is added under a code the test does not have, retired results counted", () => {
    const has = { analytes: [{ ...HB, code: "PLATELETS", name: "Old count", isActive: false }] };
    expect(newResultChecked(has, { ...emptyResult(), name: "Platelets", kind: "text" })).toEqual({ body: { code: "PLATELETS-2", name: "Platelets", resultType: "text" } });
    expect(problemsOf(newResultChecked(has, { ...emptyResult(), name: "old count", kind: "text" }))).toEqual({ "result.name": words.problems.nameTwice });
  });
});

describe("the test itself", () => {
  it("sends only what was changed, a mark taken off included", () => {
    const kept = { specimenType: "blood", sensitiveCategory: "hiv" } as const;
    expect(testChange(kept, { specimen: "blood", sensitive: "hiv" })).toBeNull();
    expect(testChange(kept, { specimen: "urine" })).toEqual({ specimenType: "urine" });
    expect(testChange(kept, { sensitive: null })).toEqual({ sensitiveCategory: null });
  });
});

describe("the list", () => {
  const item = (id: string, name: string, fields: Partial<PricedItem> = {}) => ({ id, code: id.toUpperCase(), name, category: "lab", isActive: true, cashPriceCents: 100, ...fields }) as PricedItem;
  const made = (id: string, name: string, isActive = true) => ({ id: `t-${id}`, billableItemId: id, code: id.toUpperCase(), name, isActive, analytes: [] }) as unknown as LabTest;
  const items = [item("b", "Urinalysis"), item("a", "Malaria test"), item("c", "Blood count"), item("d", "Old test", { isActive: false }), item("e", "Dressing", { category: "procedure" }), item("f", "Widal", { isActive: false })];
  const names = (find: string) => {
    const listed = testsListed(items, [made("c", "Blood count"), made("f", "Widal")], find);
    return [listed.toSetUp.map(one => one.name), listed.inUse.map(one => one.test.name), listed.notInUse.map(one => one.test.name)];
  };

  it("has the lab items no doctor can order yet, the tests in use, and those not, one off the price list among them", () => {
    expect(names("")).toEqual([["Malaria test", "Urinalysis"], ["Blood count"], ["Widal"]]);
    expect(testsListed(items, [made("c", "Blood count", false)], "").notInUse).toHaveLength(1);
  });

  it("finds by part of a name, or the start of a code", () => {
    expect(names("COUNT")).toEqual([[], ["Blood count"], []]);
    expect(names("b")).toEqual([["Urinalysis"], ["Blood count"], []]);
  });
});

describe("read back in words", () => {
  it("says whom each range is for, and its numbers with their unit", () => {
    expect(HB.ranges.map(one => `${rangeWho(one)}: ${rangeNumbers(one, HB.unit)}`)).toEqual(["Female, 12 years and over: 12 to 16 g/dL", "Male, 12 years and over: 13 to 17.5 g/dL", "Everyone, under 12 years: 11 to 14 g/dL"]);
    expect(rangeWho({ sex: "any", ageFromDays: 1, ageToDays: 28 })).toBe("Everyone, 1 day to under 4 weeks");
    expect([rangeNumbers({ low: 5, high: null }, null), rangeNumbers({ low: null, high: 0.000001 }, "mg/L")]).toEqual(["5 or more", "0.000001 or less mg/L"]);
  });

  it("says what is critical, or nothing", () => {
    expect(criticalWords(HB)).toBe("Critical below 7 g/dL");
    expect(criticalWords({ criticalLow: 2.5, criticalHigh: 6, unit: null })).toBe("Critical below 2.5 or above 6");
    expect(criticalWords(MPS)).toBeNull();
  });
});

describe("small things", () => {
  it("moves a result one place earlier, and the first nowhere", () => {
    expect(movedUp(["a", "b", "c"], 2)).toEqual(["a", "c", "b"]);
    expect(movedUp(["a", "b"], 0)).toEqual(["a", "b"]);
  });

  it("keeps a problem found until it is put right, and adds none while typing", () => {
    expect(problemsLeft({ a: "old", b: "old" }, { b: "now", c: "now" })).toEqual({ b: "now" });
  });

  it("says the API's refusals about its catalogue without its word for a result", () => {
    const refused = (code: string, message: string) => new ApiError({ kind: "refused", code, message, fields: {} });
    expect(labTestsRefusal(refused("last_analyte", "This is the test's last analyte in use"))).toBe(words.refusals.last_analyte);
    expect(labTestsRefusal(refused("answer_in_use", "A specimen still waiting"))).toBe("A specimen still waiting");
  });
});
