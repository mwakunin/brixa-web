"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";

import type { CorrectionProblems, CorrectionReason, Found, Opened } from "@/lib/correction";
import type { Acted, AnalyteToGive, LabResult, SpecimenTest } from "@/lib/lab";
import type { EnterSent, LabDone, Problems, ReleaseSent, ResultDraft } from "@/lib/lab-press";
import type { ReasonPick } from "@/lib/reasons";

import { Foot, HowItWorks, PatientHead, Pressed, Shell, showFirstProblem, Work } from "@/components/desk-panel";
import { ResultValues } from "@/components/lab-result";
import { ReasonChoice } from "@/components/reason-choice";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useOpenedSpecimen } from "@/hooks/use-lab";
import { useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { failureText, unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, waitingIn, type WriteState } from "@/lib/api/repeat-safe";
import { asSent, CORRECTION_NOTE_MAX, correctable, correcting, correctionLine, correctionProblems, correctionReasons, reviewWords, tellWords } from "@/lib/correction";
import { rangeWords } from "@/lib/lab";
import { emptyResultDraft, pressOutcome, pressResults, resultProblems, resultWork, typedAsSent } from "@/lib/lab-press";
import { NO_REASON } from "@/lib/reasons";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

import { DoneMessages, slipAnswered } from "./done";
import { LAB_WATCH, PrintSlip, ReasonForm, SpecimenLine, StepProblem, ToldForm } from "./parts";

const words = en.lab;
const said = en.lab.correction;

/** The repeat-safe actions of a specimen's correction: kept apart from its results' first entry and release. */
export const correctAction = (specimenId: string) => `correct:${specimenId}`;
export const correctReleaseAction = (specimenId: string) => `correct-release:${specimenId}`;

/** What is chosen and typed to correct one specimen's results, kept by the desk while the lab works on others. */
export interface CorrectDraft {
  /** The test being corrected, by order item: one at a time. None until one is chosen. */
  test: string | null;
  why: ReasonPick<CorrectionReason>;
  /** The values typed, the release's reason and who was told, as for a first result (`lib/lab-press.ts`). */
  result: ResultDraft;
}

export const emptyCorrectDraft: CorrectDraft = { test: null, why: NO_REASON, result: emptyResultDraft };

/** The draft for a test chosen: its values as sent, to correct from. */
const begun = (test: SpecimenTest, result: LabResult): CorrectDraft => ({ test: test.orderItemId, why: NO_REASON, result: { ...emptyResultDraft, typed: asSent(result) } });

/**
 * A finished result corrected (board 10): the specimen found is opened
 * (`GET /specimens/{id}`, audited), each test with its result as sent. One
 * test at a time is corrected, its values as sent to start from, with why;
 * then released alone to the doctor, or saved for a second person to check,
 * as a first result is. A critical value stops the release until who was
 * told is recorded.
 */
export function CorrectPanel({ found, draft, setDraft, did, onShown, onPress, onPressed, onDid }: {
  found: Found;
  draft: CorrectDraft;
  setDraft: (update: (known: CorrectDraft) => CorrectDraft) => void;
  did: LabDone[];
  onShown: () => void;
  onPress: () => void;
  onPressed: (outcome: "done" | "refused" | "no_answer") => void;
  onDid: (did: LabDone[]) => void;
}) {
  const opened = useOpenedSpecimen(found.id);
  const head = useRef<HTMLHeadingElement>(null);

  const shown = useEffectEvent(onShown);
  useEffect(() => {
    head.current?.focus();
    shown();
  }, []);

  return (
    <Shell>
      <PatientHead patient={found.patient} headingRef={head}>
        <SpecimenLine specimen={opened.data ?? found} finished />
      </PatientHead>
      {opened.data
        ? <Correcting specimen={opened.data} reading={opened.isFetching} failure={opened.isError ? opened.error : null} draft={draft} setDraft={setDraft} did={did} onPress={onPress} onPressed={onPressed} onDid={onDid} readAgain={() => void opened.refetch()} />
        : (
            <Work>
              {opened.isError
                ? (
                    <Alert variant="problem">
                      <AlertDescription>{said.openFailed(failureText(opened.error))}</AlertDescription>
                      <Button variant="link" className="self-start" onClick={() => void opened.refetch()}>{en.errors.tryAgain}</Button>
                    </Alert>
                  )
                : <p role="status" className="text-muted-foreground">{said.opening}</p>}
            </Work>
          )}
    </Shell>
  );
}

function Correcting({ specimen, reading, failure, draft, setDraft, did, onPress, onPressed, onDid, readAgain }: {
  specimen: Opened;
  /** Whether the specimen is being read again: what is shown of it may be the old. */
  reading: boolean;
  /** Why it could not be read again, if it could not: what is shown of it is the old. */
  failure: unknown;
  draft: CorrectDraft;
  setDraft: (update: (known: CorrectDraft) => CorrectDraft) => void;
  did: LabDone[];
  onPress: () => void;
  onPressed: (outcome: "done" | "refused" | "no_answer") => void;
  onDid: (did: LabDone[]) => void;
  readAgain: () => void;
}) {
  const name = specimen.patient.name;
  const enter = useRepeatSafe<EnterSent, LabResult>(correctAction(specimen.id), async ({ key, body }, signal) =>
    unwrap(api.POST("/specimens/{id}/results", { params: { path: { id: body.specimenId } }, body: body.body, headers: { [IDEMPOTENCY_HEADER]: key }, signal })), LAB_WATCH);
  const release = useRepeatSafe<ReleaseSent, Acted>(correctReleaseAction(specimen.id), async ({ key, body }, signal) =>
    unwrap(api.POST("/lab-results/{id}/release", { params: { path: { id: body.resultId } }, body: body.body, headers: { [IDEMPOTENCY_HEADER]: key }, signal })), LAB_WATCH);
  const main = useRef<HTMLButtonElement>(null);
  const second = useRef<HTMLButtonElement>(null);
  const work = useRef<HTMLDivElement>(null);
  const [problems, setProblems] = useState<Problems & CorrectionProblems>({});
  const tests = correctable(specimen);
  const waiting = { enter: waitingIn(enter.state)?.body ?? null, release: waitingIn(release.state)?.body ?? null };
  // One test opens straight; of several, the one chosen, or the one sent with no answer yet.
  const item = waiting.enter?.body.orderItemId ?? draft.test ?? (tests.length === 1 ? tests[0].test.orderItemId : null);
  const chosen = tests.find(({ test }) => test.orderItemId === item) ?? null;
  const now = chosen && draft.test !== chosen.test.orderItemId ? begun(chosen.test, chosen.result) : draft;
  const change = (update: (known: CorrectDraft) => CorrectDraft) =>
    setDraft(known => update(chosen && known.test !== chosen.test.orderItemId ? begun(chosen.test, chosen.result) : known));
  const changeResult = (update: (known: ResultDraft) => ResultDraft) => change(known => ({ ...known, result: update(known.result) }));
  const view = chosen && correcting(specimen, chosen.test);
  const state = view && resultWork(view, now.result, waiting);
  const steps = [enter.state, release.state] as WriteState<unknown, unknown>[];
  const sending = now.result.pressing || steps.some(step => step.kind === "sending");
  const noAnswer = steps.some(step => step.kind === "no_answer");
  // Nothing is chosen or typed from what may be old, until the specimen is read: a press waiting for its answer is still sent again.
  const stale = reading || failure !== null;
  const held = (state?.held ?? sending) || stale;
  // The correction is still to send, or sent with no answer yet: once it is entered, why is asked no more.
  const entering = state !== null && (state.open.length > 0 || state.waits === "enter");
  const tryAgain = state?.tryAgain ?? null;
  const pressable = !sending && !(stale && tryAgain === null);
  // Another test is chosen only once nothing waits: not while a correction entered waits to be released, which choosing would drop.
  const mayChoose = !held && (state?.toRelease.length ?? 0) === 0;

  useEffect(() => {
    if (noAnswer && !sending)
      (tryAgain === "save" ? second : main).current?.focus();
  }, [noAnswer, sending, tryAgain]);

  useEffect(() => {
    if (Object.keys(problems).length > 0)
      showFirstProblem(work.current);
  }, [problems]);

  async function press(intent: "release" | "save") {
    if (!chosen || !view || !state)
      return;
    const replay = waiting.enter !== null || waiting.release !== null;
    if (!replay) {
      const found = { ...(state.open.length > 0 ? correctionProblems(chosen.test, now.result.typed, chosen.result, now.why) : {}), ...resultProblems(state, now.result, intent) };
      if (Object.keys(found).length > 0) {
        setProblems(found);
        return;
      }
    }
    const why = now.why.code === null ? null : correctionLine({ code: now.why.code, note: now.why.note });
    onPress();
    changeResult(known => ({ ...known, pressing: true }));
    let outcome: "done" | "refused" | "no_answer" = "no_answer";
    try {
      const ended = await pressResults(intent, { latest: () => view, draft: now.result, waiting }, {
        // Sent again as it was first sent: its reason with it.
        enter: sent => enter.press({ ...sent, body: { ...sent.body, correctionReason: sent.body.correctionReason ?? why ?? undefined } }),
        release: release.press,
      }, changeResult);
      outcome = pressOutcome(ended);
      setProblems(ended.kind === "problems" ? ended.problems : {});
      if (ended.did.length > 0)
        onDid(ended.did);
    }
    finally {
      changeResult(known => ({ ...known, pressing: false }));
      onPressed(outcome);
    }
  }

  const releasing = tryAgain ? tryAgain === "release" : now.result.intent === "release";
  const askTold = (state?.asked.length ?? 0) > 0;
  const mainLabel = sending && releasing ? said.correcting : tryAgain === "release" ? said.tryAgainRelease : askTold ? words.releaseTold : said.release;
  const saveLabel = sending && !releasing ? words.saving : tryAgain === "save" ? said.tryAgainSave : words.save;
  const finished = state?.finished ?? false;
  const doctorHas = chosen !== null && specimen.requestedBy !== null && specimen.requestedBy.facility === null && (chosen.result.status === "released" || chosen.result.status === "verified");

  return (
    <>
      <Work workRef={work}>
        {failure !== null && (
          <Alert variant="problem">
            <AlertDescription>{said.readFailed(failureText(failure))}</AlertDescription>
            <Button variant="link" className="self-start" onClick={readAgain}>{en.errors.tryAgain}</Button>
          </Alert>
        )}
        <DoneMessages did={did} />
        {tests.length === 0 && <p className="text-secondary-foreground">{said.nothing}</p>}
        {doctorHas && !finished && (
          <Alert variant="caution" role="note">
            <AlertDescription>
              <strong>{said.doctorHas}</strong>
              {" "}
              {said.doctorHasWhy}
            </AlertDescription>
          </Alert>
        )}
        {tests.map(({ test, result }) => {
          if (chosen?.test !== test || !state)
            return <TestDone key={test.orderItemId} test={test} result={result} onCorrect={mayChoose ? () => change(() => begun(test, result)) : null} />;
          const known = state.shown[0]?.known ?? null;
          if (finished && known)
            return <TestDone key={test.orderItemId} test={test} result={known} onCorrect={null} />;
          const sent = state.shown[0]?.sent ?? null;
          // Entered, and to release once who was told is said: what was typed stays, and is not typed over.
          return (
            <CorrectTest
              key={test.orderItemId}
              test={test}
              from={result}
              typed={sent ? typedAsSent(sent) : now.result.typed}
              problems={problems.values ?? {}}
              held={held || known !== null}
              onType={(analyteId, value) => changeResult(known => ({ ...known, typed: { ...known.typed, [analyteId]: value } }))}
            />
          );
        })}
        {problems.unchanged && <p data-problem className="font-semibold text-problem-foreground">{said.unchanged}</p>}
        {entering && (
          <ReasonChoice
            legend={said.why}
            options={correctionReasons}
            pick={now.why}
            noteLabel={said.note}
            noteHint={said.noteHint}
            noteMax={CORRECTION_NOTE_MAX}
            problem={problems.why && { kind: problems.why, text: problems.why === "choose" ? said.choose : said.say }}
            held={held}
            onChange={why => change(known => ({ ...known, why }))}
          />
        )}
        {askTold && state && (
          <div data-told>
            <ToldForm
              told={state.told}
              problems={problems.told ?? {}}
              held={held}
              help={words.criticalHelp(name)}
              results={state.asked}
              onChange={told => changeResult(known => ({ ...known, told, toldFor: state.asked.map(result => result.id) }))}
            />
          </div>
        )}
        {chosen && !finished && <ReasonForm reason={now.result.reason} problem={problems.reason} held={held} onChange={reason => changeResult(known => ({ ...known, reason }))} />}
        {finished && <Button variant="quiet" className="self-start" onClick={() => { setDraft(() => emptyCorrectDraft); readAgain(); }}>{said.again}</Button>}
        <HowItWorks lines={[said.howOld, reviewWords(specimen.requestedBy, name), said.howAlone]} />
      </Work>
      <Foot>
        <StepProblem actions={[enter, release]} refused={now.result.refused} title={releasing ? said.notCorrected(name) : said.notSaved(name)} />
        {problems.nothing && (
          <Alert variant="problem">
            <AlertDescription>{problems.nothing}</AlertDescription>
          </Alert>
        )}
        {chosen && !finished && (
          <>
            <div className="flex flex-wrap gap-3">
              <Button ref={main} className="flex-[1_1_300px]" disabled={!pressable || tryAgain === "save"} onClick={() => void press("release")}>{mainLabel}</Button>
              <Button ref={second} variant="second" className="flex-none" disabled={!pressable || tryAgain === "release"} onClick={() => void press("save")}>{saveLabel}</Button>
            </div>
            <p className="text-sm text-muted-foreground">{tellWords(specimen.requestedBy, name)}</p>
          </>
        )}
        {state?.slip && <PrintSlip documentId={slipAnswered(did)} name={name} orderId={specimen.orderId} />}
      </Foot>
    </>
  );
}

/** A test as its result stands, with a way to correct it while nothing else is being sent. */
function TestDone({ test, result, onCorrect }: { test: SpecimenTest; result: LabResult; onCorrect: (() => void) | null }) {
  return (
    <section className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{test.name}</h2>
        {onCorrect && <Button variant="quiet" aria-label={en.lab.correction.correctWhich(test.name)} onClick={onCorrect}>{en.lab.correction.correctTest}</Button>}
      </div>
      <ResultValues result={result} />
      <p className="text-sm text-secondary-foreground">{words.resultStatus[result.status === "superseded" ? "entered" : result.status]}</p>
    </section>
  );
}

/** The test corrected: each value as sent, the corrected one to type over it, and the usual range for this patient. */
function CorrectTest({ test, from, typed, problems, held, onType }: {
  test: SpecimenTest;
  from: LabResult;
  typed: Record<string, string>;
  problems: Record<string, string>;
  held: boolean;
  onType: (analyteId: string, value: string) => void;
}) {
  const head = "py-2 pr-3 text-left text-sm font-semibold text-muted-foreground border-b border-border-strong";
  return (
    <fieldset disabled={held} className="flex min-w-0 flex-col gap-2.5">
      <legend className="pb-2.5 text-lg font-semibold">{test.name}</legend>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse">
          <thead>
            <tr>
              <th scope="col" className={head}>{said.test}</th>
              <th scope="col" className={head}>{said.asSent}</th>
              <th scope="col" className={head}>{said.corrected}</th>
              <th scope="col" className={head}>{said.usual}</th>
            </tr>
          </thead>
          <tbody>
            {test.analytes.map((analyte) => {
              const was = from.values.find(value => value.analyteId === analyte.id);
              return (
                <tr key={analyte.id} className="border-b border-border align-middle">
                  <th scope="row" className="py-2.5 pr-3 text-left font-normal">{analyte.required ? analyte.name : words.optional(analyte.name)}</th>
                  <td className="py-2.5 pr-3">{was ? [String(was.value), was.unit].filter(Boolean).join(" ") : "—"}</td>
                  <td className="py-2.5 pr-3"><CorrectedField analyte={analyte} value={typed[analyte.id] ?? ""} problem={problems[analyte.id]} held={held} onChange={value => onType(analyte.id, value)} /></td>
                  <td className="py-2.5 pr-3">{rangeWords(analyte.range)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </fieldset>
  );
}

/** One value to type over: answers pressed like buttons, a number, or text. */
function CorrectedField({ analyte, value, problem, held, onChange }: { analyte: AnalyteToGive; value: string; problem?: string; held: boolean; onChange: (value: string) => void }) {
  const id = `corrected-${analyte.id}`;
  const label = said.correctedLabel(analyte.name);
  const problemLine = problem && <p id={`${id}-problem`} data-problem className="pt-1 text-sm font-semibold text-problem-foreground">{problem}</p>;
  const field = cn("min-w-0 rounded-lg border border-input bg-card px-2.5 text-foreground disabled:bg-muted", problem && "border-2 border-problem-foreground");
  if (analyte.resultType === "choice") {
    return (
      <div role="group" aria-label={label} className="flex flex-col gap-1">
        <div className="flex flex-wrap gap-2">
          {(analyte.choices ?? []).map(choice => (
            <Pressed key={choice} pressed={value === choice} disabled={held} describedBy={problem ? `${id}-problem` : undefined} onClick={() => onChange(value === choice ? "" : choice)}>{choice}</Pressed>
          ))}
        </div>
        {problemLine}
      </div>
    );
  }
  return (
    <div className="flex flex-col">
      {analyte.resultType === "text"
        ? <textarea id={id} aria-label={label} value={value} maxLength={2000} rows={2} disabled={held} aria-invalid={problem ? true : undefined} aria-describedby={problem ? `${id}-problem` : undefined} onChange={event => onChange(event.target.value)} className={cn(field, "min-h-11 w-full py-2")} />
        : <input id={id} aria-label={label} inputMode="decimal" autoComplete="off" value={value} disabled={held} aria-invalid={problem ? true : undefined} aria-describedby={problem ? `${id}-problem` : undefined} onChange={event => onChange(event.target.value)} className={cn(field, "h-11 w-28 text-lg font-semibold")} />}
      {problemLine}
    </div>
  );
}
