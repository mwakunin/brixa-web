"use client";

import { useQuery } from "@tanstack/react-query";

import type { ToReview, Whose } from "@/lib/reviews";

import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";

/** How many results the API lists at once. */
const PAGE = 100;

export const reviewsKey = (whose: Whose) => ["results-to-review", whose] as const;

/**
 * The results to review (`GET /results-to-review`): critical first, then
 * not normal, then the longest waiting, read page by page until all are in.
 * Audited, as it names patients, so it is read when the desk opens, when the
 * list is changed or looked at again, and after a result is marked read;
 * not on a timer. `restricted`: those left off, which the person may not see.
 */
export function useResultsToReview(whose: Whose) {
  return useQuery({
    queryKey: reviewsKey(whose),
    queryFn: async () => {
      const results: ToReview[] = [];
      for (;;) {
        const page = await unwrap(api.GET("/results-to-review", { params: { query: { scope: whose, offset: results.length } } }));
        results.push(...page.results);
        if (page.results.length < PAGE)
          return { results, restricted: page.restricted };
      }
    },
  });
}
