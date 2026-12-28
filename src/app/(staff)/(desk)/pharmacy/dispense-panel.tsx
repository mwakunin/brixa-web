"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";

import type { Dispense, Waiting } from "@/lib/pharmacy";

import { Foot, HowItWorks, PatientHead, Shell, showFirstProblem, Work } from "@/components/desk-panel";
import { StaffChoice } from "@/components/staff-choice";
import { TextField } from "@/components/text-field";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { forgetPrescription, usePrescription } from "@/hooks/use-pharmacy";
import { sentBody, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { apiNow } from "@/lib/api/clock";
import { failureText, unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, waitingIn } from "@/lib/api/repeat-safe";
import { businessDate } from "@/lib/dates";
import { formatKes } from "@/lib/money";
import { batchLine, directions, needsWitness, pharmacyRefusal, reasonTyped, unitsOf, whenWords, witnessRefused } from "@/lib/pharmacy";
import { en } from "@/strings/en";

import { Allergies, AsSent, NoAnswer, PaidBadge, Problem } from "./parts";

const words = en.pharmacy;

/** The repeat-safe action of handing over what was prepared. */
export const handOverAction = (dispenseId: string) => `hand-over:${dispenseId}`;
/** The repeat-safe action of cancelling what was prepared. */
export const cancelAction = (dispenseId: string) => `cancel-dispense:${dispenseId}`;

/** What a hand-over sends: who witnessed it, when a controlled drug is handed over. */
type HandingOver = { witnessId?: string };

/**
 * Medicines prepared and not collected: what was set aside and from which
 * batches, whether it is paid for, and one dark button that hands it over
 * (`POST /dispenses/{id}/hand-over`). Not paid is said, and never stops it.
 * Cancelling (`POST /dispenses/{id}/cancel`) puts the stock back.
 *
 * A controlled drug is handed over before a witness, chosen from the staff
 * (gap 46): asked for when the prescription says a medicine is one, or when
 * the API refuses the hand-over for want of one. Just prepared, it is asked
 * for only once handing over is pressed.
 *
 * How each medicine is taken, to tell the patient, and their allergies come
 * with the prescription, read as the panel is opened.
 */
export function DispensePanel({ dispense, justPrepared, gone, reason, setReason, onShown, onPress, onPressed, onHandedOver, onCancelled, next, onNext }: {
  dispense: Dispense;
  /** Whether it was prepared from here just now. */
  justPrepared: boolean;
  /** Whether the list no longer has it: handed over or cancelled at another desk. */
  gone: boolean;
  /** Why it is cancelled, as typed, once that is being said. */
  reason: string | null;
  setReason: (reason: string | null) => void;
  /** The panel is on the screen, and watches its work. */
  onShown: () => void;
  onPress: () => void;
  onPressed: (outcome: "done" | "refused" | "no_answer") => void;
  onHandedOver: (dispense: Dispense) => void;
  onCancelled: (dispense: Dispense) => void;
  /** The prescription to prepare next. */
  next: Waiting | null;
  onNext: (next: Waiting) => void;
}) {
  const { name } = dispense.patient;
  const today = businessDate(apiNow());
  const queryClient = useQueryClient();
  const read = usePrescription(dispense.orderId);
  const main = useRef<HTMLButtonElement>(null);
  const head = useRef<HTMLHeadingElement>(null);
  // Opened or closed from here, the keyboard goes with the form: the button that had it is gone.
  const [turned, setTurned] = useState(false);
  function turn(reason: string | null) {
    setTurned(true);
    // Opened again, the reason is asked afresh: nothing typed yet is wrong.
    setPointed(0);
    setReason(reason);
  }
  const work = useRef<HTMLDivElement>(null);
  const [pointed, setPointed] = useState(0);
  const params = { path: { id: dispense.id } };
  const handOver = useRepeatSafe<HandingOver, Dispense>(handOverAction(dispense.id), async ({ key, body }, signal) =>
    unwrap(api.POST("/dispenses/{id}/hand-over", { params, body, headers: { [IDEMPOTENCY_HEADER]: key }, signal })));
  const cancel = useRepeatSafe<{ reason: string }, Dispense>(cancelAction(dispense.id), async ({ key, body }, signal) =>
    unwrap(api.POST("/dispenses/{id}/cancel", { params, body, headers: { [IDEMPOTENCY_HEADER]: key }, signal })));
  const handingAction = waitingIn(handOver.state);
  const handing = handingAction !== null;
  const cancelling = waitingIn(cancel.state);
  const sending = handOver.state.kind === "sending" || cancel.state.kind === "sending";
  const noAnswer = handOver.state.kind === "no_answer" || cancel.state.kind === "no_answer";
  const held = handing || cancelling !== null;
  // Who witnessed it: as sent, while that waits for its answer, here or before the panel was opened again.
  const [witness, setWitness] = useState(() => sentBody<HandingOver>(handOverAction(dispense.id))?.witnessId ?? "");
  // Asked for by the API: a drug made controlled since the prescription was read, or a read that failed.
  const [witnessAsked, setWitnessAsked] = useState(false);
  const [witnessMissing, setWitnessMissing] = useState(false);
  const witnessField = useRef<HTMLSelectElement>(null);
  const witnessed = needsWitness(dispense, read.data) || witnessAsked || handingAction?.body.witnessId !== undefined;
  const noLonger = gone && !held;
  /** How a medicine is taken, as prescribed, once the prescription is read. */
  function taken(orderItemId: string): string | null {
    const medicine = read.data?.medicines.find(one => one.orderItemId === orderItemId);
    return medicine ? [directions(medicine), medicine.instructions].filter(Boolean).join(" ") : null;
  }
  // Just prepared: the patient goes to pay, and the pharmacy goes on. Nothing is where Prepare was pressed, as handing
  // over cannot be undone: Prepare pressed twice would hand it over as well.
  // Pressed for a controlled drug, handing over asks for its witness first, as when it is opened from the list.
  const [handingNow, setHandingNow] = useState(false);
  const apart = justPrepared && !handingNow && !held && handOver.state.kind === "ready" && cancel.state.kind === "ready";

  const shown = useEffectEvent(onShown);
  useEffect(() => {
    head.current?.focus();
    shown();
  }, []);
  // A press may be answered after the pharmacy turned to another patient.
  const looking = useRef(true);
  useEffect(() => {
    looking.current = true;
    return () => {
      looking.current = false;
    };
  }, []);
  useEffect(() => {
    if (noAnswer)
      main.current?.focus();
  }, [noAnswer]);

  useEffect(() => {
    if (pointed > 0)
      showFirstProblem(work.current);
  }, [pointed]);

  async function pressHandOver() {
    if (apart && witnessed) {
      setHandingNow(true);
      return;
    }
    if (!handing && witnessed && witness === "") {
      setWitnessMissing(true);
      witnessField.current?.focus();
      return;
    }
    onPress();
    const answer = await handOver.press(witnessed && witness !== "" ? { witnessId: witness } : {});
    if (answer.kind === "refused" && witnessRefused(answer.error))
      setWitnessAsked(true);
    if (answer.kind === "sending" || answer.kind === "ready")
      return;
    if (answer.kind === "done") {
      forgetPrescription(queryClient, dispense.orderId, looking.current);
      onHandedOver(answer.result);
    }
    onPressed(answer.kind);
  }

  async function pressCancel(sent: { reason: string }) {
    onPress();
    setPointed(0);
    const answer = await cancel.press(sent);
    if (answer.kind === "sending" || answer.kind === "ready")
      return;
    if (answer.kind === "done") {
      forgetPrescription(queryClient, dispense.orderId, looking.current);
      onCancelled(answer.result);
    }
    onPressed(answer.kind);
  }

  function cancelNow() {
    const typed = reasonTyped(reason ?? "");
    if (typed)
      void pressCancel({ reason: typed });
    else
      setPointed(known => known + 1);
  }

  const witnessChoice = witnessed && (
    <StaffChoice
      label={words.witness}
      hint={words.witnessHint}
      value={handingAction?.body.witnessId ?? witness}
      onChange={(chosen) => {
        setWitness(chosen);
        setWitnessMissing(false);
      }}
      problem={witnessMissing ? words.witnessMissing : undefined}
      disabled={held || sending}
      selectRef={witnessField}
      autoFocus={handingNow}
    />
  );

  const refused = handOver.state.kind === "refused" || cancel.state.kind === "refused";
  // Said also once it no longer waits here: why the press did nothing.
  const refusals = (
    <>
      {handOver.state.kind === "refused" && <Problem title={words.notHandedOver(name)}>{pharmacyRefusal(handOver.state.error)}</Problem>}
      {cancel.state.kind === "refused" && <Problem title={words.notCancelled}>{pharmacyRefusal(cancel.state.error)}</Problem>}
    </>
  );

  return (
    <Shell>
      <PatientHead patient={dispense.patient} headingRef={head} more={read.data?.weight ? words.weight(read.data.weight.value, read.data.weight.unit) : null}>
        <p className="text-secondary-foreground">
          {`${words.prescription} `}
          <strong className="text-foreground">{dispense.number}</strong>
          {`. ${words.preparedBy(dispense.prepared.byName, whenWords(dispense.prepared.at, today))} `}
          {read.data && <Allergies allergies={read.data.allergies} />}
        </p>
      </PatientHead>
      <Work workRef={work}>
        {justPrepared && !noLonger && (
          <>
            <Alert variant="done">
              <AlertTitle>{words.preparedTitle}</AlertTitle>
              <AlertDescription>{dispense.unpaid ? words.preparedUnpaid(name) : words.preparedPaid}</AlertDescription>
            </Alert>
            {apart && (
              <div className="flex flex-wrap gap-3">
                {next && <Button className="max-w-full shrink" onClick={() => onNext(next)}>{words.openNext(next.patient.name)}</Button>}
                <Button variant="second" className="max-w-full shrink" onClick={() => void pressHandOver()}>{words.handOverNow(name)}</Button>
              </div>
            )}
          </>
        )}
        {noLonger && (
          <div className="flex flex-col gap-1">
            <h2 className="text-lg font-semibold">{words.noLongerWaiting}</h2>
            <p className="text-secondary-foreground">{words.noLongerWaitingHelp}</p>
          </div>
        )}
        {read.isPending && !noLonger && <p role="status" className="text-muted-foreground">{words.howTakenReading}</p>}
        {read.error !== null && !noLonger && !held && (
          <Problem>
            <p>{words.howTakenFailed(failureText(read.error))}</p>
            <Button variant="link" className="self-start" onClick={() => void read.refetch()}>{en.errors.tryAgain}</Button>
          </Problem>
        )}
        <div className="flex flex-col gap-[22px]">
          {dispense.lines.map(line => (
            <Line key={line.id} line={line} taken={taken(line.orderItemId)} />
          ))}
        </div>
        {cancelling && noAnswer
          ? <AsSent title={words.sentToCancel(cancelling.body.reason)} lines={[]} />
          : !noLonger && (reason === null
            ? <Button variant="link" disabled={held} autoFocus={turned} className="self-start" onClick={() => turn("")}>{words.cancelPreparation}</Button>
            : (
                <div className="flex flex-col gap-3 rounded-lg border border-border p-4">
                  <TextField
                    label={words.cancelReason}
                    hint={words.cancelReasonHint}
                    value={reason}
                    problem={pointed > 0 && reasonTyped(reason) === null ? words.problems.note : undefined}
                    maxLength={200}
                    disabled={held}
                    autoFocus={turned}
                    onChange={event => setReason(event.target.value)}
                  />
                  <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                    <Button variant="second" disabled={held} className="max-w-full shrink" onClick={cancelNow}>{cancel.state.kind === "sending" ? words.cancelling : words.cancelNow}</Button>
                    <Button variant="link" disabled={held} onClick={() => turn(null)}>{words.keepIt}</Button>
                  </div>
                </div>
              ))}
        <HowItWorks lines={[words.howPay, words.howCancel]} />
      </Work>
      {noLonger && refused && <Foot>{refusals}</Foot>}
      {!noLonger && !apart && (
        <Foot>
          {noAnswer && <NoAnswer />}
          {refusals}
          {!cancelling && witnessChoice}
          <p className="flex flex-wrap items-center gap-2 text-secondary-foreground">
            <PaidBadge dispense={dispense} />
            {dispense.payLater ? words.payLaterHelp(name) : dispense.unpaid && words.unpaidHelp(name)}
          </p>
          <Button ref={main} disabled={sending} onClick={() => void (cancelling ? pressCancel(cancelling.body) : pressHandOver())}>
            {cancelling
              ? sending ? words.cancelling : words.tryAgainCancel
              : sending ? words.handingOver : handing ? words.tryAgainHandOver : words.handOverTo(name)}
          </Button>
          <p className="text-sm text-muted-foreground">{words.underHandOver}</p>
        </Foot>
      )}
    </Shell>
  );
}

/** One medicine prepared: how it is taken, what was set aside and from which batches, and its charge. */
function Line({ line, taken }: { line: Dispense["lines"][number]; taken: string | null }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2 border-t border-secondary pt-[22px] first:border-t-0 first:pt-0">
      <h2 id={id} className="text-title font-bold">{line.description}</h2>
      {taken && <p>{taken}</p>}
      <p className="text-lg font-semibold">{words.sentLine(unitsOf(line.quantity, line.baseUnit), line.name)}</p>
      <div className="flex flex-wrap items-start gap-x-8 gap-y-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-sm text-muted-foreground">{words.from}</span>
          {line.batches.map(batch => <span key={batch.batchId}>{words.batchQuantity(batchLine(batch), unitsOf(batch.quantity, line.baseUnit))}</span>)}
        </div>
        <div className="flex flex-col gap-0.5">
          <span className="text-sm text-muted-foreground">{words.charge}</span>
          <span className="font-semibold">{formatKes(line.amountCents)}</span>
        </div>
      </div>
      {!line.completes && <p className="text-secondary-foreground">{words.doesNotFinish}</p>}
    </section>
  );
}
