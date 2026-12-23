"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import type { Store } from "@/lib/stores";

import { Foot, HowItWorks, Work } from "@/components/desk-panel";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { sentBody, useOnceDone, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { storesKey } from "@/hooks/use-stores";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, putAnswer, waitingIn } from "@/lib/api/repeat-safe";
import { NAME_MOST, setupRefusal } from "@/lib/setup";
import { en } from "@/strings/en";

const words = en.setup.newStore;

/** Setting up the pharmacy store, as an action. */
export const ADD_STORE = "setup:add-store";

/**
 * The pharmacy store (`POST /stores`), offered while none is in use: the
 * pharmacy's desks keep its stock in the one in use. A main store and the
 * wards' wait for transfers and admissions.
 */
export function NewStoreForm({ onAdded }: { onAdded: (store: Store) => void }) {
  const queryClient = useQueryClient();
  const head = useRef<HTMLHeadingElement>(null);
  const [name, setName] = useState(() => sentBody<{ name: string }>(ADD_STORE)?.name ?? words.nameDefault);
  const [problem, setProblem] = useState(false);
  useEffect(() => head.current?.focus(), []);

  const add = useRepeatSafe<{ name: string }, Store>(ADD_STORE, async ({ key, body }, signal) => {
    const store = await unwrap(api.POST("/stores", { body: { name: body.name, kind: "pharmacy" }, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
    await putAnswer<Store[]>(queryClient, key, storesKey, list => list && (list.some(one => one.id === store.id) ? list : [...list, store]));
    void queryClient.invalidateQueries({ queryKey: storesKey });
    return store;
  });
  const { state } = add;
  const waiting = waitingIn(state);
  const held = waiting !== null || state.kind === "sending";
  useOnceDone(state, onAdded);

  function press() {
    if (waiting) {
      void add.press(waiting.body);
      return;
    }
    if (name.trim() === "") {
      setProblem(true);
      return;
    }
    void add.press({ name: name.trim() });
  }

  return (
    <section aria-label={words.title} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none border-b border-secondary px-6 py-3.5">
        <h1 ref={head} tabIndex={-1} className="text-name font-bold">{words.title}</h1>
      </div>
      <Work>
        <p className="text-secondary-foreground">{words.help}</p>
        <TextField
          className="max-w-[460px]"
          label={en.setup.name}
          value={waiting?.body.name ?? name}
          maxLength={NAME_MOST}
          autoComplete="off"
          disabled={held}
          problem={problem ? en.setup.nameProblem : undefined}
          onChange={(event) => {
            setName(event.target.value);
            setProblem(false);
          }}
        />
        <HowItWorks lines={en.setup.store.howItWorks} />
      </Work>
      <Foot>
        <WriteProblem state={state} say={setupRefusal} />
        <Button className="w-full" disabled={state.kind === "sending"} onClick={press}>
          {state.kind === "sending" ? words.adding : state.kind === "no_answer" ? en.setup.tryAgain : words.add}
        </Button>
      </Foot>
    </section>
  );
}
