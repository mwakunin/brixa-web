"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";

import type { NewItemBody, NewItemDraft, NewItemProblems, PricedItem } from "@/lib/prices";

import { Pressed } from "@/components/desk-panel";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { priceListKey } from "@/hooks/use-desk";
import { useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { failureText, unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, putAnswer, waitingIn } from "@/lib/api/repeat-safe";
import { NEW_ITEM_KINDS, newItemChecked } from "@/lib/prices";
import { en } from "@/strings/en";

const words = en.prices.newItem;

/** The one item a tab adds at a time. */
export const ADD_ITEM = "add-billable-item";

interface Adding { draft: NewItemDraft; body: NewItemBody }

/**
 * An item not on the list (`POST /billable-items`): added at once, with no
 * price, and put into the new prices for its first. Only the kinds any desk
 * charges once priced are offered.
 */
export function NewItemForm({ draft, held: pricesHeld, setDraft, onAdded, onLeave }: {
  draft: NewItemDraft;
  /** While the new prices wait for their answer: shown, not changed. */
  held: boolean;
  setDraft: (change: (draft: NewItemDraft) => NewItemDraft) => void;
  onAdded: (item: PricedItem) => void;
  onLeave: () => void;
}) {
  const queryClient = useQueryClient();
  const id = useId();
  const [problems, setProblems] = useState<NewItemProblems>({});
  const add = useRepeatSafe<Adding, PricedItem>(ADD_ITEM, async ({ key, body }, signal) => {
    const item = await unwrap(api.POST("/billable-items", { body: body.body, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
    await putAnswer<PricedItem[]>(queryClient, key, priceListKey, list => list && (list.some(one => one.id === item.id) ? list : [...list, item]));
    return item;
  });
  const { state } = add;
  const waiting = waitingIn(state);
  const held = pricesHeld || waiting !== null;
  const shown = waiting?.body.draft ?? draft;

  // Added, here or while the desk showed something else: it goes into the new prices.
  useEffect(() => {
    if (state.kind === "done")
      onAdded(state.result);
  }, [state, onAdded]);

  function press() {
    if (waiting) {
      void add.press(waiting.body);
      return;
    }
    const checked = newItemChecked(draft);
    if ("problems" in checked) {
      setProblems(checked.problems);
      return;
    }
    setProblems({});
    void add.press({ draft, body: checked.body });
  }

  function change(fields: Partial<NewItemDraft>, cleared: keyof NewItemProblems) {
    setDraft(known => ({ ...known, ...fields }));
    setProblems(known => ({ ...known, [cleared]: undefined }));
  }

  return (
    <fieldset className="flex min-w-0 flex-col gap-4 rounded-lg border border-border px-4 pt-1 pb-4">
      <legend className="px-1 text-lg font-semibold">{words.title}</legend>
      <p className="text-secondary-foreground">{words.help}</p>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
        <TextField className="min-w-[260px] flex-[2_1_320px]" label={words.name} value={shown.name} maxLength={120} autoComplete="off" disabled={held} problem={problems.name && words.nameProblem} onChange={event => change({ name: event.target.value }, "name")} />
        <TextField className="flex-[1_1_200px]" label={words.code} hint={words.codeHint} value={shown.code} maxLength={24} autoComplete="off" disabled={held} problem={problems.code && words.codeProblem} onChange={event => change({ code: event.target.value }, "code")} />
      </div>
      <div className="flex min-w-0 flex-col gap-2.5">
        <span id={`${id}-kind`} className="font-semibold">{words.kind}</span>
        <div role="group" aria-labelledby={`${id}-kind`} className="flex flex-wrap gap-2">
          {NEW_ITEM_KINDS.map(kind => (
            <Pressed key={kind} pressed={shown.kind === kind} disabled={held} describedBy={problems.kind ? `${id}-kind-problem` : `${id}-kind-hint`} onClick={() => change({ kind }, "kind")}>
              {en.prices.kinds[kind]}
            </Pressed>
          ))}
        </div>
        <p id={`${id}-kind-hint`} className="text-sm text-muted-foreground">{words.kindHint}</p>
        {problems.kind && <p id={`${id}-kind-problem`} data-problem className="text-sm font-semibold text-problem-foreground">{words.kindProblem}</p>}
      </div>
      <TextField className="max-w-[460px]" label={words.printed} hint={words.printedHint} value={shown.printed} maxLength={120} autoComplete="off" disabled={held} problem={problems.printed && words.printedProblem} onChange={event => change({ printed: event.target.value }, "printed")} />
      <WriteProblem state={state} say={failureText} />
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <Button variant="quiet" disabled={state.kind === "sending" || pricesHeld} onClick={press}>
          {state.kind === "sending" ? words.adding : state.kind === "no_answer" ? words.tryAgain : words.add}
        </Button>
        {!held && <Button variant="link" onClick={onLeave}>{words.leave}</Button>}
      </div>
    </fieldset>
  );
}
