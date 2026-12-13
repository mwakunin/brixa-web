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
export const readsWithheld = (now: Date): boolean => openings.some(open => !stillOpen(open, now));

const isVisitRead = (query: { queryKey: readonly unknown[] }) => query.queryKey[0] === "encounters" && query.queryKey[2] === "consultation";

/**
 * Ends openings: every visit's read is forgotten, of any patient, as any may
 * show what they opened, and those on a screen are read again before anything
 * shows; but the read that showed them ended, which the API read without them.
 * Then waits for the next to lapse.
 */
function end(ended: readonly GlassOpen[], readNow?: string) {
  const now = apiNow();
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
  const at = nextLapse(openings, now);
  timer = at === null ? undefined : setTimeout(endLapsed, Math.max(0, at - now.getTime()));
}

/**
 * Ends the openings lapsed by the API's time: when the next is due, when the
 * page is looked at again (a hidden page's timers are held back), and as each
 * read of a visit is shown.
 */
export function endLapsed() {
  end(lapsed(openings, apiNow()));
}

/** Ends the openings a read of their visit shows closed: the API ended them with it. */
export function endClosed(read: { encounter: { id: string; status: string } }) {
  end(closedBy(openings, read), read.encounter.id);
}

/** Keeps an opening the API granted, or gave with a read of the patient's visit: one kept already changes nothing. */
export function keepOpening(queryClient: QueryClient, open: GlassOpen) {
  client = queryClient;
  if (openings.some(known => known.patientId === open.patientId && known.expiresAt === open.expiresAt && known.encounterId === open.encounterId))
    return;
  openings = [...openings.filter(known => known.patientId !== open.patientId || known.expiresAt !== open.expiresAt), open];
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
  return openings.filter(open => open.patientId === patientId && stillOpen(open, now)).at(-1) ?? null;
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

/** Whether the visits' reads are withheld now, as `readsWithheld` says. */
export function useReadsWithheld(): boolean {
  useSyncExternalStore(watchOpenings, snapshot, snapshot);
  return readsWithheld(apiNow());
}
