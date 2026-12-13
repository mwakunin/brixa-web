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
const listeners = new Set<() => void>();

const isVisitRead = (query: { queryKey: readonly unknown[] }) => query.queryKey[0] === "encounters" && query.queryKey[2] === "consultation";

/**
 * Ends openings: every visit's read is forgotten, of any patient, as any may
 * show what they opened, and those on a screen are read again before anything
 * shows; but the read that showed them ended, which the API read without them.
 * Then waits for the next to lapse.
 */
function end(ended: readonly GlassOpen[], readNow?: string) {
  if (ended.length > 0) {
    openings = openings.filter(open => !ended.includes(open));
    for (const listener of listeners)
      listener();
    void client?.resetQueries({ predicate: query => isVisitRead(query) && query.queryKey[1] !== readNow });
  }
  clearTimeout(timer);
  const at = nextLapse(openings);
  timer = at === null ? undefined : setTimeout(endLapsed, Math.max(0, at - apiNow().getTime()));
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

/** Keeps an opening the API granted. */
export function keepOpening(queryClient: QueryClient, open: GlassOpen) {
  client = queryClient;
  openings = [...openings.filter(known => known.patientId !== open.patientId || known.expiresAt !== open.expiresAt), open];
  if (!watching && typeof document !== "undefined") {
    watching = true;
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible")
        endLapsed();
    });
  }
  for (const listener of listeners)
    listener();
  end([]);
}

/** The patient's opening standing at `now`, the last granted. */
export function openingOf(patientId: string, now: Date): GlassOpen | null {
  return openings.filter(open => open.patientId === patientId && stillOpen(open, now)).at(-1) ?? null;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const snapshot = () => openings;

/** The patient's opening while it stands, for the screen to say so. */
export function useOpening(patientId: string): GlassOpen | null {
  useSyncExternalStore(subscribe, snapshot, snapshot);
  return openingOf(patientId, apiNow());
}
