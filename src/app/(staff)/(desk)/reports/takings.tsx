"use client";

import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { Days } from "@/lib/controlled-drugs";
import type { Choice, DaysProblem, Takings } from "@/lib/reports";

import { Foot, HowItWorks, Pressed, showFirstProblem, Work } from "@/components/desk-panel";
import { useWorking } from "@/components/facility-gate";
import { TextField } from "@/components/text-field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useBusinessDate } from "@/hooks/use-business-date";
import { useTakings } from "@/hooks/use-reports";
import { failureText } from "@/lib/api/refusal";
import { clockTime } from "@/lib/dates";
import { CHOICES, daysChecked, daysOf, daysSaid, takingsFile, takingsFileName } from "@/lib/reports";
import { en } from "@/strings/en";

import { TakingsFigures } from "./takings-figures";
import { TakingsSheet } from "./takings-sheet";

const words = en.reports;

/**
 * The takings for the days chosen: today's when the desk opens. Each read is
 * audited, so the takings are read when days are chosen, or chosen again,
 * and days typed are read only once Show these days is pressed.
 */
export function TakingsReport() {
  const { facility } = useWorking();
  const today = useBusinessDate();
  const head = useRef<HTMLHeadingElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const [choice, setChoice] = useState<Choice>("today");
  const [shown, setShown] = useState<Days>(() => daysOf("today", today));
  const [typed, setTyped] = useState<Days>(() => daysOf("month", today));
  const [problems, setProblems] = useState<Partial<Record<keyof Days, DaysProblem>>>({});
  const [printed, setPrinted] = useState<{ takings: Takings; at: Date } | null>(null);
  const takings = useTakings(shown);
  // After a read that failed, the takings read before are not shown, printed or saved as if just read.
  const current = takings.isError ? undefined : takings.data;
  useEffect(() => head.current?.focus(), []);

  /** Reads these days: again, when they are the days shown. */
  function read(days: Days) {
    setPrinted(null);
    if (days.from === shown.from && days.to === shown.to)
      void takings.refetch();
    else
      setShown(days);
  }

  function choose(chosen: Choice) {
    setChoice(chosen);
    setProblems({});
    if (chosen !== "other")
      read(daysOf(chosen, today));
  }

  function show(event: React.FormEvent) {
    event.preventDefault();
    const found = daysChecked(typed, today);
    flushSync(() => setProblems(found));
    if (Object.keys(found).length > 0) {
      showFirstProblem(form.current);
      return;
    }
    read(typed);
  }

  function print() {
    if (!current)
      return;
    flushSync(() => setPrinted({ takings: current, at: new Date() }));
    window.print();
  }

  function save() {
    if (!current)
      return;
    const file = new Blob([takingsFile(current, facility.name, today)], { type: "text/csv;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(file);
    link.download = takingsFileName(current);
    link.click();
    URL.revokeObjectURL(link.href);
  }

  /** The choice pressed, while it still means the days shown: after midnight, Today no longer does. */
  function pressed(one: Choice) {
    if (one !== choice || one === "other")
      return one === choice;
    const days = daysOf(one, today);
    return days.from === shown.from && days.to === shown.to;
  }

  function day(which: keyof Days, label: string) {
    const problem = problems[which];
    return (
      <TextField
        className="min-w-[180px] flex-1"
        type="date"
        label={label}
        max={today}
        value={typed[which]}
        problem={problem && words.dayProblems[problem]}
        onChange={(event) => {
          setTyped({ ...typed, [which]: event.target.value });
          setProblems({});
        }}
      />
    );
  }

  const ready = current !== undefined && !takings.isFetching;

  return (
    <section aria-label={words.takings} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-secondary px-6 py-3.5">
        <h1 ref={head} tabIndex={-1} className="text-title font-bold">{words.takings}</h1>
        <span className="text-lg text-secondary-foreground">{daysSaid(shown, today)}</span>
      </div>
      <Work>
        <fieldset className="flex min-w-0 flex-col">
          <legend className="pb-2.5 text-lg font-semibold">{words.whichDays}</legend>
          <div className="flex flex-wrap gap-2">
            {CHOICES.map(one => (
              <Pressed key={one} pressed={pressed(one)} disabled={takings.isFetching} onClick={() => choose(one)}>
                {words.choices[one]}
              </Pressed>
            ))}
          </div>
        </fieldset>
        {choice === "other" && (
          <form ref={form} noValidate onSubmit={show} className="flex flex-wrap items-start gap-4">
            {day("from", words.firstDay)}
            {day("to", words.lastDay)}
            <Button type="submit" variant="quiet" className="min-h-12 lg:mt-[30px]" disabled={takings.isFetching}>{words.show}</Button>
          </form>
        )}
        {takings.isFetching && <p role="status" className="text-muted-foreground">{words.reading}</p>}
        {takings.isError && !takings.isFetching && (
          <Alert variant="problem">
            <AlertDescription>{words.readFailed(failureText(takings.error))}</AlertDescription>
            <Button variant="link" className="self-start" onClick={() => void takings.refetch()}>{en.errors.tryAgain}</Button>
          </Alert>
        )}
        {current && (
          <>
            <TakingsFigures takings={current} today={today} />
            <p className="text-secondary-foreground">{words.workedOut(clockTime(new Date(takings.dataUpdatedAt)))}</p>
          </>
        )}
        <HowItWorks lines={words.how} />
      </Work>
      <Foot>
        <div className="flex flex-wrap gap-3">
          <Button className="flex-[1_1_300px]" disabled={!ready} onClick={print}>{words.print}</Button>
          <Button variant="second" className="flex-[0_1_260px]" disabled={!ready} onClick={save}>{words.save}</Button>
        </div>
        <p className="text-sm text-muted-foreground">{words.noPatient}</p>
      </Foot>
      {printed && <TakingsSheet takings={printed.takings} at={printed.at} today={today} />}
    </section>
  );
}
