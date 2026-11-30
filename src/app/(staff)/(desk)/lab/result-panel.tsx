"use client";

import { useEffect, useRef, useState } from "react";

import type { Acted, AnalyteToGive, EnterBody, LabResult, Reason, Specimen, SpecimenTest, Told, ToldDraft, ToldField, Typed } from "@/lib/lab";

import { useWorking } from "@/components/facility-gate";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, waitingIn, type WriteState } from "@/lib/api/repeat-safe";
import { businessDate, clockTime } from "@/lib/dates";
import { askedByWords, emptyTold, rangeWords, reasonText, releaseLabel, testsTyped, toldBody, uncoveredCritical, valuesBody } from "@/lib/lab";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

import type { LabDone } from "./done";

import { DoneMessage } from "./done";
import { Foot, HowItWorks, NotPaidBadge, PatientHead, Pressed, PrintSlip, ReasonForm, ResultValues, Shell, showFirstProblem, StepProblem, stepProblem, ToldForm, UrgentBadge, Work } from "./parts";

const words = en.lab;

type ReleaseBody = { reason: string; told?: Told };

/** What is typed and done for one specimen's results, kept by the desk while the lab works on others. */
export interface ResultDraft {
  typed: Typed;
  reason: Reason;
  told: ToldDraft;
  /** The results this desk entered or released on the specimen, by order item, as the API answered. */
  results: Record<string, LabResult>;
  /** Of those, the ones a release press entered and has not released yet: a press that stopped resumes with them. */
  toRelease: string[];
  /** What the press under way, or the last one, was for. */
  intent: "release" | "save";
  /** Whether a press is running. Kept with the specimen: a press goes on when the lab turns to another. */
  pressing: boolean;
}

export const emptyResultDraft: ResultDraft = { typed: {}, reason: null, told: emptyTold, results: {}, toRelease: [], intent: "release", pressing: false };

interface Problems {
  values?: Record<string, string>;
  nothing?: string;
  reason?: string;
  told?: Partial<Record<ToldField, string>>;
}

/**
 * A specimen in the lab: its lab number large, for the tube, and a form for
 * each test still to result, built from what the API says its result must
 * give, with the usual range for this patient. The one dark button enters
 * the results typed and releases them to the doctor, with the reason; the
 * second saves them for a second person to check. A critical value stops
 * the release until who was told is recorded. The flags are the API's.
 */
export function ResultPanel({ specimen, draft, setDraft, done, onDone }: {
  specimen: Specimen;
  draft: ResultDraft;
  setDraft: (update: (known: ResultDraft) => ResultDraft) => void;
  done: LabDone | null;
  onDone: (done: LabDone) => void;
}) {
  const { facility } = useWorking();
  const name = specimen.patient.name;
  const main = useRef<HTMLButtonElement>(null);
  const work = useRef<HTMLDivElement>(null);
  const [problems, setProblems] = useState<Problems>({});

  const enter = useRepeatSafe<{ specimenId: string; body: EnterBody }, LabResult>(`enter:${specimen.id}`, async ({ key, body }, signal) =>
    unwrap(api.POST("/specimens/{id}/results", { params: { path: { id: body.specimenId } }, body: body.body, headers: { [IDEMPOTENCY_HEADER]: key }, signal })));
  const release = useRepeatSafe<{ resultId: string; body: ReleaseBody }, Acted>(`release:${specimen.id}`, async ({ key, body }, signal) =>
    unwrap(api.POST("/lab-results/{id}/release", { params: { path: { id: body.resultId } }, body: body.body, headers: { [IDEMPOTENCY_HEADER]: key }, signal })));
  const steps = [enter.state, release.state] as WriteState<unknown, unknown>[];
  const sending = draft.pressing || steps.some(state => state.kind === "sending");
  // While a step waits for its answer, what it sent is held as sent: the values, the reason and who was told cannot change.
  const held = draft.pressing || steps.some(state => waitingIn(state) !== null);
  // A release with no answer yet may have gone through: only Try again goes on from it, never Save.
  const releaseWaits = waitingIn(release.state) !== null;
  const problem = stepProblem(steps);

  // A test is open while it has no result, from this desk or from the worklist.
  const open = specimen.tests.filter(test => !draft.results[test.orderItemId] && test.result === null);
  const typed = testsTyped(open, draft.typed);
  const blank = open.filter(test => !typed.includes(test));
  const toRelease = draft.toRelease.map(id => draft.results[id]).filter((result): result is LabResult => result !== undefined);
  const askTold = toRelease.some(result => result.hasCritical);
  const count = typed.length + toRelease.length;
  const doneSoFar = toRelease.length > 0 ? words.enteredSoFar(toRelease.length) : null;

  useEffect(() => {
    if (problem?.kind === "no_answer")
      main.current?.focus();
  }, [problem?.kind]);

  // What must be put right is brought into view, and the keyboard taken to its field.
  useEffect(() => {
    if (Object.keys(problems).length > 0)
      showFirstProblem(work.current);
  }, [problems]);

  // Asked who was told: the form is brought into view.
  const toldAsked = useRef(askTold);
  useEffect(() => {
    if (askTold && !toldAsked.current)
      work.current?.querySelector("[data-told]")?.scrollIntoView({ block: "center" });
    toldAsked.current = askTold;
  }, [askTold]);

  function type(analyteId: string, value: string) {
    setDraft(known => ({ ...known, typed: { ...known.typed, [analyteId]: value } }));
  }

  /** Enters the results typed, then, for a release, releases them with the reason: each step once, a step done not sent again. */
  async function press(intent: "release" | "save") {
    // A step sent with no answer yet goes first, as it was sent: its test may show its result in the worklist by now.
    const enterWaiting = waitingIn(enter.state)?.body ?? null;
    const releaseWaiting = waitingIn(release.state)?.body ?? null;
    const found: Problems = {};
    const bodies: EnterBody[] = enterWaiting ? [enterWaiting.body] : [];
    for (const test of typed.filter(test => test.orderItemId !== enterWaiting?.body.orderItemId)) {
      const result = valuesBody(test, draft.typed);
      if (result.ok)
        bodies.push(result.body);
      else
        found.values = { ...found.values, ...result.problems };
    }
    // Saved with nothing typed, the results a release press entered wait for a second person instead.
    if (bodies.length === 0 && Object.keys(found).length === 0 && toRelease.length === 0)
      found.nothing = words.problems.nothingTyped;
    const reason = intent === "release" ? reasonText(draft.reason) : null;
    if (intent === "release" && reason === null)
      found.reason = words.problems.reason;
    // Who was told covers the critical results shown when it is recorded, and no others.
    let told: Told | null = null;
    const covered = new Set<string>();
    if (intent === "release" && askTold) {
      const result = toldBody(draft.told, businessDate());
      if (result.ok) {
        told = result.told;
        toRelease.filter(known => known.hasCritical).forEach(known => covered.add(known.id));
      }
      else {
        found.told = result.problems;
      }
    }
    setProblems(found);
    if (Object.keys(found).length > 0)
      return;

    setDraft(known => ({ ...known, intent, pressing: true }));
    try {
      await steps();
    }
    finally {
      setDraft(known => ({ ...known, pressing: false }));
    }

    async function steps() {
      const results = { ...draft.results };
      let pending = [...draft.toRelease];
      const entered: LabResult[] = [];
      for (const body of bodies) {
        const ended = await enter.press({ specimenId: specimen.id, body });
        if (ended.kind !== "done")
          return;
        const result = ended.result;
        results[result.orderItemId] = result;
        entered.push(result);
        if (intent === "release")
          pending = [...pending, result.orderItemId];
        setDraft(known => ({
          ...known,
          results: { ...known.results, [result.orderItemId]: result },
          toRelease: intent === "release" ? [...known.toRelease, result.orderItemId] : known.toRelease,
        }));
      }
      if (intent === "save") {
        // Saved, the results wait for a second person; any a release press left unreleased wait with them. The reason
        // and who was told go with them: a later release asks again.
        const saved = [...pending.map(id => results[id]), ...entered];
        setDraft(known => ({ ...known, toRelease: [], reason: null, told: emptyTold }));
        onDone({ kind: "saved", tests: saved.map(result => result.name), at: clockTime(new Date()), results: saved });
        return;
      }
      const waiting = pending.map(id => results[id]);
      // A critical value: the lab tells someone first, and records it. The panel asks, and the next press releases. A
      // critical value entered since who was told was recorded is asked about afresh.
      if (uncoveredCritical(waiting, covered).length > 0) {
        if (told)
          setDraft(known => ({ ...known, told: emptyTold }));
        return;
      }
      const sends = [
        ...(releaseWaiting ? [releaseWaiting] : []),
        ...waiting.filter(result => result.id !== releaseWaiting?.resultId).map(result => ({
          resultId: result.id,
          body: { reason: reason!, ...(result.hasCritical && result.told === null && told ? { told } : {}) },
        })),
      ];
      const released: Acted[] = [];
      for (const send of sends) {
        const ended = await release.press(send);
        if (ended.kind !== "done")
          return;
        const acted = ended.result;
        released.push(acted);
        setDraft(known => ({
          ...known,
          results: { ...known.results, [acted.orderItemId]: acted },
          toRelease: known.toRelease.filter(id => id !== acted.orderItemId),
        }));
      }
      const last = released.at(-1);
      if (!last)
        return;
      // The reason and who was told are asked again at the next release: never carried over.
      setDraft(known => ({ ...known, reason: null, told: emptyTold }));
      onDone({ kind: "released", tests: released.map(result => result.name), at: clockTime(new Date(last.releasedAt ?? Date.now())), reason: last.releaseReason ?? reason!, report: last.report, results: released });
    }
  }

  const releasing = draft.intent === "release";
  const mainLabel = sending && releasing
    ? words.releasing
    : problem?.kind === "no_answer" && releasing
      ? words.tryAgainRelease
      : askTold ? words.releaseTold : releaseLabel(count > 0 ? count : Math.max(open.length, 1));
  const saveLabel = sending && !releasing ? words.saving : problem?.kind === "no_answer" && !releasing ? words.tryAgainSave : words.save;
  const finished = open.length === 0 && toRelease.length === 0;
  const report = done && done.kind !== "collected" && done.kind !== "saved" ? done.report : null;
  const collectedBy = specimen.collectedBy.membershipId === facility.membershipId
    ? words.collectedByYou(words.specimenTitle[specimen.specimenType], clockTime(new Date(specimen.collectedAt)))
    : words.collectedBy(words.specimenTitle[specimen.specimenType], specimen.collectedBy.name, clockTime(new Date(specimen.collectedAt)));

  return (
    <Shell>
      <PatientHead patient={specimen.patient}>
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <span className="text-sm text-muted-foreground">{words.labNumber}</span>
          <span className="text-name font-extrabold tracking-[0.02em]">{specimen.accessionNumber}</span>
          <span className="text-secondary-foreground">{`${collectedBy} ${askedByWords(specimen.requestedBy)}.`}</span>
          {specimen.urgency === "urgent" && <UrgentBadge />}
        </div>
      </PatientHead>
      <Work workRef={work}>
        {done && <DoneMessage done={done} />}
        {specimen.tests.some(test => test.unpaid) && (
          <p className="flex flex-wrap items-center gap-2 text-secondary-foreground">
            <NotPaidBadge />
            {words.notPaidHelp(name)}
          </p>
        )}
        {specimen.tests.map(test => (
          <TestPart key={test.orderItemId} test={test} result={draft.results[test.orderItemId] ?? null} toRelease={draft.toRelease.includes(test.orderItemId)} typed={draft.typed} problems={problems.values ?? {}} held={held} onType={type} />
        ))}
        {askTold && (
          <div data-told>
            <ToldForm told={draft.told} problems={problems.told ?? {}} held={held} help={words.criticalHelp(name)} results={toRelease} onChange={told => setDraft(known => ({ ...known, told }))} />
          </div>
        )}
        {!finished && <ReasonForm reason={draft.reason} problem={problems.reason} held={held} onChange={reason => setDraft(known => ({ ...known, reason }))} />}
        <HowItWorks lines={[words.howRelease, words.howVerify, words.howCritical, words.howBlank]} />
      </Work>
      <Foot>
        <StepProblem state={problem} title={releasing ? words.notReleased(name) : words.notSaved(name)} after={doneSoFar} />
        {problems.nothing && (
          <Alert variant="problem">
            <AlertDescription>{problems.nothing}</AlertDescription>
          </Alert>
        )}
        {finished
          ? report
            ? <PrintSlip documentId={report.documentId} name={name} />
            : done && done.kind === "released" && <p className="text-sm text-muted-foreground">{words.slipLater(name)}</p>
          : (
              <>
                <div className="flex flex-wrap gap-3">
                  <Button ref={main} className="flex-[1_1_300px]" disabled={sending} onClick={() => void press("release")}>{mainLabel}</Button>
                  <Button variant="second" className="flex-none" disabled={sending || releaseWaits} onClick={() => void press("save")}>{saveLabel}</Button>
                </div>
                <p className="text-sm text-muted-foreground">
                  {count > 0 && blank.length > 0 ? words.staysInLab(blank.map(test => test.name).join(", ")) : words.underRelease(name)}
                </p>
              </>
            )}
      </Foot>
    </Shell>
  );
}

/** One test on the specimen: its result as the API answered, its status from the worklist, or a form for its values. */
function TestPart({ test, result, toRelease, typed, problems, held, onType }: {
  test: SpecimenTest;
  result: LabResult | null;
  toRelease: boolean;
  typed: Typed;
  problems: Record<string, string>;
  held: boolean;
  onType: (analyteId: string, value: string) => void;
}) {
  if (result) {
    const status = result.status === "entered" && toRelease ? words.savedNotReleased : words.resultStatus[result.status === "superseded" ? "entered" : result.status];
    return (
      <section className="flex flex-col gap-2.5">
        <h2 className="text-lg font-semibold">{test.name}</h2>
        <ResultValues result={result} />
        <p className="text-sm text-secondary-foreground">{status}</p>
      </section>
    );
  }
  if (test.result) {
    return (
      <section className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold">{test.name}</h2>
        <p className="text-secondary-foreground">{words.resultStatus[test.result.status === "superseded" ? "entered" : test.result.status]}</p>
      </section>
    );
  }
  return (
    <fieldset disabled={held} className="flex min-w-0 flex-col gap-2.5">
      <legend className="pb-2.5 text-lg font-semibold">{test.name}</legend>
      <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,1.2fr)_minmax(0,2.4fr)] items-start gap-x-3.5 gap-y-2.5">
        {test.analytes.map(analyte => (
          <AnalyteField key={analyte.id} analyte={analyte} value={typed[analyte.id] ?? ""} problem={problems[analyte.id]} held={held} onChange={value => onType(analyte.id, value)} />
        ))}
      </div>
    </fieldset>
  );
}

/** One value to give: answers pressed like buttons, a number with its unit and usual range, or text. */
function AnalyteField({ analyte, value, problem, held, onChange }: { analyte: AnalyteToGive; value: string; problem?: string; held: boolean; onChange: (value: string) => void }) {
  const id = `analyte-${analyte.id}`;
  const label = analyte.required ? analyte.name : words.optional(analyte.name);
  const problemLine = problem && <p id={`${id}-problem`} data-problem className="col-span-full text-sm font-semibold text-problem-foreground">{problem}</p>;
  if (analyte.resultType === "choice") {
    return (
      <div role="group" aria-labelledby={`${id}-label`} className="col-span-full flex flex-col gap-2">
        <span id={`${id}-label`} className="font-semibold">{label}</span>
        <div className="flex flex-wrap gap-2">
          {(analyte.choices ?? []).map(choice => (
            <Pressed key={choice} tall pressed={value === choice} disabled={held} onClick={() => onChange(value === choice ? "" : choice)}>{choice}</Pressed>
          ))}
        </div>
        {problemLine}
      </div>
    );
  }
  if (analyte.resultType === "text") {
    return (
      <>
        <label htmlFor={id} className="pt-3 font-semibold">{label}</label>
        <textarea
          id={id}
          value={value}
          maxLength={2000}
          rows={2}
          disabled={held}
          aria-describedby={problem ? `${id}-problem` : undefined}
          aria-invalid={problem ? true : undefined}
          onChange={event => onChange(event.target.value)}
          className={cn("col-span-2 min-h-12 min-w-0 rounded-lg border border-input bg-card px-3.5 py-2.5 text-foreground disabled:bg-muted", problem && "border-2 border-problem-foreground")}
        />
        {problemLine}
      </>
    );
  }
  const hint = [analyte.unit, rangeWords(analyte.range)].filter(Boolean).join(" · ");
  return (
    <>
      <label htmlFor={id} className="pt-3 font-semibold">{label}</label>
      <input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        value={value}
        maxLength={20}
        disabled={held}
        aria-describedby={[hint ? `${id}-hint` : null, problem ? `${id}-problem` : null].filter(Boolean).join(" ") || undefined}
        aria-invalid={problem ? true : undefined}
        onChange={event => onChange(event.target.value)}
        className={cn("h-12 min-w-0 rounded-lg border border-input bg-card px-3 text-lg font-semibold text-foreground disabled:bg-muted", problem && "border-2 border-problem-foreground")}
      />
      <span id={`${id}-hint`} className="pt-3 text-sm text-secondary-foreground">{hint}</span>
      {problemLine}
    </>
  );
}
