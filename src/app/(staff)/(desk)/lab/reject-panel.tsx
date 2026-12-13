"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";

import type { RejectBody, Rejection, Specimen } from "@/lib/lab";

import { Foot, HowItWorks, PatientHead, Shell, showFirstProblem, Work } from "@/components/desk-panel";
import { ReasonChoice } from "@/components/reason-choice";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { usePatient } from "@/hooks/use-patients";
import { useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { apiNow } from "@/lib/api/clock";
import { failureText, unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, waitingIn } from "@/lib/api/repeat-safe";
import { businessDate, clockTime, dayWithin } from "@/lib/dates";
import { reachWords, rejectedWhy, retakenBefore } from "@/lib/lab";
import { printedPhone } from "@/lib/phone";
import { codedReason, type ReasonPick, reasonProblem, type ReasonProblem } from "@/lib/reasons";
import { en } from "@/strings/en";

import { LAB_WATCH, SpecimenLine, StepProblem } from "./parts";

const words = en.lab;

/** The repeat-safe actions of rejecting a specimen, and of taking it again. */
export const rejectAction = (specimenId: string) => `reject:${specimenId}`;
export const retakeAction = (specimenId: string) => `retake:${specimenId}`;

/** Why a specimen cannot be tested, in the order the lab is asked: as `en.lab.rejections` lists them. */
const REJECTIONS = Object.keys(words.rejections) as Rejection[];

/**
 * A specimen that cannot be tested: why, in one press, and who must give
 * the sample again, with their phone number in case they have left. The
 * dark button rejects it (`POST /specimens/{id}/reject`); its number is
 * never used again. Then it takes the sample again
 * (`POST /specimens/{id}/recollect`), for the same tests, under the day's
 * next number, which opens to be written on the tube. A sample not taken
 * there and then waits under To take again, and opens here.
 */
export function RejectPanel({ specimen: listed, contactAsked = true, why, setWhy, onShown, onPress, onPressed, onRejected, onRetaken, onBack }: {
  specimen: Specimen;
  /**
   * Whether whoever opened the panel asked for it: then their phone number
   * is read at once. One opened because another computer rejected the
   * specimen whose results were open reads it only when asked: opening a
   * patient's record is recorded.
   */
  contactAsked?: boolean;
  /** Why, as chosen so far: kept by the desk, so turning to another loses nothing. */
  why: ReasonPick<Rejection>;
  setWhy: (why: ReasonPick<Rejection>) => void;
  /** The panel is shown: what came of a press on its work is seen here from now on. */
  onShown: () => void;
  /** A press is made on the specimen as shown: rejected, once it is, to take again. */
  onPress: (specimen: Specimen) => void;
  onPressed: (outcome: "done" | "refused" | "no_answer") => void;
  onRejected: (specimen: Specimen) => void;
  /** Taken again: the new specimen, in the lab. */
  onRetaken: (specimen: Specimen) => void;
  /** Back to its results, while it is not rejected. */
  onBack: (() => void) | null;
}) {
  const head = useRef<HTMLHeadingElement>(null);
  const main = useRef<HTMLButtonElement>(null);
  const work = useRef<HTMLDivElement>(null);
  const [problem, setProblem] = useState<ReasonProblem | null>(null);
  // Each press that finds something to put right points to it again.
  const [pointed, setPointed] = useState(0);
  const reject = useRepeatSafe<RejectBody, Specimen>(rejectAction(listed.id), async ({ key, body }, signal) =>
    unwrap(api.POST("/specimens/{id}/reject", { params: { path: { id: listed.id } }, body, headers: { [IDEMPOTENCY_HEADER]: key }, signal })), LAB_WATCH);
  const retake = useRepeatSafe<null, Specimen>(retakeAction(listed.id), async ({ key }, signal) =>
    unwrap(api.POST("/specimens/{id}/recollect", { params: { path: { id: listed.id } }, headers: { [IDEMPOTENCY_HEADER]: key }, signal })), LAB_WATCH);
  const rejectedHere = reject.state.kind === "done" ? reject.state.result : null;
  const specimen = listed.status === "rejected" ? listed : rejectedHere ?? listed;
  // While a rejection waits for its answer, its reason shows as it was sent, and only Try again goes on, though the
  // worklist lists the specimen rejected meanwhile.
  const sent = waitingIn(reject.state)?.body ?? null;
  const rejected = sent === null && specimen.status === "rejected";
  const retaken = retake.state.kind === "done" ? retake.state.result : null;
  const sending = reject.state.kind === "sending" || retake.state.kind === "sending";
  const name = specimen.patient.name;
  const [asked, setAsked] = useState(contactAsked);
  const patient = usePatient(specimen.patient.id, asked || contactAsked);
  const phone = patient.data
    ? patient.data.phone ? words.leftPhone(printedPhone(patient.data.phone)) : words.leftNoPhone
    : patient.error ? words.leftFailed(failureText(patient.error)) : words.leftReading;
  // Taken again at another computer, as the API answered Take it again: nobody need give the sample again.
  const retakenElsewhere = retake.state.kind === "refused" && retakenBefore(retake.state.error);

  // The button that opened the panel is gone: the keyboard goes to whom it shows, or, with no answer yet, to Try again
  // below (the effect after this one), as at the pharmacy.
  const shown = useEffectEvent(onShown);
  useEffect(() => {
    head.current?.focus();
    shown();
  }, []);
  const noAnswer = reject.state.kind === "no_answer" || retake.state.kind === "no_answer";
  useEffect(() => {
    if (noAnswer)
      main.current?.focus();
  }, [noAnswer]);
  useEffect(() => {
    if (pointed > 0)
      showFirstProblem(work.current);
  }, [pointed]);

  async function pressReject() {
    // With no answer yet, the rejection goes again as it was sent.
    let body = sent;
    if (body === null) {
      const found = reasonProblem(why, "other");
      setProblem(found);
      if (found !== null || why.code === null) {
        setPointed(count => count + 1);
        return;
      }
      body = codedReason({ ...why, code: why.code });
    }
    onPress(specimen);
    const ended = await reject.press(body);
    if (ended.kind === "done")
      onRejected(ended.result);
    onPressed(ended.kind === "done" || ended.kind === "refused" ? ended.kind : "no_answer");
  }

  async function pressRetake() {
    onPress(specimen);
    const ended = await retake.press(null);
    if (ended.kind === "done")
      onRetaken(ended.result);
    onPressed(ended.kind === "done" || ended.kind === "refused" ? ended.kind : "no_answer");
  }

  const rejectedAt = rejected && specimen.rejectedAt ? new Date(specimen.rejectedAt) : null;
  return (
    <Shell>
      <PatientHead patient={specimen.patient} headingRef={head}>
        <SpecimenLine specimen={specimen} rejecting />
      </PatientHead>
      <Work workRef={work}>
        {rejectedHere && (
          <Alert variant="done">
            <AlertTitle>{words.rejectedDone(specimen.accessionNumber)}</AlertTitle>
          </Alert>
        )}
        {retaken && (
          <Alert variant="done">
            <AlertTitle>{words.retakenDone(retaken.accessionNumber)}</AlertTitle>
          </Alert>
        )}
        <p className="text-lg font-semibold">{words.forTests(words.specimenTitle[specimen.specimenType], specimen.tests.map(test => test.name).join(", "))}</p>
        {rejectedAt && <p>{words.rejectedWhen(dayWithin(businessDate(rejectedAt), businessDate(apiNow())), clockTime(rejectedAt), rejectedWhy(specimen))}</p>}
        {!retaken && !retakenElsewhere && (
          <Alert variant="caution" role="note">
            <AlertDescription className="flex flex-col gap-1">
              <p className="font-semibold">{words.mustGiveAgain(name)}</p>
              {asked || contactAsked
                ? <p>{phone}</p>
                : (
                    <p>
                      {words.leftAsk}
                      {" "}
                      <Button variant="link" className="px-0" onClick={() => setAsked(true)}>{words.leftShow}</Button>
                    </p>
                  )}
              <p>{reachWords(specimen.requestedBy)}</p>
            </AlertDescription>
          </Alert>
        )}
        {!rejected && (
          <ReasonChoice
            legend={words.rejectLegend}
            options={REJECTIONS.map(value => ({ value, label: words.rejections[value] }))}
            pick={sent ? { code: sent.reason, note: sent.note ?? "" } : why}
            noteLabel={words.rejectNote}
            noteHint={words.rejectNoteHint}
            noteMax={200}
            problem={problem && { kind: problem, text: problem === "choose" ? words.rejectChoose : words.rejectSay }}
            held={sending || sent !== null}
            onChange={(pick) => {
              setWhy(pick);
              setProblem(null);
            }}
          />
        )}
        <HowItWorks lines={[words.howRejectNumber(specimen.accessionNumber), words.howRejectCharge, words.howRejectResults]} />
      </Work>
      <Foot>
        <StepProblem actions={[reject, retake]} refused={null} title={[words.notRejected(name), words.notRetaken(name)]} />
        {!rejected && (
          <>
            <div className="flex flex-wrap gap-3">
              <Button ref={main} className="flex-[1_1_300px]" disabled={sending} onClick={() => void pressReject()}>
                {reject.state.kind === "sending" ? words.rejecting : sent ? words.tryAgainReject : words.rejectButton(specimen.accessionNumber)}
              </Button>
              {onBack && sent === null && <Button variant="second" className="flex-none" onClick={onBack}>{words.backToResults}</Button>}
            </div>
            <p className="text-sm text-muted-foreground">{words.underReject}</p>
          </>
        )}
        {rejected && !retaken && !retakenElsewhere && (
          <>
            <Button ref={main} disabled={sending} onClick={() => void pressRetake()}>
              {retake.state.kind === "sending" ? words.retaking : retake.state.kind === "no_answer" ? words.tryAgainRetake : words.retakeButton}
            </Button>
            <p className="text-sm text-muted-foreground">{words.underRetake}</p>
          </>
        )}
      </Foot>
    </Shell>
  );
}
