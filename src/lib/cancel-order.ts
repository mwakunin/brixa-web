import type { Progress } from "@/lib/consult-press";
import type { Consultation, Order, Result } from "@/lib/consultation";
import type { ReasonPick, ReasonProblem } from "@/lib/reasons";

import { ApiError } from "@/lib/api/refusal";
import { reasonLine, reasonProblem } from "@/lib/reasons";
import { en } from "@/strings/en";

const words = en.consultation.cancelling;

/**
 * Cancelling a test or a prescription on the visit (board 11b). The API
 * keeps the reason as one line of text: the screen offers the reasons the
 * staff gave, one press each, with words for Something else.
 */

/** What is being cancelled: a lab test not yet taken (`POST /order-items/{id}/cancel`), or a prescription (`POST /prescriptions/{id}/cancel`, the order's id). */
export type CancelTarget
  = | { kind: "test"; itemId: string; name: string }
    | { kind: "prescription"; orderId: string; number: string };

type TestReason = keyof typeof words.testReasons;
type PrescriptionReason = keyof typeof words.prescriptionReasons;
export type CancelReason = TestReason | PrescriptionReason;

/**
 * A cancel being asked, kept with the patient's draft, so turning to another
 * patient loses nothing. `over` once a press found nothing left to cancel:
 * only reading the visit again goes on, though the refusal that said so went
 * with the screen.
 */
export interface CancelDraft { target: CancelTarget; pick: ReasonPick<CancelReason>; over?: true }

/** What a press sends: the target, and the reason as one line. */
export interface CancelSent { target: CancelTarget; reason: string }

const labels = (kind: CancelTarget["kind"]): Partial<Record<CancelReason, string>> => (kind === "test" ? words.testReasons : words.prescriptionReasons);

/** The reasons offered, in the order the clinician is asked. */
export function cancelReasons(kind: CancelTarget["kind"]): { value: CancelReason; label: string }[] {
  return Object.entries(labels(kind)).map(([value, label]) => ({ value: value as CancelReason, label: label ?? "" }));
}

/** What stops a cancel being sent: no reason chosen, or Something else with nothing typed. */
export const cancelProblem = (pick: ReasonPick<CancelReason>): ReasonProblem | null => reasonProblem(pick, "other");

/** The reason as the API keeps it, one line: the choice, with anything typed after it; Something else is what was typed. */
export function cancelReason(kind: CancelTarget["kind"], pick: ReasonPick<CancelReason> & { code: CancelReason }): string {
  return reasonLine(pick, "other", code => labels(kind)[code] ?? "");
}

/** Whether a test can be cancelled here: a lab test the lab has not taken a sample for. */
export const cancellableTest = (item: Order["items"][number]) => item.kind === "lab" && item.status === "ordered";

/** Whether a test's sample is taken and its result not out: the lab, not the clinician, can stop it now. */
export const takenByLab = (item: Order["items"][number], results: readonly Pick<Result, "orderItemId">[]) =>
  item.kind === "lab" && item.status === "done" && !results.some(result => result.orderItemId === item.id);

/** Whether a prescription can be cancelled: not withdrawn yet, with something on it not given yet. */
export const cancellablePrescription = (order: Pick<Order, "prescription" | "items">) =>
  order.prescription !== null && !order.prescription.voided && order.items.some(item => item.status === "ordered");

export function sameTarget(a: CancelTarget, b: CancelTarget): boolean {
  return a.kind === "test" ? b.kind === "test" && a.itemId === b.itemId : b.kind === "prescription" && a.orderId === b.orderId;
}

/**
 * Whether a refusal says there is nothing left to cancel: the test is taken
 * or cancelled already (`not_ordered`), or the prescription has nothing
 * left on it (`already_cancelled`). Pressing again could not change that.
 */
export function cancelOver(error: unknown): boolean {
  return error instanceof ApiError && error.refusal.kind === "refused" && ["not_ordered", "already_cancelled"].includes(error.refusal.code);
}

/** What it is called, in "Cancel …?" */
export const cancelWhat = (target: CancelTarget) => (target.kind === "test" ? target.name : target.number);

/** What the panel says once it is cancelled. */
export const cancelledWords = (target: CancelTarget) => (target.kind === "test" ? words.doneTest(target.name) : words.donePrescription(target.number));

/**
 * The press's progress once a prescription is cancelled: the one it wrote
 * is no longer one to send the patient to the pharmacy for, and a new one
 * is written. A test cancelled changes nothing the press counts on: the
 * tests still to be taken are read from the visit's orders.
 */
export function afterCancelled(progress: Progress, target: CancelTarget): Progress {
  if (target.kind !== "prescription" || progress.prescribed === null)
    return progress;
  return progress.prescribed.number === null || progress.prescribed.number === target.number ? { ...progress, prescribed: null } : progress;
}

/**
 * Whether the visit, read again after a refusal that said nothing is left to
 * cancel, shows the target cancelled: at another computer, or by a press
 * whose answer was lost. Not when it was taken or given instead.
 */
export function cancelledIn(visit: Pick<Consultation, "orders">, target: CancelTarget): boolean {
  if (target.kind === "prescription")
    return visit.orders.some(order => order.id === target.orderId && order.prescription?.voided === true);
  return visit.orders.some(order => order.items.some(item => item.id === target.itemId && item.status === "cancelled"));
}
