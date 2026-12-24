"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Clock, TriangleAlert } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";

import type { QueueEntry } from "@/lib/triage";

import { CallIn, CallInNext } from "@/components/call-in";
import { DeskLayout, useChosenAgain } from "@/components/desk-layout";
import { useWorking } from "@/components/facility-gate";
import { type Gone, goneAction } from "@/components/patient-gone";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { servicePointsKey, useServicePoints } from "@/hooks/use-desk";
import { useAwaited } from "@/hooks/use-repeat-safe";
import { queueKey, useQueue } from "@/hooks/use-triage";
import { failureText } from "@/lib/api/refusal";
import { type ConsultDraft, emptyConsult } from "@/lib/consult-press";
import { clinicToWorkIn, rememberClinic, rememberedClinicId } from "@/lib/clinic";
import { businessDate, printedWeekday } from "@/lib/dates";
import { leftWords } from "@/lib/left-unseen";
import { idParam } from "@/lib/navigation";
import { ageWords, waitingWords } from "@/lib/triage";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

import { PatientPanel, type Sent } from "./patient-panel";

const words = en.consultation;

/** The time now, a minute at a time: how long each patient has waited moves on by itself. */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function sexAndAge(entry: QueueEntry): string[] {
  return [entry.patient.sex ? en.patients.sex[entry.patient.sex] : en.triage.sexNotKnown, ageWords(entry.patient.ageYears)];
}

/** Why a waiting patient is there, after their sex and age: back with results, booked for a time, or how long they have waited. */
function why(entry: QueueEntry, now: Date): string {
  if (entry.returnedWithResults)
    return words.backWithResults;
  if (entry.appointment?.time)
    return words.booked(entry.appointment.time.slice(0, 5));
  return waitingWords(entry.joinedAt, now);
}

/** How soon triage said the patient must be seen, by word and icon: routine needs no badge. */
function Priority({ entry }: { entry: QueueEntry }) {
  if (entry.priority === "emergency")
    return <Badge kind="now"><TriangleAlert aria-hidden="true" />{words.priorities.emergency}</Badge>;
  if (entry.priority === "urgent")
    return <Badge kind="soon"><Clock aria-hidden="true" />{words.priorities.urgent}</Badge>;
  return null;
}

/**
 * The consultation desk: the clinic's queue on the left, and the patient
 * with the doctor on the right, with one dark button that sends them on
 * (`../api/SPEC.md` §7.9).
 *
 * The doctor works in one clinic, chosen once and remembered in this
 * browser (`lib/clinic.ts`); the address names it, and the patient chosen,
 * by id. What is typed for each patient is kept here, so calling in another
 * and coming back loses nothing.
 */
export function ConsultationDesk() {
  const { facility } = useWorking();
  const queryClient = useQueryClient();
  const params = useSearchParams();
  const points = useServicePoints();
  const open = points.data?.filter(point => point.kind === "consultation" && point.isActive) ?? [];
  const [remembered, setRemembered] = useState(() => rememberedClinicId(facility.id));
  const [changing, setChanging] = useState(false);
  const clinicId = changing ? null : clinicToWorkIn(open, idParam(params.get("clinic")), remembered);
  const clinic = open.find(point => point.id === clinicId) ?? null;
  // The clinic shown now, for an answer that comes after the doctor changed it.
  const clinicNow = useRef(clinicId);
  useEffect(() => {
    clinicNow.current = clinicId;
  }, [clinicId]);
  const queue = useQueue(clinicId);
  const entries = queue.data?.entries ?? [];
  const mine = entries.filter(entry => entry.status === "serving" && entry.servedBy?.membershipId === facility.membershipId);
  const others = entries.filter(entry => entry.status === "serving" && entry.servedBy?.membershipId !== facility.membershipId);
  const waiting = entries.filter(entry => entry.status === "waiting");
  const chosenId = idParam(params.get("entry"));
  // The patient last shown: their panel stays while sending them on awaits its answer, though the queue's next read may
  // already have dropped them, so Try again is still there.
  // Kept with the clinic they were seen in: another clinic chosen meanwhile shows its own patients.
  const [shown, setShown] = useState<{ entry: QueueEntry; clinicId: string } | null>(null);
  const finishAwaited = useAwaited(`finish:${shown?.entry.entryId ?? ""}`);
  const goneAwaited = useAwaited(goneAction(shown?.entry.encounterId ?? "", shown?.entry.entryId ?? ""));
  const shownAwaited = finishAwaited || goneAwaited;
  const chosen = mine.find(entry => entry.entryId === chosenId) ?? null;
  const kept = shown && shownAwaited && shown.clinicId === clinicId ? shown.entry : null;
  const withYou = chosen ?? kept ?? mine[0] ?? null;
  if (withYou && clinicId && withYou !== shown?.entry)
    setShown({ entry: withYou, clinicId });
  const [drafts, setDrafts] = useState<Record<string, ConsultDraft>>({});
  // The patient last sent on from here, or marked as gone: their Done shows until the doctor chooses or calls in another.
  const [sent, setSent] = useState<Sent | Gone | null>(null);

  function address(entryId: string | null) {
    const query = [clinicId ? `clinic=${clinicId}` : null, entryId ? `entry=${entryId}` : null].filter(Boolean).join("&");
    window.history.replaceState(null, "", query ? `?${query}` : window.location.pathname);
  }

  function chooseClinic(id: string) {
    rememberClinic(facility.id, id);
    setRemembered(id);
    setChanging(false);
    setSent(null);
    window.history.replaceState(null, "", `?clinic=${id}`);
  }

  function choose(entryId: string) {
    setSent(null);
    address(entryId);
  }

  function called(entryId: string) {
    if (clinicId)
      void queryClient.invalidateQueries({ queryKey: queueKey(clinicId) });
    // A call answered after the doctor changed clinic leaves the clinic now shown as it is.
    if (clinicNow.current !== clinicId)
      return;
    setSent(null);
    address(entryId);
  }

  function sentOn(done: Sent | Gone) {
    setDrafts(known => Object.fromEntries(Object.entries(known).filter(([entryId]) => entryId !== done.entryId)));
    if (clinicId)
      void queryClient.invalidateQueries({ queryKey: queueKey(clinicId) });
    void queryClient.invalidateQueries({ queryKey: servicePointsKey });
    // The Done takes the panel only while the doctor is still on this patient, in this clinic: another patient chosen, or
    // another clinic, meanwhile keeps the panel it shows.
    const current = idParam(new URLSearchParams(window.location.search).get("entry"));
    if (clinicNow.current === clinicId && (current === null || current === done.entryId)) {
      setSent(done);
      address(null);
    }
  }

  if (points.data && open.length === 0) {
    return (
      <main className="flex min-h-0 w-full flex-1 px-6 py-4">
        <section aria-label={words.patient} className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-border bg-card p-6 text-center">
          <h1 className="text-title font-bold">{words.noClinic}</h1>
          <p className="max-w-[420px] text-secondary-foreground">{words.noClinicHelp}</p>
        </section>
      </main>
    );
  }

  if (!clinic) {
    return (
      <main className="flex min-h-0 w-full flex-1 px-6 py-4">
        <section aria-label={words.chooseClinic} className="flex min-w-0 flex-1 flex-col items-center justify-center gap-5 rounded-xl border border-border bg-card p-6 text-center">
          <h1 className="text-title font-bold">{words.whichClinic}</h1>
          {points.data
            ? (
                <ul className="flex flex-wrap justify-center gap-3">
                  {open.map(point => (
                    <li key={point.id}>
                      <button type="button" onClick={() => chooseClinic(point.id)} className="flex min-h-[60px] min-w-[220px] flex-col items-start justify-center rounded-lg border border-input bg-card px-[18px] py-2 text-left hover:bg-muted">
                        <span className="font-semibold">{point.name}</span>
                        <span className="text-sm text-muted-foreground">{en.triage.clinicWaiting(point.waiting)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )
            : points.error
              ? (
                  <Alert variant="problem" className="max-w-[520px] text-left">
                    <AlertDescription>{en.triage.pointsReadFailed(failureText(points.error))}</AlertDescription>
                    <Button variant="link" className="self-start" onClick={() => void points.refetch()}>{en.errors.tryAgain}</Button>
                  </Alert>
                )
              : <p role="status" className="text-muted-foreground">{en.triage.clinicsChecking}</p>}
          <p className="max-w-[460px] text-secondary-foreground">{words.whichClinicHelp}</p>
        </section>
      </main>
    );
  }

  const showSent = sent !== null;
  return (
    <DeskLayout
      list={(
        <QueueList
          clinic={clinic.name}
          onChangeClinic={open.length > 1 ? () => setChanging(true) : null}
          mine={mine}
          others={others}
          waiting={waiting}
          withYouId={withYou?.entryId ?? null}
          read={queue.data !== undefined}
          failure={queue.error}
          onRetry={() => void queue.refetch()}
          onChoose={choose}
          onCalled={called}
          nextId={showSent ? (waiting[0]?.entryId ?? null) : null}
        />
      )}
      title={words.queue(clinic.name)}
      listName={words.waiting}
      count={queue.data ? waiting.length : null}
      open={showSent || withYou !== null}
      openKey={showSent ? "sent" : (withYou?.entryId ?? null)}
      who={showSent ? null : (withYou?.patient.name ?? null)}
    >
      {showSent
        ? <SentPanel sent={sent} next={waiting[0] ?? null} onCalled={called} />
        : withYou
          ? (
              <PatientPanel
                key={withYou.entryId}
                entry={withYou}
                clinic={clinic}
                draft={drafts[withYou.entryId] ?? emptyConsult}
                setDraft={update => setDrafts(known => ({ ...known, [withYou.entryId]: update(known[withYou.entryId] ?? emptyConsult) }))}
                onSent={sentOn}
                onGone={sentOn}
              />
            )
          : (
              <section aria-label={words.patient} className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-border bg-card p-6 text-center">
                <h1 className="text-title font-bold">{words.nobodyWithYou}</h1>
                <p className="max-w-[420px] text-secondary-foreground">{words.nobodyWithYouHelp}</p>
              </section>
            )}
    </DeskLayout>
  );
}

/** The clinic's queue: the patients with this doctor, those waiting, each with Call in, and those with other staff. */
function QueueList({ clinic, onChangeClinic, mine, others, waiting, withYouId, read, failure, onRetry, onChoose, onCalled, nextId }: {
  clinic: string;
  onChangeClinic: (() => void) | null;
  mine: QueueEntry[];
  others: QueueEntry[];
  waiting: QueueEntry[];
  withYouId: string | null;
  read: boolean;
  failure: unknown;
  onRetry: () => void;
  onChoose: (entryId: string) => void;
  onCalled: (entryId: string) => void;
  nextId: string | null;
}) {
  const id = useId();
  const now = useNow();
  const again = useChosenAgain();
  return (
    <section aria-label={words.queue(clinic)} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <p className="font-bold">{clinic}</p>
        {onChangeClinic && <Button variant="link" onClick={onChangeClinic}>{words.changeClinic}</Button>}
      </div>
      <h2 className="text-lg font-semibold">{words.withYou}</h2>
      {mine.length === 0
        ? <p className="text-muted-foreground">{words.nobody}</p>
        : (
            <ul className="flex flex-col gap-2">
              {mine.map((entry) => {
                const pressed = entry.entryId === withYouId;
                return (
                  <li key={entry.entryId}>
                    <button
                      type="button"
                      aria-pressed={pressed}
                      onClick={() => {
                        onChoose(entry.entryId);
                        if (pressed)
                          again();
                      }}
                      className={cn(
                        "flex min-h-[60px] w-full flex-col items-start justify-center gap-1 rounded-lg border px-3.5 py-2.5 text-left",
                        pressed ? "border-selected bg-selected-tint shadow-[inset_0_0_0_1px_var(--selected)]" : "border-border bg-card hover:border-border-strong",
                      )}
                    >
                      <span className={pressed ? "font-bold" : "font-semibold"}>{entry.patient.name}</span>
                      <span className={cn("text-sm", pressed ? "text-foreground" : "text-muted-foreground")}>
                        {[...sexAndAge(entry), entry.returnedWithResults ? words.backWithResults : null].filter(Boolean).join(" · ")}
                      </span>
                      <Priority entry={entry} />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
      <h2 id={id} className="pt-2 text-lg font-semibold">
        {words.waiting}
        {read && <span className="font-normal text-muted-foreground">{` ${waiting.length}`}</span>}
      </h2>
      {read
        ? waiting.length === 0
          ? <p className="text-secondary-foreground">{words.noneWaiting}</p>
          : (
              <ul aria-labelledby={id} className="flex flex-col gap-2">
                {waiting.map(entry => (
                  <li key={entry.entryId} className={cn("flex flex-col gap-2 rounded-lg border px-3.5 py-2.5", entry.entryId === nextId ? "border-2 border-selected" : "border-border")}>
                    <span className="flex items-center justify-between gap-3">
                      <span className="flex min-w-0 flex-col items-start gap-0.5">
                        <span className={entry.entryId === nextId ? "font-bold" : "font-semibold"}>{entry.patient.name}</span>
                        <span className="text-sm text-muted-foreground">{[...sexAndAge(entry), why(entry, now)].join(" · ")}</span>
                        <Priority entry={entry} />
                        {entry.entryId === nextId && <span className="text-sm font-bold text-link">{en.triage.next}</span>}
                      </span>
                      <CallIn entry={entry} onCalled={onCalled} />
                    </span>
                  </li>
                ))}
              </ul>
            )
        : !failure && <p role="status" className="text-muted-foreground">{words.checking}</p>}
      {others.length > 0 && (
        <>
          <h2 className="pt-2 text-lg font-semibold">{words.withOthers}</h2>
          <ul className="flex flex-col gap-1">
            {others.map(entry => (
              <li key={entry.entryId} className="text-secondary-foreground">
                {[entry.patient.name, entry.servedBy ? en.triage.withOther(entry.servedBy.name) : null].filter(Boolean).join(", ")}
              </li>
            ))}
          </ul>
        </>
      )}
      {failure !== null && (
        <Alert variant="problem">
          <AlertDescription>{en.triage.readFailed(failureText(failure))}</AlertDescription>
          <Button variant="link" className="self-start" onClick={onRetry}>{en.errors.tryAgain}</Button>
        </Alert>
      )}
    </section>
  );
}

/** After a patient is sent on, or marked as gone: their Done, and the next patient waiting, to call in with the one dark button. */
function SentPanel({ sent, next, onCalled }: { sent: Sent | Gone; next: QueueEntry | null; onCalled: (entryId: string) => void }) {
  const done = "left" in sent
    ? leftWords(sent.name, sent.left)
    : {
        title: words.sent[sent.kind](sent.name),
        detail: [
          sent.comesBack ? words.comesBack(sent.name) : null,
          sent.prescription ? words.prescriptionNumber(sent.prescription) : null,
          sent.review ? words.review.booked(printedWeekday(sent.review.date, businessDate()), sent.review.clinic) : null,
          en.triage.savedAt(sent.savedAt),
        ].filter(Boolean).join(" "),
      };
  return (
    <section aria-label={words.patient} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-secondary px-6 py-3.5">
        <h1 className="text-name font-bold">{next ? en.triage.nextWho(next.patient.name) : words.nobodyWithYou}</h1>
        {next && <span className="text-lg text-secondary-foreground">{[...sexAndAge(next), why(next, new Date())].join(" · ")}</span>}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-5">
        <Alert variant="done">
          <AlertTitle>{done.title}</AlertTitle>
          <AlertDescription>{done.detail}</AlertDescription>
        </Alert>
        <p className="text-secondary-foreground">{next ? en.triage.nextHelp(next.patient.name) : words.nobodyNext}</p>
      </div>
      {next && (
        <div className="flex flex-none flex-col gap-2 border-t border-border bg-card px-6 py-3.5 shadow-[0_-6px_16px_rgba(15,23,42,0.06)]">
          <CallInNext entry={next} onCalled={onCalled} />
        </div>
      )}
    </section>
  );
}
