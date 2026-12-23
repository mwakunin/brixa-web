import type { Metadata } from "next";

import { en } from "@/strings/en";

import { ReportsDesk } from "./reports";

export const metadata: Metadata = { title: en.reports.pageTitle };

/** Reports (board 23): the takings, for finance, the administrator and the auditor. The first month's reports join it. */
export default function ReportsPage() {
  return <ReportsDesk />;
}
