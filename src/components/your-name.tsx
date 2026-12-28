"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { useSession } from "@/lib/auth-client";
import { changePasswordHref } from "@/lib/navigation";
import { en } from "@/strings/en";

/** Who is signed in, at the right of the header: a link to change their own password, and back here after. */
export function YourName() {
  const { data: session } = useSession();
  const pathname = usePathname();
  if (!session)
    return null;
  return (
    <Link href={changePasswordHref(pathname)} aria-label={en.header.yourPassword(session.user.name)} title={en.changePassword.title} className="ml-auto flex min-h-11 items-center text-link underline underline-offset-2">
      {session.user.name}
    </Link>
  );
}
