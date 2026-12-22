"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import type { PricedItem } from "@/lib/prices";

import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { priceListKey } from "@/hooks/use-desk";
import { useOnceDone, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { failureText, unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, putAnswer, sentIn, waitingIn } from "@/lib/api/repeat-safe";
import { printedTaken } from "@/lib/prices";
import { en } from "@/strings/en";

const words = en.prices.printed;

interface Naming { printedName: string | null; typed: string }

/**
 * What bills print for an item, in place of a name that discloses a
 * condition (rule 27): saved on its own press, at once, with no approval.
 * Charges taken from then on print it; those taken already keep theirs.
 */
export function PrintedName({ item, held: pricesHeld }: { item: PricedItem; held: boolean }) {
  const queryClient = useQueryClient();
  const name = useRepeatSafe<Naming, string | null>(`printed-name:${item.id}`, async ({ key, body }, signal) => {
    const saved = await unwrap(api.PUT("/billable-items/{id}/printed-name", { params: { path: { id: item.id } }, body: { printedName: body.printedName }, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
    await putAnswer<PricedItem[]>(queryClient, key, priceListKey, list => list?.map(one => (one.id === saved.id ? { ...one, printedName: saved.printedName } : one)));
    return saved.printedName;
  });
  const { state } = name;
  const waiting = waitingIn(state);
  // As sent, while it waits or after a refusal not shown yet: the editor shows it again.
  const [open, setOpen] = useState(() => sentIn(state) !== null);
  const [typed, setTyped] = useState(() => sentIn(state)?.body.typed ?? item.printedName ?? "");
  const [problem, setProblem] = useState(false);
  const held = pricesHeld || waiting !== null;

  // Saved: the editor is put away. Saved while the desk showed something
  // else, it was never opened again.
  useOnceDone(state, () => setOpen(false));

  function save(printedName: string | null | undefined, as: string) {
    if (waiting) {
      void name.press(waiting.body);
      return;
    }
    if (printedName === undefined) {
      setProblem(true);
      return;
    }
    setProblem(false);
    void name.press({ printedName, typed: as });
  }

  return (
    <div>
      {item.printedName !== null && <span className="block text-sm text-secondary-foreground">{words.prints(item.printedName)}</span>}
      {state.kind === "done" && !open && <span role="status" className="block text-sm font-semibold">{words.saved}</span>}
      {!open
        ? (
            <Button
              variant="link"
              className="text-sm"
              aria-label={words.changeOf(item.name)}
              disabled={pricesHeld}
              onClick={() => {
                setTyped(item.printedName ?? "");
                setOpen(true);
              }}
            >
              {words.change}
            </Button>
          )
        : (
            <div className="flex max-w-[460px] flex-col gap-2 pt-2">
              <TextField
                label={words.label(item.name)}
                hint={words.hint}
                value={typed}
                maxLength={120}
                autoComplete="off"
                autoFocus
                disabled={held}
                problem={problem ? words.problem : undefined}
                onChange={(event) => {
                  setTyped(event.target.value);
                  setProblem(false);
                }}
              />
              <WriteProblem state={state} say={failureText} />
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
                <Button variant="quiet" disabled={state.kind === "sending" || pricesHeld} onClick={() => save(printedTaken(typed), typed)}>
                  {state.kind === "sending" ? words.saving : state.kind === "no_answer" ? words.tryAgain : words.save}
                </Button>
                {item.printedName !== null && !held && <Button variant="link" onClick={() => save(null, "")}>{words.ownName}</Button>}
                {!held && <Button variant="link" onClick={() => setOpen(false)}>{words.leave}</Button>}
              </div>
            </div>
          )}
    </div>
  );
}
