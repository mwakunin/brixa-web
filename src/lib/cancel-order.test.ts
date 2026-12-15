import { describe, expect, it } from "vitest";

import type { Progress } from "./consult-press";
import type { Consultation, Order } from "./consultation";

import { ApiError } from "./api/refusal";
import { afterCancelled, cancellablePrescription, cancelledIn, cancellableTest, cancelledWords, cancelOver, cancelProblem, cancelReason, cancelReasons, sameTarget, takenByLab } from "./cancel-order";

const item = (kind: "lab" | "service" | "medication", status: "ordered" | "done" | "cancelled", id = "i-1") => ({ id, kind, status }) as Order["items"][number];
const test = { kind: "test", itemId: "i-1", name: "Urine test" } as const;
const prescription = { kind: "prescription", orderId: "o-1", number: "RX-2026-000231" } as const;

describe("cancelling a test or a prescription", () => {
  it("offers the reasons the staff gave, Something else last", () => {
    expect(cancelReasons("test").map(one => one.label)).toEqual(["Wrong test", "Wrong patient", "Duplicate", "Patient declined or cannot pay", "No longer needed", "Sample not obtainable", "Something else"]);
    expect(cancelReasons("prescription").map(one => one.value)).toEqual(["wrong_medicine", "wrong_dose", "allergy", "declined", "cannot_afford", "out_of_stock", "duplicate", "wrong_patient", "not_needed", "interaction", "other"]);
  });

  it("asks for a reason, and words for Something else", () => {
    expect(cancelProblem({ code: null, note: "" })).toBe("choose");
    expect(cancelProblem({ code: "other", note: " " })).toBe("say");
    expect(cancelProblem({ code: "duplicate", note: "" })).toBeNull();
  });

  it("sends the reason as one line, in the words of the kind cancelled", () => {
    expect(cancelReason("test", { code: "declined", note: "" })).toBe("Patient declined or cannot pay");
    expect(cancelReason("prescription", { code: "declined", note: " Will buy elsewhere " })).toBe("Patient declined: Will buy elsewhere");
    expect(cancelReason("prescription", { code: "not_needed", note: "" })).toBe("Diagnosis changed or no longer needed");
    expect(cancelReason("test", { code: "other", note: "  Sent to the district\nhospital " })).toBe("Sent to the district hospital");
  });

  it("offers a test until the lab takes it, then sends the clinician to the lab", () => {
    expect([cancellableTest(item("lab", "ordered")), cancellableTest(item("lab", "done")), cancellableTest(item("service", "ordered"))]).toEqual([true, false, false]);
    expect(takenByLab(item("lab", "done"), [])).toBe(true);
    expect(takenByLab(item("lab", "done"), [{ orderItemId: "i-1" }])).toBe(false);
    expect(takenByLab(item("lab", "cancelled"), [])).toBe(false);
  });

  it("offers a prescription while something on it is not given and its paper stands", () => {
    const paper = (voided: boolean) => ({ documentId: "doc-1", number: "RX-2026-000231", voided });
    expect(cancellablePrescription({ prescription: paper(false), items: [item("medication", "done"), item("medication", "ordered", "i-2")] })).toBe(true);
    expect(cancellablePrescription({ prescription: paper(false), items: [item("medication", "done")] })).toBe(false);
    expect(cancellablePrescription({ prescription: paper(true), items: [item("medication", "ordered")] })).toBe(false);
    expect(cancellablePrescription({ prescription: null, items: [item("lab", "ordered")] })).toBe(false);
  });

  it("tells one target from another", () => {
    expect([sameTarget(test, { ...test }), sameTarget(test, { ...test, itemId: "i-2" }), sameTarget(test, prescription), sameTarget(prescription, { ...prescription })]).toEqual([true, false, false, true]);
    expect(cancelledWords(test)).toBe("Cancelled: Urine test. It is off the lab's list.");
  });

  it("is over when the API finds nothing left to cancel, not for another refusal", () => {
    const refused = (code: string) => new ApiError({ kind: "refused", code, message: "", fields: {} }, 409);
    expect([cancelOver(refused("not_ordered")), cancelOver(refused("already_cancelled")), cancelOver(refused("being_dispensed")), cancelOver(new ApiError({ kind: "not_found" }, 404))]).toEqual([true, true, false, false]);
  });

  it("forgets the prescription the press wrote once it is cancelled, and no other", () => {
    const progress = (number: string | null): Progress => ({ ordered: 0, toRecord: [], recorded: 0, prescribed: { number }, booked: null, signed: false });
    expect(afterCancelled(progress("RX-2026-000231"), prescription).prescribed).toBeNull();
    expect(afterCancelled(progress(null), prescription).prescribed).toBeNull();
    expect(afterCancelled(progress("RX-2026-000230"), prescription).prescribed).toEqual({ number: "RX-2026-000230" });
    expect(afterCancelled(progress("RX-2026-000231"), test).prescribed).toEqual({ number: "RX-2026-000231" });
  });

  it("tells from the visit read again whether what was refused as over was cancelled, or taken or given", () => {
    const order = (voided: boolean, status: "ordered" | "done" | "cancelled") => ({ orders: [{ id: "o-1", prescription: { voided }, items: [item("lab", status)] }] }) as unknown as Pick<Consultation, "orders">;
    expect(cancelledIn(order(true, "ordered"), prescription)).toBe(true);
    expect(cancelledIn(order(false, "done"), prescription)).toBe(false);
    expect(cancelledIn(order(false, "cancelled"), test)).toBe(true);
    expect(cancelledIn(order(true, "done"), test)).toBe(false);
    expect(cancelledIn({ orders: [] }, prescription)).toBe(false);
  });
});
