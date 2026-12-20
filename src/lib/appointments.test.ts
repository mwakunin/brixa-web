import { describe, expect, it } from "vitest";

import { type Appointment, appointmentLine, bookableClinics, bookBody, bookedDone, type BookDraft, CANCEL_REASONS, changeable, changeBody, type ChangeDraft, chosenDay, dayBounds, doneTitle, EMPTY_BOOKING, heldPick, NO_DAY, NOTE_MAX, reminderToCome, reviewBounds, reviewDay, reviewFields, standing } from "./appointments";
import { NO_REASON } from "./reasons";

const today = "2026-12-15";
/** 10:00 in Nairobi, on `today`. */
const morning = new Date("2026-12-15T07:00:00.000Z");

const general = { id: "sp-gen", name: "General OPD" };
const dental = { id: "sp-den", name: "Dental clinic" };

function point(overrides: Partial<Parameters<typeof bookableClinics>[0][number]>) {
  return { id: "sp", name: "Clinic", kind: "consultation" as const, consultationItemId: null, sensitiveCategory: null, emergencyArea: false, isActive: true, waiting: 0, ...overrides };
}

function appointment(overrides: Partial<Appointment> = {}): Appointment {
  return {
    id: "a-1",
    patient: { id: "p-1", name: "Amina Njeri", opNumber: "OP-000412", sex: "female", ageYears: 34 },
    servicePoint: { id: "sp-gen", name: "General OPD" },
    clinician: null,
    date: "2026-12-22",
    time: null,
    status: "booked",
    missed: false,
    bookedAt: "2026-12-15T07:00:00.000Z",
    bookedBy: { membershipId: "m-1", name: "Joyce Mwangi" },
    bookedDuring: null,
    encounterId: null,
    ...overrides,
  };
}

describe("the clinics offered", () => {
  it("are the clinics in use: never triage, the emergency area or a clinic retired", () => {
    const offered = bookableClinics([
      point({ id: "triage", kind: "triage" }),
      point({ id: "gen" }),
      point({ id: "emergency", emergencyArea: true }),
      point({ id: "retired", isActive: false }),
      point({ id: "ccc", sensitiveCategory: "hiv" }),
    ]);
    expect(offered.map(clinic => clinic.id)).toEqual(["gen", "ccc"]);
  });
});

describe("the day chosen", () => {
  it.each([
    ["tomorrow", "2026-12-16"],
    ["threeDays", "2026-12-18"],
    ["week", "2026-12-22"],
    ["twoWeeks", "2026-12-29"],
  ] as const)("is counted from Nairobi's today for %s", (when, day) => {
    expect(chosenDay({ when, day: "" }, today)).toEqual({ day });
  });

  it("is the day typed for Another day, from today to a year ahead", () => {
    expect(chosenDay({ when: "another", day: today }, today)).toEqual({ day: today });
    expect(chosenDay({ when: "another", day: "2027-12-15" }, today)).toEqual({ day: "2027-12-15" });
    expect(chosenDay({ when: "another", day: "2026-12-14" }, today)).toEqual({ problem: "Choose a day from today to a year ahead." });
    expect(chosenDay({ when: "another", day: "2027-12-16" }, today)).toEqual({ problem: "Choose a day from today to a year ahead." });
    expect(dayBounds(today)).toEqual({ min: today, max: "2027-12-15" });
  });

  it("asks for a day when none was chosen, or none typed, or one that is not a day", () => {
    expect(chosenDay(NO_DAY, today)).toEqual({ problem: "Choose the day." });
    expect(chosenDay({ when: "another", day: "" }, today)).toEqual({ problem: "Type the day, or choose it from the calendar." });
    expect(chosenDay({ when: "another", day: "2027-02-30" }, today)).toEqual({ problem: "Type the day, or choose it from the calendar." });
  });
});

describe("booking", () => {
  const withPhone = { id: "p-1", phone: "+254712345678", smsReminders: true };
  const ready: BookDraft = { clinicId: "sp-gen", pick: { when: "week", day: "" }, phoneChecked: "+254712345678" };
  const waitForTexts = "The answer about texts is not saved yet: wait for it, or try it again.";

  it("sends the clinic and the day, with the clinic's name and the answer about texts kept for the Done", () => {
    expect(bookBody(ready, withPhone, [general, dental], today, false, morning)).toEqual({
      ok: true,
      body: { patientId: "p-1", servicePointId: "sp-gen", date: "2026-12-22", clinic: "General OPD", texts: true },
    });
  });

  it("asks for everything missing at once", () => {
    expect(bookBody(EMPTY_BOOKING, { ...withPhone, smsReminders: null }, [general], today, false, morning)).toEqual({
      ok: false,
      problems: {
        clinic: "Choose the clinic.",
        day: "Choose the day.",
        phone: "Check the phone number with the patient first.",
        texts: "Ask whether the patient wants reminder texts first.",
      },
    });
  });

  it("asks for the clinic again when the one chosen is no longer offered", () => {
    expect(bookBody(ready, withPhone, [dental], today, false, morning)).toEqual({ ok: false, problems: { clinic: "Choose the clinic." } });
  });

  it("asks to check the number again once it has changed since it was checked", () => {
    expect(bookBody(ready, { ...withPhone, phone: "+254722000111" }, [general], today, false, morning)).toEqual({ ok: false, problems: { phone: "Check the phone number with the patient first." } });
  });

  it("books with either answer about texts, and asks nothing about a phone or texts of a patient with no phone", () => {
    expect(bookBody(ready, { ...withPhone, smsReminders: false }, [general], today, false, morning)).toMatchObject({ ok: true, body: { texts: false } });
    expect(bookBody({ ...ready, phoneChecked: null }, { id: "p-1", phone: null, smsReminders: null }, [general], today, false, morning)).toMatchObject({ ok: true, body: { texts: false } });
  });

  it("says a reminder text goes only while 17:00 the day before, in Nairobi, is still to come: the API queues none after", () => {
    const evening = new Date("2026-12-15T14:00:00.000Z");
    expect([
      reminderToCome(today, morning),
      reminderToCome("2026-12-16", new Date(evening.getTime() - 60_000)),
      reminderToCome("2026-12-16", evening),
      reminderToCome("2026-12-22", evening),
    ]).toEqual([false, true, false, true]);
    expect(bookBody({ ...ready, pick: { when: "another", day: today } }, withPhone, [general], today, false, morning)).toMatchObject({ ok: true, body: { date: today, texts: false } });
  });

  it("says a reminder text goes as the API's answer comes: a booking sent before 17:00 the day before and answered after says none", () => {
    const evening = new Date("2026-12-15T14:00:00.000Z");
    const built = bookBody({ ...ready, pick: { when: "another", day: "2026-12-16" } }, withPhone, [general], today, false, new Date(evening.getTime() - 60_000));
    if (!built.ok)
      throw new Error("The booking has a problem");

    expect(built.body.texts).toBe(true);
    expect([bookedDone(built.body, "2026-12-16", new Date(evening.getTime() - 1_000)), bookedDone(built.body, "2026-12-16", evening)]).toEqual([
      { how: "booked", clinic: "General OPD", date: "2026-12-16", texts: true },
      { how: "booked", clinic: "General OPD", date: "2026-12-16", texts: false },
    ]);
    expect(bookedDone({ ...built.body, texts: false }, "2026-12-22", evening)).toMatchObject({ texts: false });
  });

  it("waits for an answer about texts still being saved, whatever the record says meanwhile", () => {
    expect(bookBody(ready, withPhone, [general], today, true, morning)).toEqual({ ok: false, problems: { texts: waitForTexts } });
    expect(bookBody(ready, { ...withPhone, smsReminders: null }, [general], today, true, morning)).toEqual({ ok: false, problems: { texts: waitForTexts } });
  });
});

describe("a day held for its answer", () => {
  it("is shown as it was chosen while that is still the day sent", () => {
    expect(heldPick({ when: "week", day: "" }, "2026-12-22", today)).toEqual({ when: "week", day: "" });
    expect(heldPick({ when: "another", day: "2026-12-30" }, "2026-12-30", today)).toEqual({ when: "another", day: "2026-12-30" });
  });

  it("is the day sent once midnight has moved the day chosen on, or past", () => {
    expect(heldPick({ when: "tomorrow", day: "" }, "2026-12-16", "2026-12-16")).toEqual({ when: "another", day: "2026-12-16" });
    expect(heldPick({ when: "another", day: "2026-12-15" }, "2026-12-15", "2026-12-16")).toEqual({ when: "another", day: "2026-12-15" });
  });
});

describe("the list", () => {
  it("says where each appointment stands, in words", () => {
    expect(standing(appointment(), today)).toBe("Booked");
    expect(standing(appointment({ date: today }), today)).toBe("Booked for today");
    expect(standing(appointment({ date: "2026-12-10", missed: true }), today)).toBe("Did not come");
    expect(standing(appointment({ status: "checked_in" }), today)).toBe("Came");
    expect(standing(appointment({ status: "cancelled" }), today)).toBe("Cancelled");
  });

  it("names the clinic, who booked a review, and the clinician booked with", () => {
    expect(appointmentLine(appointment())).toBe("General OPD");
    expect(appointmentLine(appointment({ bookedDuring: "e-1", bookedBy: { membershipId: "m-2", name: "Daniel Kamau" } }))).toBe("General OPD · review, booked by Daniel Kamau");
    expect(appointmentLine(appointment({ clinician: { membershipId: "m-2", name: "Daniel Kamau" } }))).toBe("General OPD · with Daniel Kamau");
  });

  it("moves or cancels one still booked, missed too, never one checked in or cancelled", () => {
    expect(changeable(appointment())).toBe(true);
    expect(changeable(appointment({ missed: true }))).toBe(true);
    expect(changeable(appointment({ status: "checked_in" }))).toBe(false);
    expect(changeable(appointment({ status: "cancelled" }))).toBe(false);
  });
});

describe("moving or cancelling", () => {
  const draft = (overrides: Partial<ChangeDraft>): ChangeDraft => ({ appointment: appointment(), how: null, pick: NO_DAY, reason: NO_REASON, ...overrides });

  it("asks what is to change first", () => {
    expect(changeBody(draft({}), today)).toEqual({ ok: false, problems: { how: "Choose whether to move it or cancel it." } });
  });

  it("moves to the day chosen, never to the day it is on", () => {
    expect(changeBody(draft({ how: "move", pick: { when: "twoWeeks", day: "" } }), today)).toEqual({ ok: true, body: { how: "move", appointment: appointment(), date: "2026-12-29" } });
    expect(changeBody(draft({ how: "move", pick: { when: "week", day: "" } }), today)).toEqual({ ok: false, problems: { day: "It is booked for that day already." } });
    expect(changeBody(draft({ how: "move" }), today)).toEqual({ ok: false, problems: { day: "Choose the day." } });
  });

  it("cancels with the reason in words, and what was typed after it", () => {
    expect(changeBody(draft({ how: "cancel", reason: { code: "patient_asked", note: "" } }), today)).toEqual({ ok: true, body: { how: "cancel", appointment: appointment(), reason: "The patient asked" } });
    expect(changeBody(draft({ how: "cancel", reason: { code: "patient_asked", note: " travelling " } }), today)).toMatchObject({ body: { reason: "The patient asked: travelling" } });
    expect(changeBody(draft({ how: "cancel", reason: { code: "other", note: "Moved to Nakuru" } }), today)).toMatchObject({ body: { reason: "Moved to Nakuru" } });
  });

  it("asks why, and for words with Other, a few at least", () => {
    expect(changeBody(draft({ how: "cancel" }), today)).toEqual({ ok: false, problems: { reason: "choose" } });
    expect(changeBody(draft({ how: "cancel", reason: { code: "other", note: " " } }), today)).toEqual({ ok: false, problems: { reason: "say" } });
    expect(changeBody(draft({ how: "cancel", reason: { code: "other", note: "no" } }), today)).toEqual({ ok: false, problems: { reason: "say" } });
  });

  it("fits every reason and the most words typed in the API's line", () => {
    for (const { value } of CANCEL_REASONS) {
      const longest = changeBody(draft({ how: "cancel", reason: { code: value, note: "x".repeat(NOTE_MAX) } }), today);
      expect(longest.ok && longest.body.how === "cancel" && longest.body.reason.length).toBeLessThanOrEqual(200);
    }
  });
});

describe("the record's Done", () => {
  it("says where and when, the day with its weekday", () => {
    expect(doneTitle({ how: "booked", clinic: "General OPD", date: "2026-12-22", texts: true }, today)).toBe("Booked at General OPD for Tuesday 22 December.");
    expect(doneTitle({ how: "moved", clinic: "Dental clinic", date: "2027-01-04" }, today)).toBe("Moved: Dental clinic, now on Monday 4 January 2027.");
    expect(doneTitle({ how: "cancelled", clinic: "General OPD", date: "2026-12-22" }, today)).toBe("Cancelled: General OPD on Tuesday 22 December.");
  });
});

describe("the review the doctor asks for", () => {
  it("asks for none, as it starts, or with both fields emptied", () => {
    expect(reviewDay(null, today)).toEqual({ day: null });
    expect(reviewDay({ by: "days", typed: " " }, today)).toEqual({ day: null });
    expect(reviewDay({ by: "date", typed: "" }, today)).toEqual({ day: null });
  });

  it("counts the days from today, from 1 to a year", () => {
    expect(reviewDay({ by: "days", typed: "7" }, today)).toEqual({ day: "2026-12-22" });
    expect(reviewDay({ by: "days", typed: " 1 " }, today)).toEqual({ day: "2026-12-16" });
    expect(reviewDay({ by: "days", typed: "365" }, today)).toEqual({ day: "2027-12-15" });
    for (const typed of ["0", "366", "1.5", "-3", "a week", "7d"])
      expect(reviewDay({ by: "days", typed }, today)).toEqual({ problem: "Type the days as a whole number, from 1 to 365." });
  });

  it("takes a day from tomorrow to a year ahead", () => {
    expect(reviewDay({ by: "date", typed: "2026-12-16" }, today)).toEqual({ day: "2026-12-16" });
    expect(reviewDay({ by: "date", typed: "2027-12-15" }, today)).toEqual({ day: "2027-12-15" });
    for (const typed of [today, "2026-12-01", "2027-12-16"])
      expect(reviewDay({ by: "date", typed }, today)).toEqual({ problem: "Choose a day from tomorrow to a year ahead." });
    expect(reviewDay({ by: "date", typed: "2026-02-30" }, today)).toEqual({ problem: "Type the day, or choose it from the calendar." });
  });

  it("shows the field typed as typed, and the other the same day once there is one", () => {
    expect(reviewFields(null, today)).toEqual({ days: "", date: "" });
    expect(reviewFields({ by: "days", typed: "14" }, today)).toEqual({ days: "14", date: "2026-12-29" });
    expect(reviewFields({ by: "days", typed: "0" }, today)).toEqual({ days: "0", date: "" });
    expect(reviewFields({ by: "date", typed: "2027-01-04" }, today)).toEqual({ days: "20", date: "2027-01-04" });
    expect(reviewFields({ by: "date", typed: today }, today)).toEqual({ days: "", date: today });
  });

  it("offers the days from tomorrow to a year ahead on the calendar", () => {
    expect(reviewBounds(today)).toEqual({ min: "2026-12-16", max: "2027-12-15" });
  });
});
