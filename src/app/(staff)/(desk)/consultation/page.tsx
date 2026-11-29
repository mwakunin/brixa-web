import type { Metadata } from "next";

import { Suspense } from "react";

import { en } from "@/strings/en";

import { ConsultationDesk } from "./consultation";

export const metadata: Metadata = { title: en.consultation.pageTitle };

/** Consultation (the journey's screen 5): the clinic's queue, and the patient with the doctor. */
export default function ConsultationPage() {
  return (
    // The clinic and the patient chosen are read from the address, which is known only in the browser.
    <Suspense>
      <ConsultationDesk />
    </Suspense>
  );
}
