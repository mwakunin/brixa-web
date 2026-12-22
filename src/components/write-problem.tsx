import type { WriteState } from "@/lib/api/repeat-safe";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { storesRefusal } from "@/lib/stores";
import { en } from "@/strings/en";

/** What a write came to when it was not done: no answer yet, or refused, in the API's words. */
export function WriteProblem({ state, title = en.writes.notDone }: { state: WriteState<unknown, unknown>; title?: string }) {
  if (state.kind !== "no_answer" && state.kind !== "refused")
    return null;
  return (
    <Alert variant="problem">
      <AlertTitle>{state.kind === "no_answer" ? en.writes.noAnswerTitle : title}</AlertTitle>
      <AlertDescription>{state.kind === "no_answer" ? en.writes.noAnswer : storesRefusal(state.error)}</AlertDescription>
    </Alert>
  );
}
