"use client";

import { useId } from "react";

import type { CancelReason, CancelTarget } from "@/lib/cancel-order";
import type { ReasonPick, ReasonProblem } from "@/lib/reasons";

import { ReasonChoice } from "@/components/reason-choice";
import { cancelReasons, cancelWhat } from "@/lib/cancel-order";
import { en } from "@/strings/en";

const words = en.consultation.cancelling;

/** The longest note that fits the API's one line of 200 with the longest reason before it. */
const NOTE_MAX = 150;

/**
 * Cancelling a test or a prescription (board 11b): why, one press each,
 * with words for Something else, and what to do about the paper the
 * patient may hold. The panel's foot cancels it, or keeps it.
 */
export function CancelBox({ target, patient, pick, problem, held, onChange, headingRef }: {
  target: CancelTarget;
  /** The patient's name, for what to do about the paper. */
  patient: string;
  pick: ReasonPick<CancelReason>;
  problem: ReasonProblem | null;
  /** Sent and waiting for its answer: shown as it was sent. */
  held: boolean;
  onChange: (pick: ReasonPick<CancelReason>) => void;
  headingRef: React.Ref<HTMLHeadingElement>;
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3.5 rounded-xl border-2 border-foreground px-5 py-4">
      <h2 id={headingId} ref={headingRef} tabIndex={-1} className="text-lg font-semibold">{words.ask(cancelWhat(target))}</h2>
      <ReasonChoice
        legend={words.why}
        options={cancelReasons(target.kind)}
        pick={pick}
        noteLabel={words.note}
        noteHint={words.noteHint}
        noteMax={NOTE_MAX}
        problem={problem && { kind: problem, text: problem === "choose" ? words.choose : words.say }}
        held={held}
        onChange={onChange}
      />
      <p className="text-secondary-foreground">{target.kind === "test" ? words.paperTest(patient) : words.paperPrescription(patient)}</p>
    </section>
  );
}
