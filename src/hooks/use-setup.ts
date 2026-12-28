"use client";

import { type QueryClient, useQuery } from "@tanstack/react-query";

import type { MpesaSettings } from "@/lib/mpesa-setup";

import { api } from "@/lib/api/client";
import { ApiError, EmptyAnswer, unwrap } from "@/lib/api/refusal";
import { putAnswer, readAfresh } from "@/lib/api/repeat-safe";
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

async function readMpesa(signal?: AbortSignal): Promise<MpesaSettings | null> {
  const { settings } = await unwrap(api.GET("/mpesa/settings", { signal }));
  return settings && settingsKept(settings);
}

/**
 * Puts the paybill as a write answered it into what the desk shows, and
 * gives it. An answer given again, from the first time its key was sent, may
 * be older than what Safaricom has said since: the paybill is read afresh
 * instead. A read refused leaves the write's outcome awaited, as one with no
 * answer does: Try again sends the same key and reads again.
 */
export async function keepMpesa(queryClient: QueryClient, key: string, { data, replayed }: { data: { settings: Parameters<typeof settingsKept>[0] }; replayed: boolean }, signal: AbortSignal): Promise<MpesaSettings> {
  const answered = settingsKept(data.settings);
  if (replayed) {
    await readAfresh(queryClient, key, mpesaKey, () => readMpesa(signal)).catch((error: unknown) => {
      throw error instanceof ApiError ? new EmptyAnswer(error.status ?? 200) : error;
    });
  }
  else {
    await putAnswer<MpesaSettings | null>(queryClient, key, mpesaKey, answered);
  }
  return answered;
}

/** The hospital's M-Pesa paybill, or null when none is connected (`GET /mpesa/settings`): read again until Safaricom has accepted it. */
export function useMpesaSettings() {
  return useQuery({
    queryKey: mpesaKey,
    queryFn: () => readMpesa(),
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
