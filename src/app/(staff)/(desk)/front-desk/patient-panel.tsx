"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Banknote } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

import { useWorking } from "@/components/facility-gate";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAccount } from "@/hooks/use-cashier";
import { servicePointsKey } from "@/hooks/use-desk";
import { usePatient, usePatientVisits, visitsKey } from "@/hooks/use-patients";
import { hasAction, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { failureText, unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, putAnswer } from "@/lib/api/repeat-safe";
import { type AppointmentDone, doneTitle } from "@/lib/appointments";
import { mayReadAccount } from "@/lib/cashier";
import { businessDate, clockTime } from "@/lib/dates";
import { desksFor } from "@/lib/desks";
import { dropDraft, keepDraft, keptDraft } from "@/lib/kept-drafts";
import { formatKes } from "@/lib/money";
import { type Fact, type FoundPatient, fullName, keptRecordOf, opNumberOf, type PatientRecord, recordFacts } from "@/lib/patients";
import { leftWords, visitHere } from "@/lib/left-unseen";
import { hasOpenOutpatientVisit, type Visit, visitFact } from "@/lib/visits";
import { emptyWalkIn, type WalkInDraft } from "@/lib/walk-in";
import { en } from "@/strings/en";

import { Appointments, appointmentsPending } from "./appointments";
import { type Corrected, CorrectDetails, dropCorrection } from "./correct-details";
import { leaveAction, type LeaveDone, LeaveVisit } from "./leave-visit";
import { OutsideTests, sentOutsideTests, type WalkInOrder } from "./outside-tests";
import { SendToQueue, sendAction } from "./send-to-queue";
import { type Marked, SameAsNote, SamePerson, useUndoSame } from "./same-person";
import { WaitingNow } from "./waiting-now";

interface Start {
  patientId: string;
  kind: "opd" | "emergency";
}

/** A patient registered a moment ago: their new number, and what the clerk asked to follow. */
export interface Arrival {
  registeredAs: string;
  then: Start["kind"] | null;
}

/** Where the patient's correction goes back to, when not the record: kept while the correction is. */
const correctReturns = (patientId: string) => `correct-returns:${patientId}`;

/** What starting the visit led to, in the words the Done message uses. */
function startedText(name: string, visit: Visit): string {
  const words = en.frontDesk;
  if (!visit.queue)
    return words.inNoQueue(name);
  return visit.kind === "emergency" ? words.inQueueAsEmergency(name, visit.queue.servicePointName) : words.inQueue(name, visit.queue.servicePointName);
}

/**
 * The patient in front of the clerk: who they are, where they are today,
 * and the one dark button that starts their visit. Their name and number
 * stay put, the record scrolls, and the buttons are pinned at the bottom.
 *
 * Starting the visit is repeat-safe: a dropped connection leaves only Try
 * again, under the same key. The answer adds the new visit to the list
 * already read, so the record is not opened again to show it.
 *
 * A patient just registered arrives with their new number, and with the
 * visit started for them when "Register and start today's visit" (or
 * "Register as an emergency") was pressed: the same press, carried on.
 *
 * "Tests only, from an outside doctor's request" fills the panel with that
 * form until the tests are entered, or the clerk goes back; so do
 * "Appointments", "Correct the details", "Registered twice", and, for a
 * patient here, "Left, or here by mistake" and, while they are in no queue,
 * "Send to a queue". Correcting the phone number
 * from the appointments comes back to them.
 */
export function PatientPanel({ id, found, foundAs, arrival, onArrivalSent, onNext, onOpenKept, onOpenMarked }: {
  id: string;
  found: FoundPatient | null;
  /** The record chosen in the search, marked as the same person as this one, which opened instead: for its mark to be undone. */
  foundAs: FoundPatient | null;
  arrival: Arrival | null;
  /** The visit asked for on registering has been sent: it is not to be sent again if the panel is shown again. */
  onArrivalSent: () => void;
  onNext: () => void;
  /** This record is marked as the same person as another: that one is opened instead. */
  onOpenKept: (id: string) => void;
  /** The record chosen, marked as the same person as this one, opened after all. */
  onOpenMarked: (marked: FoundPatient) => void;
}) {
  const record = usePatient(id);
  const visits = usePatientVisits(id);
  const { facility } = useWorking();
  // What they owe on bills already out, for whoever handles money; the cashier's desk takes it.
  const account = useAccount(id, mayReadAccount(facility.roles));
  const cashierDesk = desksFor(facility.roles).find(desk => desk.id === "cashier");
  const queryClient = useQueryClient();
  const main = useRef<HTMLButtonElement>(null);
  const today = businessDate();
  // An outside request still waiting for its answer opens again where it was left, with Try again; one
  // answered while nobody watched opens to show its answer, so nobody enters the same tests again.
  const [mode, setMode] = useState<"record" | "outside-tests" | "correct" | "same-person" | "leave" | "queue" | "appointments">(() => {
    if (hasAction(`outside-tests:${id}`))
      return "outside-tests";
    if (hasAction(leaveAction(id)))
      return "leave";
    if (hasAction(sendAction(id)))
      return "queue";
    if (hasAction(`correct:${id}`))
      return "correct";
    if (hasAction(`same-person:${id}`))
      return "same-person";
    return appointmentsPending(id) ? "appointments" : "record";
  });
  // The outside request's form, kept here so going back to the record and returning finds it as it was left; and kept
  // for the patient until it is entered, so being taken to another record, or to the visits still open, loses none of it.
  const [testsDraft, setTestsDraft] = useState<WalkInDraft>(() => sentOutsideTests(id) ?? keptDraft<WalkInDraft>(`outside-tests:${id}`) ?? emptyWalkIn);
  useEffect(() => {
    if (testsDraft === emptyWalkIn)
      dropDraft(`outside-tests:${id}`);
    else
      keepDraft(`outside-tests:${id}`, testsDraft);
  }, [testsDraft, id]);
  // The tests entered from an outside request, for the Done message.
  const [entered, setEntered] = useState<WalkInOrder | null>(null);
  const enteredTests = useCallback((order: WalkInOrder) => {
    setEntered(order);
    setTestsDraft(emptyWalkIn);
    setMode("record");
  }, []);
  // Where a correction goes back to: the appointments when the phone number was corrected from them. Kept with the
  // correction's form, so a correction found again on coming back to the patient goes back there too.
  const [afterCorrect, setAfterCorrect] = useState<"record" | "appointments">(() => keptDraft<"appointments">(correctReturns(id)) ?? "record");
  // What a correction saved, for the Done message.
  const [saved, setSaved] = useState<string[] | null>(null);
  const corrected = useCallback((done: Corrected) => {
    setSaved(done.changed);
    setMode(afterCorrect);
  }, [afterCorrect]);
  // What booking, moving or cancelling an appointment came to, for the Done message.
  const [booked, setBooked] = useState<AppointmentDone | null>(null);
  const appointmentDone = useCallback((done: AppointmentDone) => {
    setBooked(done);
    setMode("record");
  }, []);
  // The other record when marking the two as one person began from a number it has.
  const [samePersonWith, setSamePersonWith] = useState<FoundPatient | null>(null);
  // Two records marked as one person here, and one marked that is a record of its own again.
  const [marked, setMarked] = useState<Marked | null>(null);
  const [undone, setUndone] = useState<PatientRecord | null>(null);
  const markedNow = useCallback((done: Marked) => {
    // A correction left to mark the two, as one with the number another record has, is done with.
    dropCorrection(id);
    setMarked(done);
    setUndone(null);
    setMode("record");
  }, [id]);
  const undoneNow = useCallback((record: PatientRecord) => {
    setMarked(null);
    setUndone(record);
  }, []);

  // What taking the patient out came to, for the Done message.
  const [left, setLeft] = useState<LeaveDone | null>(null);
  const leftNow = useCallback((done: LeaveDone) => {
    setLeft(done);
    setMode("record");
  }, []);

  // The queue the patient was sent to, for the Done message.
  const [sentTo, setSentTo] = useState<string | null>(null);
  const sentNow = useCallback((point: string) => {
    setSentTo(point);
    setMode("record");
  }, []);

  function openMode(next: "outside-tests" | "correct" | "same-person" | "leave" | "queue" | "appointments", other: FoundPatient | null = null) {
    setSaved(null);
    setUndone(null);
    setLeft(null);
    setSentTo(null);
    setBooked(null);
    setAfterCorrect("record");
    dropDraft(correctReturns(id));
    setSamePersonWith(other);
    setMode(next);
  }

  // The phone number corrected from the appointments: the correction goes back to them.
  function correctFromAppointments() {
    setSaved(null);
    setAfterCorrect("appointments");
    keepDraft(correctReturns(id), "appointments");
    setMode("correct");
  }

  const start = useRepeatSafe<Start, Visit>(`start:${id}`, async ({ key, body }, signal) => {
    const opened = await unwrap(api.POST("/encounters", { body, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
    // Kept even when the list was never read: an outside request goes on this visit rather than opening another.
    // A read of the visits begun before it opened would not have it, so it is stopped first.
    // A visit already known by its id is kept as known: a replayed answer may be older than it.
    await putAnswer<Visit[]>(queryClient, key, visitsKey(body.patientId), known => (known?.some(visit => visit.id === opened.id) ? known : [opened, ...(known ?? [])]));
    void queryClient.invalidateQueries({ queryKey: servicePointsKey });
    return opened;
  });
  const { state } = start;

  useEffect(() => {
    if (!arrival?.then)
      return;
    onArrivalSent();
    void start.press({ patientId: id, kind: arrival.then });
  }, [arrival, id, start, onArrivalSent]);

  // The button that pressed may be gone once an answer comes, and so is the form left for the record: the main one takes
  // the keyboard's place.
  const modeShown = useRef(mode);
  useEffect(() => {
    const back = mode === "record" && modeShown.current !== "record";
    modeShown.current = mode;
    if (back || state.kind === "done" || state.kind === "no_answer" || entered || saved || marked || left || sentTo || undone || booked)
      main.current?.focus();
  }, [mode, state.kind, entered, saved, marked, left, sentTo, undone, booked]);

  // The record once read, as it may have been corrected since the search found it.
  const name = record.data ? fullName(record.data) : found ? fullName(found) : null;
  const opNumber = record.data ? opNumberOf(record.data) : found?.opNumber ?? null;
  // Marked just now, or found marked on opening: shown with the one kept, and an undo. Marked just now holds only while
  // the record open still says so, as one undone at another desk does not; the other record, marked onto this one, is
  // not read here, and its mark is shown as made.
  const markedHere = marked && (marked.marked.id !== id || record.data?.sameAs?.id === marked.kept.id) ? marked : null;
  const sameAs = markedHere
    ? { marked: markedHere.marked, kept: markedHere.kept, justNow: true }
    : record.data?.sameAs ? { marked: { id, opNumber }, kept: record.data.sameAs, justNow: false } : null;
  // Undoing the mark shown, or this record's own when none is: an undo answered while the clerk was on another patient is
  // said once they are back, and never taken for the answer to an undo of a mark made since.
  const undo = useUndoSame(sameAs?.marked.id ?? id);
  const undoSaid = useRef<unknown>(null);
  useEffect(() => {
    if (undo.state.kind !== "done" || undoSaid.current === undo.state)
      return;
    undoSaid.current = undo.state;
    undoneNow(undo.state.result);
  }, [undo.state, undoneNow]);
  const visit: Fact = visits.data
    ? visitFact(visits.data, today)
    : { label: en.visits.lastHere, value: visits.isError ? en.visits.notChecked : en.visits.checking };
  const alreadyHere = visits.data !== undefined && hasOpenOutpatientVisit(visits.data);
  const openVisitId = visits.data?.find(known => known.status === "open" && known.kind === "opd")?.id ?? null;
  const here = visits.data ? visitHere(visits.data) : null;
  // Open, but waiting nowhere: the clerk may send them to a queue.
  const inNoQueue = here !== null && here.queue === null;
  const sending = state.kind === "sending" ? state.action.body.kind : null;
  const kept = state.kind === "refused" ? keptRecordOf(state.error) : null;
  // The visit started here is said Done while, as far as is known, it is open and in the queue it was put in: one
  // cancelled since, or taken out of that queue, here or at another desk, is not, though the clerk has been to another
  // form and back.
  const started = state.kind === "done" ? visits.data?.find(known => known.id === state.result.id) : undefined;
  const startedOpen = state.kind === "done" && (started === undefined || (started.status === "open" && started.queue?.entryId === state.result.queue?.entryId));

  function footer() {
    const words = en.frontDesk;
    const toQueue = inNoQueue && !entered && (
      <Button variant="second" disabled={sending !== null} onClick={() => openMode("queue")} className="flex-[1_1_200px]">{en.sendToQueue.open}</Button>
    );
    if (state.kind === "done" || entered || left) {
      return (
        <div className="flex flex-wrap gap-3">
          <Button ref={main} onClick={onNext} className="flex-[999_1_300px]">{words.next}</Button>
          {toQueue}
        </div>
      );
    }
    if (state.kind === "no_answer") {
      return (
        <>
          <Alert variant="problem">
            <AlertTitle>{en.writes.noAnswerTitle}</AlertTitle>
            <AlertDescription>{en.writes.noAnswer}</AlertDescription>
          </Alert>
          <Button ref={main} onClick={() => void start.press(state.action.body)}>
            {state.action.body.kind === "emergency" ? words.tryAgainEmergency : words.tryAgainStart}
          </Button>
        </>
      );
    }
    return (
      <>
        {state.kind === "refused" && (
          <Alert variant="problem">
            <AlertTitle>{en.writes.notDone}</AlertTitle>
            <AlertDescription>{failureText(state.error)}</AlertDescription>
            {kept && <Button variant="link" className="self-start" onClick={() => onOpenKept(kept.id)}>{words.openKept(kept.opNumber)}</Button>}
          </Alert>
        )}
        {/* On a narrow panel Emergency wraps below, full width; beside the main button it keeps its own width. */}
        <div className="flex flex-wrap gap-3">
          {/* A record marked as the same person as another starts nothing: the one kept opens instead. */}
          {alreadyHere
            ? <Button ref={main} disabled={sending !== null} onClick={onNext} className="flex-[999_1_300px]">{words.next}</Button>
            : record.data?.sameAs
              ? <Button ref={main} onClick={() => record.data?.sameAs && onOpenKept(record.data.sameAs.id)} className="flex-[999_1_300px]">{words.openKept(record.data.sameAs.opNumber)}</Button>
              : (
                <Button ref={main} disabled={sending !== null} onClick={() => void start.press({ patientId: id, kind: "opd" })} className="flex-[999_1_300px]">
                  {sending === "opd" ? words.starting : words.start}
                </Button>
              )}
          {toQueue}
          {record.data?.sameAs
            // A visit open before the mark carries on: the record kept is still a press away.
            ? alreadyHere && <Button variant="second" onClick={() => record.data?.sameAs && onOpenKept(record.data.sameAs.id)} className="flex-[1_1_240px]">{words.openKept(record.data.sameAs.opNumber)}</Button>
            : (
                <Button variant="emergency" disabled={sending !== null} onClick={() => void start.press({ patientId: id, kind: "emergency" })} className="flex-[1_1_200px]">
                  {sending === "emergency" ? words.starting : words.emergency}
                </Button>
              )}
        </div>
        <p className="text-sm text-muted-foreground">{alreadyHere && name ? (inNoQueue ? en.sendToQueue.alreadyHere(name) : words.alreadyHere(name)) : record.data?.sameAs ? en.samePerson.isMarkedHelp : words.startHint}</p>
      </>
    );
  }

  return (
    <section aria-label={en.frontDesk.patient} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-secondary px-6 py-4">
        <h1 className="text-name font-bold">{name ?? en.frontDesk.opening}</h1>
        {opNumber && <span className="text-lg font-semibold text-secondary-foreground">{opNumber}</span>}
      </div>
      {mode === "outside-tests" && (
        <OutsideTests
          patientId={id}
          name={name ?? en.frontDesk.patient}
          openVisitId={openVisitId}
          draft={testsDraft}
          setDraft={setTestsDraft}
          onEntered={enteredTests}
          onBack={() => setMode("record")}
        />
      )}
      {/* A form kept waiting for its answer needs the record: one that cannot be read says so, and is asked for again. */}
      {(mode === "correct" || mode === "same-person" || mode === "appointments") && !record.data && (
        record.isError
          ? (
              <div className="px-6 py-5">
                <Alert variant="problem">
                  <AlertDescription>{failureText(record.error)}</AlertDescription>
                  <Button variant="link" className="self-start" onClick={() => void record.refetch()}>{en.errors.tryAgain}</Button>
                </Alert>
              </div>
            )
          : <p role="status" className="px-6 py-5 text-muted-foreground">{en.frontDesk.opening}</p>
      )}
      {mode === "correct" && record.data && (
        <CorrectDetails record={record.data} onSaved={corrected} onBack={() => setMode(afterCorrect)} onSamePerson={other => openMode("same-person", other)} />
      )}
      {mode === "appointments" && record.data && (
        <Appointments record={record.data} saved={saved} onDone={appointmentDone} onBack={() => setMode("record")} onCorrect={correctFromAppointments} />
      )}
      {mode === "same-person" && record.data && (
        <SamePerson record={record.data} chosen={samePersonWith} onMarked={markedNow} onBack={() => setMode("record")} />
      )}
      {mode === "leave" && (
        <LeaveVisit
          patientId={id}
          name={name ?? en.frontDesk.patient}
          visit={visits.data ? here : undefined}
          readFailure={visits.data ? null : visits.error}
          onReadAgain={() => void visits.refetch()}
          onDone={leftNow}
          onBack={() => setMode("record")}
        />
      )}
      {mode === "queue" && (
        <SendToQueue
          patientId={id}
          name={name ?? en.frontDesk.patient}
          visit={visits.data ? here : undefined}
          readFailure={visits.data ? null : visits.error}
          onReadAgain={() => void visits.refetch()}
          onDone={sentNow}
          onBack={() => setMode("record")}
        />
      )}
      {mode === "record" && (
            <>
              <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
                {saved && (
                  <Alert variant="done">
                    <AlertTitle>{en.correct.saved(saved)}</AlertTitle>
                  </Alert>
                )}
                {booked && (
                  <Alert variant="done">
                    <AlertTitle>{doneTitle(booked, today)}</AlertTitle>
                    {booked.how === "booked" && booked.texts && <AlertDescription>{en.appointments.bookedText}</AlertDescription>}
                  </Alert>
                )}
                {undone && (
                  <Alert variant="done">
                    <AlertTitle>{en.samePerson.undone(opNumberOf(undone))}</AlertTitle>
                  </Alert>
                )}
                {foundAs?.sameAs?.id === id && (
                  <Alert variant="caution">
                    <AlertTitle>{en.samePerson.foundAs(foundAs.opNumber)}</AlertTitle>
                    <AlertDescription>{en.samePerson.foundAsHelp}</AlertDescription>
                    <Button variant="link" className="self-start" onClick={() => onOpenMarked(foundAs)}>{en.samePerson.openMarked(foundAs.opNumber)}</Button>
                  </Alert>
                )}
                {sameAs && <SameAsNote marked={sameAs.marked} kept={sameAs.kept} justNow={sameAs.justNow} undo={undo} />}
                {entered && (
                  <Alert variant="done">
                    <AlertTitle>{en.walkIn.entered(name ?? en.frontDesk.patient, entered.items.length)}</AlertTitle>
                    <AlertDescription>{en.walkIn.enteredTests(entered.items.map(item => item.name).join(", "))}</AlertDescription>
                  </Alert>
                )}
                {left && (
                  <Alert variant="done">
                    {left.how === "left"
                      ? (
                          <>
                            <AlertTitle>{leftWords(name ?? en.frontDesk.patient, left.left).title}</AlertTitle>
                            <AlertDescription>{leftWords(name ?? en.frontDesk.patient, left.left).detail}</AlertDescription>
                          </>
                        )
                      : <AlertTitle>{left.how === "queued" ? en.leftUnseen.queuedOut(name ?? en.frontDesk.patient, left.point) : en.leftUnseen.cancelled(name ?? en.frontDesk.patient)}</AlertTitle>}
                  </Alert>
                )}
                {sentTo && (
                  <Alert variant="done">
                    <AlertTitle>{en.sendToQueue.sent(name ?? en.frontDesk.patient, sentTo)}</AlertTitle>
                  </Alert>
                )}
                {state.kind === "done" && startedOpen && !left
          ? (
              <Alert variant="done">
                <AlertTitle>{startedText(name ?? en.frontDesk.patient, state.result)}</AlertTitle>
                <AlertDescription>
                  {arrival
                    ? en.frontDesk.registeredAndStarted(arrival.registeredAs, clockTime(new Date(state.result.startedAt)))
                    : en.frontDesk.startedAt(clockTime(new Date(state.result.startedAt)))}
                </AlertDescription>
              </Alert>
            )
          : arrival && !left && (
            <Alert variant="done">
              <AlertTitle>{en.frontDesk.registered(name ?? en.frontDesk.patient, arrival.registeredAs)}</AlertTitle>
            </Alert>
          )}
        {record.data
          ? (
              <dl className="grid grid-cols-2 gap-x-6 gap-y-3.5 2xl:grid-cols-3">
                {recordFacts(record.data, today, visit).map((fact, index) => (
                  // Two documents may share a label ("Other ID"), and the list is never reordered.
                  <div key={`${fact.label}-${index}`}>
                    <dt className="text-sm text-muted-foreground">{fact.label}</dt>
                    <dd className="font-semibold">{fact.value}</dd>
                  </div>
                ))}
              </dl>
            )
          : !record.isError && <p role="status" className="text-muted-foreground">{en.frontDesk.opening}</p>}
        {record.data && account.data && account.data.owedCents > 0 && (
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <Badge kind="desk" className="text-base">
                <Banknote aria-hidden="true" strokeWidth={2.25} />
                {en.frontDesk.owes(formatKes(account.data.owedCents))}
              </Badge>
              {cashierDesk && <Link href={`${cashierDesk.path}?patient=${id}`} className="flex min-h-11 items-center text-link underline underline-offset-2">{en.frontDesk.takeAtCashier}</Link>}
            </div>
            <p className="text-sm text-muted-foreground">{en.frontDesk.owesHelp}</p>
          </div>
        )}
        {record.data && account.isError && <p className="text-sm text-muted-foreground">{en.frontDesk.owedUnknown}</p>}
        {/* Until the account answers, owing nothing and not checked yet look alike: it says so. */}
        {record.data && mayReadAccount(facility.roles) && account.isPending && <p role="status" className="text-sm text-muted-foreground">{en.frontDesk.owedChecking}</p>}
        {/* A read of the record that failed says so, beside what was read before when there is some. */}
        {record.isError && (
          <Alert variant="problem">
            <AlertDescription>{failureText(record.error)}</AlertDescription>
            <Button variant="link" className="self-start" onClick={() => void record.refetch()}>{en.errors.tryAgain}</Button>
          </Alert>
        )}
        {/* A read of the visits that failed says so, beside what was read before when there is some. */}
        {record.data && visits.isError && (
          <Alert variant="problem">
            <AlertDescription>{en.visits.readFailed(failureText(visits.error))}</AlertDescription>
            <Button variant="link" className="self-start" onClick={() => void visits.refetch()}>{en.errors.tryAgain}</Button>
          </Alert>
        )}
        {/* While a visit waits for its answer, the only way on is Try again. */}
        {state.kind !== "sending" && state.kind !== "no_answer" && (
          <div className="flex flex-wrap gap-x-6 border-t border-secondary pt-2">
            {record.data && !record.data.sameAs && <Button variant="link" onClick={() => openMode("appointments")}>{en.appointments.link}</Button>}
            <Button variant="link" onClick={() => openMode("outside-tests")}>{en.frontDesk.outsideTests}</Button>
            {record.data && <Button variant="link" onClick={() => openMode("correct")}>{en.correct.link}</Button>}
            {record.data && !record.data.sameAs && <Button variant="link" onClick={() => openMode("same-person")}>{en.samePerson.link}</Button>}
            {here && <Button variant="link" onClick={() => openMode("leave")}>{en.leftUnseen.link}</Button>}
          </div>
        )}
        <WaitingNow />
              </div>
              <div className="flex flex-none flex-col gap-2 border-t border-border bg-card px-6 py-3.5 shadow-[0_-6px_16px_rgba(15,23,42,0.06)]">
                {footer()}
              </div>
            </>
          )}
    </section>
  );
}
