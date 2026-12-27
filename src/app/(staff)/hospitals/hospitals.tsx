"use client";

import Link from "next/link";

import type { Hospital } from "@/lib/hospitals";

import { BrandMark } from "@/components/brand";
import { CenteredPage } from "@/components/centered-page";
import { SignOutButton } from "@/components/sign-out-button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Part } from "@/components/work-list";
import { useHospitals } from "@/hooks/use-hospitals";
import { failureText } from "@/lib/api/refusal";
import { useSession } from "@/lib/auth-client";
import { businessDate, printedDate } from "@/lib/dates";
import { isSupport } from "@/lib/hospitals";
import { en } from "@/strings/en";

import { NewHospital } from "./new-hospital";

const words = en.hospitals;

/**
 * Hospitals: those on Brixa on the left, and adding one on the right. It is
 * Brixa support's, who work at no hospital, so it stands outside the desks
 * and names no facility. Anyone else is told so, and the API refuses them.
 */
export function Hospitals() {
  const { data: session } = useSession();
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
        <HospitalList />
        <NewHospital />
      </main>
    </div>
  );
}

function HospitalList() {
  const { data: hospitals, error, refetch } = useHospitals();
  return (
    <section aria-label={words.list} className="flex min-h-0 w-[300px] shrink-0 flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-card p-5 lg:w-[340px] xl:w-[360px] 2xl:w-[400px]">
      {hospitals && (
        <Part title={words.list} count={hospitals.length}>
          {hospitals.map(hospital => <HospitalRow key={hospital.id} hospital={hospital} />)}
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

function HospitalRow({ hospital }: { hospital: Hospital }) {
  return (
    <li className="flex flex-col items-start gap-0.5 rounded-lg border border-border px-3.5 py-2.5">
      <span className="font-semibold">{hospital.name}</span>
      <span className="text-sm text-muted-foreground">{en.setup.facility.codeLine(hospital.kmhfrCode, hospital.kephLevel)}</span>
      <span className="text-sm text-muted-foreground">{words.added(printedDate(businessDate(new Date(hospital.createdAt))))}</span>
      {hospital.status === "suspended" && <Badge kind="desk">{words.suspended}</Badge>}
    </li>
  );
}
