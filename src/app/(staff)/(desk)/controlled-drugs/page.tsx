import type { Metadata } from "next";

import { en } from "@/strings/en";

import { ControlledDrugsDesk } from "./controlled-drugs";

export const metadata: Metadata = { title: en.controlledDrugs.pageTitle };

/** Controlled drugs (board 20): each with its balance on the left, and on the right the register of the one opened. */
export default function ControlledDrugsPage() {
  return <ControlledDrugsDesk />;
}
