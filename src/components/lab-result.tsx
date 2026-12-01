"use client";

import { ArrowDown, ArrowUp, CircleAlert, TriangleAlert } from "lucide-react";

import type { Flag, LabResult } from "@/lib/lab";

import { Badge } from "@/components/ui/badge";
import { apiNow } from "@/lib/api/clock";
import { businessDate } from "@/lib/dates";
import { flagShown, rangeWords, toldWords, valueWords } from "@/lib/lab";
import { cn } from "@/lib/utils";

/** The API's flag on a value, by word, with an icon to find it by. */
export function FlagBadge({ flag }: { flag: Flag | null }) {
  const shown = flagShown(flag);
  if (!shown)
    return null;
  const Icon = { down: ArrowDown, up: ArrowUp, mark: CircleAlert, warning: TriangleAlert }[shown.icon];
  return <Badge kind={shown.kind} className="justify-self-start"><Icon aria-hidden="true" />{shown.word}</Badge>;
}

/** A result's values as the API judged them: each with its unit, the usual range applied and its flag. */
export function ResultValues({ result }: { result: LabResult }) {
  return (
    // On an upright tablet, the range and the flag go under the name and the value, so none runs into the next. The flag's
    // column is never narrower than its badge, which would otherwise be cut off. A long text wraps, and leaves the names
    // their room; with no usual range to show, it has that column too.
    <dl className="grid grid-cols-[minmax(0,1fr)_fit-content(60%)] items-center gap-x-3.5 gap-y-1 lg:grid-cols-[minmax(0,2fr)_minmax(0,1.2fr)_minmax(0,1.4fr)_minmax(max-content,1fr)] lg:gap-y-2">
      {result.values.map((value) => {
        const range = rangeWords(value.range);
        return (
          <div key={value.analyteId} className="contents">
            <dt className="font-semibold">{value.name}</dt>
            <dd className={cn("text-lg font-semibold [overflow-wrap:anywhere]", !range && "lg:col-span-2")}>{valueWords(value)}</dd>
            <dd className={cn("text-sm text-secondary-foreground", !range && "lg:hidden")}>{range ?? ""}</dd>
            <dd className="flex"><FlagBadge flag={value.flag} /></dd>
          </div>
        );
      })}
    </dl>
  );
}

/** Who was told of a critical value, once recorded. */
export function ToldLine({ told }: { told: NonNullable<LabResult["told"]> }) {
  return <p className="text-sm text-secondary-foreground">{toldWords(told, businessDate(apiNow()))}</p>;
}
