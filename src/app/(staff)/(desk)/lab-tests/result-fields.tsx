"use client";

import { useId } from "react";

import type { AgeUnit, Problems, RangeDraft, ResultDraft } from "@/lib/lab-tests";

import { Pressed } from "@/components/desk-panel";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import { AGE_UNITS, emptyAnswer, emptyRange, MOST, RESULT_KINDS, WHO } from "@/lib/lab-tests";
import { en } from "@/strings/en";

const words = en.labTests.result;

/** The list with the thing at `at` changed. */
const changed = <Thing,>(list: readonly Thing[], at: number, fields: Partial<Thing>): Thing[] => list.map((one, place) => (place === at ? { ...one, ...fields } : one));
const without = <Thing,>(list: readonly Thing[], at: number): Thing[] => list.filter((_, place) => place !== at);

/**
 * One result a test gives, as typed: what it measures and how it is given,
 * then a number's unit, usual ranges and critical limits, or a list's
 * answers. `at` is its place in the problems found.
 */
export function ResultFields({ draft, at, problems, held, kindFixed = false, onChange, onMoved }: {
  draft: ResultDraft;
  at: string;
  problems: Problems;
  held: boolean;
  /** Once set up, how a result is given never changes: said, not offered. */
  kindFixed?: boolean;
  onChange: (fields: Partial<ResultDraft>) => void;
  /** A range or answer was added or removed, so the problems found no longer point at the right ones. */
  onMoved: () => void;
}) {
  const id = useId();
  const problem = (place: string) => problems[`${at}.${place}`];
  const setRange = (place: number, fields: Partial<RangeDraft>) => onChange({ ranges: changed(draft.ranges, place, fields) });
  const move = (fields: Partial<ResultDraft>) => {
    onMoved();
    onChange(fields);
  };

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <TextField className="max-w-[460px]" label={words.name} hint={words.nameHint} required value={draft.name} maxLength={MOST.name} autoComplete="off" disabled={held} problem={problem("name")} onChange={event => onChange({ name: event.target.value })} />
      <div className="flex min-w-0 flex-col gap-2">
        <span id={`${id}-kind`} className="font-semibold">{words.kind}</span>
        {kindFixed && draft.kind
          ? (
              <>
                <p>{words.kinds[draft.kind]}</p>
                <p className="text-sm text-muted-foreground">{words.kindFixed}</p>
              </>
            )
          : (
              <div role="group" aria-labelledby={`${id}-kind`} className="flex flex-wrap gap-2">
                {RESULT_KINDS.map(kind => (
                  <Pressed key={kind} pressed={draft.kind === kind} disabled={held} describedBy={problem("kind") ? `${id}-kind-problem` : undefined} onClick={() => onChange({ kind })}>{words.kinds[kind]}</Pressed>
                ))}
              </div>
            )}
        {problem("kind") && <p id={`${id}-kind-problem`} data-problem className="text-sm font-semibold text-problem-foreground">{problem("kind")}</p>}
      </div>
      {draft.kind === "text" && <p className="text-secondary-foreground">{words.textHelp}</p>}
      {draft.kind === "numeric" && (
        <>
          <TextField className="max-w-[220px]" label={words.unit} hint={words.unitHint} value={draft.unit} maxLength={MOST.unit} autoComplete="off" disabled={held} onChange={event => onChange({ unit: event.target.value })} />
          <div role="group" aria-labelledby={`${id}-ranges`} className="flex min-w-0 flex-col gap-3">
            <span id={`${id}-ranges`} className="font-semibold">{words.ranges}</span>
            <p className="text-sm text-muted-foreground">{words.rangesHint}</p>
            {draft.ranges.map((range, place) => (
              <RangeFields
                key={place}
                range={range}
                place={place}
                problem={field => problem(`ranges.${place}.${field}`)}
                held={held}
                onChange={fields => setRange(place, fields)}
                onRemove={() => move({ ranges: without(draft.ranges, place) })}
              />
            ))}
            {draft.ranges.length < MOST.ranges && <Button variant="quiet" className="self-start" disabled={held} onClick={() => move({ ranges: [...draft.ranges, emptyRange()] })}>{words.addRange}</Button>}
          </div>
          <div role="group" aria-labelledby={`${id}-critical`} className="flex min-w-0 flex-col gap-3">
            <span id={`${id}-critical`} className="font-semibold">{words.critical}</span>
            <p className="text-sm text-muted-foreground">{words.criticalHint}</p>
            <div className="flex flex-wrap items-start gap-4">
              <TextField className="w-[180px]" label={words.criticalLow} inputMode="decimal" value={draft.criticalLow} autoComplete="off" disabled={held} problem={problem("criticalLow")} onChange={event => onChange({ criticalLow: event.target.value })} />
              <TextField className="w-[180px]" label={words.criticalHigh} inputMode="decimal" value={draft.criticalHigh} autoComplete="off" disabled={held} problem={problem("criticalHigh")} onChange={event => onChange({ criticalHigh: event.target.value })} />
            </div>
          </div>
        </>
      )}
      {draft.kind === "choice" && (
        <div role="group" aria-labelledby={`${id}-answers`} className="flex min-w-0 flex-col gap-3">
          <span id={`${id}-answers`} className="font-semibold">{words.answers}</span>
          <p className="text-sm text-muted-foreground">{words.answersHint}</p>
          {draft.answers.map((answer, place) => (
            <div key={place} className="flex flex-wrap items-end gap-x-3 gap-y-2">
              <TextField className="flex-[0_1_300px]" label={words.answer(place + 1)} value={answer.text} maxLength={MOST.answer} autoComplete="off" disabled={held} problem={problem(`answers.${place}`)} onChange={event => onChange({ answers: changed(draft.answers, place, { text: event.target.value }) })} />
              <label className="flex min-h-12 items-center gap-2.5 font-semibold">
                <input type="checkbox" aria-label={words.notNormalOne(place + 1)} checked={answer.notNormal} disabled={held} onChange={event => onChange({ answers: changed(draft.answers, place, { notNormal: event.target.checked }) })} className="size-5 accent-selected" />
                {words.notNormal}
              </label>
              {draft.answers.length > 2 && <Button variant="link" className="min-h-12" disabled={held} onClick={() => move({ answers: without(draft.answers, place) })}>{words.removeAnswer(place + 1)}</Button>}
            </div>
          ))}
          {draft.answers.length < MOST.answers && <Button variant="quiet" className="self-start" disabled={held} onClick={() => move({ answers: [...draft.answers, emptyAnswer()] })}>{words.addAnswer}</Button>}
        </div>
      )}
    </div>
  );
}

/** One usual range: for whom, from which age up to which, and its lowest and highest. */
function RangeFields({ range, place, problem, held, onChange, onRemove }: {
  range: RangeDraft;
  place: number;
  problem: (field: "who" | "from" | "to" | "low" | "high") => string | undefined;
  held: boolean;
  onChange: (fields: Partial<RangeDraft>) => void;
  onRemove: () => void;
}) {
  const id = useId();
  return (
    <fieldset className="flex min-w-0 flex-col gap-3 rounded-lg border border-border px-4 pt-1 pb-3">
      <legend className="px-1 font-semibold">{words.range(place + 1)}</legend>
      <div role="group" aria-label={words.rangeFor} className="flex flex-wrap gap-2">
        {WHO.map(who => (
          <Pressed key={who} pressed={range.who === who} disabled={held} describedBy={problem("who") ? `${id}-who` : undefined} onClick={() => onChange({ who })}>{en.labTests.who[who]}</Pressed>
        ))}
      </div>
      {problem("who") && <p id={`${id}-who`} data-problem className="text-sm font-semibold text-problem-foreground">{problem("who")}</p>}
      <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
        <AgeField label={words.from} hint={words.fromHint} count={range.from} unit={range.fromUnit} problem={problem("from")} held={held} onCount={from => onChange({ from })} onUnit={fromUnit => onChange({ fromUnit })} />
        <AgeField label={words.to} hint={words.toHint} count={range.to} unit={range.toUnit} problem={problem("to")} held={held} onCount={to => onChange({ to })} onUnit={toUnit => onChange({ toUnit })} />
      </div>
      <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
        <TextField className="w-[232px]" label={words.low} inputMode="decimal" value={range.low} autoComplete="off" disabled={held} problem={problem("low")} onChange={event => onChange({ low: event.target.value })} />
        <TextField className="w-[232px]" label={words.high} inputMode="decimal" value={range.high} autoComplete="off" disabled={held} problem={problem("high")} onChange={event => onChange({ high: event.target.value })} />
      </div>
      <Button variant="link" className="self-start" disabled={held} onClick={onRemove}>{words.removeRange(place + 1)}</Button>
    </fieldset>
  );
}

/** An age and what it is given in, side by side. */
function AgeField({ label, hint, count, unit, problem, held, onCount, onUnit }: { label: string; hint: string; count: string; unit: AgeUnit; problem?: string; held: boolean; onCount: (count: string) => void; onUnit: (unit: AgeUnit) => void }) {
  return (
    <div className="flex w-[232px] items-start gap-2">
      <TextField className="min-w-0 flex-1" label={label} hint={hint} inputMode="numeric" value={count} autoComplete="off" disabled={held} problem={problem} onChange={event => onCount(event.target.value)} />
      <select
        aria-label={words.ageUnit(label)}
        value={unit}
        disabled={held}
        onChange={event => onUnit(event.target.value as AgeUnit)}
        className="mt-[30px] h-12 min-w-0 rounded-lg border border-input bg-card px-2.5 text-base text-foreground disabled:bg-muted"
      >
        {AGE_UNITS.map(one => <option key={one} value={one}>{en.labTests.ageUnits[one]}</option>)}
      </select>
    </div>
  );
}
