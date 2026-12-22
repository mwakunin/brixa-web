import type { Metadata } from "next";

import { en } from "@/strings/en";

import { PricesDesk } from "./prices";

export const metadata: Metadata = { title: en.prices.pageTitle };

/** Prices (board 22): the requests and the price list on the left, and on the right new prices to ask for, or a request opened. */
export default function PricesPage() {
  return <PricesDesk />;
}
