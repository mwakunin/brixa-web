"use client";

import { useId } from "react";

import { useWorking } from "@/components/facility-gate";
import { Button } from "@/components/ui/button";
import { useStaffNames } from "@/hooks/use-staff";
import { failureText } from "@/lib/api/refusal";
import { othersThan } from "@/lib/staff";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

const words = en.staffChoice;

/**
 * One member of staff here, chosen by name: a witness to a controlled drug,
 * or who checked a delivery. Never the person choosing, whom the API refuses.
 * The names are read when it is first shown.
 */
export function StaffChoice({ label, hint, value, onChange, problem, disabled = false, selectRef, autoFocus = false }: {
  label: string;
  hint?: string;
  /** The membership chosen, or "" for none. */
  value: string;
  onChange: (membershipId: string) => void;
  /** What must be put right here, read out with the field. */
  problem?: string;
  disabled?: boolean;
  selectRef?: React.Ref<HTMLSelectElement>;
  /** Whether it takes the keyboard as it is shown. */
  autoFocus?: boolean;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const problemId = `${id}-problem`;
  const { facility } = useWorking();
  const staff = useStaffNames();
  const choices = staff.data ? othersThan(staff.data, facility.membershipId) : [];
  const describedBy = [hint && hintId, problem && problemId].filter(Boolean).join(" ") || undefined;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="font-semibold">{label}</label>
      <select
        // It cannot take the keyboard until the names are read: it is made again then.
        key={staff.data ? "read" : "reading"}
        id={id}
        autoFocus={autoFocus}
        ref={selectRef}
        value={value}
        disabled={disabled || !staff.data}
        aria-describedby={describedBy}
        aria-invalid={problem ? true : undefined}
        onChange={event => onChange(event.target.value)}
        className={cn("h-12 max-w-[420px] min-w-0 rounded-lg border border-input bg-card px-3 text-base text-foreground disabled:bg-muted", problem && "border-2 border-problem-foreground")}
      >
        <option value="">{staff.isPending ? words.reading : words.choose}</option>
        {choices.map(one => <option key={one.id} value={one.id}>{one.name}</option>)}
      </select>
      {hint && <p id={hintId} className="text-sm text-muted-foreground">{hint}</p>}
      {problem && <p id={problemId} data-problem className="text-sm font-semibold text-problem-foreground">{problem}</p>}
      {staff.data && choices.length === 0 && <p className="max-w-[420px] text-sm font-semibold">{words.nobodyElse}</p>}
      {staff.error !== null && (
        <p className="flex flex-wrap items-center gap-x-3 text-sm text-problem-foreground">
          {words.failed(failureText(staff.error))}
          <Button variant="link" onClick={() => void staff.refetch()}>{en.errors.tryAgain}</Button>
        </p>
      )}
    </div>
  );
}
