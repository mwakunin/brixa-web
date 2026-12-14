"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import { HowItWorks } from "@/components/desk-panel";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { openVisitsKey, servicePointsKey, useOpenVisits } from "@/hooks/use-desk";
import { useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { ApiError, failureText, unwrap } from "@/lib/api/refusal";
import { ANSWER_WAIT_MS, IDEMPOTENCY_HEADER, noAnswer, waitingIn } from "@/lib/api/repeat-safe";
import { businessDate, clockTime } from "@/lib/dates";
import { type ClosedOne, closedWords, closingGroups, type OpenVisit, openVisitFlags, openVisitLine, stillToDo } from "@/lib/left-unseen";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

const words = en.leftUnseen.closing;

/** What one press closes: each visit ticked, with the patient's name for what it came to. */
interface Closing {
  visits: { encounterId: string; name: string }[];
}

/**
 * At closing (board 12d): the visits still open, from any day, and those
 * whose patients were never called in closed in one press as having left
 * without being seen. A visit with work not finished or money owed is
 * flagged and never closed from here; one with nothing left closes by
 * itself.
 *
 * The press marks each visit ticked in turn, each under its own key derived
 * from the press's, and a refusal of one does not stop the rest: the Done
 * says each that did not close, and why. Each answer is kept with the
 * press, so Try again after a dropped connection sends only the visits
 * that had none: one refused stays refused, as the clerk will be told.
 * Each waits for its own answer as long as one write does, so a long list
 * on a slow connection is not cut short.
 */
/** Each visit's answer to a press, by the press's key, kept in memory until the press ends: also across leaving the screen. */
const answeredIn = new Map<string, Map<string, ClosedOne>>();

export function OpenVisits({ onBack }: { onBack: () => void }) {
  const queryClient = useQueryClient();
  const visits = useOpenVisits();
  const today = businessDate();
  const tickId = useId();
  const main = useRef<HTMLButtonElement>(null);
  // Every patient never called in is ticked, as most have gone by closing; the clerk unticks one still here.
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const [problem, setProblem] = useState(false);

  const close = useRepeatSafe<Closing, ClosedOne[]>("close-left", async ({ key, body }) => {
    const answered = answeredIn.get(key) ?? new Map<string, ClosedOne>();
    answeredIn.set(key, answered);
    try {
      for (const { encounterId, name } of body.visits) {
        if (answered.has(encounterId))
          continue;
        try {
          const left = await unwrap(api.POST("/encounters/{id}/left-unseen", { params: { path: { id: encounterId } }, headers: { [IDEMPOTENCY_HEADER]: `${key}.${encounterId}` }, signal: AbortSignal.timeout(ANSWER_WAIT_MS) }));
          answered.set(encounterId, left.encounter.status === "open"
            ? { encounterId, name, kind: "open", what: stillToDo(left.unfinished, left.owedCents) }
            : { encounterId, name, kind: "closed" });
        }
        catch (error) {
          // A refusal of one is said with the rest; no answer stops the press, for Try again.
          if (noAnswer(error) || !(error instanceof ApiError))
            throw error;
          answered.set(encounterId, { encounterId, name, kind: "refused", why: failureText(error) });
        }
      }
    }
    finally {
      // The list on screen is read again, and the queues' counts with it: some closed before any stop.
      void queryClient.invalidateQueries({ queryKey: openVisitsKey });
      void queryClient.invalidateQueries({ queryKey: servicePointsKey });
    }
    answeredIn.delete(key);
    return body.visits.map(({ encounterId }) => answered.get(encounterId)!);
  });
  const { state } = close;
  const waiting = waitingIn(state);
  const held = waiting !== null;

  // The button that pressed may be gone once an answer comes: the main one takes the keyboard's place.
  useEffect(() => {
    if (state.kind === "done" || state.kind === "no_answer" || state.kind === "refused")
      main.current?.focus();
  }, [state.kind]);

  const groups = closingGroups(visits.data ?? []);
  const sentIds = new Set(waiting?.body.visits.map(visit => visit.encounterId));
  const ticked = waiting ? groups.waiting.filter(visit => sentIds.has(visit.encounterId)) : groups.waiting.filter(visit => !unticked.has(visit.encounterId));
  const isTicked = (visit: OpenVisit) => ticked.includes(visit);
  const count = waiting ? waiting.body.visits.length : ticked.length;
  const done = state.kind === "done" ? closedWords(state.result) : null;

  function tick(encounterId: string, on: boolean) {
    setProblem(false);
    setUnticked((known) => {
      const next = new Set(known);
      if (on)
        next.delete(encounterId);
      else
        next.add(encounterId);
      return next;
    });
  }

  async function press() {
    if (waiting) {
      await close.press(waiting.body);
      return;
    }
    if (ticked.length === 0) {
      setProblem(true);
      return;
    }
    // Those unticked stay so: still here, they are not ticked again by the press.
    await close.press({ visits: ticked.map(visit => ({ encounterId: visit.encounterId, name: visit.patient.name })) });
  }

  const total = visits.data?.length ?? 0;
  return (
    <main className="flex min-h-0 w-full flex-1 gap-5 px-6 py-4">
      {/* Its rows are not controls, so the list itself takes the keyboard, to scroll a long one. */}
      <section aria-label={words.title} tabIndex={0} className="flex min-h-0 w-[300px] shrink-0 flex-col gap-2.5 overflow-y-auto rounded-xl border border-border bg-card p-5 lg:w-[340px] xl:w-[380px] 2xl:w-[440px]">
        <h2 className="text-lg font-semibold">
          {words.title}
          {visits.data && <span className="font-normal text-muted-foreground">{` ${total}`}</span>}
        </h2>
        {visits.data && <p className="text-sm text-muted-foreground">{words.readAt(clockTime(new Date(visits.dataUpdatedAt)))}</p>}
        {!visits.data && !visits.isError && <p role="status" className="text-muted-foreground">{words.reading}</p>}
        {visits.isError && (
          <Alert variant="problem">
            <AlertDescription>{words.readFailed(failureText(visits.error))}</AlertDescription>
            <Button variant="link" className="self-start" onClick={() => void visits.refetch()}>{en.errors.tryAgain}</Button>
          </Alert>
        )}
        {visits.data && total === 0 && <p className="text-secondary-foreground">{words.none}</p>}
        <Group title={words.groups.waiting} visits={groups.waiting} today={today} selected={isTicked} />
        <Group title={words.groups.unfinished} visits={groups.unfinished} today={today} />
        <Group title={words.groups.nothingLeft} visits={groups.nothingLeft} today={today} />
      </section>
      <section aria-labelledby="closing-title" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
        <div className="flex flex-none flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-secondary px-6 py-4">
          <h1 id="closing-title" className="text-name font-bold">{words.panelTitle}</h1>
          <span className="flex items-baseline gap-x-6">
            <span className="text-lg text-secondary-foreground">{words.count(count)}</span>
            <Button variant="link" disabled={held} onClick={onBack}>{words.back}</Button>
          </span>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-5 *:max-w-[1040px]">
          {done && (
            <Alert variant="done">
              <AlertTitle>{done.title}</AlertTitle>
              {done.lines.length > 0 && (
                <AlertDescription>
                  {done.lines.map(line => <p key={line}>{line}</p>)}
                </AlertDescription>
              )}
            </Alert>
          )}
          {visits.data && (groups.waiting.length === 0 && !held
            ? <p className="text-secondary-foreground">{words.noneWaiting}</p>
            : (
                <fieldset disabled={held} aria-describedby={problem ? `${tickId}-problem` : undefined} className="flex min-w-0 flex-col">
                  <legend className="pb-1.5 text-lg font-semibold">{words.tick}</legend>
                  {groups.waiting.map(visit => (
                    <label key={visit.encounterId} className="flex min-h-11 items-center gap-2.5">
                      <input
                        type="checkbox"
                        checked={isTicked(visit)}
                        onChange={event => tick(visit.encounterId, event.target.checked)}
                        className="size-[22px] shrink-0 accent-selected"
                      />
                      {words.tickLine(visit.patient.name, visit.patient.opNumber, openVisitLine(visit, today))}
                    </label>
                  ))}
                  {problem && <p id={`${tickId}-problem`} className="text-sm font-semibold text-problem-foreground">{words.chooseFirst}</p>}
                </fieldset>
              ))}
          {groups.waiting.length > 0 && (
            <Alert variant="caution">
              <AlertDescription>
                <strong>{words.callOnce}</strong>
                {words.callOnceRest}
              </AlertDescription>
            </Alert>
          )}
          {groups.unfinished.length > 0 && (
            <div className="flex flex-col gap-2 border-t border-secondary pt-4">
              <h2 className="text-lg font-semibold">{words.notHere}</h2>
              <p className="text-secondary-foreground">{words.notHereText(groups.unfinished.length)}</p>
            </div>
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
          <Button ref={main} disabled={state.kind === "sending"} onClick={() => void press()}>
            {state.kind === "sending" ? words.closingNow : state.kind === "no_answer" ? words.tryAgain(count) : count > 0 ? words.press(count) : words.pressNone}
          </Button>
          <p className="text-sm text-muted-foreground">{words.under}</p>
        </div>
      </section>
    </main>
  );
}

/** One group of the visits still open, with its count; none shown when it is empty. */
function Group({ title, visits, today, selected }: {
  title: string;
  visits: OpenVisit[];
  today: string;
  /** Whether a visit is ticked to close, for the rows the panel lists. */
  selected?: (visit: OpenVisit) => boolean;
}) {
  const id = useId();
  if (visits.length === 0)
    return null;
  return (
    <>
      <h2 id={id} className="pt-2 text-lg font-semibold">
        {title}
        <span className="font-normal text-muted-foreground">{` ${visits.length}`}</span>
      </h2>
      <ul aria-labelledby={id} className="flex flex-col gap-2.5">
        {visits.map((visit) => {
          const on = selected?.(visit) ?? false;
          const flags = openVisitFlags(visit);
          return (
            <li
              key={visit.encounterId}
              className={cn(
                "flex min-h-[60px] flex-col justify-center gap-1 rounded-lg border px-3.5 py-2.5",
                on ? "border-2 border-selected bg-selected-tint" : "border-border",
              )}
            >
              <span className={on ? "font-bold" : "font-semibold"}>{visit.patient.name}</span>
              <span className={cn("text-sm", on ? "text-foreground" : "text-muted-foreground")}>{openVisitLine(visit, today)}</span>
              {flags.length > 0 && (
                <span className="flex flex-wrap gap-1.5">
                  {flags.map(flag => <Badge key={flag} kind={flag === words.notFinished ? "soon" : "desk"}>{flag}</Badge>)}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}
