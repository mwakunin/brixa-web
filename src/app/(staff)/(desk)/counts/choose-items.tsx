"use client";

import { useRef, useState } from "react";

import type { Take } from "@/lib/counts";
import type { Store } from "@/lib/stores";

import { Foot, showFirstProblem, Work } from "@/components/desk-panel";
import { TextField } from "@/components/text-field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { sentBody } from "@/hooks/use-repeat-safe";
import { type StartCount, useStartCount, useStockItems } from "@/hooks/use-stores";
import { failureText } from "@/lib/api/refusal";
import { waitingIn } from "@/lib/api/repeat-safe";
import { itemsFound } from "@/lib/stores";
import { en } from "@/strings/en";

const words = en.counts.choose;

/** What a count of items ticked is started under. */
export const SOME_ITEMS = "some";

/** The items to count, ticked from the pharmacy's: a shelf, or a few. */
export function ChooseItems({ store, onStarted }: { store: Store; onStarted: (take: Take) => void }) {
  const items = useStockItems();
  const start = useStartCount(store.id, SOME_ITEMS);
  const { state } = start;
  const waiting = waitingIn(state);
  const [typed, setTyped] = useState("");
  const [ticked, setTicked] = useState<readonly string[]>(() => sentBody<StartCount>(`start-count:${store.id}:${SOME_ITEMS}`)?.stockItemIds ?? []);
  const [problem, setProblem] = useState(false);
  const work = useRef<HTMLDivElement>(null);
  const shown = typed.trim() === "" ? items.data ?? [] : itemsFound(items.data ?? [], typed);

  async function press() {
    if (!waiting && ticked.length === 0) {
      setProblem(true);
      showFirstProblem(work.current);
      return;
    }
    const answer = await start.press(waiting?.body ?? { stockItemIds: [...ticked] });
    if (answer.kind === "done")
      onStarted(answer.result);
  }

  return (
    <section aria-label={en.counts.theCount} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-secondary px-6 py-3.5">
        <h1 className="text-name font-bold">{words.title}</h1>
        <span role="status" className="text-lg text-secondary-foreground">{words.ticked(ticked.length)}</span>
      </div>
      <Work workRef={work}>
        <TextField label={words.find} type="search" value={typed} onChange={event => setTyped(event.target.value)} />
        {items.error !== null && (
          <Alert variant="problem">
            <AlertDescription>{en.counts.add.itemsFailed(failureText(items.error))}</AlertDescription>
            <Button variant="link" className="self-start" onClick={() => void items.refetch()}>{en.errors.tryAgain}</Button>
          </Alert>
        )}
        <fieldset disabled={waiting !== null} aria-describedby="choose-items-help" className="flex min-w-0 flex-col">
          <legend className="pb-1.5 text-lg font-semibold">{words.items}</legend>
          <p id="choose-items-help" className="pb-2 text-secondary-foreground">{words.help}</p>
          {items.isPending && <p role="status" className="text-muted-foreground">{en.counts.add.itemsReading}</p>}
          {items.data && shown.length === 0 && <p className="text-muted-foreground">{words.noneFound}</p>}
          <div className="grid grid-cols-1 gap-x-6 xl:grid-cols-2">
            {shown.map(item => (
              <label key={item.id} className="flex min-h-11 items-center gap-2.5">
                <input
                  type="checkbox"
                  checked={ticked.includes(item.id)}
                  aria-describedby={problem ? "choose-items-problem" : undefined}
                  onChange={(event) => {
                    setProblem(false);
                    setTicked(known => (event.target.checked ? [...known, item.id] : known.filter(one => one !== item.id)));
                  }}
                  className="size-[22px] shrink-0 accent-selected"
                />
                {`${item.name} (${item.code})`}
              </label>
            ))}
          </div>
        </fieldset>
      </Work>
      <Foot>
        {problem && <p id="choose-items-problem" role="alert" className="font-semibold text-problem-foreground">{words.problem}</p>}
        <WriteProblem state={state} />
        <div className="flex flex-wrap gap-3">
          <Button className="flex-[0_1_420px]" disabled={state.kind === "sending"} onClick={() => void press()}>
            {state.kind === "sending" ? en.counts.starting : state.kind === "no_answer" ? en.counts.tryAgain : words.start(ticked.length)}
          </Button>
        </div>
      </Foot>
    </section>
  );
}
