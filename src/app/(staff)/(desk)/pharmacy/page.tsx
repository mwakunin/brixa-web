import type { Metadata } from "next";

import { en } from "@/strings/en";

import { PharmacyDesk } from "./pharmacy";

export const metadata: Metadata = { title: en.pharmacy.pageTitle };

/** The pharmacy (the journey's screen 8): its work on the left, and the prescription or prepared medicines chosen on the right. */
export default function PharmacyPage() {
  return <PharmacyDesk />;
}
