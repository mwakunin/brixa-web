"use client";

import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";

/** How often the lab's work is read while the desk is open: new tests and results to check show without anyone pressing. */
const WORKLIST_CHECK_MS = 30_000;

export const labWorklistKey = ["lab", "worklist"] as const;

/**
 * The lab's work (`GET /lab/worklist`): tests to collect, specimens in the
 * lab and results to verify, urgent first. Audited, as it names patients and
 * their tests. It is the desk's own list, like a queue, so it is read every
 * half minute while the desk is shown, and again when the window is looked at.
 */
export function useLabWorklist() {
  return useQuery({
    queryKey: labWorklistKey,
    queryFn: async () => unwrap(api.GET("/lab/worklist")),
    refetchInterval: WORKLIST_CHECK_MS,
  });
}
