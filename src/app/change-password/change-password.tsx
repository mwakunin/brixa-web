"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { Brand } from "@/components/brand";
import { CenteredPage } from "@/components/centered-page";
import { formCard, OutcomeTitle, PendingStatus, primaryAction, Problem } from "@/components/form-card";
import { NewPasswordFields, useNewPassword } from "@/components/new-password-fields";
import { PageFailed, PageLoading } from "@/components/page-states";
import { TextField } from "@/components/text-field";
import { changePassword, deadline, useSession } from "@/lib/auth-client";
import { forgotPasswordHref, setUpSignInHref, signInHref } from "@/lib/navigation";
import { type ChangeFailure, changeFailure } from "@/lib/password-change";
import type { SignInFailure } from "@/lib/sign-in";
import { en } from "@/strings/en";

const words = en.changePassword;

interface Person { id: string; name: string; email: string }

/**
 * Only for someone signed in with a code, as the desks are (SessionGate). It
 * looks for itself, because from the moment a change is sent the page must
 * stay: one whose answer is lost has ended this very session, and being sent
 * to sign in without a word would leave them not knowing which password works.
 * It never stays for someone else: another person signing in here ends it, with
 * what was typed.
 */
export function ChangePassword({ next }: { next: string }) {
  const { data: session, isPending, error, refetch } = useSession();
  const [person, setPerson] = useState<Person | null>(null);
  const [sent, setSent] = useState(false);
  const signedOut = !isPending && !error && !session;
  const notSetUp = Boolean(session) && session?.user.twoFactorEnabled !== true;
  if (session && !notSetUp && person === null)
    setPerson({ id: session.user.id, name: session.user.name, email: session.user.email });
  const someoneElse = Boolean(session) && person !== null && session?.user.id !== person.id;
  const leaving = someoneElse || (!sent && (signedOut || notSetUp));

  useEffect(() => {
    if (!leaving)
      return;
    const here = window.location.pathname + window.location.search;
    window.location.replace(signedOut ? signInHref(here) : someoneElse ? "/" : setUpSignInHref(here));
  }, [leaving, signedOut, someoneElse]);

  if (error && !person)
    return <PageFailed message={en.errors.offline} onRetry={() => void refetch()} />;
  if (!person || leaving)
    return <PageLoading message={en.session.checking} />;
  return (
    <CenteredPage>
      <Brand />
      <ChangePasswordForm person={person} next={next} onSent={setSent} />
    </CenteredPage>
  );
}

/**
 * The password they have now, then the new one twice. The API ends every
 * other session with the change, as a reset does, since it often follows
 * "someone else may know my password"; this one is replaced and goes on.
 *
 * While no answer has come, what was sent is held, and the only way on is to
 * send it again: that finds out whether the first try was made.
 */
function ChangePasswordForm({ person, next, onSent }: { person: Person; next: string; onSent: (sent: boolean) => void }) {
  const [current, setCurrent] = useState("");
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<ChangeFailure | null>(null);
  const [mismatch, setMismatch] = useState(false);
  // An earlier try never got its answer, so the password may have changed; and while what it sent is held for Try again.
  const [answerLost, setAnswerLost] = useState(false);
  const [holding, setHolding] = useState(false);
  const [done, setDone] = useState(false);
  const currentInput = useRef<HTMLInputElement>(null);
  const clear = () => {
    setProblem(null);
    setMismatch(false);
  };
  const newPassword = useNewPassword(clear);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    clear();
    if (!newPassword.matches()) {
      setMismatch(true);
      return;
    }
    setPending(true);
    onSent(true);
    let refused: SignInFailure | null;
    try {
      const { error } = await changePassword({ currentPassword: current, newPassword: newPassword.password, revokeOtherSessions: true, fetchOptions: deadline() });
      if (!error) {
        setDone(true);
        return;
      }
      refused = error;
    }
    catch {
      refused = null;
    }
    const failure = changeFailure(refused, { answerLost });
    setPending(false);
    setProblem(failure);
    if (failure.kind === "lost") {
      setAnswerLost(true);
      setHolding(true);
    }
    else if (failure.kind === "current" || failure.kind === "new") {
      setHolding(false);
      // The current password refused after a lost answer leaves it unknown, and the page stays to say so.
      if (failure.kind === "new" || !answerLost) {
        setAnswerLost(false);
        onSent(false);
      }
    }
    else if (failure.kind === "wait" && !answerLost) {
      // Refused outright, so nothing is in doubt: should the session end now, the page goes to sign in as any other does.
      onSent(false);
    }
    if (failure.kind === "current") {
      setCurrent("");
      // Once it can be typed in again.
      requestAnimationFrame(() => currentInput.current?.focus());
    }
  }

  if (done) {
    return (
      <div className={formCard}>
        <OutcomeTitle>{en.passwordReset.doneTitle}</OutcomeTitle>
        <p>{words.done}</p>
        <Link href={next} className={primaryAction}>{words.back}</Link>
      </div>
    );
  }

  if (problem?.kind === "signed-out") {
    return (
      <div className={formCard}>
        <OutcomeTitle>{answerLost ? words.mayHaveChangedTitle : words.signedOutTitle}</OutcomeTitle>
        <p>{problem.text}</p>
        {/* Loaded afresh: this page still remembers the session that has ended. */}
        <button type="button" onClick={() => window.location.assign(signInHref(next))} className={primaryAction}>{en.signIn.submit}</button>
      </div>
    );
  }

  const held = pending || holding;
  const send = holding ? en.errors.tryAgain : en.passwordReset.submit;
  return (
    // POST, so that a press before the page has loaded its script never puts the password in a URL.
    <form method="post" onSubmit={submit} className={formCard}>
      <h1 className="text-title font-semibold">{words.title}</h1>
      <p>{words.intro(person.name, person.email)}</p>
      <TextField ref={currentInput} label={words.current} type="password" name="current" autoComplete="current-password" required readOnly={held} value={current} onChange={(event) => { setCurrent(event.target.value); clear(); }} />
      <NewPasswordFields label={en.passwordReset.password} required readOnly={held} {...newPassword.fields} />
      <p className="text-sm text-muted-foreground">{words.others}</p>
      {(mismatch || problem) && <Problem><p>{mismatch ? en.newPassword.mismatch : problem?.text}</p></Problem>}
      <PendingStatus message={pending ? en.passwordReset.submitting : null} />
      <button type="submit" disabled={pending} className={primaryAction}>
        {pending ? en.passwordReset.submitting : send}
      </button>
      <div className="-mt-2 flex flex-wrap justify-between gap-x-4">
        <Link href={next} className="py-3 text-link underline underline-offset-2">{words.leave}</Link>
        <Link href={forgotPasswordHref(next)} className="py-3 text-link underline underline-offset-2">{en.signIn.forgot}</Link>
      </div>
    </form>
  );
}
