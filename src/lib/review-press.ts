/**
 * What the button on a result to review does, apart from the panel that
 * shows it, so every order in which answers can come, be lost or be refused
 * is tested (`review-press.test.ts`).
 *
 * A result called back may book the patient in at a clinic (decided
 * 2026-12-24): a day, which may be left empty, at a clinic. One press books
 * it, then marks the result read, each step repeat-safe. The booking comes
 * first, so one refused (the patient is booked there that day already)
 * stops the press with the result still to read. Once booked, it is kept
 * and not booked again: a press resumed after it only marks the result read.
 * The doctor books without asking about texts: the API asks the front desk
 * to, later.
 */
import type { ReviewDraft } from "@/lib/appointments";
import type { Booked, ReviewBody as AppointmentBody, Step } from "@/lib/consult-press";
import type { ReasonPick, ReasonProblem } from "@/lib/reasons";
import type { ReviewAction, ReviewBody, Reviewed } from "@/lib/reviews";

import { reviewDay } from "@/lib/appointments";
import { clinicToWorkIn } from "@/lib/clinic";
import { reviewBody, reviewProblem } from "@/lib/reviews";
import { en } from "@/strings/en";

/** The booking asked for with a result called back: the day, the clinic chosen, and what was booked. */
export interface CallBack {
  review: ReviewDraft;
  /** The clinic chosen; null for the one offered first. */
  clinicId: string | null;
  /** The booking made, once the API answered: a press resumed after it does not book again. */
  booked: { date: string; clinic: string } | null;
}

export const NO_CALL_BACK: CallBack = { review: null, clinicId: null, booked: null };

/** What booking sends, with the clinic's name for what the panel says once it is booked. */
export type CallBackBody = AppointmentBody & { clinic: string };

/** The repeat-safe action of booking a result's call-back. */
export const callBackAction = (resultId: string) => `call-back:${resultId}`;

/** The clinic shown as chosen: the one chosen, else the one the doctor works in at the consultation, else the only one. */
export function callBackClinic<Clinic extends { id: string }>(clinics: readonly Clinic[], callBack: Pick<CallBack, "clinicId">, remembered: string | null): Clinic | null {
  const id = clinicToWorkIn(clinics, callBack.clinicId, remembered);
  return clinics.find(clinic => clinic.id === id) ?? null;
}

/** Whether a press books a call-back: called back, with a day typed, and none booked yet. */
export function asksBooking(pick: ReasonPick<ReviewAction>, callBack: CallBack, today: string): boolean {
  if (pick.code !== "called_back" || callBack.booked !== null)
    return false;
  const day = reviewDay(callBack.review, today);
  return !("day" in day) || day.day !== null;
}

export interface CallBackProblems {
  action?: ReasonProblem;
  day?: string;
  clinic?: string;
}

/** What one press sends: the booking first, if one is asked for and not made yet, then the mark. */
export interface ReviewPlan {
  book: CallBackBody | null;
  mark: ReviewBody;
}

/**
 * What a press sends, or what must be put right first. A step waiting for
 * its answer is sent again as it was: the mark alone once it was sent, as
 * it is sent only once the booking is made.
 */
export function reviewPlan({ pick, needed, callBack, halfTyped, clinics, remembered, patientId, today, waiting }: {
  pick: ReasonPick<ReviewAction>;
  /** Whether what was done must be said. */
  needed: boolean;
  callBack: CallBack;
  /** Whether the date field holds a day half typed, which it does not give. */
  halfTyped: boolean;
  /** The clinics a patient is booked at; null while they are read. */
  clinics: readonly { id: string; name: string }[] | null;
  /** The clinic the doctor works in at the consultation. */
  remembered: string | null;
  patientId: string;
  today: string;
  waiting: { book: CallBackBody | null; mark: ReviewBody | null };
}): { ok: true; plan: ReviewPlan } | { ok: false; problems: CallBackProblems } {
  if (waiting.mark)
    return { ok: true, plan: { book: null, mark: waiting.mark } };
  if (waiting.book)
    return { ok: true, plan: { book: waiting.book, mark: reviewBody(pick) } };

  const problems: CallBackProblems = {};
  const action = reviewProblem(pick, needed);
  if (action)
    problems.action = action;
  let book: CallBackBody | null = null;
  if (asksBooking(pick, callBack, today) || (pick.code === "called_back" && callBack.booked === null && halfTyped)) {
    const day = halfTyped ? { problem: en.appointments.typeDay } : reviewDay(callBack.review, today);
    const clinic = clinics && callBackClinic(clinics, callBack, remembered);
    if ("problem" in day)
      problems.day = day.problem;
    if (!clinic)
      problems.clinic = en.appointments.chooseClinic;
    if ("day" in day && day.day !== null && clinic)
      book = { patientId, servicePointId: clinic.id, date: day.day, clinic: clinic.name };
  }
  if (Object.keys(problems).length > 0)
    return { ok: false, problems };
  return { ok: true, plan: { book, mark: reviewBody(pick) } };
}

/** How a press ended: at the step it stopped at, or the mark done, with how its last step ended. */
export interface ReviewPressed {
  step: "book" | "mark";
  kind: "done" | "refused" | "no_answer";
}

/** Books the call-back, if the plan asks, then marks the result read; a booking made is kept, by `onBooked`, as soon as it is answered. */
export async function pressReview(
  plan: ReviewPlan,
  steps: { book: Pick<Step<CallBackBody, Booked>, "press">; mark: Pick<Step<ReviewBody, Reviewed>, "press"> },
  onBooked: (booked: { date: string; clinic: string }) => void,
): Promise<ReviewPressed> {
  if (plan.book) {
    const ended = await steps.book.press(plan.book);
    if (ended.kind !== "done")
      return { step: "book", kind: ended.kind === "refused" ? "refused" : "no_answer" };
    onBooked({ date: ended.result.date, clinic: plan.book.clinic });
  }
  const ended = await steps.mark.press(plan.mark);
  return { step: "mark", kind: ended.kind === "done" ? "done" : ended.kind === "refused" ? "refused" : "no_answer" };
}
