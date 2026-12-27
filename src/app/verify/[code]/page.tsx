import type { Metadata } from "next";

import { Brand } from "@/components/brand";
import { CenteredPage } from "@/components/centered-page";
import { en } from "@/strings/en";

import { DocumentCheck } from "./document-check";

// The code is in this page's URL: no request from it says where it came from.
export const metadata: Metadata = { title: en.verify.pageTitle, referrer: "no-referrer" };

/**
 * Where the QR code on a printed document leads (`/verify/<code>`): open to
 * whoever holds the paper, without signing in, and usually on their phone.
 */
export default async function VerifyPage({ params }: PageProps<"/verify/[code]">) {
  const { code } = await params;
  return (
    <CenteredPage>
      <Brand />
      <DocumentCheck code={code} />
    </CenteredPage>
  );
}
