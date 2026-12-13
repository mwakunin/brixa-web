"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";

import type { ReasonPick, ReasonProblem } from "@/lib/reasons";
import type { ReviewAction, ReviewBody, Reviewed, ToReview } from "@/lib/reviews";

import { Foot, HowItWorks, patientDetails, Shell, showFirstProblem, Work } from "@/components/desk-panel";
import { ReasonChoice } from "@/components/reason-choice";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useBusinessDate } from "@/hooks/use-business-date";
import { useConsultation } from "@/hooks/use-consultation";
import { usePatient } from "@/hooks/use-patients";
import { useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { failureText, unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, waitingIn } from "@/lib/api/repeat-safe";
import { actionNeeded, asRead, diagnosisWords, phoneOf, reviewAction, reviewBody, reviewOver, reviewProblem, visitWords } from "@/lib/reviews";
import { en } from "@/strings/en";

import { ResultCard } from "../consultation/results";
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
 */
export function ReviewPanel({ row: listed, pick, setPick, onAnswered }: {
  /** The result as the list last said. */
  row: ToReview;
  /** What was done, as chosen so far: kept by the desk, so turning to another loses nothing. */
  pick: ReasonPick<ReviewAction>;
  setPick: (pick: ReasonPick<ReviewAction>) => void;
  /** An answer came, done or refused: the list is read again. */
  onAnswered: () => void;
}) {
  const head = useRef<HTMLHeadingElement>(null);
  const main = useRef<HTMLButtonElement>(null);
  const work = useRef<HTMLDivElement>(null);
  const [problem, setProblem] = useState<ReasonProblem | null>(null);
  // Each press that finds something to put right points to it again.
  const [pointed, setPointed] = useState(0);
  const consultation = useConsultation(listed.encounterId);
  const visit = consultation.data;
  // Still here or gone home as the visit's read says: the list may have been read before the visit closed.
  const row = asRead(listed, visit);
  const record = usePatient(row.patient.id);
  const review = useRepeatSafe<ReviewBody, Reviewed>(reviewAction(row.resultId), async ({ key, body }, signal) =>
    unwrap(api.POST("/lab-results/{id}/reviewed", { params: { path: { id: row.resultId } }, body, headers: { [IDEMPOTENCY_HEADER]: key }, signal })));
  const { state } = review;
  // While the press waits for its answer, what was said is shown as it was sent, and only Try again goes on.
  const sent = waitingIn(state)?.body ?? null;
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
    if (state.kind === "no_answer")
      main.current?.focus();
  }, [state.kind]);
  useEffect(() => {
    if (pointed > 0)
      showFirstProblem(work.current);
  }, [pointed]);

  async function press() {
    let body = sent;
    if (body === null) {
      const found = reviewProblem(pick, needed);
      setProblem(found);
      if (found !== null) {
        setPointed(count => count + 1);
        return;
      }
      body = reviewBody(pick);
    }
    const ended = await review.press(body);
    if (ended.kind === "done" || ended.kind === "refused")
      onAnswered();
  }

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
            pick={sent ? { code: sent.action ?? null, note: sent.note ?? "" } : pick}
            noteLabel={words.note}
            noteHint={words.noteHint}
            noteMax={500}
            problem={problem && { kind: problem, text: problem === "choose" ? words.chooseDone : words.sayDone }}
            held={state.kind === "sending" || sent !== null}
            onChange={(next) => {
              setPick(next);
              setProblem(null);
            }}
          />
        )}
        <HowItWorks lines={[words.howOff, words.howTreat, words.howEveryone, words.howNote]} />
      </Work>
      <Foot>
        {state.kind === "no_answer" && (
          <Alert variant="problem">
            <AlertTitle>{en.writes.noAnswerTitle}</AlertTitle>
            <AlertDescription>{en.writes.noAnswer}</AlertDescription>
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
            <Button ref={main} disabled={state.kind === "sending" || (sent === null && result === null)} onClick={() => void press()}>
              {state.kind === "sending" ? words.marking : sent ? words.tryAgainMark : words.markRead}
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
