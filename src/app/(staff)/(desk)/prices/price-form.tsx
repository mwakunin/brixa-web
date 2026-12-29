"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import type { AskedPrice, PriceChange, PricedItem, PricesBody, PricesDraft, PricesProblems } from "@/lib/prices";

import { useWorking } from "@/components/facility-gate";
import { Foot, HowItWorks, showFirstProblem, Work } from "@/components/desk-panel";
import { ReasonChoice } from "@/components/reason-choice";
import { TextField } from "@/components/text-field";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { useBusinessDate } from "@/hooks/use-business-date";
import { priceChangesKey } from "@/hooks/use-prices";
import { useAwaitedAmong, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { failureText, unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, putAnswer, waitingIn } from "@/lib/api/repeat-safe";
import { mayLoadSheets } from "@/lib/load-sheets";
import { formatKes } from "@/lib/money";
import { askedPrices, EMPTY_NEW_MEDICINE, fromDay, pricesChecked, REASON_NOTE_MAX, REASONS } from "@/lib/prices";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

import { ADD_ITEM, NewItemForm } from "./new-item-form";
import { ADD_MEDICINE, NewMedicineForm } from "./new-medicine-form";
import { PrintedName } from "./printed-name";

const words = en.prices;

const ADDING = [ADD_ITEM, ADD_MEDICINE];

/** The one request for new prices a tab asks for at a time. */
export const ASK_PRICES = "ask-prices";

/** A request as sent, with the form it was sent from, to show again while it waits. */
export interface AskingPrices { draft: PricesDraft; body: PricesBody }

const NO_PROBLEMS: PricesProblems = { lines: {} };

/**
 * New prices (board 22): each item chosen with today's price and the new
 * one, the day they start and why, and one button that asks for them.
 * Someone else approves them, under Approvals; until then every desk
 * charges today's.
 */
export function PriceForm({ draft, setDraft, items, changes, onAsked, onStartAgain }: {
  draft: PricesDraft;
  setDraft: (change: (draft: PricesDraft) => PricesDraft) => void;
  /** The price list, once read. */
  items: PricedItem[] | null;
  /** The requests, once read: to say what is asked for an item already. */
  changes: PriceChange[] | null;
  onAsked: (made: PriceChange) => void;
  onStartAgain: () => void;
}) {
  const queryClient = useQueryClient();
  const { facility } = useWorking();
  const today = useBusinessDate();
  const work = useRef<HTMLDivElement>(null);
  const [problems, setProblems] = useState<PricesProblems>(NO_PROBLEMS);
  // Counts the presses that found something to put right, to bring it into view each time.
  const [pointed, setPointed] = useState(0);
  const ask = useRepeatSafe<AskingPrices, PriceChange>(ASK_PRICES, async ({ key, body }, signal) => {
    try {
      const made = await unwrap(api.POST("/price-changes", { body: body.body, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
      // One listed already was read since it was made, and may be decided by now: it stays as read.
      await putAnswer<PriceChange[]>(queryClient, key, priceChangesKey, list => list && (list.some(one => one.id === made.id) ? list : [made, ...list]));
      return made;
    }
    finally {
      void queryClient.invalidateQueries({ queryKey: priceChangesKey });
    }
  });
  const { state } = ask;
  const waiting = waitingIn(state);
  const held = waiting !== null;
  // An item being added goes into the new prices once it is: they are not sent before. Watched as a
  // list does, so the item's Done is not kept for a form opened again.
  const adding = useAwaitedAmong(ADDING).length > 0;
  const shown = waiting?.body.draft ?? draft;
  const asked = changes ? askedPrices(changes) : new Map<string, AskedPrice[]>();
  const byId = new Map((items ?? []).map(item => [item.id, item]));

  // Asked for, here or while the desk showed something else: the desk shows it.
  useEffect(() => {
    if (state.kind === "done")
      onAsked(state.result);
  }, [state, onAsked]);

  useEffect(() => {
    if (pointed > 0)
      showFirstProblem(work.current);
  }, [pointed]);

  function press() {
    if (waiting) {
      void ask.press(waiting.body);
      return;
    }
    const checked = pricesChecked(draft, today);
    if ("problems" in checked) {
      setProblems(checked.problems);
      setPointed(count => count + 1);
      return;
    }
    setProblems(NO_PROBLEMS);
    void ask.press({ draft, body: checked.body });
  }

  function type(itemId: string, typed: string) {
    setDraft(known => ({ ...known, lines: known.lines.map(line => (line.itemId === itemId ? { ...line, typed } : line)) }));
    setProblems(known => ({ ...known, lines: Object.fromEntries(Object.entries(known.lines).filter(([one]) => one !== itemId)) }));
  }

  const count = shown.lines.length;
  const whyProblem = problems.why && { kind: problems.why === "short" ? "say" as const : problems.why, text: problems.why === "choose" ? words.whyChoose : words.whySay };

  return (
    <section aria-label={words.newPrices} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-secondary px-6 py-3.5">
        <h1 className="text-name font-bold">{words.newPrices}</h1>
        <span className="text-lg text-secondary-foreground">{words.items(count)}</span>
      </div>
      <Work workRef={work}>
        {count === 0
          ? (
              problems.nothing
                ? <p id="prices-nothing" data-problem className="font-semibold text-problem-foreground">{words.nothingProblem}</p>
                : <p className="text-secondary-foreground">{words.nothingYet}</p>
            )
          : items === null
            ? <p role="status" className="text-muted-foreground">{words.checking}</p>
            : (
                <PriceTable
                  draft={shown}
                  byId={byId}
                  asked={asked}
                  today={today}
                  held={held}
                  problems={problems}
                  onType={type}
                  onRemove={itemId => setDraft(known => ({ ...known, lines: known.lines.filter(line => line.itemId !== itemId) }))}
                />
              )}
        {shown.newMedicine && (
          <NewMedicineForm
            draft={shown.newMedicine}
            items={items}
            held={held}
            setDraft={change => setDraft(known => (known.newMedicine ? { ...known, newMedicine: change(known.newMedicine) } : known))}
            onAdded={item => setDraft(known => ({ ...known, newMedicine: null, lines: item ? withLine(known.lines, item.id) : known.lines }))}
            onLeave={() => setDraft(known => ({ ...known, newMedicine: null }))}
          />
        )}
        {shown.newItem && (
          <NewItemForm
            draft={shown.newItem}
            held={held}
            setDraft={change => setDraft(known => (known.newItem ? { ...known, newItem: change(known.newItem) } : known))}
            onAdded={item => setDraft(known => ({ ...known, newItem: null, lines: withLine(known.lines, item.id) }))}
            onLeave={() => setDraft(known => ({ ...known, newItem: null }))}
          />
        )}
        <div className="flex flex-wrap gap-3 empty:hidden">
          {/* One form at a time: opening one puts the other away, but never while what it sent waits for its answer. */}
          {/* Setting up what is kept in stock is the administrator's, as loading the item sheet is. */}
          {!shown.newMedicine && mayLoadSheets(facility.roles) && (
            <Button variant="quiet" disabled={held || adding} onClick={() => setDraft(known => ({ ...known, newItem: null, newMedicine: EMPTY_NEW_MEDICINE }))}>
              {words.newMedicine.open}
            </Button>
          )}
          {!shown.newItem && (
            <Button variant="quiet" disabled={held || adding} onClick={() => setDraft(known => ({ ...known, newMedicine: null, newItem: { name: "", code: "", kind: null, printed: "" } }))}>
              {words.newItem.open}
            </Button>
          )}
        </div>
        <TextField
          className="max-w-[460px]"
          label={words.from}
          hint={words.fromHint}
          problem={problems.from ? words.fromProblem : undefined}
          type="date"
          min={today}
          value={shown.from}
          disabled={held}
          onChange={(event) => {
            const from = event.target.value;
            setDraft(known => ({ ...known, from }));
            setProblems(known => ({ ...known, from: undefined }));
          }}
        />
        <ReasonChoice
          legend={words.why}
          options={REASONS.map(code => ({ value: code, label: words.reasons[code] }))}
          pick={shown.why}
          noteLabel={words.whyNote}
          noteMax={REASON_NOTE_MAX}
          problem={whyProblem || null}
          held={held}
          onChange={(why) => {
            setDraft(known => ({ ...known, why }));
            setProblems(known => ({ ...known, why: undefined }));
          }}
        />
        <Alert variant="caution">
          <AlertTitle>{words.someoneElse}</AlertTitle>
          <AlertDescription>{words.untilThen}</AlertDescription>
        </Alert>
        <HowItWorks lines={words.how} />
      </Work>
      <Foot>
        <WriteProblem state={state} say={failureText} />
        <div className="flex flex-wrap gap-3">
          <Button className="flex-[1_1_300px]" disabled={state.kind === "sending" || adding} onClick={press}>
            {state.kind === "sending" ? words.asking : state.kind === "no_answer" ? words.tryAgain : words.ask(count)}
          </Button>
          {/* An item being added is not dropped unanswered: it waits for its Try again. */}
          {!held && !adding && (
            <Button
              variant="second"
              className="flex-[0_1_260px]"
              onClick={() => {
                setProblems(NO_PROBLEMS);
                onStartAgain();
              }}
            >
              {words.startAgain}
            </Button>
          )}
        </div>
        <p className="text-sm text-muted-foreground">{words.whoDecides(fromDay(shown.from >= today ? shown.from : today, today))}</p>
      </Foot>
    </section>
  );
}

/** The lines with an item just added, its price still to type; one there already stays as it is. */
function withLine(lines: PricesDraft["lines"], itemId: string): PricesDraft["lines"] {
  return lines.some(line => line.itemId === itemId) ? lines : [...lines, { itemId, typed: "" }];
}

/** Each item chosen: today's price, and the new one to type, with the next price approved and what waits for approval. */
function PriceTable({ draft, byId, asked, today, held, problems, onType, onRemove }: {
  draft: PricesDraft;
  byId: Map<string, PricedItem>;
  asked: Map<string, AskedPrice[]>;
  today: string;
  held: boolean;
  problems: PricesProblems;
  onType: (itemId: string, typed: string) => void;
  onRemove: (itemId: string) => void;
}) {
  const id = useId();
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse">
        <caption className="sr-only">{words.newPrices}</caption>
        <thead>
          <tr className="border-b border-border text-sm text-muted-foreground">
            <th scope="col" className="py-2 pr-3 text-left font-semibold">{words.item}</th>
            <th scope="col" className="py-2 pr-6 text-right font-semibold">{words.now}</th>
            <th scope="col" className="py-2 pr-3 text-left font-semibold">{words.newPrice}</th>
            <th scope="col" className="py-2 text-left font-semibold"><span className="sr-only">{words.takeOffColumn}</span></th>
          </tr>
        </thead>
        <tbody>
          {draft.lines.map((line) => {
            const item = byId.get(line.itemId);
            const name = item?.name ?? words.unknownItem;
            const wrong = problems.lines[line.itemId] === true;
            const noteId = `${id}-${line.itemId}`;
            const already = asked.get(line.itemId) ?? [];
            return (
              <tr key={line.itemId} className="border-b border-secondary align-top">
                <td className="py-2.5 pr-3">
                  <span className="block font-semibold">{name}</span>
                  {item && <span className="block text-sm text-muted-foreground">{words.itemLine(words.kinds[item.category], item.code)}</span>}
                  {item?.packSize != null && <span className="block text-sm text-muted-foreground">{words.packOf(item.packSize)}</span>}
                  {item && item.nextCashPriceCents !== null && item.nextCashPriceFrom !== null && item.nextCashPriceFrom > today && (
                    <span className="block text-sm text-secondary-foreground">{words.alreadyApproved(formatKes(item.nextCashPriceCents), fromDay(item.nextCashPriceFrom, today))}</span>
                  )}
                  {already.map(one => (
                    <span key={one.changeId} className="block text-sm text-secondary-foreground">{words.alreadyWaiting(formatKes(one.cents), fromDay(one.from, today))}</span>
                  ))}
                  {item && <PrintedName item={item} held={held} />}
                </td>
                <td className="py-2.5 pr-6 pt-4 text-right sm:whitespace-nowrap">{item ? (item.cashPriceCents === null ? words.noPrice : formatKes(item.cashPriceCents)) : ""}</td>
                <td className="py-2 pr-3">
                  <span className="flex items-center gap-2">
                    <span aria-hidden="true" className="text-sm text-muted-foreground">{words.currency}</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      aria-label={words.newPriceOf(name, item?.baseUnit ?? null)}
                      aria-invalid={wrong ? true : undefined}
                      aria-describedby={wrong ? noteId : undefined}
                      disabled={held}
                      value={line.typed}
                      onChange={event => onType(line.itemId, event.target.value)}
                      className={cn("h-11 w-[130px] rounded-lg border border-input bg-card px-3 text-base text-foreground disabled:bg-muted", wrong && "border-2 border-problem-foreground")}
                    />
                    {item?.baseUnit && <span aria-hidden="true">{words.perUnit(item.baseUnit)}</span>}
                  </span>
                  {wrong && <span id={noteId} data-problem className="block pt-1 text-sm font-semibold text-problem-foreground">{words.priceProblem}</span>}
                </td>
                <td className="py-2">
                  {!held && <Button variant="link" aria-label={words.takeOffOne(name)} onClick={() => onRemove(line.itemId)}>{words.takeOff}</Button>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
