import type { Metadata } from "next";

import { en } from "@/strings/en";

import { SamePersonMarks } from "./marks";

export const metadata: Metadata = { title: en.marks.pageTitle };

/** The records marked as registered twice, for the administrator, who joins them later: opened from Staff. */
export default function SamePersonPage() {
  return <SamePersonMarks />;
}
