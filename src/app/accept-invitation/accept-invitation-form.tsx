"use client";

import Link from "next/link";
import { useState } from "react";

import { formCard, OutcomeTitle, primaryAction, Problem } from "@/components/form-card";
import { NewPasswordFields, useNewPassword } from "@/components/new-password-fields";
import type { paths } from "@/lib/api/schema";

import { useSignOut } from "@/hooks/use-sign-out";
import { api } from "@/lib/api/client";
import { failureText } from "@/lib/api/refusal";
import { useSession } from "@/lib/auth-client";
import { acceptFailureText } from "@/lib/invitation";
import { SIGN_IN_PATH } from "@/lib/navigation";
import { en } from "@/strings/en";

type Accepted = paths["/invitations/accept"]["post"]["responses"][200]["content"]["application/json"];

/**
 * A new member of staff chooses their password; someone who already has an
 * account leaves it empty, keeps theirs, and gains the membership. The API
 * tells which happened, and the page says so, then sends them to sign in:
 * also when the link was used already.
 */
export function AcceptInvitationForm({ token }: { token: string }) {
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [usedAlready, setUsedAlready] = useState(false);
  const [accepted, setAccepted] = useState<Accepted | null>(null);
  const newPassword = useNewPassword(() => setProblem(null));

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!newPassword.matches()) {
      setProblem(en.newPassword.mismatch);
      return;
    }
    setPending(true);
    setProblem(null);
    setUsedAlready(false);
    try {
      // No password: someone who has an account already keeps theirs.
      const { password } = newPassword;
      const { data, error, response } = await api.POST("/invitations/accept", { body: { token, ...(password ? { password } : {}) } });
      if (data) {
        setAccepted(data);
        return;
      }
      setProblem(acceptFailureText(response.status, error));
      setUsedAlready(error !== undefined && "code" in error && error.code === "already_accepted");
    }
    catch (error) {
      setProblem(failureText(error));
    }
    setPending(false);
  }

  if (accepted) {
    return (
      <div className={formCard}>
        <OutcomeTitle>{accepted.accountCreated ? en.acceptInvitation.createdTitle : en.acceptInvitation.joinedTitle}</OutcomeTitle>
        <p>{accepted.accountCreated ? en.acceptInvitation.created(accepted.facilityName) : en.acceptInvitation.joined(accepted.facilityName)}</p>
        <SignInNext />
      </div>
    );
  }

  return (
    // POST, so that a press before the page has loaded its script never puts the password in a URL.
    <form method="post" onSubmit={submit} className={formCard}>
      <h1 className="text-title font-semibold">{en.acceptInvitation.title}</h1>
      <p>{en.acceptInvitation.intro}</p>
      <NewPasswordFields label={en.acceptInvitation.password} readOnly={pending} {...newPassword.fields} />
      {problem && <Problem><p>{problem}</p></Problem>}
      <button type="submit" disabled={pending} className={primaryAction}>
        {pending ? en.acceptInvitation.submitting : en.acceptInvitation.submit}
      </button>
      {usedAlready && <SignInNext />}
    </form>
  );
}

/**
 * On to signing in. Someone signed in in this browser, such as the
 * administrator who sent the invitation, is signed out first: the sign-in
 * page would go straight on to their desk, not the invited person's.
 */
function SignInNext() {
  const { data: session, isPending, error, refetch } = useSession();
  const { signOut, state } = useSignOut();
  // Not known yet who is signed in: the link could still lead to their desk.
  if (isPending)
    return <button type="button" disabled className={primaryAction}>{en.acceptInvitation.signIn}</button>;
  // Nor after a read that failed.
  if (error && !session) {
    return (
      <>
        <Problem><p>{en.errors.offline}</p></Problem>
        <button type="button" onClick={() => void refetch()} className={primaryAction}>{en.errors.tryAgain}</button>
      </>
    );
  }
  if (!session)
    return <Link href={SIGN_IN_PATH} className={primaryAction}>{en.acceptInvitation.signIn}</Link>;
  return (
    <>
      <p>{en.acceptInvitation.signedInAs(session.user.name)}</p>
      {state === "failed" && <Problem><p>{en.session.signOutFailed}</p></Problem>}
      <button type="button" disabled={state === "pending"} onClick={() => void signOut()} className={primaryAction}>
        {state === "pending" ? en.session.signingOut : en.acceptInvitation.signOutFirst}
      </button>
    </>
  );
}
