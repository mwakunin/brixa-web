"use client";

import { Check, X } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useId, useState } from "react";

import type { Approval, Rejection, ShownType } from "@/lib/approvals";
import type { ReasonPick } from "@/lib/reasons";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useApprovals, useOpenings } from "@/hooks/use-approvals";
import { useBusinessDate } from "@/hooks/use-business-date";
import { failureText } from "@/lib/api/refusal";
import { decidedList, isShown, offeredFilters, typeFilters, waitingQueue } from "@/lib/approvals";
import { addDays, printedSince } from "@/lib/dates";
import { formatKes } from "@/lib/money";
import { idParam } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

import { ApprovalPanel, requestFor } from "./approval-panel";

const words = en.approvals;

/** How far back "Show earlier" reaches, in days: as far as the API keeps them listed. */
const MONTH = 31;

/**
 * Approvals: what waits for this person on the left, a locked record opened
 * first and then the longest waiting, with what was decided under it; the
 * request chosen on the right. Filters keep to one type. The request chosen
 * is in the address as an id. On a phone, the list and the request take the
 * screen in turn.
 */
export function Approvals() {
  const params = useSearchParams();
  const chosenId = idParam(params.get("request"));
  const today = useBusinessDate();
  const [month, setMonth] = useState(false);
  const list = useApprovals(month ? addDays(today, -MONTH) : null);
  const filters = list.data ? typeFilters(list.data.types) : [];
  const reviews = filters.some(filter => filter.type === "break_glass");
  const openings = useOpenings(reviews);
  const locked = new Set((openings.data?.breakGlass ?? []).filter(grant => grant.patientLocked).map(grant => grant.id));
  const [only, setOnly] = useState<ShownType | null>(null);
  const offered = offeredFilters(filters, only);
  const queue = list.data ? waitingQueue(list.data.waiting, locked, only) : null;
  const decided = list.data ? decidedList(list.data.decided, only) : [];
  // The request chosen, wherever it is now: still waiting, or decided.
  const chosen = [...(list.data?.waiting ?? []), ...(list.data?.decided ?? [])].find(approval => approval.id === chosenId && isShown(approval.type)) ?? null;
  const grant = chosen?.type === "break_glass" ? openings.data?.breakGlass.find(opened => opened.id === chosen.id) : undefined;
  const person = chosen?.type === "break_glass" ? openings.data?.byPerson.find(row => row.membershipId === chosen.requestedBy) : undefined;

  // Why each is rejected, and each review's note, as typed so far: kept here, so turning to another request loses nothing.
  const [whys, setWhys] = useState<Record<string, ReasonPick<Rejection>>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});

  function choose(id: string | null) {
    window.history.replaceState(null, "", id ? `?request=${id}` : window.location.pathname);
  }

  const failed = list.error ?? openings.error;
  const failure = failed && (
    <Alert variant="problem">
      <AlertDescription>{words.readFailed(failureText(failed))}</AlertDescription>
      <Button
        variant="link"
        className="self-start"
        onClick={() => {
          void list.refetch();
          // Only a read this person makes: refetch would send it even while it is off.
          if (reviews)
            void openings.refetch();
        }}
      >
        {en.errors.tryAgain}
      </Button>
    </Alert>
  );
  return (
    <main className="flex min-h-0 w-full flex-1 gap-5 p-3 md:px-6 md:py-4">
      <section aria-label={words.waiting} className={cn("min-h-0 w-full shrink-0 flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-card p-4 md:flex md:w-[320px] md:p-5 lg:w-[360px] xl:w-[400px] 2xl:w-[460px]", chosenId ? "hidden" : "flex")}>
        <h1 className="text-title font-bold md:hidden">{en.desks.approvals}</h1>
        {(offered.length > 1 || only !== null) && (
          <div role="group" aria-label={words.filters} className="flex flex-wrap gap-2">
            <Filter pressed={only === null} onClick={() => setOnly(null)} label={words.all} count={filters.reduce((sum, filter) => sum + filter.waiting, 0)} />
            {offered.map(filter => (
              <Filter key={filter.type} pressed={only === filter.type} onClick={() => setOnly(filter.type)} label={words.filterNames[filter.type]} count={filter.waiting} />
            ))}
          </div>
        )}
        <Queue queue={queue} chosenId={chosenId} locked={locked} onChoose={choose} />
        {list.data && (
          <Decided
            decided={decided}
            month={month}
            chosenId={chosenId}
            onChoose={choose}
            onEarlier={() => setMonth(true)}
          />
        )}
        {/* A read that failed says so, beside the lists last read when there are some. */}
        {failure}
      </section>
      {chosenId
        ? (
            <ApprovalPanel
              key={chosenId}
              id={chosenId}
              approval={chosen}
              listsRead={list.isSuccess}
              readProblem={failure}
              locked={grant?.patientLocked ?? false}
              person={person}
              why={whys[chosenId]}
              setWhy={why => setWhys(known => ({ ...known, [chosenId]: why }))}
              note={notes[chosenId]}
              setNote={note => setNotes(known => ({ ...known, [chosenId]: note }))}
              next={queue?.find(approval => approval.id !== chosenId) ?? null}
              more={queue?.filter(approval => approval.id !== chosenId).length ?? 0}
              onChoose={choose}
            />
          )
        : (
            <section aria-label={words.theRequest} className="hidden min-w-0 flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-border bg-card p-6 text-center md:flex">
              <h1 className="text-title font-bold">{queue?.length === 0 ? words.noneWaiting : words.noneChosen}</h1>
              <p className="max-w-[420px] text-secondary-foreground">{queue?.length === 0 ? words.noneWaitingHelp : words.noneChosenHelp}</p>
            </section>
          )}
    </main>
  );
}

function Filter({ pressed, onClick, label, count }: { pressed: boolean; onClick: () => void; label: string; count: number }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "flex min-h-11 items-center gap-1.5 rounded-full border px-4",
        pressed ? "border-selected bg-selected font-bold text-primary-foreground" : "border-input bg-card font-semibold text-foreground hover:bg-muted",
      )}
    >
      {label}
      <span className={pressed ? "font-normal" : "font-normal text-muted-foreground"}>{count}</span>
    </button>
  );
}

function Queue({ queue, chosenId, locked, onChoose }: {
  queue: Approval[] | null;
  chosenId: string | null;
  locked: ReadonlySet<string>;
  onChoose: (id: string) => void;
}) {
  const id = useId();
  const today = useBusinessDate();
  return (
    <div className="flex flex-col gap-2.5">
      <h2 id={id} className="text-lg font-semibold">
        {words.waiting}
        {queue && <span className="font-normal text-muted-foreground">{` ${queue.length}`}</span>}
      </h2>
      {queue
        ? queue.length === 0
          ? <p className="text-secondary-foreground">{words.noneWaiting}</p>
          : (
              <ul aria-labelledby={id} className="flex flex-col gap-2">
                {queue.map((approval) => {
                  const isLocked = approval.type === "break_glass" && locked.has(approval.id);
                  return (
                    <li key={approval.id}>
                      <Row
                        approval={approval}
                        pressed={approval.id === chosenId}
                        onClick={() => onChoose(approval.id)}
                        label={isLocked ? words.lockedOpened : words.types[approval.type as ShownType]}
                        line={approval.type === "break_glass"
                          ? words.rowOpened(approval.requestedByName ?? "", printedSince(new Date(approval.requestedAt), today))
                          : words.rowAsked(approval.reference ?? "", approval.requestedByName ?? "", printedSince(new Date(approval.requestedAt), today))}
                        end={approval.type === "break_glass"
                          ? <Badge kind={isLocked ? "now" : "desk"}>{isLocked ? words.lookNow : words.toReview}</Badge>
                          : approval.amountCents !== null && formatKes(approval.amountCents)}
                        urgent={isLocked}
                      />
                    </li>
                  );
                })}
              </ul>
            )
        : <p role="status" className="text-muted-foreground">{words.checking}</p>}
    </div>
  );
}

function Decided({ decided, month, chosenId, onChoose, onEarlier }: {
  decided: Approval[];
  month: boolean;
  chosenId: string | null;
  onChoose: (id: string) => void;
  onEarlier: () => void;
}) {
  const id = useId();
  const today = useBusinessDate();
  return (
    <div className="flex flex-col gap-2.5 pt-2">
      <h2 id={id} className="text-lg font-semibold">
        {month ? words.decidedMonth : words.decidedWeek}
        <span className="font-normal text-muted-foreground">{` ${decided.length}`}</span>
      </h2>
      {decided.length === 0
        ? <p className="text-secondary-foreground">{words.noneDecided}</p>
        : (
            <ul aria-labelledby={id} className="flex flex-col gap-2">
              {decided.map((approval) => {
                const when = printedSince(new Date(approval.decidedAt ?? approval.requestedAt), today);
                const by = approval.standingIn ? words.decidedByStandingIn(approval.decidedByName ?? "", when) : words.decidedBy(approval.decidedByName ?? "", when);
                return (
                  <li key={approval.id}>
                    <Row
                      approval={approval}
                      pressed={approval.id === chosenId}
                      onClick={() => onChoose(approval.id)}
                      label={words.types[approval.type as ShownType]}
                      line={(
                        <>
                          <Badge kind="desk">
                            {approval.status === "rejected" ? <X aria-hidden="true" strokeWidth={2.5} /> : <Check aria-hidden="true" strokeWidth={2.5} />}
                            {approval.status === "rejected" ? words.rejected : approval.status === "reviewed" ? words.reviewed : words.approved}
                          </Badge>
                          {by}
                        </>
                      )}
                      end={approval.amountCents !== null && formatKes(approval.amountCents)}
                    />
                  </li>
                );
              })}
            </ul>
          )}
      {!month && <Button variant="link" className="self-start" onClick={onEarlier}>{words.showEarlier}</Button>}
    </div>
  );
}

function Row({ approval, pressed, onClick, label, line, end, urgent = false }: {
  approval: Approval;
  pressed: boolean;
  onClick: () => void;
  /** What kind of request it is. */
  label: string;
  line: React.ReactNode;
  end: React.ReactNode;
  /** A locked record opened: looked at now. */
  urgent?: boolean;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "flex min-h-[60px] w-full items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-left",
        pressed ? "border-selected bg-selected-tint shadow-[inset_0_0_0_1px_var(--selected)]" : urgent ? "border-2 border-caution-border bg-caution hover:border-border-strong" : "border-border bg-card hover:border-border-strong",
      )}
    >
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm font-semibold text-secondary-foreground">{label}</span>
        <span className={pressed ? "font-bold" : "font-semibold"}>{requestFor(approval)}</span>
        <span className={cn("flex flex-wrap items-center gap-1.5 text-sm", pressed ? "text-foreground" : "text-muted-foreground")}>{line}</span>
      </span>
      {end && <span className={cn("whitespace-nowrap", pressed ? "font-bold" : "font-semibold")}>{end}</span>}
    </button>
  );
}
