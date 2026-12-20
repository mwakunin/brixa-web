import type { paths } from "@/lib/api/schema";
import type { PatientRecord } from "@/lib/patients";
import type { ReasonPick, ReasonProblem } from "@/lib/reasons";

import { addDays, daysFrom, msUntilDayAfter, printedWeekday } from "@/lib/dates";
import { reasonLine, reasonProblem } from "@/lib/reasons";
import { en } from "@/strings/en";

/*
 * A patient's appointments at the front desk (board 12b): booked at a clinic
 * for a day, with no time, since clinics are first come, first served; moved
 * to another day, or cancelled with a reason. The API refuses a day gone or
 * more than a year ahead, and a second booking at one clinic on one day.
 */

const words = en.appointments;

/** A patient's appointment, as their list gives it (`GET /patients/{id}/appointments`). */
export type Appointment = paths["/patients/{id}/appointments"]["get"]["responses"][200]["content"]["application/json"]["appointments"][number];

type ServicePoint = paths["/service-points"]["get"]["responses"][200]["content"]["application/json"]["servicePoints"][number];

/** How far ahead the API books (brixa-api `BOOK_AHEAD_DAYS`). */
const BOOK_AHEAD_DAYS = 365;

/** The clinics a patient is booked at: those in use, never triage or the emergency area. */
export function bookableClinics(points: readonly ServicePoint[]): ServicePoint[] {
  return points.filter(point => point.kind === "consultation" && point.isActive && !point.emergencyArea);
}

/** The days offered in one press, and Another day, typed. */
export type When = keyof typeof words.whens;

const DAYS_AHEAD: Record<Exclude<When, "another">, number> = { tomorrow: 1, threeDays: 3, week: 7, twoWeeks: 14 };

export const WHENS = Object.keys(words.whens) as When[];

/** The day chosen: a press, or Another day with the day typed (`YYYY-MM-DD`, as the date field gives it). */
export interface DayPick {
  when: When | null;
  day: string;
}

export const NO_DAY: DayPick = { when: null, day: "" };

/** Whether `date` is a calendar day written `YYYY-MM-DD`. */
function isDay(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date))
    return false;
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10) === date;
}

/** The day chosen, or what must be put right: none chosen, or a day typed that the API would not take. */
export function chosenDay(pick: DayPick, today: string): { day: string } | { problem: string } {
  if (pick.when === null)
    return { problem: words.chooseDay };
  if (pick.when !== "another")
    return { day: addDays(today, DAYS_AHEAD[pick.when]) };
  if (!isDay(pick.day))
    return { problem: words.typeDay };
  if (pick.day < today || pick.day > addDays(today, BOOK_AHEAD_DAYS))
    return { problem: words.dayOutOfRange };
  return { day: pick.day };
}

/**
 * The day a form held for its answer shows: as it was chosen while that is
 * still the day sent, else the day sent, typed. Tomorrow sent just before
 * midnight is the day after the next by the time the answer comes.
 */
export function heldPick(pick: DayPick, sent: string, today: string): DayPick {
  const day = chosenDay(pick, today);
  return "day" in day && day.day === sent ? pick : { when: "another", day: sent };
}

/** The bounds of the date field, for its calendar. */
export function dayBounds(today: string): { min: string; max: string } {
  return { min: today, max: addDays(today, BOOK_AHEAD_DAYS) };
}

// ---------------------------------------------------------------------------
// Booking
// ---------------------------------------------------------------------------

export interface BookDraft {
  clinicId: string | null;
  pick: DayPick;
  /** The phone number the clerk checked with the patient: checked only while it is still the one on file. */
  phoneChecked: string | null;
}

export const EMPTY_BOOKING: BookDraft = { clinicId: null, pick: NO_DAY, phoneChecked: null };

/** What a booking sends, with the clinic's name, and whether a reminder text goes, for its Done. */
export interface BookBody {
  patientId: string;
  servicePointId: string;
  date: string;
  clinic: string;
  texts: boolean;
}

/** The hour, Kenyan time, the day before an appointment, that the API texts its reminder at. */
const REMINDER_HOUR = 17;

/** Whether the reminder for an appointment on `date` is still to go at `at`: the API queues none once its time has passed. */
export function reminderToCome(date: string, at: Date): boolean {
  return msUntilDayAfter(addDays(date, -2), at) + REMINDER_HOUR * 3_600_000 > 0;
}

export type BookProblems = Partial<Record<"clinic" | "day" | "phone" | "texts", string>>;

/**
 * What booking sends, or what must be put right first: the clinic, the day,
 * and, for a patient with a phone, the number checked with them and their
 * answer about texts, which the API needs before a first booking at the desk.
 * An answer still being saved (`textsAwaited`) is waited for: until it is in,
 * the record may still hold the one it replaces, and the Done would say that.
 * The Done says a reminder text goes to a patient who said yes only while its
 * time is still to come at `at`, the API's time, and again as the answer
 * comes (`bookedDone`).
 */
export function bookBody(
  draft: BookDraft,
  record: Pick<PatientRecord, "id" | "phone" | "smsReminders">,
  clinics: readonly Pick<ServicePoint, "id" | "name">[],
  today: string,
  textsAwaited: boolean,
  at: Date,
): { ok: true; body: BookBody } | { ok: false; problems: BookProblems } {
  const problems: BookProblems = {};
  const clinic = clinics.find(known => known.id === draft.clinicId);
  if (!clinic)
    problems.clinic = words.chooseClinic;
  const day = chosenDay(draft.pick, today);
  if ("problem" in day)
    problems.day = day.problem;
  if (record.phone && draft.phoneChecked !== record.phone)
    problems.phone = words.checkPhone;
  if (record.phone && textsAwaited)
    problems.texts = words.waitForTexts;
  else if (record.phone && record.smsReminders === null)
    problems.texts = words.askTexts;
  if (!clinic || "problem" in day || problems.phone || problems.texts)
    return { ok: false, problems };
  return { ok: true, body: { patientId: record.id, servicePointId: clinic.id, date: day.day, clinic: clinic.name, texts: record.phone !== null && record.smsReminders === true && reminderToCome(day.day, at) } };
}

// ---------------------------------------------------------------------------
// The list, and moving or cancelling one
// ---------------------------------------------------------------------------

/** Where an appointment stands, in words: a status is never told by colour alone. */
export function standing(appointment: Pick<Appointment, "status" | "missed" | "date">, today: string): string {
  if (appointment.status !== "booked")
    return words.standing[appointment.status];
  if (appointment.missed)
    return words.standing.missed;
  return appointment.date === today ? words.standing.today : words.standing.booked;
}

/** The line under an appointment's day: its clinic, who booked it when it was a review, and the clinician named. */
export function appointmentLine(appointment: Pick<Appointment, "servicePoint" | "bookedDuring" | "bookedBy" | "clinician">): string {
  return [
    appointment.servicePoint.name,
    appointment.bookedDuring ? words.review(appointment.bookedBy.name) : null,
    appointment.clinician ? words.withClinician(appointment.clinician.name) : null,
  ].filter(part => part !== null).join(" · ");
}

/** An appointment still booked is moved or cancelled, one missed too: those checked in or cancelled are done with. */
export const changeable = (appointment: Pick<Appointment, "status">): boolean => appointment.status === "booked";

export type Change = keyof typeof words.changes;

type CancelReason = keyof typeof words.reasons;

/** The reasons offered for cancelling, in the order the clerk is asked. */
export const CANCEL_REASONS = Object.entries(words.reasons).map(([value, label]) => ({ value: value as CancelReason, label }));

export type CancelPick = ReasonPick<CancelReason>;

/** The fewest and most characters of the reason the API keeps: one line, as long as a cancelled visit's. */
const REASON = { min: 3, max: 200 } as const;
/** The longest words typed that fit the API's line with the longest reason before them. */
export const NOTE_MAX = REASON.max - Math.max(...CANCEL_REASONS.map(reason => reason.label.length)) - 2;

/** The appointment being moved or cancelled, and what was chosen for it. */
export interface ChangeDraft {
  appointment: Appointment;
  how: Change | null;
  pick: DayPick;
  reason: CancelPick;
}

/** What one press sends: the appointment as the form showed it, and the new day or the reason. */
export type ChangeBody
  = | { how: "move"; appointment: Appointment; date: string }
    | { how: "cancel"; appointment: Appointment; reason: string };

export type ChangeProblems = Partial<{ how: string; day: string; reason: ReasonProblem }>;

/**
 * What moving or cancelling sends, or what must be put right first: a new
 * day other than the one booked, or a reason, with words for Other.
 */
export function changeBody(draft: ChangeDraft, today: string): { ok: true; body: ChangeBody } | { ok: false; problems: ChangeProblems } {
  if (draft.how === null)
    return { ok: false, problems: { how: words.chooseWhat } };
  if (draft.how === "move") {
    const day = chosenDay(draft.pick, today);
    if ("problem" in day)
      return { ok: false, problems: { day: day.problem } };
    if (day.day === draft.appointment.date)
      return { ok: false, problems: { day: words.sameDay } };
    return { ok: true, body: { how: "move", appointment: draft.appointment, date: day.day } };
  }
  const { reason } = draft;
  const problem = reasonProblem(reason, "other") ?? (reason.code === "other" && reason.note.trim().length < REASON.min ? "say" : null);
  if (problem || reason.code === null)
    return { ok: false, problems: { reason: problem ?? "choose" } };
  return { ok: true, body: { how: "cancel", appointment: draft.appointment, reason: reasonLine({ ...reason, code: reason.code }, "other", code => words.reasons[code]) } };
}

/** What booking, moving or cancelling came to, for the record's Done; a booking says whether a reminder text goes. */
export type AppointmentDone
  = | { how: "booked"; clinic: string; date: string; texts: boolean }
    | { how: "moved" | "cancelled"; clinic: string; date: string };

/**
 * The Done for a booking the API answered for `date`, at `at`, the API's
 * time as the answer came: a reminder text is said to go to a patient who
 * said yes only while its time is still to come then. A press sent before
 * 17:00 the day before may have reached the API only after.
 */
export function bookedDone(body: BookBody, date: string, at: Date): AppointmentDone {
  return { how: "booked", clinic: body.clinic, date, texts: body.texts && reminderToCome(date, at) };
}

/** The record's Done, in words. */
export function doneTitle(done: AppointmentDone, today: string): string {
  const day = printedWeekday(done.date, today);
  if (done.how === "booked")
    return words.booked(done.clinic, day);
  return done.how === "moved" ? words.moved(done.clinic, day) : words.cancelled(done.clinic, day);
}

// ---------------------------------------------------------------------------
// The review the doctor books (board 5)
// ---------------------------------------------------------------------------

/**
 * A review asked for at the consultation: in a number of days, or on a day
 * chosen, at the clinic the patient is seen in, booked by the doctor's one
 * button. What was typed last is meant, and the other field shows the same
 * day. Null, as it starts, asks for none.
 */
export type ReviewDraft = { by: "days" | "date"; typed: string } | null;

/** The review's day, `YYYY-MM-DD`; null with none asked for; or what must be put right. */
export function reviewDay(review: ReviewDraft, today: string): { day: string | null } | { problem: string } {
  const typed = review?.typed.trim() ?? "";
  if (review === null || typed === "")
    return { day: null };
  if (review.by === "days") {
    if (!/^\d+$/.test(typed) || Number(typed) < 1 || Number(typed) > BOOK_AHEAD_DAYS)
      return { problem: en.consultation.review.daysProblem };
    return { day: addDays(today, Number(typed)) };
  }
  if (!isDay(typed))
    return { problem: words.typeDay };
  if (typed <= today || typed > addDays(today, BOOK_AHEAD_DAYS))
    return { problem: en.consultation.review.dayProblem };
  return { day: typed };
}

/** What each field shows: the one typed as it was typed, and the other the same day, once there is one. */
export function reviewFields(review: ReviewDraft, today: string): { days: string; date: string } {
  if (review === null)
    return { days: "", date: "" };
  const found = reviewDay(review, today);
  const day = "day" in found ? found.day : null;
  return review.by === "days"
    ? { days: review.typed, date: day ?? "" }
    : { days: day ? String(daysFrom(today, day)) : "", date: review.typed };
}

/** The bounds of the review's date field: from tomorrow to a year ahead. */
export function reviewBounds(today: string): { min: string; max: string } {
  return { min: addDays(today, 1), max: addDays(today, BOOK_AHEAD_DAYS) };
}
