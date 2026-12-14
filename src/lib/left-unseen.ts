import type { paths } from "@/lib/api/schema";
import type { ReasonPick, ReasonProblem } from "@/lib/reasons";
import type { Visit } from "@/lib/visits";

import { businessDate, clockTime, dayBefore, printedDateThisYear, printedSince } from "@/lib/dates";
import { formatKes } from "@/lib/money";
import { reasonLine, reasonProblem } from "@/lib/reasons";
import { en } from "@/strings/en";

/*
 * A patient who has gone, or who is here by mistake (boards 12c and 12d).
 * The API decides what closes: marking a patient as having left closes the
 * visit unless work is unfinished or money owed, and says what is left.
 */

const words = en.leftUnseen;

/** What marking a patient as having left answers (`POST /encounters/{id}/left-unseen`). */
export type Left = paths["/encounters/{id}/left-unseen"]["post"]["responses"][200]["content"]["application/json"];
type Unfinished = Left["unfinished"];

/** A visit still open, as the list at closing gives it (`GET /encounters/open`). */
export type OpenVisit = paths["/encounters/open"]["get"]["responses"][200]["content"]["application/json"]["visits"][number];

/** What keeps a visit open, in words: the work still to do, by kind, and the money owed. Never which test or medicine, which may be private. */
export function stillToDo(unfinished: Unfinished, owedCents: number): string[] {
  const toDo = words.toDo;
  return [
    unfinished.testsToCollect > 0 ? toDo.testsToCollect(unfinished.testsToCollect) : null,
    unfinished.resultsToCome > 0 ? toDo.resultsToCome(unfinished.resultsToCome) : null,
    unfinished.medicinesToGive > 0 ? toDo.medicinesToGive(unfinished.medicinesToGive) : null,
    unfinished.servicesToDo > 0 ? toDo.servicesToDo(unfinished.servicesToDo) : null,
    owedCents > 0 ? toDo.owed(formatKes(owedCents)) : null,
  ].filter(part => part !== null);
}

/** A patient marked as having left: whether the visit closed, or what keeps it open. */
export function leftWords(name: string, left: Left): { title: string; detail: string } {
  if (left.encounter.status !== "open")
    return { title: words.left(name), detail: words.closed };
  const what = stillToDo(left.unfinished, left.owedCents);
  return { title: words.outOfQueue(name), detail: what.length > 0 ? words.staysOpen(what.join(", ")) : words.staysOpenBare };
}

// ---------------------------------------------------------------------------
// The front desk (board 12c)
// ---------------------------------------------------------------------------

/** What happened: the patient left without being seen, was put in a queue by mistake, or their visit was opened by mistake. */
export type How = "left" | "queued" | "opened";

/** The visit a patient here has open, which the front desk can take them out of: an outpatient visit or an emergency. */
export function visitHere(visits: readonly Visit[]): Visit | null {
  return visits.find(visit => visit.status === "open" && visit.kind !== "ipd") ?? null;
}

/**
 * What the front desk may say happened, as the visit stands: a patient
 * waiting may have left, or been queued or seen in by mistake; one in no
 * queue has no queue to leave; one being seen is the clinician's, and none
 * is offered.
 */
export function choicesFor(visit: Visit): How[] {
  if (!visit.queue)
    return ["opened"];
  return visit.queue.status === "waiting" ? ["left", "queued", "opened"] : [];
}

type OpenedReason = keyof typeof words.reasons;

/** The reasons offered for a visit opened by mistake, in the order the clerk is asked. */
export const OPENED_REASONS = Object.entries(words.reasons).map(([value, label]) => ({ value: value as OpenedReason, label }));

export type OpenedPick = ReasonPick<OpenedReason>;

/** The fewest and most characters the API keeps as the reason a visit was cancelled. */
const REASON = { min: 3, max: 200 } as const;
/** The longest words typed that fit the API's line with the longest reason before them. */
export const NOTE_MAX = REASON.max - Math.max(...OPENED_REASONS.map(reason => reason.label.length)) - 2;

/**
 * What one press sends: the visit as the form showed it, and for each choice
 * what it needs; for a visit opened by mistake, the reason as picked too.
 * The form shown again shows them while the answer is awaited: the visit
 * read again by then may be closed already, by the press itself.
 */
export type LeaveBody
  = | { how: "left"; visit: Visit }
    | { how: "queued"; visit: Visit; entryId: string; point: string }
    | { how: "opened"; visit: Visit; reason: string; pick: OpenedPick };

/**
 * What the front desk sends for the choice made, or why it cannot: a visit
 * opened by mistake needs a reason, and Other needs words, a few at least.
 */
export function leaveBody(visit: Visit, how: How, pick: OpenedPick): { ok: true; body: LeaveBody } | { ok: false; problem: ReasonProblem } {
  if (how === "opened") {
    const problem = reasonProblem(pick, "other") ?? (pick.code === "other" && pick.note.trim().length < REASON.min ? "say" : null);
    if (problem || pick.code === null)
      return { ok: false, problem: problem ?? "choose" };
    return { ok: true, body: { how, visit, reason: reasonLine({ ...pick, code: pick.code }, "other", code => words.reasons[code]), pick } };
  }
  if (how === "queued") {
    // Offered only while the patient waits in a queue: a choice left from before asks again.
    return visit.queue
      ? { ok: true, body: { how, visit, entryId: visit.queue.entryId, point: visit.queue.servicePointName } }
      : { ok: false, problem: "choose" };
  }
  return { ok: true, body: { how, visit } };
}

/** When the visit began, as the front desk says it: "Today at 09:05, outpatient visit". */
export function cameWords(visit: Visit, today: string): string {
  const at = new Date(visit.startedAt);
  const date = businessDate(at);
  const day = date === today ? en.dates.today : date === dayBefore(today) ? en.dates.yesterday : printedDateThisYear(date, today);
  return words.cameAt(day, clockTime(at), en.visits.kinds[visit.kind]);
}

/** Where the patient is now, as the front desk says it. */
export function whereWords(visit: Visit): string {
  if (!visit.queue)
    return words.inNoQueue;
  return visit.queue.status === "serving" ? words.beingSeenAt(visit.queue.servicePointName) : words.waitingFor(visit.queue.servicePointName);
}

// ---------------------------------------------------------------------------
// At closing (board 12d)
// ---------------------------------------------------------------------------

/** The visits still open, as the list at closing groups them, each in the API's order, oldest first. */
export interface ClosingGroups {
  /** In a queue, never called in there, and nothing else left: those the front desk may close as having left. */
  waiting: OpenVisit[];
  /** Being seen, with work not finished, or money owed: never closed from here. */
  unfinished: OpenVisit[];
  /** In no queue, with nothing left: each closes by itself. */
  nothingLeft: OpenVisit[];
}

export function closingGroups(visits: readonly OpenVisit[]): ClosingGroups {
  return {
    waiting: visits.filter(visit => visit.state === "waiting"),
    unfinished: visits.filter(visit => visit.state === "unfinished"),
    nothingLeft: visits.filter(visit => visit.state === "nothing_left"),
  };
}

/** A moment ahead, as said at the desk: "at 11:00", "at 11:00 tomorrow", or "on 3 March at 11:00". */
function ahead(at: Date, today: string): string {
  const date = businessDate(at);
  const time = clockTime(at);
  if (date === today)
    return words.closing.atTime(time);
  return dayBefore(date) === today ? words.closing.atTomorrow(time) : words.closing.onDay(printedDateThisYear(date, today), time);
}

/** Where a visit still open stands, in one line: where the patient is or was, then what is left, or when it closes by itself. */
export function openVisitLine(visit: OpenVisit, today: string): string {
  const closing = words.closing;
  const since = (at: string) => printedSince(new Date(at), today);
  const where = visit.queue
    ? visit.queue.status === "serving" && visit.queue.servingAt
      ? closing.withAt(visit.queue.servicePointName, since(visit.queue.servingAt))
      : closing.waitingFor(visit.queue.servicePointName, since(visit.queue.joinedAt))
    : visit.seenAt ? closing.seen(since(visit.seenAt)) : closing.came(since(visit.startedAt));
  if (visit.state === "unfinished")
    return [where, ...stillToDo(visit.unfinished, visit.owedCents)].join(" · ");
  if (visit.state === "nothing_left")
    return [where, visit.seenAt ? closing.closesSoon : visit.closesAt ? closing.closesAt(ahead(new Date(visit.closesAt), today)) : null].filter(Boolean).join(" · ");
  return where;
}

/** The flags a visit with work not finished carries, which never say it by colour alone. */
export function openVisitFlags(visit: OpenVisit): string[] {
  const { unfinished } = visit;
  const work = visit.queue?.status === "serving" || Object.values(unfinished).some(count => count > 0);
  return [work ? words.closing.notFinished : null, visit.owedCents > 0 ? words.closing.owes : null].filter(part => part !== null);
}

/** What closing one visit came to: closed, left open with what keeps it open, or refused in the API's words. */
export type ClosedOne
  = | { encounterId: string; name: string; kind: "closed" }
    | { encounterId: string; name: string; kind: "open"; what: string[] }
    | { encounterId: string; name: string; kind: "refused"; why: string };

/** What a press closing the visits of those who left says: how many closed, and each that did not. */
export function closedWords(outcomes: readonly ClosedOne[]): { title: string; lines: string[] } {
  const closed = outcomes.filter(outcome => outcome.kind === "closed").length;
  const lines = outcomes.flatMap((outcome) => {
    if (outcome.kind === "open")
      return [outcome.what.length > 0 ? words.closing.stayedOpen(outcome.name, outcome.what.join(", ")) : words.closing.stayedOpenBare(outcome.name)];
    return outcome.kind === "refused" ? [words.closing.notClosed(outcome.name, outcome.why)] : [];
  });
  return { title: words.closing.done(closed), lines };
}
