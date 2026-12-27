"use client";

import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";

export const hospitalsKey = ["hospitals"] as const;

/** Every hospital on Brixa, by name (`GET /superadmin/facilities`): Brixa support's. */
export async function readHospitals(signal?: AbortSignal) {
  return (await unwrap(api.GET("/superadmin/facilities", { signal }))).facilities;
}

export function useHospitals() {
  return useQuery({ queryKey: hospitalsKey, queryFn: ({ signal }) => readHospitals(signal) });
}
