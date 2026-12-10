import { describe, expect, it } from "vitest";

import type { Allergy, Consultation, Diagnosis, Note, Order } from "./consultation";

import { withAllergy, withCancelled, withDiagnosis, withMain, withNewDiagnosis, withNote, withOrder, withRecorded, withSigned } from "./consult-answers";

const empty = { allergies: [], notes: [], diagnoses: [], orders: [] } as unknown as Consultation;
const visit = (part: Partial<Consultation>): Consultation => ({ ...empty, ...part });
const note = (over: Partial<Note> = {}) => ({ id: "n-1", status: "draft", plan: "Rest", updatedAt: "2026-12-01T09:00:00.000Z", ...over }) as Note;
const allergy = (over: Partial<Allergy> = {}) => ({ id: "a-1", category: "drug", allergen: "Penicillin", removedAt: null, ...over }) as Allergy;
const diagnosis = (over: Partial<Diagnosis> = {}) => ({ id: "d-1", title: "Malaria", certainty: "provisional", rank: "principal", endedAt: null, ...over }) as Diagnosis;
const order = (items: [string, "ordered" | "done" | "cancelled"][], over: Partial<Order> = {}) => ({ id: "o-1", prescription: null, items: items.map(([id, status]) => ({ id, status })), ...over }) as unknown as Order;
const statuses = (known: Consultation) => known.orders.map(placed => placed.items.map(item => `${item.id} ${item.status}`));

// Each answer may be put into a record read before it was written, or after, or which had it put in already: the
// record's own copy is the newer wherever it can be told to be, and no answer undoes it.
describe("what a write answered, put into the consultation", () => {
  it("an order is added once, and stays as a later read has it", () => {
    const placed = order([["i-1", "ordered"]]);
    expect(withOrder(empty, placed).orders).toEqual([placed]);
    const later = visit({ orders: [order([["i-1", "done"]])] });
    expect(withOrder(later, placed)).toEqual(later);
  });

  it("a procedure recorded is done, and moves no other: each stays as the read has it", () => {
    const answered = order([["i-1", "done"], ["i-2", "ordered"]]);
    expect(statuses(withRecorded(visit({ orders: [order([["i-1", "ordered"], ["i-2", "ordered"]])] }), answered, "i-1"))).toEqual([["i-1 done", "i-2 ordered"]]);
    // The second was recorded since, its answer lost: the read knows.
    expect(statuses(withRecorded(visit({ orders: [order([["i-1", "done"], ["i-2", "done"]])] }), answered, "i-1"))).toEqual([["i-1 done", "i-2 done"]]);
    expect(statuses(withRecorded(visit({ orders: [order([["i-1", "ordered"], ["i-2", "cancelled"]])] }), answered, "i-1"))).toEqual([["i-1 done", "i-2 cancelled"]]);
    expect(withRecorded(empty, answered, "i-1")).toEqual(empty);
  });

  it("a cancel puts in what it cancelled, and undoes nothing a later read moved on", () => {
    const tests = order([["i-1", "cancelled"], ["i-2", "ordered"]]);
    expect(statuses(withCancelled(visit({ orders: [order([["i-1", "ordered"], ["i-2", "ordered"]])] }), tests))).toEqual([["i-1 cancelled", "i-2 ordered"]]);
    // The second was taken since: the read knows.
    expect(statuses(withCancelled(visit({ orders: [order([["i-1", "ordered"], ["i-2", "done"]])] }), tests))).toEqual([["i-1 cancelled", "i-2 done"]]);
    const paper = { documentId: "doc-1", number: "RX-2026-000231", voided: false };
    const prescription = (voided: boolean, items: [string, "ordered" | "done" | "cancelled"][]) => order(items, { prescription: { ...paper, voided } });
    // What was left is cancelled; a medicine given since stays given, and the paper is withdrawn.
    const withdrawn = withCancelled(visit({ orders: [prescription(false, [["m-1", "done"], ["m-2", "ordered"]])] }), prescription(true, [["m-1", "cancelled"], ["m-2", "cancelled"]]));
    expect([statuses(withdrawn), withdrawn.orders[0]!.prescription?.voided]).toEqual([[["m-1 done", "m-2 cancelled"]], true]);
    expect(withCancelled(empty, tests)).toEqual(empty);
  });

  it("a draft's words are the newest by the API's time, and never take back a signature", () => {
    const saved = note({ plan: "Rest and fluids", updatedAt: "2026-12-01T09:00:02.000Z" });
    expect(withNote(empty, saved).notes).toEqual([saved]);
    expect(withNote(visit({ notes: [note()] }), saved).notes).toEqual([saved]);
    const newer = visit({ notes: [note({ plan: "Rest, fluids, and review", updatedAt: "2026-12-01T09:00:04.000Z" })] });
    expect(withNote(newer, saved)).toEqual(newer);
    const signed = visit({ notes: [note({ status: "signed", plan: "Rest and fluids", updatedAt: "2026-12-01T09:00:02.000Z" })] });
    expect(withNote(signed, saved)).toEqual(signed);
    // Others' notes are left as they are.
    expect(withNote(visit({ notes: [note({ id: "n-2" }), note()] }), saved).notes.map(one => one.plan)).toEqual(["Rest", "Rest and fluids"]);
  });

  it("a signature signs the draft, and leaves a note as a later read has it", () => {
    const signed = note({ status: "signed", signedAt: "2026-12-01T09:00:05.000Z" });
    expect(withSigned(visit({ notes: [note()] }), signed).notes).toEqual([signed]);
    const since = visit({ notes: [note({ status: "signed", signedAt: "2026-12-01T09:00:05.000Z", enteredInError: { at: "x" } } as never)] });
    expect(withSigned(since, signed)).toEqual(since);
  });

  it("an allergy is added once, in place of none known, and one since removed stays removed", () => {
    const none = allergy({ id: "a-0", category: "none_known", allergen: null });
    expect(withAllergy(visit({ allergies: [none] }), allergy()).allergies).toEqual([allergy()]);
    expect(withAllergy(visit({ allergies: [allergy()] }), allergy()).allergies).toEqual([allergy()]);
    const removed = visit({ allergies: [allergy({ removedAt: "2026-12-01T09:00:05.000Z" })] });
    expect(withAllergy(removed, allergy())).toEqual(removed);
    // Asked again since, and none: what was removed takes nothing from it.
    const askedAgain = visit({ allergies: [allergy({ removedAt: "2026-12-01T09:00:05.000Z" }), none] });
    expect(withAllergy(askedAgain, allergy())).toEqual(askedAgain);
  });

  it("a diagnosis is added once, the main one before the rest, and stays as a later read has it", () => {
    const other = diagnosis({ id: "d-2", title: "Anaemia" });
    const added = withNewDiagnosis(visit({ diagnoses: [other] }), diagnosis());
    expect(added.diagnoses.map(one => [one.id, one.rank])).toEqual([["d-1", "principal"], ["d-2", "secondary"]]);
    const later = visit({ diagnoses: [other, diagnosis({ rank: "secondary", certainty: "confirmed" })] });
    expect(withNewDiagnosis(later, diagnosis())).toEqual(later);
  });

  it("a confirmation or a ruling out is the diagnosis as answered, at the rank shown, and takes back neither", () => {
    const confirmed = diagnosis({ certainty: "confirmed" });
    expect(withDiagnosis(visit({ diagnoses: [diagnosis({ rank: "secondary" })] }), confirmed).diagnoses).toEqual([diagnosis({ rank: "secondary", certainty: "confirmed" })]);
    const ended = diagnosis({ endedAt: "2026-12-01T09:00:05.000Z" });
    expect(withDiagnosis(visit({ diagnoses: [diagnosis()] }), ended).diagnoses).toEqual([ended]);
    // Ruled out by someone else since it was confirmed.
    expect(withDiagnosis(visit({ diagnoses: [ended] }), confirmed).diagnoses).toEqual([ended]);
    // Confirmed since it was asked about: an older answer does not make it provisional again.
    expect(withDiagnosis(visit({ diagnoses: [confirmed] }), ended).diagnoses).toEqual([{ ...ended, certainty: "confirmed" }]);
    expect(withDiagnosis(empty, confirmed).diagnoses).toEqual([confirmed]);
  });

  it("a main change moves the rank alone, and one since ruled out demotes nothing", () => {
    const other = diagnosis({ id: "d-2" });
    const asSecond = diagnosis({ rank: "secondary", certainty: "confirmed" });
    expect(withMain(visit({ diagnoses: [other, asSecond] }), diagnosis()).diagnoses).toEqual([{ ...asSecond, rank: "principal" }, { ...other, rank: "secondary" }]);
    const ended = diagnosis({ rank: "secondary", endedAt: "2026-12-01T09:00:05.000Z" });
    expect(withMain(visit({ diagnoses: [other, ended] }), diagnosis()).diagnoses.map(one => [one.id, one.rank])).toEqual([["d-2", "principal"], ["d-1", "principal"]]);
  });

  it("is as it was when put in again: nothing is done twice", () => {
    const answered = order([["i-1", "done"], ["i-2", "ordered"]]);
    const changes: ((known: Consultation) => Consultation)[] = [
      known => withOrder(known, order([["i-1", "ordered"], ["i-2", "ordered"]])),
      known => withRecorded(known, answered, "i-1"),
      known => withNote(known, note()),
      known => withSigned(known, note({ status: "signed" })),
      known => withAllergy(known, allergy()),
      known => withNewDiagnosis(known, diagnosis()),
      known => withDiagnosis(known, diagnosis({ certainty: "confirmed" })),
      known => withMain(known, diagnosis()),
    ];
    const start = visit({ notes: [note({ id: "n-9" })], diagnoses: [diagnosis({ id: "d-9" })], allergies: [allergy({ id: "a-9", category: "none_known" })] });
    const all = (known: Consultation) => changes.reduce((now, change) => change(now), known);
    expect(all(all(start))).toEqual(all(start));
  });
});
