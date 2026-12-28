"use client";

import { useId, useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { ResetDraft, ResetProblems } from "@/lib/hospitals";

import { Foot, showFirstProblem, Work } from "@/components/desk-panel";
import { OutcomeTitle } from "@/components/form-card";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { useKeptDraft } from "@/hooks/use-kept-draft";
import { sentBody, useOnceDone, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";
import { waitingIn } from "@/lib/api/repeat-safe";
import { EMAIL_MOST, REASON_MOST, resetBody, resetProblems, resetRefusal } from "@/lib/hospitals";
import { cn } from "@/lib/utils";
import { dropSentDraft } from "@/lib/kept-drafts";
import { en } from "@/strings/en";

import { Panel, PanelHead } from "./panel";

const words = en.hospitals.reset;

/** Resetting someone's two-step sign-in, as an action. */
export const RESET_TWO_STEP = "hospitals:reset-two-step";

const NOTHING_TYPED: ResetDraft = { email: "", reason: "" };

/**
 * Someone's two-step sign-in reset (`POST /superadmin/two-factor-resets`),
 * for one who has lost their phone and their backup codes, once support has
 * checked who they are and said how. Pressed again after no answer it resets
 * once more, which changes nothing unless they have set up an app since:
 * they are then asked to do so again. What was typed is kept until it is sent
 * or left with Cancel.
 */
export function ResetTwoStep({ onClose }: { onClose: () => void }) {
  const work = useRef<HTMLDivElement>(null);
  const { draft: typed, change, clear } = useKeptDraft<ResetDraft>(RESET_TWO_STEP, () => sentBody<ResetDraft>(RESET_TWO_STEP) ?? NOTHING_TYPED);
  const [problems, setProblems] = useState<ResetProblems>({});

  const reset = useRepeatSafe<ResetDraft, string>(RESET_TWO_STEP, async ({ key, body }, signal) => {
    const sent = resetBody(body);
    await unwrap(api.POST("/superadmin/two-factor-resets", { body: sent, signal }));
    dropSentDraft(RESET_TWO_STEP, key);
    return sent.email;
  });
  const { state } = reset;
  // One that ended while this was closed is said on opening it again, so nobody sends it twice.
  const [doneFor, setDoneFor] = useState(() => (reset.unseen && state.kind === "done" ? state.result : null));
  useOnceDone(state, setDoneFor);
  const waiting = waitingIn(state);
  const held = waiting !== null;
  const draft = waiting?.body ?? typed;

  function edit(patch: Partial<ResetDraft>) {
    change(() => ({ ...draft, ...patch }));
    setProblems({});
  }

  function press() {
    const found = waiting ? {} : resetProblems(draft);
    if (Object.keys(found).length > 0) {
      flushSync(() => setProblems(found));
      showFirstProblem(work.current);
      return;
    }
    void reset.press(draft);
  }

  function cancel() {
    clear(NOTHING_TYPED);
    onClose();
  }

  if (doneFor !== null) {
    return (
      <Panel label={words.doneTitle}>
        <Work>
          <OutcomeTitle>{words.doneTitle}</OutcomeTitle>
          <p className="break-words">{words.done(doneFor)}</p>
          <p>{words.next}</p>
          <Button variant="second" className="self-start" onClick={onClose}>{en.hospitals.again.close}</Button>
        </Work>
      </Panel>
    );
  }

  return (
    <Panel label={words.title}>
      <PanelHead title={words.title} />
      <Work workRef={work}>
        <p>{words.help}</p>
        <p className="font-semibold">{words.check}</p>
        <TextField
          label={words.email}
          hint={words.emailHint}
          type="email"
          autoComplete="off"
          required
          maxLength={EMAIL_MOST}
          disabled={held}
          value={draft.email}
          problem={problems.email}
          onChange={event => edit({ email: event.target.value })}
        />
        <Reason value={draft.reason} problem={problems.reason} disabled={held} onChange={reason => edit({ reason })} />
      </Work>
      <Foot>
        <WriteProblem state={state} say={resetRefusal} />
        <div className="flex flex-wrap gap-3">
          <Button variant="second" disabled={held} onClick={cancel}>{en.hospitals.again.cancel}</Button>
          <Button className="flex-[1_1_300px]" disabled={state.kind === "sending"} onClick={press}>
            {state.kind === "sending" ? words.sending : state.kind === "no_answer" ? en.errors.tryAgain : words.send}
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">{words.footLine}</p>
      </Foot>
    </Panel>
  );
}

function Reason({ value, problem, disabled, onChange }: { value: string; problem?: string; disabled: boolean; onChange: (value: string) => void }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="font-semibold">{words.reason}</label>
      <textarea
        id={id}
        rows={3}
        required
        maxLength={REASON_MOST}
        value={value}
        disabled={disabled}
        aria-invalid={problem ? true : undefined}
        aria-describedby={[`${id}-hint`, problem && `${id}-problem`].filter(Boolean).join(" ")}
        className={cn("rounded-lg border border-input bg-card px-3.5 py-2.5 text-base text-foreground disabled:bg-muted", problem && "border-2 border-problem-foreground")}
        onChange={event => onChange(event.target.value)}
      />
      <p id={`${id}-hint`} className="text-sm text-muted-foreground">{words.reasonHint}</p>
      {problem && <p id={`${id}-problem`} data-problem className="text-sm font-semibold text-problem-foreground">{problem}</p>}
    </div>
  );
}
