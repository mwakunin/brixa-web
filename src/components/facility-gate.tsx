"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { createContext, use, useEffect, useState } from "react";

import { PageFailed, PageLoading } from "@/components/page-states";
import { useMyFacilities } from "@/hooks/use-my-facilities";
import { failureText } from "@/lib/api/refusal";
import { type MyFacility, settle } from "@/lib/facility";
import { facilitiesHref } from "@/lib/navigation";
import { en } from "@/strings/en";

interface Working {
  /** The facility being worked in: every tenant request names it. */
  facility: MyFacility;
  /** Everywhere this person works, for the header's "Switch facility". */
  facilities: MyFacility[];
}

const WorkingContext = createContext<Working | null>(null);

/** The facility the page below is working in. */
export function useWorking(): Working {
  const working = use(WorkingContext);
  if (!working)
    throw new Error("useWorking is for pages inside FacilityGate");
  return working;
}

/**
 * Shows its pages once there is a facility to work in.
 *
 * Someone with one open facility goes straight in; someone with several goes
 * back to the one this tab or browser chose, or to the picker, and comes back
 * here once they have chosen. The choice is checked against `/me/facilities`
 * when the page loads and whenever that list is fetched again, so a
 * membership that has ended or a facility since suspended is not offered.
 * Between fetches the API is the control: it refuses every request for a
 * facility that is suspended or no longer theirs, and the screen shows why.
 *
 * When the list fetched again moves the tab to another facility under the
 * pages (the one they showed closed to this person, and one other is open),
 * the pages start afresh there: what they read, and the forms they held,
 * were the other facility's.
 */
export function FacilityGate({ children }: { children: React.ReactNode }) {
  const { data: facilities, error, refetch } = useMyFacilities();
  const router = useRouter();
  const queryClient = useQueryClient();
  // Pinned to this tab before anything below renders, so the first request it makes already names the facility it shows.
  const where = facilities ? settle(facilities) : null;
  const mustChoose = where !== null && where.kind !== "in";
  const facilityId = where?.kind === "in" ? where.facility.id : null;
  // The facility the pages below were shown for, and whether another has taken its place under them.
  const [shown, setShown] = useState(facilityId);
  if (shown === null && facilityId !== null)
    setShown(facilityId);
  const moved = facilityId !== null && shown !== null && facilityId !== shown;

  useEffect(() => {
    if (mustChoose)
      router.replace(facilitiesHref(window.location.pathname + window.location.search));
  }, [mustChoose, router]);

  // Once the pages below have gone, what they read at the other facility goes too, as at the picker: only who this
  // person is stays, and a read still under way is stopped first, so none lands after. Then they are shown again, for
  // the facility the tab is in now.
  useEffect(() => {
    if (!moved || facilityId === null)
      return;
    let current = true;
    const others = { predicate: (query: { queryKey: readonly unknown[] }) => query.queryKey[0] !== "me" };
    void queryClient.cancelQueries(others).then(() => {
      queryClient.removeQueries(others);
      if (current)
        setShown(facilityId);
    });
    return () => {
      current = false;
    };
  }, [moved, facilityId, queryClient]);

  if (facilities && where?.kind === "in" && !moved)
    return <WorkingContext value={{ facility: where.facility, facilities }}>{children}</WorkingContext>;
  if (error && !facilities)
    return <PageFailed message={failureText(error)} onRetry={() => void refetch()} />;
  return <PageLoading message={en.facilities.loading} />;
}
