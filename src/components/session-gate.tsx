"use client";

import { useEffect, useState } from "react";

import { PageFailed, PageLoading } from "@/components/page-states";
import { useSigningOut } from "@/hooks/use-sign-out";
import { useSession } from "@/lib/auth-client";
import { setUpSignInHref, signInHref } from "@/lib/navigation";
import { en } from "@/strings/en";

/**
 * Shows its pages only to someone signed in.
 *
 * The session is a cookie on the API's host, which this app's server never
 * sees, so the check runs here, in the browser, by asking the API. Someone
 * signed out is sent to sign in and brought back afterwards. The sign-in page
 * is loaded afresh, not navigated to, so nothing read for the last person
 * stays in memory for the next. A check that could not reach the API says so
 * and offers to try again: it is not taken as signed out, which would throw
 * away the page they were on.
 *
 * Someone signed in by their password alone has not set up two-step sign-in
 * yet, and the API answers them nothing else: they are sent to set it up,
 * and brought back here afterwards.
 *
 * Another person signed in meanwhile, in another tab, is not shown this
 * page: it starts afresh at their own desk, so nothing read, typed or held
 * for the first stays in memory for the next.
 *
 * Hiding a page is a convenience: the API still checks every call.
 */
export function SessionGate({ children }: { children: React.ReactNode }) {
  const { data, isPending, error, refetch } = useSession();
  const signedOut = !isPending && !error && !data;
  const notSetUp = data !== null && data !== undefined && data.user.twoFactorEnabled !== true;
  const leaving = useSigningOut();
  const [firstUser, setFirstUser] = useState<string | null>(null);
  if (data && firstUser === null)
    setFirstUser(data.user.id);
  const someoneElse = data !== null && data !== undefined && firstUser !== null && data.user.id !== firstUser;

  useEffect(() => {
    const here = window.location.pathname + window.location.search;
    // Signing out goes to the sign-in page by itself, remembering nothing; if it fails, this looks again.
    if (signedOut && !leaving)
      window.location.replace(signInHref(here));
    else if (someoneElse)
      window.location.replace("/");
    else if (notSetUp)
      window.location.replace(setUpSignInHref(here));
  }, [signedOut, someoneElse, notSetUp, leaving]);

  if (error && !data)
    return <PageFailed message={en.errors.offline} onRetry={() => void refetch()} />;
  if (!data || notSetUp || someoneElse)
    return <PageLoading message={en.session.checking} />;
  return children;
}
