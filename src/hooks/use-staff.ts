"use client";

import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";

export const staffNamesKey = ["staff", "names"] as const;

/** How long the names read are taken as they are: staff join and leave seldom. */
const STAFF_NAMES_FRESH_MS = 5 * 60_000;

/**
 * Everyone working here, by name (`GET /staff/names`), to name a witness or
 * who checked a delivery. Names only, so not audited, and read when a screen
 * first asks for one.
 */
export function useStaffNames() {
  return useQuery({
    queryKey: staffNamesKey,
    queryFn: async () => (await unwrap(api.GET("/staff/names"))).staff,
    staleTime: STAFF_NAMES_FRESH_MS,
  });
}

export const membersKey = ["staff", "members"] as const;
export const invitationsKey = ["staff", "invitations"] as const;
export const standInsKey = ["stand-ins"] as const;

/** Everyone working here, with their roles, licence and private records (`GET /staff/members`): the administrator's. Read each time the desk opens. */
export function useMembers() {
  return useQuery({
    queryKey: membersKey,
    queryFn: async () => (await unwrap(api.GET("/staff/members"))).members,
    refetchOnMount: "always",
  });
}

/** The invitations sent from here, newest first (`GET /staff/invitations`): every one still open, and the latest answered. */
export function useInvitations() {
  return useQuery({
    queryKey: invitationsKey,
    queryFn: async () => (await unwrap(api.GET("/staff/invitations"))).invitations,
    refetchOnMount: "always",
  });
}

/** Who stands in, for which role, and when (`GET /stand-ins`). */
export function useStandIns() {
  return useQuery({
    queryKey: standInsKey,
    queryFn: async () => (await unwrap(api.GET("/stand-ins"))).standIns,
    refetchOnMount: "always",
  });
}
