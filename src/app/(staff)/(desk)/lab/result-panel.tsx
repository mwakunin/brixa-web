"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";

import type { Acted, AnalyteToGive, LabResult, Specimen, Typed } from "@/lib/lab";
import type { EnterSent, LabDone, Problems, ReleaseSent, ResultDraft, resultWork as ResultWork } from "@/lib/lab-press";

import { Foot, HowItWorks, PatientHead, Pressed, Shell, showFirstProblem, Work } from "@/components/desk-panel";
import { useWorking } from "@/components/facility-gate";
import { ResultValues } from "@/components/lab-result";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, waitingIn, type WriteState } from "@/lib/api/repeat-safe";
import { clockTime } from "@/lib/dates";
import { askedByWords, rangeWords, releaseLabel } from "@/lib/lab";
import { typedAsSent, pressOutcome, pressResults, resultWork } from "@/lib/lab-press";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

import { DoneMessages, slipAnswered } from "./done";
import { NotPaidBadge, PrintSlip, ReasonForm, StepProblem, ToldForm, UrgentBadge } from "./parts";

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
export function ResultPanel({ specimen, latest, draft, setDraft, did, unseen, onShown, onPress, onPressed, onDid }: {
  specimen: Specimen;
  /** The specimen as the list has it at the time of asking, for a press the list is read during. */
  latest: (known: ResultDraft["results"]) => Specimen;
  draft: ResultDraft;
  setDraft: (update: (known: ResultDraft) => ResultDraft) => void;
  /** What the lab last did for this specimen. */
  did: LabDone[];
  /** Refused while the lab was with another patient, and not seen yet: said when the panel opens. */
  unseen: boolean;
  /** The panel is shown: what came of a press on its work is seen here from now on. */
  onShown: () => void;
  /** A press has begun: the desk keeps the work within reach until its answers have come. */
  onPress: () => void;
  /** A press has ended, whichever way: what the worklist says may have changed. */
  onPressed: (outcome: "done" | "refused" | "no_answer") => void;
  onDid: (did: LabDone[]) => void;
}) {
  const { facility } = useWorking();
  const name = specimen.patient.name;
  const head = useRef<HTMLHeadingElement>(null);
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
  const { open, typed, blank, toRelease, asked, told, tryAgain, held, finished, slip } = now;
  const noAnswer = steps.some(state => state.kind === "no_answer");
  const count = typed.length + toRelease.length;

  // The button that opened the panel is gone: the keyboard goes to whom it shows.
  const shown = useEffectEvent(onShown);
  useEffect(() => {
    head.current?.focus();
    shown();
  }, []);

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
    let outcome: "done" | "refused" | "no_answer" = "no_answer";
    try {
      const ended = await pressResults(intent, { latest, draft, waiting }, { enter: enter.press, release: release.press }, setDraft);
      outcome = pressOutcome(ended);
      setProblems(ended.kind === "problems" ? ended.problems : {});
      if (ended.did.length > 0)
        onDid(ended.did);
    }
    finally {
      setDraft(known => ({ ...known, pressing: false }));
      onPressed(outcome);
    }
  }

  const releasing = tryAgain ? tryAgain === "release" : draft.intent === "release";
  const mainLabel = sending && releasing
    ? words.releasing
    : tryAgain === "release"
      ? words.tryAgainRelease
      : askTold ? words.releaseTold : releaseLabel(count > 0 ? count : Math.max(open.length, 1));
  const saveLabel = sending && !releasing ? words.saving : tryAgain === "save" ? words.tryAgainSave : words.save;
  const collectedBy = specimen.collectedBy.membershipId === facility.membershipId
    ? words.collectedByYou(words.specimenTitle[specimen.specimenType], clockTime(new Date(specimen.collectedAt)))
    : words.collectedBy(words.specimenTitle[specimen.specimenType], specimen.collectedBy.name, clockTime(new Date(specimen.collectedAt)));

  return (
    <Shell>
      <PatientHead patient={specimen.patient} headingRef={head}>
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <span className="text-sm text-muted-foreground">{words.labNumber}</span>
          <span className="text-name font-extrabold tracking-[0.02em]">{specimen.accessionNumber}</span>
          <span className="text-secondary-foreground">{`${collectedBy} ${askedByWords(specimen.requestedBy)}.`}</span>
          {specimen.urgency === "urgent" && <UrgentBadge />}
        </div>
      </PatientHead>
      <Work workRef={work}>
        <DoneMessages did={did} />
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
        <StepProblem states={steps} refused={draft.refused} unseen={unseen} title={releasing ? words.notReleased(name) : words.notSaved(name)} after={toRelease.length > 0 ? words.enteredSoFar(toRelease.length) : null} />
        {problems.nothing && (
          <Alert variant="problem">
            <AlertDescription>{problems.nothing}</AlertDescription>
          </Alert>
        )}
        {!finished && (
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
        {slip && <PrintSlip documentId={slipAnswered(did)} name={name} orderId={specimen.orderId} />}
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
      {/* On an upright tablet the unit and range go under the number, so its field is wide enough to show every digit. */}
      <div className="grid grid-cols-[minmax(0,1fr)_9rem] items-start gap-x-3.5 gap-y-2.5 lg:grid-cols-[minmax(0,2fr)_minmax(9rem,1.2fr)_minmax(0,2.4fr)]">
        {test.analytes.map(analyte => (
          <AnalyteField key={analyte.id} analyte={analyte} value={values[analyte.id] ?? ""} problem={problems[analyte.id]} held={held} onChange={value => onType(analyte.id, value)} />
        ))}
      </div>
    </fieldset>
  );
}

/**
 * One value to give: answers pressed like buttons, a number with its unit
 * and usual range, or text. A number has no length limit: one cut short is
 * another number, and a valid one.
 */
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
            <Pressed key={choice} tall pressed={value === choice} disabled={held} describedBy={problem ? `${id}-problem` : undefined} onClick={() => onChange(value === choice ? "" : choice)}>{choice}</Pressed>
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
        disabled={held}
        aria-describedby={[hint ? `${id}-hint` : null, problem ? `${id}-problem` : null].filter(Boolean).join(" ") || undefined}
        aria-invalid={problem ? true : undefined}
        onChange={event => onChange(event.target.value)}
        className={cn("h-12 min-w-0 rounded-lg border border-input bg-card px-3 text-lg font-semibold text-foreground disabled:bg-muted", problem && "border-2 border-problem-foreground")}
      />
      <span id={`${id}-hint`} className="col-span-full text-sm text-secondary-foreground lg:col-span-1 lg:pt-3">{hint}</span>
      {problemLine}
    </>
  );
}
