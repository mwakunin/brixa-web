"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense } from "react";

import { useSession } from "@/lib/auth-client";
import { changePasswordHref } from "@/lib/navigation";
import { en } from "@/strings/en";

/** Who is signed in, at the right of the header: a link to change their own password, and back here after, to the same patient. */
export function YourName() {
  // What the address asks for (`?patient=`) is known only in the browser: the page built beforehand goes without.
  return (
    <Suspense>
      <NameLink />
    </Suspense>
  );
}

function NameLink() {
  const { data: session } = useSession();
  const pathname = usePathname();
  const asked = useSearchParams().toString();
  if (!session)
    return null;
  return (
    <Link href={changePasswordHref(asked ? `${pathname}?${asked}` : pathname)} aria-label={en.header.yourPassword(session.user.name)} title={en.changePassword.title} className="ml-auto flex min-h-11 items-center text-link underline underline-offset-2">
      {session.user.name}
    </Link>
  );
}
