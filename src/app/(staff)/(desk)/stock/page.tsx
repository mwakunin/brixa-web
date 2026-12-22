import type { Metadata } from "next";

import { en } from "@/strings/en";

import { StockDesk } from "./stock";

export const metadata: Metadata = { title: en.stock.pageTitle };

/** Stock (board 15): what needs attention on the left, and an item's batches and reorder level on the right. */
export default function StockPage() {
  return <StockDesk />;
}
