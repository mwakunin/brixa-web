/**
 * The reports (board 23), apart from the screens that show them: which days
 * a choice means, and how each figure the API gives is said. The API works
 * every figure out; nothing here adds money up (CLAUDE.md §4, rule 3).
 */
import type { paths } from "@/lib/api/schema";
import type { DayProblem, Days } from "@/lib/controlled-drugs";

import { rangeChecked } from "@/lib/controlled-drugs";
import { addDays, businessDate, clockTime, daysFrom, printedDate, printedDateThisYear } from "@/lib/dates";
import { formatKes } from "@/lib/money";
import { en } from "@/strings/en";

type Ok<Path extends keyof paths> = paths[Path]["get"] extends { responses: { 200: { content: { "application/json": infer Body } } } } ? Body : never;

export type Takings = Ok<"/reports/takings">;
export type Shift = Takings["shifts"][number];
export type Tally = Takings["taken"];

const words = en.reports;

/** The most days one read of the takings covers, as the API has it (`TAKINGS_MAX_DAYS`). */
export const MOST_DAYS = 31;

/** The days offered by one press, and the days typed. */
export const CHOICES = ["today", "yesterday", "week", "month", "other"] as const;
export type Choice = (typeof CHOICES)[number];

/**
 * The days a press means, on `today`, a Kenyan date: a week from its Monday,
 * a month from its first. Nothing for Other days, which are typed.
 */
export function daysOf(choice: Exclude<Choice, "other">, today: string): Days {
  switch (choice) {
    case "today":
      return { from: today, to: today };
    case "yesterday":
      return { from: addDays(today, -1), to: addDays(today, -1) };
    case "week": {
      const [y, m, d] = today.split("-").map(Number);
      // getUTCDay: Sunday 0, so Monday is 6 days back from a Sunday.
      const sinceMonday = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
      return { from: addDays(today, -sinceMonday), to: today };
    }
    case "month":
      return { from: `${today.slice(0, 8)}01`, to: today };
  }
}

export type DaysProblem = DayProblem | "long";

/** What must be put right before the takings are read for days typed: as for the register, and at most a month. */
export function daysChecked(days: Days, today: string): Partial<Record<keyof Days, DaysProblem>> {
  const found = rangeChecked(days, today);
  if (Object.keys(found).length > 0)
    return found;
  return daysFrom(days.from, days.to) + 1 > MOST_DAYS ? { to: "long" } : {};
}

/** The days in words: "Today, 1 December 2026", "1 to 7 December 2026", "28 November to 4 December 2026". */
export function daysSaid({ from, to }: Days, today: string): string {
  if (from === to) {
    if (from === today)
      return words.todayOn(printedDate(from));
    if (from === addDays(today, -1))
      return words.yesterdayOn(printedDate(from));
    return printedDate(from);
  }
  const last = printedDate(to);
  const first = printedDate(from);
  // The first day's month and year are said only where they differ from the last's.
  const sameYear = from.slice(0, 4) === to.slice(0, 4);
  const sameMonth = sameYear && from.slice(5, 7) === to.slice(5, 7);
  const shortFirst = sameMonth ? first.split(" ")[0] : sameYear ? first.slice(0, first.lastIndexOf(" ")) : first;
  return words.fromTo(shortFirst, last);
}

/** An amount given back, said as taken off: "KES 800 less". */
export function lessSaid(cents: number): string {
  return cents === 0 ? formatKes(0) : words.less(formatKes(cents));
}

/** What a shift's drawer came to against what was expected: "Exact", "KES 50 short", "KES 50 over", or still open. */
export function differenceSaid(shift: Pick<Shift, "closedAt" | "varianceCents">): string {
  if (shift.closedAt === null || shift.varianceCents === null)
    return words.stillOpen;
  if (shift.varianceCents === 0)
    return words.exact;
  return shift.varianceCents < 0 ? words.short(formatKes(-shift.varianceCents)) : words.over(formatKes(shift.varianceCents));
}

/** Who closed a shift, when it was not its cashier: finance or the administrator, for one who had left (gap 56). */
export function closedByAnother(shift: Pick<Shift, "cashierId" | "closedBy" | "closedByName">): string | null {
  return shift.closedBy !== null && shift.closedBy !== shift.cashierId ? shift.closedByName : null;
}

/** When a shift ran: "Opened 1 December, 08:02", or "1 December, 08:02 to 17:40". */
export function shiftTimes(shift: Pick<Shift, "openedAt" | "closedAt">, today: string): string {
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

/** So many, of what: "1 payment", "3 payments". */
export function countSaid(count: number, one: string, many: string): string {
  return `${count.toLocaleString("en-GB")} ${count === 1 ? one : many}`;
}

/** A figure for a file a spreadsheet opens: shillings with two decimals, no grouping, no currency ("21400.00"). */
export function amountForFile(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.trunc(abs / 100)}.${(abs % 100).toString().padStart(2, "0")}`;
}

/** One cell of a comma-separated file: quoted when it holds a comma, a quote or a line break, and never read as a formula. */
function cell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) && !/^-\d+(?:\.\d+)?$/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll("\"", "\"\"")}"` : safe;
}

/**
 * The takings as a comma-separated file, the same figures the screen shows,
 * each row a part of the report, what it is, how many and how much.
 */
export function takingsFile(takings: Takings, facilityName: string, today: string): string {
  const f = words.file;
  const rows: string[][] = [
    [f.title, facilityName],
    [f.days, daysSaid(takings, today)],
    [],
    [f.part, f.what, f.count, f.amount],
  ];
  const add = (part: string, what: string, tally: { count?: number; amountCents: number }) =>
    rows.push([part, what, tally.count === undefined ? "" : String(tally.count), amountForFile(tally.amountCents)]);

  for (const line of takings.byMethod)
    add(f.byMethod, words.methods[line.method], line);
  for (const line of takings.givenBack.byMethod.filter(line => line.count > 0))
    add(f.givenBack, words.refundMethods[line.method], { count: line.count, amountCents: -line.amountCents });
  add(f.byMethod, words.inAll, { amountCents: takings.netCents });
  for (const line of takings.byService)
    add(f.byService, words.services[line.category], line);
  if (takings.notOnABillCents !== 0)
    add(f.byService, words.notOnABill, { amountCents: takings.notOnABillCents });
  if (takings.givenBack.amountCents !== 0)
    add(f.byService, words.givenBack, { amountCents: -takings.givenBack.amountCents });
  add(f.byService, words.inAll, { amountCents: takings.netCents });
  for (const line of takings.letGo)
    add(f.letGo, words.letGoKinds[line.kind], line);
  add(f.reversed, words.reversedRow, takings.reversed);
  for (const key of PAYBILL_ROWS)
    add(f.paybill, words.paybill[key], takings.mpesa[key]);
  for (const shift of takings.shifts) {
    const closer = closedByAnother(shift);
    const name = f.shift(shift.cashierName ?? words.someone, shiftTimes(shift, today), closer);
    add(f.shifts, f.expected(name), { amountCents: shift.expectedCashCents });
    if (shift.declaredCashCents !== null)
      add(f.shifts, f.counted(name), { amountCents: shift.declaredCashCents });
    if (shift.varianceCents !== null)
      add(f.shifts, f.difference(name), { amountCents: shift.varianceCents });
  }
  return `${rows.map(row => row.map(cell).join(",")).join("\r\n")}\r\n`;
}

/** The file's name: "takings-2026-12-01.csv", "takings-2026-12-01-to-2026-12-07.csv". */
export function takingsFileName({ from, to }: Days): string {
  return from === to ? `takings-${from}.csv` : `takings-${from}-to-${to}.csv`;
}

/** The paybill's count, in the order the report prints it: received, then the four it comes to. */
export const PAYBILL_ROWS = ["received", "placed", "waiting", "toCheck", "setAside"] as const satisfies readonly (keyof Takings["mpesa"])[];
