"use client";

import { createPortal } from "react-dom";

import type { Takings } from "@/lib/reports";

import { useWorking } from "@/components/facility-gate";
import { useSession } from "@/lib/auth-client";
import { businessDate, clockTime, printedDate } from "@/lib/dates";
import { daysSaid } from "@/lib/reports";
import { en } from "@/strings/en";

import { TakingsFigures } from "./takings-figures";

const words = en.reports;

/**
 * The takings on paper: the figures shown, under the facility and the days,
 * with who printed them and when. It stands beside the app in the page,
 * hidden until it is printed, and is then all that is (`.print-sheet`).
 */
export function TakingsSheet({ takings, at, today }: { takings: Takings; at: Date; today: string }) {
  const { facility } = useWorking();
  const { data: session } = useSession();
  return createPortal(
    <div data-page="portrait" className="print-sheet bg-white text-[10pt] leading-snug text-black">
      <div className="flex flex-col gap-4">
        <div>
          <p className="text-[14pt] font-bold">{words.sheetTitle(facility.name)}</p>
          <p className="text-[12pt]">{daysSaid(takings, today)}</p>
        </div>
        <TakingsFigures takings={takings} today={today} />
        <p>{words.noPatient}</p>
        <p>{words.printedBy(session?.user.name ?? "", en.dates.dayAndTime(printedDate(businessDate(at)), clockTime(at)))}</p>
      </div>
    </div>,
    document.body,
  );
}
