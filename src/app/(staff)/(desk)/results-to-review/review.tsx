"use client";

import { CircleAlert, TriangleAlert } from "lucide-react";
import { useState } from "react";

import type { ReasonPick } from "@/lib/reasons";
import type { CallBack } from "@/lib/review-press";
import type { ReviewAction, ToReview, Whose } from "@/lib/reviews";

import { DeskLayout } from "@/components/desk-layout";
import { Shell } from "@/components/desk-panel";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Row } from "@/components/work-list";
import { useBusinessDate } from "@/hooks/use-business-date";
import { useKept } from "@/hooks/use-kept";
import { useAwaitedAmong, useRefusedUnseenAmong } from "@/hooks/use-repeat-safe";
import { useResultsToReview } from "@/hooks/use-reviews";
import { failureText } from "@/lib/api/refusal";
import { NO_REASON } from "@/lib/reasons";
import { callBackAction, NO_CALL_BACK } from "@/lib/review-press";
import { resultedWhen, reviewAction } from "@/lib/reviews";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

import { ReviewPanel } from "./review-panel";

const words = en.reviews;

/**
 * Results to review: lab results released or verified and not marked read,
 * everyone's first, since whoever is on duty reads them (the walkthrough).
 * The list on the left; the result chosen on the right, with the visit it is
 * of and how to reach the patient, and one dark button that marks it read.
 * What was chosen as done is kept here, so turning to another loses nothing,
 * and with what was opened, while another desk is open too (`hooks/use-kept.ts`).
 */
export function ReviewDesk() {
  const [whose, setWhose] = useState<Whose>("all");
  const list = useResultsToReview(whose);
  const [chosen, setChosen] = useState<ToReview | null>(null);
  const [picks, setPicks] = useKept<Record<string, ReasonPick<ReviewAction>>>("reviews:picks", () => ({}));
  // The booking asked for with each result called back, and the one made, so a press resumed does not book again.
  const [callBacks, setCallBacks] = useKept<Record<string, CallBack>>("reviews:call-backs", () => ({}));
  // The results opened here, as last listed: one whose marking waits for its answer stays listed to try again, gone from the list or not,
  // and one refused while another was shown, as when someone else marked it read first, stays listed until its refusal is seen.
  const [opened, setOpened] = useKept<Record<string, ToReview>>("reviews:opened", () => ({}));
  // A booking waiting for its answer, or refused, counts as the mark does: the press is one.
  const actions = Object.keys(opened).flatMap(id => [reviewAction(id), callBackAction(id)]);
  const awaited = useAwaitedAmong(actions);
  const refused = useRefusedUnseenAmong(actions);
  const rows = list.data?.results ?? [];
  const keptOf = (among: string[]) => Object.values(opened).filter(row => (among.includes(reviewAction(row.resultId)) || among.includes(callBackAction(row.resultId))) && !rows.some(one => one.resultId === row.resultId));
  const unanswered = keptOf(awaited);
  const notMarked = keptOf(refused);
  // The one chosen, as the list says now: a read since may say more than when it was opened.
  const shown = chosen && (rows.find(row => row.resultId === chosen.resultId) ?? chosen);
  const today = useBusinessDate();
  const open = (row: ToReview) => {
    setChosen(row);
    setOpened(known => ({ ...known, [row.resultId]: row }));
  };
  const listed = (row: ToReview) => (
    <Row
      key={row.resultId}
      chosen={chosen?.resultId === row.resultId}
      name={row.patient.name}
      line={[row.test.name, resultedWhen(row.resultedAt, today)].join(" · ")}
      badges={<ReviewBadges row={row} />}
      action={words.open}
      actionLabel={words.openWho(row.test.name, row.patient.name)}
      onChoose={() => open(row)}
    />
  );
  const tab = (to: Whose, label: string) => {
    const shown = whose === to;
    return (
      <button
        type="button"
        aria-pressed={shown}
        onClick={() => setWhose(to)}
        className={cn("min-h-11 flex-1 rounded-full border px-3", shown ? "border-input bg-card font-bold text-foreground" : "border-transparent font-semibold text-secondary-foreground")}
      >
        {/* The count is the shown list's: the other is read only when it is asked for. */}
        {shown && list.data ? words.counted(label, list.data.results.length) : label}
      </button>
    );
  };

  return (
    <DeskLayout
      list={(
        <section aria-label={words.list} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-card p-5">
          <div role="group" aria-label={words.whose} className="flex gap-1 rounded-full bg-secondary p-1">
            {tab("all", words.everyone)}
            {tab("mine", words.yours)}
          </div>
          {list.data
            ? list.data.results.length === 0
              ? <p className="text-muted-foreground">{words.none}</p>
              : <ul aria-label={whose === "all" ? words.everyone : words.yours} className="flex flex-col gap-2">{list.data.results.map(listed)}</ul>
            : !list.error && <p role="status" className="text-muted-foreground">{words.checking}</p>}
          {unanswered.length > 0 && (
            <>
              <h2 className="text-sm font-semibold text-secondary-foreground">{words.noAnswerYet}</h2>
              <ul aria-label={words.noAnswerYet} className="flex flex-col gap-2">{unanswered.map(listed)}</ul>
            </>
          )}
          {notMarked.length > 0 && (
            <>
              <h2 className="text-sm font-semibold text-secondary-foreground">{words.notMarked}</h2>
              <ul aria-label={words.notMarked} className="flex flex-col gap-2">{notMarked.map(listed)}</ul>
            </>
          )}
          {list.data && list.data.restricted > 0 && <p className="text-sm text-secondary-foreground">{words.restricted(list.data.restricted)}</p>}
          {list.error && (
            <Alert variant="problem">
              <AlertDescription>{words.readFailed(failureText(list.error))}</AlertDescription>
              <Button variant="link" className="self-start" onClick={() => void list.refetch()}>{en.errors.tryAgain}</Button>
            </Alert>
          )}
        </section>
      )}
      title={words.list}
      listName={words.list}
      count={list.data ? list.data.results.length : null}
      open={shown !== null}
      openKey={shown?.resultId ?? null}
      who={shown?.patient.name ?? null}
      whoLead={en.desk.openNow}
    >
      {shown
        ? (
            <ReviewPanel
              key={shown.resultId}
              row={shown}
              pick={picks[shown.resultId] ?? NO_REASON}
              setPick={pick => setPicks(known => ({ ...known, [shown.resultId]: pick }))}
              callBack={callBacks[shown.resultId] ?? NO_CALL_BACK}
              setCallBack={change => setCallBacks(known => ({ ...known, [shown.resultId]: change(known[shown.resultId] ?? NO_CALL_BACK) }))}
              onAnswered={() => void list.refetch()}
            />
          )
        : (
            <Shell>
              <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
                <h1 className="text-title font-bold">{words.nobodyChosen}</h1>
                <p className="max-w-[460px] text-secondary-foreground">{words.nobodyChosenHelp}</p>
              </div>
            </Shell>
          )}
    </DeskLayout>
  );
}

/** What the list says of a result at a glance, by word: critical or not normal, corrected, and whether the patient is still here. */
export function ReviewBadges({ row }: { row: ToReview }) {
  return (
    <>
      {row.hasCritical
        ? <Badge kind="now"><TriangleAlert aria-hidden="true" />{words.critical}</Badge>
        : row.abnormal && <Badge kind="range"><CircleAlert aria-hidden="true" />{words.notNormal}</Badge>}
      {row.correctionReason !== null && <Badge kind="desk">{words.corrected}</Badge>}
      <Badge kind="desk">{row.visitOpen ? words.stillHere : words.goneHome}</Badge>
    </>
  );
}
