"use client";

import { useId } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

/** One part of a desk's list, with how much work it holds. */
export function Part({ title, count, lead = null, children }: {
  title: string;
  count: number;
  /** What comes between the heading and the work, such as a field to find some of it. */
  lead?: React.ReactNode;
  children: React.ReactNode;
}) {
  const id = useId();
  return (
    <>
      <h2 id={id} className="pt-2 text-lg font-semibold first:pt-0">
        {title}
        <span className="font-normal text-muted-foreground">{` ${count}`}</span>
      </h2>
      {lead}
      {count === 0
        ? <p className="text-muted-foreground">{en.desk.nothing}</p>
        : <ul aria-labelledby={id} className="flex flex-col gap-2">{children}</ul>}
    </>
  );
}

/** One piece of work: whose it is and what, and a button that opens it on the right. The one open is marked, with no button. */
export function Row({ chosen, name, line, badges = null, note = null, action, actionLabel, onChoose }: {
  chosen: boolean;
  name: string;
  line: string;
  badges?: React.ReactNode;
  note?: string | null;
  action: string;
  actionLabel: string;
  onChoose: () => void;
}) {
  return (
    <li
      aria-current={chosen ? "true" : undefined}
      className={cn(
        "flex items-center justify-between gap-3 rounded-lg px-3.5 py-2.5",
        chosen ? "border-2 border-selected bg-selected-tint" : "border border-border",
      )}
    >
      <span className="flex min-w-0 flex-col items-start gap-0.5">
        <span className={chosen ? "font-bold" : "font-semibold"}>{name}</span>
        <span className={cn("text-sm", chosen ? "text-foreground" : "text-muted-foreground")}>{line}</span>
        {note && <span className="text-sm text-muted-foreground">{note}</span>}
        {badges && <span className="flex flex-wrap gap-1.5 pt-0.5 empty:hidden">{badges}</span>}
      </span>
      {!chosen && <Button variant="quiet" aria-label={actionLabel} onClick={onChoose}>{action}</Button>}
    </li>
  );
}
