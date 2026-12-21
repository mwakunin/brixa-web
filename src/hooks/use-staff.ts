"use client";

import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";

export const staffNamesKey = ["staff", "names"] as const;

/** How long the names read are taken as they are: staff join and leave seldom. */
const STAFF_NAMES_FRESH_MS = 5 * 60_000;

/**
 * Everyone working here, by name (`GET /staff/names`), to name a witness or
 * who checked a delivery. Names only, so not audited, and read when a screen
 * first asks for one.
 */
export function useStaffNames() {
  return useQuery({
    queryKey: staffNamesKey,
    queryFn: async () => (await unwrap(api.GET("/staff/names"))).staff,
    staleTime: STAFF_NAMES_FRESH_MS,
  });
}
