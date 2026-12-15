"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";

/** The fewest characters the API searches on, and the most (brixa-api `routes/patients/patients.routes.ts`). */
export const SEARCH_MIN_LENGTH = 2;
export const SEARCH_MAX_LENGTH = 100;

/*
 * Every read here is audited by the API: a search, the opening of a record,
 * the list of a patient's visits. Each is fetched when the person asks for
 * it, never ahead of time, and is not fetched again just because the window
 * was looked at (CLAUDE.md §4.7).
 */

export const patientKey = (id: string) => ["patients", id] as const;
/** Every search for patients: asked again when a change to a record changes what a search shows. */
export const searchesKey = ["patients", "search"] as const;
export const visitsKey = (patientId: string) => ["patients", patientId, "visits"] as const;
export const patientAppointmentsKey = (patientId: string) => ["patients", patientId, "appointments"] as const;

/** Patients matching what was typed (`GET /patients?q=`); the last matches stay shown while the next are found. */
export function usePatientSearch(q: string) {
  return useQuery({
    queryKey: [...searchesKey, q],
    queryFn: async () => (await unwrap(api.GET("/patients", { params: { query: { q } } }))).patients,
    enabled: q.length >= SEARCH_MIN_LENGTH,
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: false,
  });
}

/**
 * A patient's record (`GET /patients/{id}`). Each opening of the record is
 * a read, and so recorded, however recently it was last read: what was read
 * before shows while it runs. Not read until `enabled`.
 */
export function usePatient(id: string, enabled = true) {
  return useQuery({
    queryKey: patientKey(id),
    queryFn: () => unwrap(api.GET("/patients/{id}", { params: { path: { id } } })),
    enabled,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
  });
}

/** How many visits the API lists at once. */
export const VISITS_PAGE = 100;

/** A patient's latest visits, newest first (`GET /encounters?patientId=`), read at each opening as the record is: the first page, which the earlier visits say when it is full. `failsOffline`: asked for offline, it fails and says so, rather than waiting for the connection. */
export function usePatientVisits(patientId: string, { failsOffline = false } = {}) {
  return useQuery({
    queryKey: visitsKey(patientId),
    queryFn: async () => (await unwrap(api.GET("/encounters", { params: { query: { patientId } } }))).encounters,
    ...(failsOffline ? { networkMode: "always" as const } : {}),
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
  });
}

/** A patient's appointments, latest day first, cancelled ones too (`GET /patients/{id}/appointments`): the first page of 50, which says how many there are in all. Read each time they are asked for, and after a change to one. */
export function usePatientAppointments(patientId: string) {
  return useQuery({
    queryKey: patientAppointmentsKey(patientId),
    queryFn: () => unwrap(api.GET("/patients/{id}/appointments", { params: { path: { id: patientId } } })),
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
  });
}
