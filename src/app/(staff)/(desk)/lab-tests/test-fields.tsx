"use client";

import { useId } from "react";

import type { SpecimenType } from "@/lib/lab-tests";
import type { Category } from "@/lib/staff";

import { Pressed } from "@/components/desk-panel";
import { SPECIMENS } from "@/lib/lab-tests";
import { en } from "@/strings/en";

const words = en.labTests;

const CATEGORIES = ["hiv", "mental_health", "gbv", "reproductive_health"] as const satisfies readonly Category[];

/** What is taken from the patient, one of a few. */
export function SpecimenChoice({ chosen, held, problem, onChoose }: { chosen: SpecimenType | null; held: boolean; problem?: string; onChoose: (specimen: SpecimenType) => void }) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <span id={id} className="text-lg font-semibold">{words.specimen}</span>
      <div role="group" aria-labelledby={id} className="flex flex-wrap gap-2">
        {SPECIMENS.map(specimen => (
          <Pressed key={specimen} pressed={chosen === specimen} disabled={held} describedBy={problem ? `${id}-problem` : undefined} onClick={() => onChoose(specimen)}>{words.specimens[specimen]}</Pressed>
        ))}
      </div>
      {problem && <p id={`${id}-problem`} data-problem className="text-sm font-semibold text-problem-foreground">{problem}</p>}
    </div>
  );
}

/** Whether the test is private, and whose records it belongs to. */
export function PrivateChoice({ chosen, held, takenOff = false, onChoose }: { chosen: Category | null; held: boolean; /** Whether a mark the test has now would be taken off. */ takenOff?: boolean; onChoose: (category: Category | null) => void }) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <span id={id} className="text-lg font-semibold">{words.private}</span>
      <div role="group" aria-labelledby={id} className="flex flex-wrap gap-2">
        <Pressed pressed={chosen === null} disabled={held} onClick={() => onChoose(null)}>{words.notPrivate}</Pressed>
        {CATEGORIES.map(category => (
          <Pressed key={category} pressed={chosen === category} disabled={held} onClick={() => onChoose(category)}>{en.staffDesk.member.categories[category]}</Pressed>
        ))}
      </div>
      <p className="text-sm text-muted-foreground">{words.privateHint}</p>
      {takenOff && <p role="status" className="font-semibold">{words.privateOff}</p>}
    </div>
  );
}
