"use client";

import { Check, CircleX } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import type { Sheet, SheetKind, SheetProblem } from "@/lib/load-sheets";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { failureText } from "@/lib/api/refusal";
import { blankSheet, readSheet, SHEETS, toPutRightFirst } from "@/lib/load-sheets";
import { grouped } from "@/lib/stores";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

const words = en.loadSheets;

/** The panel a sheet is loaded in, with its head. */
export function SheetPanel({ title, where, children }: { title: string; where: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-secondary px-6 py-3.5">
        <h1 className="text-name font-bold">{title}</h1>
        <span className="text-lg text-secondary-foreground">{where}</span>
      </div>
      {children}
    </section>
  );
}

/** The file field: the sheet chosen, read here, and the blank one to fill. Emptied as it is pressed, so the same file corrected is chosen again. While one is read, none is chosen: the one before is not there to load. */
export function SheetField({ kind, label, hint, sheet, problem, disabled, onSheet, onProblem }: {
  kind: SheetKind;
  label: string;
  hint: string;
  sheet: Sheet | null;
  problem: SheetProblem | null;
  disabled: boolean;
  onSheet: (sheet: Sheet | null) => void;
  onProblem: (problem: SheetProblem) => void;
}) {
  const id = useId();
  // The file chosen last: one before it, read more slowly, is not put in its place.
  const last = useRef<File>(null);

  async function choose(file: File | undefined) {
    if (!file)
      return;
    last.current = file;
    onSheet(null);
    const read = await readSheet(kind, file);
    if (last.current !== file)
      return;
    if ("sheet" in read)
      onSheet(read.sheet);
    else
      onProblem(read.problem);
  }

  return (
    <div className="flex flex-wrap items-start gap-x-6 gap-y-2">
      <div className="flex min-w-0 flex-[1_1_360px] flex-col gap-1.5">
        <label htmlFor={id} className="font-semibold">{label}</label>
        <input
          id={id}
          type="file"
          accept=".csv,text/csv"
          disabled={disabled}
          aria-describedby={[`${id}-hint`, problem && `${id}-problem`].filter(Boolean).join(" ")}
          aria-invalid={problem ? true : undefined}
          onClick={(event) => {
            event.currentTarget.value = "";
          }}
          onChange={event => void choose(event.target.files?.[0])}
          className={cn("min-h-12 w-full min-w-0 rounded-lg border border-input bg-card px-3 py-2.5 text-base text-foreground file:mr-3 file:rounded file:border file:border-input file:bg-muted file:px-3 file:font-semibold disabled:bg-muted", problem && "border-2 border-problem-foreground")}
        />
        <p id={`${id}-hint`} className="text-sm break-words text-muted-foreground">{sheet ? `${words.chosen(sheet.name)}. ${hint}` : hint}</p>
        {problem && <p id={`${id}-problem`} data-problem className="text-sm font-semibold text-problem-foreground">{problem === "too_long" && kind !== "items" ? words.tooLongOnce[kind] : words.fileProblems[problem]}</p>}
      </div>
      <a href={blankSheet(kind)} download={SHEETS[kind].file} className="flex min-h-11 items-center font-semibold text-link underline underline-offset-2 lg:mt-8">{words.blank}</a>
    </div>
  );
}

/** Where the check of the sheet stands: being made, not made, or what it found. */
export function CheckSaid({ check, sheet }: {
  check: { isFetching: boolean; error: Error | null; data?: { rows: { problems: string[] }[] }; refetch: () => unknown };
  sheet: Sheet | null;
}) {
  if (!sheet)
    return null;
  if (check.isFetching)
    return <p role="status" className="text-muted-foreground">{words.checkingSheet}</p>;
  if (check.error) {
    return (
      <Alert variant="problem">
        <AlertTitle>{words.checkFailed}</AlertTitle>
        <AlertDescription>{failureText(check.error)}</AlertDescription>
        <Button variant="link" className="self-start" onClick={() => void check.refetch()}>{en.errors.tryAgain}</Button>
      </Alert>
    );
  }
  if (!check.data)
    return null;
  const wrong = check.data.rows.filter(row => row.problems.length > 0).length;
  return wrong > 0
    ? (
        <Alert variant="problem">
          <AlertTitle>{words.toPutRight(wrong)}</AlertTitle>
          <AlertDescription>{words.toPutRightHelp}</AlertDescription>
        </Alert>
      )
    : (
        <Alert variant="done">
          <AlertTitle>{words.allReady(check.data.rows.length)}</AlertTitle>
        </Alert>
      );
}

/** The check in numbers, each said with what it counts: those of nothing are left out. */
export function Counts({ counts, children }: { counts: readonly (readonly [number, string])[]; children?: React.ReactNode }) {
  return (
    <p className="flex flex-wrap gap-x-5 gap-y-1">
      {counts.filter(([count]) => count > 0).map(([count, what]) => (
        <span key={what}>
          <strong>{grouped(count)}</strong>
          {` ${what}`}
        </span>
      ))}
      {children}
    </p>
  );
}

/** How many rows are drawn at once: a sheet may have thousands. */
const SHOWN = 100;

export interface Column { title: string; right?: boolean; /** Kept on one line, such as a batch number. */ whole?: boolean }

/** The sheet's rows as the check found them, those to put right first. Given a new `key` with each sheet, so it starts from the top. */
export function RowsTable<Row extends { row: number; problems: string[] }>({ rows, columns, cells }: {
  rows: readonly Row[];
  columns: readonly Column[];
  /** What each column says of a row, in their order. */
  cells: (row: Row) => React.ReactNode[];
}) {
  const captionId = useId();
  const [shown, setShown] = useState(SHOWN);
  const ordered = toPutRightFirst(rows);
  const left = ordered.length - shown;
  return (
    <div className="flex flex-col gap-2">
      <p id={captionId} className="text-sm text-muted-foreground">{words.caption}</p>
      {/* Wider than a tablet's panel, so the keyboard can scroll it too. */}
      <div role="region" aria-labelledby={captionId} tabIndex={0} className="overflow-x-auto">
        <table aria-labelledby={captionId} className="w-full border-collapse">
          <thead>
            <tr className="border-b border-border text-sm text-muted-foreground">
              {columns.map(column => <th key={column.title} scope="col" className={cn("py-2 pr-3 font-semibold whitespace-nowrap", column.right ? "text-right" : "text-left")}>{column.title}</th>)}
            </tr>
          </thead>
          <tbody>
            {ordered.slice(0, shown).map(row => (
              <tr key={row.row} className="border-b border-secondary align-top">
                {cells(row).map((cell, at) => <td key={columns[at].title} className={cn("py-2.5 pr-3", columns[at].right && "text-right", (columns[at].right || columns[at].whole) && "whitespace-nowrap")}>{cell}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {left > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="text-sm text-muted-foreground">{words.left(left)}</span>
          <Button variant="quiet" onClick={() => setShown(shown + SHOWN)}>{words.more(Math.min(left, SHOWN))}</Button>
        </div>
      )}
    </div>
  );
}

/** An item in the table: its name when the sheet or the list has one, and its code. */
export function ItemCell({ name, code }: { name: string | null; code: string }) {
  return (
    <>
      {name && <span className="block font-semibold">{name}</span>}
      <span className={name ? "block text-sm text-muted-foreground" : "font-semibold"}>{code}</span>
    </>
  );
}

/** What is wrong with a row, in the API's words, which name the sheet's column. */
export function Problems({ problems }: { problems: string[] }) {
  return (
    <ul className="flex flex-col gap-1">
      {problems.map(problem => (
        <li key={problem} className="flex items-start gap-1.5 text-problem-foreground">
          <CircleX aria-hidden="true" className="mt-0.5 size-[18px] shrink-0" strokeWidth={2.5} />
          <span className="min-w-0 break-words">{problem}</span>
        </li>
      ))}
    </ul>
  );
}

export function ReadyBadge({ children = words.readyRow }: { children?: React.ReactNode }) {
  return (
    <Badge kind="desk">
      <Check aria-hidden="true" strokeWidth={2.5} />
      {children}
    </Badge>
  );
}

/** The panel's head once its sheet is loaded, which takes the keyboard from the button that is gone. */
export function DoneTitle({ children }: { children: React.ReactNode }) {
  const head = useRef<HTMLParagraphElement>(null);
  useEffect(() => head.current?.focus(), []);
  return (
    <Alert variant="done">
      <p ref={head} tabIndex={-1} className="font-bold">{children}</p>
    </Alert>
  );
}

/** What loading came to, each fact under its name. */
export function Facts({ facts }: { facts: readonly (readonly [string, string])[] }) {
  return (
    <dl className="flex flex-wrap gap-x-10 gap-y-3">
      {facts.map(([name, value]) => (
        <div key={name}>
          <dt className="text-sm text-muted-foreground">{name}</dt>
          <dd className="text-lg font-semibold">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
