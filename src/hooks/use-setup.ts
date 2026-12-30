"use client";

import { type QueryClient, useQuery } from "@tanstack/react-query";

import type { MyFacility } from "@/lib/facility";
import type { MpesaSettings } from "@/lib/mpesa-setup";
import type { FacilityDetails } from "@/lib/setup";

import { api } from "@/lib/api/client";
import { ApiError, EmptyAnswer, unwrap } from "@/lib/api/refusal";
import { inTurn, putAnswer, readAfresh } from "@/lib/api/repeat-safe";
import { shownPicture } from "@/lib/facility-images";
import { settingsKept } from "@/lib/mpesa-setup";

import { myFacilitiesKey } from "./use-my-facilities";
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

/** The reads of the hospital's details after a save, one at a time (`keepFacility`). */
const facilityReads = new Map<string, Promise<void>>();

/**
 * Reads the hospital's details afresh once a save of any of them is
 * answered: its phone and address, its logo or its letterhead. The answer
 * itself is not shown: given again from the first time its key was sent, it
 * may be older than another save made since, and would take a new logo off
 * the screen. The logo in the header, which is shown from the list of where
 * the person works, follows. A read refused leaves the write's outcome
 * awaited, as `keepMpesa` does. Two saves answered together read in turn:
 * the second would stop the first's read, which would then put back the
 * logo there was before it.
 */
export function keepFacility(queryClient: QueryClient, key: string, signal: AbortSignal): Promise<void> {
  return inTurn(facilityReads, "facility", async () => {
    const now = await readAfresh<FacilityDetails>(queryClient, key, facilityKey, () => unwrap(api.GET("/facility", { signal }))).catch((error: unknown) => {
      throw error instanceof ApiError ? new EmptyAnswer(error.status ?? 200) : error;
    });
    if (now)
      await putAnswer<MyFacility[]>(queryClient, key, myFacilitiesKey, mine => mine?.map(one => (one.id === now.id ? { ...one, logoId: now.logoId } : one)));
  });
}

/** The hospital's logo or letterhead (`GET /facility/images/{id}`), for a page to show. It never changes under its id, so it is read once. */
export function useFacilityPicture(id: string) {
  return useQuery({
    queryKey: ["facility-picture", id],
    queryFn: async () => shownPicture(await unwrap(api.GET("/facility/images/{id}", { params: { path: { id } }, parseAs: "blob" }))),
    staleTime: Infinity,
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
 * Reads the paybill afresh once a write is answered, and gives it as that
 * write answered it. The answer itself is not shown: slow to come, or given
 * again from the first time its key was sent, it may be older than what
 * Safaricom has said since. A read refused leaves the write's outcome
 * awaited, as one with no answer does: Try again sends the same key and
 * reads again.
 */
export async function keepMpesa(queryClient: QueryClient, key: string, data: { settings: Parameters<typeof settingsKept>[0] }, signal: AbortSignal): Promise<MpesaSettings> {
  await readAfresh(queryClient, key, mpesaKey, () => readMpesa(signal)).catch((error: unknown) => {
    throw error instanceof ApiError ? new EmptyAnswer(error.status ?? 200) : error;
  });
  return settingsKept(data.settings);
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
