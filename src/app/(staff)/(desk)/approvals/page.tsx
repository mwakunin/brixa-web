import type { Metadata } from "next";

import { Suspense } from "react";

import { en } from "@/strings/en";

import { Approvals } from "./approvals";

export const metadata: Metadata = { title: en.approvals.pageTitle };

/** Approvals (board 14, and 14b on a phone): what waits for this person to decide, and the one chosen. */
export default function ApprovalsPage() {
  return (
    // The request chosen is read from the address, which is known only in the browser.
    <Suspense>
      <Approvals />
    </Suspense>
  );
}
