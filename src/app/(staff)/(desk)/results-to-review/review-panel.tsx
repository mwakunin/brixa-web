"use client";

import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";

import type { Booked } from "@/lib/consult-press";
import type { ReasonPick } from "@/lib/reasons";
import type { CallBack, CallBackBody, CallBackProblems } from "@/lib/review-press";
import type { ReviewAction, ReviewBody, Reviewed, ToReview } from "@/lib/reviews";

import { Foot, HowItWorks, patientDetails, Pressed, Shell, showFirstProblem, Work } from "@/components/desk-panel";
import { useWorking } from "@/components/facility-gate";
import { ReasonChoice } from "@/components/reason-choice";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useBusinessDate } from "@/hooks/use-business-date";
import { useConsultation } from "@/hooks/use-consultation";
import { appointmentsKey, useServicePoints } from "@/hooks/use-desk";
import { patientAppointmentsKey, usePatient } from "@/hooks/use-patients";
import { useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { failureText, unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, waitingIn } from "@/lib/api/repeat-safe";
import { bookableClinics, reviewDay } from "@/lib/appointments";
import { rememberedClinicId } from "@/lib/clinic";
import { printedWeekday } from "@/lib/dates";
import { asksBooking, callBackAction, callBackClinic, pressReview, reviewPlan } from "@/lib/review-press";
import { actionNeeded, asRead, diagnosisWords, phoneOf, reviewAction, reviewOver, visitWords } from "@/lib/reviews";
import { en } from "@/strings/en";

import { ResultCard } from "../consultation/results";
import { ReviewIn } from "../consultation/review";
import { ReviewBadges } from "./review";

const words = en.reviews;

/** What was done about a result, in the order the clinician is asked: as `en.reviews.actions` lists them. */
const ACTIONS = Object.keys(words.actions) as ReviewAction[];

/**
 * A result to review: its values from the visit it is of, read with the
 * visit's complaint and diagnoses (`GET /encounters/{id}/consultation`), and
 * how to reach the patient (`GET /patients/{id}`): two reads, each audited,
 * made when the result is opened. The dark button marks it read
 * (`POST /lab-results/{id}/reviewed`), with what was done: needed for a
 * result not normal of a patient gone home, which the API refuses without.
 * Called back, the patient may be booked in at a clinic by the same press,
 * first (`POST /appointments`, `lib/review-press.ts`).
 */
export function ReviewPanel({ row: listed, pick, setPick, callBack, setCallBack, onAnswered }: {
  /** The result as the list last said. */
  row: ToReview;
  /** What was done, as chosen so far: kept by the desk, so turning to another loses nothing. */
  pick: ReasonPick<ReviewAction>;
  setPick: (pick: ReasonPick<ReviewAction>) => void;
  /** The booking asked for with it called back, and the one made: kept by the desk too. */
  callBack: CallBack;
  setCallBack: (change: (known: CallBack) => CallBack) => void;
  /** An answer came, done or refused: the list is read again. */
  onAnswered: () => void;
}) {
  const head = useRef<HTMLHeadingElement>(null);
  const main = useRef<HTMLButtonElement>(null);
  const work = useRef<HTMLDivElement>(null);
  const reviewDate = useRef<HTMLInputElement>(null);
  const [problems, setProblems] = useState<CallBackProblems>({});
  // The two steps of one press run one after the other: the press is held from the first to the last.
  const [running, setRunning] = useState(false);
  // Each press that finds something to put right points to it again.
  const [pointed, setPointed] = useState(0);
  const consultation = useConsultation(listed.encounterId);
  const visit = consultation.data;
  // Still here or gone home as the visit's read says: the list may have been read before the visit closed.
  const row = asRead(listed, visit);
  const record = usePatient(row.patient.id);
  const { facility } = useWorking();
  const [remembered] = useState(() => rememberedClinicId(facility.id));
  const points = useServicePoints();
  const clinics = points.data ? bookableClinics(points.data) : null;
  const queryClient = useQueryClient();
  const book = useRepeatSafe<CallBackBody, Booked>(callBackAction(row.resultId), async ({ key, body }, signal) => {
    const booked = await unwrap(api.POST("/appointments", { body: { patientId: body.patientId, servicePointId: body.servicePointId, date: body.date }, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
    // The patient's list and that day's bookings are read again when next shown.
    void queryClient.invalidateQueries({ queryKey: patientAppointmentsKey(body.patientId), exact: true });
    void queryClient.invalidateQueries({ queryKey: appointmentsKey(booked.date), exact: true });
    return booked;
  });
  const review = useRepeatSafe<ReviewBody, Reviewed>(reviewAction(row.resultId), async ({ key, body }, signal) =>
    unwrap(api.POST("/lab-results/{id}/reviewed", { params: { path: { id: row.resultId } }, body, headers: { [IDEMPOTENCY_HEADER]: key }, signal })));
  const { state } = review;
  // While a step waits for its answer, what was said is shown as it was sent, and only Try again goes on.
  const sent = waitingIn(state)?.body ?? null;
  const bookSent = waitingIn(book.state)?.body ?? null;
  const sending = running || state.kind === "sending" || book.state.kind === "sending";
  const held = sending || sent !== null || bookSent !== null;
  const done = state.kind === "done";
  // Marked read by someone else first: nothing is left to press.
  const over = state.kind === "refused" && reviewOver(state.error);
  // Refused without what was done, the visit having closed since: it must be said now.
  const needed = actionNeeded(row, state.kind === "refused" ? state.error : null);
  const today = useBusinessDate();
  const result = visit?.results.find(one => one.id === row.resultId) ?? null;
  const name = row.patient.name;

  // The button that opened the panel is gone: the keyboard goes to whom it shows.
  useEffect(() => {
    head.current?.focus();
  }, []);
  useEffect(() => {
    if (state.kind === "no_answer" || book.state.kind === "no_answer" || book.state.kind === "refused")
      main.current?.focus();
  }, [state.kind, book.state.kind]);
  useEffect(() => {
    if (pointed > 0)
      showFirstProblem(work.current);
  }, [pointed]);

  async function press() {
    const planned = reviewPlan({
      pick,
      needed,
      callBack,
      halfTyped: reviewDate.current?.validity.badInput ?? false,
      clinics,
      remembered,
      patientId: row.patient.id,
      today,
      waiting: { book: bookSent, mark: sent },
    });
    if (!planned.ok) {
      setProblems(planned.problems);
      setPointed(count => count + 1);
      return;
    }
    setProblems({});
    setRunning(true);
    try {
      const ended = await pressReview(planned.plan, { book, mark: review }, booked => setCallBack(known => ({ ...known, booked })));
      if (ended.step === "mark" && (ended.kind === "done" || ended.kind === "refused"))
        onAnswered();
    }
    finally {
      setRunning(false);
    }
  }

  function changeCallBack(next: Partial<CallBack>, put: keyof CallBackProblems) {
    setCallBack(known => ({ ...known, ...next }));
    setProblems(known => ({ ...known, [put]: undefined }));
  }

  // What is shown as chosen: as it was sent while that waits for its answer.
  const shownPick = sent ? { code: sent.action ?? null, note: sent.note ?? "" } : pick;
  const clinic = clinics && callBackClinic(clinics, callBack, remembered);
  const asked = reviewDay(callBack.review, today);
  const bookDay = bookSent?.date ?? (asksBooking(pick, callBack, today) && "day" in asked && asked.day !== null && clinic ? asked.day : null);
  const label = sending
    ? book.state.kind === "sending" ? words.booking : words.marking
    : bookSent
      ? words.tryAgainBook
      : sent
        ? words.tryAgainMark
        : bookDay
          ? words.bookAndMark(printedWeekday(bookDay, today))
          : asksBooking(pick, callBack, today) ? words.bookAndMarkUnsure : words.markRead;

  const phone = record.data ? phoneOf(record.data) : { label: words.phone, phone: record.error ? words.phoneFailed : words.phoneReading };
  return (
    <Shell>
      {/* PatientHead's, as one element while the visit is read, so the keyboard stays on the name when the sex and age come. */}
      <div className="flex flex-none flex-col gap-1.5 border-b border-secondary px-6 py-3.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h1 ref={head} tabIndex={-1} className="text-name font-bold">{name}</h1>
          <span className="text-lg text-secondary-foreground">
            {visit ? patientDetails({ name, opNumber: row.patient.opNumber, sex: visit.patient.sex, ageYears: visit.patient.age }) : row.patient.opNumber}
          </span>
        </div>
      </div>
      <Work workRef={work}>
        {done && (
          <Alert variant="done">
            <AlertTitle>{words.markedRead(row.test.name)}</AlertTitle>
            {callBack.booked && <AlertDescription>{words.booked(printedWeekday(callBack.booked.date, today), callBack.booked.clinic)}</AlertDescription>}
          </Alert>
        )}
        <div className="flex flex-wrap gap-1.5"><ReviewBadges row={row} /></div>
        {result && <ul className="flex flex-col gap-2"><ResultCard result={result} /></ul>}
        {/* A read that failed is said, with Try again, though an earlier one is known: it may be from before the result came out. */}
        {consultation.error
          ? (
              <Alert variant="problem">
                <AlertDescription>{words.visitFailed(failureText(consultation.error))}</AlertDescription>
                <Button variant="link" className="self-start" disabled={consultation.isFetching} onClick={() => void consultation.refetch()}>{en.errors.tryAgain}</Button>
              </Alert>
            )
          : !result && (visit && !consultation.isFetching
              ? <p className="text-secondary-foreground">{words.notShown}</p>
              : <p role="status" className="text-muted-foreground">{words.reading}</p>)}
        {visit && (
          <dl className="grid grid-cols-1 gap-x-6 gap-y-3.5 lg:grid-cols-2">
            <Fact term={words.theVisit} value={visitWords(visit.encounter, today)} />
            <Fact term={words.whyCame} value={visit.complaint?.text ?? words.notRecorded} />
            <Fact term={words.diagnosisTitle} value={diagnosisWords(visit.diagnoses)} />
            <Fact term={phone.label} value={phone.phone}>
              {/* A record that could not be read is read again here: the result and what is chosen stay. */}
              {record.error && (
                <Button variant="link" className="flex px-0 font-normal" disabled={record.isFetching} onClick={() => void record.refetch()}>
                  {words.phoneAgain}
                </Button>
              )}
            </Fact>
          </dl>
        )}
        {!done && !over && (
          <ReasonChoice
            legend={needed ? words.whatDoneNeeded : words.whatDone}
            options={ACTIONS.map(value => ({ value, label: words.actions[value] }))}
            pick={shownPick}
            noteLabel={words.note}
            noteHint={words.noteHint}
            noteMax={500}
            problem={problems.action && { kind: problems.action, text: problems.action === "choose" ? words.chooseDone : words.sayDone }}
            // Once booked, it was a call-back.
            held={held || callBack.booked !== null}
            onChange={(next) => {
              setPick(next);
              setProblems(known => ({ ...known, action: undefined }));
            }}
          />
        )}
        {shownPick.code === "called_back" && (
          callBack.booked
            ? !done && <p className="font-semibold">{words.booked(printedWeekday(callBack.booked.date, today), callBack.booked.clinic)}</p>
            : !done && !over && (
                <fieldset disabled={held} className="flex min-w-0 flex-col gap-4">
                  <legend className="pb-1 text-lg font-semibold">{words.bookTitle}</legend>
                  <div role="group" aria-labelledby={`${row.resultId}-clinic`} className="flex flex-col gap-2">
                    <p id={`${row.resultId}-clinic`} className="font-semibold">{en.appointments.clinic}</p>
                    {clinics
                      ? clinics.length === 0
                        ? <p className="text-secondary-foreground">{en.appointments.noClinics}</p>
                        : (
                            <div className="flex flex-wrap gap-2">
                              {clinics.map(known => (
                                <Pressed key={known.id} pressed={known.id === (bookSent?.servicePointId ?? clinic?.id)} describedBy={problems.clinic ? `${row.resultId}-clinic-problem` : undefined} onClick={() => changeCallBack({ clinicId: known.id }, "clinic")}>
                                  {known.name}
                                </Pressed>
                              ))}
                            </div>
                          )
                      : points.isError
                        ? (
                            <Alert variant="problem">
                              <AlertDescription>{failureText(points.error)}</AlertDescription>
                              <Button variant="link" className="self-start" onClick={() => void points.refetch()}>{en.errors.tryAgain}</Button>
                            </Alert>
                          )
                        : <p role="status" className="text-muted-foreground">{en.appointments.clinicsChecking}</p>}
                    {problems.clinic && <p id={`${row.resultId}-clinic-problem`} data-problem className="text-sm font-semibold text-problem-foreground">{problems.clinic}</p>}
                  </div>
                  <ReviewIn
                    review={bookSent ? { by: "date", typed: bookSent.date } : callBack.review}
                    today={today}
                    clinic={bookSent?.clinic ?? clinic?.name ?? words.aClinic}
                    held={held}
                    problem={problems.day ?? null}
                    dateRef={reviewDate}
                    onChange={review => changeCallBack({ review }, "day")}
                  />
                  <p className="text-sm text-muted-foreground">{words.bookHint}</p>
                </fieldset>
              )
        )}
        <HowItWorks lines={[words.howOff, words.howTreat, words.howEveryone, words.howNote, words.howBook]} />
      </Work>
      <Foot>
        {(state.kind === "no_answer" || book.state.kind === "no_answer") && (
          <Alert variant="problem">
            <AlertTitle>{en.writes.noAnswerTitle}</AlertTitle>
            <AlertDescription>{en.writes.noAnswer}</AlertDescription>
          </Alert>
        )}
        {book.state.kind === "refused" && !done && (
          <Alert variant="problem">
            <AlertTitle>{words.notBooked}</AlertTitle>
            <AlertDescription>{failureText(book.state.error)}</AlertDescription>
          </Alert>
        )}
        {state.kind === "refused" && (
          <Alert variant="problem">
            <AlertTitle>{words.notMarked}</AlertTitle>
            <AlertDescription>{failureText(state.error)}</AlertDescription>
          </Alert>
        )}
        {!done && !over && (
          <>
            {/* Not marked read unseen: a new press waits for the result to be shown; Try again sends what was sent. */}
            <Button ref={main} disabled={sending || (sent === null && bookSent === null && result === null)} onClick={() => void press()}>
              {label}
            </Button>
            <p className="text-sm text-muted-foreground">{words.underMark}</p>
          </>
        )}
      </Foot>
    </Shell>
  );
}

function Fact({ term, value, children }: { term: string; value: string; children?: ReactNode }) {
  return (
    <div>
      <dt className="text-sm text-muted-foreground">{term}</dt>
      <dd className="font-semibold">{value}{children}</dd>
    </div>
  );
}
