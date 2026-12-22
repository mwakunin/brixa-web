"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import type { Invitation } from "@/lib/staff";

import { Foot, Work } from "@/components/desk-panel";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { useBusinessDate } from "@/hooks/use-business-date";
import { useOnceDone, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { invitationsKey } from "@/hooks/use-staff";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, putAnswer, waitingIn } from "@/lib/api/repeat-safe";
import { businessDate, dayWithin, printedDate } from "@/lib/dates";
import { roleNames } from "@/lib/facility";
import { notDelivered, staffRefusalText } from "@/lib/staff";
import { en } from "@/strings/en";

const words = en.staffDesk.invitation;

/** Withdrawing an invitation, as an action. */
const withdrawAction = (id: string) => `staff:withdraw:${id.toLowerCase()}`;

/**
 * An invitation not accepted (board 21): to whom, as what, and whether the
 * email went. One still open can be withdrawn, and sent again from the form;
 * one that expired is sent again. One accepted or withdrawn while it is open
 * here says so.
 */
export function InvitationPanel({ invitation, onWithdrawn, onAgain }: { invitation: Invitation; onWithdrawn: (invitation: Invitation) => void; onAgain: (invitation: Invitation) => void }) {
  const queryClient = useQueryClient();
  const today = useBusinessDate();
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => head.current?.focus(), []);

  const withdraw = useRepeatSafe<{ id: string }, Invitation>(withdrawAction(invitation.id), async ({ key, body }, signal) => {
    try {
      await unwrap(api.POST("/staff/invitations/{id}/revoke", { params: { path: { id: body.id } }, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
      await putAnswer<Invitation[]>(queryClient, key, invitationsKey, list => list?.map(one => (one.id === body.id ? { ...one, state: "revoked" as const } : one)));
      return invitation;
    }
    finally {
      void queryClient.invalidateQueries({ queryKey: invitationsKey });
    }
  });
  const { state } = withdraw;
  useOnceDone(state, onWithdrawn);
  const waiting = waitingIn(state);
  const pending = invitation.state === "pending";
  const expiresOn = businessDate(new Date(invitation.expiresAt));

  return (
    <section aria-label={invitation.name} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-secondary px-6 py-3.5">
        <h1 ref={head} tabIndex={-1} className="text-name font-bold">{invitation.name}</h1>
        <span className="text-lg text-secondary-foreground">{invitation.email}</span>
      </div>
      <Work>
        {notDelivered(invitation) && (
          <Alert variant="problem">
            <AlertDescription>{words.delivery[invitation.delivery]}</AlertDescription>
          </Alert>
        )}
        <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2">
          <dt className="font-semibold">{words.roles}</dt>
          <dd>{roleNames(invitation.roles)}</dd>
          {invitation.licence && (
            <>
              <dt className="font-semibold">{words.licence}</dt>
              <dd>{words.licenceLine(invitation.licence.number, printedDate(invitation.licence.expiresOn))}</dd>
            </>
          )}
        </dl>
        <p>
          {[
            words.sent(dayWithin(businessDate(new Date(invitation.createdAt)), today)),
            pending && !notDelivered(invitation) ? words.delivery[invitation.delivery] : null,
          ].filter(Boolean).join(". ")}
        </p>
        <p className="text-secondary-foreground">
          {pending ? words.worksUntil(printedDate(expiresOn)) : invitation.state === "expired" ? words.stopped(printedDate(expiresOn)) : invitation.state === "accepted" ? words.accepted : words.revoked}
        </p>
      </Work>
      <Foot>
        <WriteProblem state={state} say={staffRefusalText} />
        <div className="flex flex-wrap gap-3">
          {pending
            ? (
                <Button variant="second" className="flex-[0_1_320px]" disabled={state.kind === "sending"} onClick={() => void withdraw.press(waiting?.body ?? { id: invitation.id })}>
                  {state.kind === "sending" ? words.withdrawing : state.kind === "no_answer" ? en.staffDesk.invite.tryAgain : words.withdraw}
                </Button>
              )
            : invitation.state !== "accepted" && <Button className="flex-[1_1_300px]" onClick={() => onAgain(invitation)}>{words.again}</Button>}
        </div>
        <p className="text-sm text-muted-foreground">{en.staffDesk.keptLine}</p>
      </Foot>
    </section>
  );
}
