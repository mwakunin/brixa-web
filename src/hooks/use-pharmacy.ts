"use client";

import { type QueryClient, useQuery } from "@tanstack/react-query";

import type { PrepareBody } from "@/lib/pharmacy";

import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";

/** How often the pharmacy's work is read while the desk is open: new prescriptions, and what was paid, show without anyone pressing. */
const WORKLIST_CHECK_MS = 30_000;

export const pharmacyWorklistKey = ["pharmacy", "worklist"] as const;
const prescriptionKey = (orderId: string) => ["pharmacy", "prescription", orderId] as const;

/**
 * The pharmacy's work (`GET /pharmacy/worklist`): prescriptions with a
 * medicine to give, and what is prepared to hand over. Audited, as it names
 * patients and their medicines. It is the desk's own list, like a queue, so
 * it is read every half minute while the desk is shown, and again when the
 * window is looked at.
 */
export function usePharmacyWorklist() {
  return useQuery({
    queryKey: pharmacyWorklistKey,
    queryFn: async () => unwrap(api.GET("/pharmacy/worklist")),
    refetchInterval: WORKLIST_CHECK_MS,
  });
}

/**
 * A prescription opened, to prepare it or to hand it over, in one read (`GET /pharmacy/prescriptions/{id}`):
 * how each medicine is taken, the patient's allergies, and each product it
 * may be given from, with the shelf's stock. Audited as a view of the visit,
 * so it is read when it is opened and after a press that may have changed
 * it, not because the window was looked at or the connection came back.
 */
export function usePrescription(orderId: string) {
  return useQuery({
    queryKey: prescriptionKey(orderId),
    queryFn: async () => unwrap(api.GET("/pharmacy/prescriptions/{id}", { params: { path: { id: orderId } } })),
    networkMode: "always",
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

/**
 * Drops a prescription as it was read, once a press has changed it: opened
 * again, it is never shown as it was before. `leaving`: the panel that shows
 * it pressed it, and gives way to another. Otherwise it was left before the
 * answer came: a panel that shows it again since keeps it, and reads it again.
 */
export function forgetPrescription(queryClient: QueryClient, orderId: string, leaving: boolean): void {
  const queryKey = prescriptionKey(orderId);
  if (leaving) {
    queryClient.removeQueries({ queryKey });
    return;
  }
  queryClient.removeQueries({ queryKey, type: "inactive" });
  void queryClient.refetchQueries({ queryKey, type: "active" });
}

/**
 * The price of preparing `body` (`POST /dispenses/quote`), asked once
 * nothing more is being typed, and again each time the prescription is read
 * (`readAt`). It takes nothing, charges nothing and names no patient, so it
 * is not audited, and asking twice does nothing twice.
 */
export function useQuote(body: PrepareBody | null, readAt: number, wanted: boolean) {
  return useQuery({
    queryKey: ["pharmacy", "quote", body, readAt],
    queryFn: async ({ signal }) => unwrap(api.POST("/dispenses/quote", { body: body!, signal })),
    enabled: body !== null && wanted,
    networkMode: "always",
    staleTime: 0,
    gcTime: 60_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}
