import { describe, expect, it } from "vitest";

import type { PatientRecord } from "./patients";

import { addedContact, afterProgress, changesAnything, correction, detailsDraft, detailsProblem, emptyContact } from "./correct-details";

const today = "2026-12-14";

const record: PatientRecord = {
  id: "p-1",
  givenName: "Amina",
  middleNames: null,
  familyName: "Njeri",
  sex: "female",
  dateOfBirth: "1997-06-14",
  age: 29,
  phone: "+254712345678",
  dobIsEstimated: false,
  residence: null,
  sameAs: null,
  recordLock: null,
  importedAt: null,
  noPhoneReason: null,
  noIdReason: null,
  unidentified: false,
  smsReminders: true,
  registeredAt: "2026-03-03T06:00:00.000Z",
  numbers: [{ kind: "outpatient", number: "OP-000412", issuedAt: "2026-03-03T06:00:00.000Z" }],
  identifiers: [{ type: "national_id", value: "31204567", addedAt: "2026-03-03T06:00:00.000Z" }],
  contacts: [{ id: "c-1", name: "John Njeri", relationship: "Husband", phone: "+254733111222", idDocument: null, addedAt: "2026-03-03T06:00:00.000Z" }],
};

const draft = detailsDraft(record);

describe("the form to correct a record", () => {
  it("starts as the record is, the phone as it is printed", () => {
    expect(draft).toMatchObject({ givenName: "Amina", middleNames: "", day: "14", month: "6", year: "1997", age: "", phone: "0712 345 678", residence: "" });
    expect(draft.contacts).toEqual([{ id: "c-1", name: "John Njeri", relationship: "Husband", phone: "0733 111 222", idNumber: "" }]);
  });

  it("starts with the age for a birth date worked out from one", () => {
    expect(detailsDraft({ ...record, dobIsEstimated: true, age: 34 })).toMatchObject({ day: "", month: "", year: "", age: "34" });
  });
});

describe("what changed", () => {
  it("is nothing, as the form starts", () => {
    const result = correction(record, draft, today);

    expect(result).toEqual({ ok: true, correction: { details: null, newId: null, contacts: [], newContacts: [] }, changed: [] });
    expect(result.ok && changesAnything(result.correction)).toBe(false);
  });

  it("is only the fields changed, in the words the footer lists them in", () => {
    const result = correction(record, { ...draft, phone: "0712 345 679", residence: " Mlimani village ", middleNames: "Wanjiru" }, today);

    expect(result).toEqual({
      ok: true,
      correction: { details: { middleNames: "Wanjiru", phone: "0712 345 679", residence: "Mlimani village" }, newId: null, contacts: [], newContacts: [] },
      changed: ["the middle names", "the phone number", "where they live"],
    });
  });

  it("clears what was emptied that may be empty: middle names and where they live", () => {
    const result = correction({ ...record, middleNames: "Wanjiru", residence: "Soko" }, { ...draft, middleNames: " ", residence: "" }, today);

    expect(result.ok && result.correction.details).toEqual({ middleNames: null, residence: null });
  });

  it("is a date of birth for an age given, and an age for a date, each sent alone", () => {
    const estimated = { ...record, dobIsEstimated: true, age: 34 };

    expect(correction(estimated, { ...detailsDraft(estimated), age: "", day: "2", month: "3", year: "1992" }, today)).toMatchObject({ ok: true, correction: { details: { dateOfBirth: "1992-03-02" } }, changed: ["the date of birth"] });
    expect(correction(record, { ...draft, day: "", month: "", year: "", age: "30" }, today)).toMatchObject({ ok: true, correction: { details: { estimatedAgeYears: 30 } }, changed: ["the age"] });
    expect(correction(estimated, detailsDraft(estimated), today)).toMatchObject({ ok: true, changed: [] });
    // The worked-out date typed as the real one: no longer estimated.
    expect(correction(estimated, { ...detailsDraft(estimated), age: "", day: "14", month: "6", year: "1997" }, today)).toMatchObject({ ok: true, correction: { details: { dateOfBirth: "1997-06-14" } } });
  });

  it("names someone registered unidentified once their name is given", () => {
    const unknown = { ...record, givenName: "Unknown", familyName: "Male", unidentified: true };

    expect(correction(unknown, { ...detailsDraft(unknown), givenName: "Juma", familyName: "Otieno" }, today)).toMatchObject({
      ok: true,
      correction: { details: { givenName: "Juma", familyName: "Otieno", unidentified: false } },
    });
    expect(correction(unknown, { ...detailsDraft(unknown), sex: "male" }, today)).toMatchObject({ ok: true, correction: { details: { sex: "male" } } });
  });

  it("is a new ID number, sent on its own; until one is added, why there is none may be put right", () => {
    expect(correction(record, { ...draft, newIdType: "passport", newIdNumber: " A123 " }, today)).toMatchObject({ ok: true, correction: { details: null, newId: { type: "passport", value: "A123" } }, changed: ["a new ID number"] });
    const none = { ...record, identifiers: [], noIdReason: "not_carried" as const };

    expect(correction(none, { ...detailsDraft(none), noId: "none_held" }, today)).toMatchObject({ ok: true, correction: { details: { noIdReason: "none_held" } }, changed: ["why there is no ID"] });
    expect(correction(none, { ...detailsDraft(none), noId: "none_held", newIdNumber: "31204567" }, today)).toMatchObject({ ok: true, correction: { details: null, newId: { type: "national_id" } }, changed: ["a new ID number"] });
    expect(correction(record, { ...draft, noId: "none_held" }, today)).toMatchObject({ ok: true, changed: [] });
  });

  it("is a next of kin's changed fields, cleared ones as null, and someone added", () => {
    const result = correction(record, {
      ...draft,
      contacts: [
        { ...draft.contacts[0], relationship: "", phone: "0733 111 223" },
        { ...emptyContact },
        { ...emptyContact, name: "Grace Njeri", relationship: "Sister" },
        { ...emptyContact, name: "Peter Njeri" },
      ],
    }, today);

    expect(result).toMatchObject({
      ok: true,
      correction: {
        contacts: [{ at: 0, id: "c-1", body: { relationship: null, phone: "0733 111 223" } }],
        newContacts: [{ at: 2, body: { name: "Grace Njeri", relationship: "Sister" } }, { at: 3, body: { name: "Peter Njeri" } }],
      },
      changed: ["John Njeri's details", "2 new next of kin"],
    });
  });
});

describe("a press refused part way", () => {
  const typed = {
    ...draft,
    newIdNumber: "A123",
    contacts: [...draft.contacts, { ...emptyContact, name: "Grace Njeri" }, { ...emptyContact, name: "Peter Njeri" }],
  };
  const answer = { ...record, contacts: [...record.contacts, { id: "c-2", name: "Grace Njeri", relationship: null, phone: null, idDocument: null, addedAt: "2026-12-14T06:00:00.000Z" }] };

  it("finds the next of kin just added by the name sent", () => {
    expect(addedContact(typed, answer, "Grace Njeri", [])).toBe("c-2");
    expect(addedContact(typed, answer, "Grace Njeri", ["c-2"])).toBeNull();
    expect(addedContact(typed, answer, "John Njeri", [])).toBeNull();
  });

  it("sends again only what was not saved", () => {
    const after = afterProgress(typed, { idAdded: true, added: [{ at: 1, id: "c-2" }] });

    expect(after.newIdNumber).toBe("");
    expect(after.contacts.map(contact => contact.id)).toEqual(["c-1", "c-2", null]);
    expect(afterProgress(after, { idAdded: true, added: [{ at: 1, id: "c-2" }] })).toEqual(after);
    expect(correction(answer, after, today)).toMatchObject({ ok: true, correction: { newId: null, contacts: [], newContacts: [{ at: 2, body: { name: "Peter Njeri" } }] } });
  });
});

describe("what must be put right before saving", () => {
  it("is a name too short, a date not possible, a phone taken off, or a next of kin with no name, each at its field", () => {
    const result = correction(record, { ...draft, givenName: "A", year: "2099", phone: "", contacts: [{ ...draft.contacts[0], name: "", idNumber: "" }, { ...emptyContact, phone: "0711 000 111" }] }, today);

    expect(result.ok).toBe(false);
    expect(!result.ok && Object.keys(result.problems).sort()).toEqual(["contacts.0.name", "contacts.1.name", "dateOfBirth", "givenName", "phone"]);
  });

  it("is a next of kin's ID number taken off", () => {
    const withId = { ...record, contacts: [{ ...record.contacts[0], idDocument: { type: "national_id" as const, value: "22334455" } }] };

    expect(correction(withId, { ...detailsDraft(withId), contacts: [{ ...detailsDraft(withId).contacts[0], idNumber: "" }] }, today)).toMatchObject({ ok: false, problems: { "contacts.0.idNumber": expect.any(String) } });
  });
});

describe("a field the API did not accept", () => {
  it("is found from the request refused and the path it gave", () => {
    expect(detailsProblem("details", "phone")?.field).toBe("phone");
    expect(detailsProblem("details", "estimatedAgeYears")?.field).toBe("age");
    expect(detailsProblem("details", "residence")?.field).toBe("residence");
    expect(detailsProblem("details", "noIdReason")).toBeNull();
    expect(detailsProblem("newId", "value")?.field).toBe("newIdNumber");
    expect(detailsProblem({ contact: 2 }, "idDocument.value")?.field).toBe("contacts.2.idNumber");
    expect(detailsProblem({ contact: 0 }, "phone")?.field).toBe("contacts.0.phone");
  });
});
