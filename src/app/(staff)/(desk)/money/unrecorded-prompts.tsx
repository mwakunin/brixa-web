"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef } from "react";

import type { PromptOutcome, UnrecordedPrompt } from "@/lib/payments";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { useBusinessDate } from "@/hooks/use-business-date";
import { dueKey, unmatchedKey } from "@/hooks/use-cashier";
import { unrecordedPromptsKey, useUnrecordedPrompts } from "@/hooks/use-payments";
import { hasAction, useOnceDone, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { ApiError, failureText, unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER } from "@/lib/api/repeat-safe";
import { printedSince } from "@/lib/dates";
import { formatKes } from "@/lib/money";
import { en } from "@/strings/en";

const words = en.money.prompts;

/** Recording a prompt's answer, by name (`useRepeatSafe`). */
export const recordAction = (id: string) => `record-prompt:${id}`;

/** What Safaricom said of a prompt: paid, and how much, or not paid. */
function said(prompt: UnrecordedPrompt): string {
  if (!prompt.paid)
    return words.notPaid;
  return prompt.amountCents === null ? words.paidBare : words.paid(formatKes(prompt.amountCents));
}

const codeOf = (prompt: UnrecordedPrompt) => (prompt.receiptNumber ? words.code(prompt.receiptNumber) : words.noCode);

/**
 * What Safaricom answered to prompts sent to a phone, which Brixa could not
 * record as it came, on the Money desk's right: each recorded here, once.
 * One pressed (`pressed`) stays on the screen after it leaves the list, to be
 * sent again until it is answered, and then with what it came to, as some
 * must still be matched at the cashier.
 */
export function UnrecordedPrompts({ pressed, onPress }: { pressed: UnrecordedPrompt[]; onPress: (prompt: UnrecordedPrompt) => void }) {
  const headingId = useId();
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => head.current?.focus(), []);
  const list = useUnrecordedPrompts();
  const listed = list.data ?? [];
  // Gone from the list with something still to show: what a press came to is forgotten once it was seen here and the panel left.
  const gone = pressed.filter(prompt => !listed.some(one => one.id === prompt.id) && hasAction(recordAction(prompt.id)));

  return (
    <section aria-labelledby={headingId} className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto rounded-xl border border-border bg-card px-6 py-5">
      <h1 ref={head} id={headingId} tabIndex={-1} className="text-name font-bold">{words.title}</h1>
      <p className="max-w-[620px] text-secondary-foreground">{words.help}</p>
      {list.isError && (
        <Alert variant="problem">
          <AlertDescription>{words.readFailed(failureText(list.error))}</AlertDescription>
          <Button variant="link" className="self-start" onClick={() => void list.refetch()}>{en.errors.tryAgain}</Button>
        </Alert>
      )}
      {/* Always there, so what it comes to say is read out. */}
      <p role="status" className="text-secondary-foreground empty:sr-only">
        {list.data ? gone.length + listed.length === 0 && words.none : !list.isError && words.checking}
      </p>
      {gone.length + listed.length > 0 && (
        <ul aria-labelledby={headingId} className="flex max-w-[1000px] flex-col gap-2">
          {[...gone, ...listed].map(prompt => (
            <Prompt key={prompt.id} prompt={prompt} onPress={() => onPress(prompt)} onRecorded={() => head.current?.focus({ preventScroll: true })} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** One prompt's answer, and recording it: repeat-safe, and the API records each once. Recorded, it says what it came to. */
function Prompt({ prompt, onPress, onRecorded }: { prompt: UnrecordedPrompt; onPress: () => void; onRecorded: () => void }) {
  const today = useBusinessDate();
  const queryClient = useQueryClient();
  const record = useRepeatSafe<null, PromptOutcome>(recordAction(prompt.id), async ({ key }, signal) => {
    try {
      const { outcome } = await unwrap(api.POST("/mpesa/unrecorded-callbacks/{id}/replay", { params: { path: { id: prompt.id } }, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
      void queryClient.invalidateQueries({ queryKey: unrecordedPromptsKey });
      if (outcome === "paid")
        void queryClient.invalidateQueries({ queryKey: dueKey });
      if (outcome === "queued")
        void queryClient.invalidateQueries({ queryKey: unmatchedKey });
      return outcome;
    }
    catch (error) {
      // Refused, most often as recorded by someone else: the list says so once read again.
      if (error instanceof ApiError && error.refusal.kind === "refused")
        void queryClient.invalidateQueries({ queryKey: unrecordedPromptsKey });
      throw error;
    }
  });
  const { state } = record;

  useOnceDone(state, onRecorded);

  if (state.kind === "done") {
    const { result } = state;
    return (
      <li>
        <Alert variant={result === "paid" || result === "failed" ? "done" : "caution"} role="status">
          <AlertTitle>{`${said(prompt)} · ${codeOf(prompt)}`}</AlertTitle>
          <AlertDescription>{words.outcomes[result]}</AlertDescription>
        </Alert>
      </li>
    );
  }

  return (
    <li className="flex flex-col gap-2 rounded-lg border border-border px-3.5 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="font-semibold">{said(prompt)}</span>
          <span className="text-sm text-muted-foreground">{`${codeOf(prompt)} · ${words.came(printedSince(new Date(prompt.receivedAt), today))}`}</span>
        </span>
        <Button
          variant="quiet"
          disabled={state.kind === "sending"}
          aria-label={state.kind === "ready" ? words.recordLabel(`${said(prompt)}, ${codeOf(prompt)}`) : undefined}
          onClick={() => {
            onPress();
            void record.press(null);
          }}
        >
          {state.kind === "sending" ? words.sending : state.kind === "no_answer" ? words.tryAgain : words.record}
        </Button>
      </div>
      <WriteProblem state={state} say={failureText} />
    </li>
  );
}
