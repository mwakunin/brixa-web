"use client";

import { Check } from "lucide-react";
import { useState } from "react";

import type { CountOutcome, StockAdjustment, Take, TakeListed } from "@/lib/counts";
import type { Store } from "@/lib/stores";

import { useWorking } from "@/components/facility-gate";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { Part, Row } from "@/components/work-list";
import { useBusinessDate } from "@/hooks/use-business-date";
import { hasAction } from "@/hooks/use-repeat-safe";
import { useCount, useCounts, usePharmacyStore, useStartCount, useStockAdjustments } from "@/hooks/use-stores";
import { failureText } from "@/lib/api/refusal";
import { waitingIn } from "@/lib/api/repeat-safe";
import { countOutcome, mayCount, uncounted } from "@/lib/counts";
import { businessDate, printedDay } from "@/lib/dates";
import { en } from "@/strings/en";

import { ChooseItems, SOME_ITEMS } from "./choose-items";
import { CountDone } from "./count-done";
import { CountSheet } from "./count-sheet";

const words = en.counts;

/** What the desk has on the right: the items to count being chosen, or a count. */
type Chosen = { kind: "items" } | { kind: "count"; id: string } | null;

/**
 * The Counts desk: the store's counts on the left, one open at a time, and
 * on the right its sheet, counted blind, or what came of one finished.
 */
export function CountsDesk() {
  const { facility } = useWorking();
  const counting = mayCount(facility.roles);
  const store = usePharmacyStore();
  const storeId = store.data?.id;
  const counts = useCounts(storeId);
  const corrections = useStockAdjustments(storeId);
  const [chosen, setChosen] = useState<Chosen>(null);
  const open = counts.data?.find(take => take.status === "counting") ?? null;
  const openSheet = useCount(open?.id ?? null);

  if (store.data === null) {
    return (
      <main className="flex min-h-0 w-full flex-1 px-6 py-4">
        <Empty title={en.stock.noStore} help={en.stock.noStoreHelp} />
      </main>
    );
  }

  const failed = store.error ?? counts.error;
  // Choosing items left waiting for its answer is shown again, for its Try again.
  const choosing = chosen?.kind === "items" || (chosen === null && !open && storeId !== undefined && hasAction(`start-count:${storeId}:${SOME_ITEMS}`));
  const shownId = chosen?.kind === "count" ? chosen.id : null;
  const started = (take: Take) => setChosen({ kind: "count", id: take.id });
  // Nothing pressed yet shows the open one, and stays on it once it is finished, for what came of it.
  if (chosen === null && open)
    setChosen({ kind: "count", id: open.id });

  return (
    <main className="flex min-h-0 w-full flex-1 gap-5 px-6 py-4">
      <section aria-label={words.list} className="flex min-h-0 w-[300px] shrink-0 flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-card p-5 lg:w-[340px] xl:w-[360px] 2xl:w-[400px]">
        {counting && store.data && counts.data && (
          <>
            <h2 className="text-lg font-semibold">{words.start}</h2>
            {open
              ? <p className="text-muted-foreground">{words.oneAtATime}</p>
              : <StartButtons store={store.data} choosing={choosing} onChoose={() => setChosen({ kind: "items" })} onStarted={started} />}
          </>
        )}
        {counts.data && (
          <>
            <Part title={words.now} count={open ? 1 : 0}>
              {open && (
                <Row
                  chosen={open.id === shownId}
                  name={open.number}
                  line={[words.scope[open.scope], openSheet.data && words.progress(openSheet.data.lines.length - uncounted(openSheet.data.lines).length, openSheet.data.lines.length)].filter(Boolean).join(" · ")}
                  action={words.open}
                  actionLabel={words.openCount(open.number)}
                  onChoose={() => setChosen({ kind: "count", id: open.id })}
                />
              )}
            </Part>
            <Lately
              takes={counts.data.filter(take => take.status !== "counting")}
              corrections={corrections.data ?? []}
              shownId={shownId}
              onChoose={id => setChosen({ kind: "count", id })}
            />
          </>
        )}
        {(store.isPending || counts.isPending) && failed === null && <p role="status" className="text-muted-foreground">{words.checking}</p>}
        {failed !== null && (
          <Alert variant="problem">
            <AlertDescription>{words.readFailed(failureText(failed))}</AlertDescription>
            <Button
              variant="link"
              className="self-start"
              onClick={() => {
                void store.refetch();
                void counts.refetch();
              }}
            >
              {en.errors.tryAgain}
            </Button>
          </Alert>
        )}
      </section>
      {choosing && store.data
        ? <ChooseItems store={store.data} onStarted={started} />
        : shownId !== null && store.data
          ? <TheCount key={shownId} id={shownId} store={store.data} counting={counting} corrections={corrections.data ?? []} onStarted={started} />
          : <Empty title={words.nothingChosen} help={counting ? words.nothingChosenStart : words.nothingChosenHelp} />}
    </main>
  );
}

function Empty({ title, help }: { title: string; help: string }) {
  return (
    <section aria-label={words.theCount} className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-border bg-card p-6 text-center">
      <h1 className="text-title font-bold">{title}</h1>
      <p className="max-w-[460px] text-secondary-foreground">{help}</p>
    </section>
  );
}

/** The two ways to start a count: all of it at once, or the items chosen first. */
function StartButtons({ store, choosing, onChoose, onStarted }: { store: Store; choosing: boolean; onChoose: () => void; onStarted: (take: Take) => void }) {
  const start = useStartCount(store.id, "whole");
  const { state } = start;

  async function pressWhole() {
    const answer = await start.press(waitingIn(state)?.body ?? {});
    if (answer.kind === "done")
      onStarted(answer.result);
  }

  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Button variant="quiet" disabled={state.kind === "sending"} onClick={() => void pressWhole()}>
          {state.kind === "sending" ? words.starting : state.kind === "no_answer" ? words.tryAgain : words.whole}
        </Button>
        <Button variant="quiet" aria-pressed={choosing} disabled={waitingIn(state) !== null} className="aria-pressed:border-2 aria-pressed:border-selected aria-pressed:bg-selected-tint" onClick={onChoose}>
          {words.some}
        </Button>
      </div>
      <WriteProblem state={state} />
    </>
  );
}

/** The counts finished or cancelled, newest first, each with what came of it. */
function Lately({ takes, corrections, shownId, onChoose }: { takes: TakeListed[]; corrections: StockAdjustment[]; shownId: string | null; onChoose: (id: string) => void }) {
  const today = useBusinessDate();
  return (
    <Part title={words.lately} count={takes.length}>
      {takes.map(take => (
        <Row
          key={take.id}
          chosen={take.id === shownId}
          name={take.number}
          line={[words.scope[take.scope], printedDay(businessDate(new Date(take.openedAt)), today)].join(" · ")}
          badges={<Outcome outcome={countOutcome(take, corrections.find(one => one.id === take.adjustmentId))} />}
          action={words.open}
          actionLabel={words.openCount(take.number)}
          onChoose={() => onChoose(take.id)}
        />
      ))}
    </Part>
  );
}

function Outcome({ outcome }: { outcome: CountOutcome }) {
  return (
    <Badge kind="desk">
      {(outcome === "matched" || outcome === "corrected") && <Check aria-hidden="true" />}
      {words.outcomes[outcome]}
    </Badge>
  );
}

/** The count opened: its sheet while it is counted, and what came of it after, whoever finished it. */
function TheCount({ id, store, counting, corrections, onStarted }: { id: string; store: Store; counting: boolean; corrections: StockAdjustment[]; onStarted: (take: Take) => void }) {
  const sheet = useCount(id);
  if (!sheet.data) {
    return (
      <section aria-label={words.theCount} className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-border bg-card p-6 text-center">
        {sheet.error
          ? (
              <Alert variant="problem">
                <AlertDescription>{words.sheetFailed(failureText(sheet.error))}</AlertDescription>
                <Button variant="link" className="self-start" onClick={() => void sheet.refetch()}>{en.errors.tryAgain}</Button>
              </Alert>
            )
          : <h1 role="status" className="text-title font-bold">{words.sheetChecking}</h1>}
      </section>
    );
  }
  return sheet.data.status === "counting"
    ? <CountSheet take={sheet.data} counting={counting} />
    : <CountDone take={sheet.data} store={store} counting={counting} correction={corrections.find(one => one.id === sheet.data.adjustmentId)} onStarted={onStarted} />;
}
