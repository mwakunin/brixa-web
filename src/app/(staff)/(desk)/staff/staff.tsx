"use client";

import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";

import type { InviteDraft, Invitation, Member, StandIn } from "@/lib/staff";

import { useWorking } from "@/components/facility-gate";
import { TextField } from "@/components/text-field";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Part, Row } from "@/components/work-list";
import { useBusinessDate } from "@/hooks/use-business-date";
import { leftOpenKey } from "@/hooks/use-cashier";
import { hasAction } from "@/hooks/use-repeat-safe";
import { membersKey, staffNamesKey, useInvitations, useMembers, useStandIns } from "@/hooks/use-staff";
import { failureText } from "@/lib/api/refusal";
import { businessDate, dayWithin, printedDateThisYear } from "@/lib/dates";
import { roleNames } from "@/lib/facility";
import { BLANK_INVITE, invitationsShown, inviteAgain, membersFound, needingAttention, notDelivered, standInDays, standInsShown } from "@/lib/staff";
import { en } from "@/strings/en";

import type { Ended } from "./member-panel";

import { InvitationPanel } from "./invitation-panel";
import { INVITE, InviteForm } from "./invite-form";
import { MemberPanel } from "./member-panel";
import { NAME_STAND_IN, StandInForm } from "./stand-in-form";
import { StandInPanel } from "./stand-in-panel";

const words = en.staffDesk;

/** What the desk has on the right. An invitation form is made again, from where it starts, each time it is opened. */
type Chosen
  = | { kind: "member"; id: string }
    | { kind: "invitation"; id: string }
    | { kind: "standIn"; id: string }
    | { kind: "invite"; start: InviteDraft; withdrawn: boolean; opened: number }
    | { kind: "nameStandIn" }
    | { kind: "ended"; ended: Ended }
    | null;

/**
 * The Staff desk (board 21), the administrator's: on the left whose licence
 * needs them, the invitations not accepted, who stands in, and everyone
 * here; on the right the one opened, or an invitation or a stand-in being
 * made. The API checks every call: the desk is listed for the administrator
 * alone.
 */
export function StaffDesk() {
  const { facility } = useWorking();
  const queryClient = useQueryClient();
  const today = useBusinessDate();
  const members = useMembers();
  const invitations = useInvitations();
  const standIns = useStandIns();
  const [find, setFind] = useState("");
  // A form left waiting for its answer, or refused with no screen showing it, is shown again for its Try again.
  const [chosen, setChosen] = useState<Chosen>(() => (hasAction(INVITE) ? { kind: "invite", start: BLANK_INVITE, withdrawn: false, opened: 0 } : hasAction(NAME_STAND_IN) ? { kind: "nameStandIn" } : null));

  const failed = members.error ?? invitations.error ?? standIns.error;
  const reading = (members.isPending || invitations.isPending || standIns.isPending) && failed === null;
  const everyone = members.data ?? [];
  const attention = needingAttention(everyone);
  const invited = invitations.data ? invitationsShown(invitations.data, everyone) : [];
  const standing = standIns.data ? standInsShown(standIns.data) : [];
  const found = membersFound(everyone, find);

  const opened = chosen?.kind === "member" ? everyone.find(member => member.id === chosen.id) : undefined;
  const openedInvitation = chosen?.kind === "invitation" ? invitations.data?.find(one => one.id === chosen.id) : undefined;
  const openedStandIn = chosen?.kind === "standIn" ? standIns.data?.find(one => one.id === chosen.id) : undefined;
  const invite = (start: InviteDraft, withdrawn: boolean) => setChosen({ kind: "invite", start, withdrawn, opened: Date.now() });

  const memberRow = (member: Member, line: string, badges: React.ReactNode = null) => (
    <Row
      key={member.id}
      chosen={member.id === opened?.id}
      name={member.name}
      line={line}
      badges={badges}
      action={words.open}
      actionLabel={words.openOne(member.name)}
      onChoose={() => setChosen({ kind: "member", id: member.id })}
    />
  );

  return (
    <main className="flex min-h-0 w-full flex-1 gap-5 px-6 py-4">
      <section aria-label={words.list} className="flex min-h-0 w-[300px] shrink-0 flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-card p-5 lg:w-[340px] xl:w-[360px] 2xl:w-[400px]">
        {members.data && (
          <Part title={words.attention} count={attention.length}>
            {attention.map(member => memberRow(member, member.licence ? words.licenceOf(member.licence.council) : roleNames(member.roles), <LicenceBadge member={member} today={today} />))}
          </Part>
        )}
        {invitations.data && members.data && (
          <>
            <Part title={words.invited} count={invited.length}>
              {invited.map(invitation => (
                <Row
                  key={invitation.id}
                  chosen={invitation.id === openedInvitation?.id}
                  name={invitation.name}
                  line={words.sentOn(roleNames(invitation.roles), dayWithin(businessDate(new Date(invitation.createdAt)), today))}
                  badges={<InvitationBadge invitation={invitation} />}
                  action={words.open}
                  actionLabel={words.openOne(invitation.name)}
                  onChoose={() => setChosen({ kind: "invitation", id: invitation.id })}
                />
              ))}
            </Part>
            <Button variant="quiet" aria-pressed={chosen?.kind === "invite"} className="self-start aria-pressed:border-2 aria-pressed:border-selected aria-pressed:bg-selected-tint" onClick={() => invite(BLANK_INVITE, false)}>
              {words.inviteNew}
            </Button>
          </>
        )}
        {standIns.data && members.data && (
          <>
            <Part title={words.standingIn} count={standing.length}>
              {standing.map(standIn => (
                <Row
                  key={standIn.id}
                  chosen={standIn.id === openedStandIn?.id}
                  name={standIn.name ?? words.standIn.byNobody}
                  line={words.decidesAs(words.standInRoles[standIn.forRole], standInDays(standIn.startsOn, standIn.endsOn, today))}
                  badges={<Badge kind="desk">{standIn.state === "current" ? words.standingNow : words.standingSoon}</Badge>}
                  action={words.open}
                  actionLabel={words.openOne(standIn.name ?? words.standIn.byNobody)}
                  onChoose={() => setChosen({ kind: "standIn", id: standIn.id })}
                />
              ))}
            </Part>
            <Button variant="quiet" aria-pressed={chosen?.kind === "nameStandIn"} className="self-start aria-pressed:border-2 aria-pressed:border-selected aria-pressed:bg-selected-tint" onClick={() => setChosen({ kind: "nameStandIn" })}>
              {words.nameStandIn}
            </Button>
          </>
        )}
        {members.data && (
          <>
            <Part
              title={words.everyone}
              count={everyone.length}
              lead={everyone.length > 0 && <TextField label={words.find} hint={words.findHint} type="search" autoComplete="off" value={find} onChange={event => setFind(event.target.value)} />}
            >
              {found.map(member => memberRow(member, roleNames(member.roles)))}
            </Part>
            {everyone.length > 0 && found.length === 0 && <p className="text-secondary-foreground">{words.noneFound}</p>}
          </>
        )}
        {reading && <p role="status" className="text-muted-foreground">{words.checking}</p>}
        {members.data && (
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="quiet">
              <Link href="/load">{en.loadSheets.open}</Link>
            </Button>
            <Button asChild variant="quiet">
              <Link href="/same-person">{en.marks.open}</Link>
            </Button>
          </div>
        )}
        {failed !== null && (
          <Alert variant="problem">
            <AlertDescription>{words.readFailed(failureText(failed))}</AlertDescription>
            <Button
              variant="link"
              className="self-start"
              onClick={() => {
                void members.refetch();
                void invitations.refetch();
                void standIns.refetch();
              }}
            >
              {en.errors.tryAgain}
            </Button>
          </Alert>
        )}
      </section>
      {chosen?.kind === "invite"
        ? <InviteForm key={chosen.opened} start={chosen.start} withdrawn={chosen.withdrawn} onSent={(sent: Invitation) => setChosen({ kind: "invitation", id: sent.id })} />
        : chosen?.kind === "nameStandIn" && members.data
          ? <StandInForm members={members.data} onNamed={(named: StandIn) => setChosen({ kind: "standIn", id: named.id })} />
          : chosen?.kind === "ended"
            ? <EndedPanel ended={chosen.ended} />
            : opened
              ? <MemberPanel key={opened.id} member={opened} self={opened.id.toLowerCase() === facility.membershipId.toLowerCase()} onEnded={(ended) => {
                    setChosen({ kind: "ended", ended });
                    // Read again only once the panel is left: gone from the list, it would be gone before its answer was seen.
                    void queryClient.invalidateQueries({ queryKey: membersKey });
                    // Someone gone is no longer offered as a witness or a delivery's checker either.
                    void queryClient.invalidateQueries({ queryKey: staffNamesKey });
                    // A cashier gone may have left a shift open, for the Money desk to close.
                    void queryClient.invalidateQueries({ queryKey: leftOpenKey });
                  }} />
              : openedInvitation
                ? <InvitationPanel key={openedInvitation.id} invitation={openedInvitation} onWithdrawn={withdrawn => invite(inviteAgain(withdrawn), true)} onAgain={again => invite(inviteAgain(again), false)} />
                : openedStandIn
                  ? <StandInPanel key={openedStandIn.id} standIn={openedStandIn} />
                  : <Empty />}
    </main>
  );
}

/** A licence that needs the administrator, in words. */
function LicenceBadge({ member, today }: { member: Member; today: string }) {
  const licence = member.licence;
  if (licence === null)
    return <Badge kind="now">{words.licenceNone}</Badge>;
  return licence.state === "expired"
    ? <Badge kind="now">{words.licenceExpired(printedDateThisYear(licence.expiresOn, today))}</Badge>
    : <Badge kind="range">{words.licenceExpiring(printedDateThisYear(licence.expiresOn, today))}</Badge>;
}

function InvitationBadge({ invitation }: { invitation: Invitation }) {
  if (invitation.state === "expired")
    return <Badge kind="desk">{words.expired}</Badge>;
  return notDelivered(invitation) ? <Badge kind="now">{words.notDelivered}</Badge> : <Badge kind="desk">{words.notAccepted}</Badge>;
}

/** Once a member's access has ended: what stays, and a cashier's drawer left open. */
function EndedPanel({ ended }: { ended: Ended }) {
  return (
    <section aria-label={words.ended.title(ended.name)} className="flex min-w-0 flex-1 flex-col gap-4 rounded-xl border border-border bg-card px-6 py-5">
      <Alert variant="done">
        <AlertTitle>{words.ended.title(ended.name)}</AlertTitle>
        <AlertDescription>{words.ended.help}</AlertDescription>
      </Alert>
      {ended.openShift && (
        <Alert variant="caution">
          <AlertDescription>{words.ended.openShift(ended.name)}</AlertDescription>
          <Button asChild variant="link" className="self-start">
            <Link href="/money">{words.ended.openMoney}</Link>
          </Button>
        </Alert>
      )}
    </section>
  );
}

function Empty() {
  return (
    <section aria-label={words.nothingChosen} className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-border bg-card p-6 text-center">
      <h1 className="text-title font-bold">{words.nothingChosen}</h1>
      <p className="max-w-[460px] text-secondary-foreground">{words.nothingChosenHelp}</p>
    </section>
  );
}
