import type { Metadata } from "next";

import { en } from "@/strings/en";

import { LabTestsDesk } from "./lab-tests";

export const metadata: Metadata = { title: en.labTests.pageTitle };

/** Lab tests, the lab supervisor's and the administrator's: each lab item set up as a test doctors can order. Built from the Rules board, without a sketch. */
export default function LabTestsPage() {
  return <LabTestsDesk />;
}
