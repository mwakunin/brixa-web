"use client";

import { useId } from "react";

import type { ReviewDraft } from "@/lib/appointments";

import { reviewBounds, reviewDay, reviewFields } from "@/lib/appointments";
import { printedWeekday } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

const words = en.consultation.review;

const field = "h-12 min-w-0 rounded-lg border border-input bg-card px-3.5 text-base text-foreground disabled:bg-muted";

/**
 * Review in a number of days, or on a day, at the clinic the patient is seen
 * in, beside the one button that books it (board 5). Empty, as it starts, it
 * books none. Each field shows the day the other gives; the day is said with
 * its weekday, for the doctor to tell the patient.
 */
export function ReviewIn({ review, today, clinic, held, problem, dateRef, onChange }: {
  review: ReviewDraft;
  today: string;
  clinic: string;
  held: boolean;
  /** What must be put right, once the button was pressed. */
  problem: string | null;
  /** The date field, whose half-typed day the press asks about. */
  dateRef: React.Ref<HTMLInputElement>;
  onChange: (review: ReviewDraft) => void;
}) {
  const id = useId();
  const shown = reviewFields(review, today);
  const found = reviewDay(review, today);
  const day = "day" in found ? found.day : null;
  const bounds = reviewBounds(today);
  const problemId = `${id}-problem`;
  const invalid = problem ? true : undefined;
  return (
    <fieldset className="flex min-w-0 flex-col gap-1.5">
      <legend className="sr-only">{words.group}</legend>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
        <label htmlFor={`${id}-days`} className="font-semibold">{words.label}</label>
        <input
          id={`${id}-days`}
          inputMode="numeric"
          autoComplete="off"
          value={shown.days}
          disabled={held}
          aria-describedby={[`${id}-unit`, problem && problemId].filter(Boolean).join(" ")}
          aria-invalid={invalid}
          onChange={event => onChange({ by: "days", typed: event.target.value })}
          className={cn(field, "w-[72px]", problem && review?.by !== "date" && "border-2 border-problem-foreground")}
        />
        <span id={`${id}-unit`}>{words.days}</span>
        <label htmlFor={`${id}-date`}>{words.orOn}</label>
        <input
          id={`${id}-date`}
          ref={dateRef}
          type="date"
          min={bounds.min}
          max={bounds.max}
          value={shown.date}
          disabled={held}
          aria-describedby={problem ? problemId : undefined}
          aria-invalid={invalid}
          onChange={event => onChange({ by: "date", typed: event.target.value })}
          className={cn(field, "w-[190px]", problem && review?.by === "date" && "border-2 border-problem-foreground")}
        />
        <span aria-live="polite" className={day ? "font-semibold" : "text-secondary-foreground"}>
          {day ? words.on(printedWeekday(day, today), clinic) : words.at(clinic)}
        </span>
      </div>
      {problem && <p id={problemId} data-problem className="text-sm font-semibold text-problem-foreground">{problem}</p>}
    </fieldset>
  );
}
