"use client";

import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";
import { settingsKept } from "@/lib/mpesa-setup";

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

export const mpesaKey = ["mpesa-settings"] as const;

/** How often Safaricom's answer about the paybill is looked for, while it is awaited. */
const MPESA_CHECK_MS = 5_000;

/** The hospital's M-Pesa paybill, or null when none is connected (`GET /mpesa/settings`): read again until Safaricom has accepted it. */
export function useMpesaSettings() {
  return useQuery({
    queryKey: mpesaKey,
    queryFn: async () => {
      const { settings } = await unwrap(api.GET("/mpesa/settings"));
      return settings && settingsKept(settings);
    },
    refetchInterval: query => (query.state.data && query.state.data.urlsRegisteredAt === null ? MPESA_CHECK_MS : false),
  });
}

/** Every store, retired ones too, by name (`GET /stores`): the same read the stores desks choose the pharmacy from. */
export function useAllStores() {
  return useQuery({
    queryKey: storesKey,
    queryFn: async () => (await unwrap(api.GET("/stores"))).stores,
  });
}
