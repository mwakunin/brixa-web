/**
 * What the doctor's one button does, apart from the panel that shows it, so
 * every order in which answers can come, be lost or be refused is tested
 * (`consult-press.test.ts`).
 *
 * The steps run one after another, each repeat-safe, and one done is kept
 * and not done again, so a press that stopped short is resumed. What the
 * screen shows may have changed since: the results are read again when the
 * panel is shown again. So a patient sent on with no answer is sent on again
 * as they were, with nothing done before but asking about the results; and a
 * signature with none is asked for again, wherever the patient goes by then.
 * Otherwise:
 * - the results on the screen are marked read before anything is ordered or
 *   prescribed on them, at every press, as the answer says whether each
 *   still stands: one corrected since the screen was read stops the press
 *   there, to be read again. One corrected later in the press, after it was
 *   asked about, does not: it is as one corrected after the patient left,
 *   and is a result to review;
 * - then the tests, the procedures and their recording, the prescription,
 *   the review asked for, the note's signing when the patient is not to come
 *   back, and the patient sent on. The review is booked before the note is
 *   signed, so a booking refused (one already that day) stops the press while
 *   all is still open. One who is told they come back is sent with that asked for, so
 *   the API refuses when no result is still to come, and the press stops for
 *   the last ones to be read: nobody waits for what is already out. One told
 *   nothing of it may come back all the same, for a result corrected
 *   meanwhile or a test another clinician asked for: the API's answer says so.
 */
import type { paths } from "@/lib/api/schema";
import type { ReviewDraft } from "@/lib/appointments";
import type { CancelDraft } from "@/lib/cancel-order";
import type { MedicineDraft, Note, NoteDraft, Order, PrescriptionBody, Result, Send } from "@/lib/consultation";
import type { GlassReason } from "@/lib/private-records";
import type { ReasonPick } from "@/lib/reasons";
import type { AllergyDraft } from "@/lib/triage";

import { ApiError } from "@/lib/api/refusal";
import { READY, type WriteState } from "@/lib/api/repeat-safe";

export type OrderBody = NonNullable<paths["/encounters/{id}/orders"]["post"]["requestBody"]>["content"]["application/json"];
export type Finished = paths["/queue-entries/{id}/finish"]["post"]["responses"][200]["content"]["application/json"];
/** A review booked at the clinic the patient is seen in, for a day. */
export type ReviewBody = Pick<NonNullable<paths["/appointments"]["post"]["requestBody"]>["content"]["application/json"], "patientId" | "servicePointId" | "date">;
export type Booked = paths["/appointments"]["post"]["responses"][201]["content"]["application/json"];
/** Where a patient is sent on to, as the doctor is told. */
export type SentTo = "lab" | "wait" | "pharmacy" | "finish";
/** `comeBack` is true when the patient is told they come back with results, false when they need not, and null when nothing is said. */
export interface FinishSent { entryId: string; comeBack: boolean | null; to: SentTo }

/** What the doctor has picked and typed for one patient, kept by the desk while they see others. */
export interface ConsultDraft {
  /** The note as typed; null is the note as the API has it. */
  note: NoteDraft | null;
  /** The lab tests picked, by id, not yet ordered. */
  picked: string[];
  urgent: boolean;
  /** The procedures picked, by catalogue item, recorded as done by the main button. */
  procedures: string[];
  medicines: MedicineDraft[];
  /** Whether the prescription is open. */
  prescribing: boolean;
  /** An allergy being recorded, as typed; null while the form is closed. */
  allergy: AllergyDraft | null;
  /** A test or a prescription being cancelled, with why so far; null while none is. */
  cancel: CancelDraft | null;
  /** Opening the private records, with why so far; null while it is not asked. */
  glass: ReasonPick<GlassReason> | null;
  /** What is asked to be opened: an earlier visit's private records, by count and day; null for those of the visit shown. */
  glassFor: { count: number; dates: string[] } | null;
  /** Whether the patient need not come back for the results still to come. */
  noNeedToComeBack: boolean;
  /** The review asked for, as typed; null for none. */
  review: ReviewDraft;
  /** What the one button has done so far, kept until the patient is sent on, so a press that stopped short is resumed. */
  progress: Progress;
  /**
   * Whether the one button is sending the patient on. Kept with the patient, not the panel: a press goes on when the
   * doctor turns to another patient, and their panel shown again holds what it checked as it started.
   */
  pressing: boolean;
  /**
   * Whether the doctor is asked if the patient has gone, kept with the patient as the press is: a mark waits for the
   * note's save, and goes on while another patient is shown. Null until the asking is opened or put away, when a mark
   * made and not done with still asks.
   */
  askingGone: boolean | null;
}

/**
 * The steps a press has done: how many tests it ordered, the procedures it
 * ordered and has still to record as done (order items) and how many it
 * recorded, the prescription it wrote, the day of the review it booked, and
 * whether it signed the note.
 */
export interface Progress {
  ordered: number;
  toRecord: string[];
  recorded: number;
  prescribed: { number: string | null } | null;
  booked: string | null;
  signed: boolean;
}

export const emptyConsult: ConsultDraft = {
  note: null,
  picked: [],
  urgent: false,
  procedures: [],
  medicines: [],
  prescribing: false,
  allergy: null,
  cancel: null,
  glass: null,
  glassFor: null,
  noNeedToComeBack: false,
  review: null,
  progress: { ordered: 0, toRecord: [], recorded: 0, prescribed: null, booked: null, signed: false },
  pressing: false,
  askingGone: null,
};

/** One repeat-safe write: what it sent, while that has no answer, and its press, which then sends that again. */
export interface Step<Body, Done> {
  waiting: Body | null;
  press: (body: Body) => Promise<WriteState<Body, Done>>;
}

export interface ConsultSteps {
  /** Saves what is typed in the note; whether it was saved. */
  save: () => Promise<boolean>;
  read: Step<{ resultId: string }, unknown>;
  order: Step<OrderBody, Order>;
  procedures: Step<OrderBody, Order>;
  record: Step<{ itemId: string }, Order>;
  prescribe: Step<PrescriptionBody, Order>;
  book: Step<ReviewBody, Booked>;
  sign: Step<{ noteId: string }, Note>;
  finish: Step<FinishSent, Finished>;
}

/** What a write answered, for the consultation on the screen to show without another audited read. */
export interface ConsultAnswers {
  placed: (order: Order) => void;
  recorded: (order: Order, itemId: string) => void;
  signed: (note: Note) => void;
  /** The doctor's own draft as the API has it now. */
  draftNote: () => Note | null;
}

/**
 * How a press ended: the patient sent on, stopped (an answer is missing, or a step refused), or the results to read again:
 * one on the screen was corrected, or none is still to come for the patient to wait for.
 */
export type ConsultPressed = { kind: "sent"; finished: Finished; /** Where, as they were sent. */ to: SentTo; prescription: string | null; /** The day of the review booked. */ review: string | null; /** Whether the API brings them back, once every result is out. */ comesBack: boolean } | { kind: "stopped" } | { kind: "corrected" } | { kind: "out" };

const refusedAs = (state: WriteState<never, unknown> | WriteState<unknown, unknown>, code: string) =>
  state.kind === "refused" && state.error instanceof ApiError && state.error.refusal.kind === "refused" && state.error.refusal.code === code;

/**
 * Where marking a result read stands, as the screen shows it: one another
 * clinician read first, or one corrected since, is an answer the press acts
 * on, and no refusal to show.
 */
export function readShown<Body>(state: WriteState<Body, unknown>): WriteState<Body, unknown> {
  return refusedAs(state, "already_reviewed") || refusedAs(state, "not_reviewable") ? READY : state;
}

/** Where sending the patient on stands, as the screen shows it: with no result still to come, the press reads them again. */
export function finishShown<Body>(state: WriteState<Body, Finished>): WriteState<Body, Finished> {
  return refusedAs(state, "nothing_to_come_back_for") ? READY : state;
}

/** What sending the patient on again says: all else the first press did. */
export function sentAgain(to: SentTo): Send {
  switch (to) {
    case "lab": return { kind: "to_lab", prescribe: false };
    case "wait": return { kind: "wait", prescribe: false };
    case "pharmacy": return { kind: "pharmacy", prescribe: false, sign: false };
    case "finish": return { kind: "finish", sign: false };
  }
}

/** Sends the patient on, one step after another; a step done is shown as done and not done again. */
export async function pressConsult(
  { send, draft, shown, prescription, review, entryId, keepsNote, noteToSign }: {
    send: Send;
    draft: ConsultDraft;
    /** The results on the screen as the button is pressed. */
    shown: Pick<Result, "id">[];
    prescription: PrescriptionBody | null;
    /** The review to book: as it was sent while that waits for its answer. */
    review: ReviewBody | null;
    entryId: string;
    /** Whether the note has words, or is on record, so it is kept up to date. */
    keepsNote: boolean;
    noteToSign: boolean;
  },
  steps: ConsultSteps,
  answers: ConsultAnswers,
  change: (update: (known: ConsultDraft) => ConsultDraft) => void,
): Promise<ConsultPressed> {
  const stopped = { kind: "stopped" } as const;
  const { progress } = draft;
  const advance = (update: (known: Progress) => Partial<Progress>, rest: Partial<ConsultDraft> = {}) =>
    change(known => ({ ...known, ...rest, progress: { ...known.progress, ...update(known.progress) } }));
  let { prescribed, booked, toRecord } = progress;

  const sendOn = async (body: FinishSent): Promise<ConsultPressed> => {
    const ended = await steps.finish.press(body);
    if (ended.kind === "done")
      return { kind: "sent", finished: ended.result, to: body.to, prescription: prescribed?.number ?? null, review: booked, comesBack: ended.result.finished.comeBackWithResults };
    return refusedAs(ended, "nothing_to_come_back_for") ? { kind: "out" } : stopped;
  };

  // What is typed is saved first: the patient's panel goes once they are sent on, and a note not saved is not signed.
  // Once it was sent to be signed, or they were sent on, there is nothing left to save: it was saved first, and is held.
  if (!steps.finish.waiting && !steps.sign.waiting && !progress.signed && keepsNote && !(await steps.save()))
    return stopped;

  // Whether a result still stands, from the answer to marking it read; null with no answer, or another refusal.
  const read = async (resultId: string): Promise<boolean | null> => {
    const ended = await steps.read.press({ resultId });
    return ended.kind === "done" || refusedAs(ended, "already_reviewed") ? true : refusedAs(ended, "not_reviewable") ? false : null;
  };
  // One with no answer is sent again as it was sent, and answered as it first was: before any correction since. So it
  // only clears the way, and is asked about afresh with the rest.
  if (steps.read.waiting && (await read(steps.read.waiting.resultId)) === null)
    return stopped;
  for (const { id } of shown) {
    const stands = await read(id);
    if (stands === null)
      return stopped;
    if (!stands)
      return { kind: "corrected" };
  }

  // It may not have gone through, so the results are asked about first all the same. Every other step was done before it
  // was sent, and nothing can have been picked since: were the results all out by now, going on would sign a note that
  // stays a draft while they wait.
  if (steps.finish.waiting)
    return sendOn(steps.finish.waiting);

  if (send.kind === "lab") {
    const tests = draft.picked.length;
    const ended = await steps.order.press(steps.order.waiting ?? { urgency: draft.urgent ? "urgent" : "routine", items: draft.picked.map(labTestId => ({ labTestId })) });
    if (ended.kind !== "done")
      return stopped;
    answers.placed(ended.result);
    advance(known => ({ ordered: known.ordered + tests }), { picked: [], urgent: false });
  }
  // The procedures the doctor did, in an order of their own, then each recorded as done by them.
  if (draft.procedures.length > 0) {
    const ended = await steps.procedures.press(steps.procedures.waiting ?? { items: draft.procedures.map(billableItemId => ({ billableItemId })) });
    if (ended.kind !== "done")
      return stopped;
    answers.placed(ended.result);
    // Added to any still to record from an earlier press, whose recording was refused: none is dropped.
    const ordered = ended.result.items.map(item => item.id);
    toRecord = [...toRecord, ...ordered];
    advance(known => ({ toRecord: [...known.toRecord, ...ordered] }), { procedures: [] });
  }
  for (const itemId of toRecord) {
    const ended = await steps.record.press({ itemId });
    if (ended.kind !== "done")
      return stopped;
    answers.recorded(ended.result, itemId);
    advance(known => ({ toRecord: known.toRecord.filter(id => id !== itemId), recorded: known.recorded + 1 }));
  }
  if (prescription) {
    const ended = await steps.prescribe.press(prescription);
    if (ended.kind !== "done")
      return stopped;
    answers.placed(ended.result);
    prescribed = { number: ended.result.prescription?.number ?? null };
    advance(() => ({ prescribed }), { medicines: [], prescribing: false });
  }
  // Once booked, the review asked for is cleared: a press resumed after it does not book it again.
  if (review) {
    const ended = await steps.book.press(review);
    if (ended.kind !== "done")
      return stopped;
    booked = ended.result.date;
    advance(() => ({ booked }), { review: null });
  }
  const signing = steps.sign.waiting;
  if (signing || ((send.kind === "pharmacy" || send.kind === "finish") && noteToSign)) {
    const noteId = signing?.noteId ?? answers.draftNote()?.id;
    if (noteId) {
      const ended = await steps.sign.press({ noteId });
      if (ended.kind !== "done")
        return stopped;
      answers.signed(ended.result);
      // The words signed are the note now: nothing typed is kept to save again.
      advance(() => ({ signed: true }), { note: null });
    }
  }
  // The screen says they come back: the API is asked for it, whatever was ticked before a test was picked.
  const comesBack = send.kind === "lab" || send.kind === "to_lab" || send.kind === "wait";
  return sendOn({ entryId, comeBack: comesBack ? true : draft.noNeedToComeBack ? false : null, to: send.kind === "to_lab" ? "lab" : send.kind });
}
