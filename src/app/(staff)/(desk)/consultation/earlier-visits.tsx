"use client";

import { useState } from "react";

import type { Consultation } from "@/lib/consultation";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useConsultation } from "@/hooks/use-consultation";
import { useOpening } from "@/hooks/use-openings";
import { usePatientVisits, VISITS_PAGE } from "@/hooks/use-patients";
import { apiNow } from "@/lib/api/clock";
import { failureText } from "@/lib/api/refusal";
import { earlierVisits, NOTE_PARTS, resultsShown, vitalsShown } from "@/lib/consultation";
import { businessDate, clockTime } from "@/lib/dates";
import { datesWords, withheld } from "@/lib/private-records";
import { en } from "@/strings/en";

import { PrivateRecords } from "./private-records";
import { ResultCard } from "./results";

const words = en.consultation;

/**
 * The patient's earlier visits, to read only: a list, then one at a time.
 * The list and each visit opened are audited reads, made when the doctor
 * asks. Today's visit, with all that is typed, stays as it was behind them.
 */
export function EarlierVisits({ patientId, name, current, onBack, onOpenPrivate, openDisabled }: {
  patientId: string;
  /** The patient's name, for opening what is private. */
  name: string;
  current: string;
  onBack: () => void;
  /** Back to today's visit, to ask why this visit's private records are opened: they are said by their count and day. */
  onOpenPrivate: (shut: { count: number; dates: string[] }) => void;
  openDisabled: boolean;
}) {
  const [opened, setOpened] = useState<{ id: string; line: string } | null>(null);
  const visits = usePatientVisits(patientId, { failsOffline: true });
  const listed = visits.data ? earlierVisits(visits.data, current, businessDate(apiNow())) : null;
  return (
    <>
      <div className="relative flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-5">
        <h2 className="text-lg font-semibold">{opened ? opened.line : words.earlier.title}</h2>
        {opened
          ? <EarlierVisit encounterId={opened.id} patientId={patientId} name={name} onOpenPrivate={onOpenPrivate} openDisabled={openDisabled} />
          : (
              <>
                <Reading read={visits} />
                {visits.data && visits.data.length >= VISITS_PAGE && <p className="text-sm text-muted-foreground">{words.earlier.latest(VISITS_PAGE)}</p>}
                {listed?.length === 0 && <p className="text-secondary-foreground">{words.earlier.none}</p>}
                {listed && listed.length > 0 && (
                  <ul className="flex max-w-[760px] flex-col gap-2">
                    {listed.map(visit => (
                      <li key={visit.id} className="flex items-center justify-between gap-3 rounded-lg border border-border px-3.5 py-2">
                        <span>{visit.line}</span>
                        <Button variant="quiet" aria-label={words.earlier.openWhich(visit.line)} onClick={() => setOpened(visit)}>{words.earlier.open}</Button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
      </div>
      <div className="flex flex-none flex-wrap gap-3 border-t border-border bg-card px-6 py-3.5 shadow-[0_-6px_16px_rgba(15,23,42,0.06)]">
        {opened && <Button variant="second" onClick={() => setOpened(null)}>{words.earlier.all}</Button>}
        <Button className="flex-[1_1_300px]" onClick={onBack}>{words.earlier.back}</Button>
      </div>
    </>
  );
}

/** Where a read stands. One that failed says so, with a way to ask again, beside what an earlier one read. */
function Reading({ read }: { read: { data?: unknown; isError: boolean; error: unknown; refetch: () => unknown } }) {
  if (read.isError) {
    return (
      <Alert variant="problem">
        <AlertDescription>{[words.earlier.failed(failureText(read.error)), read.data ? words.earlier.readBefore : null].filter(Boolean).join(" ")}</AlertDescription>
        <Button variant="link" className="self-start" onClick={() => void read.refetch()}>{en.errors.tryAgain}</Button>
      </Alert>
    );
  }
  return read.data ? null : <p role="status" className="text-muted-foreground">{words.earlier.reading}</p>;
}

function EarlierVisit({ encounterId, patientId, ...open }: { encounterId: string; patientId: string; name: string; onOpenPrivate: (shut: { count: number; dates: string[] }) => void; openDisabled: boolean }) {
  const read = useConsultation(encounterId);
  // Opened already, what is still shut was read before: it is read again, not opened again.
  const opened = useOpening(patientId) !== null;
  return (
    <>
      <Reading read={read} />
      {read.data && <EarlierRecord visit={read.data} readAgain={opened ? { onRead: () => void read.refetch(), reading: read.isFetching } : null} {...open} />}
    </>
  );
}

function EarlierRecord({ visit, name, readAgain, onOpenPrivate, openDisabled }: {
  visit: Consultation;
  name: string;
  /** While the private records are open to the reader: what is shut is read again instead. */
  readAgain: { onRead: () => void; reading: boolean } | null;
  onOpenPrivate: (shut: { count: number; dates: string[] }) => void;
  openDisabled: boolean;
}) {
  const notes = visit.notes.filter(note => note.status === "signed" && !note.enteredInError);
  const diagnoses = visit.diagnoses.filter(diagnosis => diagnosis.endedAt === null);
  const medicines = visit.orders.filter(order => order.prescription !== null && !order.prescription.voided).flatMap(order => order.items.filter(item => item.medication !== null && item.status !== "cancelled"));
  const vitals = vitalsShown(visit.vitals);
  const nothing = !visit.complaint && vitals.length + diagnoses.length + visit.results.length + medicines.length + notes.length === 0;
  const shut = withheld({ restricted: visit.restricted });
  const labels = { presentingComplaint: words.earlier.complaintPart, history: words.notePart.history, examination: words.notePart.examination, plan: words.notePart.plan };
  return (
    <div className="flex max-w-[900px] flex-col gap-5">
      {shut.count > 0 && (
        <PrivateRecords
          count={shut.count}
          dates={datesWords(shut.dates, businessDate(apiNow()))}
          name={name}
          asking={null}
          {...(readAgain
            ? { onOpen: readAgain.onRead, openDisabled: readAgain.reading, openLabel: words.privateRecords.readAgain }
            : { onOpen: () => onOpenPrivate(shut), openDisabled })}
        />
      )}
      {nothing && visit.restricted.length === 0 && <p className="text-secondary-foreground">{words.earlier.nothing}</p>}
      {(visit.complaint || vitals.length > 0) && (
        <div className="flex flex-col gap-1">
          {visit.complaint && <p><span className="text-secondary-foreground">{words.earlier.complaint}</span>{" "}<strong>{visit.complaint.text}</strong></p>}
          {vitals.length > 0 && <p className="text-secondary-foreground">{vitals.map(vital => `${vital.label} ${vital.value}`).join(" · ")}</p>}
        </div>
      )}
      {diagnoses.length > 0 && (
        <Part title={words.earlier.diagnoses}>
          {diagnoses.map(diagnosis => <li key={diagnosis.id}>{[diagnosis.title, diagnosis.certainty === "confirmed" ? words.confirmed : words.notConfirmed].join(" · ")}</li>)}
        </Part>
      )}
      {visit.results.length > 0 && <Part title={words.results.title}>{resultsShown(visit.results).map(result => <ResultCard key={result.id} result={result} />)}</Part>}
      {medicines.length > 0 && (
        <Part title={words.earlier.medicines}>
          {medicines.map(item => <li key={item.id}>{item.name}</li>)}
        </Part>
      )}
      {notes.length > 0 && (
        <Part title={words.earlier.notes}>
          {notes.map(note => (
            <li key={note.id} className="flex flex-col gap-1 rounded-lg border border-border bg-muted px-3.5 py-2.5">
              <span className="text-sm font-semibold">{words.signedBy(note.writtenBy.name, clockTime(new Date(note.signedAt ?? note.updatedAt)))}</span>
              {NOTE_PARTS.map(part => note[part] && <p key={part}><span className="text-secondary-foreground">{`${labels[part]}: `}</span>{note[part]}</p>)}
              {note.text && <p>{note.text}</p>}
            </li>
          ))}
        </Part>
      )}
    </div>
  );
}

function Part({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <h3 className="font-semibold">{title}</h3>
      <ul className="flex flex-col gap-2">{children}</ul>
    </section>
  );
}
