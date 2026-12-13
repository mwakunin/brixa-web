"use client";

import type { QueryClient } from "@tanstack/react-query";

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
let withholding = false;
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
 * Whether the visits' reads are withheld at `now`: from the moment an opening
 * ends until what it showed goes, a second later, or later when the page's
 * timers were held back. A read kept from before must not show it meanwhile.
 */
export const readsWithheld = (now: Date): boolean => openings.some(open => !standing(open, now));

/** A visit's read, as the store judges it: whose it is, and the opening it was read under, if any. */
interface Read { patient: { id: string }; breakGlass?: { expiresAt: string } | null }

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
  !readsWithheld(now) && (!read.breakGlass || stillOpen(read.breakGlass, now)) && !overtaken(read, since);

const isVisitRead = (query: { queryKey: readonly unknown[] }) => query.queryKey[0] === "encounters" && query.queryKey[2] === "consultation";

/**
 * Ends openings: every visit's read is forgotten, of any patient, as any may
 * show what they opened, and those on a screen are read again before anything
 * shows; but the read that showed them ended, which the API read without them.
 * Then waits for the next to lapse.
 */
function end(ended: readonly GlassOpen[], readNow?: string, now = apiNow()) {
  if (ended.length > 0) {
    openings = openings.filter(open => !ended.includes(open));
    void client?.resetQueries({ predicate: query => isVisitRead(query) && query.queryKey[1] !== readNow });
  }
  const withholds = readsWithheld(now);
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

/** Keeps an opening the API granted, or gave with a read of the patient's visit: one kept already changes nothing. */
export function keepOpening(queryClient: QueryClient, open: GlassOpen) {
  client = queryClient;
  if (openings.some(known => known.patientId === open.patientId && known.expiresAt === open.expiresAt && known.encounterId === open.encounterId))
    return;
  openings = [...openings.filter(known => known.patientId !== open.patientId || known.expiresAt !== open.expiresAt), open];
  steadyEnds.set(open, performance.now() + new Date(open.expiresAt).getTime() - apiNow().getTime());
  keptAs.set(open, ++moments);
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

/** A visit's read, begun at `since`, while it may be shown, as `mayShow` says, looked at again as the openings change. */
export function useShown<Shown extends Read>(read: Shown | undefined, since: number): Shown | undefined {
  useSyncExternalStore(watchOpenings, snapshot, snapshot);
  return read !== undefined && mayShow(read, apiNow(), since) ? read : undefined;
}
