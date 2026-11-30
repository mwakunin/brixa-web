"use client";

import { useEffect, useRef, useState } from "react";

import type { Acted, CheckGroup, LabResult } from "@/lib/lab";
import type { CheckDraft, LabDone, Problems, ReleaseSent, VerifySent } from "@/lib/lab-press";

import { Button } from "@/components/ui/button";
import { useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, waitingIn, type WriteState } from "@/lib/api/repeat-safe";
import { businessDate, clockTime } from "@/lib/dates";
import { askedByWords, releaseLabel } from "@/lib/lab";
import { checkWork, pressCheck } from "@/lib/lab-press";
import { en } from "@/strings/en";

import { DoneMessage } from "./done";
import { Foot, HowItWorks, PatientHead, PrintSlip, ReasonForm, ResultValues, Shell, showFirstProblem, StepProblem, ToldForm, ToldLine, Work } from "./parts";
import { releaseAction } from "./result-panel";

const words = en.lab;

/** The repeat-safe action of checking a group: its own release is the one the result panel sends. */
export const checkAction = (group: Pick<CheckGroup, "specimenId" | "mode">) => (group.mode === "verify" ? `verify:${group.specimenId}` : releaseAction(group.specimenId));

/**
 * One specimen's results waiting for a second person: another lab member's,
 * verified here (`POST /lab-results/{id}/verify`); or this lab member's own,
 * saved for a second person when none came, released here with the reason
 * (`POST /lab-results/{id}/release`). A critical value asks who was told,
 * unless that was recorded at release. What a press does is in
 * `lib/lab-press.ts`.
 */
export function CheckPanel({ group, draft, setDraft, done, reopened, onPress, onPressed, onDone }: {
  group: CheckGroup;
  draft: CheckDraft;
  setDraft: (update: (known: CheckDraft) => CheckDraft) => void;
  done: LabDone | null;
  reopened: boolean;
  onPress: () => void;
  onPressed: () => void;
  onDone: (done: LabDone) => void;
}) {
  const first = group.results[0];
  const name = first.patient.name;
  const verifying = group.mode === "verify";
  const main = useRef<HTMLButtonElement>(null);
  const work = useRef<HTMLDivElement>(null);
  const [problems, setProblems] = useState<Problems>({});

  const act = useRepeatSafe<ReleaseSent | VerifySent, Acted>(checkAction(group), async ({ key, body }, signal) => {
    const params = { path: { id: body.resultId } };
    const headers = { [IDEMPOTENCY_HEADER]: key };
    return verifying
      ? unwrap(api.POST("/lab-results/{id}/verify", { params, body: body.body as VerifySent["body"], headers, signal }))
      : unwrap(api.POST("/lab-results/{id}/release", { params, body: body.body as ReleaseSent["body"], headers, signal }));
  });
  const state = act.state as WriteState<unknown, unknown>;
  const sending = draft.pressing || state.kind === "sending";
  const waiting = waitingIn(act.state)?.body ?? null;
  const { left, asked, told, waits, held, finished } = checkWork(group, draft, waiting?.resultId ?? null);
  // A refusal shows until the next press.
  const problem = state.kind === "no_answer" || (state.kind === "refused" && draft.refused !== false) ? state : null;
  const report = done && (done.kind === "verified" || done.kind === "released") ? done.report : null;

  useEffect(() => {
    if (state.kind === "no_answer" && !sending)
      main.current?.focus();
  }, [state.kind, sending]);

  useEffect(() => {
    if (Object.keys(problems).length > 0)
      showFirstProblem(work.current);
  }, [problems]);

  async function press() {
    onPress();
    setDraft(known => ({ ...known, pressing: true }));
    try {
      const ended = await pressCheck({ group, draft, waiting, today: businessDate() }, act.press, setDraft);
      setProblems(ended.kind === "problems" ? ended.problems : {});
      if (ended.kind === "done")
        onDone(ended.done);
    }
    finally {
      setDraft(known => ({ ...known, pressing: false }));
      onPressed();
    }
  }

  const needsTold = asked.length > 0;
  const label = verifying
    ? sending ? words.verifying : waits ? words.tryAgainVerify : needsTold ? words.verifyTold : left.some(result => result.status === "entered") ? words.verify : words.verifyReleased
    : sending ? words.releasing : waits ? words.tryAgainRelease : needsTold ? words.releaseTold : releaseLabel(Math.max(left.length, 1));

  return (
    <Shell>
      <PatientHead patient={first.patient}>
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <span className="text-sm text-muted-foreground">{words.labNumberShort}</span>
          <span className="text-name font-extrabold tracking-[0.02em]">{first.accessionNumber}</span>
          <span className="text-secondary-foreground">{`${askedByWords(first.requestedBy)}.`}</span>
        </div>
      </PatientHead>
      <Work workRef={work}>
        {done && <DoneMessage done={done} />}
        {group.results.map((known) => {
          const result = draft.acted[known.id] ?? known;
          return (
            <section key={result.id} className="flex flex-col gap-2.5">
              <h2 className="text-lg font-semibold">{result.name}</h2>
              <ResultValues result={result} />
              <ResultLine result={result} mine={!verifying} />
              {result.told && <ToldLine told={result.told} />}
            </section>
          );
        })}
        {needsTold && !finished && (
          <ToldForm
            told={told}
            problems={problems.told ?? {}}
            held={held}
            help={verifying ? words.criticalVerifyHelp : words.criticalHelp(name)}
            results={asked}
            onChange={told => setDraft(known => ({ ...known, told, toldFor: asked.map(result => result.id) }))}
          />
        )}
        {!verifying && !finished && <ReasonForm reason={draft.reason} problem={problems.reason} held={held} onChange={reason => setDraft(known => ({ ...known, reason }))} />}
        <HowItWorks lines={verifying ? [words.howVerify, words.howCritical] : [words.howRelease, words.howVerify, words.howCritical]} />
      </Work>
      <Foot>
        <StepProblem state={problem} title={verifying ? words.notVerified(name) : words.notReleased(name)} />
        {finished
          ? report
            ? <PrintSlip documentId={report.documentId} name={name} again={reopened ? first : null} />
            : done && <p className="text-sm text-muted-foreground">{words.slipLater(name)}</p>
          : (
              <>
                <Button ref={main} disabled={sending} onClick={() => void press()}>{label}</Button>
                <p className="text-sm text-muted-foreground">{verifying ? words.underVerify : words.underRelease(name)}</p>
              </>
            )}
      </Foot>
    </Shell>
  );
}

/** Where a result stands: entered by whom and when, released unverified and why, or verified. */
function ResultLine({ result, mine }: { result: LabResult; mine: boolean }) {
  const entered = clockTime(new Date(result.enteredAt));
  if (result.status === "verified")
    return <p className="text-sm text-secondary-foreground">{words.resultStatus.verified}</p>;
  if (result.status === "released" && result.releasedAt)
    return <p className="text-sm text-secondary-foreground">{`${mine ? words.enteredByYouAt(entered) : words.enteredAt(result.enteredBy.name, entered)} ${words.releasedUnverified(clockTime(new Date(result.releasedAt)), result.releaseReason ?? "")}`}</p>;
  return <p className="text-sm text-secondary-foreground">{mine ? words.enteredByYouAt(entered) : words.enteredAt(result.enteredBy.name, entered)}</p>;
}
