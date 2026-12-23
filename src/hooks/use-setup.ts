"use client";

import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";

import { storesKey } from "./use-stores";

/*
 * What the Setup desk reads besides the triage points and clinics
 * (`useServicePoints`) and the price list (`usePriceList`): none of it names
 * a patient, so none of it is audited.
 */

export const facilityKey = ["facility"] as const;

/** The hospital's details (`GET /facility`): its codes, phone, address and paper numbers. */
export function useFacilityDetails() {
  return useQuery({
    queryKey: facilityKey,
    queryFn: async () => unwrap(api.GET("/facility")),
  });
}

/** Every store, retired ones too, by name (`GET /stores`): the same read the stores desks choose the pharmacy from. */
export function useAllStores() {
  return useQuery({
    queryKey: storesKey,
    queryFn: async () => (await unwrap(api.GET("/stores"))).stores,
  });
}
