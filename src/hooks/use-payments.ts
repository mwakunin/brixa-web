"use client";

import { type QueryClient, useQueries, useQuery } from "@tanstack/react-query";

import type { BankPaymentsShown } from "@/lib/payments";

import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";

/*
 * What finding a payment and putting it right reads: the search, the
 * payment, the bills it counts on, and the cashier's own requests.
 */

export const paymentSearchKey = ["payments", "search"] as const;
export const paymentKey = (id: string) => ["payments", id, "record"] as const;
export const invoiceKey = (id: string) => ["invoices", id] as const;
export const refundsKey = ["refunds"] as const;
export const reversalsKey = ["payment-reversals"] as const;
export const toPayKey = ["refunds", "to-pay"] as const;
export const bankPaymentsKey = ["bank-payments"] as const;
export const unrecordedPromptsKey = ["mpesa", "unrecorded-prompts"] as const;

/**
 * Payments found (`GET /payments`), at most 20, newest first. Audited and
 * rate limited as a patient search is: read when Find is pressed, never as
 * it is typed, and not again because the window was looked at.
 */
export function usePaymentSearch(search: { q: string; on?: string } | null) {
  return useQuery({
    queryKey: [...paymentSearchKey, search],
    queryFn: async () => (await unwrap(api.GET("/payments", { params: { query: search! } }))).payments,
    enabled: search !== null,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  });
}

async function readPayment(id: string) {
  return unwrap(api.GET("/payments/{id}", { params: { path: { id } } }));
}

/**
 * The payment as it stands at this moment, shown wherever it is open: read
 * before its receipt or a refund's slip is printed, since another member of
 * staff may have reversed it after it was opened here. A read already under
 * way is stopped, not joined, and one begun meanwhile (a reversal made on
 * the panel) takes this one's place, so a late answer never puts back what
 * was there. Stopped by a second press it fails, rather than give what the
 * panel showed before; and it says at once that the connection is gone.
 */
export async function readPaymentNow(queryClient: QueryClient, id: string) {
  const queryKey = paymentKey(id);
  await queryClient.cancelQueries({ queryKey, exact: true }, { silent: true, revert: false });
  return queryClient.fetchQuery({ queryKey, queryFn: () => readPayment(id), staleTime: 0, networkMode: "always" });
}

/**
 * A payment and where it went (`GET /payments/{id}`): its bills, what is
 * left on it, and what was given back. Audited: read when it is opened.
 */
export function usePaymentRecord(id: string) {
  return useQuery({
    queryKey: paymentKey(id),
    queryFn: () => readPayment(id),
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
  });
}

/** The bills a payment counts on, each with its lines (`GET /invoices/{id}`), once asked for. */
export function useInvoices(ids: readonly string[], enabled: boolean) {
  return useQueries({
    queries: ids.map(id => ({
      queryKey: invoiceKey(id),
      queryFn: async () => unwrap(api.GET("/invoices/{id}", { params: { path: { id } } })),
      enabled,
      refetchOnWindowFocus: false,
    })),
  });
}

/**
 * Refunds and requests to reverse a payment, newest first, the latest 100 of
 * each (`GET /refunds`, `GET /payment-reversals`): what the cashier filters
 * to their own, waiting or decided today. Read as a desk's list is, when the
 * window is looked at too.
 */
export function useRequestsMade(enabled: boolean) {
  const refunds = useQuery({
    queryKey: refundsKey,
    queryFn: async () => (await unwrap(api.GET("/refunds"))).refunds,
    enabled,
  });
  const reversals = useQuery({
    queryKey: reversalsKey,
    queryFn: async () => (await unwrap(api.GET("/payment-reversals"))).reversals,
    enabled,
  });
  return { refunds, reversals };
}

/**
 * Refunds approved and not paid out yet (`GET /refunds?toPay=true`, at most
 * 100), the oldest approved first: the cashier's to pay out, read as the
 * desk's lists are, when the window is looked at too.
 */
export function useRefundsToPay() {
  return useQuery({
    queryKey: toPayKey,
    queryFn: async () => (await unwrap(api.GET("/refunds", { params: { query: { toPay: "true" } } }))).refunds
      .toSorted((a, b) => (a.decidedAt ?? a.requestedAt).localeCompare(b.decidedAt ?? b.requestedAt)),
  });
}

/**
 * Bank payments to look for on the bank's statement, at most 100, with how
 * many wait and how many were not found in all (`GET /bank-payments`).
 */
export function useBankPayments(show: BankPaymentsShown) {
  return useQuery({
    queryKey: [...bankPaymentsKey, show],
    queryFn: async () => unwrap(api.GET("/bank-payments", { params: { query: { show } } })),
    // Others take, mark and reverse payments meanwhile: opened, the list is as it stands.
    refetchOnMount: "always",
  });
}

/** What Safaricom said of prompts to a phone that could not be recorded as it came, oldest first (`GET /mpesa/unrecorded-callbacks`). */
export function useUnrecordedPrompts() {
  return useQuery({
    queryKey: unrecordedPromptsKey,
    queryFn: async () => (await unwrap(api.GET("/mpesa/unrecorded-callbacks"))).callbacks,
  });
}
