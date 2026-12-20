"use client";

import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";

/*
 * Waivers (`GET /adjustments`) asked for on one visit's bills. The read names
 * the patient and is audited, so it is read when the bill is opened. The
 * in-charge decides them in Approvals.
 */

export const adjustmentsKey = ["adjustments"] as const;
const visitWaiversKey = (encounterId: string) => [...adjustmentsKey, "visit", encounterId] as const;

/**
 * The waivers asked for on one visit's bills and still waiting
 * (`?encounterId=&status=pending`): read when the cashier opens the visit's
 * bill, and not again because the window was looked at.
 */
export function useVisitWaivers(encounterId: string, enabled: boolean) {
  return useQuery({
    queryKey: visitWaiversKey(encounterId),
    queryFn: async () => (await unwrap(api.GET("/adjustments", { params: { query: { encounterId, status: "pending" } } }))).adjustments,
    enabled,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
  });
}
