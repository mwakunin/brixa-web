import type { Metadata } from "next";

import { en } from "@/strings/en";

import { CountsDesk } from "./counts";

export const metadata: Metadata = { title: en.counts.pageTitle };

/** Counts (board 18): the counts on the left, and on the right the sheet being counted, or what came of one. */
export default function CountsPage() {
  return <CountsDesk />;
}
