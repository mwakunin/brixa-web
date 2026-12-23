"use client";

import { useQuery } from "@tanstack/react-query";

import type { Days } from "@/lib/controlled-drugs";

import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";

/**
 * The takings for the days asked for (`GET /reports/takings`), worked out by
 * the API at each read, from one snapshot. Each read is audited, as the
 * facility's money: read when days are chosen, or chosen again, and never
 * because the window was looked at or the connection came back. A read with
 * no answer is not sent again by itself either: the API may have read and
 * audited it, so asking again is the member of staff's Try again. Nor does
 * one wait offline to be sent on reconnect: it fails at once, and says so.
 */
export function useTakings({ from, to }: Days) {
  return useQuery({
    queryKey: ["takings", from, to],
    queryFn: () => unwrap(api.GET("/reports/takings", { params: { query: { from, to } } })),
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
    networkMode: "always",
  });
}
