import type { Metadata } from "next";

import { en } from "@/strings/en";

import { LoadSheets } from "./load-sheets";

export const metadata: Metadata = { title: en.loadSheets.pageTitle };

/** The two sheets loaded before go-live (board 20b): the item list with its prices, then the opening stock. */
export default function LoadSheetsPage() {
  return <LoadSheets />;
}
