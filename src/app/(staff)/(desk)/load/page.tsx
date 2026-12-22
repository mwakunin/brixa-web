import type { Metadata } from "next";

import { en } from "@/strings/en";

import { LoadSheets } from "./load-sheets";

export const metadata: Metadata = { title: en.loadSheets.pageTitle };

/** The three sheets loaded before go-live (board 20b, and gap 51): the item list with its prices, the opening stock, and the patient list. */
export default function LoadSheetsPage() {
  return <LoadSheets />;
}
