import type { LabResult, SpecimenTest } from "@/lib/lab";

import { describe, expect, it } from "vitest";

import { asSent, begun, correctionLine, correctionProblems, draftFor, emptyCorrectDraft, foundStatus, reviewWords, tellWords, unchanged } from "./correction";
import { emptyResultDraft } from "./lab-press";

const test: SpecimenTest = {
  orderItemId: "item-1",
  code: "FBC",
  name: "Full blood count",
  unpaid: false,
  result: { id: "result-1", status: "released" },
  analytes: [
    { id: "hb", code: "HB", name: "Haemoglobin", resultType: "numeric", unit: "g/dL", choices: null, required: true, range: { low: 12, high: 15 } },
    { id: "note", code: "NOTE", name: "Comment", resultType: "text", unit: null, choices: null, required: false, range: null },
  ],
};

const value = (analyteId: string, given: number | string) => ({ analyteId, code: analyteId, name: analyteId, resultType: "numeric" as const, value: given, unit: null, range: null, flag: null });
const from = { values: [value("hb", 10.9)] } as LabResult;
const tests = (...statuses: (LabResult["status"] | null)[]) => statuses.map((status, i) => ({ ...test, orderItemId: `item-${i}`, result: status && { id: `result-${i}`, status } }));

describe("correcting a finished result", () => {
  it("says where a specimen found stands, by the least done of its tests", () => {
    expect([
      foundStatus({ status: "rejected", tests: [] }),
      foundStatus({ status: "received", tests: tests("released", null) }),
      foundStatus({ status: "received", tests: tests("released", "entered") }),
      foundStatus({ status: "received", tests: tests("verified", "verified") }),
      foundStatus({ status: "received", tests: tests("verified", "released") }),
    ]).toEqual(["rejected", "inLab", "saved", "verified", "sent"]);
  });

  it("keeps why as one line: the choice and what was typed, or for Other what was typed", () => {
    expect([
      correctionLine({ code: "typedWrong", note: "" }),
      correctionLine({ code: "repeated", note: " second  run\nagreed " }),
      correctionLine({ code: "other", note: "Analyser fault" }),
    ]).toEqual(["Typed wrong", "Repeated the test: second run agreed", "Analyser fault"]);
  });

  it("finds nothing changed when the values typed are those sent, however the number is written; a value cleared is a change", () => {
    const noted = { values: [value("hb", 10.9), value("note", "Repeated")] } as LabResult;
    expect([
      unchanged(test, { hb: "10.90" }, from),
      unchanged(test, { hb: "10,9", note: "" }, from),
      unchanged(test, { hb: "8.4" }, from),
      unchanged(test, { hb: "10.9", note: "Repeated" }, from),
      unchanged(test, { hb: "" }, from),
      unchanged(test, { hb: "10.9", note: "Repeated" }, noted),
      unchanged(test, { hb: "10.9", note: "" }, noted),
    ]).toEqual([true, true, false, false, false, true, false]);
  });

  it("starts the form from the values sent, a tiny or huge number in full as it would be typed, and finds that unchanged", () => {
    const tiny = { values: [value("hb", 1e-7), value("note", "Repeated")] } as LabResult;
    expect([asSent(tiny), unchanged(test, asSent(tiny), tiny), asSent({ values: [value("hb", 1.5e21)] } as LabResult)])
      .toEqual([{ hb: "0.0000001", note: "Repeated" }, true, { hb: "1500000000000000000000" }]);
  });

  it("keeps what was entered here until the result read is further on, corrected again or verified elsewhere; then begins again from it, unless a press waits", () => {
    const read = (version: number, status: LabResult["status"], hb = 10.9) => ({ id: `r-${version}`, version, status, values: [value("hb", hb)] }) as LabResult;
    const entered = { ...emptyCorrectDraft, test: test.orderItemId, result: { ...emptyResultDraft, typed: { hb: "11.2" }, results: { [test.orderItemId]: read(2, "entered", 11.2) } } };
    const afresh = (hb: string, version = 2, status: LabResult["status"] = "entered") => ({ test: test.orderItemId, why: emptyCorrectDraft.why, result: { ...emptyResultDraft, typed: { hb } }, from: { version, status } });
    expect([
      draftFor(emptyCorrectDraft, { test, result: read(1, "released") }, false),
      draftFor(entered, { test, result: read(2, "entered", 11.2) }, false),
      draftFor(entered, { test, result: read(1, "released") }, false),
      draftFor(entered, { test, result: read(2, "verified", 11.2) }, false),
      draftFor(entered, { test, result: read(3, "entered", 11.5) }, false),
      draftFor(entered, { test, result: read(2, "verified", 11.2) }, true),
      draftFor({ ...entered, result: { ...entered.result, pressing: true } }, { test, result: read(3, "entered", 11.5) }, false).result.pressing,
    ]).toEqual([afresh("10.9", 1, "released"), entered, entered, afresh("11.2", 2, "verified"), afresh("11.5", 3), entered, true]);
  });

  it("begins again when the result a draft began from is overtaken before anything is sent, unless a press waits", () => {
    const read = (version: number, status: LabResult["status"], hb = 10.9) => ({ id: `r-${version}`, version, status, values: [value("hb", hb)] }) as LabResult;
    const typing = begun(test, read(1, "released"));
    const edited = { ...typing, why: { code: "readWrong" as const, note: "" }, result: { ...typing.result, typed: { hb: "8.4" } } };
    expect([
      draftFor(edited, { test, result: read(1, "released") }, false),
      draftFor(edited, { test, result: read(1, "verified") }, false),
      draftFor(edited, { test, result: read(2, "entered", 11.5) }, false),
      draftFor(edited, { test, result: read(2, "entered", 11.5) }, true),
    ]).toEqual([edited, begun(test, read(1, "verified")), begun(test, read(2, "entered", 11.5)), edited]);
  });

  it("keeps what the last press was refused when it begins again: a refusal a later press put away is not shown again", () => {
    const read = (version: number, status: LabResult["status"]) => ({ id: `r-${version}`, version, status, values: [value("hb", 11.2)] }) as LabResult;
    const saved = { ...emptyCorrectDraft, test: test.orderItemId, result: { ...emptyResultDraft, typed: { hb: "11.2" }, refused: "none" as const, results: { [test.orderItemId]: read(2, "entered") } } };
    const refusal = { step: "release" as const, test: test.orderItemId, error: new Error("refused") };
    expect([
      draftFor(saved, { test, result: read(2, "verified") }, false).result.refused,
      draftFor({ ...saved, result: { ...saved.result, refused: refusal } }, { test, result: read(2, "verified") }, false).result.refused,
      draftFor({ ...saved, test: "another" }, { test, result: read(2, "verified") }, false).result.refused,
    ]).toEqual(["none", refusal, null]);
  });

  it("asks why before a correction is sent, and for a change", () => {
    expect([
      correctionProblems(test, { hb: "10.9" }, from, { code: null, note: "" }),
      correctionProblems(test, { hb: "8.4" }, from, { code: "other", note: " " }),
      correctionProblems(test, { hb: "8.4" }, from, { code: "readWrong", note: "" }),
    ]).toEqual([{ why: "choose", unchanged: true }, { why: "say" }, {}]);
  });

  it("names whom to tell: the clinician who asked, the outside doctor, or the patient who asked", () => {
    expect([
      tellWords({ name: "Dr Daniel Kamau", facility: null }, "Amina Njeri"),
      tellWords({ name: "Dr Ruth Otieno", facility: "Mji Clinic" }, "Amina Njeri"),
      tellWords(null, "Amina Njeri"),
    ]).toEqual([
      "Tell Dr Daniel Kamau now if it changes what Amina needs.",
      "Tell Dr Ruth Otieno, Mji Clinic, now if it changes what Amina needs.",
      "Tell Amina now if it changes what they need.",
    ]);
  });

  it("promises the doctor's results to review only for what a clinician here asked for", () => {
    expect([
      reviewWords({ name: "Dr Daniel Kamau", facility: null }, "Amina Njeri"),
      reviewWords({ name: "Dr Ruth Otieno", facility: "Mji Clinic" }, "Amina Njeri"),
      reviewWords(null, "Amina Njeri"),
    ]).toEqual([
      "Every correction goes back on the doctor's results to review, marked Corrected, whether Amina is still here or has gone home.",
      "A result asked for from outside the hospital, or by the patient, goes on no doctor's results to review here: the correction reaches whoever asked only when you tell them.",
      "A result asked for from outside the hospital, or by the patient, goes on no doctor's results to review here: the correction reaches whoever asked only when you tell them.",
    ]);
  });
});
