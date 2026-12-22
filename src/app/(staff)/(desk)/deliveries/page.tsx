import type { Metadata } from "next";

import { en } from "@/strings/en";

import { DeliveriesDesk } from "./deliveries";

export const metadata: Metadata = { title: en.deliveries.pageTitle };

/** Deliveries (board 16): the store's deliveries on the left, and a new one, or one received, on the right. */
export default function DeliveriesPage() {
  return <DeliveriesDesk />;
}
