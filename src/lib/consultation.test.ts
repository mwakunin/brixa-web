import { describe, expect, it } from "vitest";

import type { Allergy, Consultation, Drug, MedicineDraft, Note, Order, PrescriptionBody, Result, Vital } from "./consultation";

import type { Visit } from "./visits";

import { ApiError } from "./api/refusal";

import {
  allergiesShown,
  doseLabel,
  draftFrom,
  drugName,
  drugSearchWord,
  drugsMatching,
  earlierVisits,
  hasWords,
  allergicCodes,
  labNotSent,
  labWaiting,
  lastVisitWords,
  medicineFieldProblem,
  myDraft,
  noteBody,
  orderables,
  prescriptionBody,
  refusedMedicineFields,
  resultBy,
  resultsShown,
  sameNote,
  sendFor,
  sendLabel,
  testStatus,
  vitalsShown,
} from "./consultation";

const nurse = { membershipId: "m-nurse", name: "Grace Achieng" };

function vital(code: Vital["code"], value: number, observedAt = "2026-11-29T06:42:00.000Z", enteredInError: Vital["enteredInError"] = null): Vital {
  return { id: `${code}-${observedAt}`, code, label: code, value, unit: "", observedAt, recordedBy: nurse, enteredInError };
}

describe("today's vital signs in the header", () => {
  it("are the latest standing reading of each, in order, with blood pressure as upper / lower", () => {
    const shown = vitalsShown([
      vital("pulse", 104),
      vital("temperature", 37.9, "2026-11-29T06:30:00.000Z"),
      vital("temperature", 38.4),
      vital("bp_diastolic", 76),
      vital("bp_systolic", 118),
      vital("weight", 62),
      vital("spo2", 97),
    ]);
    expect(shown.map(({ label, value }) => `${label} ${value}`)).toEqual(["Temperature 38.4 °C", "Pulse 104", "Blood pressure 118 / 76", "Oxygen 97 %", "Weight 62 kg"]);
  });

  it("leave out a reading entered in error, and blood pressure with only one of its two", () => {
    const shown = vitalsShown([vital("pulse", 140, "2026-11-29T06:50:00.000Z", { at: "2026-11-29T06:55:00.000Z", reason: "Wrong patient" }), vital("pulse", 96), vital("bp_systolic", 120)]);
    expect(shown.map(({ value }) => value)).toEqual(["96"]);
  });
});

function allergy(category: Allergy["category"], allergen: string | null, removedAt: string | null = null, severity: Allergy["severity"] = null): Allergy {
  return { id: `${category}-${allergen}`, category, allergen, drugCode: null, reaction: null, severity, recordedAt: "2026-11-01T08:00:00.000Z", recordedBy: nurse, removedAt, removalReason: removedAt ? "no_longer_applies" : null };
}

describe("the allergies in the header", () => {
  it("are those standing, with how bad when it was said", () => {
    expect(allergiesShown([allergy("drug", "Penicillin", null, "severe"), allergy("food", "Groundnuts"), allergy("drug", "Sulfa", "2026-11-02T08:00:00.000Z")])).toEqual({ kind: "found", lines: ["Penicillin (severe)", "Groundnuts"] });
  });

  it("are none known, or not asked when nothing stands", () => {
    expect(allergiesShown([allergy("none_known", null)])).toEqual({ kind: "none_known" });
    expect(allergiesShown([allergy("drug", "Sulfa", "2026-11-02T08:00:00.000Z")])).toEqual({ kind: "not_asked" });
  });

  it("are all of those given, where the API gives only those standing", () => {
    expect(allergiesShown([{ category: "drug", allergen: "Penicillin", severity: null }])).toEqual({ kind: "found", lines: ["Penicillin"] });
    expect(allergiesShown([{ category: "none_known", allergen: null, severity: null }])).toEqual({ kind: "none_known" });
  });
});

describe("the last visit in one line", () => {
  const today = "2026-11-29";
  const last = (over: Partial<NonNullable<Consultation["lastVisit"]>>): Consultation["lastVisit"] => ({ encounterId: "e1", startedAt: "2026-03-03T07:00:00.000Z", restricted: false, clinic: "General OPD", diagnoses: ["Acute pharyngitis"], medicines: ["Amoxicillin"], ...over });

  it("says when, where, what was found and what was given", () => {
    expect(lastVisitWords(last({}), today)).toBe("Last visit, 3 March, General OPD: acute pharyngitis, given amoxicillin");
    expect(lastVisitWords(last({ startedAt: "2026-11-28T07:00:00.000Z" }), today)).toBe("Last visit, yesterday, General OPD: acute pharyngitis, given amoxicillin");
  });

  it("says only when and where for a visit with nothing recorded, and nothing for a first visit", () => {
    expect(lastVisitWords(last({ diagnoses: [], medicines: [] }), today)).toBe("Last visit, 3 March, General OPD.");
    expect(lastVisitWords(null, today)).toBeNull();
  });

  it("says a restricted visit is not shown", () => {
    expect(lastVisitWords(last({ restricted: true }), today)).toBe("Last visit, 3 March: not shown to you, as its record is restricted.");
  });
});

function note(over: Partial<Note>): Note {
  return { id: "n1", kind: "consultation", status: "draft", presentingComplaint: null, history: null, examination: null, plan: null, text: null, writtenBy: { membershipId: "m-doctor", name: "Daniel Kamau" }, createdAt: "2026-11-29T07:00:00.000Z", updatedAt: "2026-11-29T07:05:00.000Z", signedAt: null, enteredInError: null, sensitiveCategory: null, addenda: [], ...over };
}

describe("the doctor's note", () => {
  it("is their own draft on the visit, not another's or a signed one", () => {
    const mine = note({ id: "mine" });
    expect(myDraft([note({ id: "signed", status: "signed" }), note({ id: "other", writtenBy: nurse }), mine], "m-doctor")).toBe(mine);
    expect(myDraft([note({ status: "signed" })], "m-doctor")).toBeNull();
  });

  it("starts from the complaint taken at triage, or shows the draft as saved", () => {
    expect(draftFrom(null, "Fever for three days")).toEqual({ presentingComplaint: "Fever for three days", history: "", examination: "", plan: "" });
    expect(draftFrom(note({ plan: "Malaria test" }), "Fever")).toEqual({ presentingComplaint: "", history: "", examination: "", plan: "Malaria test" });
  });

  it("saves each part trimmed, leaving blank parts out, and is the same note whatever the spaces", () => {
    const typed = { presentingComplaint: " Fever ", history: "", examination: "  ", plan: "Malaria test" };
    expect(noteBody(typed)).toEqual({ presentingComplaint: "Fever", plan: "Malaria test" });
    expect(sameNote(typed, { presentingComplaint: "Fever", history: "", examination: "", plan: "Malaria test" })).toBe(true);
    expect(hasWords({ presentingComplaint: " ", history: "", examination: "", plan: "" })).toBe(false);
  });
});

function order(items: Partial<Order["items"][number]>[]): Order {
  return {
    id: "o1",
    encounterId: "e1",
    urgency: "routine",
    indication: null,
    orderedAt: "2026-11-29T07:10:00.000Z",
    orderedBy: null,
    requester: null,
    selfRequested: false,
    enteredBy: nurse,
    prescription: null,
    items: items.map((item, index) => ({ id: `i${index}`, kind: "lab", labTestId: null, billableItemId: null, code: "T", name: "Test", status: "ordered", doneAt: null, cancelledAt: null, cancellationReason: null, amountCents: 30_000, medication: null, ...item })),
  };
}

describe("the lab tests not sent for yet", () => {
  it("are those ordered that the lab has not done, leaving medicines out", () => {
    const shown = labNotSent([order([{ id: "waiting" }, { id: "done", status: "done" }, { id: "cancelled", status: "cancelled" }, { id: "medicine", kind: "medication" }])]);
    expect(shown.map(item => item.id)).toEqual(["waiting"]);
  });
});

const peter = { membershipId: "m-peter", name: "Peter Njoroge" };
const lucy = { membershipId: "m-lucy", name: "Lucy Wambui" };
const today = "2026-12-01";

function result(over: Partial<Result>): Result {
  return {
    id: "r-1", orderId: "o-1", encounterId: "e-1", patient: { id: "p-1", name: "Amina Njeri", opNumber: "OP-000412", sex: "female", ageYears: 29 },
    requestedBy: null, orderItemId: "i-1", specimenId: "s-1", accessionNumber: "L-1", code: "FBC", name: "Full blood count", version: 1, correctionReason: null,
    status: "verified", enteredAt: "2026-12-01T07:40:00.000Z", enteredBy: peter, releasedAt: null, releaseReason: null, verifiedAt: "2026-12-01T07:55:00.000Z",
    verifiedBy: lucy, hasCritical: false, told: null, values: [], ...over,
  };
}
const flagged = (flag: Result["values"][number]["flag"]) => [{ analyteId: "a", code: "A", name: "A", resultType: "numeric" as const, value: 1, unit: null, range: null, flag }];

describe("the results the doctor reads", () => {
  it("are the critical ones first, then those outside the usual range, then the rest by name", () => {
    const shown = resultsShown([
      result({ id: "urine", name: "Urinalysis" }),
      result({ id: "malaria", name: "Malaria rapid test", values: flagged("abnormal") }),
      result({ id: "sugar", name: "Blood sugar" }),
      result({ id: "count", name: "Full blood count", hasCritical: true, values: flagged("critical_low") }),
    ]);
    expect(shown.map(({ id }) => id)).toEqual(["count", "malaria", "sugar", "urine"]);
  });

  it("say who entered each, and who verified it or why it went out alone", () => {
    expect(resultBy(result({}), today)).toBe("Entered by Peter Njoroge, verified by Lucy Wambui at 10:55.");
    expect(resultBy(result({ status: "released", verifiedAt: null, verifiedBy: null, releasedAt: "2026-12-01T07:45:00.000Z", releaseReason: "Alone on duty" }), today))
      .toBe("Entered and released by Peter Njoroge at 10:45, not verified yet: Alone on duty.");
  });

  it("say the day of one from before today, as a visit may run past midnight", () => {
    expect(resultBy(result({ verifiedAt: "2026-11-30T20:55:00.000Z" }), today)).toBe("Entered by Peter Njoroge, verified by Lucy Wambui at 30 November, 23:55.");
  });
});

describe("the lab tests whose result is still to come", () => {
  const items = [{ id: "i-1", status: "done" as const }, { id: "i-2", status: "done" as const }, { id: "i-3" }, { id: "i-4", status: "cancelled" as const }, { id: "i-5", kind: "service" as const, status: "done" as const }];

  it("are those the lab has taken, with no result out; not those still to take, cancelled, or procedures", () => {
    expect(labWaiting([order(items)], [result({ orderItemId: "i-1" })]).map(({ id }) => id)).toEqual(["i-2"]);
    expect(labWaiting([order(items)], []).map(({ id }) => id)).toEqual(["i-1", "i-2"]);
  });

  it("are said to be with the lab, and done only once their result is out", () => {
    const [back, waiting, ordered, cancelled] = order(items).items;
    const results = [result({ orderItemId: "i-1" })];
    expect([back!, waiting!, ordered!, cancelled!].map(item => testStatus(item, results))).toEqual(["Result back", "With the lab: no result yet", "Waiting for the lab", "Cancelled"]);
  });
});

describe("the earlier visits listed", () => {
  it("are the patient's others, newest first, with when, what kind and whom they saw; not today's, nor one cancelled", () => {
    const visit = (id: string, startedAt: string, over: Partial<Visit> = {}): Visit =>
      ({ id, patientId: "p-1", kind: "opd", status: "closed", startedAt, endedAt: null, cancelReason: null, parentEncounterId: null, queue: null, attending: { membershipId: "m-d", name: "Daniel Kamau" }, admission: null, ...over });
    const listed = earlierVisits([
      visit("today", "2026-12-01T06:00:00.000Z", { status: "open" }),
      visit("march", "2026-03-03T06:00:00.000Z"),
      visit("yesterday", "2026-11-30T06:00:00.000Z", { kind: "emergency", attending: null }),
      visit("gone", "2026-10-01T06:00:00.000Z", { status: "cancelled" }),
    ], "today", today);
    expect(listed).toEqual([
      { id: "yesterday", line: "Yesterday · emergency" },
      { id: "march", line: "3 March · outpatient · Daniel Kamau" },
    ]);
  });
});

describe("the tests and procedures the doctor can pick", () => {
  type Test = Parameters<typeof orderables>[0][number];
  type Item = Parameters<typeof orderables>[1][number];
  const test = (id: string, name: string, billableItemId: string, isActive = true) => ({ id, name, billableItemId, isActive }) as Test;
  const item = (id: string, name: string, category: Item["category"], cashPriceCents: number | null, isActive = true): Item => ({ id, code: id.toUpperCase(), name, category, isActive, printedName: null, cashPriceCents });

  it("are the lab's tests and the procedures, found in one search by name, each with its price", () => {
    const items = [item("i-mrdt", "Malaria rapid test", "lab", 30_000), item("i-dress", "Wound dressing", "procedure", 30_000), item("i-suture", "Suturing, minor wound", "procedure", null)];

    expect(orderables([test("t-mrdt", "Malaria rapid test", "i-mrdt")], items)).toEqual([
      { kind: "test", id: "t-mrdt", name: "Malaria rapid test", priceCents: 30_000 },
      { kind: "procedure", id: "i-suture", name: "Suturing, minor wound", priceCents: null },
      { kind: "procedure", id: "i-dress", name: "Wound dressing", priceCents: 30_000 },
    ]);
  });

  it("leave out what is not in use, and imaging and other services", () => {
    const items = [item("i-old", "Old dressing", "procedure", 10_000, false), item("i-xray", "Chest X-ray", "imaging", 150_000), item("i-report", "Medical report", "service", 50_000), item("i-fbc", "Full blood count", "lab", 80_000)];

    expect(orderables([test("t-fbc", "Full blood count", "i-fbc", false)], items)).toEqual([]);
  });

  it("keep one already picked that is no longer in use, so the doctor can still remove it", () => {
    const items = [item("i-old", "Old dressing", "procedure", 10_000, false), item("i-fbc", "Full blood count", "lab", 80_000)];

    expect(orderables([test("t-fbc", "Full blood count", "i-fbc", false)], items, new Set(["i-old", "t-fbc"])).map(one => [one.kind, one.name])).toEqual([
      ["test", "Full blood count"],
      ["procedure", "Old dressing"],
    ]);
  });
});

const drug: Drug = { code: "AL-20-120-TAB", genericName: "Artemether/Lumefantrine", strength: "20 mg/120 mg", form: "Tablet", doseUnit: "tablet", route: "oral", controlledSchedule: null };

function line(over: Partial<MedicineDraft>): MedicineDraft {
  return { line: "l1", drug, doseAmount: "4", frequency: "bd", days: "3", quantity: "", instructions: "", allergyOverride: null, ...over };
}

describe("a medicine on the prescription", () => {
  it("is named by its name, strength and form", () => {
    expect(drugName(drug)).toBe("Artemether/Lumefantrine 20 mg/120 mg, tablet");
  });

  it("is searched for by its first word, and narrowed by the rest against its name, strength and form", () => {
    const tablet = { ...drug, code: "PCM-500-TAB", genericName: "Paracetamol", strength: "500 mg", form: "Tablet" };
    const syrup = { ...drug, code: "PCM-120-SYR", genericName: "Paracetamol", strength: "120 mg per 5ml", form: "Syrup" };
    expect(drugSearchWord("  paracetamol 500 tab ")).toBe("paracetamol");
    expect(drugsMatching([tablet, syrup], "paracetamol 500 tab")).toEqual([tablet]);
    expect(drugsMatching([tablet, syrup], "Paracetamol")).toEqual([tablet, syrup]);
  });

  it("has its dose labelled in its unit", () => {
    expect(doseLabel("tablet")).toBe("Tablets each time");
    expect(doseLabel("mL")).toBe("mL each time");
  });

  it("is sent with its dose, how often and days, and what to tell the patient; the pharmacy works out how many", () => {
    expect(prescriptionBody([line({ doseAmount: "2,5", instructions: " Take with food. " })])).toEqual({ ok: true, body: { items: [{ drugCode: "AL-20-120-TAB", doseAmount: "2.5", frequency: "bd", durationDays: 3, instructions: "Take with food." }] } });
  });

  it("is asked for again when a comma in its dose may be a thousand's, or in how many to give, and never sent as a decimal", () => {
    const comma = "Type it without a comma, and with a point for decimals, such as 10.9.";
    for (const typed of ["1,000", "250,000", "0,125"])
      expect([typed, prescriptionBody([line({ doseAmount: typed })])]).toEqual([typed, { ok: false, problems: { l1: { doseAmount: comma } } }]);
    expect(prescriptionBody([line({ frequency: "prn", days: "", quantity: "1,000" })])).toEqual({ ok: false, problems: { l1: { quantity: comma } } });
    expect(prescriptionBody([line({ doseAmount: "1000" })])).toMatchObject({ ok: true, body: { items: [{ doseAmount: "1000" }] } });
    // Left in the field before the doctor chose another frequency: it is not sent, so it is not asked about.
    expect(prescriptionBody([line({ quantity: "1,000" })])).toMatchObject({ ok: true });
  });

  it("has no days once only, and how many in all when needed", () => {
    expect(prescriptionBody([line({ frequency: "stat", days: "3" })])).toEqual({ ok: true, body: { items: [{ drugCode: "AL-20-120-TAB", doseAmount: "4", frequency: "stat" }] } });
    expect(prescriptionBody([line({ frequency: "prn", days: "", quantity: "10" })])).toEqual({ ok: true, body: { items: [{ drugCode: "AL-20-120-TAB", doseAmount: "4", frequency: "prn", quantity: "10" }] } });
    // Days typed before "when needed" was chosen are hidden, and not sent.
    expect(prescriptionBody([line({ frequency: "prn", days: "999", quantity: "10" })])).toEqual({ ok: true, body: { items: [{ drugCode: "AL-20-120-TAB", doseAmount: "4", frequency: "prn", quantity: "10" }] } });
  });

  it("asks for what is missing at its field, and sends nothing", () => {
    expect(prescriptionBody([line({ doseAmount: "two", frequency: null }), line({ line: "l2", days: "" }), line({ line: "l3", frequency: "prn", quantity: "" })])).toEqual({
      ok: false,
      problems: {
        l1: { doseAmount: "Give the dose as a number, such as 1 or 2.5.", frequency: "Choose how often." },
        l2: { days: "Give the days, from 1 to 365." },
        l3: { quantity: "Give how many in all, as a number." },
      },
    });
  });

  it("carries the reason to prescribe it despite an allergy, once asked for, and asks for one", () => {
    expect(prescriptionBody([line({ allergyOverride: " Tolerated it before " })])).toMatchObject({ ok: true, body: { items: [{ allergyOverride: "Tolerated it before" }] } });
    expect(prescriptionBody([line({ allergyOverride: "" })])).toEqual({ ok: false, problems: { l1: { allergyOverride: "Give the reason, in a few words." } } });
  });

  it("shows a field the API did not accept at that medicine's field, by its place in what was sent", () => {
    const lines = [line({}), line({ line: "l2" }), line({ line: "l3", frequency: "prn" })];
    expect(medicineFieldProblem("items.1.doseAmount", lines)).toMatchObject({ line: "l2", field: "doseAmount" });
    expect(medicineFieldProblem("items.0.quantity", lines)).toMatchObject({ line: "l1", field: "days" });
    expect(medicineFieldProblem("items.2.quantity", lines)).toMatchObject({ line: "l3", field: "quantity" });
    expect(medicineFieldProblem("items.0.route", lines)).toBeNull();
    expect(medicineFieldProblem("items.9.doseAmount", lines)).toBeNull();
  });
});

describe("what the doctor's one button does", () => {
  const on = { picked: 0, notSent: 0, waiting: 0, comeBack: true, medicines: 0, prescribed: false, noteHasWords: true };

  it("orders the tests picked and sends the patient to the lab, prescribing too when medicines are written", () => {
    expect(sendLabel(sendFor({ ...on, picked: 2 }), "Amina")).toBe("Order 2 tests and send Amina to the lab");
    expect(sendLabel(sendFor({ ...on, picked: 1, medicines: 1 }), "Amina")).toBe("Order 1 test, prescribe and send Amina to the lab");
  });

  it("sends the patient to the lab for tests already ordered, without ordering them again", () => {
    expect(sendFor({ ...on, notSent: 2 })).toEqual({ kind: "to_lab", prescribe: false });
    expect(sendLabel(sendFor({ ...on, notSent: 2 }), "Amina")).toBe("Send Amina to the lab");
  });

  it("sends the patient to wait for results still to come, prescribing if medicines are written, the note staying a draft", () => {
    expect(sendFor({ ...on, waiting: 1 })).toEqual({ kind: "wait", prescribe: false });
    expect(sendLabel(sendFor({ ...on, waiting: 1 }), "Amina")).toBe("Send Amina to wait for the results");
    expect(sendLabel(sendFor({ ...on, waiting: 1, medicines: 1 }), "Amina")).toBe("Prescribe and send Amina to wait for the results");
    // Tests to take come first: the patient goes to the lab.
    expect(sendFor({ ...on, waiting: 1, notSent: 1 }).kind).toBe("to_lab");
    expect(sendFor({ ...on, waiting: 1, picked: 1 }).kind).toBe("lab");
  });

  it("with no need to come back for them, sends the patient on as if none were to come", () => {
    expect(sendFor({ ...on, waiting: 1, comeBack: false })).toEqual({ kind: "finish", sign: true });
    expect(sendFor({ ...on, waiting: 1, comeBack: false, medicines: 1 })).toEqual({ kind: "pharmacy", prescribe: true, sign: true });
  });

  it("signs the note, prescribes and sends the patient to the pharmacy", () => {
    expect(sendLabel(sendFor({ ...on, medicines: 1 }), "Amina")).toBe("Sign the note, prescribe and send Amina to the pharmacy");
  });

  it("after a press that prescribed and stopped short, sends the patient to the pharmacy without prescribing again", () => {
    expect(sendLabel(sendFor({ ...on, prescribed: true }), "Amina")).toBe("Sign the note and send Amina to the pharmacy");
    expect(sendLabel(sendFor({ ...on, prescribed: true, noteHasWords: false }), "Amina")).toBe("Send Amina to the pharmacy");
  });

  it("signs the note and finishes, or only finishes when there is no note", () => {
    expect(sendLabel(sendFor(on), "Amina")).toBe("Sign the note and finish with Amina");
    expect(sendLabel(sendFor({ ...on, noteHasWords: false }), "Amina")).toBe("Finish with Amina");
  });
});

describe("a refused prescription, read from its action", () => {
  const sent = { key: "k", body: { items: [] } as PrescriptionBody };
  const lines = [line({}), line({ line: "l2", drug: { ...drug, code: "PCM-500-TAB" } })];

  it("shows a field the API did not accept at that medicine", () => {
    const state = { kind: "refused" as const, action: sent, error: new ApiError({ kind: "invalid", issues: [{ path: "items.1.doseAmount", message: "Invalid" }] }, 422) };
    expect(refusedMedicineFields(state, lines)).toEqual({ l2: { doseAmount: "Not a dose that can be given: check it." } });
    expect(allergicCodes(state)).toEqual([]);
  });

  it("asks for a reason on each medicine the patient is allergic to", () => {
    const state = { kind: "refused" as const, action: sent, error: new ApiError({ kind: "refused", code: "drug_allergy", message: "Allergic", fields: { allergies: [{ drugCode: "PCM-500-TAB", allergen: "Paracetamol" }] } }, 409) };
    expect(allergicCodes(state)).toEqual(["PCM-500-TAB"]);
    expect(refusedMedicineFields(state, lines)).toEqual({});
  });

  it("is nothing while it is sent, done or ready", () => {
    expect(refusedMedicineFields({ kind: "ready" }, lines)).toEqual({});
    expect(allergicCodes({ kind: "sending", action: sent })).toEqual([]);
  });
});
