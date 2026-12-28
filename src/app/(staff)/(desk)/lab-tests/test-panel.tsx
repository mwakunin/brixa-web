"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import type { LabTest, Result, TestBody, TestEdits } from "@/lib/lab-tests";
import type { PricedItem } from "@/lib/prices";

import { Foot, HowItWorks, Work } from "@/components/desk-panel";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { labTestsKey } from "@/hooks/use-desk";
import { useKeptDraft } from "@/hooks/use-kept-draft";
import { keepTest } from "@/hooks/use-lab-tests";
import { sentBody, useOnceDone, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { IDEMPOTENCY_HEADER, unwrapReplayed, waitingIn } from "@/lib/api/repeat-safe";
import { dropSentDraft } from "@/lib/kept-drafts";
import { criticalWords, labTestsRefusal, MOST, rangeNumbers, rangeWho, testChange, testEditsLeft } from "@/lib/lab-tests";
import { en } from "@/strings/en";

import { addResultAction, ResultEditor, saveResultAction, stopResultAction } from "./result-editor";
import { PrivateChoice, SpecimenChoice } from "./test-fields";

const words = en.labTests.test;

const saveTestAction = (id: string) => `lab-tests:save:${id.toLowerCase()}`;
const testUseAction = (id: string) => `lab-tests:use:${id.toLowerCase()}`;

interface Saving { testId: string; edits: TestEdits; body: TestBody }
interface UseBody { testId: string; isActive: boolean }

/** What the panel shows: the test, one of its results being changed, or one being added. */
type View = { kind: "test"; /** What was just done to a result, said on the test. */ said: string | null } | { kind: "result"; id: string } | { kind: "add" };

/** A change left waiting for its answer, or refused with no screen showing it, is shown again for its Try again. */
function firstView(test: LabTest): View {
  if (sentBody(addResultAction(test.id)) !== null)
    return { kind: "add" };
  const left = test.analytes.find(result => sentBody(saveResultAction(result.id)) !== null || sentBody(stopResultAction(result.id)) !== null);
  return left ? { kind: "result", id: left.id } : { kind: "test", said: null };
}

/** A test set up: what is taken and whether it is private, the results it gives, and stopping its use or starting it again. */
export function TestPanel({ test, item, justSetUp }: { test: LabTest; item: PricedItem | null; justSetUp: boolean }) {
  const [view, setView] = useState<View>(() => firstView(test));
  const toTest = (said: string | null) => setView({ kind: "test", said });
  const editing = view.kind === "result" ? test.analytes.find(result => result.id === view.id) : undefined;

  if (view.kind === "add")
    return <ResultEditor key="add" test={test} result={null} onLeave={toTest} />;
  if (editing)
    return <ResultEditor key={editing.id} test={test} result={editing} onLeave={toTest} />;
  const noPrice = item !== null && item.isActive && item.cashPriceCents === null;
  return (
    <TestShown
      test={test}
      item={item}
      noPrice={noPrice}
      said={view.kind === "test" && view.said !== null ? view.said : justSetUp && test.isActive ? (noPrice ? words.setUpNoPrice(test.name) : words.setUp(test.name)) : null}
      onChange={id => setView({ kind: "result", id })}
      onAdd={() => setView({ kind: "add" })}
    />
  );
}

function TestShown({ test, item, noPrice, said, onChange, onAdd }: { test: LabTest; item: PricedItem | null; noPrice: boolean; said: string | null; onChange: (resultId: string) => void; onAdd: () => void }) {
  const queryClient = useQueryClient();
  const id = useId();
  const head = useRef<HTMLHeadingElement>(null);
  // Kept while a result or another test is open: a private mark chosen and not yet saved must not go without a word.
  const { draft: typed, change, clear } = useKeptDraft<TestEdits>(saveTestAction(test.id), () => sentBody<Saving>(saveTestAction(test.id))?.edits ?? {});
  const [nothing, setNothing] = useState(false);
  // The last thing done here, said until something is changed.
  const [done, setDone] = useState(said);
  useEffect(() => head.current?.focus(), [test.isActive]);

  const patch = async (key: string, testId: string, body: TestBody, signal: AbortSignal) => {
    const saved = await keepTest(queryClient, key, await unwrapReplayed(api.PATCH("/lab-tests/{id}", { params: { path: { id: testId } }, body, headers: { [IDEMPOTENCY_HEADER]: key }, signal })), signal);
    void queryClient.invalidateQueries({ queryKey: labTestsKey });
    return saved;
  };
  const save = useRepeatSafe<Saving, LabTest>(saveTestAction(test.id), async ({ key, body }, signal) => {
    const saved = await patch(key, body.testId, body.body, signal);
    dropSentDraft(saveTestAction(body.testId), key);
    return saved;
  });
  const use = useRepeatSafe<UseBody, LabTest>(testUseAction(test.id), ({ key, body }, signal) => patch(key, body.testId, { isActive: body.isActive }, signal));
  const waiting = waitingIn(save.state);
  const using = waitingIn(use.state);
  const held = waiting !== null || using !== null;
  const edits = waiting?.body.edits ?? testEditsLeft(test, typed);
  useOnceDone(save.state, () => {
    clear({});
    setDone(words.saved(test.name));
  });
  useOnceDone(use.state, now => setDone(now.isActive ? words.usedAgain(test.name) : words.stoppedNow(test.name)));

  function edit(fields: TestEdits) {
    change(() => testEditsLeft(test, { ...edits, ...fields }));
    setNothing(false);
    setDone(null);
  }

  function press() {
    const body = testChange(test, edits);
    if (waiting) {
      void save.press(waiting.body);
    }
    else if (body) {
      void save.press({ testId: test.id, edits, body });
    }
    else {
      setNothing(true);
      setDone(null);
    }
  }

  // Stopped by someone else while a change here waits for its answer: the change stays, with its Try again.
  const saving = test.isActive || waiting !== null;
  const inUse = test.analytes.filter(result => result.isActive);
  const stopped = test.analytes.filter(result => !result.isActive);
  const sensitive = edits.sensitive !== undefined ? edits.sensitive : test.sensitiveCategory;
  const inUseButton = (isActive: boolean, variant: "main" | "quiet") => (
    <Button variant={variant} className={variant === "main" ? "w-full" : "min-h-12 self-start text-base"} disabled={use.state.kind === "sending" || waiting !== null} onClick={() => void use.press(using?.body ?? { testId: test.id, isActive })}>
      {use.state.kind === "sending" ? en.labTests.saving : use.state.kind === "no_answer" ? en.labTests.tryAgain : isActive ? words.useAgain(test.name) : words.stop(test.name)}
    </Button>
  );

  return (
    <section aria-label={test.name} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-secondary px-6 py-3.5">
        <h1 ref={head} tabIndex={-1} className="text-name font-bold">{test.name}</h1>
        <span className="text-lg text-secondary-foreground">{test.code}</span>
      </div>
      <Work>
        {!test.isActive && <p className="font-semibold">{words.retiredNote(test.name)}</p>}
        {item && !item.isActive && <p className="font-semibold">{words.offPriceList(test.name)}</p>}
        {test.isActive && noPrice && <Alert variant="caution"><AlertDescription>{words.noPrice}</AlertDescription></Alert>}
        <div role="group" aria-labelledby={`${id}-results`} className="flex min-w-0 flex-col gap-3">
          <h2 id={`${id}-results`} className="text-lg font-semibold">{words.results}</h2>
          <ul aria-labelledby={`${id}-results`} className="flex flex-col gap-2">
            {inUse.map(result => <ResultRow key={result.id} result={result} held={held} onChange={() => onChange(result.id)} />)}
          </ul>
          {test.analytes.length < MOST.results && <Button variant="quiet" className="self-start" disabled={held} onClick={onAdd}>{words.add}</Button>}
        </div>
        {stopped.length > 0 && (
          <div className="flex min-w-0 flex-col gap-3">
            <h2 id={`${id}-stopped`} className="text-lg font-semibold">{words.stopped}</h2>
            <ul aria-labelledby={`${id}-stopped`} className="flex flex-col gap-2">
              {stopped.map(result => <ResultRow key={result.id} result={result} held={held} onChange={() => onChange(result.id)} />)}
            </ul>
          </div>
        )}
        {test.isActive && (
          <>
            <SpecimenChoice chosen={edits.specimen ?? test.specimenType} held={held} onChoose={specimen => edit({ specimen })} />
            <PrivateChoice chosen={sensitive} held={held} takenOff={test.sensitiveCategory !== null && sensitive === null} onChoose={category => edit({ sensitive: category })} />
            <div className="flex flex-col gap-3 border-t border-secondary pt-4">
              <p className="text-secondary-foreground">{words.stopHelp}</p>
              <WriteProblem state={use.state} say={labTestsRefusal} />
              {inUseButton(false, "quiet")}
            </div>
          </>
        )}
        <HowItWorks lines={words.howItWorks} />
      </Work>
      <Foot>
        <WriteProblem state={save.state} say={labTestsRefusal} />
        {!test.isActive && <WriteProblem state={use.state} say={labTestsRefusal} />}
        {done !== null && !held && <Alert variant="done"><AlertDescription>{done}</AlertDescription></Alert>}
        {nothing && <p role="status" className="font-semibold">{en.labTests.nothingChanged}</p>}
        {saving && !held && Object.keys(edits).length > 0 && <p role="status" className="font-semibold">{words.notSaved(test.name)}</p>}
        {saving
          ? (
              <Button className="w-full" disabled={save.state.kind === "sending" || (waiting === null && using !== null)} onClick={press}>
                {save.state.kind === "sending" ? en.labTests.saving : save.state.kind === "no_answer" ? en.labTests.tryAgain : words.save(test.name)}
              </Button>
            )
          : inUseButton(true, "main")}
        <p className="text-sm text-muted-foreground">{en.labTests.keptLine}</p>
      </Foot>
    </section>
  );
}

/** A result as the lab set it up, read back in words, so a number typed wrong is seen. */
function ResultRow({ result, held, onChange }: { result: Result; held: boolean; onChange: () => void }) {
  const critical = criticalWords(result);
  return (
    <li className="flex items-start justify-between gap-3 rounded-lg border border-border px-3.5 py-2.5">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="font-semibold">{result.name}</span>
        {result.resultType === "text" && <span className="text-secondary-foreground">{words.inWords}</span>}
        {result.resultType === "choice" && (
          <>
            <span className="text-secondary-foreground">{result.choices?.join(", ")}</span>
            {result.abnormalChoices && result.abnormalChoices.length > 0 && <span className="text-secondary-foreground">{words.notNormal(result.abnormalChoices.join(", "))}</span>}
          </>
        )}
        {result.resultType === "numeric" && (
          <>
            {result.ranges.length === 0 && <span className="text-secondary-foreground">{[words.noRange, result.unit].filter(Boolean).join(" · ")}</span>}
            {result.ranges.map(range => <span key={`${range.sex}-${range.ageFromDays}`} className="text-secondary-foreground">{`${rangeWho(range)}: ${rangeNumbers(range, result.unit)}`}</span>)}
            {critical && <span className="font-semibold">{critical}</span>}
          </>
        )}
      </div>
      <Button variant="quiet" aria-label={words.changeOne(result.name)} disabled={held} onClick={onChange}>{words.change}</Button>
    </li>
  );
}
