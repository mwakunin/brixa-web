"use client";

import { Check, Package } from "lucide-react";

import type { Dispense, Prescription, Waiting } from "@/lib/pharmacy";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { allergiesShown } from "@/lib/consultation";
import { flagged } from "@/lib/pharmacy";
import { en } from "@/strings/en";

const words = en.pharmacy;

/** Whether what was prepared is paid for, or is not and need not be waited for. */
export function PaidBadge({ dispense: { unpaid, payLater } }: { dispense: Pick<Dispense, "unpaid" | "payLater"> }) {
  if (payLater)
    return <Badge kind="desk">{words.payLater[payLater]}</Badge>;
  return unpaid
    ? <Badge kind="desk">{words.notPaid}</Badge>
    : <Badge kind="desk"><Check aria-hidden="true" />{words.paid}</Badge>;
}

/** How many of a prescription's medicines the shelf is out of, or low on. */
export function StockBadges({ waiting }: { waiting: Waiting }) {
  const { out, low } = flagged(waiting);
  return (
    <>
      {out > 0 && <Badge kind="desk"><Package aria-hidden="true" />{words.outOfStock(out)}</Badge>}
      {low > 0 && <Badge kind="desk"><Package aria-hidden="true" />{words.runningLow(low)}</Badge>}
    </>
  );
}

/** The patient's allergies on record: those found, none known, or nobody has asked. */
export function Allergies({ allergies }: { allergies: Prescription["allergies"] }) {
  const shown = allergiesShown(allergies);
  return (
    <>
      {`${words.allergiesLabel} `}
      <strong className="text-foreground">{shown.kind === "found" ? shown.lines.join(", ") : shown.kind === "none_known" ? words.allergiesNone : words.allergiesNotAsked}</strong>
      .
    </>
  );
}

/** No answer came to what was pressed: it may or may not have been done. */
export function NoAnswer() {
  return (
    <Alert variant="problem">
      <AlertTitle>{en.writes.noAnswerTitle}</AlertTitle>
      <AlertDescription>{en.writes.noAnswer}</AlertDescription>
    </Alert>
  );
}

/** Something not done, and why, beside the main button. */
export function Problem({ title, children }: { title?: string; children: React.ReactNode }) {
  return (
    <Alert variant="problem">
      {title && <AlertTitle>{title}</AlertTitle>}
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

/** What was sent and has no answer yet, as it was sent. */
export function AsSent({ title, lines }: { title: string; lines: string[] }) {
  return (
    <section className="flex flex-col gap-1.5">
      <h2 className="text-lg font-semibold">{title}</h2>
      <ul className="flex flex-col gap-1">
        {lines.map(line => <li key={line}>{line}</li>)}
      </ul>
    </section>
  );
}
