"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import type { StockAdjustment } from "@/lib/counts";
import type { StockItem, Store } from "@/lib/stores";
import type { AskBody, ExpiredLine, LineDraft, LineProblem, WriteOffDraft, WriteOffKind, WriteOffProblems } from "@/lib/write-offs";

import { Foot, HowItWorks, Pressed, showFirstProblem, Work } from "@/components/desk-panel";
import { useWorking } from "@/components/facility-gate";
import { StaffChoice } from "@/components/staff-choice";
import { TextField } from "@/components/text-field";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { useRepeatSafe } from "@/hooks/use-repeat-safe";
import { stockAdjustmentsKey, stockItemsKey, stockKey, useControlledItems, useItemBatches, useStock, useStockAdjustments, useStockItems } from "@/hooks/use-stores";
import { api } from "@/lib/api/client";
import { failureText, unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, putAnswer, waitingIn } from "@/lib/api/repeat-safe";
import { printedDate } from "@/lib/dates";
import { unitName, witnessRefused } from "@/lib/pharmacy";
import { storeSaid, unitsCounted } from "@/lib/stores";
import { cn } from "@/lib/utils";
import { askedOff, emptyLine, expiredLines, KINDS, leftOut, needsWitness, refusedLine, wayOf, writeOffChecked } from "@/lib/write-offs";
import { en } from "@/strings/en";

const words = en.writeOffs;

/** The one request a tab asks for at a time. */
export const ASK = "ask-write-off";

/** A request as sent, with the form it was sent from, to show again while it waits, and its lines' keys in order. */
export interface Asking { draft: WriteOffDraft; body: AskBody; keys: string[] }

const NO_PROBLEMS: WriteOffProblems = { lines: {} };

/** A new request: what happened, the batches and how many of each, and one button that asks for it. */
export function WriteOffForm({ store, draft, setDraft, onAsked }: {
  store: Store;
  draft: WriteOffDraft;
  setDraft: (change: (draft: WriteOffDraft) => WriteOffDraft) => void;
  onAsked: (made: StockAdjustment) => void;
}) {
  const queryClient = useQueryClient();
  const { facility } = useWorking();
  const stock = useStock(store.id);
  const adjustments = useStockAdjustments(store.id);
  const controlled = useControlledItems();
  const work = useRef<HTMLDivElement>(null);
  const [problems, setProblems] = useState<WriteOffProblems>(NO_PROBLEMS);
  // Counts the presses that found something to put right, to bring it into view each time.
  const [pointed, setPointed] = useState(0);
  const ask = useRepeatSafe<Asking, StockAdjustment>(ASK, async ({ key, body }, signal) => {
    const listKey = stockAdjustmentsKey(store.id);
    try {
      const made = await unwrap(api.POST("/stock-adjustments", { body: body.body, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
      // One listed already was read since it was made, and may be decided by now: it stays as read.
      await putAnswer<StockAdjustment[]>(queryClient, key, listKey, list => list && (list.some(one => one.id === made.id) ? list : [made, ...list]));
      return made;
    }
    catch (error) {
      // A drug made controlled since the items were read: read again, the form asks who saw it.
      if (witnessRefused(error))
        void queryClient.invalidateQueries({ queryKey: stockItemsKey });
      // Refused for what the shelf holds, perhaps: what it says may be old.
      void queryClient.invalidateQueries({ queryKey: stockKey(store.id) });
      throw error;
    }
    finally {
      void queryClient.invalidateQueries({ queryKey: listKey });
    }
  });
  const { state } = ask;
  const waiting = waitingIn(state);
  const held = waiting !== null;
  const shown = waiting?.body.draft ?? draft;
  const refused = state.kind === "refused" ? refusedLine(state.error, state.action.body.keys) : null;
  const way = wayOf(shown.kind);

  const read = stock.data && adjustments.data && controlled.data ? { stock: stock.data, adjustments: adjustments.data, controlled: controlled.data } : null;
  const failed = stock.error ?? adjustments.error ?? controlled.error;
  const asker = { pharmacist: facility.roles.includes("pharmacist"), controlled: read?.controlled ?? new Set<string>() };
  const expired = read ? expiredLines(read.stock, askedOff(read.adjustments), shown.expired, asker) : [];
  const witnessed = waiting ? waiting.body.body.witnessId !== undefined : needsWitness(shown, expired, asker.controlled);
  const batches = shown.kind === "expired" ? expired.filter(line => !leftOut(line)).length : shown.lines.length;
  // While one waits for its answer, its Try again stays, whatever is on the shelf by now.
  const nothingToAsk = !held && shown.kind === "expired" && expired.length === 0;

  // Asked for, here or while the desk showed something else: the desk shows it.
  useEffect(() => {
    if (state.kind === "done")
      onAsked(state.result);
  }, [state, onAsked]);

  useEffect(() => {
    if (pointed > 0)
      showFirstProblem(work.current);
  }, [pointed]);

  function choose(kind: WriteOffKind) {
    // What comes off the shelf is on it: a batch with none left, chosen to put some back, is chosen again.
    const onShelf = new Set(stock.data?.flatMap(item => item.batches.filter(batch => batch.onHand > 0).map(batch => batch.batchId)));
    setDraft(known => ({
      ...known,
      kind,
      lines: wayOf(kind) === "off" ? known.lines.map(line => (onShelf.has(line.batchId) ? line : { ...line, batchId: "" })) : known.lines,
    }));
    setProblems(NO_PROBLEMS);
  }

  function clearLine(key: string) {
    setProblems(known => ({ ...known, nothing: undefined, lines: Object.fromEntries(Object.entries(known.lines).filter(([one]) => one !== key)) }));
  }

  function changeLine(key: string, fields: Partial<LineDraft>) {
    setDraft(known => ({ ...known, lines: known.lines.map(line => (line.key === key ? { ...line, ...fields } : line)) }));
    clearLine(key);
  }

  function press() {
    if (waiting) {
      void ask.press(waiting.body);
      return;
    }
    const checked = writeOffChecked(draft, expired, store.id, asker, witnessed);
    if ("problems" in checked) {
      setProblems(checked.problems);
      setPointed(count => count + 1);
      return;
    }
    setProblems(NO_PROBLEMS);
    // What was offered and never typed is kept as it was sent, while it waits.
    void ask.press({ draft: { ...draft, expired: Object.fromEntries(expired.map(line => [line.batch.batchId, line.quantity])) }, ...checked });
  }

  return (
    <section aria-label={words.theRequest} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-secondary px-6 py-3.5">
        <h1 className="text-name font-bold">{words.title(storeSaid(store))}</h1>
      </div>
      <Work workRef={work}>
        <fieldset disabled={held} className="min-w-0">
          <legend className="pb-2.5 text-lg font-semibold">{words.whatHappened}</legend>
          <div className="flex flex-wrap gap-2">
            {KINDS.map(kind => <Pressed key={kind} pressed={shown.kind === kind} disabled={held} onClick={() => choose(kind)}>{words.kinds[kind]}</Pressed>)}
          </div>
        </fieldset>
        {!read && failed === null && <p role="status" className="text-muted-foreground">{en.stock.checking}</p>}
        {failed !== null && (
          <Alert variant="problem">
            <AlertDescription>{en.stock.readFailed(failureText(failed))}</AlertDescription>
            <Button
              variant="link"
              className="self-start"
              onClick={() => {
                void stock.refetch();
                void adjustments.refetch();
                void controlled.refetch();
              }}
            >
              {en.errors.tryAgain}
            </Button>
          </Alert>
        )}
        {read && (shown.kind === "expired"
          ? (
              <ExpiredBatches
                lines={expired}
                held={held}
                problems={problems}
                refused={refused}
                onType={(batchId, typed) => {
                  setDraft(known => ({ ...known, expired: { ...known.expired, [batchId]: typed } }));
                  clearLine(batchId);
                }}
              />
            )
          : (
              <>
                {shown.lines.map((line, index) => (
                  <LineFields
                    key={line.key}
                    n={index + 1}
                    line={line}
                    way={way}
                    stock={read.stock}
                    elsewhere={shown.lines.filter(one => one.key !== line.key).map(one => one.batchId)}
                    held={held}
                    problem={problems.lines[line.key] ?? null}
                    refusal={refused?.key === line.key ? refused.text : null}
                    onChange={fields => changeLine(line.key, fields)}
                    onRemove={shown.lines.length > 1 ? () => setDraft(known => ({ ...known, lines: known.lines.filter(one => one.key !== line.key) })) : null}
                  />
                ))}
                <Button variant="quiet" className="self-start" disabled={held} onClick={() => setDraft(known => ({ ...known, lines: [...known.lines, emptyLine()] }))}>
                  {words.addLine}
                </Button>
              </>
            ))}
        {!nothingToAsk && (
          <>
            {witnessed && (
              <StaffChoice
                label={words.witness}
                hint={words.witnessHint}
                value={shown.witness}
                disabled={held}
                problem={problems.witness && words.witnessMissing}
                onChange={(witness) => {
                  setDraft(known => ({ ...known, witness }));
                  setProblems(known => ({ ...known, witness: undefined }));
                }}
              />
            )}
            <TextField
              label={words.note}
              hint={words.noteHint}
              value={shown.note}
              maxLength={200}
              disabled={held}
              problem={problems.note && (problems.note === "say" ? words.noteSay : words.noteShort)}
              onChange={(event) => {
                setDraft(known => ({ ...known, note: event.target.value }));
                setProblems(known => ({ ...known, note: undefined }));
              }}
            />
          </>
        )}
        <HowItWorks lines={words.how} />
      </Work>
      {read && !nothingToAsk && (
        <Foot>
          {refused
            ? (
                <Alert variant="problem">
                  <AlertTitle>{en.writes.notDone}</AlertTitle>
                  <AlertDescription>{refused.text}</AlertDescription>
                </Alert>
              )
            : <WriteProblem state={state} />}
          <div className="flex flex-wrap gap-3">
            <Button className="flex-[1_1_300px]" disabled={state.kind === "sending"} onClick={press}>
              {state.kind === "sending" ? words.asking : state.kind === "no_answer" ? words.tryAgain : words.ask[way](batches)}
            </Button>
          </div>
          <p className="text-sm text-muted-foreground">{words.whoDecides}</p>
        </Foot>
      )}
    </section>
  );
}

/** What has expired and is still on the shelf, each batch with how many to take off: all of it, until typed. */
function ExpiredBatches({ lines, held, problems, refused, onType }: {
  lines: ExpiredLine[];
  held: boolean;
  problems: WriteOffProblems;
  refused: { key: string; text: string } | null;
  onType: (batchId: string, typed: string) => void;
}) {
  const id = useId();
  if (lines.length === 0)
    return <p className="text-secondary-foreground">{words.noneExpired}</p>;
  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse">
          <caption className="sr-only">{words.expiredBatches}</caption>
          <thead>
            <tr className="border-b border-border text-sm text-muted-foreground">
              <th scope="col" className="py-2 pr-3 text-left font-semibold">{words.batch}</th>
              <th scope="col" className="hidden py-2 pr-3 text-left font-semibold xl:table-cell">{words.expiredOn}</th>
              <th scope="col" className="py-2 pr-6 text-right font-semibold">{words.onShelf}</th>
              <th scope="col" className="py-2 text-left font-semibold">{words.takeOff}</th>
            </tr>
          </thead>
          <tbody>
            {lines.map(({ item, batch, asked, quantity, barred }) => {
              const wrong = problems.lines[batch.batchId] ? words.quantityProblem : refused?.key === batch.batchId ? refused.text : null;
              const noteId = `${id}-${batch.batchId}`;
              const expiry = batch.expiresOn === null ? en.stock.noExpiry : printedDate(batch.expiresOn);
              return (
                <tr key={batch.batchId} className="border-b border-secondary align-middle">
                  <td className="py-2.5 pr-3">
                    <span className="font-semibold">{item.name}</span>
                    {/* On a tablet the expiry goes under the name, so the box to type in is never cut off. */}
                    <span className="block text-sm text-muted-foreground xl:hidden">{en.counts.add.batchLine(en.counts.batch(batch.batchNumber), expiry)}</span>
                    <span className="hidden text-sm text-muted-foreground xl:block">{en.counts.batch(batch.batchNumber)}</span>
                  </td>
                  <td className="hidden py-2.5 pr-3 xl:table-cell">{expiry}</td>
                  <td className="py-2.5 pr-6 text-right">
                    {unitsCounted(batch.onHand, item.baseUnit)}
                    {asked > 0 && <span className="block text-sm text-muted-foreground">{words.asked(unitsCounted(asked, item.baseUnit))}</span>}
                  </td>
                  <td className="py-2">
                    {barred
                      ? <span className="text-sm text-secondary-foreground">{words.barred}</span>
                      : (
                          <>
                            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                              <input
                                type="text"
                                inputMode="numeric"
                                autoComplete="off"
                                aria-label={words.takeOffOf(item.name, batch.batchNumber)}
                                aria-invalid={wrong !== null || problems.nothing ? true : undefined}
                                aria-describedby={[wrong !== null && noteId, problems.nothing && `${id}-nothing`].filter(Boolean).join(" ") || undefined}
                                disabled={held}
                                value={quantity}
                                onChange={event => onType(batch.batchId, event.target.value)}
                                className={cn("h-11 w-[110px] rounded-lg border border-input bg-card px-3 text-base text-foreground disabled:bg-muted", wrong !== null && "border-2 border-problem-foreground")}
                              />
                              <span className="text-sm text-muted-foreground">{unitName(item.baseUnit, 2)}</span>
                            </span>
                            {wrong !== null && <span id={noteId} data-problem className="block pt-1 text-sm font-semibold text-problem-foreground">{wrong}</span>}
                          </>
                        )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {problems.nothing
        ? <p id={`${id}-nothing`} data-problem className="text-sm font-semibold text-problem-foreground">{words.nothingProblem}</p>
        : <p className="text-sm text-muted-foreground">{words.leaveOut}</p>}
    </div>
  );
}

/** One batch of a request: the item, which batch of it, and how many, off the shelf or back onto it. */
function LineFields({ n, line, way, stock, elsewhere, held, problem, refusal, onChange, onRemove }: {
  n: number;
  line: LineDraft;
  way: "off" | "on" | "either";
  stock: StockItem[];
  /** The batches on the other lines: each is named once. */
  elsewhere: string[];
  held: boolean;
  problem: LineProblem | null;
  /** The API's refusal of this line, as sent. */
  refusal: string | null;
  onChange: (fields: Partial<LineDraft>) => void;
  onRemove: (() => void) | null;
}) {
  const id = useId();
  const items = useStockItems();
  // What comes off the shelf is on it; what goes back may be of a batch with none left, which the stock does not list.
  const received = useItemBatches(way === "off" ? "" : line.stockItemId);
  const shelf = (stockItemId: string) => stock.find(one => one.stockItemId === stockItemId)?.batches.filter(batch => batch.onHand > 0) ?? [];
  const free = <Batch extends { batchId: string }>(batches: Batch[]) => batches.filter(batch => !elsewhere.includes(batch.batchId));
  const choices = way === "off"
    ? stock.filter(one => shelf(one.stockItemId).length > 0).map(one => ({ id: one.stockItemId, name: one.name, code: one.code, baseUnit: one.baseUnit })).sort((a, b) => a.name.localeCompare(b.name))
    : items.data;
  const item = choices?.find(one => one.id === line.stockItemId);
  const reading = way !== "off" && item !== undefined && received.isPending;
  const batches = free(way === "off" ? shelf(line.stockItemId) : (received.data ?? []));
  const field = "h-12 min-w-0 rounded-lg border border-input bg-card px-3 text-base text-foreground disabled:bg-muted";
  const failed = way === "off" ? null : (items.error ?? received.error);

  function heldOf(batchId: string): string {
    const batch = shelf(line.stockItemId).find(one => one.batchId === batchId);
    return batch && item ? words.held(unitsCounted(batch.onHand, item.baseUnit)) : words.noneHeld;
  }

  function chooseItem(stockItemId: string) {
    const only = way === "off" ? free(shelf(stockItemId)) : [];
    onChange({ stockItemId, batchId: only.length === 1 ? only[0].batchId : "" });
  }

  return (
    <fieldset className={cn("flex min-w-0 flex-col gap-3 rounded-lg border px-4 pt-1 pb-4", refusal ? "border-2 border-problem-foreground" : "border-border")}>
      <legend className="px-1 font-semibold">{words.line(n)}</legend>
      <div className="flex min-w-0 flex-col gap-1.5">
        <label htmlFor={`${id}-item`} className="font-semibold">{words.item}</label>
        <select
          id={`${id}-item`}
          value={item ? line.stockItemId : ""}
          disabled={held || !choices}
          aria-invalid={problem === "item" || problem === "barred" ? true : undefined}
          aria-describedby={problem === "item" || problem === "barred" ? `${id}-item-problem` : undefined}
          onChange={event => chooseItem(event.target.value)}
          className={cn(field, (problem === "item" || problem === "barred") && "border-2 border-problem-foreground")}
        >
          <option value="">{choices ? words.chooseItem : words.itemsReading}</option>
          {choices?.map(one => <option key={one.id} value={one.id}>{`${one.name} (${one.code})`}</option>)}
        </select>
        {(problem === "item" || problem === "barred") && <p id={`${id}-item-problem`} data-problem className="text-sm font-semibold text-problem-foreground">{problem === "item" ? words.itemProblem : words.barred}</p>}
      </div>
      {item && !reading && failed === null && batches.length === 0 && <p className="text-secondary-foreground">{words.noBatches}</p>}
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
        <div className="flex min-w-[260px] flex-1 flex-col gap-1.5">
          <label htmlFor={`${id}-batch`} className="font-semibold">{words.batch}</label>
          <select
            id={`${id}-batch`}
            value={batches.some(batch => batch.batchId === line.batchId) ? line.batchId : ""}
            disabled={held || batches.length === 0}
            aria-invalid={problem === "batch" ? true : undefined}
            aria-describedby={problem === "batch" ? `${id}-batch-problem` : undefined}
            onChange={event => onChange({ batchId: event.target.value })}
            className={cn(field, problem === "batch" && "border-2 border-problem-foreground")}
          >
            <option value="">{reading ? words.batchesReading : words.chooseBatch}</option>
            {batches.map(batch => (
              <option key={batch.batchId} value={batch.batchId}>
                {words.batchLine(en.counts.batch(batch.batchNumber), batch.expiresOn === null ? null : printedDate(batch.expiresOn), heldOf(batch.batchId))}
              </option>
            ))}
          </select>
          {problem === "batch" && <p id={`${id}-batch-problem`} data-problem className="text-sm font-semibold text-problem-foreground">{words.batchProblem}</p>}
        </div>
        {way === "either" && (
          <div className="flex w-[220px] flex-col gap-1.5">
            <label htmlFor={`${id}-way`} className="font-semibold">{words.way}</label>
            <select id={`${id}-way`} value={line.onto ? "on" : "off"} disabled={held} onChange={event => onChange({ onto: event.target.value === "on" })} className={field}>
              <option value="off">{words.off}</option>
              <option value="on">{words.on}</option>
            </select>
          </div>
        )}
        <TextField
          className="w-[180px]"
          label={words.howMany(item ? unitName(item.baseUnit, 2) : en.deliveries.units)}
          inputMode="numeric"
          autoComplete="off"
          value={line.quantity}
          disabled={held}
          problem={problem === "quantity" ? words.lineQuantityProblem : undefined}
          onChange={event => onChange({ quantity: event.target.value })}
        />
      </div>
      {failed !== null && (
        <p className="flex flex-wrap items-center gap-x-3 text-sm text-problem-foreground">
          {items.error ? words.itemsFailed(failureText(failed)) : words.batchesFailed(failureText(failed))}
          <Button variant="link" onClick={() => void (items.error ? items.refetch() : received.refetch())}>{en.errors.tryAgain}</Button>
        </p>
      )}
      {refusal && <p data-problem id={`${id}-refused`} className="font-semibold text-problem-foreground">{refusal}</p>}
      {onRemove && !held && <Button variant="link" className="self-start" onClick={onRemove}>{words.removeLine(n)}</Button>}
    </fieldset>
  );
}
