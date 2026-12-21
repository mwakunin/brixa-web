"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { CountDrafts, Take, TakeLine } from "@/lib/counts";

import { Foot, HowItWorks, Pressed, showFirstProblem, Work } from "@/components/desk-panel";
import { useWorking } from "@/components/facility-gate";
import { StaffChoice } from "@/components/staff-choice";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { useBusinessDate } from "@/hooks/use-business-date";
import { sentBody, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { countKey, countsKey, stockAdjustmentsKey, useAllStockItems } from "@/hooks/use-stores";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, putAnswer, waitingIn } from "@/lib/api/repeat-safe";
import { countProblem, countsControlled, countsToKeep, draftsLeft, linesFound, uncounted } from "@/lib/counts";
import { printedDate, printedSince } from "@/lib/dates";
import { unitName, witnessRefused } from "@/lib/pharmacy";
import { grouped, unitsCounted } from "@/lib/stores";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

import { AddBatch, addBatchAction } from "./add-batch";

const words = en.counts;

interface Keeping { counts: { batchId: string; quantity: number }[] }
interface Finishing { witnessId?: string }

/**
 * A count's sheet, blind: each batch, and how many were counted. What is
 * typed is kept as each box is left, several at once when one save is still
 * under way, and others may count with it. Finishing it sends the
 * differences to Approvals.
 */
export function CountSheet({ take, counting }: { take: Take; counting: boolean }) {
  const queryClient = useQueryClient();
  const { facility } = useWorking();
  const today = useBusinessDate();
  const items = useAllStockItems();
  const head = useRef<HTMLHeadingElement>(null);
  const work = useRef<HTMLDivElement>(null);
  const table = useRef<HTMLTableElement>(null);
  const witnessField = useRef<HTMLSelectElement>(null);
  const params = { path: { id: take.id } };

  const keep = useRepeatSafe<Keeping, Take>(`count:${take.id}`, async ({ key, body }, signal) => {
    try {
      const kept = await unwrap(api.PUT("/stock-takes/{id}/counts", { params, body, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
      await putAnswer<Take>(queryClient, key, countKey(take.id), kept);
      return kept;
    }
    catch (error) {
      // Finished or cancelled by someone else meanwhile: the sheet read again shows it.
      void queryClient.invalidateQueries({ queryKey: countKey(take.id) });
      throw error;
    }
  });
  const finish = useRepeatSafe<Finishing, Take>(`finish-count:${take.id}`, async ({ key, body }, signal) => {
    try {
      const finished = await unwrap(api.POST("/stock-takes/{id}/submit", { params, body, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
      await putAnswer<Take>(queryClient, key, countKey(take.id), finished);
      return finished;
    }
    finally {
      void queryClient.invalidateQueries({ queryKey: countKey(take.id) });
      void queryClient.invalidateQueries({ queryKey: countsKey(take.storeId) });
      void queryClient.invalidateQueries({ queryKey: stockAdjustmentsKey(take.storeId) });
    }
  });

  // What was typed and is not kept yet. A press reads the latest, whatever was rendered when it began.
  const [drafts, setDrafts] = useState<CountDrafts>(() => Object.fromEntries((sentBody<Keeping>(`count:${take.id}`)?.counts ?? []).map(one => [one.batchId, String(one.quantity)])));
  const latest = useRef(drafts);
  const left = useRef(new Set(Object.keys(drafts)));
  const running = useRef<Promise<boolean> | null>(null);
  const [typed, setTyped] = useState("");
  // The lines still to count when that was pressed, kept as they are counted so none moves under the keyboard.
  const [only, setOnly] = useState<ReadonlySet<string> | null>(null);
  const [asked, setAsked] = useState(false);
  // Counts the presses that found something to put right, to bring it into view each time.
  const [pointed, setPointed] = useState(0);
  const [adding, setAdding] = useState(() => sentBody(addBatchAction(take.id)) !== null);
  // Finish was pressed with a batch still being added: the count would go without it.
  const [addFirst, setAddFirst] = useState(false);
  // Finishing waits for the last boxes to be kept: nothing typed or chosen meanwhile would go with it.
  const [keepingLast, setKeepingLast] = useState(false);
  const [cancelling, setCancelling] = useState(() => sentBody(`cancel-count:${take.id}`) !== null);
  const [witness, setWitness] = useState(() => sentBody<Finishing>(`finish-count:${take.id}`)?.witnessId ?? "");
  const [witnessAsked, setWitnessAsked] = useState(false);
  const [witnessMissing, setWitnessMissing] = useState(false);

  const keeping = waitingIn(keep.state);
  const finishing = waitingIn(finish.state);
  const remaining = uncounted(take.lines);
  const shown = linesFound(only ? take.lines.filter(line => only.has(line.batchId)) : take.lines, typed);
  const controlled = countsControlled(take.lines, items.data ?? []) || witnessAsked || finishing?.body.witnessId !== undefined;
  const finishes = !controlled || facility.roles.includes("pharmacist");

  useEffect(() => head.current?.focus(), []);
  useEffect(() => {
    if (pointed > 0)
      showFirstProblem(work.current);
  }, [pointed]);

  function changeDrafts(next: CountDrafts) {
    latest.current = next;
    setDrafts(next);
  }

  /** The sheet as last read, by this press or since: never the one rendered when a press began. */
  const linesNow = () => queryClient.getQueryData<Take>(countKey(take.id))?.lines ?? take.lines;

  /** Keeps every count typed and left, one save at a time, until none is left. Whether all were kept. */
  function save(): Promise<boolean> {
    running.current ??= keepAll().finally(() => {
      running.current = null;
    });
    return running.current;
  }

  async function keepAll(): Promise<boolean> {
    let waiting = keeping;
    for (;;) {
      const counts = countsToKeep(latest.current, left.current, linesNow());
      if (counts.length === 0 && !waiting)
        return true;
      const sent = waiting?.body.counts ?? counts;
      waiting = null;
      const answer = await keep.press({ counts: sent });
      if (answer.kind !== "done")
        return false;
      // Another box may be half typed: only what was sent is forgotten.
      const ids = new Set(sent.map(one => one.batchId));
      ids.forEach(batchId => left.current.delete(batchId));
      changeDrafts(Object.fromEntries(Object.entries(latest.current).filter(([batchId]) => !ids.has(batchId))));
    }
  }

  function leave(batchId: string) {
    if (latest.current[batchId] === undefined)
      return;
    left.current.add(batchId);
    // Emptied, or typed again as it was kept: the box shows what is kept.
    const { [batchId]: mine, ...others } = latest.current;
    changeDrafts({ ...others, ...draftsLeft({ [batchId]: mine }, linesNow()) });
    void save();
  }

  /** On to the next box, as counting goes down the shelf; from the last, out of it. */
  function next(input: HTMLInputElement) {
    const boxes = [...table.current?.querySelectorAll<HTMLInputElement>("input") ?? []];
    const after = boxes[boxes.indexOf(input) + 1];
    if (after)
      after.focus();
    else
      input.blur();
  }

  function openAdding() {
    setAdding(true);
    setAddFirst(false);
  }

  async function pressFinish() {
    if (finishing) {
      void finish.press(finishing.body);
      return;
    }
    setAsked(false);
    setAddFirst(adding);
    if (adding)
      return;
    if (Object.values(latest.current).some(one => countProblem(one))) {
      setTyped("");
      setOnly(null);
      setPointed(count => count + 1);
      return;
    }
    Object.keys(latest.current).forEach(batchId => left.current.add(batchId));
    setKeepingLast(true);
    const kept = await save();
    flushSync(() => setKeepingLast(false));
    if (!kept)
      return;
    const toCount = uncounted(linesNow());
    if (toCount.length > 0) {
      setTyped("");
      setOnly(new Set(toCount.map(line => line.batchId)));
      setAsked(true);
      setPointed(count => count + 1);
      return;
    }
    if (controlled && witness === "") {
      setWitnessMissing(true);
      witnessField.current?.focus();
      return;
    }
    const answer = await finish.press(controlled ? { witnessId: witness } : {});
    if (answer.kind === "refused" && witnessRefused(answer.error))
      setWitnessAsked(true);
  }

  return (
    <section aria-label={words.theCount} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-secondary px-6 py-3.5">
        <h1 ref={head} tabIndex={-1} className="text-name font-bold">{take.number}</h1>
        <span className="text-lg text-secondary-foreground">{[words.scope[take.scope], words.openedAt(printedSince(new Date(take.openedAt), today))].join(" · ")}</span>
      </div>
      <Work workRef={work}>
        {take.lines.length > 0 && (
          <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
            <TextField className="min-w-[240px] flex-1" label={words.find} type="search" value={typed} onChange={event => setTyped(event.target.value)} />
            <div role="group" aria-label={words.show} className="flex flex-wrap gap-2">
              <Pressed pressed={only === null} onClick={() => setOnly(null)}>{words.allLines}</Pressed>
              <Pressed pressed={only !== null} onClick={() => setOnly(new Set(remaining.map(line => line.batchId)))}>{words.leftLines(remaining.length)}</Pressed>
            </div>
          </div>
        )}
        {take.lines.length === 0
          ? <p className="text-secondary-foreground">{words.noLines}</p>
          : shown.length === 0
            ? <p className="text-secondary-foreground">{words.noneFound}</p>
            : (
                <div className="overflow-x-auto">
                  <table ref={table} className="w-full border-collapse">
                    <caption className="sr-only">{words.theCount}</caption>
                    <thead>
                      <tr className="border-b border-border text-sm text-muted-foreground">
                        <th scope="col" className="py-2 pr-3 text-left font-semibold">{words.itemAndBatch}</th>
                        <th scope="col" className="hidden py-2 pr-3 text-left font-semibold xl:table-cell">{words.expires}</th>
                        <th scope="col" className="w-[130px] py-2 text-left xl:w-[190px] font-semibold">{words.youCounted}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shown.map(line => (
                        <Line
                          key={line.batchId}
                          line={line}
                          counting={counting}
                          typed={drafts[line.batchId]}
                          held={finishing !== null || keepingLast || (keeping?.body.counts.some(one => one.batchId === line.batchId) ?? false)}
                          missing={asked && line.counted === null}
                          onType={value => changeDrafts({ ...latest.current, [line.batchId]: value })}
                          onEnter={() => void left.current.delete(line.batchId)}
                          onLeave={() => leave(line.batchId)}
                          onNext={next}
                        />
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
        {counting && !finishing && (adding
          ? <AddBatch take={take} onClose={() => setAdding(false)} />
          : <Button variant="quiet" className="self-start" disabled={keepingLast} onClick={openAdding}>{words.addBatch}</Button>)}
        <p className="text-secondary-foreground">{[words.left(remaining.length), counting && words.savedAsYouGo].filter(Boolean).join(" ")}</p>
        <HowItWorks lines={words.how} />
      </Work>
      {counting && (cancelling
        ? <CancelCount take={take} onKeep={() => setCancelling(false)} />
        : (
            <Foot>
              {(keep.state.kind === "no_answer" || keep.state.kind === "refused") && (
                <>
                  <WriteProblem state={keep.state} title={words.notSaved} />
                  <Button variant="quiet" className="self-start" onClick={() => void save()}>{words.tryAgain}</Button>
                </>
              )}
              <WriteProblem state={finish.state} />
              {addFirst && adding && <p role="alert" className="font-semibold text-problem-foreground">{words.addFirst}</p>}
              {asked && remaining.length > 0 && <p role="alert" className="font-semibold text-problem-foreground">{words.finishLeft(remaining.length)}</p>}
              {finishes && controlled && (
                <StaffChoice
                  label={words.witness}
                  hint={words.witnessHint}
                  value={finishing?.body.witnessId ?? witness}
                  disabled={finishing !== null || keepingLast}
                  problem={witnessMissing ? words.witnessMissing : undefined}
                  selectRef={witnessField}
                  onChange={(chosen) => {
                    setWitness(chosen);
                    setWitnessMissing(false);
                  }}
                />
              )}
              {!finishes && <p className="font-semibold">{words.pharmacistFinishes}</p>}
              <div className="flex flex-wrap gap-3">
                {finishes && (
                  <Button className="flex-[1_1_300px]" disabled={finish.state.kind === "sending" || keepingLast} onClick={() => void pressFinish()}>
                    {finish.state.kind === "sending" || keepingLast ? words.finishing : finish.state.kind === "no_answer" ? words.tryAgain : words.finish}
                  </Button>
                )}
                {!finishing && <Button variant="second" className="flex-[0_1_260px]" disabled={keepingLast} onClick={() => setCancelling(true)}>{words.cancel}</Button>}
              </div>
              <p className="flex flex-wrap gap-x-3 text-sm text-muted-foreground">
                <span>{words.finishHelp}</span>
                <span role="status">{keep.state.kind === "sending" ? words.saving : ""}</span>
              </p>
            </Foot>
          ))}
    </section>
  );
}

/** One batch, and how many were counted: a box to type in, or for whoever only reads, what it says. */
function Line({ line, counting, typed, held, missing, onType, onEnter, onLeave, onNext }: {
  line: TakeLine;
  counting: boolean;
  /** What is typed and not kept yet. */
  typed: string | undefined;
  held: boolean;
  /** Not counted when the count was to be finished. */
  missing: boolean;
  onType: (typed: string) => void;
  onEnter: () => void;
  onLeave: () => void;
  onNext: (input: HTMLInputElement) => void;
}) {
  const [here, setHere] = useState(false);
  const wrong = !here && countProblem(typed);
  const problemId = `count-${line.batchId}-problem`;
  const kept = line.counted === null ? "" : grouped(line.counted);
  return (
    <tr className="border-b border-secondary align-middle">
      <td className="py-2.5 pr-3">
        <span className="font-semibold">{line.name}</span>
        {/* On a tablet the expiry goes under the name, so the box to type in is never cut off. */}
        <span className="block text-sm text-muted-foreground xl:hidden">{words.add.batchLine(words.batch(line.batchNumber), line.expiresOn && printedDate(line.expiresOn))}</span>
        <span className="hidden text-sm text-muted-foreground xl:block">{words.batch(line.batchNumber)}</span>
      </td>
      <td className="hidden py-2.5 pr-3 xl:table-cell">{line.expiresOn === null ? en.stock.noExpiry : printedDate(line.expiresOn)}</td>
      <td className="py-2">
        {counting
          ? (
              <>
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <input
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    aria-label={words.countedOf(line.name, line.batchNumber)}
                    aria-invalid={wrong || missing ? true : undefined}
                    aria-describedby={wrong || missing ? problemId : undefined}
                    readOnly={held}
                    value={typed ?? kept}
                    onFocus={() => {
                      setHere(true);
                      onEnter();
                    }}
                    onBlur={() => {
                      setHere(false);
                      onLeave();
                    }}
                    onChange={event => onType(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        onNext(event.currentTarget);
                      }
                    }}
                    className={cn("h-11 w-[110px] rounded-lg border border-input bg-card px-3 text-base text-foreground read-only:bg-muted", (wrong || missing) && "border-2 border-problem-foreground")}
                  />
                  <span className="text-sm text-muted-foreground">{unitName(line.baseUnit, 2)}</span>
                </span>
                {(wrong || missing) && <span id={problemId} data-problem className="block pt-1 text-sm font-semibold text-problem-foreground">{words.countProblem}</span>}
              </>
            )
          : line.counted === null ? words.notCounted : unitsCounted(line.counted, line.baseUnit)}
      </td>
    </tr>
  );
}

interface Cancelling { reason: string }

/** A count stopped before it is finished, with why: nothing it counted changes the stock. */
function CancelCount({ take, onKeep }: { take: Take; onKeep: () => void }) {
  const queryClient = useQueryClient();
  const action = `cancel-count:${take.id}`;
  const [typed, setTyped] = useState(() => sentBody<Cancelling>(action)?.reason ?? "");
  const [problem, setProblem] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const cancel = useRepeatSafe<Cancelling, Take>(action, async ({ key, body }, signal) => {
    try {
      const cancelled = await unwrap(api.POST("/stock-takes/{id}/cancel", { params: { path: { id: take.id } }, body, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
      await putAnswer<Take>(queryClient, key, countKey(take.id), cancelled);
      return cancelled;
    }
    finally {
      void queryClient.invalidateQueries({ queryKey: countKey(take.id) });
      void queryClient.invalidateQueries({ queryKey: countsKey(take.storeId) });
    }
  });
  const { state } = cancel;
  const waiting = waitingIn(state);

  useEffect(() => field.current?.focus(), []);

  function press() {
    if (waiting) {
      void cancel.press(waiting.body);
      return;
    }
    const reason = typed.trim();
    setProblem(reason.length < 3);
    if (reason.length < 3) {
      field.current?.focus();
      return;
    }
    void cancel.press({ reason });
  }

  return (
    <Foot>
      <h2 className="text-lg font-semibold">{words.cancelTitle}</h2>
      <TextField
        ref={field}
        label={words.cancelWhy}
        hint={words.cancelWhyHint}
        problem={problem ? words.cancelWhyProblem : undefined}
        maxLength={200}
        value={waiting?.body.reason ?? typed}
        disabled={waiting !== null}
        onChange={(event) => {
          setTyped(event.target.value);
          setProblem(false);
        }}
      />
      <WriteProblem state={state} />
      <div className="flex flex-wrap gap-3">
        <Button className="flex-[1_1_280px]" disabled={state.kind === "sending"} onClick={press}>
          {state.kind === "sending" ? words.cancelling : state.kind === "no_answer" ? words.tryAgain : words.cancelDo}
        </Button>
        {!waiting && <Button variant="second" className="flex-[0_1_200px]" onClick={onKeep}>{words.keep}</Button>}
      </div>
    </Foot>
  );
}
