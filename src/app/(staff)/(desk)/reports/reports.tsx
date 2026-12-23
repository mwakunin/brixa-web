"use client";

import { useId } from "react";

import { Row } from "@/components/work-list";
import { en } from "@/strings/en";

import { TakingsReport } from "./takings";

const words = en.reports;

/**
 * The Reports desk: the reports on the left, the one open on the right. The
 * takings are the one built: the first month's reports join the list when
 * they are.
 */
export function ReportsDesk() {
  const everyDay = useId();
  return (
    <main className="flex min-h-0 w-full flex-1 gap-5 px-6 py-4">
      <section aria-label={words.list} className="flex min-h-0 w-[300px] shrink-0 flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-card p-5 lg:w-[340px]">
        <h2 id={everyDay} className="text-lg font-semibold">{words.everyDay}</h2>
        <ul aria-labelledby={everyDay} className="flex flex-col gap-2">
          <Row chosen name={words.takings} line={words.takingsLine} action="" actionLabel="" onChoose={() => {}} />
        </ul>
      </section>
      <TakingsReport />
    </main>
  );
}
