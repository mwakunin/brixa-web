"use client";

import { useId } from "react";

import type { ReasonPick, ReasonProblem } from "@/lib/reasons";

import { Pressed } from "@/components/desk-panel";
import { TextField } from "@/components/text-field";

/**
 * Why, in one press from a list, with a line to type: needed for Other,
 * kept with any other choice (the Rules board). A problem is read out with
 * the choices, or with the line, whichever must be put right.
 */
export function ReasonChoice<Code extends string>({ legend, options, pick, noteLabel, noteHint, noteMax, problem, held = false, onChange }: {
  legend: string;
  options: readonly { value: Code; label: string }[];
  pick: ReasonPick<Code>;
  noteLabel: string;
  noteHint?: string;
  /** The longest line the API takes, less what goes before it. */
  noteMax: number;
  problem?: { kind: ReasonProblem; text: string } | null;
  /** While what was sent waits for its answer: shown, not changed. */
  held?: boolean;
  onChange: (pick: ReasonPick<Code>) => void;
}) {
  const id = useId();
  const problemId = `${id}-problem`;
  const choose = problem?.kind === "choose" ? problem.text : undefined;
  return (
    // The rule above is the wrapper's: a fieldset's own border runs through its legend.
    <div className="border-t border-secondary pt-[18px]">
      <fieldset disabled={held} className="flex min-w-0 flex-col gap-3">
        <legend className="pb-2 text-lg font-semibold">{legend}</legend>
        <div className="flex flex-wrap gap-2">
          {options.map(option => (
            <Pressed
              key={option.value}
              pressed={pick.code === option.value}
              describedBy={choose ? problemId : undefined}
              onClick={() => onChange({ ...pick, code: option.value })}
            >
              {option.label}
            </Pressed>
          ))}
        </div>
        {choose && <p id={problemId} data-problem className="text-sm font-semibold text-problem-foreground">{choose}</p>}
        <TextField
          label={noteLabel}
          hint={noteHint}
          value={pick.note}
          maxLength={noteMax}
          problem={problem?.kind === "say" ? problem.text : undefined}
          onChange={event => onChange({ ...pick, note: event.target.value })}
          className="max-w-[640px]"
        />
      </fieldset>
    </div>
  );
}
