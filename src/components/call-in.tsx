"use client";

import type { QueueEntry } from "@/lib/triage";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { failureText, unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER } from "@/lib/api/repeat-safe";
import { en } from "@/strings/en";

const words = en.queue;

/**
 * Calling a patient in (`POST /queue-entries/{id}/serve`): they are then
 * with this member of staff. Repeat-safe: with no answer, the press sends it
 * again under the same key.
 */
function useCallIn(entry: QueueEntry, onCalled: (entryId: string) => void) {
  const call = useRepeatSafe<{ entryId: string }, null>(`serve:${entry.entryId}`, async ({ key, body }, signal) => {
    await unwrap(api.POST("/queue-entries/{id}/serve", { params: { path: { id: body.entryId } }, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
    return null;
  });
  async function press() {
    const ended = await call.press({ entryId: entry.entryId });
    if (ended.kind === "done")
      onCalled(entry.entryId);
  }
  return { state: call.state, press };
}

/** Call in, beside a waiting patient in a queue. */
export function CallIn({ entry, onCalled }: { entry: QueueEntry; onCalled: (entryId: string) => void }) {
  const { state, press } = useCallIn(entry, onCalled);
  return (
    <span className="flex shrink-0 flex-col items-end gap-1">
      <Button variant="quiet" aria-label={state.kind === "ready" || state.kind === "done" ? words.callInWho(entry.patient.name) : undefined} disabled={state.kind === "sending"} onClick={() => void press()}>
        {state.kind === "sending" ? words.callingIn : state.kind === "no_answer" ? words.tryAgainCallIn : words.callIn}
      </Button>
      {state.kind === "refused" && <span role="alert" className="max-w-[220px] text-right text-sm font-semibold text-problem-foreground">{failureText(state.error)}</span>}
    </span>
  );
}

/** Call in the next patient, as the panel's one dark button once a patient has been sent on. */
export function CallInNext({ entry, onCalled }: { entry: QueueEntry; onCalled: (entryId: string) => void }) {
  const { state, press } = useCallIn(entry, onCalled);
  return (
    <>
      {state.kind === "no_answer" && (
        <Alert variant="problem">
          <AlertTitle>{en.writes.noAnswerTitle}</AlertTitle>
          <AlertDescription>{en.writes.noAnswer}</AlertDescription>
        </Alert>
      )}
      {state.kind === "refused" && (
        <Alert variant="problem">
          <AlertTitle>{en.writes.notDone}</AlertTitle>
          <AlertDescription>{failureText(state.error)}</AlertDescription>
        </Alert>
      )}
      <Button disabled={state.kind === "sending"} onClick={() => void press()}>
        {state.kind === "sending" ? words.callingIn : state.kind === "no_answer" ? words.tryAgainCallIn : words.callInWho(entry.patient.name)}
      </Button>
    </>
  );
}
