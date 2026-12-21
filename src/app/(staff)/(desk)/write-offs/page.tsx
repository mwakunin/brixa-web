import type { Metadata } from "next";

import { en } from "@/strings/en";

import { WriteOffsDesk } from "./write-offs";

export const metadata: Metadata = { title: en.writeOffs.pageTitle };

/** Write-offs (board 19): the requests on the left, and on the right a new one, or one opened with what came of it. */
export default function WriteOffsPage() {
  return <WriteOffsDesk />;
}
