"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import type { ConsultDraft, Finished, FinishSent, OrderBody } from "@/lib/consult-press";
import type { Consultation, Diagnosis, MedicineProblems, Note, NoteDraft, Order, Orderable, PrescriptionBody, Result } from "@/lib/consultation";
import type { QueueEntry } from "@/lib/triage";

import { useWorking } from "@/components/facility-gate";
import { TextField } from "@/components/text-field";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { changeConsultation, consultationKey, useConsultation, useIcdCodes } from "@/hooks/use-consultation";
import { useDebounced } from "@/hooks/use-debounced";
import { useLabTests, usePriceList } from "@/hooks/use-desk";
import { type NoteSaving, useNoteDraft } from "@/hooks/use-note-draft";
import { useAwaited, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { failureText, unwrap } from "@/lib/api/refusal";
import { apiNow } from "@/lib/api/clock";
import { IDEMPOTENCY_HEADER, READY, sentIn, waitingIn, type WriteState } from "@/lib/api/repeat-safe";
import { finishShown, pressConsult, readShown, type Step } from "@/lib/consult-press";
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
  SEARCH_FROM,
  sendFor,
  sendLabel,
  testStatus,
  vitalsShown,
} from "@/lib/consultation";
import { businessDate, clockTime } from "@/lib/dates";
import { formatKes } from "@/lib/money";
import { cn } from "@/lib/utils";
import { ageWords, emptyAllergy } from "@/lib/triage";
import { testsMatching } from "@/lib/walk-in";
import { en } from "@/strings/en";

import { AllergyForm } from "./allergy-form";
import { EarlierVisits } from "./earlier-visits";
import { Prescription } from "./prescription";
import { type Checking, Results } from "./results";

const words = en.consultation;

/** A patient sent on: what their Done says. */
export interface Sent {
  entryId: string;
  name: string;
  kind: "lab" | "wait" | "pharmacy" | "finish";
  prescription: string | null;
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
 */
export function PatientPanel({ entry, draft, setDraft, onSent }: {
  entry: QueueEntry;
  draft: ConsultDraft;
  setDraft: (update: (known: ConsultDraft) => ConsultDraft) => void;
  onSent: (sent: Sent) => void;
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
  return <Consult entry={entry} details={details} consultation={consultation.data} onReadAgain={consultation.refetch} draft={draft} setDraft={setDraft} onSent={onSent} />;
}

/** The problem a step met, beside the main button: none, no answer yet (Try again), or a refusal in the API's words. */
function stepProblem(states: WriteState<unknown, unknown>[]): WriteState<unknown, unknown> | null {
  return states.find(state => state.kind === "no_answer") ?? states.find(state => state.kind === "refused") ?? null;
}

/** One repeat-safe write, as the press sends it. */
const step = <Body, Done>(action: { state: WriteState<Body, Done>; press: (body: Body) => Promise<WriteState<Body, Done>> }): Step<Body, Done> => ({ waiting: waitingIn(action.state)?.body ?? null, press: action.press });

function Consult({ entry, details, consultation, onReadAgain, draft, setDraft, onSent }: {
  entry: QueueEntry;
  details: string;
  consultation: Consultation;
  /** Reads the consultation again (audited), for results that have come since. */
  onReadAgain: () => Promise<{ isError: boolean; error: unknown }>;
  draft: ConsultDraft;
  setDraft: (update: (known: ConsultDraft) => ConsultDraft) => void;
  onSent: (sent: Sent) => void;
}) {
  const { facility } = useWorking();
  const queryClient = useQueryClient();
  const encounterId = entry.encounterId;
  const name = entry.patient.name;
  const today = businessDate();
  const complaint = consultation.complaint?.text ?? null;
  const { progress } = draft;
  const mine = myDraft(consultation.notes, facility.membershipId);
  const start = draftFrom(null, complaint);
  const note = draft.note ?? draftFrom(mine, complaint);
  // Once a press has signed the note, nothing more is saved or signed until the patient is sent on.
  const saving = useNoteDraft({ encounterId, saved: mine, start, draft: progress.signed ? start : note });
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
  const [allergyFirst, setAllergyFirst] = useState(false);

  const order = useRepeatSafe<OrderBody, Order>(`order:${encounterId}`, async ({ key, body }, signal) =>
    unwrap(api.POST("/encounters/{id}/orders", { params: { path: { id: encounterId } }, body, headers: { [IDEMPOTENCY_HEADER]: key }, signal })) as Promise<Order>);
  const procedures = useRepeatSafe<OrderBody, Order>(`procedures:${encounterId}`, async ({ key, body }, signal) =>
    unwrap(api.POST("/encounters/{id}/orders", { params: { path: { id: encounterId } }, body, headers: { [IDEMPOTENCY_HEADER]: key }, signal })) as Promise<Order>);
  const record = useRepeatSafe<{ itemId: string }, Order>(`record:${encounterId}`, async ({ key, body }, signal) =>
    unwrap(api.POST("/order-items/{id}/done", { params: { path: { id: body.itemId } }, headers: { [IDEMPOTENCY_HEADER]: key }, signal })) as Promise<Order>);
  const prescribe = useRepeatSafe<PrescriptionBody, Order>(`prescribe:${encounterId}`, async ({ key, body }, signal) =>
    unwrap(api.POST("/encounters/{id}/prescriptions", { params: { path: { id: encounterId } }, body, headers: { [IDEMPOTENCY_HEADER]: key }, signal })) as Promise<Order>);
  const sign = useRepeatSafe<{ noteId: string }, Note>(`sign:${encounterId}`, async ({ key, body }, signal) =>
    unwrap(api.POST("/notes/{id}/sign", { params: { path: { id: body.noteId } }, headers: { [IDEMPOTENCY_HEADER]: key }, signal })) as Promise<Note>);
  const finish = useRepeatSafe<FinishSent, Finished>(`finish:${entry.entryId}`, async ({ key, body }, signal) =>
    unwrap(api.POST("/queue-entries/{id}/finish", { params: { path: { id: body.entryId } }, body: body.comeBack === null ? {} : { comeBackWithResults: body.comeBack }, headers: { [IDEMPOTENCY_HEADER]: key }, signal })));
  const read = useRepeatSafe<{ resultId: string }, unknown>(`read:${encounterId}`, async ({ key, body }, signal) =>
    unwrap(api.POST("/lab-results/{id}/reviewed", { params: { path: { id: body.resultId } }, headers: { [IDEMPOTENCY_HEADER]: key }, signal })));
  const steps = [readShown(read.state), order.state, procedures.state, record.state, prescribe.state, sign.state, finishShown(finish.state)] as WriteState<unknown, unknown>[];
  const sending = running || steps.some(state => state.kind === "sending");
  // While a step waits for its answer, what it sent is held as sent: the note, the tests and the medicines cannot change.
  const held = running || steps.some(state => waitingIn(state) !== null);
  const problem = stepProblem(steps);
  const doneSoFar = [
    progress.ordered > 0 ? words.doneSteps.ordered(progress.ordered) : null,
    progress.recorded > 0 ? words.doneSteps.recorded(progress.recorded) : null,
    progress.toRecord.length > 0 ? words.doneSteps.toRecord : null,
    progress.prescribed ? (progress.prescribed.number ? words.doneSteps.prescribedAs(progress.prescribed.number) : words.doneSteps.prescribed) : null,
    progress.signed ? words.doneSteps.signed : null,
  ].filter(done => done !== null);

  // A refused prescription shows at its medicines whichever panel pressed: the refusal may have come while the doctor was
  // with another patient, before this panel was shown again (the first state), or after (a later one).
  const [medicineProblems, setMedicineProblems] = useState<MedicineProblems>(() => refusedMedicineFields(prescribe.state, draft.medicines));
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

  // What must be put right on a medicine is brought into view, and the keyboard taken to its field, as at triage.
  useEffect(() => {
    if (Object.keys(medicineProblems).length === 0)
      return;
    const first = work.current?.querySelector("[data-problem]");
    first?.scrollIntoView({ block: "center" });
    first?.parentElement?.querySelector<HTMLElement>("input, select, button")?.focus({ preventScroll: true });
  }, [medicineProblems]);

  function changeNote(update: Partial<NoteDraft>) {
    setDraft(known => ({ ...known, note: { ...(known.note ?? note), ...update } }));
  }

  /** Sends the patient on, one step after another; a step done is shown as done and not done again. */
  async function press() {
    if (draft.allergy && (allergyAwaited || draft.allergy.allergen.trim().length > 0)) {
      setAllergyFirst(true);
      allergySave.current?.scrollIntoView({ block: "center" });
      allergySave.current?.focus({ preventScroll: true });
      return;
    }
    setAllergyFirst(false);
    setMedicineProblems({});
    // A medicine the patient is allergic to asks for a reason before it is sent again.
    const lines = draft.medicines.map(line => (needsReason.has(line.drug.code) && line.allergyOverride === null ? { ...line, allergyOverride: "" } : line));
    let prescription: PrescriptionBody | null = null;
    if (lines.length > 0) {
      const waiting = waitingIn(prescribe.state);
      const result = waiting ? { ok: true as const, body: waiting.body } : prescriptionBody(lines);
      if (!result.ok) {
        setMedicineProblems(result.problems);
        return;
      }
      prescription = result.body;
    }
    setToRead(null);
    setDraft(known => ({ ...known, pressing: true }));
    let sent = false;
    try {
      const ended = await pressConsult(
        { send, draft, shown: consultation.results, prescription, entryId: entry.entryId, keepsNote: hasWords(note) || mine !== null, noteToSign },
        { save: async () => (await saving.flush()) !== null, read: step(read), order: step(order), procedures: step(procedures), record: step(record), prescribe: step(prescribe), sign: step(sign), finish: step(finish) },
        {
          placed: placed => changeConsultation(queryClient, encounterId, known => ({ ...known, orders: withOrder(known.orders, placed) })),
          recorded: done => changeConsultation(queryClient, encounterId, known => ({ ...known, orders: known.orders.map(placed => (placed.id === done.id ? done : placed)) })),
          signed: signed => changeConsultation(queryClient, encounterId, known => ({ ...known, notes: known.notes.map(known => (known.id === signed.id ? signed : known)) })),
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
          kind: send.kind === "lab" || send.kind === "to_lab" ? "lab" : send.kind,
          prescription: ended.prescription,
          comesBack: ended.comesBack && (send.kind === "pharmacy" || send.kind === "finish"),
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
    // What was asked to be read again is, whichever button read it.
    if (!isError)
      setToRead(known => known && { ...known, read: true });
    return !isError;
  }

  const label = sendLabel(send, name);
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
  const diagnosesPart = <Diagnoses key="diagnoses" encounterId={encounterId} diagnoses={consultation.diagnoses} />;
  const testsPart = (
    <Tests
      key="tests"
      draft={draft}
      ordered={consultation.orders.filter(placed => placed.prescription === null)}
      results={consultation.results}
      held={held}
      onChange={update => setDraft(known => ({ ...known, ...update(known) }))}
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
      {earlier && <EarlierVisits patientId={entry.patient.id} current={encounterId} onBack={() => setEarlier(false)} />}
      {/* Positioned, so a label kept for screen readers alone stays inside it and never makes the page scroll. */}
      <div ref={work} className={cn("relative min-h-0 flex-1 flex-col overflow-y-auto px-6 py-5", earlier ? "hidden" : "flex")}>
        <div className="flex min-w-0 max-w-[1100px] flex-col gap-6">
          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
              {lastVisit ? <span>{lastVisit}</span> : <span className="text-secondary-foreground">{words.firstVisit}</span>}
              <Button variant="quiet" disabled={running} onClick={() => setEarlier(true)}>{words.earlier.link}</Button>
              {!draft.allergy && <Button variant="quiet" disabled={running} onClick={() => setDraft(known => ({ ...known, allergy: emptyAllergy }))}>{words.recordAllergy}</Button>}
            </div>
            {triaged && <p className="text-sm text-muted-foreground">{words.takenAtTriage(clockTime(new Date("recordedAt" in triaged ? triaged.recordedAt : triaged.observedAt)), triaged.recordedBy.name)}</p>}
            {consultation.restricted.length > 0 && <p className="text-sm text-muted-foreground">{words.restricted(consultation.restricted.length)}</p>}
          </div>
          {draft.allergy && (
            <AllergyForm
              patientId={entry.patient.id}
              encounterId={encounterId}
              allergy={draft.allergy}
              onChange={update => setDraft(known => ({ ...known, allergy: known.allergy && { ...known.allergy, ...update } }))}
              onDone={() => {
                setDraft(known => ({ ...known, allergy: null }));
                setAllergyFirst(false);
              }}
              saveRef={allergySave}
              running={running}
              first={allergyFirst ? (allergyAwaited ? words.allergyTryFirst(name) : words.allergyFirst(name)) : null}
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
          <details className="border-t border-secondary pt-1">
            <summary className="flex min-h-11 cursor-pointer items-center font-semibold text-link">{words.howItWorks}</summary>
            <div className="flex flex-col gap-2 pb-2 text-secondary-foreground">
              <p>{words.howTests}</p>
              <p>{words.howProcedures}</p>
              <p>{words.howNote}</p>
              <p>{words.howPrescription}</p>
            </div>
          </details>
        </div>
      </div>
      <div className={cn("flex-none flex-col gap-2 border-t border-border bg-card px-6 py-3.5 shadow-[0_-6px_16px_rgba(15,23,42,0.06)]", earlier ? "hidden" : "flex")}>
        {toRead && !problem && (
          <Alert variant="problem">
            <AlertTitle>{words.notSent(name)}</AlertTitle>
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
        <div className="flex flex-wrap gap-3">
          <Button ref={main} className="flex-[1_1_300px]" disabled={sending} onClick={() => void press()}>{mainLabel}</Button>
          {!prescriptionOpen && (
            <Button variant="second" className="flex-[0_1_260px]" disabled={sending} onClick={() => setDraft(known => ({ ...known, prescribing: true }))}>{words.writePrescription}</Button>
          )}
        </div>
        <p className="text-sm text-muted-foreground">
          {[
            send.kind === "lab" ? words.underLab(name) : send.kind === "pharmacy" ? words.underPharmacy : send.kind === "to_lab" ? words.underToLab(name) : send.kind === "wait" ? words.results.underWait(name) : words.underFinish,
            consultation.results.length > 0 ? words.results.underRead : null,
            draft.procedures.length > 0 ? words.underProcedures(draft.procedures.length) : null,
          ].filter(Boolean).join(" ")}
        </p>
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
 */
function Diagnoses({ encounterId, diagnoses }: { encounterId: string; diagnoses: Diagnosis[] }) {
  const queryClient = useQueryClient();
  const [find, setFind] = useState("");
  const typed = useDebounced(find, 300);
  const codes = useIcdCodes(typed);
  const standing = diagnoses.filter(diagnosis => diagnosis.endedAt === null);
  const ended = diagnoses.filter(diagnosis => diagnosis.endedAt !== null);
  const shown = find.trim().length >= SEARCH_FROM ? (codes.data ?? []).filter(code => !standing.some(diagnosis => diagnosis.code === code.code)).slice(0, 8) : [];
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

  /**
   * Shows a diagnosis as the API answered. Only adding one or making one the main one changes which is main: a
   * confirmation or a ruling out answers with the rank it found, which a main change sent meanwhile may have changed.
   */
  function put(diagnosis: Diagnosis, ranks: boolean) {
    changeConsultation(queryClient, encounterId, known => {
      const cached = known.diagnoses.find(shown => shown.id === diagnosis.id);
      // A main change's answer moves the rank alone: one replayed after no answer predates what the screen shows since,
      // a ruling out included, and one for a diagnosis since ruled out demotes nothing, as the read that showed it ruled
      // out showed the main one too. Any other answer is the diagnosis as it now stands, at the rank shown.
      const current = !cached ? diagnosis : ranks ? { ...cached, rank: diagnosis.rank } : { ...diagnosis, rank: cached.rank };
      return {
        ...known,
        diagnoses: [
          ...known.diagnoses.filter(known => known.id !== diagnosis.id).map(known => (ranks && current.rank === "principal" && current.endedAt === null && known.rank === "principal" ? { ...known, rank: "secondary" as const } : known)),
          current,
        ].sort((a, b) => Number(a.endedAt !== null) - Number(b.endedAt !== null) || Number(a.rank !== "principal") - Number(b.rank !== "principal")),
      };
    });
  }

  async function makeMain(diagnosisId: string) {
    const ended = await principal.press({ diagnosisId });
    if (ended.kind === "done")
      put(ended.result, true);
  }

  async function pick(code: string) {
    const ended = await add.press(waiting?.body ?? { code, certainty: "provisional", ...(standing.length === 0 ? { principal: true } : {}) });
    if (ended.kind === "done") {
      put(ended.result, true);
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
        disabled={waiting !== null}
        onChange={event => setFind(event.target.value)}
        inputClassName="h-[52px]"
      />
      {codes.isError && <p role="alert" className="text-sm font-semibold text-problem-foreground">{words.searchFailed(failureText(codes.error))}</p>}
      {find.trim().length >= SEARCH_FROM && codes.data && shown.length === 0 && <p className="text-secondary-foreground">{words.noDiagnosis}</p>}
      {(shown.length > 0 || waiting) && (
        <ul aria-label={words.diagnosesFound} className="flex flex-col gap-1">
          {shown.map(code => (
            <li key={code.code}>
              <button type="button" disabled={add.state.kind === "sending" || (waiting !== null && waiting.body.code !== code.code)} onClick={() => void pick(code.code)} className="flex min-h-11 w-full items-center rounded-lg border border-border px-3.5 text-left hover:bg-muted disabled:opacity-60">
                {code.title}
              </button>
            </li>
          ))}
        </ul>
      )}
      <WriteProblem state={add.state} tryAgain={waiting ? () => void pick(waiting.body.code) : null} />
      {mainRowGone && <WriteProblem state={principal.state} tryAgain={changing ? () => void makeMain(changing.body.diagnosisId) : null} />}
      {standing.map(diagnosis => (
        <DiagnosisRow
          key={diagnosis.id}
          diagnosis={diagnosis}
          main={mainFor === diagnosis.id ? principal.state : READY}
          mainHeld={principal.state.kind === "sending" || (changing !== null && changing.body.diagnosisId !== diagnosis.id)}
          onMakeMain={() => void makeMain(diagnosis.id)}
          onChanged={changed => put(changed, false)}
        />
      ))}
      {ended.length > 0 && <p className="text-sm text-muted-foreground">{words.ruledOut(ended.map(diagnosis => diagnosis.title).join(", "))}</p>}
    </section>
  );
}

function DiagnosisRow({ diagnosis, main, mainHeld, onMakeMain, onChanged }: {
  diagnosis: Diagnosis;
  /** Where making this one the main one stands. */
  main: WriteState<unknown, unknown>;
  /** Whether a main change is being sent, or another row's waits for its answer. */
  mainHeld: boolean;
  onMakeMain: () => void;
  /** Shows the API's answer to a confirmation or a ruling out. */
  onChanged: (diagnosis: Diagnosis) => void;
}) {
  const id = diagnosis.id;
  const confirm = useRepeatSafe<null, Diagnosis>(`confirm:${id}`, async ({ key }, signal) =>
    unwrap(api.POST("/diagnoses/{id}/confirm", { params: { path: { id } }, headers: { [IDEMPOTENCY_HEADER]: key }, signal })) as Promise<Diagnosis>);
  const end = useRepeatSafe<null, Diagnosis>(`rule-out:${id}`, async ({ key }, signal) =>
    unwrap(api.POST("/diagnoses/{id}/end", { params: { path: { id } }, body: { reason: "ruled_out" }, headers: { [IDEMPOTENCY_HEADER]: key }, signal })) as Promise<Diagnosis>);
  const busy = [confirm.state, end.state].some(state => state.kind === "sending");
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

/**
 * The visit's orders with one a write answered. One already there came with a read since, its answer replayed after
 * none came, and the read is the newer: it stays as read, and is never shown twice.
 */
function withOrder(orders: Order[], placed: Order): Order[] {
  return orders.some(known => known.id === placed.id) ? orders : [...orders, placed];
}

/** A test or a procedure picked, with its price, until the main button sends it. */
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
function Tests({ draft, ordered, results, held, onChange }: {
  draft: ConsultDraft;
  ordered: Order[];
  results: Result[];
  held: boolean;
  onChange: (update: (known: ConsultDraft) => Partial<ConsultDraft>) => void;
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
              {item.amountCents !== null && <span>{formatKes(item.amountCents)}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
