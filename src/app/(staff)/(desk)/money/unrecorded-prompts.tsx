"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import type { PromptOutcome, UnrecordedPrompt } from "@/lib/payments";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { useBusinessDate } from "@/hooks/use-business-date";
import { unrecordedPromptsKey, useUnrecordedPrompts } from "@/hooks/use-payments";
import { useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { ApiError, failureText, unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER } from "@/lib/api/repeat-safe";
import { printedSince } from "@/lib/dates";
import { formatKes } from "@/lib/money";
import { en } from "@/strings/en";

const words = en.money.prompts;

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
 * What each came to stays on the screen after it leaves the list, as some
 * must still be matched at the cashier.
 */
export function UnrecordedPrompts() {
  const headingId = useId();
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => head.current?.focus(), []);
  const list = useUnrecordedPrompts();
  const [recorded, setRecorded] = useState<{ prompt: UnrecordedPrompt; outcome: PromptOutcome }[]>([]);

  return (
    <section aria-labelledby={headingId} className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto rounded-xl border border-border bg-card px-6 py-5">
      <h1 ref={head} id={headingId} tabIndex={-1} className="text-name font-bold">{words.title}</h1>
      <p className="max-w-[620px] text-secondary-foreground">{words.help}</p>
      {recorded.map(({ prompt, outcome }) => (
        <Alert key={prompt.id} variant={outcome === "paid" || outcome === "failed" ? "done" : "caution"} className="max-w-[1000px]">
          <AlertTitle>{`${said(prompt)} · ${codeOf(prompt)}`}</AlertTitle>
          <AlertDescription>{words.outcomes[outcome]}</AlertDescription>
        </Alert>
      ))}
      {list.isError && (
        <Alert variant="problem">
          <AlertDescription>{words.readFailed(failureText(list.error))}</AlertDescription>
          <Button variant="link" className="self-start" onClick={() => void list.refetch()}>{en.errors.tryAgain}</Button>
        </Alert>
      )}
      {!list.data && !list.isError && <p role="status" className="text-muted-foreground">{words.checking}</p>}
      {list.data && (list.data.length === 0
        ? <p className="text-secondary-foreground">{words.none}</p>
        : (
            <ul aria-labelledby={headingId} className="flex max-w-[1000px] flex-col gap-2">
              {list.data.map(prompt => (
                <Prompt
                  key={prompt.id}
                  prompt={prompt}
                  onRecorded={(outcome) => {
                    setRecorded(known => [...known, { prompt, outcome }]);
                    head.current?.focus({ preventScroll: true });
                  }}
                />
              ))}
            </ul>
          ))}
    </section>
  );
}

/** One prompt's answer, and recording it: repeat-safe, and the API records each once. */
function Prompt({ prompt, onRecorded }: { prompt: UnrecordedPrompt; onRecorded: (outcome: PromptOutcome) => void }) {
  const today = useBusinessDate();
  const queryClient = useQueryClient();
  const record = useRepeatSafe<null, PromptOutcome>(`record-prompt:${prompt.id}`, async ({ key }, signal) => {
    try {
      const { outcome } = await unwrap(api.POST("/mpesa/unrecorded-callbacks/{id}/replay", { params: { path: { id: prompt.id } }, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
      void queryClient.invalidateQueries({ queryKey: unrecordedPromptsKey });
      return outcome;
    }
    catch (error) {
      // Refused, most often as recorded by someone else: the list says so once read again. With no answer it is left
      // as it is, so the prompt stays, with Try again, to say what it comes to.
      if (error instanceof ApiError && error.refusal.kind === "refused")
        void queryClient.invalidateQueries({ queryKey: unrecordedPromptsKey });
      throw error;
    }
  });
  const { state } = record;

  async function press() {
    const ended = await record.press(null);
    if (ended.kind === "done")
      onRecorded(ended.result);
  }

  return (
    <li className="flex flex-col gap-2 rounded-lg border border-border px-3.5 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="font-semibold">{said(prompt)}</span>
          <span className="text-sm text-muted-foreground">{`${codeOf(prompt)} · ${words.came(printedSince(new Date(prompt.receivedAt), today))}`}</span>
        </span>
        {/* Recorded: it leaves the list once that is read again. */}
        {state.kind !== "done" && (
          <Button variant="quiet" disabled={state.kind === "sending"} aria-label={state.kind === "ready" ? words.recordLabel(`${said(prompt)}, ${codeOf(prompt)}`) : undefined} onClick={() => void press()}>
            {state.kind === "sending" ? words.sending : state.kind === "no_answer" ? words.tryAgain : words.record}
          </Button>
        )}
      </div>
      <WriteProblem state={state} say={failureText} />
    </li>
  );
}
