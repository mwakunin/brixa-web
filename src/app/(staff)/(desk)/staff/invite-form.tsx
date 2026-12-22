"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { InviteDraft, InviteProblems, Invitation } from "@/lib/staff";

import { Foot, showFirstProblem, Work } from "@/components/desk-panel";
import { TextField } from "@/components/text-field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { useBusinessDate } from "@/hooks/use-business-date";
import { sentBody, useOnceDone, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { invitationsKey } from "@/hooks/use-staff";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, putAnswer, waitingIn } from "@/lib/api/repeat-safe";
import { hasProblems, inviteBody, inviteProblems, professionsOf, staffRefusalText } from "@/lib/staff";
import { en } from "@/strings/en";

import { LicenceFields, RoleChoice } from "./staff-fields";

const words = en.staffDesk.invite;

/** Inviting someone, as an action. */
export const INVITE = "staff:invite";

/**
 * Inviting someone new (board 21): their name and email, what they will do
 * here, and their licence when a role needs one. The API emails them a link
 * to set a password and two-step sign-in.
 */
export function InviteForm({ start, withdrawn, onSent }: { start: InviteDraft; withdrawn: boolean; onSent: (invitation: Invitation) => void }) {
  const queryClient = useQueryClient();
  const today = useBusinessDate();
  const head = useRef<HTMLHeadingElement>(null);
  const work = useRef<HTMLDivElement>(null);
  const [typed, setTyped] = useState<InviteDraft>(() => sentBody<InviteDraft>(INVITE) ?? start);
  const [problems, setProblems] = useState<InviteProblems>({ licence: {} });
  useEffect(() => head.current?.focus(), []);

  const invite = useRepeatSafe<InviteDraft, Invitation>(INVITE, async ({ key, body }, signal) => {
    try {
      const sent = await unwrap(api.POST("/staff/invitations", { body: inviteBody(body), headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
      await putAnswer<Invitation[]>(queryClient, key, invitationsKey, list => list && [sent, ...list.filter(one => one.id !== sent.id)]);
      return sent;
    }
    finally {
      void queryClient.invalidateQueries({ queryKey: invitationsKey });
    }
  });
  const { state } = invite;
  useOnceDone(state, onSent);
  const waiting = waitingIn(state);
  const held = waiting !== null || state.kind === "sending";
  const draft = waiting?.body ?? typed;

  function edit(patch: Partial<InviteDraft>) {
    setTyped({ ...draft, ...patch });
    setProblems({ licence: {} });
  }

  function press() {
    if (waiting) {
      void invite.press(waiting.body);
      return;
    }
    const found = inviteProblems(draft);
    if (hasProblems(found)) {
      flushSync(() => setProblems(found));
      showFirstProblem(work.current);
      return;
    }
    void invite.press(draft);
  }

  return (
    <section aria-label={words.title} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex-none border-b border-secondary px-6 py-3.5">
        <h1 ref={head} tabIndex={-1} className="text-name font-bold">{words.title}</h1>
      </div>
      <Work workRef={work}>
        {withdrawn && (
          <Alert variant="done">
            <AlertDescription>{words.withdrawn}</AlertDescription>
          </Alert>
        )}
        <div className="grid grid-cols-2 items-start gap-4">
          <TextField
            label={words.name}
            autoComplete="off"
            required
            disabled={held}
            value={draft.name}
            problem={problems.name ? words.problems.name : undefined}
            onChange={event => edit({ name: event.target.value })}
          />
          <TextField
            label={words.email}
            type="email"
            autoComplete="off"
            required
            disabled={held}
            hint={words.emailHint}
            value={draft.email}
            problem={problems.email ? words.problems.email : undefined}
            onChange={event => edit({ email: event.target.value })}
          />
        </div>
        <RoleChoice
          legend={words.roles}
          roles={draft.roles}
          onChange={roles => edit({ roles })}
          problem={problems.roles ? words.problems.roles : undefined}
          disabled={held}
        />
        {professionsOf(draft.roles).length > 0 && (
          <LicenceFields
            roles={draft.roles}
            licence={draft.licence}
            onChange={licence => edit({ licence })}
            problems={problems.licence}
            today={today}
            disabled={held}
          />
        )}
        <p className="text-secondary-foreground">{words.afterJoining}</p>
      </Work>
      <Foot>
        <WriteProblem state={state} say={staffRefusalText} />
        <div className="flex flex-wrap gap-3">
          <Button className="flex-[1_1_300px]" disabled={state.kind === "sending"} onClick={press}>
            {state.kind === "sending" ? words.sending : state.kind === "no_answer" ? words.tryAgain : words.press}
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">{en.staffDesk.keptLine}</p>
      </Foot>
    </section>
  );
}
