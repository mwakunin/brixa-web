"use client";

import { useQuery } from "@tanstack/react-query";

import type { paths } from "@/lib/api/schema";

import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";

/*
 * What the front desk reads besides patients: where people wait, the day's
 * bookings, and the lab's tests with their prices.
 */

type Appointment = paths["/appointments"]["get"]["responses"][200]["content"]["application/json"]["appointments"][number];
type OpenVisit = paths["/encounters/open"]["get"]["responses"][200]["content"]["application/json"]["visits"][number];

export const servicePointsKey = ["service-points"] as const;
export const appointmentsKey = (date: string) => ["appointments", date] as const;
export const openVisitsKey = ["encounters", "open"] as const;

/** Triage and the clinics, each with how many are waiting there now (`GET /service-points`). */
export function useServicePoints() {
  return useQuery({
    queryKey: servicePointsKey,
    queryFn: async () => (await unwrap(api.GET("/service-points"))).servicePoints,
  });
}

/**
 * A day's appointments, by time (`GET /appointments?date=`): the desk's own
 * list, like a queue, so it is read when the desk opens and again when the
 * window is looked at. The API gives 200 a page; a busier day is read page
 * by page until all are in.
 */
export function useAppointments(date: string) {
  return useQuery({
    queryKey: appointmentsKey(date),
    queryFn: async () => {
      const all: Appointment[] = [];
      for (;;) {
        const page = await unwrap(api.GET("/appointments", { params: { query: { date, offset: all.length } } }));
        all.push(...page.appointments);
        if (page.appointments.length === 0 || all.length >= page.total)
          return all;
      }
    },
  });
}

/** How many open visits the API lists at once. */
const OPEN_VISITS_PAGE = 200;

/**
 * The visits still open, from any day, oldest first (`GET /encounters/open`):
 * the front desk's list at closing (board 12d). Audited, as a list of
 * patients is, so read when the list is opened and after it is acted on,
 * never because the window was looked at. Read page by page until all are in.
 */
export function useOpenVisits() {
  return useQuery({
    queryKey: openVisitsKey,
    queryFn: async () => {
      const all: OpenVisit[] = [];
      for (;;) {
        const page = await unwrap(api.GET("/encounters/open", { params: { query: { offset: all.length } } }));
        all.push(...page.visits);
        if (page.visits.length < OPEN_VISITS_PAGE)
          return all;
      }
    },
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
  });
}

export const priceListKey = ["billable-items"] as const;

export const labTestsKey = ["lab-tests"] as const;

/** Whether a desk reads a list afresh each time it is opened, for one that changes it, rather than use what was read minutes ago. */
interface Reading { afresh?: boolean }

/** The lab's tests (`GET /lab-tests`), and the item catalogue with today's cash prices (`GET /billable-items`). */
export function useLabTests({ afresh = false }: Reading = {}) {
  return useQuery({
    queryKey: labTestsKey,
    queryFn: async () => (await unwrap(api.GET("/lab-tests"))).tests,
    staleTime: 5 * 60_000,
    refetchOnMount: afresh ? "always" : true,
  });
}

export function usePriceList({ afresh = false }: Reading = {}) {
  return useQuery({
    queryKey: priceListKey,
    queryFn: async () => (await unwrap(api.GET("/billable-items"))).items,
    staleTime: 5 * 60_000,
    refetchOnMount: afresh ? "always" : true,
  });
}
