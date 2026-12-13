"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";

/** How often the lab's work is read while the desk is open: new tests and results to check show without anyone pressing. */
const WORKLIST_CHECK_MS = 30_000;

export const labWorklistKey = ["lab", "worklist"] as const;

/**
 * The lab's work (`GET /lab/worklist`): tests to collect, specimens in the
 * lab and results to verify, urgent first. Audited, as it names patients and
 * their tests. It is the desk's own list, like a queue, so it is read every
 * half minute while the desk is shown, and again when the window is looked at.
 */
export function useLabWorklist() {
  return useQuery({
    queryKey: labWorklistKey,
    queryFn: async () => unwrap(api.GET("/lab/worklist")),
    refetchInterval: WORKLIST_CHECK_MS,
  });
}

/** The fewest characters the API finds a specimen on, and the most (brixa-api `GET /lab/specimens`). */
export const FIND_MIN_LENGTH = 2;
export const FIND_MAX_LENGTH = 100;
/** The most specimens one find answers with, newest first. */
export const FOUND_MOST = 20;

/**
 * Specimens found by what was typed (`GET /lab/specimens?q=`): the lab
 * number, or the patient's name with the age, or their patient number, any
 * day, newest first. Audited, so read only as the lab types, never again
 * because the window was looked at; the last found stay shown meanwhile.
 */
export function useFoundSpecimens(q: string) {
  return useQuery({
    queryKey: ["lab", "specimens", q],
    queryFn: async () => (await unwrap(api.GET("/lab/specimens", { params: { query: { q } } }))).specimens,
    enabled: q.length >= FIND_MIN_LENGTH,
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: false,
  });
}

/**
 * A specimen opened (`GET /specimens/{id}`), each test with its current
 * result in full. Audited: read each time it is opened, never ahead of time,
 * nor again because the window was looked at or the connection came back.
 */
export function useOpenedSpecimen(id: string) {
  return useQuery({
    queryKey: ["lab", "specimen", id],
    queryFn: async () => unwrap(api.GET("/specimens/{id}", { params: { path: { id } } })),
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}
