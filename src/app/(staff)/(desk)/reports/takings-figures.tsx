"use client";

import type { Shift, Takings } from "@/lib/reports";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { businessDate, clockTime, printedDateThisYear } from "@/lib/dates";
import { formatKes } from "@/lib/money";
import { closedByAnother, countSaid, differenceSaid, lessSaid, PAYBILL_ROWS } from "@/lib/reports";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

const words = en.reports;

/** A row of a table of figures: what it is, a line under it, and its figures. */
interface Line { what: string; under?: string | null; figures: string[]; total?: boolean }

/**
 * A table of figures, its first heading what it lists. On a tablet the
 * figures stay beside what they are, and the table scrolls if it must: by
 * keyboard too, so it is a region the keyboard reaches.
 */
function Figures({ head, lines }: { head: string[]; lines: Line[] }) {
  return (
    <div role="region" aria-label={head[0]} tabIndex={0} className="overflow-x-auto">
      <table className="w-full border-collapse">
        <thead>
          <tr className="border-b border-border text-sm text-muted-foreground">
            {head.map((title, at) => (
              <th key={title} scope="col" className={cn("py-2 pr-3 font-semibold", at === 0 ? "text-left" : "text-right")}>{title}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {lines.map((line, row) => (
            // A read's rows keep their places: two shifts of one cashier share a name.
            <tr key={row} className={cn("border-b border-secondary align-top", line.total && "font-bold")}>
              <th scope="row" className={cn("py-2.5 pr-3 text-left", line.total ? "font-bold" : "font-normal")}>
                {line.what}
                {line.under && <span className="block text-sm font-normal text-muted-foreground">{line.under}</span>}
              </th>
              {line.figures.map((figure, at) => <td key={at} className="py-2.5 pr-3 text-right whitespace-nowrap">{figure}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** When a shift ran: "Opened 1 December, 08:02", or "1 December, 08:02 to 17:40". */
function shiftTimes(shift: Shift, today: string): string {
  const at = (instant: string) => {
    const when = new Date(instant);
    return en.dates.dayAndTime(printedDateThisYear(businessDate(when), today), clockTime(when));
  };
  if (shift.closedAt === null)
    return words.opened(at(shift.openedAt));
  const closed = new Date(shift.closedAt);
  const sameDay = businessDate(closed) === businessDate(new Date(shift.openedAt));
  return words.openedAndClosed(at(shift.openedAt), sameDay ? clockTime(closed) : at(shift.closedAt));
}

/**
 * The takings as the API worked them out, said as they are: by way of
 * paying and by service, which come to the same, then what was let go,
 * reversed, the paybill's own count, and each cashier's drawer. Shown on the
 * desk, and on the printed sheet.
 */
export function TakingsFigures({ takings, today }: { takings: Takings; today: string }) {
  const { givenBack } = takings;
  const givenBackLines: Line[] = givenBack.count === 0
    ? [{ what: words.givenBack, figures: ["0", formatKes(0)] }]
    : givenBack.byMethod.filter(line => line.count > 0).map(line => ({ what: words.refundMethods[line.method], figures: [String(line.count), lessSaid(line.amountCents)] }));
  const inAll: Line = { what: words.inAll, figures: [formatKes(takings.netCents)], total: true };
  const letGo = takings.letGo.filter(line => line.count > 0);
  const toCheck = takings.mpesa.toCheck;

  return (
    <>
      <Figures
        head={[words.byWayOfPaying, words.payments, words.amount]}
        lines={[
          ...takings.byMethod.map(line => ({ what: words.methods[line.method], figures: [String(line.count), formatKes(line.amountCents)] })),
          ...givenBackLines,
          { ...inAll, figures: ["", ...inAll.figures] },
        ]}
      />
      <Figures
        head={[words.byService, words.amount]}
        lines={[
          ...takings.byService.map(line => ({ what: words.services[line.category], figures: [formatKes(line.amountCents)] })),
          ...(takings.notOnABillCents === 0 ? [] : [{ what: words.notOnABill, figures: [formatKes(takings.notOnABillCents)] }]),
          ...(givenBack.amountCents === 0 ? [] : [{ what: words.givenBack, figures: [lessSaid(givenBack.amountCents)] }]),
          inAll,
        ]}
      />
      <p className="text-secondary-foreground">
        {[
          letGo.length === 0 ? words.letGoNone : [...letGo.map(line => words.letGoSaid(words.letGoKinds[line.kind], line.count, formatKes(line.amountCents))), words.letGoNot].join(" "),
          takings.reversed.count > 0 && words.reversed(countSaid(takings.reversed.count, words.payment, words.paymentsWord), formatKes(takings.reversed.amountCents)),
          words.bothCome(formatKes(takings.netCents)),
        ].filter(Boolean).join(" ")}
      </p>
      <div className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">{words.paybillTitle}</h2>
        <p className="text-secondary-foreground">{words.paybillHelp}</p>
        {toCheck.count > 0 && (
          <Alert variant="caution">
            <AlertDescription>{words.toCheckSaid(countSaid(toCheck.count, words.payment, words.paymentsWord), formatKes(toCheck.amountCents))}</AlertDescription>
          </Alert>
        )}
        <Figures
          head={[words.paybillColumn, words.payments, words.amount]}
          lines={PAYBILL_ROWS.map(key => ({ what: words.paybill[key], figures: [String(takings.mpesa[key].count), formatKes(takings.mpesa[key].amountCents)], total: key === "received" }))}
        />
      </div>
      <div className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">{words.shiftsTitle}</h2>
        {takings.shifts.length === 0
          ? <p className="text-secondary-foreground">{words.noShifts}</p>
          : (
              <Figures
                head={[words.cashier, words.expected, words.counted, words.difference]}
                lines={takings.shifts.map((shift) => {
                  const closer = closedByAnother(shift);
                  return {
                    what: shift.cashierName ?? words.someone,
                    under: [shiftTimes(shift, today), closer && words.closedBy(closer)].filter(Boolean).join(". "),
                    figures: [formatKes(shift.expectedCashCents), shift.declaredCashCents === null ? words.stillOpen : formatKes(shift.declaredCashCents), shift.declaredCashCents === null ? "" : differenceSaid(shift)],
                  };
                })}
              />
            )}
      </div>
    </>
  );
}
