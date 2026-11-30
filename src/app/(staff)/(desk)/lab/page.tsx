import type { Metadata } from "next";

import { en } from "@/strings/en";

import { LabDesk } from "./lab";

export const metadata: Metadata = { title: en.lab.pageTitle };

/** The lab (the journey's screen 6): the lab's work on the left, and the patient or specimen chosen on the right. */
export default function LabPage() {
  return <LabDesk />;
}
