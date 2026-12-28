import { useId } from "react";

import { Pressed } from "@/components/desk-panel";
import { LEVELS } from "@/lib/hospitals";
import { en } from "@/strings/en";

const words = en.hospitals.form;

/** A hospital's KEPH level, one pressed of six. */
export function LevelChoice({ level, problem, disabled, onChange }: { level: number | null; problem?: string; disabled: boolean; onChange: (level: number) => void }) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} aria-describedby={problem ? `${id}-problem` : undefined} className="flex flex-col gap-1.5">
      <span id={id} className="font-semibold">{words.level}</span>
      <div className="flex flex-wrap gap-2">
        {LEVELS.map(one => <Pressed key={one} pressed={one === level} disabled={disabled} onClick={() => onChange(one)}>{words.levelOf(one)}</Pressed>)}
      </div>
      {problem && <p id={`${id}-problem`} data-problem className="text-sm font-semibold text-problem-foreground">{problem}</p>}
    </div>
  );
}
