"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";

import type { Approval } from "@/lib/approvals";

import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";

/*
 * Approvals (`GET /approvals`): every request this person decides, waiting,
 * and those decided since a day. Each read names patients and is audited, so
 * it is read when the screen opens and when the window is looked at again,
 * as a queue is.
 */

export const approvalsKey = ["approvals"] as const;
const listKey = (since: string | null) => [...approvalsKey, since] as const;
export const unreviewedKey = ["break-glass", "unreviewed"] as const;

/** How many waiting requests the API gives at a time. */
const PAGE = 200;

/**
 * What waits for this person, read page by page until all are in, with the
 * decisions since `since` (a Nairobi day; a week back when null) and how
 * many of each type wait.
 */
export function useApprovals(since: string | null) {
  return useQuery({
    queryKey: listKey(since),
    queryFn: async () => {
      const query = since ? { decidedSince: since } : {};
      const first = await unwrap(api.GET("/approvals", { params: { query } }));
      const waiting: Approval[] = [...first.waiting];
      for (let page = first.waiting; page.length === PAGE;) {
        page = (await unwrap(api.GET("/approvals", { params: { query: { ...query, offset: waiting.length } } }))).waiting;
        waiting.push(...page);
      }
      return { types: first.types, waiting, decided: first.decided };
    },
    // Reaching further back keeps showing what was read while the longer list comes.
    placeholderData: keepPreviousData,
  });
}

/**
 * The private records opened and not reviewed yet (`GET /break-glass`), read
 * only by those who review them: which of them is a locked record, looked at
 * now, and how many each person opened.
 */
export function useOpenings(enabled: boolean) {
  return useQuery({
    queryKey: unreviewedKey,
    queryFn: async () => unwrap(api.GET("/break-glass", { params: { query: { unreviewed: "true" } } })),
    enabled,
  });
}
