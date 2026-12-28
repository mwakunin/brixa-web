"use client";

import Link from "next/link";
import { useState } from "react";

import type { AwaitedAdmin, Hospital } from "@/lib/hospitals";

import { BrandMark } from "@/components/brand";
import { CenteredPage } from "@/components/centered-page";
import { SignOutButton } from "@/components/sign-out-button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Part } from "@/components/work-list";
import { useHospitals } from "@/hooks/use-hospitals";
import { sentBody } from "@/hooks/use-repeat-safe";
import { apiNow } from "@/lib/api/clock";
import { failureText } from "@/lib/api/refusal";
import { useSession } from "@/lib/auth-client";
import { businessDate, printedDate } from "@/lib/dates";
import { isSupport, linkLapsed } from "@/lib/hospitals";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

import { CorrectDetails } from "./correct-details";
import { InviteAgain } from "./invite-again";
import { NewHospital } from "./new-hospital";
import { RESET_TWO_STEP, ResetTwoStep } from "./reset-two-step";

const words = en.hospitals;

/** What was opened from the list, with the hospital as the list had it then; nothing leaves the form that adds one. */
type Opened
  = | { kind: "invite"; hospital: Hospital; awaited: AwaitedAdmin }
    | { kind: "correct"; hospital: Hospital }
    | { kind: "reset" }
    | null;

/**
 * Hospitals: those on Brixa on the left; on the right adding one, correcting
 * one's details, inviting again the first administrator of one nobody has
 * joined, or resetting someone's two-step sign-in. It is Brixa support's, who work at no hospital, so it stands outside the desks
 * and names no facility. Anyone else is told so, and the API refuses them.
 */
export function Hospitals() {
  const { data: session } = useSession();
  // A reset left waiting for its answer is shown again for its Try again.
  const [opened, setOpened] = useState<Opened>(() => (sentBody(RESET_TWO_STEP) !== null ? { kind: "reset" } : null));
  const close = () => setOpened(null);
  if (!isSupport(session?.user)) {
    return (
      <CenteredPage>
        <div className="flex w-full max-w-[560px] flex-col gap-2">
          <h1 className="text-name font-semibold">{words.notSupportTitle}</h1>
          <p>{words.notSupportHelp}</p>
        </div>
        <Link href="/" className="flex min-h-11 items-center text-link underline underline-offset-2">{words.toYourDesk}</Link>
      </CenteredPage>
    );
  }
  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-background text-foreground">
      <header className="flex flex-none flex-wrap items-center gap-x-4 gap-y-1 border-b border-border bg-card px-6 py-2">
        <span className="flex items-center gap-2.5">
          <BrandMark size={28} />
          <span className="text-lg font-bold">{en.app.name}</span>
        </span>
        <span className="text-muted-foreground">{words.support}</span>
        <span className="ml-auto text-muted-foreground">{session?.user.name}</span>
        <SignOutButton className="text-link" />
      </header>
      <main className="flex min-h-0 w-full flex-1 gap-5 px-6 py-4">
        <HospitalList opened={opened} onOpen={setOpened} />
        {opened?.kind === "invite" && <InviteAgain key={opened.hospital.id} hospital={opened.hospital} awaited={opened.awaited} onClose={close} />}
        {opened?.kind === "correct" && <CorrectDetails key={opened.hospital.id} hospital={opened.hospital} onClose={close} />}
        {opened?.kind === "reset" && <ResetTwoStep onClose={close} />}
        {/* Put away, not taken down, so what was typed in it is still there. */}
        <div className={opened ? "hidden" : "contents"}><NewHospital /></div>
      </main>
    </div>
  );
}

function HospitalList({ opened, onOpen }: { opened: Opened; onOpen: (opened: Opened) => void }) {
  const { data: hospitals, error, refetch } = useHospitals();
  return (
    <section aria-label={words.list} className="flex min-h-0 w-[300px] shrink-0 flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-card p-5 lg:w-[340px] xl:w-[360px] 2xl:w-[400px]">
      <Button
        variant="quiet"
        aria-pressed={opened?.kind === "reset"}
        className="flex-none self-start aria-pressed:border-2 aria-pressed:border-selected aria-pressed:bg-selected-tint"
        onClick={() => onOpen({ kind: "reset" })}
      >
        {words.reset.title}
      </Button>
      {hospitals && (
        <Part title={words.list} count={hospitals.length}>
          {hospitals.map(hospital => <HospitalRow key={hospital.id} hospital={hospital} opened={opened !== null && opened.kind !== "reset" && opened.hospital.id === hospital.id ? opened.kind : null} onOpen={onOpen} />)}
        </Part>
      )}
      {!hospitals && !error && <p role="status" className="text-muted-foreground">{words.reading}</p>}
      {error && (
        <Alert variant="problem">
          <AlertDescription>{words.readFailed(failureText(error))}</AlertDescription>
          <Button variant="link" className="self-start" onClick={() => void refetch()}>{en.errors.tryAgain}</Button>
        </Alert>
      )}
    </section>
  );
}

function HospitalRow({ hospital, opened, onOpen }: { hospital: Hospital; /** What is open on the right about this one. */ opened: "invite" | "correct" | null; onOpen: (opened: Opened) => void }) {
  const awaited = hospital.awaitedAdmin;
  const chosen = opened !== null;
  return (
    <li
      aria-current={chosen ? "true" : undefined}
      className={cn("flex flex-col items-start gap-0.5 rounded-lg px-3.5 py-2.5", chosen ? "border-2 border-selected bg-selected-tint" : "border border-border")}
    >
      <span className="font-semibold">{hospital.name}</span>
      <span className="text-sm text-muted-foreground">{en.setup.facility.codeLine(hospital.kmhfrCode, hospital.kephLevel)}</span>
      <span className="text-sm text-muted-foreground">{words.added(printedDate(businessDate(new Date(hospital.createdAt))))}</span>
      {hospital.status === "suspended" && <Badge kind="desk">{words.suspended}</Badge>}
      {awaited && (
        <span className="flex flex-col text-sm">
          <span className="font-semibold">{words.awaiting(awaited.name)}</span>
          <span className="break-all">{awaited.email}</span>
          <span>{(linkLapsed(awaited, apiNow()) ? words.linkLapsed : words.linkUntil)(printedDate(businessDate(new Date(awaited.expiresAt))))}</span>
        </span>
      )}
      {/* The API invites nobody to a suspended hospital. */}
      {awaited && hospital.status === "active" && opened !== "invite" && (
        <Button variant="quiet" className="mt-1.5" aria-label={words.again.openOne(hospital.name)} onClick={() => onOpen({ kind: "invite", hospital, awaited })}>{words.again.open}</Button>
      )}
      {opened !== "correct" && (
        <Button variant="quiet" className="mt-1.5" aria-label={words.correct.openOne(hospital.name)} onClick={() => onOpen({ kind: "correct", hospital })}>{words.correct.open}</Button>
      )}
    </li>
  );
}
