"use client";

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";

import type { paths } from "@/lib/api/schema";

import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";

/** A record marked as the same person as another, with the one kept (`GET /patients/same-person`). */
export type SamePersonMark = paths["/patients/same-person"]["get"]["responses"][200]["content"]["application/json"]["marks"][number];

export const priceChangesKey = ["price-changes"] as const;
export const marksKey = ["patients", "same-person"] as const;

/** The API's page of marks. */
export const MARKS_PAGE = 50;

/**
 * The requests for new prices, newest first (`GET /price-changes`): the
 * latest 100, waiting and decided. Read again every half minute, as another
 * person decides them.
 */
export function usePriceChanges(enabled = true) {
  return useQuery({
    queryKey: priceChangesKey,
    queryFn: async () => (await unwrap(api.GET("/price-changes"))).changes,
    enabled,
    refetchInterval: 30_000,
  });
}

/**
 * The records marked as the same person as another, oldest first, a page
 * at a time, each read only when asked for: every read is audited, so none
 * is made again by itself, only when the page is opened and once a mark is
 * undone.
 */
export function useSamePersonMarks(enabled: boolean) {
  return useInfiniteQuery({
    queryKey: marksKey,
    queryFn: async ({ pageParam }) => (await unwrap(api.GET("/patients/same-person", { params: { query: { offset: pageParam } } }))).marks,
    initialPageParam: 0,
    getNextPageParam: (last, pages) => (last.length === MARKS_PAGE ? pages.length * MARKS_PAGE : undefined),
    enabled,
    staleTime: Infinity,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
  });
}
