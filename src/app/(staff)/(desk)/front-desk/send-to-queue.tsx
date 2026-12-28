"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import { Foot, HowItWorks, Pressed } from "@/components/desk-panel";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { servicePointsKey, useServicePoints } from "@/hooks/use-desk";
import { visitsKey } from "@/hooks/use-patients";
import { useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { failureText } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, putAnswer, unwrapReplayed, waitingIn } from "@/lib/api/repeat-safe";
import { businessDate } from "@/lib/dates";
import { cameWords, whereWords } from "@/lib/left-unseen";
import { type Visit } from "@/lib/visits";
import { en } from "@/strings/en";

const words = en.sendToQueue;

/** One press: the visit as the form showed it, and where the patient goes. */
interface SendBody {
  visit: Visit;
  servicePointId: string;
  point: string;
}

/** The action that sends the patient to a queue, by its name: for the panel to open this form again while it waits for its answer. */
export const sendAction = (patientId: string) => `send-to-queue:${patientId}`;

/**
 * A patient whose visit is open but who is in no queue, sent to triage or to
 * a clinic: to see the doctor again today, say. The clerk chooses where, as
 * nothing here says which it should be.
 *
 * The press is repeat-safe: with no answer, what was sent is held and the
 * only way on is Try again.
 */
export function SendToQueue({ patientId, name, visit, readFailure, onReadAgain, onDone, onBack }: {
  patientId: string;
  name: string;
  /** The visit open here; null once none is open, undefined while the visits are read. */
  visit: Visit | null | undefined;
  /** Why the visits could not be read, while none were read before. */
  readFailure: unknown;
  onReadAgain: () => void;
  /** Sent, to the queue of the point named. */
  onDone: (point: string) => void;
  onBack: () => void;
}) {
  const queryClient = useQueryClient();
  const points = useServicePoints();
  const problemId = useId();
  const main = useRef<HTMLButtonElement>(null);
  const choices = useRef<HTMLFieldSetElement>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [unchosen, setUnchosen] = useState(false);

  const send = useRepeatSafe<SendBody, string>(sendAction(patientId), async ({ key, body }, signal) => {
    const { data: entry, replayed } = await unwrapReplayed(api.POST("/encounters/{id}/queue", {
      params: { path: { id: body.visit.id } },
      body: { servicePointId: body.servicePointId },
      headers: { [IDEMPOTENCY_HEADER]: key },
      signal,
    }));
    // Shown at once, then read again. An answer given again may be older than a read made since, so it is not put in.
    if (!replayed) {
      const queue = { entryId: entry.id, servicePointId: body.servicePointId, servicePointName: body.point, status: "waiting" as const, joinedAt: entry.joinedAt, servingAt: null };
      await putAnswer<Visit[]>(queryClient, key, visitsKey(patientId), visits => visits?.map(one => (one.id === body.visit.id ? { ...one, queue } : one)));
    }
    void queryClient.invalidateQueries({ queryKey: visitsKey(patientId), exact: true });
    // Someone more waits there.
    void queryClient.invalidateQueries({ queryKey: servicePointsKey });
    return body.point;
  });
  const { state } = send;
  const waiting = waitingIn(state);
  const held = waiting !== null;
  // While the answer is awaited, the visit as sent: read again, the press itself may have queued it already.
  const shown = waiting?.body.visit ?? visit;

  // An answer that came while the clerk was away is shown once they are back, as one that comes now is.
  useEffect(() => {
    if (state.kind === "done")
      onDone(state.result);
  }, [state, onDone]);
  // Nowhere to send them from: no visit is open, or they joined a queue meanwhile.
  const nowhere = !shown || shown.queue !== null;
  // The button that pressed may be gone once an answer comes, or once the visit read again after a refusal says they are
  // in a queue: the main one takes the keyboard's place.
  useEffect(() => {
    if (state.kind === "no_answer" || state.kind === "refused")
      main.current?.focus();
  }, [state.kind, nowhere]);

  // Refused, as when another desk queued them first: the visit is read again, to say where they are.
  useEffect(() => {
    if (state.kind === "refused")
      void queryClient.invalidateQueries({ queryKey: visitsKey(patientId), exact: true });
  }, [state.kind, queryClient, patientId]);

  const refusal = state.kind === "refused" && (
    <Alert variant="problem">
      <AlertTitle>{en.writes.notDone}</AlertTitle>
      <AlertDescription>{failureText(state.error)}</AlertDescription>
    </Alert>
  );

  if (nowhere) {
    return (
      <>
        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
          {readFailure
            ? (
                <Alert variant="problem">
                  <AlertDescription>{en.visits.readFailed(failureText(readFailure))}</AlertDescription>
                  <Button variant="link" className="self-start" onClick={onReadAgain}>{en.errors.tryAgain}</Button>
                </Alert>
              )
            : <p role="status" className="text-secondary-foreground">{shown ? words.inQueue(name, whereWords(shown)) : visit === null ? en.leftUnseen.noneOpen(name) : en.frontDesk.opening}</p>}
        </div>
        <Foot>
          {refusal}
          <Button ref={main} variant="second" onClick={onBack}>{en.leftUnseen.backToRecord(name)}</Button>
        </Foot>
      </>
    );
  }

  const open = points.data?.filter(point => point.isActive);
  // What was sent stands while it waits; else the choice made, while that point is still in use.
  const to = waiting
    ? { id: waiting.body.servicePointId, name: waiting.body.point }
    : open?.find(point => point.id === chosen) ?? null;

  async function press() {
    if (waiting) {
      await send.press(waiting.body);
      return;
    }
    if (!shown)
      return;
    if (!to) {
      setUnchosen(true);
      choices.current?.querySelector("button")?.focus();
      return;
    }
    await send.press({ visit: shown, servicePointId: to.id, point: to.name });
  }

  const pressLabel = to ? words.press(name, to.name) : words.pressNone(name);
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-5 *:max-w-[1040px]">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3.5">
          <div>
            <dt className="text-sm text-muted-foreground">{en.leftUnseen.came}</dt>
            <dd className="font-semibold">{cameWords(shown, businessDate())}</dd>
          </div>
          <div>
            <dt className="text-sm text-muted-foreground">{en.leftUnseen.where}</dt>
            <dd className="font-semibold">{whereWords(shown)}</dd>
          </div>
        </dl>
        <Alert variant="caution">
          <AlertDescription>
            <strong>{words.results(name)}</strong>
            {" "}
            {words.resultsHelp}
          </AlertDescription>
        </Alert>
        {open && (
          <fieldset ref={choices} disabled={held} className="flex min-w-0 flex-col">
            <legend className="pb-2.5 text-lg font-semibold">{words.where}</legend>
            <div className="flex flex-wrap gap-2">
              {open.map(point => (
                <Pressed
                  key={point.id}
                  pressed={to?.id === point.id}
                  describedBy={unchosen ? problemId : undefined}
                  onClick={() => {
                    setChosen(point.id);
                    setUnchosen(false);
                  }}
                >
                  {words.choice(point.name, point.waiting)}
                </Pressed>
              ))}
            </div>
            {unchosen && <p id={problemId} role="alert" className="pt-2 text-sm font-semibold text-problem-foreground">{words.choose}</p>}
          </fieldset>
        )}
        {open?.length === 0 && <p className="text-secondary-foreground">{words.nowhere}</p>}
        {!open && !points.isError && <p role="status" className="text-muted-foreground">{words.reading}</p>}
        {points.isError && (
          <Alert variant="problem">
            <AlertDescription>{failureText(points.error)}</AlertDescription>
            <Button variant="link" className="self-start" onClick={() => void points.refetch()}>{en.errors.tryAgain}</Button>
          </Alert>
        )}
        <HowItWorks lines={words.how} />
      </div>
      <Foot>
        {state.kind === "no_answer" && (
          <Alert variant="problem">
            <AlertTitle>{en.writes.noAnswerTitle}</AlertTitle>
            <AlertDescription>{en.writes.noAnswer}</AlertDescription>
          </Alert>
        )}
        {refusal}
        <div className="flex flex-wrap gap-3">
          <Button ref={main} disabled={state.kind === "sending" || (!held && !open?.length)} onClick={() => void press()} className="flex-[999_1_300px]">
            {state.kind === "sending" ? words.sending : state.kind === "no_answer" ? en.leftUnseen.tryAgain(pressLabel) : pressLabel}
          </Button>
          {!held && <Button variant="second" onClick={onBack} className="flex-[1_1_240px]">{en.leftUnseen.back}</Button>}
        </div>
        <p className="text-sm text-muted-foreground">{words.under}</p>
      </Foot>
    </>
  );
}
