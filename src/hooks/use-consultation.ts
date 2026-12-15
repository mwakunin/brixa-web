"use client";

import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import type { Consultation } from "@/lib/consultation";

import { api } from "@/lib/api/client";
import { keptChanges } from "@/lib/api/kept-changes";
import { unwrap } from "@/lib/api/refusal";
import { SEARCH_FROM } from "@/lib/consultation";
import { stillAt } from "@/lib/facility";

import { begunAt, endLapsed, overtaken, readAnswered, readBegins, readStart, useShown } from "./use-openings";

export const consultationKey = (encounterId: string) => ["encounters", encounterId, "consultation"] as const;

/** What the doctor's writes changed while a read was under way, such as a check for results. */
const kept = keptChanges<Consultation>();

/**
 * The patient in front of the doctor, in one read
 * (`GET /encounters/{id}/consultation`). Audited, so it is read when the
 * doctor has the patient with them, and not again because the window was
 * looked at or the connection came back. The doctor's own writes change it
 * in place (`changeConsultation`) rather than reading it again. Asked for
 * while the computer is offline, it fails and says so, rather than waiting
 * for a connection with nothing said.
 *
 * Each read answered says what it knows of the private records' openings as
 * it comes, though the screen that asked for it is gone (`readAnswered`):
 * those it shows ended with their visit end, and what they showed goes; the
 * reader's own opening it gives is kept, so one made before the page was
 * loaded ends on time too; one it says the reader has none of has ended. Each
 * read shown ends those lapsed meanwhile. From the moment the patient's
 * opening ends until it is gone, none of their reads is shown: one kept from
 * before may show what it opened, as may one that came after its own opening
 * ended. One shown, then overtaken by a read begun after it that gave none,
 * goes, and the visit is read again, once no read of it is under way. Each
 * is weighed from when the read that gave it began (`readConsultation`).
 */
export function useConsultation(encounterId: string) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: consultationKey(encounterId),
    queryFn: () => readConsultation(queryClient, encounterId, async () => unwrap(api.GET("/encounters/{id}/consultation", { params: { path: { id: encounterId } } }))),
    // Kept as it is answered, for `readStart` to know it: not merged into the read before.
    structuralSharing: false,
    networkMode: "always",
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const data = useShown(query.data);
  // Each read answered, though it gives what was known and the cache keeps the same object for it.
  const answeredAt = query.dataUpdatedAt;
  useEffect(() => {
    endLapsed();
  }, [answeredAt, encounterId]);
  // Looked at again as the openings change, as `useShown` is: overtaken once shown, or as it came. A read under way answers it.
  const overtook = query.data !== undefined && overtaken(query.data, readStart(query.data));
  const reading = query.isFetching;
  useEffect(() => {
    if (overtook && !reading)
      void queryClient.resetQueries({ queryKey: consultationKey(encounterId), exact: true });
  }, [overtook, reading, encounterId, queryClient]);
  return { data, isError: query.isError, error: query.error, isFetching: query.isFetching, refetch: query.refetch };
}

/**
 * One read of the consultation with `send`, sent again while the doctor's
 * writes change it under way (`keptChanges`). Each send begins at its own
 * moment and is answered as `readAnswered` says; what is given back is
 * marked with when the send that gave it began, to be weighed from then.
 */
export async function readConsultation(queryClient: QueryClient, encounterId: string, send: () => Promise<Consultation>): Promise<Consultation> {
  let since = 0;
  const read = await kept.read(encounterId, async () => {
    since = readBegins();
    const answer = await send();
    readAnswered(queryClient, answer, since);
    return answer;
  });
  return begunAt(read, since);
}

/**
 * Puts what a write gave back into the consultation already read, so the screen shows it without another audited read,
 * and into one being read, which may not have it yet, or may be newer: `change` is one of `consult-answers.ts`.
 * What it changes keeps when its read began. Only while the tab still works at the facility the write was made at
 * (`made`): one answered after it has moved is not put into what the next facility reads.
 */
export function changeConsultation(queryClient: QueryClient, encounterId: string, change: (known: Consultation) => Consultation, made: string | null): void {
  if (!stillAt(made))
    return;
  kept.changed(encounterId, change);
  queryClient.setQueryData<Consultation>(consultationKey(encounterId), known => (known ? begunAt(change(known), readStart(known)) : known));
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
