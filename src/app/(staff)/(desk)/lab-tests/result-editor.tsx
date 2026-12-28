"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { LabTest, NewResultBody, Problems, Result, ResultChange, ResultDraft } from "@/lib/lab-tests";

import { Foot, showFirstProblem, Work } from "@/components/desk-panel";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { labTestsKey } from "@/hooks/use-desk";
import { useKeptDraft } from "@/hooks/use-kept-draft";
import { keepTest } from "@/hooks/use-lab-tests";
import { sentBody, useOnceDone, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { ANSWER_WAIT_MS, IDEMPOTENCY_HEADER, unwrapReplayed, waitingIn } from "@/lib/api/repeat-safe";
import { dropSentDraft } from "@/lib/kept-drafts";
import { ALONE, emptyResult, labTestsRefusal, newResultChecked, problemsLeft, resultChange, resultTyped } from "@/lib/lab-tests";
import { en } from "@/strings/en";

import { ResultFields } from "./result-fields";

const words = en.labTests.editor;

export const addResultAction = (testId: string) => `lab-tests:add-result:${testId.toLowerCase()}`;
export const saveResultAction = (resultId: string) => `lab-tests:result:${resultId.toLowerCase()}`;
export const stopResultAction = (resultId: string) => `lab-tests:result-use:${resultId.toLowerCase()}`;

/** What is typed, and the result as it was when it was opened (none for a new one): only what differs from that is sent. */
interface Editing { base: Result | null; draft: ResultDraft; /** An earlier press sent ranges, which may have been saved though the press was refused (`resultChange`). */ rangesSent?: boolean }
type Sending = Editing & { testId: string } & ({ add: NewResultBody } | { resultId: string; change: ResultChange });
interface UseBody { resultId: string; isActive: boolean }

/**
 * One of a test's results, changed, stopped or used again; or one more,
 * added last. What was typed is kept until it is saved or left with Back,
 * also while the result is stopped and used again.
 */
export function ResultEditor({ test, result, onLeave }: { test: LabTest; result: Result | null; /** Back to the test, with what was done to say there, if anything was. */ onLeave: (said: string | null) => void }) {
  const queryClient = useQueryClient();
  const head = useRef<HTMLHeadingElement>(null);
  const work = useRef<HTMLDivElement>(null);
  const action = result ? saveResultAction(result.id) : addResultAction(test.id);
  const fresh = (): Editing => ({ base: result, draft: result ? resultTyped(result) : emptyResult() });
  const { draft: editing, change, clear } = useKeptDraft<Editing>(action, () => sentBody<Sending>(action) ?? fresh());
  const [found, setFound] = useState<Problems>({});
  const [nothing, setNothing] = useState(false);
  useEffect(() => head.current?.focus(), []);

  const save = useRepeatSafe<Sending, LabTest>(action, async ({ key, body }) => {
    const headers = (part: string) => ({ [IDEMPOTENCY_HEADER]: `${key}.${part}` });
    const signal = () => AbortSignal.timeout(ANSWER_WAIT_MS);
    // Saved, though this may be closed by now: kept, the form would open again over the result as it was before, and a
    // limit typed back to that would be taken for unchanged and never sent.
    const saved = (now: LabTest) => {
      dropSentDraft(action, key);
      return now;
    };
    try {
      if ("add" in body)
        return saved(await keepTest(queryClient, key, await unwrapReplayed(api.POST("/lab-tests/{id}/analytes", { params: { path: { id: body.testId } }, body: body.add, headers: headers("add"), signal: signal() })), signal()));
      const path = { id: body.resultId };
      let now = test;
      // The ranges first: refused, nothing is saved; and a name saved with old ranges would look finished.
      if (body.change.ranges)
        now = await keepTest(queryClient, key, await unwrapReplayed(api.PUT("/lab-analytes/{id}/ranges", { params: { path }, body: { ranges: body.change.ranges }, headers: headers("ranges"), signal: signal() })), signal());
      if (body.change.body)
        now = await keepTest(queryClient, key, await unwrapReplayed(api.PATCH("/lab-analytes/{id}", { params: { path }, body: body.change.body, headers: headers("result"), signal: signal() })), signal());
      return saved(now);
    }
    finally {
      void queryClient.invalidateQueries({ queryKey: labTestsKey });
    }
  });
  const use = useRepeatSafe<UseBody, LabTest>(stopResultAction(result?.id ?? "none"), async ({ key, body }, signal) => {
    const kept = await keepTest(queryClient, key, await unwrapReplayed(api.PATCH("/lab-analytes/{id}", { params: { path: { id: body.resultId } }, body: { isActive: body.isActive }, headers: { [IDEMPOTENCY_HEADER]: key }, signal })), signal);
    void queryClient.invalidateQueries({ queryKey: labTestsKey });
    return kept;
  });

  const waiting = waitingIn(save.state);
  const using = waitingIn(use.state);
  const held = waiting !== null || using !== null;
  const { base, draft, rangesSent } = waiting?.body ?? editing;
  const others = test.analytes.filter(other => other.id !== result?.id).map(other => other.name);
  const checked = base ? resultChange(base, draft, others, rangesSent) : newResultChecked(test, draft);
  const problems = "problems" in checked ? problemsLeft(found, checked.problems) : {};
  const name = result?.name ?? words.addTitle;

  function leave(said: string | null) {
    clear(fresh());
    onLeave(said);
  }
  useOnceDone(save.state, () => leave(en.labTests.test.saved(draft.name.trim())));
  useOnceDone(use.state, now => onLeave(now.analytes.find(one => one.id === result?.id)?.isActive ? en.labTests.test.usedAgain(name) : en.labTests.test.resultStopped(name)));

  function press() {
    setNothing(false);
    if (waiting) {
      void save.press(waiting.body);
      return;
    }
    if ("problems" in checked) {
      flushSync(() => setFound(checked.problems));
      showFirstProblem(work.current);
      return;
    }
    setFound({});
    if ("body" in checked && !("kind" in checked)) {
      void save.press({ base: null, draft, testId: test.id, add: checked.body });
    }
    else if ("kind" in checked && checked.kind === "change" && result) {
      const sendsRanges = rangesSent || checked.ranges !== null;
      if (sendsRanges)
        change(known => ({ ...known, rangesSent: true }));
      void save.press({ base, draft, rangesSent: sendsRanges, testId: test.id, resultId: result.id, change: { body: checked.body, ranges: checked.ranges } });
    }
    else {
      setNothing(true);
    }
  }

  const onlyOne = result !== null && result.isActive && test.isActive && !test.analytes.some(other => other.isActive && other.id !== result.id);
  const inUseButton = (isActive: boolean, variant: "main" | "quiet") => result && (
    <Button variant={variant} className={variant === "main" ? "w-full" : "min-h-12 self-start text-base"} disabled={use.state.kind === "sending" || waiting !== null} onClick={() => void use.press(using?.body ?? { resultId: result.id, isActive })}>
      {use.state.kind === "sending" ? en.labTests.saving : use.state.kind === "no_answer" ? en.labTests.tryAgain : isActive ? en.labTests.test.useAgain(name) : words.stop(name)}
    </Button>
  );
  // Stopped by someone else while a change here waits for its answer: the change stays, with its Try again.
  const retired = result !== null && !result.isActive && waiting === null;

  return (
    <section aria-label={name} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-col items-start border-b border-secondary px-6 py-2">
        {/* Not in use, what was typed is not on the screen: Back does not drop it unseen. */}
        {!held && <Button variant="link" onClick={() => (retired ? onLeave(null) : leave(null))}>{words.back(test.name)}</Button>}
        <h1 ref={head} tabIndex={-1} className="pb-1.5 text-name font-bold">{name}</h1>
      </div>
      <Work workRef={work}>
        {retired
          ? <p className="text-secondary-foreground">{en.labTests.test.resultNotUsed(name)}</p>
          : (
              <>
                {!result && <p className="text-secondary-foreground">{words.addHelp}</p>}
                <ResultFields
                  draft={draft}
                  at={ALONE}
                  problems={problems}
                  held={held}
                  kindFixed={result !== null}
                  onChange={(fields) => {
                    setNothing(false);
                    change(known => ({ ...known, draft: { ...known.draft, ...fields } }));
                  }}
                  onMoved={() => setFound({})}
                />
                {result && (
                  <div className="flex flex-col gap-3 border-t border-secondary pt-4">
                    <p className="text-secondary-foreground">{onlyOne ? words.lastOne : words.stopHelp}</p>
                    <WriteProblem state={use.state} say={labTestsRefusal} />
                    {(!onlyOne || using) && inUseButton(false, "quiet")}
                  </div>
                )}
              </>
            )}
      </Work>
      <Foot>
        <WriteProblem state={save.state} say={labTestsRefusal} />
        {retired && <WriteProblem state={use.state} say={labTestsRefusal} />}
        {nothing && <p role="status" className="font-semibold">{en.labTests.nothingChanged}</p>}
        {retired
          ? inUseButton(true, "main")
          : (
              <Button className="w-full" disabled={save.state.kind === "sending" || (waiting === null && using !== null)} onClick={press}>
                {save.state.kind === "sending" ? (result ? en.labTests.saving : words.adding) : save.state.kind === "no_answer" ? en.labTests.tryAgain : result ? words.save(name) : words.add}
              </Button>
            )}
        <p className="text-sm text-muted-foreground">{en.labTests.keptLine}</p>
      </Foot>
    </section>
  );
}
