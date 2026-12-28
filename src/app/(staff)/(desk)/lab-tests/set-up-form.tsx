"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { LabTest, NewTestBody, Problems, ResultDraft, TestDraft } from "@/lib/lab-tests";
import type { PricedItem } from "@/lib/prices";

import { Foot, showFirstProblem, Work } from "@/components/desk-panel";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { labTestsKey } from "@/hooks/use-desk";
import { useKeptDraft } from "@/hooks/use-kept-draft";
import { sentBody, useOnceDone, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, putAnswer, waitingIn } from "@/lib/api/repeat-safe";
import { emptyResult, emptyTest, labTestsRefusal, MOST, movedUp, newTestChecked, problemsLeft } from "@/lib/lab-tests";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

import { ResultFields } from "./result-fields";
import { PrivateChoice, SpecimenChoice } from "./test-fields";

const words = en.labTests.form;

/** Setting up a test, as an action, and the form kept unsent: one for each item. */
export const setUpAction = (itemId: string) => `lab-tests:set-up:${itemId.toLowerCase()}`;

interface SettingUp { draft: TestDraft; body: NewTestBody }

/**
 * A lab item on the price list, set up as a test (`POST /lab-tests`): what
 * is taken, whether it is private, and each result it gives, in the order
 * its slip prints them. What was typed is kept while something else is open.
 */
export function SetUpForm({ item, onSetUp }: { item: PricedItem; onSetUp: (test: LabTest) => void }) {
  const queryClient = useQueryClient();
  const id = useId();
  const head = useRef<HTMLHeadingElement>(null);
  const work = useRef<HTMLDivElement>(null);
  const action = setUpAction(item.id);
  const { draft, change, clear } = useKeptDraft<TestDraft>(action, () => sentBody<SettingUp>(action)?.draft ?? emptyTest(item.name));
  const [found, setFound] = useState<Problems>({});
  useEffect(() => head.current?.focus(), []);

  const setUp = useRepeatSafe<SettingUp, LabTest>(action, async ({ key, body }, signal) => {
    const made = await unwrap(api.POST("/lab-tests", { body: body.body, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
    await putAnswer<LabTest[]>(queryClient, key, labTestsKey, list => list && (list.some(one => one.id === made.id) ? list : [...list, made]));
    void queryClient.invalidateQueries({ queryKey: labTestsKey });
    return made;
  });
  const { state } = setUp;
  const waiting = waitingIn(state);
  const held = waiting !== null || state.kind === "sending";
  const shown = waiting?.body.draft ?? draft;
  const checked = newTestChecked(item.id, shown);
  const problems = "problems" in checked ? problemsLeft(found, checked.problems) : {};
  useOnceDone(state, (test) => {
    clear(emptyTest(item.name));
    onSetUp(test);
  });

  const setResult = (at: number, fields: Partial<ResultDraft>) => change(known => ({ ...known, results: known.results.map((one, place) => (place === at ? { ...one, ...fields } : one)) }));
  /** Changes which results there are, or their order: the problems found no longer point at the right ones. */
  function setResults(next: (results: ResultDraft[]) => ResultDraft[]) {
    setFound({});
    change(known => ({ ...known, results: next(known.results) }));
  }

  function press() {
    if (waiting) {
      void setUp.press(waiting.body);
      return;
    }
    if ("problems" in checked) {
      flushSync(() => setFound(checked.problems));
      showFirstProblem(work.current);
      return;
    }
    setFound({});
    void setUp.press({ draft, body: checked.body });
  }

  return (
    <section aria-label={item.name} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-secondary px-6 py-3.5">
        <h1 ref={head} tabIndex={-1} className="text-name font-bold">{item.name}</h1>
        <span className="text-lg text-secondary-foreground">{item.code}</span>
      </div>
      <Work workRef={work}>
        <SpecimenChoice chosen={shown.specimen} held={held} problem={problems.specimen} onChoose={specimen => change(known => ({ ...known, specimen }))} />
        <PrivateChoice chosen={shown.sensitive} held={held} onChoose={sensitive => change(known => ({ ...known, sensitive }))} />
        <div role="group" aria-labelledby={`${id}-results`} className="flex min-w-0 flex-col gap-3">
          <h2 id={`${id}-results`} className="text-lg font-semibold">{words.results}</h2>
          <p className="text-sm text-muted-foreground">{words.resultsHint}</p>
          <p className="font-semibold">{words.check}</p>
          {shown.results.map((result, place) => (
            <fieldset key={place} className={cn("flex min-w-0 flex-col gap-3 rounded-lg border-2 border-border px-4 pb-4", shown.results.length > 1 ? "pt-1" : "pt-4")}>
              {shown.results.length > 1 && <legend className="px-1 text-lg font-semibold">{en.labTests.result.title(place + 1)}</legend>}
              <ResultFields draft={result} at={`results.${place}`} problems={problems} held={held} onChange={fields => setResult(place, fields)} onMoved={() => setFound({})} />
              {shown.results.length > 1 && (
                <div className="flex flex-wrap gap-x-6 border-t border-secondary pt-2">
                  {place > 0 && <Button variant="link" disabled={held} onClick={() => setResults(results => movedUp(results, place))}>{en.labTests.result.moveUp(place + 1)}</Button>}
                  <Button variant="link" disabled={held} onClick={() => setResults(results => results.filter((_, other) => other !== place))}>{en.labTests.result.remove(place + 1)}</Button>
                </div>
              )}
            </fieldset>
          ))}
          {shown.results.length < MOST.results && <Button variant="quiet" className="self-start" disabled={held} onClick={() => setResults(results => [...results, emptyResult()])}>{words.addResult}</Button>}
        </div>
      </Work>
      <Foot>
        <WriteProblem state={state} say={labTestsRefusal} />
        <Button className="w-full" disabled={state.kind === "sending"} onClick={press}>
          {state.kind === "sending" ? words.sending : state.kind === "no_answer" ? en.labTests.tryAgain : words.press(item.name)}
        </Button>
        <p className="text-sm text-muted-foreground">{words.under}</p>
      </Foot>
    </section>
  );
}
