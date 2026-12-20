"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import type { CancelSent, CancelTarget } from "@/lib/cancel-order";
import type { ReviewDraft } from "@/lib/appointments";
import type { Booked, ConsultDraft, Finished, FinishSent, OrderBody, ReviewBody } from "@/lib/consult-press";
import type { Consultation, Diagnosis, MedicineProblems, Note, NoteDraft, Order, Orderable, PrescriptionBody, Result } from "@/lib/consultation";
import type { Grant } from "@/lib/private-records";
import type { ReasonProblem } from "@/lib/reasons";
import type { QueueEntry } from "@/lib/triage";

import { showFirstProblem } from "@/components/desk-panel";
import { useWorking } from "@/components/facility-gate";
import { type Gone, goneAction, GoneFoot, useMarkGone } from "@/components/patient-gone";
import { TextField } from "@/components/text-field";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useBusinessDate } from "@/hooks/use-business-date";
import { changeConsultation, consultationKey, useConsultation, useIcdCodes } from "@/hooks/use-consultation";
import { useDebounced } from "@/hooks/use-debounced";
import { useLabTests, usePriceList } from "@/hooks/use-desk";
import { type NoteSaving, useNoteDraft } from "@/hooks/use-note-draft";
import { keepOpening, useOpening } from "@/hooks/use-openings";
import { hasAction, useAwaited, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { failureText, unwrap } from "@/lib/api/refusal";
import { apiNow } from "@/lib/api/clock";
import { IDEMPOTENCY_HEADER, READY, sentIn, waitingIn, type WriteState } from "@/lib/api/repeat-safe";
import { reviewDay } from "@/lib/appointments";
import { afterCancelled, cancellableTest, cancelledIn, cancelledWords, cancelOver, cancelProblem, cancelReason, sameTarget, takenByLab } from "@/lib/cancel-order";
import { withCancelled, withDiagnosis, withMain, withNewDiagnosis, withOrder, withRecorded, withSigned } from "@/lib/consult-answers";
import { finishShown, pressConsult, readShown, sentAgain, type SentTo, type Step } from "@/lib/consult-press";
import {
  allergicCodes,
  allergiesShown,
  draftFrom,
  hasWords,
  labNotSent,
  labWaiting,
  lastVisitWords,
  myDraft,
  NOTE_PARTS,
  LIMITS as NOTE_LIMITS,
  orderables,
  prescriptionBody,
  refusedMedicineFields,
  sameNote,
  searchedNow,
  sendFor,
  sendLabel,
  testStatus,
  vitalsShown,
} from "@/lib/consultation";
import { clockTime, printedWeekday } from "@/lib/dates";
import { formatKes } from "@/lib/money";
import { datesWords, glassProblem, glassReason, openWords, withheld } from "@/lib/private-records";
import { NO_REASON } from "@/lib/reasons";
import { cn } from "@/lib/utils";
import { ageWords, emptyAllergy } from "@/lib/triage";
import { testsMatching } from "@/lib/walk-in";
import { en } from "@/strings/en";

import { AllergyForm } from "./allergy-form";
import { CancelBox } from "./cancel";
import { EarlierVisits } from "./earlier-visits";
import { Prescription } from "./prescription";
import { GlassFoot, PrivateRecords } from "./private-records";
import { type Checking, Results } from "./results";
import { ReviewIn } from "./review";

const words = en.consultation;

/** A patient sent on: what their Done says. */
export interface Sent {
  entryId: string;
  name: string;
  kind: SentTo;
  prescription: string | null;
  /** The review booked: its day, and the clinic. */
  review: { date: string; clinic: string } | null;
  /** Whether they come back with a result, though nothing on the screen was still to come. */
  comesBack: boolean;
  savedAt: string;
}

function Shell({ children }: { children: React.ReactNode }) {
  return <section aria-label={words.patient} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">{children}</section>;
}

function NameLine({ name, details }: { name: string; details: string }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <h1 className="text-name font-bold">{name}</h1>
      <span className="text-lg text-secondary-foreground">{details}</span>
    </div>
  );
}

/**
 * The patient with the doctor: who they are and what triage found, pinned
 * at the top; the note, the diagnoses, the tests and the prescription, which
 * scroll; and one dark button that sends them on, pinned at the bottom.
 * Everything comes from one read of the consultation, audited once.
 *
 * A patient called in who does not come is marked as having left from the
 * foot ("Patient has gone"), after one more call (board 12c).
 */
export function PatientPanel({ entry, clinic, draft, setDraft, onSent, onGone }: {
  entry: QueueEntry;
  /** The clinic the patient is seen in, where a review is booked. */
  clinic: { id: string; name: string };
  draft: ConsultDraft;
  setDraft: (update: (known: ConsultDraft) => ConsultDraft) => void;
  onSent: (sent: Sent) => void;
  onGone: (gone: Gone) => void;
}) {
  const consultation = useConsultation(entry.encounterId);
  const details = [entry.patient.opNumber, entry.patient.sex ? en.patients.sex[entry.patient.sex] : en.triage.sexNotKnown, ageWords(entry.patient.ageYears)].filter(Boolean).join(" · ");
  if (!consultation.data) {
    return (
      <Shell>
        <div className="flex-none border-b border-secondary px-6 py-3.5"><NameLine name={entry.patient.name} details={details} /></div>
        <div className="flex flex-1 flex-col gap-3 px-6 py-5">
          {consultation.isError
            ? (
                <Alert variant="problem">
                  <AlertDescription>{words.readFailed(failureText(consultation.error))}</AlertDescription>
                  <Button variant="link" className="self-start" onClick={() => void consultation.refetch()}>{en.errors.tryAgain}</Button>
                </Alert>
              )
            : <p role="status" className="text-muted-foreground">{words.opening}</p>}
        </div>
      </Shell>
    );
  }
  return <Consult entry={entry} clinic={clinic} details={details} consultation={consultation.data} onReadAgain={consultation.refetch} draft={draft} setDraft={setDraft} onSent={onSent} onGone={onGone} />;
}

/** The problem a step met, beside the main button: none, no answer yet (Try again), or a refusal in the API's words. */
function stepProblem(states: WriteState<unknown, unknown>[]): WriteState<unknown, unknown> | null {
  return states.find(state => state.kind === "no_answer") ?? states.find(state => state.kind === "refused") ?? null;
}

/** One repeat-safe write, as the press sends it. */
const step = <Body, Done>(action: { state: WriteState<Body, Done>; press: (body: Body) => Promise<WriteState<Body, Done>> }): Step<Body, Done> => ({ waiting: waitingIn(action.state)?.body ?? null, press: action.press });

function Consult({ entry, clinic, details, consultation, onReadAgain, draft, setDraft, onSent, onGone }: {
  entry: QueueEntry;
  clinic: { id: string; name: string };
  details: string;
  consultation: Consultation;
  /** Reads the consultation again (audited), for results that have come since. */
  onReadAgain: () => Promise<{ isError: boolean; error: unknown }>;
  draft: ConsultDraft;
  setDraft: (update: (known: ConsultDraft) => ConsultDraft) => void;
  onSent: (sent: Sent) => void;
  onGone: (gone: Gone) => void;
}) {
  const { facility } = useWorking();
  const queryClient = useQueryClient();
  const encounterId = entry.encounterId;
  const name = entry.patient.name;
  const gone = useMarkGone(encounterId, entry.entryId);
  // Asking whether the patient has gone, kept with the patient: as left when shown again, its mark's press going on.
  const asking = draft.askingGone ?? hasAction(goneAction(encounterId, entry.entryId));
  const setAsking = (askingGone: boolean) => setDraft(known => ({ ...known, askingGone }));
  const askedOnce = useRef(asking);
  const today = useBusinessDate();
  const complaint = consultation.complaint?.text ?? null;
  const { progress } = draft;
  const mine = myDraft(consultation.notes, facility.membershipId);
  const start = draftFrom(null, complaint);
  const note = draft.note ?? draftFrom(mine, complaint);
  const sign = useRepeatSafe<{ noteId: string }, Note>(`sign:${encounterId}`, async ({ key, body }, signal) =>
    unwrap(api.POST("/notes/{id}/sign", { params: { path: { id: body.noteId } }, headers: { [IDEMPOTENCY_HEADER]: key }, signal })) as Promise<Note>);
  // Once a press has signed the note, or sent it to be signed, nothing more is saved until the patient is sent on: the
  // words were saved first. A signature with no answer may have gone through, and a read then has no draft of theirs, so
  // the words typed would make another note.
  const signing = waitingIn(sign.state) !== null;
  const saving = useNoteDraft({ encounterId, saved: mine, start, draft: progress.signed || signing ? draftFrom(mine, complaint) : note });
  const notSent = labNotSent(consultation.orders);
  const noteToSign = hasWords(note) && !progress.signed;
  const waiting = labWaiting(consultation.orders, consultation.results);
  const send = sendFor({ picked: draft.picked.length, notSent: notSent.length, waiting: waiting.length, comeBack: !draft.noNeedToComeBack, medicines: draft.medicines.length, prescribed: progress.prescribed !== null, noteHasWords: noteToSign });
  // Back with results, or seen before all are out: the results are read first, and the note is folded.
  const back = entry.returnedWithResults || consultation.results.length > 0;
  const [earlier, setEarlier] = useState(false);
  const [checking, setChecking] = useState<Checking>({ kind: "idle" });
  // The press found one corrected, or none still to come: the results were read again, and wait for the doctor.
  const [toRead, setToRead] = useState<{ why: "corrected" | "out"; read: boolean } | null>(null);
  const results = useRef<HTMLDivElement>(null);
  const allergies = allergiesShown(consultation.allergies);
  const allergyWords = allergies.kind === "found" ? allergies.lines.join(", ") : allergies.kind === "none_known" ? words.noneKnown : words.notAsked;
  // A press runs its steps one after another: while it runs, what it sends cannot be changed under it.
  const running = draft.pressing;
  const main = useRef<HTMLButtonElement>(null);
  const work = useRef<HTMLDivElement>(null);
  // An allergy typed, or sent and not answered yet, is saved before the patient goes: medicines are checked against those on record.
  const allergyAwaited = useAwaited(`allergy:${entry.patient.id}`);
  const allergySave = useRef<HTMLButtonElement>(null);
  // Asked to save the allergy first: before the patient is sent on, or before they are marked as gone.
  const [allergyFirst, setAllergyFirst] = useState<"send" | "gone" | null>(null);

  const order = useRepeatSafe<OrderBody, Order>(`order:${encounterId}`, async ({ key, body }, signal) =>
    unwrap(api.POST("/encounters/{id}/orders", { params: { path: { id: encounterId } }, body, headers: { [IDEMPOTENCY_HEADER]: key }, signal })) as Promise<Order>);
  const procedures = useRepeatSafe<OrderBody, Order>(`procedures:${encounterId}`, async ({ key, body }, signal) =>
    unwrap(api.POST("/encounters/{id}/orders", { params: { path: { id: encounterId } }, body, headers: { [IDEMPOTENCY_HEADER]: key }, signal })) as Promise<Order>);
  const record = useRepeatSafe<{ itemId: string }, Order>(`record:${encounterId}`, async ({ key, body }, signal) =>
    unwrap(api.POST("/order-items/{id}/done", { params: { path: { id: body.itemId } }, headers: { [IDEMPOTENCY_HEADER]: key }, signal })) as Promise<Order>);
  const prescribe = useRepeatSafe<PrescriptionBody, Order>(`prescribe:${encounterId}`, async ({ key, body }, signal) =>
    unwrap(api.POST("/encounters/{id}/prescriptions", { params: { path: { id: encounterId } }, body, headers: { [IDEMPOTENCY_HEADER]: key }, signal })) as Promise<Order>);
  const finish = useRepeatSafe<FinishSent, Finished>(`finish:${entry.entryId}`, async ({ key, body }, signal) =>
    unwrap(api.POST("/queue-entries/{id}/finish", { params: { path: { id: body.entryId } }, body: body.comeBack === null ? {} : { comeBackWithResults: body.comeBack }, headers: { [IDEMPOTENCY_HEADER]: key }, signal })));
  const read = useRepeatSafe<{ resultId: string }, unknown>(`read:${encounterId}`, async ({ key, body }, signal) =>
    unwrap(api.POST("/lab-results/{id}/reviewed", { params: { path: { id: body.resultId } }, headers: { [IDEMPOTENCY_HEADER]: key }, signal })));
  const book = useRepeatSafe<ReviewBody, Booked>(`book-review:${encounterId}`, async ({ key, body }, signal) =>
    unwrap(api.POST("/appointments", { body, headers: { [IDEMPOTENCY_HEADER]: key }, signal })));
  const steps = [readShown(read.state), order.state, procedures.state, record.state, prescribe.state, book.state, sign.state, finishShown(finish.state)] as WriteState<unknown, unknown>[];
  const sending = running || steps.some(state => state.kind === "sending");
  // While a step waits for its answer, what it sent is held as sent: the note, the tests and the medicines cannot change.
  // So while the patient is marked as gone: what was typed meanwhile would be lost with the visit.
  const goneWaiting = waitingIn(gone.state) !== null;
  const held = running || steps.some(state => waitingIn(state) !== null) || goneWaiting;
  const problem = stepProblem(steps);

  // Opening the private records (board 11c): with why, from the foot while it is asked.
  const glass = useRepeatSafe<{ reason: string }, Grant>(`glass:${entry.patient.id}`, async ({ key, body }, signal) =>
    unwrap(api.POST("/patients/{id}/break-glass", { params: { path: { id: entry.patient.id } }, body, headers: { [IDEMPOTENCY_HEADER]: key }, signal })));
  // While an opening waits for its answer, it is shown as sent, and only Try again goes on.
  const glassSent = waitingIn(glass.state)?.body ?? null;
  const glassing = draft.glass !== null || glassSent !== null;
  // A refusal shown is the one this asking came to, not one from before it was asked again.
  const [glassBefore, setGlassBefore] = useState<WriteState<unknown, unknown> | null>(null);
  const glassRefused = glass.state.kind === "refused" && glass.state !== glassBefore ? glass.state.error : null;
  const [glassShownProblem, setGlassShownProblem] = useState<ReasonProblem | null>(null);
  const [glassPointed, setGlassPointed] = useState(0);
  const glassHeading = useRef<HTMLHeadingElement>(null);
  const wasGlassing = useRef(glassing);
  const shut = withheld(consultation);
  const opened = useOpening(entry.patient.id);
  // An earlier visit's, while they are asked to be opened from it; else the visit's shown.
  const asked = glassing && draft.glassFor ? draft.glassFor : shut;
  // The visit read again once they are opened: until it is, what is shown is the read from before.
  const [glassRead, setGlassRead] = useState<{ kind: "reading" } | { kind: "failed"; why: string } | null>(null);
  // Opened, but what shows was read before they were: as when the panel is back from another patient before the visit is
  // read again, or that read failed. They are read again, not opened again.
  const readBefore = glassRead === null && opened !== null && shut.count > 0 && !glassing;

  // Cancelling a test or a prescription (board 11b): one at a time, with the foot's buttons while it is open.
  const cancel = useRepeatSafe<CancelSent, Order>(`cancel:${encounterId}`, async ({ key, body }, signal) => {
    const headers = { [IDEMPOTENCY_HEADER]: key };
    const why = { reason: body.reason };
    const { target } = body;
    return (target.kind === "test"
      ? await unwrap(api.POST("/order-items/{id}/cancel", { params: { path: { id: target.itemId } }, body: why, headers, signal }))
      : await unwrap(api.POST("/prescriptions/{id}/cancel", { params: { path: { id: target.orderId } }, body: why, headers, signal }))) as Order;
  });
  // While a cancel waits for its answer, it is shown as sent, and only Try again goes on.
  const cancelSent = waitingIn(cancel.state)?.body ?? null;
  const cancelling = cancelSent?.target ?? draft.cancel?.target ?? null;
  const cancelKey = cancelling && (cancelling.kind === "test" ? cancelling.itemId : cancelling.orderId);
  const cancelRefused = cancel.state.kind === "refused" && cancelling && sameTarget(cancel.state.action.body.target, cancelling) ? cancel.state.error : null;
  // Taken or cancelled at another computer: nothing is left to press, and the visit is read again to show it. Kept with
  // the draft, so a doctor back from another patient still reads it again before the press counts on what it shows.
  const cancelEnded = draft.cancel?.over === true || (cancelRefused !== null && cancelOver(cancelRefused));
  // Nothing else is cancelled until the visit is read again: another would close the box before it shows what changed.
  const cancelLocked = held || cancelSent !== null || cancel.state.kind === "sending" || cancelEnded || glassing;
  const [cancelShownProblem, setCancelShownProblem] = useState<ReasonProblem | null>(null);
  // Each press that finds something to put right points to it again.
  const [cancelPointed, setCancelPointed] = useState(0);
  const [cancelledNow, setCancelledNow] = useState<string | null>(null);
  // The visit read again once a cancel found it changed at another computer: the cancel stays until it is read.
  const [cancelRead, setCancelRead] = useState<{ kind: "reading" } | { kind: "failed"; why: string } | null>(null);
  const cancelHeading = useRef<HTMLHeadingElement>(null);
  const wasCancelling = useRef(cancelKey !== null);

  const doneSoFar = [
    progress.ordered > 0 ? words.doneSteps.ordered(progress.ordered) : null,
    progress.recorded > 0 ? words.doneSteps.recorded(progress.recorded) : null,
    progress.toRecord.length > 0 ? words.doneSteps.toRecord : null,
    progress.prescribed ? (progress.prescribed.number ? words.doneSteps.prescribedAs(progress.prescribed.number) : words.doneSteps.prescribed) : null,
    progress.booked ? words.doneSteps.booked(printedWeekday(progress.booked, today)) : null,
    progress.signed ? words.doneSteps.signed : null,
  ].filter(done => done !== null);

  // A refused prescription shows at its medicines whichever panel pressed: the refusal may have come while the doctor was
  // with another patient, before this panel was shown again (the first state), or after (a later one).
  const [medicineProblems, setMedicineProblems] = useState<MedicineProblems>(() => refusedMedicineFields(prescribe.state, draft.medicines));
  // The review's day to put right, once pressed, and each press that points to it.
  const [reviewProblem, setReviewProblem] = useState<string | null>(null);
  const [reviewPointed, setReviewPointed] = useState(0);
  const reviewDate = useRef<HTMLInputElement>(null);
  const foot = useRef<HTMLDivElement>(null);
  const [needsReason, setNeedsReason] = useState<ReadonlySet<string>>(() => new Set(allergicCodes(prescribe.state)));
  const [answered, setAnswered] = useState(prescribe.state);
  if (prescribe.state !== answered) {
    setAnswered(prescribe.state);
    if (prescribe.state.kind === "refused") {
      setMedicineProblems(refusedMedicineFields(prescribe.state, draft.medicines));
      setNeedsReason(known => new Set([...known, ...allergicCodes(prescribe.state)]));
    }
  }

  // The button that pressed may be gone once an answer comes: the main one takes the keyboard's place.
  useEffect(() => {
    if (problem?.kind === "no_answer")
      main.current?.focus();
  }, [problem?.kind]);
  // Asking whether the patient has gone changes the foot: its main button takes the keyboard.
  useEffect(() => {
    if (asking !== askedOnce.current)
      main.current?.focus();
    askedOnce.current = asking;
  }, [asking]);

  // The Done said already, so the press and the effect below say it once between them.
  const goneSaid = useRef<unknown>(null);

  /** Asks for the allergy typed, or sent with no answer yet, to be saved first: medicines are checked against those on record. */
  function allergyBefore(why: "send" | "gone"): boolean {
    if (!draft.allergy || (!allergyAwaited && draft.allergy.allergen.trim().length === 0))
      return false;
    setAllergyFirst(why);
    allergySave.current?.scrollIntoView({ block: "center" });
    allergySave.current?.focus({ preventScroll: true });
    return true;
  }

  async function pressGone() {
    // Once the visit is closed, neither an allergy nor a note's first save is taken on it: both are saved first. A mark
    // waiting for its answer is sent again as it was, with nothing asked first.
    if (!goneWaiting) {
      if (allergyBefore("gone"))
        return;
      setAllergyFirst(null);
      // Words typed are the API's to weigh: kept, they may say the patient was seen, and the mark is refused. Not saved,
      // the gone foot says why, and nothing is marked. The note as it started from the complaint is not the doctor's.
      const typed = mine ? !sameNote(note, draftFrom(mine, null)) : !sameNote(note, start) && hasWords(note);
      if (typed && !progress.signed) {
        // Held while it is saved, as the main button holds the panel: what it saves, and the mark, stay as pressed.
        setDraft(known => ({ ...known, pressing: true }));
        const saved = await saving.flush();
        setDraft(known => ({ ...known, pressing: false }));
        if (saved === null)
          return;
      }
    }
    const ended = await gone.press({ encounterId });
    // Said from here too: the queue read since may drop the patient as the answer comes, and this panel with them.
    if (ended.kind === "done" && goneSaid.current !== ended) {
      goneSaid.current = ended;
      onGone({ entryId: entry.entryId, name, left: ended.result });
    }
  }

  // The mark's Done, whichever press sent it: one answered while another patient was shown is said once this one is shown
  // again, never offered as a mark to make.
  useEffect(() => {
    if (gone.state.kind !== "done" || goneSaid.current === gone.state)
      return;
    goneSaid.current = gone.state;
    onGone({ entryId: entry.entryId, name, left: gone.state.result });
  }, [gone.state, entry.entryId, name, onGone]);

  // The cancel opened takes the keyboard, in view; closed, the keyboard goes back to the main button.
  useEffect(() => {
    if (cancelKey !== null) {
      cancelHeading.current?.scrollIntoView({ block: "center" });
      cancelHeading.current?.focus({ preventScroll: true });
    }
    else if (wasCancelling.current) {
      main.current?.focus();
    }
    wasCancelling.current = cancelKey !== null;
  }, [cancelKey]);
  useEffect(() => {
    if (cancel.state.kind === "no_answer" || cancelEnded || cancelRead?.kind === "failed")
      main.current?.focus();
  }, [cancel.state.kind, cancelEnded, cancelRead?.kind]);
  useEffect(() => {
    // Within the cancel: a medicine left to put right above it does not take the keyboard from its reason.
    if (cancelPointed > 0)
      showFirstProblem(cancelHeading.current?.parentElement ?? null);
  }, [cancelPointed]);

  // Opening asked takes the keyboard, in view; answered or left, the keyboard goes back to the main button.
  useEffect(() => {
    if (glassing) {
      glassHeading.current?.scrollIntoView({ block: "center" });
      glassHeading.current?.focus({ preventScroll: true });
    }
    else if (wasGlassing.current) {
      main.current?.focus();
    }
    wasGlassing.current = glassing;
  }, [glassing]);
  useEffect(() => {
    if (glass.state.kind === "no_answer")
      main.current?.focus();
  }, [glass.state.kind]);
  useEffect(() => {
    if (glassPointed > 0)
      showFirstProblem(work.current);
  }, [glassPointed]);

  useEffect(() => {
    if (reviewPointed > 0)
      showFirstProblem(foot.current);
  }, [reviewPointed]);

  // What must be put right on a medicine is brought into view, and the keyboard taken to its field, as at triage.
  useEffect(() => {
    if (Object.keys(medicineProblems).length === 0)
      return;
    const first = work.current?.querySelector("[data-problem]");
    first?.scrollIntoView({ block: "center" });
    first?.parentElement?.querySelector<HTMLElement>("input, select, button")?.focus({ preventScroll: true });
  }, [medicineProblems]);

  function changeReview(review: ReviewDraft) {
    setDraft(known => ({ ...known, review }));
    setReviewProblem(null);
  }

  function changeNote(update: Partial<NoteDraft>) {
    setDraft(known => ({ ...known, note: { ...(known.note ?? note), ...update } }));
  }

  function openCancel(target: CancelTarget) {
    setCancelShownProblem(null);
    setCancelledNow(null);
    setDraft(known => (known.cancel && sameTarget(known.cancel.target, target) ? known : { ...known, cancel: { target, pick: NO_REASON } }));
  }

  /** Asks why the private records are opened: those of an earlier visit, by its count and day, or of the visit shown. */
  function openGlass(of: { count: number; dates: string[] } | null) {
    setEarlier(false);
    setGlassShownProblem(null);
    setGlassBefore(glass.state);
    setCancelledNow(null);
    setDraft(known => ({ ...known, glass: known.glass ?? NO_REASON, glassFor: of }));
  }

  /** Opens the private records, with why; then the visit, and any earlier one opened later, is read again to show them. */
  async function pressGlass() {
    let body = glassSent;
    if (body === null) {
      if (!draft.glass)
        return;
      const pick = draft.glass;
      const found = glassProblem(pick);
      setGlassShownProblem(found);
      if (found !== null || pick.code === null) {
        setGlassPointed(count => count + 1);
        return;
      }
      body = { reason: glassReason({ code: pick.code, note: pick.note }) };
    }
    const ended = await glass.press(body);
    if (ended.kind === "done") {
      // Kept for every screen: once it ends, what it showed goes wherever it shows.
      keepOpening(queryClient, { patientId: entry.patient.id, encounterId: ended.result.encounterId, expiresAt: ended.result.expiresAt });
      setDraft(known => ({ ...known, glass: null, glassFor: null }));
      // Other visits are read afresh when shown; this one now, and a failed read is said, to read again without opening again.
      void queryClient.invalidateQueries({ predicate: query => query.queryKey[0] === "encounters" && query.queryKey[2] === "consultation" && query.queryKey[1] !== encounterId });
      await readOpened();
    }
  }

  async function readOpened(): Promise<boolean> {
    setGlassRead({ kind: "reading" });
    const { isError, error } = await onReadAgain();
    setGlassRead(isError ? { kind: "failed", why: failureText(error) } : null);
    return !isError;
  }

  /** Read them again, pressed: the button goes once they are read, and the main one takes the keyboard's place. */
  async function pressReadOpened() {
    if (await readOpened())
      main.current?.focus();
  }

  /** Cancels what is open, with why; once it is cancelled, the visit shows it so without another read. */
  async function pressCancel() {
    let body = cancelSent;
    if (body === null) {
      if (!draft.cancel)
        return;
      const { target, pick } = draft.cancel;
      const found = cancelProblem(pick);
      setCancelShownProblem(found);
      if (found !== null || pick.code === null) {
        setCancelPointed(count => count + 1);
        return;
      }
      body = { target, reason: cancelReason(target.kind, { code: pick.code, note: pick.note }) };
    }
    const { target } = body;
    const ended = await cancel.press(body);
    if (ended.kind === "done") {
      changeConsultation(queryClient, encounterId, known => withCancelled(known, ended.result), facility.id);
      setDraft(known => ({ ...known, cancel: null, progress: afterCancelled(known.progress, target) }));
      setCancelledNow(cancelledWords(target));
    }
    else if (ended.kind === "refused" && cancelOver(ended.error)) {
      setDraft(known => (known.cancel && sameTarget(known.cancel.target, target) ? { ...known, cancel: { ...known.cancel, over: true } } : known));
    }
  }

  /**
   * Reads the visit again once a cancel found it changed at another computer. The cancel stays, and nothing is sent on,
   * until it is read: then the press no longer counts on what was cancelled, by a press whose answer was lost or elsewhere.
   */
  async function readCancelled(target: CancelTarget) {
    setCancelRead({ kind: "reading" });
    const { isError, error } = await onReadAgain();
    if (isError) {
      setCancelRead({ kind: "failed", why: failureText(error) });
      return;
    }
    setCancelRead(null);
    const fresh = queryClient.getQueryData<Consultation>(consultationKey(encounterId));
    setDraft(known => ({ ...known, cancel: null, progress: fresh && cancelledIn(fresh, target) ? afterCancelled(known.progress, target) : known.progress }));
  }

  /** Sends the patient on, one step after another; a step done is shown as done and not done again. */
  async function press() {
    setCancelledNow(null);
    if (allergyBefore("send"))
      return;
    setAllergyFirst(null);
    setMedicineProblems({});
    // A medicine the patient is allergic to asks for a reason before it is sent again.
    const lines = draft.medicines.map(line => (needsReason.has(line.drug.code) && line.allergyOverride === null ? { ...line, allergyOverride: "" } : line));
    let prescription: PrescriptionBody | null = null;
    let problems = false;
    if (lines.length > 0) {
      const waiting = waitingIn(prescribe.state);
      const result = waiting ? { ok: true as const, body: waiting.body } : prescriptionBody(lines);
      if (result.ok)
        prescription = result.body;
      else
        setMedicineProblems(result.problems);
      problems = !result.ok;
    }
    // The review as it was sent while that waits for its answer, else as typed: cleared once booked. A day half typed is
    // not taken for none.
    let review: ReviewBody | null = waitingIn(book.state)?.body ?? null;
    if (!review) {
      const found = reviewDate.current?.validity.badInput ? { problem: en.appointments.typeDay } : reviewDay(draft.review, today);
      if ("problem" in found) {
        setReviewProblem(found.problem);
        // A medicine to put right is pointed to first.
        if (!problems)
          setReviewPointed(times => times + 1);
        return;
      }
      if (found.day)
        review = { patientId: entry.patient.id, servicePointId: clinic.id, date: found.day };
    }
    if (problems)
      return;
    setToRead(null);
    setDraft(known => ({ ...known, pressing: true }));
    let sent = false;
    try {
      const ended = await pressConsult(
        { send, draft, shown: consultation.results, prescription, review, entryId: entry.entryId, keepsNote: hasWords(note) || mine !== null, noteToSign },
        { save: async () => (await saving.flush()) !== null, read: step(read), order: step(order), procedures: step(procedures), record: step(record), prescribe: step(prescribe), book: step(book), sign: step(sign), finish: step(finish) },
        {
          placed: placed => changeConsultation(queryClient, encounterId, known => withOrder(known, placed), facility.id),
          recorded: (answered, itemId) => changeConsultation(queryClient, encounterId, known => withRecorded(known, answered, itemId), facility.id),
          signed: signed => changeConsultation(queryClient, encounterId, known => withSigned(known, signed), facility.id),
          draftNote: () => myDraft(queryClient.getQueryData<Consultation>(consultationKey(encounterId))?.notes ?? [], facility.membershipId),
        },
        setDraft,
      );
      if (ended.kind === "corrected" || ended.kind === "out") {
        setToRead({ why: ended.kind, read: await readResults() });
        results.current?.scrollIntoView({ block: "start" });
      }
      if (ended.kind === "sent") {
        sent = true;
        onSent({
          entryId: entry.entryId,
          name,
          kind: ended.to,
          prescription: ended.prescription,
          review: ended.review ? { date: ended.review, clinic: clinic.name } : null,
          comesBack: ended.comesBack && (ended.to === "pharmacy" || ended.to === "finish"),
          savedAt: clockTime(ended.finished.finished.endedAt ? new Date(ended.finished.finished.endedAt) : apiNow()),
        });
      }
    }
    finally {
      // A patient sent on has no draft left to change.
      if (!sent)
        setDraft(known => ({ ...known, pressing: false }));
    }
  }

  /** Reads the consultation again for its results, as the doctor asked; whether it was read. */
  async function readResults(): Promise<boolean> {
    setChecking({ kind: "checking" });
    const { isError, error } = await onReadAgain();
    setChecking(isError ? { kind: "failed", why: failureText(error) } : { kind: "checked", at: clockTime(apiNow()) });
    // What was asked to be read again is, whichever button read it: the results, and the private records opened.
    if (!isError) {
      setToRead(known => known && { ...known, read: true });
      setGlassRead(known => (known?.kind === "failed" ? null : known));
    }
    return !isError;
  }

  // While sending them on waits for its answer, the button says what it does again, whatever the screen shows by now.
  const unanswered = waitingIn(finish.state)?.body.to;
  const said = unanswered ? sentAgain(unanswered) : send;
  const label = sendLabel(said, name);
  // The review the press books: as it was sent while that waits for its answer, else the day typed.
  const waitingReview = waitingIn(book.state)?.body ?? null;
  // Held while it is sent, or the press or a mark runs, or sending them on awaits its answer: Try again then only sends
  // them on, and a review typed meanwhile would not be booked. One not sent yet is changed while an earlier step awaits
  // its answer, so a day passed meanwhile (the day typed is today after midnight) is put right before Try again books it.
  const reviewHeld = running || waitingReview !== null || waitingIn(finish.state) !== null || goneWaiting;
  const reviewAsked = reviewDay(draft.review, today);
  const reviewing = waitingReview !== null || ("day" in reviewAsked && reviewAsked.day !== null);
  const mainLabel = sending ? words.sending : problem?.kind === "no_answer" ? words.tryAgain(label) : label;
  const triaged = consultation.complaint ?? consultation.vitals.find(vital => !vital.enteredInError) ?? null;
  const prescriptions = consultation.orders.filter(written => written.prescription !== null);
  const lastVisit = lastVisitWords(consultation.lastVisit, today);

  const resultsPart = (consultation.results.length > 0 || waiting.length > 0) && (
    <div ref={results}>
      <Results results={consultation.results} waiting={waiting} checking={checking} held={held} onCheck={() => void readResults()} />
    </div>
  );
  const notePart = <NoteSection name={name} note={note} saving={saving.status} signedNow={progress.signed} held={held} signed={consultation.notes.filter(written => written.status === "signed" && written.kind === "consultation" && !written.enteredInError)} onChange={changeNote} />;
  // Keyed, so what is typed in their search boxes stays as the first result out moves them.
  // Held from the moment the patient is marked as gone, the note saved first included.
  const diagnosesPart = <Diagnoses key="diagnoses" encounterId={encounterId} diagnoses={consultation.diagnoses} held={goneWaiting || (asking && running)} />;
  const testsPart = (
    <Tests
      key="tests"
      draft={draft}
      ordered={consultation.orders.filter(placed => placed.prescription === null)}
      results={consultation.results}
      held={held}
      onChange={update => setDraft(known => ({ ...known, ...update(known) }))}
      cancelLocked={cancelLocked}
      onCancel={openCancel}
    />
  );
  const prescriptionOpen = back || draft.prescribing || draft.medicines.length > 0 || prescriptions.length > 0;
  const prescriptionPart = prescriptionOpen && (
    <Prescription
      key="prescription"
      lines={draft.medicines}
      onChange={update => setDraft(known => ({ ...known, medicines: update(known.medicines) }))}
      problems={medicineProblems}
      needsReason={needsReason}
      held={held}
      allergies={allergyWords}
      written={prescriptions}
      cancelLocked={cancelLocked}
      onCancel={openCancel}
    />
  );
  const canWait = waiting.length > 0 && (send.kind === "wait" || send.kind === "pharmacy" || send.kind === "finish");

  return (
    <Shell>
      <div className="flex flex-none flex-col gap-2 border-b border-secondary px-6 py-3.5">
        <NameLine name={name} details={details} />
        <div className="flex flex-wrap gap-x-5 gap-y-1 text-secondary-foreground">
          <span>
            {words.allergiesLabel}
            {" "}
            <strong className="text-foreground">{allergyWords}</strong>
          </span>
          {vitalsShown(consultation.vitals).map(vital => (
            <span key={vital.code}>
              {vital.label}
              {" "}
              <strong className="text-foreground">{vital.value}</strong>
            </span>
          ))}
        </div>
        {complaint && (
          <p>
            <span className="text-secondary-foreground">{words.todaysComplaint}</span>
            {" "}
            <strong>{complaint}</strong>
          </p>
        )}
      </div>
      {earlier && <EarlierVisits patientId={entry.patient.id} name={name} current={encounterId} onBack={() => setEarlier(false)} onOpenPrivate={openGlass} openDisabled={running || held || cancelling !== null || glassing || glassRead !== null || readBefore} />}
      {/* Positioned, so a label kept for screen readers alone stays inside it and never makes the page scroll. */}
      <div ref={work} className={cn("relative min-h-0 flex-1 flex-col overflow-y-auto px-6 py-5", earlier ? "hidden" : "flex")}>
        <div className="flex min-w-0 max-w-[1100px] flex-col gap-6">
          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
              {lastVisit ? <span>{lastVisit}</span> : <span className="text-secondary-foreground">{words.firstVisit}</span>}
              {/* Not while a cancel or an opening is asked: its foot, with any refusal, would be out of sight. */}
              <Button variant="quiet" disabled={running || cancelling !== null || glassing} onClick={() => setEarlier(true)}>{words.earlier.link}</Button>
              {!draft.allergy && <Button variant="quiet" disabled={running || goneWaiting} onClick={() => setDraft(known => ({ ...known, allergy: emptyAllergy }))}>{words.recordAllergy}</Button>}
            </div>
            {triaged && <p className="text-sm text-muted-foreground">{words.takenAtTriage(clockTime(new Date("recordedAt" in triaged ? triaged.recordedAt : triaged.observedAt)), triaged.recordedBy.name)}</p>}
          </div>
          {opened && <p role="status" className="rounded-lg border border-border-strong px-4 py-3">{openWords(opened)}</p>}
          {glassRead?.kind === "reading" && <p role="status" className="text-secondary-foreground">{words.privateRecords.reading}</p>}
          {glassRead?.kind === "failed" && (
            <Alert variant="problem">
              <AlertTitle>{words.privateRecords.notRead}</AlertTitle>
              <AlertDescription className="flex flex-col items-start gap-3">
                <p>{glassRead.why}</p>
                <Button variant="quiet" onClick={() => void pressReadOpened()}>{words.privateRecords.readAgain}</Button>
              </AlertDescription>
            </Alert>
          )}
          {readBefore && (
            <Alert variant="caution">
              <AlertTitle>{words.privateRecords.notRead}</AlertTitle>
              <AlertDescription className="flex flex-col items-start gap-3">
                <Button variant="quiet" onClick={() => void pressReadOpened()}>{words.privateRecords.readAgain}</Button>
              </AlertDescription>
            </Alert>
          )}
          {glassRead === null && !readBefore && (shut.count > 0 || glassing) && (
            <PrivateRecords
              count={asked.count}
              dates={datesWords(asked.dates, today)}
              name={name}
              asking={glassing
                ? {
                    pick: draft.glass ?? NO_REASON,
                    problem: glassShownProblem,
                    held: glassSent !== null,
                    onChange: (pick) => {
                      setDraft(known => ({ ...known, glass: known.glass && pick }));
                      setGlassShownProblem(null);
                    },
                  }
                : null}
              onOpen={() => openGlass(null)}
              openDisabled={running || held || cancelling !== null}
              headingRef={glassHeading}
            />
          )}
          {draft.allergy && (
            <AllergyForm
              patientId={entry.patient.id}
              encounterId={encounterId}
              allergy={draft.allergy}
              onChange={update => setDraft(known => ({ ...known, allergy: known.allergy && { ...known.allergy, ...update } }))}
              onDone={() => {
                setDraft(known => ({ ...known, allergy: null }));
                setAllergyFirst(null);
              }}
              saveRef={allergySave}
              running={running || goneWaiting}
              first={allergyFirst === "gone" ? (allergyAwaited ? words.allergyTryFirstGone(name) : words.allergyFirstGone(name)) : allergyFirst ? (allergyAwaited ? words.allergyTryFirst(name) : words.allergyFirst(name)) : null}
            />
          )}
          {back
            ? (
                <>
                  {resultsPart}
                  {diagnosesPart}
                  {prescriptionPart}
                  <details className="border-t border-secondary pt-1">
                    <summary className="flex min-h-11 cursor-pointer items-center font-semibold text-link">{words.results.noteFolded}</summary>
                    <div className="pt-2">{notePart}</div>
                  </details>
                  {testsPart}
                </>
              )
            : (
                <>
                  {resultsPart}
                  {notePart}
                  {diagnosesPart}
                  {testsPart}
                  {prescriptionPart}
                </>
              )}
          {cancelling && (
            <CancelBox
              key={cancelKey}
              target={cancelling}
              patient={name}
              pick={draft.cancel?.pick ?? NO_REASON}
              problem={cancelShownProblem}
              held={cancelSent !== null || cancel.state.kind === "sending" || cancelEnded}
              onChange={(pick) => {
                setDraft(known => ({ ...known, cancel: known.cancel && { ...known.cancel, pick } }));
                setCancelShownProblem(null);
              }}
              headingRef={cancelHeading}
            />
          )}
          <details className="border-t border-secondary pt-1">
            <summary className="flex min-h-11 cursor-pointer items-center font-semibold text-link">{words.howItWorks}</summary>
            <div className="flex flex-col gap-2 pb-2 text-secondary-foreground">
              <p>{words.howTests}</p>
              <p>{words.howProcedures}</p>
              <p>{words.howNote}</p>
              <p>{words.howPrescription}</p>
              <p>{words.howCancelCharge}</p>
              <p>{words.howCancelWhen}</p>
              <p>{words.howReview}</p>
            </div>
          </details>
        </div>
      </div>
      <div ref={foot} className={cn("flex-none flex-col gap-2 border-t border-border bg-card px-6 py-3.5 shadow-[0_-6px_16px_rgba(15,23,42,0.06)]", earlier ? "hidden" : "flex")}>
        {glassing
          ? (
              <GlassFoot
                sending={glass.state.kind === "sending"}
                noAnswer={glass.state.kind === "no_answer"}
                sent={glassSent !== null}
                refused={glassRefused}
                onPress={() => void pressGlass()}
                onKeep={() => {
                  setGlassShownProblem(null);
                  setDraft(known => ({ ...known, glass: null }));
                }}
                mainRef={main}
              />
            )
          : cancelling
          ? (
              <>
                {cancel.state.kind === "no_answer" && (
                  <Alert variant="problem">
                    <AlertTitle>{en.writes.noAnswerTitle}</AlertTitle>
                    <AlertDescription>{en.writes.noAnswer}</AlertDescription>
                  </Alert>
                )}
                {cancelRefused !== null && (
                  <Alert variant="problem">
                    <AlertTitle>{words.cancelling.notCancelled}</AlertTitle>
                    <AlertDescription>{failureText(cancelRefused)}</AlertDescription>
                  </Alert>
                )}
                {cancelEnded
                  ? (
                      <>
                        {cancelRead?.kind === "failed" && (
                          <Alert variant="problem">
                            <AlertDescription>{words.cancelling.readFailed(cancelRead.why)}</AlertDescription>
                          </Alert>
                        )}
                        <Button ref={main} disabled={cancelRead?.kind === "reading"} onClick={() => void readCancelled(cancelling)}>
                          {cancelRead?.kind === "reading" ? words.cancelling.reading : words.cancelling.readAgain}
                        </Button>
                        <p className="text-sm text-muted-foreground">{words.cancelling.underOver}</p>
                      </>
                    )
                  : (
                      <>
                        <div className="flex flex-wrap gap-3">
                          <Button ref={main} className="flex-[1_1_300px]" disabled={cancel.state.kind === "sending"} onClick={() => void pressCancel()}>
                            {cancel.state.kind === "sending"
                              ? words.cancelling.pressing
                              : cancelling.kind === "test"
                                ? (cancelSent ? words.cancelling.tryAgainTest : words.cancelling.pressTest)
                                : (cancelSent ? words.cancelling.tryAgainPrescription : words.cancelling.pressPrescription)}
                          </Button>
                          {cancelSent === null && (
                            <Button
                              variant="second"
                              className="flex-[0_1_260px]"
                              disabled={cancel.state.kind === "sending"}
                              onClick={() => {
                                setCancelShownProblem(null);
                                setDraft(known => ({ ...known, cancel: null }));
                              }}
                            >
                              {words.cancelling.keep}
                            </Button>
                          )}
                        </div>
                        <p className="text-sm text-muted-foreground">{cancelling.kind === "test" ? words.cancelling.underTest : words.cancelling.underPrescription}</p>
                      </>
                    )}
              </>
            )
          : asking
          ? (
              <GoneFoot
                name={name}
                gone={gone}
                onPress={() => void pressGone()}
                onBack={() => setAsking(false)}
                mainRef={main}
                preparing={running}
                first={saving.status.kind === "unsaved" ? { title: words.noteNotSaved, why: saving.status.why } : null}
              />
            )
          : (
              <>
                {cancelledNow && (
                  <Alert variant="done">
                    <AlertTitle>{cancelledNow}</AlertTitle>
                  </Alert>
                )}
                {toRead && (
                  <Alert variant="problem">
                    <AlertTitle>{problem ? words.results.changed : words.notSent(name)}</AlertTitle>
                    <AlertDescription>{[words.results.since[toRead.why], toRead.read ? words.results.readAgain : words.results.notReadAgain, ...doneSoFar].join(" ")}</AlertDescription>
                  </Alert>
                )}
                {problem?.kind === "no_answer" && (
                  <Alert variant="problem">
                    <AlertTitle>{en.writes.noAnswerTitle}</AlertTitle>
                    <AlertDescription>{en.writes.noAnswer}</AlertDescription>
                  </Alert>
                )}
                {problem?.kind === "refused" && (
                  <Alert variant="problem">
                    <AlertTitle>{words.notSent(name)}</AlertTitle>
                    <AlertDescription>{[failureText(problem.error), ...doneSoFar].join(" ")}</AlertDescription>
                  </Alert>
                )}
                {!problem && saving.status.kind === "unsaved" && (
                  <Alert variant="problem">
                    <AlertTitle>{words.noteNotSaved}</AlertTitle>
                    <AlertDescription>{saving.status.why}</AlertDescription>
                  </Alert>
                )}
                {canWait && (
                  <label className="flex min-h-11 items-center gap-2.5">
                    <input type="checkbox" checked={draft.noNeedToComeBack} disabled={held} onChange={event => setDraft(known => ({ ...known, noNeedToComeBack: event.target.checked }))} className="size-[22px] accent-selected" />
                    {words.results.noNeed(name)}
                  </label>
                )}
                {progress.booked
                  ? <p className="flex min-h-11 items-center font-semibold">{words.review.booked(printedWeekday(progress.booked, today), clinic.name)}</p>
                  : (
                      <ReviewIn
                        review={waitingReview ? { by: "date", typed: waitingReview.date } : draft.review}
                        today={today}
                        clinic={clinic.name}
                        held={reviewHeld}
                        problem={reviewProblem}
                        dateRef={reviewDate}
                        onChange={changeReview}
                      />
                    )}
                <div className="flex flex-wrap gap-3">
                  <Button ref={main} className="flex-[1_1_300px]" disabled={sending} onClick={() => void press()}>{mainLabel}</Button>
                  {!prescriptionOpen && (
                    <Button variant="second" className="flex-[0_1_260px]" disabled={sending} onClick={() => setDraft(known => ({ ...known, prescribing: true }))}>{words.writePrescription}</Button>
                  )}
                  {/* While the patient is being sent on, or waits for its answer, the only way on is Try again. */}
                  {!held && <Button variant="quiet" className="min-h-14 flex-[0_1_200px]" onClick={() => setAsking(true)}>{en.leftUnseen.gone}</Button>}
                </div>
                <p className="text-sm text-muted-foreground">
                  {[
                    said.kind === "lab" ? words.underLab(name) : said.kind === "pharmacy" ? words.underPharmacy : said.kind === "to_lab" ? words.underToLab(name) : said.kind === "wait" ? words.results.underWait(name) : words.underFinish,
                    consultation.results.length > 0 ? words.results.underRead : null,
                    draft.procedures.length > 0 ? words.underProcedures(draft.procedures.length) : null,
                    reviewing ? words.review.under : null,
                  ].filter(Boolean).join(" ")}
                </p>
              </>
            )}
      </div>
    </Shell>
  );
}

/** The doctor's note: four parts, saved as a draft while typed, and signed when the patient leaves the doctor. */
function NoteSection({ name, note, saving, signedNow, held, signed, onChange }: {
  name: string;
  note: NoteDraft;
  saving: NoteSaving;
  /** Whether the button signed the note: it is shown with the signed ones, and nothing more is typed. */
  signedNow: boolean;
  held: boolean;
  signed: Note[];
  onChange: (update: Partial<NoteDraft>) => void;
}) {
  const headingId = useId();
  const labels: Record<(typeof NOTE_PARTS)[number], string> = { presentingComplaint: words.notePart.presentingComplaint(name), history: words.notePart.history, examination: words.notePart.examination, plan: words.notePart.plan };
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id={headingId} className="text-lg font-semibold">{words.yourNote}</h2>
        <span role="status" className="text-sm text-muted-foreground">
          {signedNow ? words.noteSigned : saving.kind === "saving" ? words.noteSaving : saving.kind === "unsaved" ? (saving.noAnswer ? words.noteNoAnswer : words.noteRefused) : saving.at ? words.noteSavedAt(clockTime(new Date(saving.at))) : words.noteNotStarted}
        </span>
      </div>
      {signed.map(written => (
        <div key={written.id} className="flex flex-col gap-1 rounded-lg border border-border bg-muted px-3.5 py-2.5">
          <span className="text-sm font-semibold">{words.signedBy(written.writtenBy.name, clockTime(new Date(written.signedAt ?? written.updatedAt)))}</span>
          {NOTE_PARTS.map(part => written[part] && <p key={part}><span className="text-secondary-foreground">{`${labels[part]}: `}</span>{written[part]}</p>)}
        </div>
      ))}
      {!signedNow && (
        <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-2">
          {NOTE_PARTS.map(part => (
            <NotePart key={part} label={labels[part]} value={note[part]} disabled={held} onChange={value => onChange({ [part]: value })} />
          ))}
        </div>
      )}
    </section>
  );
}

function NotePart({ label, value, disabled, onChange }: { label: string; value: string; disabled: boolean; onChange: (value: string) => void }) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="font-semibold">{label}</label>
      <textarea id={id} rows={3} maxLength={NOTE_LIMITS.noteSection} value={value} disabled={disabled} onChange={event => onChange(event.target.value)} className="min-w-0 resize-y rounded-lg border border-input bg-card px-3 py-2.5 text-base text-foreground disabled:bg-muted" />
    </div>
  );
}

/**
 * The diagnoses, found by name with no codes shown (`GET /icd-codes?q=`).
 * One is recorded as soon as it is picked, as not confirmed yet; the first
 * is the main one. Each can then be confirmed, ruled out, or made the main one.
 * Nothing is changed while `held`: the patient is being marked as gone, and
 * the visit may be closed by the time a change lands.
 */
function Diagnoses({ encounterId, diagnoses, held }: { encounterId: string; diagnoses: Diagnosis[]; held: boolean }) {
  const queryClient = useQueryClient();
  const { facility } = useWorking();
  const [find, setFind] = useState("");
  const typed = useDebounced(find, 300);
  const codes = useIcdCodes(typed);
  const standing = diagnoses.filter(diagnosis => diagnosis.endedAt === null);
  const ended = diagnoses.filter(diagnosis => diagnosis.endedAt !== null);
  const current = searchedNow(find, typed);
  const shown = current ? (codes.data ?? []).filter(code => !standing.some(diagnosis => diagnosis.code === code.code)).slice(0, 8) : [];
  const add = useRepeatSafe<{ code: string; certainty: "provisional"; principal?: boolean }, Diagnosis>(`diagnose:${encounterId}`, async ({ key, body }, signal) =>
    unwrap(api.POST("/encounters/{id}/diagnoses", { params: { path: { id: encounterId } }, body, headers: { [IDEMPOTENCY_HEADER]: key }, signal })) as Promise<Diagnosis>);
  const waiting = waitingIn(add.state);
  // One main diagnosis is changed at a time, for the whole visit, until its answer comes: the API answers with the new
  // main one alone, so two at once could be shown the wrong way round. One action for the visit, so a change left
  // with no answer still holds the others when the patient is shown again, and only its own Try again is offered.
  const principal = useRepeatSafe<{ diagnosisId: string }, Diagnosis>(`principal:${encounterId}`, async ({ key, body }, signal) =>
    unwrap(api.POST("/diagnoses/{id}/principal", { params: { path: { id: body.diagnosisId } }, headers: { [IDEMPOTENCY_HEADER]: key }, signal })) as Promise<Diagnosis>);
  const changing = waitingIn(principal.state);
  const mainFor = sentIn(principal.state)?.body.diagnosisId ?? null;
  // The diagnosis a main change is for may no longer stand, ruled out by another clinician on the visit meanwhile: its
  // row is gone, so the change's Try again, or its refusal, shows here instead, and the other rows are never held for good.
  const mainRowGone = mainFor !== null && !standing.some(diagnosis => diagnosis.id === mainFor);

  /** Shows a diagnosis as the API answered. */
  const put = (change: (known: Consultation) => Consultation) => changeConsultation(queryClient, encounterId, change, facility.id);

  async function makeMain(diagnosisId: string) {
    const ended = await principal.press({ diagnosisId });
    if (ended.kind === "done")
      put(known => withMain(known, ended.result));
  }

  async function pick(code: string) {
    const ended = await add.press(waiting?.body ?? { code, certainty: "provisional", ...(standing.length === 0 ? { principal: true } : {}) });
    if (ended.kind === "done") {
      put(known => withNewDiagnosis(known, ended.result));
      setFind("");
    }
  }

  return (
    <section className="flex flex-col gap-2.5 border-t border-secondary pt-5">
      <TextField
        label={words.diagnosis}
        labelClassName="text-lg"
        type="search"
        autoComplete="off"
        placeholder={words.findDiagnosisHint}
        value={find}
        disabled={waiting !== null || held}
        onChange={event => setFind(event.target.value)}
        inputClassName="h-[52px]"
      />
      {codes.isError && <p role="alert" className="text-sm font-semibold text-problem-foreground">{words.searchFailed(failureText(codes.error))}</p>}
      {current && codes.data && shown.length === 0 && <p className="text-secondary-foreground">{words.noDiagnosis}</p>}
      {(shown.length > 0 || waiting) && (
        <ul aria-label={words.diagnosesFound} className="flex flex-col gap-1">
          {shown.map(code => (
            <li key={code.code}>
              <button type="button" disabled={held || add.state.kind === "sending" || (waiting !== null && waiting.body.code !== code.code)} onClick={() => void pick(code.code)} className="flex min-h-11 w-full items-center rounded-lg border border-border px-3.5 text-left hover:bg-muted disabled:opacity-60">
                {code.title}
              </button>
            </li>
          ))}
        </ul>
      )}
      <WriteProblem state={add.state} tryAgain={waiting && !held ? () => void pick(waiting.body.code) : null} />
      {mainRowGone && <WriteProblem state={principal.state} tryAgain={changing && !held ? () => void makeMain(changing.body.diagnosisId) : null} />}
      {standing.map(diagnosis => (
        <DiagnosisRow
          key={diagnosis.id}
          diagnosis={diagnosis}
          main={mainFor === diagnosis.id ? principal.state : READY}
          mainHeld={principal.state.kind === "sending" || (changing !== null && changing.body.diagnosisId !== diagnosis.id)}
          held={held}
          onMakeMain={() => void makeMain(diagnosis.id)}
          onChanged={changed => put(known => withDiagnosis(known, changed))}
        />
      ))}
      {ended.length > 0 && <p className="text-sm text-muted-foreground">{words.ruledOut(ended.map(diagnosis => diagnosis.title).join(", "))}</p>}
    </section>
  );
}

function DiagnosisRow({ diagnosis, main, mainHeld, held, onMakeMain, onChanged }: {
  diagnosis: Diagnosis;
  /** Where making this one the main one stands. */
  main: WriteState<unknown, unknown>;
  /** Whether a main change is being sent, or another row's waits for its answer. */
  mainHeld: boolean;
  /** Whether every change waits: the patient is being marked as gone. */
  held: boolean;
  onMakeMain: () => void;
  /** Shows the API's answer to a confirmation or a ruling out. */
  onChanged: (diagnosis: Diagnosis) => void;
}) {
  const id = diagnosis.id;
  const confirm = useRepeatSafe<null, Diagnosis>(`confirm:${id}`, async ({ key }, signal) =>
    unwrap(api.POST("/diagnoses/{id}/confirm", { params: { path: { id } }, headers: { [IDEMPOTENCY_HEADER]: key }, signal })) as Promise<Diagnosis>);
  const end = useRepeatSafe<null, Diagnosis>(`rule-out:${id}`, async ({ key }, signal) =>
    unwrap(api.POST("/diagnoses/{id}/end", { params: { path: { id } }, body: { reason: "ruled_out" }, headers: { [IDEMPOTENCY_HEADER]: key }, signal })) as Promise<Diagnosis>);
  const busy = held || [confirm.state, end.state].some(state => state.kind === "sending");
  // While making this one the main one waits for its answer, it is neither confirmed nor ruled out: its Try again stays
  // on the screen, and the answer, when it comes, is the diagnosis as the screen shows it.
  const mainWaits = waitingIn(main) !== null;

  async function run(action: typeof confirm) {
    const ended = await action.press(null);
    if (ended.kind === "done")
      onChanged(ended.result);
  }

  const states = [confirm.state, end.state, main] as WriteState<unknown, unknown>[];
  const problem = stepProblem(states);
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border px-3.5 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <span className="flex flex-col">
          <span className="font-bold">{diagnosis.title}</span>
          <span className="text-sm text-muted-foreground">{[diagnosis.rank === "principal" ? words.mainDiagnosis : words.otherDiagnosis, diagnosis.certainty === "confirmed" ? words.confirmed : words.notConfirmed].join(" · ")}</span>
        </span>
        <span className="flex flex-wrap gap-2">
          {/* A change with no answer keeps its Try again, even once a fresh read shows it went through. */}
          {(diagnosis.rank !== "principal" || main.kind === "no_answer") && <Button variant="quiet" disabled={busy || mainHeld} onClick={onMakeMain}>{main.kind === "no_answer" ? words.tryAgainShort : words.makeMain}</Button>}
          {diagnosis.certainty !== "confirmed" && <Button variant="quiet" aria-label={words.confirmWho(diagnosis.title)} disabled={busy || mainWaits} onClick={() => void run(confirm)}>{confirm.state.kind === "no_answer" ? words.tryAgainShort : words.confirm}</Button>}
          <Button variant="quiet" aria-label={words.ruleOutWho(diagnosis.title)} disabled={busy || mainWaits} onClick={() => void run(end)}>{end.state.kind === "no_answer" ? words.tryAgainShort : words.ruleOut}</Button>
        </span>
      </div>
      {problem && <p role="alert" className="text-sm font-semibold text-problem-foreground">{problem.kind === "refused" ? failureText(problem.error) : en.writes.noAnswerTitle}</p>}
    </div>
  );
}

function Picked({ one, onRemove }: { one: Orderable; onRemove: () => void }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-border px-3.5 py-1">
      <span className="font-semibold">
        {one.name}
        {one.kind === "procedure" && <span className="font-normal text-secondary-foreground">{` · ${words.procedure}`}</span>}
      </span>
      <span className="flex items-center gap-3">
        <span>{one.priceCents === null ? words.noPrice : formatKes(one.priceCents)}</span>
        <Button variant="link" aria-label={words.removeWho(one.name)} onClick={onRemove}>{words.remove}</Button>
      </span>
    </div>
  );
}

/** A write's problem beside what sent it: no answer, with Try again, or a refusal in the API's words. */
function WriteProblem({ state, tryAgain }: { state: WriteState<unknown, unknown>; tryAgain: (() => void) | null }) {
  if (state.kind === "no_answer") {
    return (
      <Alert variant="problem">
        <AlertTitle>{en.writes.noAnswerTitle}</AlertTitle>
        <AlertDescription>{en.writes.noAnswer}</AlertDescription>
        {tryAgain && <Button variant="link" className="self-start" onClick={tryAgain}>{en.errors.tryAgain}</Button>}
      </Alert>
    );
  }
  if (state.kind === "refused") {
    return (
      <Alert variant="problem">
        <AlertTitle>{en.writes.notDone}</AlertTitle>
        <AlertDescription>{failureText(state.error)}</AlertDescription>
      </Alert>
    );
  }
  return null;
}

/**
 * The lab tests and the procedures, found in one search by name with their
 * price: those on this visit, and those picked. The main button orders the
 * tests, and records the procedures as done by the doctor.
 */
function Tests({ draft, ordered, results, held, onChange, cancelLocked, onCancel }: {
  draft: ConsultDraft;
  ordered: Order[];
  results: Result[];
  held: boolean;
  onChange: (update: (known: ConsultDraft) => Partial<ConsultDraft>) => void;
  /** Whether a cancel cannot be opened now: a write waits for its answer. */
  cancelLocked: boolean;
  onCancel: (target: CancelTarget) => void;
}) {
  const [find, setFind] = useState("");
  const tests = useLabTests();
  const prices = usePriceList();
  const offered = tests.data && prices.data ? orderables(tests.data, prices.data, new Set([...draft.picked, ...draft.procedures])) : null;
  const isPicked = (one: Orderable) => (one.kind === "test" ? draft.picked : draft.procedures).includes(one.id);
  const picked = (offered ?? []).filter(isPicked);
  const shown = offered && find.trim() ? testsMatching(offered, find).filter(one => !isPicked(one)).slice(0, 8) : [];
  const items = ordered.flatMap(placed => placed.items.filter(item => item.kind === "lab" || item.kind === "service").map(item => ({ ...item, urgency: placed.urgency })));

  function pick(one: Orderable) {
    onChange(known => (one.kind === "test" ? { picked: [...known.picked, one.id] } : { procedures: [...known.procedures, one.id] }));
    setFind("");
  }

  function drop(one: Orderable) {
    onChange(known => (one.kind === "test" ? { picked: known.picked.filter(id => id !== one.id) } : { procedures: known.procedures.filter(id => id !== one.id) }));
  }

  return (
    <section className="flex flex-col gap-2.5 border-t border-secondary pt-5">
      <fieldset disabled={held} className="flex min-w-0 flex-col gap-2.5">
        <TextField
          label={words.tests}
          labelClassName="text-lg"
          type="search"
          autoComplete="off"
          placeholder={words.findTestHint}
          value={find}
          onChange={event => setFind(event.target.value)}
          inputClassName="h-[52px]"
        />
        {(tests.isError || prices.isError) && <p role="alert" className="text-sm font-semibold text-problem-foreground">{words.testsReadFailed(failureText(tests.error ?? prices.error))}</p>}
        {offered && find.trim() && shown.length === 0 && <p className="text-secondary-foreground">{words.noTest}</p>}
        {shown.length > 0 && (
          <ul aria-label={words.testsFound} className="flex flex-col gap-1">
            {shown.map(one => (
              <li key={`${one.kind}:${one.id}`}>
                <button
                  type="button"
                  onClick={() => pick(one)}
                  className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg border border-border px-3.5 text-left hover:bg-muted"
                >
                  <span>
                    {one.name}
                    {one.kind === "procedure" && <span className="text-secondary-foreground">{` · ${words.procedure}`}</span>}
                  </span>
                  <span className="text-secondary-foreground">{one.priceCents === null ? words.noPrice : formatKes(one.priceCents)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {picked.filter(one => one.kind === "test").map(one => <Picked key={one.id} one={one} onRemove={() => drop(one)} />)}
        {/* The tests' urgency, under the tests it is for. */}
        {draft.picked.length > 0 && (
          <label className="flex min-h-11 items-center gap-2.5">
            <input type="checkbox" checked={draft.urgent} onChange={event => onChange(() => ({ urgent: event.target.checked }))} className="size-[22px] accent-selected" />
            {words.urgent}
          </label>
        )}
        {picked.filter(one => one.kind === "procedure").map(one => <Picked key={one.id} one={one} onRemove={() => drop(one)} />)}
      </fieldset>
      {items.length > 0 && (
        <ul aria-label={words.testsOrdered} className="flex flex-col gap-1">
          {items.map(item => (
            <li key={item.id} className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted px-3.5 py-2">
              <span className="flex flex-col">
                <span className="font-semibold">{item.name}</span>
                <span className="text-sm text-secondary-foreground">
                  {item.kind === "service" ? words.procedureStatus[item.status] : [testStatus(item, results), item.urgency === "urgent" ? words.urgentShort : null].filter(Boolean).join(" · ")}
                </span>
              </span>
              <span className="flex flex-none items-center gap-3">
                {item.amountCents !== null && <span>{formatKes(item.amountCents)}</span>}
                {cancellableTest(item) && (
                  <Button variant="quiet" aria-label={words.cancelling.testWho(item.name)} disabled={cancelLocked} onClick={() => onCancel({ kind: "test", itemId: item.id, name: item.name })}>
                    {words.cancelling.test}
                  </Button>
                )}
                {takenByLab(item, results) && <span className="text-sm text-secondary-foreground">{words.cancelling.taken}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
