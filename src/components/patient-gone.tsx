"use client";

import type { Left } from "@/lib/left-unseen";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { failureText, unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER } from "@/lib/api/repeat-safe";
import { en } from "@/strings/en";

const words = en.leftUnseen;

/** A patient called in who had gone, marked as having left: what the desk's Done says. */
export interface Gone {
  entryId: string;
  name: string;
  left: Left;
}

/**
 * The action that marks the patient of a queue turn as having left, by its name: for a desk to find it again once shown
 * again. Of the turn, not the visit: a visit kept open by the mark may join a queue again, and its new turn is asked afresh.
 */
export const goneAction = (encounterId: string, entryId: string) => `left:${encounterId}:${entryId}`;

/**
 * Marking a patient called in who has not come as having left without
 * being seen (`POST /encounters/{id}/left-unseen`), from triage or the
 * clinic (board 12c). Repeat-safe: with no answer, the press sends it again
 * under the same key. The API refuses once something was recorded for the
 * patient since the call: they were seen.
 */
export function useMarkGone(encounterId: string, entryId: string) {
  return useRepeatSafe<{ encounterId: string }, Left>(goneAction(encounterId, entryId), async ({ key, body }, signal) =>
    unwrap(api.POST("/encounters/{id}/left-unseen", { params: { path: { id: body.encounterId } }, headers: { [IDEMPOTENCY_HEADER]: key }, signal })));
}

/**
 * The panel's foot while asking whether the patient has gone: call once
 * more, then mark them, or go back to them. While the mark waits for its
 * answer, the only way on is Try again. `first` is what the desk must save
 * before the visit closes and could not, said with why. While the desk saves
 * it (`preparing`), the press is under way: nothing is offered but to wait.
 */
export function GoneFoot({ name, gone, onPress, onBack, mainRef, first = null, preparing = false }: {
  name: string;
  gone: ReturnType<typeof useMarkGone>;
  onPress: () => void;
  onBack: () => void;
  mainRef: React.Ref<HTMLButtonElement>;
  first?: { title: string; why: string } | null;
  preparing?: boolean;
}) {
  const { state } = gone;
  const waiting = preparing || state.kind === "sending" || state.kind === "no_answer";
  return (
    <>
      <Alert variant="caution">
        <AlertDescription>
          <strong>{words.goneCall(name)}</strong>
          {words.goneCallRest}
        </AlertDescription>
      </Alert>
      {state.kind === "no_answer" && (
        <Alert variant="problem">
          <AlertTitle>{en.writes.noAnswerTitle}</AlertTitle>
          <AlertDescription>{en.writes.noAnswer}</AlertDescription>
        </Alert>
      )}
      {first && (
        <Alert variant="problem">
          <AlertTitle>{first.title}</AlertTitle>
          <AlertDescription>{first.why}</AlertDescription>
        </Alert>
      )}
      {state.kind === "refused" && (
        <Alert variant="problem">
          <AlertTitle>{words.notMarked}</AlertTitle>
          <AlertDescription>{failureText(state.error)}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap gap-3">
        <Button ref={mainRef} className="flex-[999_1_300px]" disabled={preparing || state.kind === "sending"} onClick={onPress}>
          {preparing || state.kind === "sending" ? words.marking : state.kind === "no_answer" ? words.tryAgainGone(name) : words.markGone(name)}
        </Button>
        {!waiting && <Button variant="second" className="flex-[1_1_auto]" onClick={onBack}>{words.notGone(name)}</Button>}
      </div>
      <p className="text-sm text-muted-foreground">{words.underGone}</p>
    </>
  );
}
