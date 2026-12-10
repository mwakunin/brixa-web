import type { Metadata } from "next";

import { en } from "@/strings/en";

import { ReviewDesk } from "./review";

export const metadata: Metadata = { title: en.reviews.pageTitle };

/** Results to review (board 11): results back after the patient went home, on the left, and the one chosen on the right. */
export default function ResultsToReviewPage() {
  return <ReviewDesk />;
}
