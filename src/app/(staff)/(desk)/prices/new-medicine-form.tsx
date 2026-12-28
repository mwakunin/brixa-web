"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import type { NewMedicineDraft, NewMedicineProblems, NewMedicineRow, PricedItem } from "@/lib/prices";

import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { useDrugs } from "@/hooks/use-consultation";
import { useDebounced } from "@/hooks/use-debounced";
import { priceListKey } from "@/hooks/use-desk";
import { useRepeatSafe } from "@/hooks/use-repeat-safe";
import { stockItemsKey } from "@/hooks/use-stores";
import { api } from "@/lib/api/client";
import { ApiError, EmptyAnswer, failureText, unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, readAfresh, waitingIn } from "@/lib/api/repeat-safe";
import { drugName, searchedNow } from "@/lib/consultation";
import { medicineRefusal, newMedicineChecked } from "@/lib/prices";
import { en } from "@/strings/en";

const words = en.prices.newMedicine;

/** The one medicine a tab adds at a time. */
export const ADD_MEDICINE = "add-medicine";

interface Adding { draft: NewMedicineDraft; row: NewMedicineRow }

/**
 * A medicine not on the list, for the administrator: sent as an item sheet
 * of one row (`POST /stock-items/import`), so the item and its place in
 * stock are set up together or not at all. It has no price, and goes into
 * the new prices for its first.
 */
export function NewMedicineForm({ draft, items, held: pricesHeld, setDraft, onAdded, onLeave }: {
  draft: NewMedicineDraft;
  /** The price list, once read: to say a code is taken. Until then nothing is added: the API would keep the name on the list, not the one typed. */
  items: PricedItem[] | null;
  /** While the new prices wait for their answer: shown, not changed. */
  held: boolean;
  setDraft: (change: (draft: NewMedicineDraft) => NewMedicineDraft) => void;
  onAdded: (item: PricedItem | null) => void;
  onLeave: () => void;
}) {
  const queryClient = useQueryClient();
  const [problems, setProblems] = useState<NewMedicineProblems>({});
  const add = useRepeatSafe<Adding, PricedItem | null>(ADD_MEDICINE, async ({ key, body }, signal) => {
    const added = await unwrap(api.POST("/stock-items/import", { body: { csv: body.row.csv }, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
    void queryClient.invalidateQueries({ queryKey: stockItemsKey });
    // The answer does not say which item it made: it is found on the price list by its code. Should this
    // read fail, or the tab have moved to another facility, the medicine is added but which it is stays unknown: the
    // action still waits, and its Try again, answered as the first time, reads the list again.
    const list = await readAfresh<PricedItem[]>(queryClient, key, priceListKey, async () => (await unwrap(api.GET("/billable-items", { signal }))).items)
      .catch((error: unknown) => {
        throw error instanceof ApiError ? new EmptyAnswer(error.status ?? 200) : error;
      });
    if (list === null)
      throw new EmptyAnswer(200);
    const item = list.find(one => one.code === body.row.code) ?? null;
    // Someone else used the code since the list was read, for the same medicine: nothing was added.
    if (item && added.created === 0 && added.stockItemsAdded === 0)
      throw new ApiError({ kind: "refused", code: "code_taken", message: words.codeTaken(item.name), fields: {} });
    return item;
  });
  const { state } = add;
  const waiting = waitingIn(state);
  const held = pricesHeld || waiting !== null;
  const shown = waiting?.body.draft ?? draft;
  const typed = useDebounced(shown.find, 300);
  const drugs = useDrugs(shown.drug ? "" : typed);
  const current = searchedNow(shown.find, typed);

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
    if (items === null)
      return;
    const checked = newMedicineChecked(draft, items);
    if ("problems" in checked) {
      setProblems(checked.problems);
      return;
    }
    setProblems({});
    void add.press({ draft, row: checked.row });
  }

  function change(fields: Partial<NewMedicineDraft>, ...cleared: (keyof NewMedicineProblems)[]) {
    setDraft(known => ({ ...known, ...fields }));
    setProblems(known => ({ ...known, ...Object.fromEntries(cleared.map(field => [field, undefined])) }));
  }

  return (
    <fieldset className="flex min-w-0 flex-col gap-4 rounded-lg border border-border px-4 pt-1 pb-4">
      <legend className="px-1 text-lg font-semibold">{words.title}</legend>
      <p className="text-secondary-foreground">{words.help}</p>
      {shown.drug
        ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border-2 border-selected bg-selected-tint px-3.5 py-2.5">
              <span className="font-bold">{drugName(shown.drug)}</span>
              <Button variant="quiet" disabled={held} onClick={() => change({ drug: null })}>{words.otherDrug}</Button>
            </div>
          )
        : (
            <div className="flex flex-col gap-2">
              <TextField label={words.find} hint={words.findHint} type="search" autoComplete="off" value={shown.find} disabled={held} problem={problems.drug && words.drugProblem} onChange={event => change({ find: event.target.value }, "drug")} />
              {drugs.isError && <p role="alert" className="text-sm font-semibold text-problem-foreground">{words.searchFailed(failureText(drugs.error))}</p>}
              {current && drugs.isLoading && <p role="status" className="text-muted-foreground">{words.searching}</p>}
              {current && drugs.data?.length === 0 && <p role="status" className="text-secondary-foreground">{words.none}</p>}
              {current && drugs.data && drugs.data.length > 0 && (
                <ul aria-label={words.found} className="flex max-h-[300px] flex-col gap-1 overflow-y-auto">
                  {drugs.data.map(drug => (
                    <li key={drug.code}>
                      <button
                        type="button"
                        disabled={held}
                        // Counted as the doctor prescribes it, unless they type another unit.
                        onClick={() => change({ drug, unit: drug.doseUnit }, "drug", "unit")}
                        className="flex min-h-11 w-full items-center rounded-lg border border-border px-3.5 text-left hover:bg-muted"
                      >
                        {drugName(drug)}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
        <TextField className="min-w-[260px] flex-[2_1_320px]" label={words.name} hint={words.nameHint} value={shown.name} maxLength={120} autoComplete="off" disabled={held} problem={problems.name && en.prices.newItem.nameProblem} onChange={event => change({ name: event.target.value }, "name")} />
        <TextField className="flex-[1_1_200px]" label={words.code} hint={words.codeHint} value={shown.code} maxLength={24} autoComplete="off" disabled={held} problem={problems.code && (problems.code === "shape" ? en.prices.newItem.codeProblem : words.codeTaken(problems.code.takenBy))} onChange={event => change({ code: event.target.value }, "code")} />
      </div>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
        <TextField className="flex-[1_1_220px]" label={words.unit} hint={words.unitHint} value={shown.unit} maxLength={20} autoComplete="off" disabled={held} problem={problems.unit && words.unitProblem} onChange={event => change({ unit: event.target.value }, "unit")} />
        <TextField className="flex-[1_1_220px]" label={words.pack} hint={words.packHint} inputMode="numeric" value={shown.pack} autoComplete="off" disabled={held} problem={problems.pack && words.packProblem} onChange={event => change({ pack: event.target.value }, "pack")} />
      </div>
      <WriteProblem state={state} say={medicineRefusal} />
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <Button variant="quiet" disabled={state.kind === "sending" || pricesHeld || (waiting === null && items === null)} onClick={press}>
          {state.kind === "sending" ? words.adding : state.kind === "no_answer" ? words.tryAgain : words.add}
        </Button>
        {!held && <Button variant="link" onClick={onLeave}>{en.prices.newItem.leave}</Button>}
      </div>
    </fieldset>
  );
}
