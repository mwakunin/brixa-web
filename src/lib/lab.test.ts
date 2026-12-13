import { describe, expect, it } from "vitest";

import type { AnalyteToGive, LabResult, Specimen, SpecimenTest, ToldDraft, Worklist } from "./lab";

import { en } from "@/strings/en";

import { ApiError } from "./api/refusal";
import {
  askedByWords,
  asListed,
  chosenListed,
  callDay,
  callDayShown,
  checkGroups,
  emptyTold,
  enteredByWords,
  flagShown,
  labRefusalText,
  rangeWords,
  reachWords,
  reasonText,
  rejectedWhy,
  retakeListed,
  retakenBefore,
  releaseLabel,
  testsTyped,
  toldBody,
  toldWords,
  valuesBody,
  valueWords,
  withDay,
} from "./lab";

const me = "m-peter";
const lucy = { membershipId: "m-lucy", name: "Lucy Wambui" };
const peter = { membershipId: me, name: "Peter Njoroge" };

const hgb: AnalyteToGive = { id: "a-hgb", code: "HGB", name: "Haemoglobin", resultType: "numeric", unit: "g/dL", choices: null, required: true, range: { low: 12, high: 16 } };
const comment: AnalyteToGive = { id: "a-comment", code: "COMMENT", name: "Comment", resultType: "text", unit: null, choices: null, required: false, range: null };
const mps: AnalyteToGive = { id: "a-mps", code: "MPS", name: "Malaria parasites", resultType: "choice", unit: null, choices: ["Negative", "Positive"], required: true, range: null };
const added: AnalyteToGive = { id: "a-mcv", code: "MCV", name: "Mean cell volume", resultType: "numeric", unit: "fL", choices: null, required: false, range: null };

const test = (orderItemId: string, name: string, analytes: AnalyteToGive[]): SpecimenTest => ({ orderItemId, code: name.toUpperCase(), name, unpaid: false, analytes, result: null });
const fbc = test("i-fbc", "Full blood count", [hgb, comment, added]);
const mrdt = test("i-mrdt", "Malaria rapid test", [mps]);

function result(over: Partial<LabResult>): LabResult {
  return {
    id: "r-1",
    orderId: "o-1",
    encounterId: "e-1",
    patient: { id: "p-1", name: "Amina Njeri", opNumber: "OP-000412", sex: "female", ageYears: 29 },
    requestedBy: { name: "Daniel Kamau", facility: null },
    orderItemId: "i-fbc",
    specimenId: "s-1",
    accessionNumber: "L-20261129-017",
    code: "FBC",
    name: "Full blood count",
    version: 1,
    correctionReason: null,
    status: "entered",
    enteredAt: "2026-11-29T07:02:00.000Z",
    enteredBy: lucy,
    releasedAt: null,
    releaseReason: null,
    verifiedAt: null,
    verifiedBy: null,
    hasCritical: false,
    told: null,
    values: [],
    ...over,
  };
}

describe("the tests a press sends", () => {
  it("are those with anything typed, in the specimen's order", () => {
    expect(testsTyped([fbc, mrdt], { "a-mps": "Positive" })).toEqual([mrdt]);
    expect(testsTyped([fbc, mrdt], { "a-comment": "  ", "a-mps": "" })).toEqual([]);
    expect(testsTyped([fbc, mrdt], { "a-hgb": "10.9", "a-mps": "Negative" })).toEqual([fbc, mrdt]);
  });

  it("leave out a test with its result in already", () => {
    expect(testsTyped([{ ...mrdt, result: { id: "r-9", status: "entered" } }], { "a-mps": "Positive" })).toEqual([]);
  });
});

describe("what a test's result sends", () => {
  it("is each value typed, a number as a number, with a decimal comma as a point, and nothing for what was left blank", () => {
    expect(valuesBody(fbc, { "a-hgb": " 10,9 ", "a-comment": "" })).toEqual({ ok: true, body: { orderItemId: "i-fbc", values: [{ analyteId: "a-hgb", value: 10.9 }] } });
    expect(valuesBody(fbc, { "a-hgb": "11", "a-comment": " Mild hypochromia ", "a-mcv": "82" })).toEqual({
      ok: true,
      body: { orderItemId: "i-fbc", values: [{ analyteId: "a-hgb", value: 11 }, { analyteId: "a-comment", value: "Mild hypochromia" }, { analyteId: "a-mcv", value: 82 }] },
    });
    expect(valuesBody(mrdt, { "a-mps": "Positive" })).toEqual({ ok: true, body: { orderItemId: "i-mrdt", values: [{ analyteId: "a-mps", value: "Positive" }] } });
  });

  it("asks for each number and choice the test needs, and a number where one is typed", () => {
    expect(valuesBody(fbc, { "a-comment": "Film only" })).toEqual({ ok: false, problems: { "a-hgb": "Type the haemoglobin." } });
    expect(valuesBody(fbc, { "a-hgb": "10.9.1", "a-mcv": "about 80" })).toEqual({ ok: false, problems: { "a-hgb": "Type a number.", "a-mcv": "Type a number." } });
    expect(valuesBody(mrdt, {})).toEqual({ ok: false, problems: { "a-mps": "Choose one." } });
  });
});

describe("a comma in a number", () => {
  it("is a decimal only when it cannot be a thousand: 1,000 is asked for again, never sent as 1", () => {
    for (const typed of ["1,000", "250,000", "12,500", "0,125"])
      expect([typed, valuesBody(fbc, { "a-hgb": typed })]).toEqual([typed, { ok: false, problems: { "a-hgb": "Type it without a comma, and with a point for decimals, such as 10.9." } }]);
    expect(valuesBody(fbc, { "a-hgb": "10,9" })).toMatchObject({ ok: true, body: { values: [{ value: 10.9 }] } });
    expect(valuesBody(fbc, { "a-hgb": "10,25" })).toMatchObject({ ok: true, body: { values: [{ value: 10.25 }] } });
    expect(valuesBody(fbc, { "a-hgb": "1000" })).toMatchObject({ ok: true, body: { values: [{ value: 1000 }] } });
    expect(valuesBody(fbc, { "a-hgb": "1.125" })).toMatchObject({ ok: true, body: { values: [{ value: 1.125 }] } });
    expect(valuesBody(fbc, { "a-hgb": "1,250,000" })).toMatchObject({ ok: false, problems: { "a-hgb": "Type it without a comma, and with a point for decimals, such as 10.9." } });
  });
});

describe("a number with many digits", () => {
  const tooLong = { ok: false, problems: { "a-hgb": "That has too many digits. Check it, and type it again." } };

  it("is asked for again when it could not be sent as it was typed: the screen holds 15 digits, rounds more, and takes a tiny one for 0", () => {
    for (const typed of [`0.${"0".repeat(323)}1`, `-0,${"0".repeat(400)}1`, "123456789012345.6", "10.9000000000000001", "9".repeat(400), `${"0".repeat(20)}1`])
      expect([typed, valuesBody(fbc, { "a-hgb": typed })]).toEqual([typed, tooLong]);
  });

  it("is sent as it was typed up to there, zero included", () => {
    for (const [typed, value] of [["123456789012345", 123456789012345], ["12345678.1234567", 12345678.1234567], ["0.000001", 0.000001], ["0", 0], ["0.00", 0], ["-1.5", -1.5]] as const)
      expect([typed, valuesBody(fbc, { "a-hgb": typed })]).toMatchObject([typed, { ok: true, body: { values: [{ value }] } }]);
  });

  it("with a thousand's comma, is asked for without it first", () => {
    expect(valuesBody(fbc, { "a-hgb": "1,234,567,890,123,456" })).toMatchObject({ ok: false, problems: { "a-hgb": "Type it without a comma, and with a point for decimals, such as 10.9." } });
  });
});

describe("the reason a result is released unverified", () => {
  it("is Alone on duty, or the reason typed, and never one filled in", () => {
    expect(reasonText({ kind: "alone" })).toBe("Alone on duty");
    expect(reasonText({ kind: "other", text: "  Supervisor on leave " })).toBe("Supervisor on leave");
    expect(reasonText({ kind: "other", text: "  " })).toBeNull();
    expect(reasonText(null)).toBeNull();
  });
});

describe("who was told of a critical value", () => {
  const ready: ToldDraft = { name: " Dr Daniel Kamau ", how: "phone", when: { kind: "now", at: "2026-11-29T06:30:00.000Z" } };

  it("is who, how, and the moment Just now was pressed, or the time given, on the day it was given", () => {
    expect(toldBody(ready)).toEqual({ ok: true, told: { name: "Dr Daniel Kamau", how: "phone", at: "2026-11-29T06:30:00.000Z" } });
    // Its time is not known until an answer says it: the API then takes the moment it is told.
    expect(toldBody({ ...ready, when: { kind: "now", at: null } })).toEqual({ ok: true, told: { name: "Dr Daniel Kamau", how: "phone" } });
    expect(toldBody({ ...ready, how: "in_person", when: { kind: "at", time: "09:05", date: "2026-11-29" } })).toEqual({
      ok: true,
      told: { name: "Dr Daniel Kamau", how: "in_person", at: "2026-11-29T09:05:00+03:00" },
    });
  });

  it("works out the day of a time given while the API's was not known, once it is, never by the desk's clock", () => {
    const given = { ...ready, when: { kind: "at" as const, time: "23:58", date: null } };
    expect(toldBody(withDay(given, new Date("2026-12-01T00:03:00+03:00")))).toMatchObject({ ok: true, told: { at: "2026-11-30T23:58:00+03:00" } });
    expect(toldBody(withDay({ ...given, when: { ...given.when, time: "00:01" } }, new Date("2026-12-01T00:03:00+03:00")))).toMatchObject({ ok: true, told: { at: "2026-12-01T00:01:00+03:00" } });
    // Not known yet: asked to wait, or to say just now, which needs no time.
    expect(toldBody(withDay(given, null))).toEqual({ ok: false, problems: { when: "The time could not be checked. Press Just now, or press again in a moment." } });
    expect(toldBody({ ...ready, when: { kind: "now", at: null } })).toMatchObject({ ok: true });
    // One given while it was known keeps its day, known or not.
    expect(toldBody({ ...given, when: { ...given.when, date: "2026-11-29" } })).toMatchObject({ ok: true, told: { at: "2026-11-29T23:58:00+03:00" } });
    expect(toldBody(withDay({ ...given, when: { ...given.when, date: "2026-11-29" } }, new Date("2026-12-01T00:03:00+03:00")))).toMatchObject({ ok: true, told: { at: "2026-11-29T23:58:00+03:00" } });
  });

  it("keeps the day of a time given while the API's was not known, once it is worked out: it is the same call, whenever it is sent again", () => {
    const given = { ...ready, when: { kind: "at" as const, time: "00:01", date: null } };
    expect(withDay(given, null)).toBe(given);
    const dayed = withDay(given, new Date("2026-11-30T23:59:00+03:00"));
    expect(dayed.when).toEqual({ kind: "at", time: "00:01", date: "2026-11-30" });
    expect(withDay(dayed, new Date("2026-12-01T00:03:00+03:00"))).toBe(dayed);
    expect(toldBody(dayed)).toMatchObject({ ok: true, told: { at: "2026-11-30T00:01:00+03:00" } });
    expect(withDay(ready, new Date("2026-12-01T00:03:00+03:00"))).toBe(ready);
    expect(withDay(emptyTold, new Date("2026-12-01T00:03:00+03:00"))).toBe(emptyTold);
  });

  it("asks for each part, and a time of day", () => {
    expect(toldBody(emptyTold)).toEqual({ ok: false, problems: { name: "Say who you told.", how: "Say how you told them.", when: "Say when you told them." } });
    expect(toldBody({ ...ready, when: { kind: "at", time: "25:10", date: "2026-11-29" } })).toEqual({ ok: false, problems: { when: "Give the time as hours and minutes, such as 09:05." } });
  });
});

describe("the day a typed time of a call is on", () => {
  const day = (time: string, now: string) => callDay(time, new Date(now));

  it("is today, for a time that has come, or is a few minutes off", () => {
    expect(day("09:05", "2026-11-30T09:20:00+03:00")).toBe("2026-11-30");
    expect(day("00:00", "2026-11-30T00:00:30+03:00")).toBe("2026-11-30");
    expect(day("09:21", "2026-11-30T09:20:00+03:00")).toBe("2026-11-30");
    // Nairobi's day, whatever the desk's zone: 22:30 in UTC is the next day there.
    expect(day("01:10", "2026-11-29T22:30:00Z")).toBe("2026-11-30");
  });

  it("is yesterday, for a time before midnight given in the hours after it", () => {
    expect(day("23:58", "2026-11-30T00:03:00+03:00")).toBe("2026-11-29");
    expect(day("23:30", "2026-11-30T05:29:00+03:00")).toBe("2026-11-29");
    expect(day("23:58", "2026-12-01T00:03:00+03:00")).toBe("2026-11-30");
    expect(day("23:58", "2027-01-01T00:03:00+03:00")).toBe("2026-12-31");
  });

  it("is today for any other time to come, so a slip is refused and never taken for yesterday's", () => {
    expect(day("10:05", "2026-11-30T09:05:00+03:00")).toBe("2026-11-30");
    expect(day("23:30", "2026-11-30T05:31:00+03:00")).toBe("2026-11-30");
    expect(day("23:58", "2026-11-30T14:00:00+03:00")).toBe("2026-11-30");
  });

  it("is today while what is typed is not a time", () => {
    expect(day("", "2026-11-30T00:03:00+03:00")).toBe("2026-11-30");
    expect(day("25:10", "2026-11-30T00:03:00+03:00")).toBe("2026-11-30");
  });
});

describe("the day shown beside a typed time of a call", () => {
  const shown = (time: string, date: string | null, now: string | null) => callDayShown({ kind: "at", time, date }, now === null ? null : new Date(now));

  it("is none for today's, and yesterday for one before midnight, worked out or as it was given", () => {
    expect([shown("09:05", null, "2026-11-30T09:20:00+03:00"), shown("09:05", "2026-11-30", "2026-11-30T09:20:00+03:00")]).toEqual([null, null]);
    expect([shown("23:58", null, "2026-12-01T00:03:00+03:00"), shown("23:58", "2026-11-30", "2026-12-01T00:03:00+03:00")]).toEqual(["yesterday", "yesterday"]);
  });

  it("is its date when it was given before yesterday: what is sent is never shown as another day's", () => {
    expect(shown("23:58", "2026-11-29", "2026-12-01T00:03:00+03:00")).toBe("29 November");
  });

  it("is its date while the API's time is not known, as what today is cannot be told; none while it has no day", () => {
    expect(shown("23:58", "2026-11-30", null)).toBe("30 November 2026");
    expect(shown("23:58", null, null)).toBeNull();
  });
});

describe("who was told, once recorded", () => {
  const told = (at: string) => toldWords({ name: "Dr Daniel Kamau", how: "phone", at }, "2026-12-01");

  it("is said with its time, and with its day before today", () => {
    expect(told("2026-12-01T07:05:00.000Z")).toBe("Told Dr Daniel Kamau, by phone, at 10:05.");
    expect(told("2026-11-30T20:58:00.000Z")).toBe("Told Dr Daniel Kamau, by phone, yesterday at 23:58.");
    expect(told("2026-11-28T20:58:00.000Z")).toBe("Told Dr Daniel Kamau, by phone, 28 November at 23:58.");
  });
});

describe("the results to check", () => {
  it("are another's to verify and yours saved for a second person, by specimen; yours released are only counted", () => {
    const others = [
      result({ id: "r-1", specimenId: "s-1", enteredBy: lucy }),
      result({ id: "r-2", specimenId: "s-1", enteredBy: lucy, status: "released", code: "MRDT" }),
    ];
    const mine = [
      result({ id: "r-3", specimenId: "s-2", enteredBy: peter }),
      result({ id: "r-4", specimenId: "s-3", enteredBy: peter, status: "released" }),
      result({ id: "r-5", specimenId: "s-3", enteredBy: peter, status: "released" }),
    ];

    const groups = checkGroups([...others, ...mine], me);

    expect(groups.toCheck.map(g => [g.specimenId, g.mode, g.results.map(r => r.id)])).toEqual([
      ["s-1", "verify", ["r-1", "r-2"]],
      ["s-2", "release", ["r-3"]],
    ]);
    expect(groups.waiting).toBe(2);
  });
});

describe("who entered the results to check", () => {
  it("is everyone who did, once each, in the order of their results", () => {
    const of = (...who: { membershipId: string; name: string }[]) => enteredByWords(who.map(enteredBy => result({ enteredBy })));
    expect(of(lucy, lucy)).toBe("entered by Lucy Wambui");
    expect(of(lucy, peter, lucy)).toBe("entered by Lucy Wambui, Peter Njoroge");
    // Two members of one name are two people.
    expect(of(lucy, { membershipId: "m-other", name: "Lucy Wambui" })).toBe("entered by Lucy Wambui, Lucy Wambui");
  });
});

describe("a specimen as the list now has it", () => {
  const specimen = (...tests: SpecimenTest[]): Specimen => ({
    id: "s-1", accessionNumber: "L-1", orderId: "o-1", encounterId: "e-1", urgency: "routine", specimenType: "blood", status: "received", collectedAt: "",
    collectedBy: peter, receivedAt: null, rejectedAt: null, rejectionReason: null, rejectionNote: null, recollectionOf: null,
    patient: { id: "p-1", name: "Amina Njeri", opNumber: "OP-000412", sex: "female", ageYears: 29 }, requestedBy: null, tests,
  });
  const list = (inLab: Specimen[], toVerify: LabResult[]): Worklist => ({ toCollect: [], toRecollect: [], toReceive: [], inLab, toVerify });
  const known = specimen(fbc, mrdt);
  const malaria = result({ id: "r-mrdt", orderItemId: "i-mrdt" });
  const results = (one: Specimen) => one.tests.map(of => of.result && [of.result.id, of.result.status]);

  it("is the list's, while the list has it", () => {
    const now = specimen({ ...fbc, result: { id: "r-fbc", status: "verified" } }, mrdt);
    expect(asListed(known, list([now], []), true, {})).toBe(now);
  });

  it("chosen to reject, is the list's in the lab or to take again; once rejected here, only rejected, though a list read before it still has it in the lab", () => {
    const inLab = specimen(fbc);
    const rejected = { ...specimen(fbc), status: "rejected" as const };
    const listed = (lab: Specimen[], again: Specimen[]): Worklist => ({ ...list(lab, []), toRecollect: again });
    expect(chosenListed({ kind: "specimen", specimen: known }, listed([inLab], []))).toBe(inLab);
    expect(chosenListed({ kind: "reject", specimen: known }, listed([inLab], []))).toBe(inLab);
    expect(chosenListed({ kind: "reject", specimen: known }, listed([], [rejected]))).toBe(rejected);
    expect(chosenListed({ kind: "reject", specimen: { ...known, status: "rejected" } }, listed([inLab], []))).toBeUndefined();
    expect(chosenListed({ kind: "reject", specimen: { ...known, status: "rejected" } }, listed([], [rejected]))).toBe(rejected);
    expect(chosenListed({ kind: "specimen", specimen: known }, undefined)).toBeUndefined();
  });

  it("has a specimen chosen for its results as the list has it to take again, once it was rejected", () => {
    const rejected = { ...specimen(fbc), status: "rejected" as const };
    expect(retakeListed(known, { toRecollect: [rejected] })).toBe(rejected);
    expect(retakeListed(known, { toRecollect: [] })).toBeUndefined();
    expect(retakeListed(known, undefined)).toBeUndefined();
  });

  it("knows the sample was taken again already only from the API's answer that says so", () => {
    const refusal = (code: string) => new ApiError({ kind: "refused", message: "Refused", code, fields: {} }, 409);
    expect(retakenBefore(refusal("already_recollected"))).toBe(true);
    expect(retakenBefore(refusal("not_rejected"))).toBe(false);
    expect(retakenBefore(new Error("Failed to fetch"))).toBe(false);
  });

  it("once dropped, has each result still to verify, and the rest verified, as every test on it has one", () => {
    expect(results(asListed(known, list([], [result({ id: "r-fbc", orderItemId: "i-fbc", status: "released" })]), true, { "i-mrdt": malaria }))).toEqual([["r-fbc", "released"], ["r-mrdt", "verified"]]);
    // One another desk entered, and a third person verified: it has a result, though this desk never had its id.
    expect(results(asListed(known, list([], [malaria]), true, {}))).toEqual([["", "verified"], ["r-mrdt", "entered"]]);
    expect(results(asListed(known, list([], []), true, { "i-mrdt": malaria }))).toEqual([["", "verified"], ["r-mrdt", "verified"]]);
    expect(results(asListed(specimen({ ...fbc, result: { id: "r-fbc", status: "entered" } }, mrdt), list([], []), true, {}))).toEqual([["r-fbc", "verified"], ["", "verified"]]);
  });

  it("stays as it was known when the list says nothing of it: not read yet, not had it yet, or dropped with no result known, as a rejected one is", () => {
    expect(asListed(known, undefined, true, { "i-mrdt": malaria })).toBe(known);
    expect(asListed(known, list([], []), false, { "i-mrdt": malaria })).toBe(known);
    expect(asListed(known, list([], [result({ specimenId: "s-2", orderItemId: "i-fbc" })]), true, {})).toBe(known);
  });
});

describe("a value as the lab sees it", () => {
  it("says the usual range in words", () => {
    expect(rangeWords({ low: 12, high: 16 })).toBe("usual 12 to 16");
    expect(rangeWords({ low: 150, high: null })).toBe("usual 150 or more");
    expect(rangeWords({ low: null, high: 5.5 })).toBe("usual 5.5 or less");
    expect(rangeWords(null)).toBeNull();
  });

  it("shows the API's flag by word and kind, a critical one as act now", () => {
    expect(flagShown("low")).toEqual({ kind: "range", word: "Low", icon: "down" });
    expect(flagShown("high")).toEqual({ kind: "range", word: "High", icon: "up" });
    expect(flagShown("abnormal")).toEqual({ kind: "range", word: "Not normal", icon: "mark" });
    expect(flagShown("critical_low")).toEqual({ kind: "now", word: "Critical: low", icon: "warning" });
    expect(flagShown("critical_high")).toEqual({ kind: "now", word: "Critical: high", icon: "warning" });
    expect(flagShown(null)).toBeNull();
  });

  it("gives a number with its unit", () => {
    expect(valueWords({ resultType: "numeric", value: 10.9, unit: "g/dL" })).toBe("10.9 g/dL");
    expect(valueWords({ resultType: "numeric", value: 4, unit: null })).toBe("4");
    expect(valueWords({ resultType: "choice", value: "Positive", unit: null })).toBe("Positive");
  });
});

describe("who asked for the tests", () => {
  it("is the clinician, the outside doctor with their facility, or the patient", () => {
    expect(askedByWords({ name: "Daniel Kamau", facility: null })).toBe("Asked for by Daniel Kamau");
    expect(askedByWords({ name: "Dr W. Kamau", facility: "Mji Mpya Clinic" })).toBe("Asked for by Dr W. Kamau, Mji Mpya Clinic");
    expect(askedByWords(null)).toBe("Asked for by the patient");
  });
});

describe("a sample to take again", () => {
  it("asks the clinician who asked for help to reach the patient, and the desks when the tests came from outside", () => {
    expect(reachWords({ name: "Daniel Kamau", facility: null })).toBe("Cannot reach them? Ask Daniel Kamau, a nurse or the front desk to try.");
    expect(reachWords({ name: "Dr W. Kamau", facility: "Mji Mpya Clinic" })).toBe("Cannot reach them? Ask a nurse or the front desk to try.");
    expect(reachWords(null)).toBe("Cannot reach them? Ask a nurse or the front desk to try.");
  });

  it("says why it was rejected: the reason with what was added, or for something else what was typed", () => {
    expect(rejectedWhy({ rejectionReason: "clotted", rejectionNote: null })).toBe("Clotted");
    expect(rejectedWhy({ rejectionReason: "insufficient", rejectionNote: "Half the tube" })).toBe("Not enough: Half the tube");
    expect(rejectedWhy({ rejectionReason: "other", rejectionNote: "Dropped on the floor" })).toBe("Dropped on the floor");
    expect(rejectedWhy({ rejectionReason: "other", rejectionNote: null })).toBe(en.lab.rejections.other);
    expect(rejectedWhy({ rejectionReason: null, rejectionNote: null })).toBe("");
  });
});

describe("the main button", () => {
  it("says how many results go to the doctor", () => {
    expect(releaseLabel(1)).toBe("Release the result to the doctor");
    expect(releaseLabel(2)).toBe("Release both results to the doctor");
    expect(releaseLabel(3)).toBe("Release 3 results to the doctor");
  });
});

describe("a lab refusal", () => {
  it("shows the API's words about the values or the time told, and our own for any other field", () => {
    const invalid = (issues: { path: string; message: string }[]) => new ApiError({ kind: "invalid", issues }, 422);
    expect(labRefusalText(invalid([{ path: "values", message: "Every number and choice of the test needs a value: HGB has none" }]))).toBe("Every number and choice of the test needs a value: HGB has none");
    expect(labRefusalText(invalid([{ path: "told.at", message: "Someone is told before this is recorded, not after" }]))).toBe("Someone is told before this is recorded, not after");
    expect(labRefusalText(invalid([{ path: "values.0.value", message: "Invalid input" }]))).toBe("Some of what was entered is not valid.");
    expect(labRefusalText(new ApiError({ kind: "refused", code: "told_needed", message: "A critical value: record who was told, how and when first", fields: {} }, 409))).toBe("A critical value: record who was told, how and when first");
  });
});
