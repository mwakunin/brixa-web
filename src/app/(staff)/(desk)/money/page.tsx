import type { Metadata } from "next";

import { Suspense } from "react";

import { en } from "@/strings/en";

import { Money } from "./money";

export const metadata: Metadata = { title: en.money.pageTitle };

/** Money (board 13): a payment found, and put right, by finance or the administrator. */
export default function MoneyPage() {
  return (
    // The payment chosen is read from the address, which is known only in the browser.
    <Suspense>
      <Money />
    </Suspense>
  );
}
