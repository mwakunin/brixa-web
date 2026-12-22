"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import type { Take } from "@/lib/counts";

import { showFirstProblem } from "@/components/desk-panel";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { sentBody, useOnceDone, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { countKey, useAllStockItems, useItemBatches } from "@/hooks/use-stores";
import { api } from "@/lib/api/client";
import { failureText, unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, putAnswer, waitingIn } from "@/lib/api/repeat-safe";
import { countTyped } from "@/lib/counts";
import { printedDate } from "@/lib/dates";
import { unitName } from "@/lib/pharmacy";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

const words = en.counts.add;

/** What adding a batch to a count's sheet is sent under. */
export const addBatchAction = (takeId: string) => `add-batch:${takeId}`;

interface Adding { stockItemId: string; batchId: string; quantity: number }

/**
 * A batch found on the shelf and not on the sheet: one the system says is
 * finished, or of an item not on the sheet. Chosen from every batch of the
 * item received here, never with how many are expected of it.
 */
export function AddBatch({ take, onClose }: { take: Take; onClose: () => void }) {
  const id = useId();
  const queryClient = useQueryClient();
  const action = addBatchAction(take.id);
  const box = useRef<HTMLFieldSetElement>(null);
  const first = useRef<HTMLSelectElement>(null);
  const [draft, setDraft] = useState(() => {
    const sent = sentBody<Adding>(action);
    return { stockItemId: sent?.stockItemId ?? "", batchId: sent?.batchId ?? "", quantity: sent ? String(sent.quantity) : "" };
  });
  const [problems, setProblems] = useState<{ item?: true; batch?: true; quantity?: true }>({});
  const [pointed, setPointed] = useState(0);
  // Retired ones too: one may still be found on the shelf.
  const items = useAllStockItems();
  const byName = items.data && [...items.data].sort((a, b) => a.name.localeCompare(b.name));
  const batches = useItemBatches(draft.stockItemId);
  const item = items.data?.find(one => one.id === draft.stockItemId);
  const add = useRepeatSafe<Adding, Take>(action, async ({ key, body }, signal) => {
    const kept = await unwrap(api.PUT("/stock-takes/{id}/counts", {
      params: { path: { id: take.id } },
      body: { counts: [{ batchId: body.batchId, quantity: body.quantity }] },
      headers: { [IDEMPOTENCY_HEADER]: key },
      signal,
    }));
    await putAnswer<Take>(queryClient, key, countKey(take.id), kept);
    return kept;
  });
  const { state } = add;
  useOnceDone(state, onClose);
  const waiting = waitingIn(state);
  const held = waiting !== null;
  const offered = batches.data?.filter(batch => batch.batchId === waiting?.body.batchId || !take.lines.some(line => line.batchId === batch.batchId)) ?? [];

  useEffect(() => first.current?.focus(), []);
  useEffect(() => {
    if (pointed > 0)
      showFirstProblem(box.current);
  }, [pointed]);

  function press() {
    let body = waiting?.body;
    if (!body) {
      const quantity = countTyped(draft.quantity);
      const chosen = offered.some(batch => batch.batchId === draft.batchId);
      if (!item || !chosen || quantity === null) {
        setProblems({ ...(!item && { item: true }), ...(item && !chosen && { batch: true }), ...(quantity === null && { quantity: true }) });
        setPointed(count => count + 1);
        return;
      }
      body = { stockItemId: draft.stockItemId, batchId: draft.batchId, quantity };
    }
    void add.press(body);
  }

  const field = "h-12 min-w-0 rounded-lg border border-input bg-card px-3 text-base text-foreground disabled:bg-muted";
  const failed = items.error ?? batches.error;
  return (
    <fieldset ref={box} className="flex min-w-0 flex-col gap-3 rounded-lg border border-border px-4 pt-1 pb-4">
      <legend className="px-1 font-semibold">{words.title}</legend>
      <div className="flex min-w-0 flex-col gap-1.5">
        <label htmlFor={`${id}-item`} className="font-semibold">{words.item}</label>
        <select
          ref={first}
          id={`${id}-item`}
          value={draft.stockItemId}
          disabled={held || !items.data}
          aria-invalid={problems.item}
          aria-describedby={problems.item && `${id}-item-problem`}
          onChange={(event) => {
            setDraft(known => ({ ...known, stockItemId: event.target.value, batchId: "" }));
            setProblems(known => ({ quantity: known.quantity }));
          }}
          className={cn(field, problems.item && "border-2 border-problem-foreground")}
        >
          <option value="">{items.data ? words.chooseItem : words.itemsReading}</option>
          {byName?.map(one => <option key={one.id} value={one.id}>{`${one.name} (${one.code})`}</option>)}
        </select>
        {problems.item && <p id={`${id}-item-problem`} data-problem className="text-sm font-semibold text-problem-foreground">{words.itemProblem}</p>}
      </div>
      {item && batches.data && offered.length === 0 && <p className="text-secondary-foreground">{words.none}</p>}
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
        <div className="flex min-w-[260px] flex-1 flex-col gap-1.5">
          <label htmlFor={`${id}-batch`} className="font-semibold">{words.batch}</label>
          <select
            id={`${id}-batch`}
            value={draft.batchId}
            disabled={held || offered.length === 0}
            aria-invalid={problems.batch}
            aria-describedby={problems.batch && `${id}-batch-problem`}
            onChange={(event) => {
              setDraft(known => ({ ...known, batchId: event.target.value }));
              setProblems(known => ({ ...known, batch: undefined }));
            }}
            className={cn(field, problems.batch && "border-2 border-problem-foreground")}
          >
            <option value="">{item && batches.isPending ? words.batchesReading : words.chooseBatch}</option>
            {offered.map(batch => (
              <option key={batch.batchId} value={batch.batchId}>
                {words.batchLine(en.counts.batch(batch.batchNumber), batch.expiresOn === null ? null : printedDate(batch.expiresOn))}
              </option>
            ))}
          </select>
          {problems.batch && <p id={`${id}-batch-problem`} data-problem className="text-sm font-semibold text-problem-foreground">{words.batchProblem}</p>}
        </div>
        <TextField
          className="w-[200px]"
          label={words.counted(item ? unitName(item.baseUnit, 2) : en.deliveries.units)}
          inputMode="numeric"
          autoComplete="off"
          value={draft.quantity}
          disabled={held}
          problem={problems.quantity && en.counts.countProblem}
          onChange={(event) => {
            setDraft(known => ({ ...known, quantity: event.target.value }));
            setProblems(known => ({ ...known, quantity: undefined }));
          }}
        />
      </div>
      {failed !== null && (
        <p className="flex flex-wrap items-center gap-x-3 text-sm text-problem-foreground">
          {items.error ? words.itemsFailed(failureText(failed)) : words.batchesFailed(failureText(failed))}
          <Button variant="link" onClick={() => void (items.error ? items.refetch() : batches.refetch())}>{en.errors.tryAgain}</Button>
        </p>
      )}
      <WriteProblem state={state} />
      <div className="flex flex-wrap gap-3">
        <Button variant="quiet" disabled={state.kind === "sending"} onClick={press}>
          {state.kind === "sending" ? words.adding : state.kind === "no_answer" ? en.counts.tryAgain : words.do}
        </Button>
        {!held && <Button variant="link" onClick={onClose}>{words.close}</Button>}
      </div>
    </fieldset>
  );
}
