"use client";

import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import type { Consultation } from "@/lib/consultation";

import { api } from "@/lib/api/client";
import { keptChanges } from "@/lib/api/kept-changes";
import { unwrap } from "@/lib/api/refusal";
import { SEARCH_FROM } from "@/lib/consultation";

import { endAbsent, endClosed, endLapsed, keepOpening, overtaken, readBegins, useShown } from "./use-openings";

export const consultationKey = (encounterId: string) => ["encounters", encounterId, "consultation"] as const;

/** What the doctor's writes changed while a read was under way, such as a check for results. */
const kept = keptChanges<Consultation>();

/** When each visit's last read began (`readBegins`): one giving no opening ends those kept before; one giving one may be overtaken. */
const readFrom = new Map<string, number>();

/**
 * The patient in front of the doctor, in one read
 * (`GET /encounters/{id}/consultation`). Audited, so it is read when the
 * doctor has the patient with them, and not again because the window was
 * looked at or the connection came back. The doctor's own writes change it
 * in place (`changeConsultation`) rather than reading it again. Asked for
 * while the computer is offline, it fails and says so, rather than waiting
 * for a connection with nothing said.
 *
 * Each read ends the private records' openings lapsed meanwhile, and any it
 * shows ended with their visit: what they showed goes. It keeps the reader's
 * own opening it gives, so one made before the page was loaded ends on time
 * too; one it says the reader has none of has ended. From the moment an
 * opening ends until it is gone, no read is shown: one kept from before may
 * show what it opened, as may one that came after its own opening ended.
 */
export function useConsultation(encounterId: string) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: consultationKey(encounterId),
    queryFn: () => kept.read(encounterId, async () => {
      const since = readBegins();
      const read = await unwrap(api.GET("/encounters/{id}/consultation", { params: { path: { id: encounterId } } }));
      readFrom.set(encounterId, since);
      return read;
    }),
    networkMode: "always",
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const data = useShown(query.data, readFrom.get(encounterId) ?? 0);
  // Each read answered, though it gives what was known and the cache keeps the same object for it.
  const answeredAt = query.dataUpdatedAt;
  useEffect(() => {
    endLapsed();
    const read = query.data;
    if (!read)
      return;
    const since = readFrom.get(encounterId) ?? 0;
    endClosed(read);
    if (read.breakGlass && overtaken(read, since))
      void queryClient.resetQueries({ queryKey: consultationKey(encounterId), exact: true });
    else if (read.breakGlass)
      keepOpening(queryClient, { patientId: read.patient.id, encounterId: read.breakGlass.encounterId, expiresAt: read.breakGlass.expiresAt });
    // Absent from an API from before brixa-api #59: it says nothing.
    else if (read.breakGlass === null)
      endAbsent(read, since);
  }, [answeredAt, encounterId, query.data, queryClient]);
  return { data, isError: query.isError, error: query.error, isFetching: query.isFetching, refetch: query.refetch };
}

/**
 * Puts what a write gave back into the consultation already read, so the screen shows it without another audited read,
 * and into one being read, which may not have it yet, or may be newer: `change` is one of `consult-answers.ts`.
 */
export function changeConsultation(queryClient: QueryClient, encounterId: string, change: (known: Consultation) => Consultation): void {
  kept.changed(encounterId, change);
  queryClient.setQueryData<Consultation>(consultationKey(encounterId), known => (known ? change(known) : known));
}

/** Diagnoses whose name holds what was typed (`GET /icd-codes?q=`), once it is long enough to search for. */
export function useIcdCodes(typed: string) {
  const q = typed.trim();
  return useQuery({
    queryKey: ["icd-codes", q],
    queryFn: async () => (await unwrap(api.GET("/icd-codes", { params: { query: { q } } }))).codes,
    enabled: q.length >= SEARCH_FROM,
    staleTime: 10 * 60_000,
  });
}

/** Medicines whose name, strength or form start a word with each word typed (`GET /drugs?q=`), once it is long enough to search for. */
export function useDrugs(typed: string) {
  const q = typed.trim();
  return useQuery({
    queryKey: ["drugs", q],
    queryFn: async () => (await unwrap(api.GET("/drugs", { params: { query: { q } } }))).drugs,
    enabled: q.length >= SEARCH_FROM,
    staleTime: 10 * 60_000,
  });
}
