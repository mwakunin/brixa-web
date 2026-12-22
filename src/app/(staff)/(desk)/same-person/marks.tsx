"use client";

import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import type { SamePersonMark } from "@/hooks/use-prices";
import type { FoundPatient } from "@/lib/patients";

import { useWorking } from "@/components/facility-gate";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Part, Row } from "@/components/work-list";
import { useBusinessDate } from "@/hooks/use-business-date";
import { MARKS_PAGE, marksKey, useSamePersonMarks } from "@/hooks/use-prices";
import { failureText } from "@/lib/api/refusal";
import { printedSince } from "@/lib/dates";
import { foundLine, fullName } from "@/lib/patients";
import { en } from "@/strings/en";

import { SameAsNote, useUndoSame } from "../front-desk/same-person";

const words = en.marks;

/** A mark opened, as listed, or once undone, with the record it was for. */
type Chosen = { kind: "mark"; mark: SamePersonMark } | { kind: "undone"; mark: SamePersonMark } | null;

/**
 * The records marked as the same person as another, for the administrator,
 * who joins them later (the second walkthrough; not sketched). Each read is
 * audited, so the list is read when the page opens, a page more only when
 * asked for, and again only once a mark is undone. Opening a mark reads
 * nothing more: the two records are shown as the list gives them, side by
 * side. A mark made in error is undone here, with why, as at the front desk.
 */
export function SamePersonMarks() {
  const { facility } = useWorking();
  const admin = facility.roles.includes("facility_admin");
  const queryClient = useQueryClient();
  const marks = useSamePersonMarks(admin);
  const [chosen, setChosen] = useState<Chosen>(null);

  if (!admin) {
    return (
      <main className="flex min-h-0 w-full flex-1 px-6 py-4">
        <Empty title={words.adminOnly} help={words.adminOnlyHelp} />
      </main>
    );
  }

  const listed = marks.data?.pages.flat() ?? null;
  const openedId = chosen?.kind === "mark" ? chosen.mark.patient.id : null;

  return (
    <main className="flex min-h-0 w-full flex-1 gap-5 px-6 py-4">
      <section aria-label={words.list} className="flex min-h-0 w-[300px] shrink-0 flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-card p-5 lg:w-[340px] xl:w-[360px] 2xl:w-[400px]">
        <Button asChild variant="link" className="self-start">
          <Link href="/staff">{words.back}</Link>
        </Button>
        {listed && listed.length > 0 && (
          <Part title={words.title} count={listed.length}>
            {listed.map(mark => <MarkRow key={mark.patient.id} mark={mark} chosen={mark.patient.id === openedId} onChoose={() => setChosen({ kind: "mark", mark })} />)}
          </Part>
        )}
        {listed?.length === 0 && <p className="text-secondary-foreground">{words.none}</p>}
        {marks.hasNextPage && (
          <Button variant="quiet" className="self-start" disabled={marks.isFetchingNextPage} onClick={() => void marks.fetchNextPage()}>
            {marks.isFetchingNextPage ? words.reading : words.next(MARKS_PAGE)}
          </Button>
        )}
        {marks.isPending && <p role="status" className="text-muted-foreground">{words.checking}</p>}
        {marks.error && (
          <Alert variant="problem">
            <AlertDescription>{words.readFailed(failureText(marks.error))}</AlertDescription>
            <Button variant="link" className="self-start" onClick={() => void marks.refetch()}>{en.errors.tryAgain}</Button>
          </Alert>
        )}
      </section>
      {chosen === null
        ? <Empty title={words.nothingChosen} help={words.nothingChosenHelp} />
        : (
            <MarkPanel
              key={chosen.mark.patient.id}
              mark={chosen.mark}
              undone={chosen.kind === "undone"}
              onUndone={() => {
                setChosen({ kind: "undone", mark: chosen.mark });
                void queryClient.invalidateQueries({ queryKey: marksKey });
              }}
            />
          )}
    </main>
  );
}

function Empty({ title, help }: { title: string; help: string }) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-border bg-card p-6 text-center">
      <h1 className="text-title font-bold">{title}</h1>
      <p className="max-w-[460px] text-secondary-foreground">{help}</p>
    </section>
  );
}

function MarkRow({ mark, chosen, onChoose }: { mark: SamePersonMark; chosen: boolean; onChoose: () => void }) {
  const today = useBusinessDate();
  const name = fullName(mark.patient);
  return (
    <Row
      chosen={chosen}
      name={[name, mark.patient.opNumber].filter(Boolean).join(", ")}
      line={words.line(mark.kept.opNumber ?? words.theRecord, mark.markedBy, printedSince(new Date(mark.markedAt), today))}
      action={en.prices.open}
      actionLabel={words.openMark(name)}
      onChoose={onChoose}
    />
  );
}

/** A mark opened: the record marked beside the one kept, and the mark undone with why, as at the front desk. */
function MarkPanel({ mark, undone, onUndone }: { mark: SamePersonMark; undone: boolean; onUndone: () => void }) {
  const today = useBusinessDate();
  const head = useRef<HTMLHeadingElement>(null);
  const undo = useUndoSame(mark.patient.id);
  const { state } = undo;
  const name = fullName(mark.patient);

  useEffect(() => head.current?.focus(), []);
  // Undone, here or while another mark was open: the panel says so, and the list is read again.
  useEffect(() => {
    if (state.kind === "done" && !undone)
      onUndone();
  }, [state, undone, onUndone]);

  return (
    <section aria-label={name} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-secondary px-6 py-3.5">
        <h1 ref={head} tabIndex={-1} className="text-name font-bold">{name}</h1>
        <span className="text-lg text-secondary-foreground">{words.markedBy(mark.markedBy, printedSince(new Date(mark.markedAt), today))}</span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 py-5">
        <div className="flex min-w-0 max-w-[1000px] flex-col gap-[22px]">
          {undone
            ? (
                <Alert variant="done" role="status">
                  <AlertTitle>{words.undone(mark.patient.opNumber ?? name)}</AlertTitle>
                  <AlertDescription>{words.undoneHelp}</AlertDescription>
                </Alert>
              )
            : <p className="text-secondary-foreground">{words.help}</p>}
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <RecordCard title={undone ? words.ownRecord : words.marked} patient={mark.patient} today={today} />
            <RecordCard title={words.kept} patient={mark.kept} today={today} />
          </div>
          {!undone && <SameAsNote marked={mark.patient} kept={mark.kept} justNow={false} undo={undo} />}
        </div>
      </div>
    </section>
  );
}

/** One record as the list gives it: what tells two people apart without opening either. */
function RecordCard({ title, patient, today }: { title: string; patient: FoundPatient; today: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-border px-4 py-3">
      <h2 className="text-sm font-semibold text-muted-foreground">{title}</h2>
      <p className="text-lg font-semibold">{fullName(patient)}</p>
      <p className="text-secondary-foreground">{foundLine(patient, today).join(" · ")}</p>
      {patient.residence && <p className="text-secondary-foreground">{words.residence(patient.residence)}</p>}
    </div>
  );
}
