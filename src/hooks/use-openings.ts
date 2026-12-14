"use client";

import type { Query, QueryClient } from "@tanstack/react-query";

import { useSyncExternalStore } from "react";

import { apiNow } from "@/lib/api/clock";
import { closedBy, type GlassOpen, lapsed, nextLapse, stillOpen } from "@/lib/private-records";

/**
 * The private records opened (board 11c), for every screen: an opening
 * outlives the screen that asked for it, and once it ends, what it showed
 * goes wherever it shows. Kept in memory only, for as long as the page.
 */
let openings: readonly GlassOpen[] = [];
let client: QueryClient | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let watching = false;
/** The patients whose reads were withheld when the screens were last told. */
let withholding = "";
/** Moves as the openings change, or as their reads are withheld, for the screens to look again. */
let version = 0;
const listeners = new Set<() => void>();
/** Each opening's end by this computer's steady timer, which putting its clock back does not move: set as it is kept, by the API's time then. */
const steadyEnds = new WeakMap<GlassOpen, number>();
/** Moments in order: each opening as it is kept, and each read of a visit as it begins, to tell which came first. */
let moments = 0;
const keptAs = new WeakMap<GlassOpen, number>();
/** For each patient, when the last read of their visits to say the reader had no opening began. */
const absentFrom = new Map<string, number>();
/** When the read that gave each answer began, as it is kept: what the doctor's writes change in it keeps that (`begunAt`). */
const begun = new WeakMap<object, number>();
/** The visits read again for an opening their read came after, by visit and opening: each once. */
const readAgainFor = new Set<string>();
/** Of those, the ones whose second after the end is still to come. */
const readAgainSoon = new Set<string>();

/**
 * When `open` ends, by the API's time at `now`: when the API said, or sooner
 * when the steady timer says less is left. This computer's clock put back
 * makes the API's time unknown until the next answer, and `now` this
 * computer's clock: an opening does not stand longer for it.
 */
function endsAt(open: GlassOpen, now: Date): number {
  return Math.min(new Date(open.expiresAt).getTime(), now.getTime() + (steadyEnds.get(open) ?? Infinity) - performance.now());
}

const standing = (open: GlassOpen, now: Date) => endsAt(open, now) > now.getTime();

function tell() {
  version += 1;
  for (const listener of listeners)
    listener();
}

/**
 * Whether the patient's visits' reads are withheld at `now`: from the moment
 * one of their openings ends until what it showed goes, a second later, or
 * later when the page's timers were held back. A read kept from before must
 * not show it meanwhile.
 */
export const readsWithheld = (now: Date, patientId: string): boolean => openings.some(open => open.patientId === patientId && !standing(open, now));

/** The patients whose reads are withheld at `now`, in one string, to tell the screens when it changes. */
const withheldAt = (now: Date) => openings.filter(open => !standing(open, now)).map(open => open.patientId).sort().join();

/** A visit's read, as the store judges it: whose it is, and the opening it was read under, if any. */
interface Read { patient: { id: string }; breakGlass?: { expiresAt: string } | null }

/** A visit's read answered: which visit, whether it is closed, and the reader's opening, or none (`breakGlass: null`). */
interface Answer extends Read {
  encounter: { id: string; status: string };
  breakGlass?: { encounterId: string | null; expiresAt: string } | null;
}

/**
 * Whether `read`, begun at `since` (`readBegins`), gave an opening that a
 * read of the patient's visits begun later said the reader no longer had:
 * a slow answer, overtaken. What it gives is not shown, and it is read again.
 */
export const overtaken = (read: Read, since: number): boolean => Boolean(read.breakGlass) && since < (absentFrom.get(read.patient.id) ?? 0);

/**
 * Whether a visit's read, begun at `since`, may be shown at `now`: not while
 * the visits' reads are withheld, nor once the opening it was read under has
 * ended, though it came too late to be kept before then, nor once a later
 * read said it had.
 */
export const mayShow = (read: Read, now: Date, since: number): boolean =>
  !readsWithheld(now, read.patient.id) && (!read.breakGlass || stillOpen(read.breakGlass, now)) && !overtaken(read, since);

/** Whether a query is the read of a visit of one of `patients`, or one not answered yet, whose patient is not known. */
const isVisitRead = (query: { queryKey: readonly unknown[]; state: { data?: unknown } }, patients: ReadonlySet<string>) => {
  const read = query.state.data as Read | undefined;
  return query.queryKey[0] === "encounters" && query.queryKey[2] === "consultation" && (read === undefined || patients.has(read.patient.id));
};

/**
 * Ends openings: each of their patients' visits' reads is forgotten, as any
 * may show what they opened, and those on a screen are read again before
 * anything shows; but the read that showed them ended, which the API read
 * without them. Then waits for the next to lapse.
 */
function end(ended: readonly GlassOpen[], readNow?: string, now = apiNow()) {
  if (ended.length > 0) {
    openings = openings.filter(open => !ended.includes(open));
    const patients = new Set(ended.map(open => open.patientId));
    void client?.resetQueries({ predicate: query => isVisitRead(query, patients) && query.queryKey[1] !== readNow });
  }
  const withholds = withheldAt(now);
  if (ended.length > 0 || withholds !== withholding) {
    withholding = withholds;
    tell();
  }
  clearTimeout(timer);
  const at = nextLapse(openings, now, open => endsAt(open, now));
  timer = at === null ? undefined : setTimeout(endLapsed, Math.max(0, at - now.getTime()));
}

/**
 * Ends the openings lapsed by the API's time: when the next is due, when the
 * page is looked at again (a hidden page's timers are held back), and as each
 * read of a visit is shown.
 */
export function endLapsed() {
  const now = apiNow();
  end(lapsed(openings, now, open => endsAt(open, now)), undefined, now);
}

/** Ends the openings a read of their visit shows closed: the API ended them with it. */
export function endClosed(read: { encounter: { id: string; status: string } }) {
  end(closedBy(openings, read), read.encounter.id);
}

/**
 * Ends the patient's openings kept before a read of their visit began at
 * `since`, when it gives the reader none (`breakGlass: null`): the API had
 * ended them, as with another visit closed. One kept since, granted while it
 * was read, stands; a read begun before it that gives one is `overtaken`.
 */
export function endAbsent(read: { patient: { id: string }; encounter: { id: string } }, since: number) {
  const later = since > (absentFrom.get(read.patient.id) ?? 0);
  if (later)
    absentFrom.set(read.patient.id, since);
  end(openings.filter(open => open.patientId === read.patient.id && (keptAs.get(open) ?? Infinity) < since), read.encounter.id);
  if (later)
    tell();
}

/** The moment a read of a visit begins, for what it gives to be weighed against the openings kept and the reads begun since. */
export const readBegins = () => ++moments;

/**
 * Marks what a read of a visit gave, as it is kept, with when the read that
 * gave it began, for it to be weighed from then (`readStart`): not from a
 * read begun since, whose answer may have been put aside.
 */
export function begunAt<Kept extends object>(read: Kept, since: number): Kept {
  begun.set(read, since);
  return read;
}

/** When the read that gave `read` began (`begunAt`); 0, the oldest, when not known. */
export const readStart = (read: object): number => begun.get(read) ?? 0;

/**
 * Keeps an opening the API granted, or gave with a read of the patient's
 * visit begun at `since`: weighed from then, for a read begun later that
 * gives none to end it. One kept already changes nothing, but that a later
 * read gave it again.
 */
export function keepOpening(queryClient: QueryClient, open: GlassOpen, since?: number) {
  client = queryClient;
  const at = since ?? ++moments;
  const known = openings.find(kept => kept.patientId === open.patientId && kept.expiresAt === open.expiresAt && kept.encounterId === open.encounterId);
  if (known) {
    keptAs.set(known, Math.max(keptAs.get(known) ?? 0, at));
    return;
  }
  openings = [...openings.filter(kept => kept.patientId !== open.patientId || kept.expiresAt !== open.expiresAt), open];
  steadyEnds.set(open, performance.now() + new Date(open.expiresAt).getTime() - apiNow().getTime());
  keptAs.set(open, at);
  if (!watching && typeof document !== "undefined") {
    watching = true;
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible")
        endLapsed();
    });
  }
  tell();
  end([]);
}

/**
 * A visit's read answered, begun at `since` (`readBegins`), as the query
 * receives it, whether or not a screen still shows it: what it says of the
 * openings holds. It ends those it shows ended with their visit, keeps the
 * reader's opening it gives, unless a read begun later gave none, has the
 * visit read again when that opening ended before it came (`readAgain`),
 * and ends the patient's openings kept before it when it gives none.
 */
export function readAnswered(queryClient: QueryClient, read: Answer, since: number) {
  client = queryClient;
  endClosed(read);
  if (read.breakGlass && !overtaken(read, since)) {
    const open = { patientId: read.patient.id, encounterId: read.breakGlass.encounterId, expiresAt: read.breakGlass.expiresAt };
    if (stillOpen(open, apiNow()))
      keepOpening(queryClient, open, since);
    else if (!openings.some(kept => kept.patientId === open.patientId && kept.expiresAt === open.expiresAt))
      readAgain(read.encounter.id, open);
  }
  // Absent from an API from before brixa-api #59: it says nothing.
  else if (read.breakGlass === null)
    endAbsent(read, since);
}

/**
 * A read of the visit came after the opening it gave had ended, so it is not
 * shown: a second after the end, when the API has ended it too, the visit is
 * forgotten while it holds that read, and read again if a screen shows it.
 * Once for each opening, used up only by a read forgotten: when none holds
 * it by then (its answer was put aside), the next that gives the opening is
 * read again in its turn. One kept ends as any kept does.
 */
function readAgain(encounterId: string, open: GlassOpen) {
  const once = `${encounterId} ${open.expiresAt}`;
  if (readAgainFor.has(once) || readAgainSoon.has(once))
    return;
  readAgainSoon.add(once);
  const now = apiNow();
  const at = nextLapse([open], now) ?? now.getTime();
  const holds = (query: Query) => query.queryKey[0] === "encounters" && query.queryKey[1] === encounterId && query.queryKey[2] === "consultation"
    && (query.state.data as Read | undefined)?.breakGlass?.expiresAt === open.expiresAt;
  setTimeout(() => {
    readAgainSoon.delete(once);
    if (!client || client.getQueriesData({ predicate: holds }).length === 0)
      return;
    readAgainFor.add(once);
    void client.resetQueries({ predicate: holds });
  }, Math.max(0, at - now.getTime()));
}

/** The patient's opening standing at `now`, the last granted. */
export function openingOf(patientId: string, now: Date): GlassOpen | null {
  return openings.filter(open => open.patientId === patientId && standing(open, now)).at(-1) ?? null;
}

/** Calls `listener` as the openings change, or their reads are withheld; returns how to stop. */
export function watchOpenings(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const snapshot = () => version;

/** The patient's opening while it stands, for the screen to say so. */
export function useOpening(patientId: string): GlassOpen | null {
  useSyncExternalStore(watchOpenings, snapshot, snapshot);
  return openingOf(patientId, apiNow());
}

/** A visit's read kept, while it may be shown, as `mayShow` says from when it began (`readStart`), looked at again as the openings change. */
export function useShown<Shown extends Read>(read: Shown | undefined): Shown | undefined {
  useSyncExternalStore(watchOpenings, snapshot, snapshot);
  return read !== undefined && mayShow(read, apiNow(), readStart(read)) ? read : undefined;
}
