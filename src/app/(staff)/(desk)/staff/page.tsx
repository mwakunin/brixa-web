import type { Metadata } from "next";

import { en } from "@/strings/en";

import { StaffDesk } from "./staff";

export const metadata: Metadata = { title: en.staffDesk.pageTitle };

/** Staff (board 21): the administrator's list of everyone here on the left, and on the right the one opened, an invitation or a stand-in. */
export default function StaffPage() {
  return <StaffDesk />;
}
