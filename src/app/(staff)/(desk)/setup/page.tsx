import type { Metadata } from "next";

import { en } from "@/strings/en";

import { SetupDesk } from "./setup";

export const metadata: Metadata = { title: en.setup.pageTitle };

/** Setup, the administrator's: the hospital's details, its triage points and clinics, and its stores. Built from the Rules board, without a sketch. */
export default function SetupPage() {
  return <SetupDesk />;
}
