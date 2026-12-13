import type { paths } from "@/lib/api/schema";
import type { Consultation } from "@/lib/consultation";
import type { ReasonPick, ReasonProblem } from "@/lib/reasons";

import { businessDate, clockTime, dayWithin, printedDay } from "@/lib/dates";
import { reasonLine, reasonProblem } from "@/lib/reasons";
import { en } from "@/strings/en";

const words = en.consultation.privateRecords;

/**
 * Opening a patient's private records (board 11c): breaking the glass,
 * with why, for this visit or 4 hours, whichever ends first. The API keeps
 * the reason as one line of text.
 */

export type GlassReason = keyof typeof words.reasons;

/** What `POST /patients/{id}/break-glass` grants. */
export type Grant = paths["/patients/{id}/break-glass"]["post"]["responses"][201]["content"]["application/json"];

/** An opening the API granted, as long as it stands: kept for every screen, in memory only. */
export interface GlassOpen { patientId: string; encounterId: string | null; expiresAt: string }

/** The reasons offered, in the order the board gives them. */
export const glassReasons = Object.entries(words.reasons).map(([value, label]) => ({ value: value as GlassReason, label }));

/** What stops an opening being sent: no reason chosen, or Other with nothing typed. */
export const glassProblem = (pick: ReasonPick<GlassReason>): ReasonProblem | null => reasonProblem(pick, "other");

/** The reason as the API keeps it, one line: the choice, with anything typed after it; Other is what was typed. */
export const glassReason = (pick: ReasonPick<GlassReason> & { code: GlassReason }): string => reasonLine(pick, "other", code => words.reasons[code]);

/**
 * What a read withholds: each record not shown, and the last visit when it
 * is private, as the days they were recorded, oldest first. A clinician
 * outside a record's category sees only these, until they break the glass.
 */
export function withheld(visit: Pick<Consultation, "restricted"> & { lastVisit?: Consultation["lastVisit"] }): { count: number; dates: string[] } {
  const last = visit.lastVisit?.restricted ? [visit.lastVisit.startedAt] : [];
  const at = [...last, ...visit.restricted.map(record => record.recordedAt)];
  const dates = [...new Set(at.map(instant => businessDate(new Date(instant))))].sort();
  return { count: at.length, dates };
}

/** The days in a sentence: "Today", "3 March and today", "12 May, 3 June and 3 August". */
export function datesWords(dates: readonly string[], today: string): string {
  const said = dates.map((date, i) => (i === 0 ? printedDay(date, today) : dayWithin(date, today)));
  return said.length <= 1 ? (said[0] ?? "") : `${said.slice(0, -1).join(", ")} and ${said.at(-1)}`;
}

/** Whether an opening still stands at `now`: the API ends it then, or sooner if the visit closes. */
export const stillOpen = (open: Pick<GlassOpen, "expiresAt"> | null, now: Date): boolean => open !== null && new Date(open.expiresAt).getTime() > now.getTime();

export const openWords = (open: GlassOpen) => words.openUntil(clockTime(new Date(open.expiresAt)), open.encounterId !== null);

/** What an opening showed goes a second after it lapses by the API's time, so a read again then is not given them in its last moment. */
const LAPSE_AFTER_MS = 1000;

/** When an opening ends, by the API's time: when the API said. */
const expiry = (open: GlassOpen) => new Date(open.expiresAt).getTime();

/** The openings lapsed at `now`, what they showed to go, each ending when `ends` says. */
export const lapsed = (openings: readonly GlassOpen[], now: Date, ends = expiry): GlassOpen[] => openings.filter(open => ends(open) + LAPSE_AFTER_MS <= now.getTime());

/**
 * When to look at them again after `now`: as the next ends, when what it
 * showed is withheld, and a second after, when it goes. Null with none.
 */
export const nextLapse = (openings: readonly GlassOpen[], now: Date, ends = expiry): number | null => {
  const moments = openings.map((open) => {
    const at = ends(open);
    return now.getTime() < at ? at : at + LAPSE_AFTER_MS;
  });
  return moments.length === 0 ? null : Math.min(...moments);
};

/** The openings a read of a visit shows ended: those that were to end with it, once it is closed. */
export const closedBy = (openings: readonly GlassOpen[], read: { encounter: { id: string; status: string } }): GlassOpen[] =>
  read.encounter.status === "open" ? [] : openings.filter(open => open.encounterId === read.encounter.id);
