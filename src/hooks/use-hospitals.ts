"use client";

import { type QueryClient, useQuery } from "@tanstack/react-query";

import type { Hospital } from "@/lib/hospitals";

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

/** Puts what a write answered about a hospital on the list already read, stopping a read of it begun before; the list is still to be read again. */
export async function keepHospital(queryClient: QueryClient, id: string, answered: Partial<Hospital>): Promise<void> {
  await queryClient.cancelQueries({ queryKey: hospitalsKey, exact: true });
  queryClient.setQueryData<Hospital[]>(hospitalsKey, known => known?.map(one => (one.id === id ? { ...one, ...answered } : one)));
}
