"use client";

import { useEffect, useRef, useState } from "react";

import type { Acted, AnalyteToGive, LabResult, Specimen, Typed } from "@/lib/lab";
import type { EnterSent, LabDone, Problems, ReleaseSent, ResultDraft, resultWork as ResultWork } from "@/lib/lab-press";

import { useWorking } from "@/components/facility-gate";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, waitingIn, type WriteState } from "@/lib/api/repeat-safe";
import { businessDate, clockTime } from "@/lib/dates";
import { askedByWords, rangeWords, releaseLabel } from "@/lib/lab";
import { pressResults, resultWork, typedAsSent } from "@/lib/lab-press";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

import { DoneMessage } from "./done";
import { Foot, HowItWorks, NotPaidBadge, PatientHead, Pressed, PrintSlip, ReasonForm, ResultValues, Shell, showFirstProblem, StepProblem, ToldForm, UrgentBadge, Work } from "./parts";

const words = en.lab;

/** The repeat-safe actions of a specimen's results. */
export const enterAction = (specimenId: string) => `enter:${specimenId}`;
export const releaseAction = (specimenId: string) => `release:${specimenId}`;

/**
 * A specimen in the lab: its lab number large, for the tube, and a form for
 * each test still to result, built from what the API says its result must
 * give, with the usual range for this patient. The one dark button enters
 * the results typed and releases them to the doctor, with the reason; the
 * second saves them for a second person to check. A critical value stops
 * the release until who was told is recorded. The flags are the API's. What
 * a press does is in `lib/lab-press.ts`.
 */
export function ResultPanel({ specimen, draft, setDraft, done, reopened, onPress, onPressed, onDone }: {
  specimen: Specimen;
  draft: ResultDraft;
  setDraft: (update: (known: ResultDraft) => ResultDraft) => void;
  done: LabDone | null;
  /** Opened again from the finished work: its slip may have been issued again since. */
  reopened: boolean;
  /** A press has begun: the desk keeps the work within reach until its answers have come. */
  onPress: () => void;
  /** A press has ended, whichever way: what the worklist says may have changed. */
  onPressed: () => void;
  onDone: (done: LabDone) => void;
}) {
  const { facility } = useWorking();
  const name = specimen.patient.name;
  const main = useRef<HTMLButtonElement>(null);
  const second = useRef<HTMLButtonElement>(null);
  const work = useRef<HTMLDivElement>(null);
  const [problems, setProblems] = useState<Problems>({});

  const enter = useRepeatSafe<EnterSent, LabResult>(enterAction(specimen.id), async ({ key, body }, signal) =>
    unwrap(api.POST("/specimens/{id}/results", { params: { path: { id: body.specimenId } }, body: body.body, headers: { [IDEMPOTENCY_HEADER]: key }, signal })));
  const release = useRepeatSafe<ReleaseSent, Acted>(releaseAction(specimen.id), async ({ key, body }, signal) =>
    unwrap(api.POST("/lab-results/{id}/release", { params: { path: { id: body.resultId } }, body: body.body, headers: { [IDEMPOTENCY_HEADER]: key }, signal })));
  const steps = [enter.state, release.state] as WriteState<unknown, unknown>[];
  const sending = draft.pressing || steps.some(state => state.kind === "sending");
  const waiting = { enter: waitingIn(enter.state)?.body ?? null, release: waitingIn(release.state)?.body ?? null };
  const now = resultWork(specimen, draft, waiting);
  const { open, typed, blank, toRelease, asked, told, tryAgain, held, finished } = now;
  const noAnswer = steps.find(state => state.kind === "no_answer") ?? null;
  // A refusal shows until the next press: one a later press has moved on from is not shown again.
  const refused = [draft.refusedAt === "enter" || draft.refusedAt === null ? enter.state : null, draft.refusedAt === "release" || draft.refusedAt === null ? release.state : null]
    .find(state => state?.kind === "refused") as WriteState<unknown, unknown> | undefined;
  const problem = noAnswer ?? refused ?? null;
  const count = typed.length + toRelease.length;

  // The button that pressed may be gone once an answer is lost: the one that goes on takes the keyboard's place.
  useEffect(() => {
    if (noAnswer && !sending)
      (tryAgain === "save" ? second : main).current?.focus();
  }, [noAnswer, sending, tryAgain]);

  // What must be put right is brought into view, and the keyboard taken to its field.
  useEffect(() => {
    if (Object.keys(problems).length > 0)
      showFirstProblem(work.current);
  }, [problems]);

  // Asked who was told: the form is brought into view.
  const askTold = asked.length > 0;
  const toldAsked = useRef(askTold);
  useEffect(() => {
    if (askTold && !toldAsked.current)
      work.current?.querySelector("[data-told]")?.scrollIntoView({ block: "center" });
    toldAsked.current = askTold;
  }, [askTold]);

  async function press(intent: "release" | "save") {
    onPress();
    setDraft(known => ({ ...known, pressing: true }));
    try {
      const ended = await pressResults(intent, { specimen, draft, waiting, today: businessDate() }, { enter: enter.press, release: release.press }, setDraft);
      setProblems(ended.kind === "problems" ? ended.problems : {});
      if (ended.kind === "done")
        onDone(ended.done);
    }
    finally {
      setDraft(known => ({ ...known, pressing: false }));
      onPressed();
    }
  }

  const releasing = tryAgain ? tryAgain === "release" : draft.intent === "release";
  const mainLabel = sending && releasing
    ? words.releasing
    : tryAgain === "release"
      ? words.tryAgainRelease
      : askTold ? words.releaseTold : releaseLabel(count > 0 ? count : Math.max(open.length, 1));
  const saveLabel = sending && !releasing ? words.saving : tryAgain === "save" ? words.tryAgainSave : words.save;
  const report = done && (done.kind === "released" || done.kind === "verified") ? done.report : null;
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
        {now.shown.map(one => (
          <TestPart
            key={one.test.orderItemId}
            one={one}
            toRelease={one.known !== null && toRelease.includes(one.known)}
            typed={draft.typed}
            problems={problems.values ?? {}}
            held={held}
            onType={(analyteId, value) => setDraft(known => ({ ...known, typed: { ...known.typed, [analyteId]: value } }))}
          />
        ))}
        {askTold && (
          <div data-told>
            <ToldForm
              told={told}
              problems={problems.told ?? {}}
              held={held}
              help={words.criticalHelp(name)}
              results={asked}
              onChange={told => setDraft(known => ({ ...known, told, toldFor: asked.map(result => result.id) }))}
            />
          </div>
        )}
        {!finished && <ReasonForm reason={draft.reason} problem={problems.reason} held={held} onChange={reason => setDraft(known => ({ ...known, reason }))} />}
        <HowItWorks lines={[words.howRelease, words.howVerify, words.howCritical, words.howBlank]} />
      </Work>
      <Foot>
        <StepProblem state={problem} title={releasing ? words.notReleased(name) : words.notSaved(name)} after={toRelease.length > 0 ? words.enteredSoFar(toRelease.length) : null} />
        {problems.nothing && (
          <Alert variant="problem">
            <AlertDescription>{problems.nothing}</AlertDescription>
          </Alert>
        )}
        {finished
          ? report
            ? <PrintSlip documentId={report.documentId} name={name} again={reopened ? specimen : null} />
            : done?.kind === "released" && <p className="text-sm text-muted-foreground">{words.slipLater(name)}</p>
          : (
              <>
                <div className="flex flex-wrap gap-3">
                  <Button ref={main} className="flex-[1_1_300px]" disabled={sending || tryAgain === "save"} onClick={() => void press("release")}>{mainLabel}</Button>
                  <Button ref={second} variant="second" className="flex-none" disabled={sending || tryAgain === "release"} onClick={() => void press("save")}>{saveLabel}</Button>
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

/**
 * One test on the specimen: its result as the API answered, its status from
 * the worklist, or a form for its values. One sent with no answer yet shows
 * as it was sent, whatever the worklist says of it meanwhile.
 */
function TestPart({ one: { test, sent, known }, toRelease, typed, problems, held, onType }: {
  one: ReturnType<typeof ResultWork>["shown"][number];
  toRelease: boolean;
  typed: Typed;
  problems: Record<string, string>;
  held: boolean;
  onType: (analyteId: string, value: string) => void;
}) {
  const status = (of: LabResult["status"]) => words.resultStatus[of === "superseded" ? "entered" : of];
  if (!sent && known) {
    return (
      <section className="flex flex-col gap-2.5">
        <h2 className="text-lg font-semibold">{test.name}</h2>
        <ResultValues result={known} />
        <p className="text-sm text-secondary-foreground">{toRelease ? words.savedNotReleased : status(known.status)}</p>
      </section>
    );
  }
  if (!sent && test.result) {
    return (
      <section className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold">{test.name}</h2>
        <p className="text-secondary-foreground">{status(test.result.status)}</p>
      </section>
    );
  }
  const values = sent ? typedAsSent(sent) : typed;
  return (
    <fieldset disabled={held} className="flex min-w-0 flex-col gap-2.5">
      <legend className="pb-2.5 text-lg font-semibold">{test.name}</legend>
      <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,1.2fr)_minmax(0,2.4fr)] items-start gap-x-3.5 gap-y-2.5">
        {test.analytes.map(analyte => (
          <AnalyteField key={analyte.id} analyte={analyte} value={values[analyte.id] ?? ""} problem={problems[analyte.id]} held={held} onChange={value => onType(analyte.id, value)} />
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
