import { describe, expect, it } from "vitest";

import type { PatientRecord } from "./patients";

import { ApiError } from "./api/refusal";
import { addedContact, afterProgress, asksWhyNoId, changedSinceOpened, changesAnything, confirmed, contactEdited, contactKept, correction, type CorrectionForm, CorrectionRefused, detailsDraft, detailsProblem, edited, emptyContact, idEdited, idKept, openedForm, refusedAt, seenSince, shownForm, sinceOpened } from "./correct-details";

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
  identifiers: [{ id: "i-1", type: "national_id", value: "31204567", addedAt: "2026-03-03T06:00:00.000Z" }],
  contacts: [{ id: "c-1", name: "John Njeri", relationship: "Husband", phone: "+254733111222", idDocument: null, addedAt: "2026-03-03T06:00:00.000Z" }],
};

const draft = detailsDraft(record);

describe("the form to correct a record", () => {
  it("starts as the record is, the phone as it is printed", () => {
    expect(draft).toMatchObject({ givenName: "Amina", middleNames: "", day: "14", month: "6", year: "1997", age: "", phone: "0712 345 678", residence: "" });
    expect(draft.contacts).toEqual([{ id: "c-1", name: "John Njeri", relationship: "Husband", phone: "0733 111 222", idNumber: "" }]);
    expect(draft.ids).toEqual([{ id: "i-1", type: "national_id", value: "31204567" }]);
  });

  it("starts with the age for a birth date worked out from one", () => {
    expect(detailsDraft({ ...record, dobIsEstimated: true, age: 34 })).toMatchObject({ day: "", month: "", year: "", age: "34" });
  });
});

describe("what changed", () => {
  it("is nothing, as the form starts", () => {
    const result = correction(record, draft, today);

    expect(result).toEqual({ ok: true, correction: { details: null, ids: [], newId: null, contacts: [], newContacts: [] }, changed: [] });
    expect(result.ok && changesAnything(result.correction)).toBe(false);
  });

  it("is only the fields changed, in the words the footer lists them in", () => {
    const result = correction(record, { ...draft, phone: "0712 345 679", residence: " Mlimani village ", middleNames: "Wanjiru" }, today);

    expect(result).toEqual({
      ok: true,
      correction: { details: { middleNames: "Wanjiru", phone: "0712 345 679", residence: "Mlimani village" }, ids: [], newId: null, contacts: [], newContacts: [] },
      changed: ["the middle names", "the phone number", "where they live"],
    });
  });

  it("clears what was emptied that may be empty: middle names and where they live", () => {
    const result = correction({ ...record, middleNames: "Wanjiru", residence: "Soko" }, { ...draft, middleNames: " ", residence: "" }, today);

    expect(result.ok && result.correction.details).toEqual({ middleNames: null, residence: null });
  });

  it("asks for a date for an age put to 0, and lets a baby on file with only an age be corrected without one", () => {
    expect(correction(record, { ...draft, day: "", month: "", year: "", age: "0" }, today)).toMatchObject({ ok: false, problems: { age: expect.stringContaining("choose a date of birth") } });
    const baby = { ...record, dobIsEstimated: true, age: 0 };
    expect(correction(baby, { ...detailsDraft(baby), residence: "Mlimani village" }, today)).toMatchObject({ ok: true, correction: { details: { residence: "Mlimani village" } }, changed: ["where they live"] });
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
    // An SHA number is no identity document: the reason put right goes with it.
    expect(correction(none, { ...detailsDraft(none), noId: "none_held", newIdType: "sha_number", newIdNumber: "SHA-55" }, today)).toMatchObject({ ok: true, correction: { details: { noIdReason: "none_held" }, newId: { type: "sha_number" } }, changed: ["a new ID number", "why there is no ID"] });
    expect(correction(record, { ...draft, noId: "none_held" }, today)).toMatchObject({ ok: true, changed: [] });
  });

  it("is an ID number on file put right in place: its number, its kind or both, sent as a pair", () => {
    const sha = { id: "i-2", type: "sha_number" as const, value: "SHA-55", addedAt: "2026-03-03T06:00:00.000Z" };
    const two = { ...record, identifiers: [...record.identifiers, sha] };
    const typed = detailsDraft(two);

    expect(correction(two, { ...typed, ids: [{ ...typed.ids[0], value: " 31204568 " }, typed.ids[1]] }, today)).toEqual({
      ok: true,
      correction: { details: null, ids: [{ at: 0, id: "i-1", body: { type: "national_id", value: "31204568" }, demotes: false }], newId: null, contacts: [], newContacts: [] },
      changed: ["the National ID on file"],
    });
    expect(changesAnything({ details: null, ids: [{ at: 0, id: "i-1", body: { value: "31204568" }, demotes: false }], newId: null, contacts: [], newContacts: [] })).toBe(true);
    expect(correction(two, { ...typed, ids: [{ ...typed.ids[0], type: "passport" }, { ...typed.ids[1], type: "other", value: "SHA-56" }] }, today)).toMatchObject({
      ok: true,
      correction: { details: null, ids: [{ at: 0, id: "i-1", body: { type: "passport", value: "31204567" } }, { at: 1, id: "i-2", body: { type: "other", value: "SHA-56" } }] },
      changed: ["the National ID on file", "the SHA number on file"],
    });
    // Typed again as it is, with spaces round it: nothing changed.
    expect(correction(two, { ...typed, ids: [{ ...typed.ids[0], value: " 31204567 " }, typed.ids[1]] }, today)).toMatchObject({ ok: true, correction: { ids: [] }, changed: [] });
  });

  it("asks why there is none when the only identity document is corrected to another kind of number, and sends the reason first", () => {
    const toSha = { ...draft, ids: [{ ...draft.ids[0], type: "sha_number" as const }] };

    expect(correction(record, toSha, today)).toMatchObject({ ok: false, problems: { noId: "No identity document would be left on file: choose why there is none." } });
    expect(correction(record, { ...toSha, noId: "not_carried" }, today)).toMatchObject({
      ok: true,
      correction: { details: { noIdReason: "not_carried" }, ids: [{ at: 0, body: { type: "sha_number" } }] },
      changed: ["the National ID on file", "why there is no ID"],
    });
    // A passport added at the same time is a document still.
    expect(correction(record, { ...toSha, newIdType: "passport", newIdNumber: "A123" }, today)).toMatchObject({ ok: true, correction: { details: null } });
  });

  it("asks why there is none while the number being added is empty, as the press does, and not once a document's is typed", () => {
    const toSha = { ...draft, ids: [{ ...draft.ids[0], type: "sha_number" as const }] };

    expect([asksWhyNoId(draft), asksWhyNoId(toSha), asksWhyNoId({ ...toSha, newIdNumber: " " })]).toEqual([false, true, true]);
    expect([asksWhyNoId({ ...toSha, newIdNumber: "31204999" }), asksWhyNoId({ ...toSha, newIdType: "sha_number", newIdNumber: "SHA-9" })]).toEqual([false, true]);
  });

  it("sends a document corrected to another kind of number after the new number and the other corrections: another is on file by then", () => {
    const sha = { id: "i-2", type: "sha_number" as const, value: "SHA-55", addedAt: "2026-03-03T06:00:00.000Z" };
    const two = detailsDraft({ ...record, identifiers: [...record.identifiers, sha] });
    const swapped = { ...two, ids: [{ ...two.ids[0], type: "sha_number" as const }, { ...two.ids[1], type: "passport" as const, value: "A55" }] };

    expect(correction({ ...record, identifiers: [...record.identifiers, sha] }, swapped, today)).toMatchObject({
      ok: true,
      correction: { details: null, ids: [{ at: 0, demotes: true }, { at: 1, demotes: false }] },
    });
    expect(correction(record, { ...draft, ids: [{ ...draft.ids[0], type: "sha_number" }], newIdType: "passport", newIdNumber: "A123" }, today)).toMatchObject({
      ok: true,
      correction: { ids: [{ at: 0, demotes: true }], newId: { type: "passport", value: "A123" } },
    });
    expect(correction(record, { ...draft, ids: [{ ...draft.ids[0], type: "passport" }] }, today)).toMatchObject({ ok: true, correction: { ids: [{ at: 0, demotes: false }] } });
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
    phone: "0712345679",
    newIdNumber: "A123",
    contacts: [{ ...draft.contacts[0], phone: "0733111223" }, { ...emptyContact, name: "Grace Njeri" }, { ...emptyContact, name: "Peter Njeri" }],
  };
  const form: CorrectionForm = { draft: typed, edited: ["phone", "contact.c-1.phone"], saved: [], idSaved: null };
  const grace = { id: "c-2", name: "Grace Njeri", relationship: null, phone: null, idDocument: null, addedAt: "2026-12-14T06:00:00.000Z" };
  const john = { ...record.contacts[0], phone: "+254733111223" };
  const answer = { ...record, phone: "+254712345679", contacts: [john, grace] };
  const sent = correction(record, typed, today);
  const progress = { details: answer, identifiers: [], idAdded: true, contacts: [{ at: 0, contact: john }, { at: 1, contact: grace }] };

  it("finds the next of kin just added by the id the answer names, though another has the same name", () => {
    const another = { ...grace, id: "c-3" };
    expect(addedContact({ ...answer, contacts: [john, grace, another], addedContactId: "c-3" })).toEqual(another);
    expect(addedContact({ ...answer, contacts: [john, another, grace], addedContactId: "c-2" })).toEqual(grace);
    expect(addedContact({ ...answer, addedContactId: "c-9" })).toBeNull();
  });

  it("follows the record in what was saved, so the next press sends only what was not, and lists it all once done", () => {
    if (!sent.ok)
      throw new Error("the correction typed is not valid");
    const after = afterProgress(form, sent.correction, progress);

    expect([after.edited, after.saved]).toEqual([[], ["phone", "contact.c-1.name", "contact.c-1.relationship", "contact.c-1.phone", "contact.c-1.idNumber"]]);
    expect(after.draft.newIdNumber).toBe("");
    expect(after.draft.contacts.map(contact => contact.id)).toEqual(["c-1", "c-2", null]);
    const shown = shownForm(after, detailsDraft(answer));
    expect([shown.phone, shown.contacts[0].phone]).toEqual(["0712 345 679", "0733 111 223"]);
    expect(correction(answer, shown, today)).toMatchObject({ ok: true, correction: { details: null, newId: null, contacts: [], newContacts: [{ at: 2, body: { name: "Peter Njeri" } }] } });
    // The ID number saved is typed no longer, and still listed.
    expect(correction(record, sinceOpened(after, draft), today).changed).toEqual(["the phone number", "a new ID number", "John Njeri's details", "2 new next of kin"]);
  });

  it("never sends again what was saved, once changed at another desk: only a change of the clerk's own", () => {
    if (!sent.ok)
      throw new Error("the correction typed is not valid");
    const after = afterProgress(form, sent.correction, progress);
    const elsewhere = { ...answer, phone: "+254700000002", contacts: [{ ...john, phone: "+254733000000" }, grace] };
    const shown = shownForm(after, detailsDraft(elsewhere));

    expect([shown.phone, shown.contacts[0].phone]).toEqual(["0700 000 002", "0733 000 000"]);
    expect(correction(elsewhere, shown, today)).toMatchObject({ ok: true, correction: { details: null, contacts: [] } });
    const again = edited(after, shown, { phone: "0712 345 679" });
    expect(correction(elsewhere, shownForm(again, detailsDraft(elsewhere)), today)).toMatchObject({ ok: true, correction: { details: { phone: "0712 345 679" } } });
  });

  it("keeps an ID number corrected as saved, and does not send it again", () => {
    // The API keeps a number as it writes them: capitals, no spaces.
    const corrected = { ...record.identifiers[0], value: "31204568" };
    const typedId = idEdited(openedForm(record), draft, 0, { value: "3120 4568" });
    const withPeter = { ...typedId, draft: { ...typedId.draft, contacts: [...typedId.draft.contacts, { ...emptyContact, name: "Peter Njeri" }] } };
    const first = correction(record, shownForm(withPeter, draft), today);
    if (!first.ok)
      throw new Error("the correction typed is not valid");
    const saved = { ...record, identifiers: [corrected] };
    const after = afterProgress(withPeter, first.correction, { details: null, identifiers: [{ at: 0, identifier: corrected }], idAdded: false, contacts: [] });

    expect([after.edited, after.saved, after.draft.ids]).toEqual([[], ["identifier.i-1"], [{ id: "i-1", type: "national_id", value: "31204568" }]]);
    expect(correction(saved, shownForm(after, detailsDraft(saved)), today)).toMatchObject({ ok: true, correction: { ids: [], newContacts: [{ body: { name: "Peter Njeri" } }] } });
    expect(correction(record, sinceOpened(after, draft), today).changed).toEqual(["the National ID on file", "a new next of kin"]);
  });

  it("leaves alone the fields the saved details did not send", () => {
    if (!sent.ok)
      throw new Error("the correction typed is not valid");
    const after = afterProgress({ draft: { ...typed, residence: "typed, not sent" }, edited: ["phone", "residence"], saved: [], idSaved: null }, sent.correction, { details: { ...answer, residence: "Soko" }, identifiers: [], idAdded: false, contacts: [] });

    expect([after.draft.phone, after.draft.residence, after.draft.newIdNumber, after.edited]).toEqual(["0712 345 679", "typed, not sent", "A123", ["residence"]]);
  });
});

describe("a correction made at another desk while the form is open", () => {
  const elsewhere = { ...record, residence: "Soko", phone: "+254700000001", contacts: [{ ...record.contacts[0], relationship: "Brother" }] };
  const opened = openedForm(record);

  it("shows in what the clerk did not change, and is not sent back", () => {
    const typed = contactEdited(edited(opened, draft, { phone: "0712 345 679" }), 0, { name: "John Kamau Njeri" });
    const form = shownForm(typed, detailsDraft(elsewhere));

    expect([form.phone, form.residence]).toEqual(["0712 345 679", "Soko"]);
    expect(form.contacts[0]).toMatchObject({ name: "John Kamau Njeri", relationship: "Brother" });
    expect(correction(elsewhere, form, today)).toMatchObject({ ok: true, correction: { details: { phone: "0712 345 679" }, contacts: [{ at: 0, body: { name: "John Kamau Njeri" } }] } });
    expect(shownForm(contactKept(typed, "c-1"), detailsDraft(elsewhere)).contacts[0]).toMatchObject({ name: "John Njeri", relationship: "Brother" });
  });

  it("keeps a change of the clerk's that puts back what the form opened with", () => {
    const typed = edited(opened, detailsDraft(elsewhere), { residence: "" });

    expect(shownForm(typed, detailsDraft(elsewhere)).residence).toBe("");
    expect(correction(elsewhere, shownForm(typed, detailsDraft(elsewhere)), today)).toMatchObject({ ok: true, correction: { details: { residence: null } } });
  });

  it("takes the date of birth and the age together, a part typed changing the date shown", () => {
    const born = { ...record, dateOfBirth: "1997-03-02" };
    const shown = detailsDraft(born);
    const typed = edited(opened, shown, { year: "1996" });

    expect(shownForm(typed, shown)).toMatchObject({ day: "2", month: "3", year: "1996", age: "" });
    expect(correction(born, shownForm(typed, shown), today)).toMatchObject({ ok: true, correction: { details: { dateOfBirth: "1996-03-02" } } });
    expect(shownForm(opened, detailsDraft({ ...record, dobIsEstimated: true, age: 30 }))).toMatchObject({ day: "", month: "", year: "", age: "30" });
  });

  it("shows an ID number on file as corrected there until the clerk changes it, then as they typed it, its kind and number together", () => {
    const there = { ...record, identifiers: [{ ...record.identifiers[0], type: "passport" as const, value: "A31204567" }] };
    const shown = detailsDraft(there);

    expect(shownForm(opened, shown).ids).toEqual([{ id: "i-1", type: "passport", value: "A31204567" }]);
    const typed = idEdited(opened, shown, 0, { value: "A31204568" });
    expect(shownForm(typed, shown).ids).toEqual([{ id: "i-1", type: "passport", value: "A31204568" }]);
    expect(correction(there, shownForm(typed, shown), today)).toMatchObject({ ok: true, correction: { ids: [{ at: 0, body: { value: "A31204568" } }] } });
    expect(shownForm(idKept(typed, "i-1"), shown).ids).toEqual(shown.ids);
  });

  it("shows an ID number added since it opened after those it showed, and counts it as a document", () => {
    // The passport a press added before a next of kin was refused, or one added at another desk.
    const passport = { id: "i-3", type: "passport" as const, value: "A123", addedAt: "2026-12-14T06:00:00.000Z" };
    const now = { ...record, identifiers: [...record.identifiers, passport] };
    const shown = shownForm(opened, detailsDraft(now));

    expect(shown.ids).toEqual([{ id: "i-1", type: "national_id", value: "31204567" }, { id: "i-3", type: "passport", value: "A123" }]);
    const toSha = idEdited(opened, shown, 0, { type: "sha_number" });
    expect(correction(now, shownForm(toSha, detailsDraft(now)), today)).toMatchObject({ ok: true, correction: { details: null, ids: [{ at: 0, body: { type: "sha_number" } }] } });
  });

  it("keeps a change to an ID number added since it opened, each row where it was, the rest as the record is now", () => {
    const passport = { id: "i-3", type: "passport" as const, value: "A123", addedAt: "2026-12-14T06:00:00.000Z" };
    const birth = { id: "i-4", type: "birth_certificate" as const, value: "B1", addedAt: "2026-12-14T06:00:00.000Z" };
    const now = { ...record, identifiers: [...record.identifiers, passport, birth] };
    const typed = idEdited(opened, shownForm(opened, detailsDraft(now)), 2, { value: "B2" });
    const shown = shownForm(typed, detailsDraft(now));

    expect(shown.ids.map(one => one.value)).toEqual(["31204567", "A123", "B2"]);
    expect(correction(now, shown, today)).toMatchObject({ ok: true, correction: { ids: [{ at: 2, id: "i-4", body: { value: "B2" } }] } });
    const later = { ...now, identifiers: [record.identifiers[0], { ...passport, value: "A124" }, birth] };
    expect(shownForm(typed, detailsDraft(later)).ids.map(one => one.value)).toEqual(["31204567", "A124", "B2"]);
  });

  it("lists a change to an ID number added since it opened in what was saved, though the form opened without it", () => {
    const birth = { id: "i-4", type: "birth_certificate" as const, value: "B1", addedAt: "2026-12-14T06:00:00.000Z" };
    const now = { ...record, identifiers: [...record.identifiers, birth] };
    const typed = idEdited(opened, shownForm(opened, detailsDraft(now)), 1, { value: "B2" });
    const changed = correction(now, shownForm(typed, detailsDraft(now)), today).changed;

    expect([changed.length, changedSinceOpened(record, now, typed, today)]).toEqual([1, changed]);
  });

  it("lists a change to an ID number added since it opened against the number as first seen, over a press that saved it and stopped short", () => {
    const birth = { id: "i-4", type: "birth_certificate" as const, value: "B1", addedAt: "2026-12-14T06:00:00.000Z" };
    const now = { ...record, identifiers: [...record.identifiers, birth] };
    // The form as it opened, with the number as it was first seen.
    const seen = seenSince(record, now);
    expect(seenSince(seen, now)).toBe(seen);
    expect(seenSince(record, record)).toBe(record);
    const typed = idEdited(opened, shownForm(opened, detailsDraft(now)), 1, { value: "B2" });
    const first = correction(now, shownForm(typed, detailsDraft(now)), today);
    if (!first.ok)
      throw new Error("The correction has a problem");
    // B2 is saved, and a next of kin after it refused: the record says B2 now.
    const saved = { ...birth, value: "B2" };
    const later = { ...record, identifiers: [record.identifiers[0]!, saved] };
    const after = afterProgress(typed, first.correction, { details: null, identifiers: [{ at: 1, identifier: saved }], idAdded: false, contacts: [] });

    expect(changedSinceOpened(seenSince(seen, later), later, after, today)).toEqual(first.changed);
    // Against the number as saved, the correction would be lost.
    expect(changedSinceOpened(record, later, after, today)).toEqual([]);
  });

  it("keeps someone being added, and a number being added, as typed", () => {
    const typed = edited(opened, draft, { newIdNumber: "A123", contacts: [...draft.contacts, { ...emptyContact, name: "Grace Njeri" }] });

    expect(shownForm(typed, detailsDraft(elsewhere))).toMatchObject({ newIdNumber: "A123", contacts: [{ relationship: "Brother" }, { id: null, name: "Grace Njeri" }] });
  });
});

describe("a number another patient has, saved anyway", () => {
  it("names the number checked, its kind and its number both, so a half changed meanwhile at another desk is not saved unchecked", () => {
    const typed = idEdited(openedForm(record), draft, 0, { type: "passport" });
    const found = correction(record, shownForm(typed, draft), today);
    if (!found.ok)
      throw new Error("The correction has a problem");

    // Sent as a pair, though only its kind changed: the API checks the number the clerk sees, even one changed at another
    // desk between the read and the save.
    expect(found.correction.ids.map(one => one.body)).toEqual([{ type: "passport", value: "31204567" }]);
    expect(confirmed(found.correction, { step: { identifier: 0 }, sent: { type: "passport", value: "31204567" } }).ids.map(one => one.body)).toEqual([{ type: "passport", value: "31204567", confirmNotDuplicate: true }]);
  });

  it("is the new number as typed, confirmed, with any other correction as it was", () => {
    const typed = edited(openedForm(record), draft, { newIdType: "passport", newIdNumber: "A123", phone: "0712 345 679" });
    const found = correction(record, shownForm(typed, draft), today);
    if (!found.ok)
      throw new Error("The correction has a problem");

    expect(confirmed(found.correction, { step: "newId", sent: { type: "passport", value: "A123" } })).toEqual({ ...found.correction, newId: { type: "passport", value: "A123", confirmNotDuplicate: true } });
  });
});

describe("what must be put right before saving", () => {
  it("is a name too short, a date not possible, a phone taken off, or a next of kin with no name, each at its field", () => {
    const result = correction(record, { ...draft, givenName: "A", year: "2099", phone: "", contacts: [{ ...draft.contacts[0], name: "", idNumber: "" }, { ...emptyContact, phone: "0711 000 111" }] }, today);

    expect(result.ok).toBe(false);
    expect(!result.ok && Object.keys(result.problems).sort()).toEqual(["contacts.0.name", "contacts.1.name", "dateOfBirth", "givenName", "phone"]);
  });

  it("is an ID number on file taken off, at its field", () => {
    expect(correction(record, { ...draft, ids: [{ ...draft.ids[0], value: " " }] }, today)).toMatchObject({ ok: false, problems: { "identifiers.0.value": "Type the right number: an ID number cannot be taken off." }, changed: ["the National ID on file"] });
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
    expect(detailsProblem({ identifier: 1 }, "value")?.field).toBe("identifiers.1.value");
    expect(detailsProblem({ identifier: 0 }, "noIdReason")?.field).toBe("noId");
  });

  it("says a number this record has already at the number corrected, in the API's words", () => {
    const onFile = new ApiError({ kind: "refused", code: "already_on_file", message: "This patient has that number already.", fields: {} }, 409);
    const progress = { details: null, identifiers: [], idAdded: false, contacts: [] };

    expect(refusedAt(new CorrectionRefused(onFile, { identifier: 1 }, progress))).toEqual({ field: "identifiers.1.value", problem: "This patient has that number already." });
    expect(refusedAt(new CorrectionRefused(onFile, "newId", progress))).toBeNull();
  });
});
