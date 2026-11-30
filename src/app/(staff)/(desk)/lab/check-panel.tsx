"use client";

import { useEffect, useRef, useState } from "react";

import type { Acted, CheckGroup, LabResult, Reason, Told, ToldDraft, ToldField } from "@/lib/lab";

import { Button } from "@/components/ui/button";
import { useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, waitingIn, type WriteState } from "@/lib/api/repeat-safe";
import { businessDate, clockTime } from "@/lib/dates";
import { askedByWords, emptyTold, reasonText, releaseLabel, toldBody } from "@/lib/lab";
import { en } from "@/strings/en";

import type { LabDone } from "./done";

import { DoneMessage } from "./done";
import { Foot, HowItWorks, PatientHead, PrintSlip, ReasonForm, ResultValues, Shell, showFirstProblem, StepProblem, stepProblem, ToldForm, ToldLine, Work } from "./parts";

const words = en.lab;

/** What is chosen and done for one specimen's results to check, kept by the desk while the lab works on others. */
export interface CheckDraft {
  reason: Reason;
  told: ToldDraft;
  /** The results verified or released from here, by result, as the API answered. */
  acted: Record<string, Acted>;
  pressing: boolean;
}

export const emptyCheckDraft: CheckDraft = { reason: null, told: emptyTold, acted: {}, pressing: false };

/**
 * One specimen's results waiting for a second person: another lab member's,
 * verified here (`POST /lab-results/{id}/verify`); or this lab member's own,
 * saved for a second person when none came, released here with the reason
 * (`POST /lab-results/{id}/release`). A critical value asks who was told,
 * unless that was recorded at release.
 */
export function CheckPanel({ group, draft, setDraft, done, onDone }: {
  group: CheckGroup;
  draft: CheckDraft;
  setDraft: (update: (known: CheckDraft) => CheckDraft) => void;
  done: LabDone | null;
  onDone: (done: LabDone) => void;
}) {
  const first = group.results[0];
  const name = first.patient.name;
  const verifying = group.mode === "verify";
  const main = useRef<HTMLButtonElement>(null);
  const work = useRef<HTMLDivElement>(null);
  const [problems, setProblems] = useState<{ reason?: string; told?: Partial<Record<ToldField, string>> }>({});

  const verify = useRepeatSafe<{ resultId: string; body: { told?: Told } }, Acted>(`verify:${group.specimenId}`, async ({ key, body }, signal) =>
    unwrap(api.POST("/lab-results/{id}/verify", { params: { path: { id: body.resultId } }, body: body.body, headers: { [IDEMPOTENCY_HEADER]: key }, signal })));
  const release = useRepeatSafe<{ resultId: string; body: { reason: string; told?: Told } }, Acted>(`release:${group.specimenId}`, async ({ key, body }, signal) =>
    unwrap(api.POST("/lab-results/{id}/release", { params: { path: { id: body.resultId } }, body: body.body, headers: { [IDEMPOTENCY_HEADER]: key }, signal })));
  const step = verifying ? verify : release;
  const state = step.state as WriteState<unknown, unknown>;
  const sending = draft.pressing || state.kind === "sending";
  const held = draft.pressing || waitingIn(state) !== null;
  const problem = stepProblem([state]);

  const left = group.results.filter(result => !draft.acted[result.id]);
  const needsTold = left.some(result => result.hasCritical && result.told === null);
  const finished = left.length === 0;
  const report = done && (done.kind === "verified" || done.kind === "released") ? done.report : null;

  useEffect(() => {
    if (problem?.kind === "no_answer")
      main.current?.focus();
  }, [problem?.kind]);

  useEffect(() => {
    if (Object.keys(problems).length > 0)
      showFirstProblem(work.current);
  }, [problems]);

  async function press() {
    const found: typeof problems = {};
    const reason = verifying ? null : reasonText(draft.reason);
    if (!verifying && reason === null)
      found.reason = words.problems.reason;
    let told: Told | null = null;
    if (needsTold) {
      const result = toldBody(draft.told, businessDate());
      if (result.ok)
        told = result.told;
      else
        found.told = result.problems;
    }
    setProblems(found);
    if (Object.keys(found).length > 0)
      return;

    setDraft(known => ({ ...known, pressing: true }));
    try {
      await steps();
    }
    finally {
      setDraft(known => ({ ...known, pressing: false }));
    }

    async function steps() {
      const acted: Acted[] = [];
      // One sent with no answer yet goes first, as it was sent: the worklist may no longer list its result.
      const verifyWaits = waitingIn(verify.state)?.body ?? null;
      const releaseWaits = waitingIn(release.state)?.body ?? null;
      const waitingId = (verifying ? verifyWaits : releaseWaits)?.resultId ?? null;
      const toGo = [...(waitingId ? [waitingId] : []), ...left.map(result => result.id).filter(id => id !== waitingId)];
      for (const resultId of toGo) {
        const result = left.find(known => known.id === resultId);
        const toldFor = result?.hasCritical && result.told === null && told ? { told } : {};
        const ended = verifying
          ? await verify.press(verifyWaits?.resultId === resultId ? verifyWaits : { resultId, body: toldFor })
          : await release.press(releaseWaits?.resultId === resultId ? releaseWaits : { resultId, body: { reason: reason!, ...toldFor } });
        if (ended.kind !== "done")
          return;
        const answer = ended.result;
        acted.push(answer);
        setDraft(known => ({ ...known, acted: { ...known.acted, [answer.id]: answer } }));
      }
      const last = acted.at(-1)!;
      setDraft(known => ({ ...known, reason: null, told: emptyTold }));
      onDone(verifying
        ? { kind: "verified", tests: acted.map(result => result.name), at: clockTime(new Date(last.verifiedAt ?? Date.now())), report: last.report, results: acted }
        : { kind: "released", tests: acted.map(result => result.name), at: clockTime(new Date(last.releasedAt ?? Date.now())), reason: reason!, report: last.report, results: acted });
    }
  }

  const label = verifying
    ? sending ? words.verifying : problem?.kind === "no_answer" ? words.tryAgainVerify : needsTold ? words.verifyTold : left.some(result => result.status === "entered") ? words.verify : words.verifyReleased
    : sending ? words.releasing : problem?.kind === "no_answer" ? words.tryAgainRelease : needsTold ? words.releaseTold : releaseLabel(Math.max(left.length, 1));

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
          <ToldForm told={draft.told} problems={problems.told ?? {}} held={held} help={verifying ? words.criticalVerifyHelp : words.criticalHelp(name)} results={left.filter(result => result.hasCritical && result.told === null)} onChange={told => setDraft(known => ({ ...known, told }))} />
        )}
        {!verifying && !finished && <ReasonForm reason={draft.reason} problem={problems.reason} held={held} onChange={reason => setDraft(known => ({ ...known, reason }))} />}
        <HowItWorks lines={verifying ? [words.howVerify, words.howCritical] : [words.howRelease, words.howVerify, words.howCritical]} />
      </Work>
      <Foot>
        <StepProblem state={problem} title={verifying ? words.notVerified(name) : words.notReleased(name)} />
        {finished
          ? report
            ? <PrintSlip documentId={report.documentId} name={name} />
            : <p className="text-sm text-muted-foreground">{words.slipLater(name)}</p>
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
