"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import type { StoreBody } from "@/lib/setup";
import type { Store } from "@/lib/stores";

import { Foot, HowItWorks, Work } from "@/components/desk-panel";
import { TextField } from "@/components/text-field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { sentBody, useOnceDone, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { storesKey } from "@/hooks/use-stores";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, putAnswer, waitingIn } from "@/lib/api/repeat-safe";
import { NAME_MOST, pharmacyInUse, setupRefusal, storeChange } from "@/lib/setup";
import { en } from "@/strings/en";

const words = en.setup.store;

/** Renaming a store, as an action: one per store. */
export const saveStoreAction = (id: string) => `setup:store:${id.toLowerCase()}`;

/** Stopping a store's use, or starting it again, as an action: one per store. */
export const storeUseAction = (id: string) => `setup:store-use:${id.toLowerCase()}`;

interface Saving { storeId: string; typed: string; body: StoreBody }

function placed(saved: Store) {
  return (list: Store[] | undefined) => list?.map(one => (one.id === saved.id ? saved : one));
}

/**
 * A store: its name, saved by the one button, and stopping its use, which
 * the API refuses while it holds stock; or, retired, using it again. One just
 * added says so beside the button, where the one that added it was pressed.
 */
export function StorePanel({ store, added, stores }: { store: Store; added: boolean; stores: readonly Store[] }) {
  const queryClient = useQueryClient();
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => head.current?.focus(), [store.isActive]);

  const use = useRepeatSafe<{ storeId: string; isActive: boolean }, Store>(storeUseAction(store.id), async ({ key, body }, signal) => {
    const saved = await unwrap(api.PATCH("/stores/{id}", { params: { path: { id: body.storeId } }, body: { isActive: body.isActive }, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
    await putAnswer<Store[]>(queryClient, key, storesKey, placed(saved));
    void queryClient.invalidateQueries({ queryKey: storesKey });
    return saved;
  });
  const usedNow = use.state.kind === "done" ? use.state.result.isActive : null;
  const useWaiting = waitingIn(use.state);
  const kind = words.kinds[store.kind];

  const save = useRepeatSafe<Saving, Store>(saveStoreAction(store.id), async ({ key, body }, signal) => {
    const saved = await unwrap(api.PATCH("/stores/{id}", { params: { path: { id: body.storeId } }, body: body.body, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
    await putAnswer<Store[]>(queryClient, key, storesKey, placed(saved));
    void queryClient.invalidateQueries({ queryKey: storesKey });
    return saved;
  });
  const [typed, setTyped] = useState<string | undefined>(() => sentBody<Saving>(saveStoreAction(store.id))?.typed);
  const [problem, setProblem] = useState(false);
  const [nothing, setNothing] = useState(false);
  const { state } = save;
  const waiting = waitingIn(state);
  const held = waiting !== null || state.kind === "sending";
  // A new save waits for an unanswered Stop using: its answer would hide this save's Try again.
  const stopping = waiting === null && useWaiting !== null;
  const name = waiting ? waiting.body.typed : typed ?? store.name;
  // Said to be set up until it is first saved, not again while a later save runs.
  const [savedOnce, setSavedOnce] = useState(false);
  useOnceDone(state, () => {
    setTyped(undefined);
    setSavedOnce(true);
  });

  function press() {
    if (waiting) {
      void save.press(waiting.body);
      return;
    }
    const change = storeChange(store, typed);
    if (change.kind === "nothing") {
      setNothing(true);
      return;
    }
    if (change.kind === "problems") {
      setProblem(true);
      return;
    }
    void save.press({ storeId: store.id, typed: typed!, body: change.body });
  }

  const blocked = !store.isActive && store.kind === "pharmacy" && pharmacyInUse(stores, store.id) && useWaiting === null;
  const saved = state.kind === "done" && storeChange(store, typed).kind === "nothing";

  return (
    <section aria-label={store.name} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-secondary px-6 py-3.5">
        <h1 ref={head} tabIndex={-1} className="text-name font-bold">{store.name}</h1>
        <span className="text-lg text-secondary-foreground">{store.isActive ? kind : [kind, en.setup.notInUse].join(" · ")}</span>
      </div>
      {store.isActive
        ? (
            <>
              <Work>
                <TextField
                  className="max-w-[460px]"
                  label={en.setup.name}
                  value={name}
                  maxLength={NAME_MOST}
                  autoComplete="off"
                  disabled={held}
                  problem={problem ? en.setup.nameProblem : undefined}
                  onChange={(event) => {
                    setTyped(event.target.value);
                    setProblem(false);
                    setNothing(false);
                  }}
                />
                <div className="flex flex-col gap-3 border-t border-secondary pt-4">
                  <p className="text-secondary-foreground">{words.stopHelp}</p>
                  <WriteProblem state={use.state} say={setupRefusal} />
                  <Button
                    variant="quiet"
                    className="min-h-12 self-start text-base"
                    disabled={use.state.kind === "sending" || held}
                    onClick={() => void use.press(useWaiting?.body ?? { storeId: store.id, isActive: false })}
                  >
                    {use.state.kind === "sending" ? en.setup.saving : use.state.kind === "no_answer" ? en.setup.tryAgain : words.stop(store.name)}
                  </Button>
                </div>
                {store.kind === "pharmacy" && <HowItWorks lines={words.howItWorks} />}
              </Work>
              <Foot>
                <WriteProblem state={state} say={setupRefusal} />
                {saved && (
                  <Alert variant="done">
                    <AlertDescription>{words.saved(store.name)}</AlertDescription>
                  </Alert>
                )}
                {added && !savedOnce && state.kind !== "done" && usedNow === null && (
                  <Alert variant="done">
                    <AlertDescription>{words.added(store.name)}</AlertDescription>
                  </Alert>
                )}
                {usedNow === true && !saved && (
                  <Alert variant="done">
                    <AlertDescription>{words.usedAgain(store.name)}</AlertDescription>
                  </Alert>
                )}
                {nothing && <p role="status" className="font-semibold">{en.setup.nothingChanged}</p>}
                <Button className="w-full" disabled={state.kind === "sending" || stopping} onClick={press}>
                  {state.kind === "sending" ? en.setup.saving : state.kind === "no_answer" ? en.setup.tryAgain : words.save(store.name)}
                </Button>
                <p className="text-sm text-muted-foreground">{en.setup.keptLine}</p>
              </Foot>
            </>
          )
        : (
            <>
              <Work>
                <p className="text-secondary-foreground">{words.retiredNote(store.name)}</p>
                {blocked && (
                  <Alert variant="caution">
                    <AlertDescription>{words.pharmacyTaken}</AlertDescription>
                  </Alert>
                )}
              </Work>
              <Foot>
                <WriteProblem state={use.state} say={setupRefusal} />
                {usedNow === false && (
                  <Alert variant="done">
                    <AlertDescription>{words.stopped(store.name)}</AlertDescription>
                  </Alert>
                )}
                <Button className="w-full" disabled={use.state.kind === "sending" || blocked} onClick={() => void use.press(useWaiting?.body ?? { storeId: store.id, isActive: true })}>
                  {use.state.kind === "sending" ? en.setup.saving : use.state.kind === "no_answer" ? en.setup.tryAgain : words.useAgain(store.name)}
                </Button>
              </Foot>
            </>
          )}
    </section>
  );
}
