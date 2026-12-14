"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import type { ReasonProblem } from "@/lib/reasons";

import { HowItWorks, Pressed } from "@/components/desk-panel";
import { ReasonChoice } from "@/components/reason-choice";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { servicePointsKey } from "@/hooks/use-desk";
import { visitsKey } from "@/hooks/use-patients";
import { sentBody, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { failureText } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, unwrapReplayed, waitingIn } from "@/lib/api/repeat-safe";
import { businessDate } from "@/lib/dates";
import { dropDraft, keepDraft, keptDraft } from "@/lib/kept-drafts";
import { cameWords, choicesFor, type How, type Left, type LeaveBody, leaveBody, NOTE_MAX, OPENED_REASONS, type OpenedPick, whereWords } from "@/lib/left-unseen";
import { NO_REASON } from "@/lib/reasons";
import { type Visit } from "@/lib/visits";
import { en } from "@/strings/en";

const words = en.leftUnseen;

/** What taking a patient out came to, for the record's Done. */
export type LeaveDone
  = | { how: "left"; left: Left }
    | { how: "queued"; point: string }
    | { how: "opened" };

/** The action that takes the patient out, by its name: for the panel to open this form again while it waits for its answer. */
export const leaveAction = (patientId: string) => `leave:${patientId}`;

/** What the main button says for the choice made. */
function pressWords(how: How, name: string, visit: Visit): string {
  if (how === "queued")
    return words.pressQueued(name, visit.queue?.servicePointName ?? "");
  return how === "left" ? words.pressLeft(name) : words.pressOpened(name);
}

/**
 * A patient here who has gone, or who is here by mistake (board 12c): they
 * left without being seen, they were put in a queue by mistake, or their
 * visit was opened by mistake, with a reason. One press does it, and the API
 * decides what closes: a visit with work not finished or money owed stays
 * open, and the answer says what keeps it open.
 *
 * A patient being seen is the clinician's: nothing is offered here. The
 * press is repeat-safe: with no answer, what was sent is held and the only
 * way on is Try again.
 */
export function LeaveVisit({ patientId, name, visit, readFailure, onReadAgain, onDone, onBack }: {
  patientId: string;
  name: string;
  /** The visit open here; null once none is open, undefined while the visits are read. */
  visit: Visit | null | undefined;
  /** Why the visits could not be read, while none were read before. */
  readFailure: unknown;
  onReadAgain: () => void;
  onDone: (done: LeaveDone) => void;
  onBack: () => void;
}) {
  const queryClient = useQueryClient();
  const today = businessDate();
  const main = useRef<HTMLButtonElement>(null);
  const reason = useRef<HTMLDivElement>(null);
  // A press still waiting for its answer, or refused while the clerk was away, shows its choice as it was sent; one
  // left unsent when the clerk was taken to another record, as it was left.
  const [sent] = useState(() => sentBody<LeaveBody>(leaveAction(patientId)));
  const [left] = useState(() => keptDraft<{ how: How | null; pick: OpenedPick }>(leaveAction(patientId)));
  const [how, setHow] = useState<How | null>(sent?.how ?? left?.how ?? null);
  const [pick, setPick] = useState<OpenedPick>(sent ? (sent.how === "opened" ? sent.pick : NO_REASON) : left?.pick ?? NO_REASON);
  const [problem, setProblem] = useState<ReasonProblem | null>(null);

  const leave = useRepeatSafe<LeaveBody, LeaveDone>(leaveAction(patientId), async ({ key, body }, signal) => {
    const headers = { [IDEMPOTENCY_HEADER]: key };
    // The visits already read take each answer, to show it at once, and are then read again: one read while the answer
    // was awaited may know more than it does (the visit queued since at another desk, say). A read of them begun before
    // the answer would bring them back as they were: it is stopped first. An answer given again, from the first time the
    // key was sent, may be older than a read made since: it is not put in, and the visits are only read again.
    const known = async (replayed: boolean, change: (visit: Visit) => Visit) => {
      if (!replayed) {
        await queryClient.cancelQueries({ queryKey: visitsKey(patientId), exact: true });
        queryClient.setQueryData<Visit[]>(visitsKey(patientId), visits => visits?.map(one => (one.id === body.visit.id ? change(one) : one)));
      }
      void queryClient.invalidateQueries({ queryKey: visitsKey(patientId), exact: true });
    };
    let done: LeaveDone;
    if (body.how === "left") {
      const { data: left, replayed } = await unwrapReplayed(api.POST("/encounters/{id}/left-unseen", { params: { path: { id: body.visit.id } }, headers, signal }));
      await known(replayed, () => left.encounter);
      done = { how: "left", left };
    }
    else if (body.how === "queued") {
      const { replayed } = await unwrapReplayed(api.POST("/queue-entries/{id}/remove", { params: { path: { id: body.entryId } }, body: { outcome: "cancelled" }, headers, signal }));
      // Out of that queue only: one joined since stays.
      await known(replayed, one => (one.queue?.entryId === body.entryId ? { ...one, queue: null } : one));
      done = { how: "queued", point: body.point };
    }
    else {
      const { data: cancelled, replayed } = await unwrapReplayed(api.POST("/encounters/{id}/cancel", { params: { path: { id: body.visit.id } }, body: { reason: body.reason }, headers, signal }));
      await known(replayed, () => cancelled);
      done = { how: "opened" };
    }
    // Someone fewer waits where they were.
    void queryClient.invalidateQueries({ queryKey: servicePointsKey });
    return done;
  });
  const { state } = leave;
  const waiting = waitingIn(state);
  const held = waiting !== null;
  // While the answer is awaited, the visit as sent: read again, it may be closed already, by the press itself. A refusal
  // shows with it too once the visit is no longer open, closed meanwhile elsewhere.
  const shown = waiting?.body.visit ?? visit ?? (state.kind === "refused" ? state.action.body.visit : null);

  // An answer that came while the clerk was away is shown once they are back, as one that comes now is. The form kept goes.
  useEffect(() => {
    if (state.kind !== "done")
      return;
    dropDraft(leaveAction(patientId));
    onDone(state.result);
  }, [state, onDone, patientId]);
  // The choice made and not yet sent is kept, with a reason typed for the one choice offered, never pressed, for the
  // form to open as it was left if the clerk is taken to another record; Back drops it, and so does Done: a form opened
  // on an answer that came while the clerk was away is finished with, and never kept again.
  useEffect(() => {
    if (state.kind === "done")
      return;
    if (how === null && pick.code === null && pick.note === "")
      dropDraft(leaveAction(patientId));
    else
      keepDraft(leaveAction(patientId), { how, pick });
  }, [how, pick, patientId, state.kind]);

  function back() {
    dropDraft(leaveAction(patientId));
    onBack();
  }
  // The button that pressed may be gone once an answer comes: the main one takes the keyboard's place.
  useEffect(() => {
    if (state.kind === "no_answer" || state.kind === "refused")
      main.current?.focus();
  }, [state.kind]);
  // A reason to put right takes the keyboard there.
  useEffect(() => {
    if (problem)
      reason.current?.querySelector<HTMLElement>(problem === "say" ? "input" : "button")?.focus();
  }, [problem]);

  if (!shown) {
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
            : <p role="status" className="text-muted-foreground">{visit === null ? words.noneOpen(name) : en.frontDesk.opening}</p>}
        </div>
        <div className="flex flex-none flex-col gap-2 border-t border-border bg-card px-6 py-3.5 shadow-[0_-6px_16px_rgba(15,23,42,0.06)]">
          <Button variant="second" disabled={held} onClick={back}>{words.backToRecord(name)}</Button>
        </div>
      </>
    );
  }

  const offered = choicesFor(shown);
  // What was sent stands while it waits; else the choice made, or the first offered.
  const chosen = waiting?.body.how ?? (how && offered.includes(how) ? how : offered[0] ?? null);
  const serving = shown.queue?.status === "serving" ? shown.queue.servicePointName : null;

  async function press() {
    if (waiting) {
      await leave.press(waiting.body);
      return;
    }
    if (!shown || !chosen)
      return;
    const result = leaveBody(shown, chosen, pick);
    if (!result.ok) {
      setProblem(result.problem);
      return;
    }
    setProblem(null);
    await leave.press(result.body);
  }

  const pressLabel = chosen ? pressWords(chosen, name, shown) : "";
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-5 *:max-w-[1040px]">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3.5">
          <div>
            <dt className="text-sm text-muted-foreground">{words.came}</dt>
            <dd className="font-semibold">{cameWords(shown, today)}</dd>
          </div>
          <div>
            <dt className="text-sm text-muted-foreground">{words.where}</dt>
            <dd className="font-semibold">{whereWords(shown)}</dd>
          </div>
        </dl>
        {serving
          ? (
              <Alert variant="caution">
                <AlertTitle>{words.beingSeen(name, serving)}</AlertTitle>
                <AlertDescription>{words.beingSeenHelp}</AlertDescription>
              </Alert>
            )
          : (
              <>
                {!shown.queue && <p className="text-secondary-foreground">{words.noQueue(name)}</p>}
                <fieldset disabled={held} className="flex min-w-0 flex-col">
                  <legend className="pb-2.5 text-lg font-semibold">{words.what}</legend>
                  <div className="flex flex-wrap gap-2">
                    {offered.map(choice => (
                      <Pressed
                        key={choice}
                        pressed={chosen === choice}
                        onClick={() => {
                          setHow(choice);
                          setProblem(null);
                        }}
                      >
                        {words.choices[choice]}
                      </Pressed>
                    ))}
                  </div>
                </fieldset>
                {chosen === "opened"
                  ? (
                      <div ref={reason}>
                        <ReasonChoice
                          legend={words.why}
                          options={OPENED_REASONS}
                          pick={pick}
                          noteLabel={words.note}
                          noteHint={words.noteHint}
                          noteMax={NOTE_MAX}
                          problem={problem && { kind: problem, text: problem === "choose" ? words.choose : words.say }}
                          held={held}
                          onChange={(next) => {
                            setPick(next);
                            setProblem(null);
                          }}
                        />
                      </div>
                    )
                  : (
                      <Alert variant="caution">
                        <AlertDescription>
                          <strong>{words.lookFirst(name)}</strong>
                          {" "}
                          {words.lookFirstHelp}
                        </AlertDescription>
                      </Alert>
                    )}
              </>
            )}
        <HowItWorks lines={words.how} />
      </div>
      <div className="flex flex-none flex-col gap-2 border-t border-border bg-card px-6 py-3.5 shadow-[0_-6px_16px_rgba(15,23,42,0.06)]">
        {state.kind === "no_answer" && (
          <Alert variant="problem">
            <AlertTitle>{en.writes.noAnswerTitle}</AlertTitle>
            <AlertDescription>{en.writes.noAnswer}</AlertDescription>
          </Alert>
        )}
        {state.kind === "refused" && (
          <Alert variant="problem">
            <AlertTitle>{en.writes.notDone}</AlertTitle>
            <AlertDescription>{failureText(state.error)}</AlertDescription>
          </Alert>
        )}
        {serving || !chosen
          ? <Button ref={main} onClick={back}>{words.backToRecord(name)}</Button>
          : (
              <>
                <div className="flex flex-wrap gap-3">
                  <Button ref={main} disabled={state.kind === "sending"} onClick={() => void press()} className="flex-[999_1_300px]">
                    {state.kind === "sending" ? words.sending : state.kind === "no_answer" ? words.tryAgain(pressLabel) : pressLabel}
                  </Button>
                  {!held && <Button variant="second" onClick={back} className="flex-[1_1_240px]">{words.back}</Button>}
                </div>
                <p className="text-sm text-muted-foreground">{chosen === "left" ? words.underLeft : chosen === "queued" ? words.underQueued : words.underOpened}</p>
              </>
            )}
      </div>
    </>
  );
}
