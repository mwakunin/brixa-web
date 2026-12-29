"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import type { DeliveryDraft, DeliveryProblems, ItemListed, LineDraft, ReceiveBody, Received, Store } from "@/lib/stores";

import { Foot, HowItWorks, showFirstProblem, Work } from "@/components/desk-panel";
import { StaffChoice } from "@/components/staff-choice";
import { TextField } from "@/components/text-field";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useBusinessDate } from "@/hooks/use-business-date";
import { useRepeatSafe } from "@/hooks/use-repeat-safe";
import { alertsKey, deliveriesKey, stockKey, useStockItems } from "@/hooks/use-stores";
import { api } from "@/lib/api/client";
import { failureText, unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, waitingIn } from "@/lib/api/repeat-safe";
import { unitName } from "@/lib/pharmacy";
import { costCovers, daysLeftIfSoon, deliveryChecked, emptyLine, grouped, refusedLine, storeSaid, storesRefusal } from "@/lib/stores";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

const words = en.deliveries;

/** The one delivery a tab receives at a time. */
export const RECEIVE = "receive-delivery";

/** A delivery as sent, with the form it was sent from, to show again while it waits. */
export interface Receiving { draft: DeliveryDraft; body: ReceiveBody }

const NO_PROBLEMS: DeliveryProblems = { delivery: {}, lines: {} };

/** A new delivery: who brought it and who checked it, its lines, and one button that puts them on the shelf. */
export function DeliveryForm({ store, draft, setDraft, onReceived }: {
  store: Store;
  draft: DeliveryDraft;
  setDraft: (change: (draft: DeliveryDraft) => DeliveryDraft) => void;
  onReceived: (received: Received) => void;
}) {
  const queryClient = useQueryClient();
  const today = useBusinessDate();
  const items = useStockItems();
  const work = useRef<HTMLDivElement>(null);
  const [problems, setProblems] = useState<DeliveryProblems>(NO_PROBLEMS);
  // Counts the presses that found something to put right, to bring it into view each time.
  const [pointed, setPointed] = useState(0);
  const receive = useRepeatSafe<Receiving, Received>(RECEIVE, async ({ key, body }, signal) => {
    try {
      return await unwrap(api.POST("/goods-received", { body: body.body, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
    }
    finally {
      void queryClient.invalidateQueries({ queryKey: deliveriesKey(store.id) });
      void queryClient.invalidateQueries({ queryKey: stockKey(store.id) });
      void queryClient.invalidateQueries({ queryKey: alertsKey(store.id) });
    }
  });
  const { state } = receive;
  const waiting = waitingIn(state);
  const held = waiting !== null;
  const shown = waiting?.body.draft ?? draft;
  const refused = state.kind === "refused" ? refusedLine(state.error, state.action.body.draft) : null;
  // Taken off the delivery since, the refused line has nothing left to put right.
  const refusedGone = refused !== null && !shown.lines.some(line => line.key === refused.key);

  // Received, here or while the desk showed something else: the desk shows it.
  useEffect(() => {
    if (state.kind === "done")
      onReceived(state.result);
  }, [state, onReceived]);

  useEffect(() => {
    if (pointed > 0)
      showFirstProblem(work.current);
  }, [pointed]);

  function change(fields: Partial<Omit<DeliveryDraft, "lines">>, cleared: keyof DeliveryProblems["delivery"] | null = null) {
    setDraft(known => ({ ...known, ...fields }));
    if (cleared)
      setProblems(known => ({ ...known, delivery: { ...known.delivery, [cleared]: undefined } }));
  }

  function changeLine(key: string, fields: Partial<LineDraft>, cleared: keyof DeliveryProblems["lines"][string]) {
    setDraft(known => ({ ...known, lines: known.lines.map(line => (line.key === key ? { ...line, ...fields } : line)) }));
    setProblems(known => ({ ...known, lines: { ...known.lines, [key]: { ...known.lines[key], [cleared]: undefined } } }));
  }

  function press() {
    if (waiting) {
      void receive.press(waiting.body);
      return;
    }
    const checked = deliveryChecked(draft, items.data ?? [], store.id, today);
    if ("problems" in checked) {
      setProblems(checked.problems);
      setPointed(count => count + 1);
      return;
    }
    setProblems(NO_PROBLEMS);
    void receive.press({ draft, body: checked.body });
  }

  return (
    <section aria-label={words.theDelivery} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-secondary px-6 py-3.5">
        <h1 className="text-name font-bold">{words.newDelivery}</h1>
        <span className="text-lg text-secondary-foreground">{words.into(storeSaid(store))}</span>
      </div>
      <Work workRef={work}>
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2 2xl:grid-cols-4">
          <TextField
            label={words.supplier}
            value={shown.supplier}
            maxLength={200}
            disabled={held}
            problem={problems.delivery.supplier && words.supplierProblem}
            onChange={event => change({ supplier: event.target.value }, "supplier")}
          />
          <TextField
            label={words.reference}
            value={shown.reference}
            maxLength={100}
            disabled={held}
            onChange={event => change({ reference: event.target.value })}
          />
          <TextField
            label={words.receivedOn}
            type="date"
            max={today}
            value={shown.receivedOn}
            disabled={held}
            problem={problems.delivery.receivedOn && words.receivedOnProblem}
            onChange={event => change({ receivedOn: event.target.value }, "receivedOn")}
          />
          <StaffChoice
            label={words.checkedBy}
            hint={words.checkedByHint}
            value={shown.checkedBy}
            disabled={held}
            problem={problems.delivery.checkedBy ? words.checkedByProblem : undefined}
            onChange={checkedBy => change({ checkedBy }, "checkedBy")}
          />
        </div>
        {items.error !== null && (
          <Alert variant="problem">
            <AlertDescription>{words.itemsFailed(failureText(items.error))}</AlertDescription>
            <Button variant="link" className="self-start" onClick={() => void items.refetch()}>{en.errors.tryAgain}</Button>
          </Alert>
        )}
        <p className="text-secondary-foreground">{words.costHint}</p>
        {shown.lines.map((line, index) => (
          <LineFields
            key={line.key}
            n={index + 1}
            line={line}
            items={items.data}
            today={today}
            held={held}
            problems={problems.lines[line.key] ?? {}}
            refusal={refused?.key === line.key ? refused.text : null}
            onChange={(fields, cleared) => changeLine(line.key, fields, cleared)}
            onRemove={shown.lines.length > 1 ? () => setDraft(known => ({ ...known, lines: known.lines.filter(one => one.key !== line.key) })) : null}
          />
        ))}
        <Button variant="quiet" className="self-start" disabled={held} onClick={() => setDraft(known => ({ ...known, lines: [...known.lines, emptyLine()] }))}>
          {words.addLine}
        </Button>
        <HowItWorks lines={words.how} />
      </Work>
      <Foot>
        {state.kind === "no_answer" && (
          <Alert variant="problem">
            <AlertTitle>{en.writes.noAnswerTitle}</AlertTitle>
            <AlertDescription>{en.writes.noAnswer}</AlertDescription>
          </Alert>
        )}
        {state.kind === "refused" && !refusedGone && (
          <Alert variant="problem">
            <AlertTitle>{en.writes.notDone}</AlertTitle>
            <AlertDescription>{refused ? words.lineRefused(shown.lines.findIndex(line => line.key === refused.key) + 1, refused.text) : storesRefusal(state.error)}</AlertDescription>
          </Alert>
        )}
        <div className="flex flex-wrap gap-3">
          <Button className="flex-[1_1_300px]" disabled={state.kind === "sending"} onClick={press}>
            {state.kind === "sending" ? words.receiving : state.kind === "no_answer" ? words.tryAgain : words.receive(shown.lines.length, storeSaid(store))}
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">{words.onShelfAtOnce}</p>
      </Foot>
    </section>
  );
}

type LineProblems = DeliveryProblems["lines"][string];

/** One line of the delivery: the item, its batch, how many and what it cost. */
function LineFields({ n, line, items, today, held, problems, refusal, onChange, onRemove }: {
  n: number;
  line: LineDraft;
  items: ItemListed[] | undefined;
  today: string;
  held: boolean;
  problems: LineProblems;
  /** The API's refusal of this line, as sent. */
  refusal: string | null;
  onChange: (fields: Partial<LineDraft>, cleared: keyof LineProblems) => void;
  onRemove: (() => void) | null;
}) {
  const id = useId();
  const item = items?.find(one => one.id === line.stockItemId);
  const soon = item ? daysLeftIfSoon(line.expiresOn, today) : null;
  const units = item ? unitName(item.baseUnit, 2) : null;
  return (
    <fieldset className={cn("flex min-w-0 flex-col gap-3 rounded-lg border px-4 pt-1 pb-4", refusal ? "border-2 border-problem-foreground" : "border-border")}>
      <legend className="px-1 font-semibold">{words.line(n)}</legend>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
        <div className="flex min-w-0 basis-full flex-col gap-1.5">
          <label htmlFor={`${id}-item`} className="font-semibold">{words.item}</label>
          <select
            id={`${id}-item`}
            value={line.stockItemId}
            disabled={held || !items}
            aria-invalid={problems.item ? true : undefined}
            aria-describedby={[item && `${id}-pack`, problems.item && `${id}-item-problem`].filter(Boolean).join(" ") || undefined}
            onChange={event => onChange({ stockItemId: event.target.value }, "item")}
            className={cn("h-12 min-w-0 rounded-lg border border-input bg-card px-3 text-base text-foreground disabled:bg-muted", problems.item && "border-2 border-problem-foreground")}
          >
            <option value="">{items ? words.chooseItem : words.itemsReading}</option>
            {items?.map(one => <option key={one.id} value={one.id}>{`${one.name} (${one.code})`}</option>)}
          </select>
          {item && <p id={`${id}-pack`} className="text-sm text-muted-foreground">{words.packsOf(grouped(item.packSize), unitName(item.baseUnit, item.packSize))}</p>}
          {problems.item && <p id={`${id}-item-problem`} data-problem className="text-sm font-semibold text-problem-foreground">{words.itemProblem}</p>}
        </div>
        <TextField
          className="w-[170px]"
          label={words.batch}
          hint={words.batchHint}
          value={line.batchNumber}
          maxLength={60}
          disabled={held}
          problem={problems.batch && words.batchProblem}
          onChange={event => onChange({ batchNumber: event.target.value }, "batch")}
        />
        <TextField
          className="w-[170px]"
          label={words.expires}
          type="date"
          value={line.expiresOn}
          disabled={held}
          problem={problems.expiry && words.expiryProblem}
          onChange={event => onChange({ expiresOn: event.target.value }, "expiry")}
        />
        <TextField
          className="w-[120px]"
          label={words.quantity}
          inputMode="numeric"
          value={line.quantity}
          disabled={held}
          problem={problems.quantity && words.quantityProblem}
          onChange={event => onChange({ quantity: event.target.value }, "quantity")}
        />
        <div className="flex w-[170px] flex-col gap-1.5">
          <label htmlFor={`${id}-in`} className="font-semibold">{words.countedIn}</label>
          <select
            id={`${id}-in`}
            value={line.inPacks ? "packs" : "loose"}
            disabled={held}
            onChange={event => onChange({ inPacks: event.target.value === "packs" }, "quantity")}
            className="h-12 min-w-0 rounded-lg border border-input bg-card px-3 text-base text-foreground disabled:bg-muted"
          >
            <option value="packs">{words.packs}</option>
            <option value="loose">{words.loose(units ?? words.units)}</option>
          </select>
        </div>
        <TextField
          className="w-[190px]"
          label={words.cost}
          hint={costCovers(line, item)}
          inputMode="decimal"
          value={line.cost}
          disabled={held}
          problem={problems.cost && words.costProblem}
          onChange={event => onChange({ cost: event.target.value }, "cost")}
        />
      </div>
      {item && soon !== null && (
        <Alert variant="caution">
          <AlertDescription>
            <strong>{words.soon(item.name, line.batchNumber.trim(), en.stock.daysLeft(soon))}</strong>
            {` ${words.soonHelp}`}
          </AlertDescription>
        </Alert>
      )}
      {refusal && <p data-problem id={`${id}-refused`} className="font-semibold text-problem-foreground">{refusal}</p>}
      {onRemove && !held && (
        <Button variant="link" className="self-start" onClick={onRemove}>{words.removeLine(n)}</Button>
      )}
    </fieldset>
  );
}
