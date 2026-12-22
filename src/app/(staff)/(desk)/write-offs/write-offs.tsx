"use client";

import { Check } from "lucide-react";
import { useState } from "react";

import type { StockAdjustment } from "@/lib/counts";

import { useWorking } from "@/components/facility-gate";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Part, Row } from "@/components/work-list";
import { useBusinessDate } from "@/hooks/use-business-date";
import { useKeptDraft } from "@/hooks/use-kept-draft";
import { sentBody } from "@/hooks/use-repeat-safe";
import { useCounts, usePharmacyStore, useStockAdjustments } from "@/hooks/use-stores";
import { failureText } from "@/lib/api/refusal";
import { businessDate, printedDay, printedSince } from "@/lib/dates";
import { formatKes } from "@/lib/money";
import { emptyWriteOff, mayWriteOff, ownRequests } from "@/lib/write-offs";
import { en } from "@/strings/en";

import { ASK, type Asking, WriteOffForm } from "./write-off-form";
import { WriteOffRequest } from "./write-off-request";

const words = en.writeOffs;

/** What the desk has on the right: a new request, or one opened, as it was read or as its asking answered. */
type Chosen = { kind: "new" } | { kind: "request"; request: StockAdjustment } | null;

/**
 * The Write-offs desk: what was asked for on the left, waiting and decided,
 * and on the right a new request, or one opened: to withdraw it while it
 * waits, or to print its disposal form once it is approved.
 *
 * The request being typed is kept, so opening another, or another desk, and
 * coming back loses nothing.
 */
export function WriteOffsDesk() {
  const { facility } = useWorking();
  const asks = mayWriteOff(facility.roles);
  const store = usePharmacyStore();
  const storeId = store.data?.id;
  const adjustments = useStockAdjustments(storeId);
  // To tell a count's corrections, which the Counts desk shows.
  const counts = useCounts(storeId);
  const [chosen, setChosen] = useState<Chosen>(asks ? { kind: "new" } : null);
  // As sent, while it waits for its answer or after it was refused, for the form to show again.
  const { draft, change, clear } = useKeptDraft(ASK, () => sentBody<Asking>(ASK)?.draft ?? emptyWriteOff());

  if (store.data === null) {
    return (
      <main className="flex min-h-0 w-full flex-1 px-6 py-4">
        <Empty title={en.stock.noStore} help={en.stock.noStoreHelp} />
      </main>
    );
  }

  const failed = store.error ?? adjustments.error ?? counts.error;
  const requests = adjustments.data && counts.data ? ownRequests(adjustments.data, counts.data) : null;
  const opened = chosen?.kind === "request" ? (adjustments.data?.find(one => one.id === chosen.request.id) ?? chosen.request) : null;
  const open = (request: StockAdjustment) => setChosen({ kind: "request", request });

  function asked(made: StockAdjustment) {
    clear(emptyWriteOff());
    open(made);
  }

  return (
    <main className="flex min-h-0 w-full flex-1 gap-5 px-6 py-4">
      <section aria-label={words.list} className="flex min-h-0 w-[300px] shrink-0 flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-card p-5 lg:w-[340px] xl:w-[360px] 2xl:w-[400px]">
        {asks && (
          <Button variant="quiet" aria-pressed={chosen?.kind === "new"} className="self-start aria-pressed:border-2 aria-pressed:border-selected aria-pressed:bg-selected-tint" onClick={() => setChosen({ kind: "new" })}>
            {words.new}
          </Button>
        )}
        {requests && <Requests requests={requests} openedId={opened?.id ?? null} onOpen={open} />}
        {requests === null && failed === null && <p role="status" className="text-muted-foreground">{words.checking}</p>}
        {failed !== null && (
          <Alert variant="problem">
            <AlertDescription>{words.readFailed(failureText(failed))}</AlertDescription>
            <Button
              variant="link"
              className="self-start"
              onClick={() => {
                void store.refetch();
                if (storeId !== undefined) {
                  void adjustments.refetch();
                  void counts.refetch();
                }
              }}
            >
              {en.errors.tryAgain}
            </Button>
          </Alert>
        )}
      </section>
      {opened
        ? <WriteOffRequest key={opened.id} request={opened} />
        : chosen?.kind === "new" && store.data
          ? <WriteOffForm store={store.data} draft={draft} setDraft={change} onAsked={asked} />
          : <Empty title={words.nothingChosen} help={words.nothingChosenHelp} />}
    </main>
  );
}

function Empty({ title, help }: { title: string; help: string }) {
  return (
    <section aria-label={words.theRequest} className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-border bg-card p-6 text-center">
      <h1 className="text-title font-bold">{title}</h1>
      <p className="max-w-[460px] text-secondary-foreground">{help}</p>
    </section>
  );
}

/** The requests waiting and those decided, newest first. */
function Requests({ requests, openedId, onOpen }: { requests: StockAdjustment[]; openedId: string | null; onOpen: (request: StockAdjustment) => void }) {
  const { facility } = useWorking();
  const today = useBusinessDate();
  const row = (request: StockAdjustment) => {
    const by = request.requestedBy === facility.membershipId ? words.you : (request.requestedByName ?? words.someone);
    const when = request.status === "pending"
      ? words.askedBy(by, printedSince(new Date(request.requestedAt), today))
      : printedDay(businessDate(new Date(request.decidedAt ?? request.requestedAt)), today);
    return (
      <Row
        key={request.id}
        chosen={request.id === openedId}
        name={words.kinds[request.kind]}
        line={[words.batches(request.lines.length), formatKes(Math.abs(request.valueCents)), when].join(" · ")}
        badges={request.status !== "pending" && (
          <Badge kind="desk">
            {request.status === "approved" && <Check aria-hidden="true" />}
            {words.statuses[request.status]}
          </Badge>
        )}
        action={words.open}
        actionLabel={words.openRequest([words.kinds[request.kind], when].join(", "))}
        onChoose={() => onOpen(request)}
      />
    );
  };
  const waiting = requests.filter(request => request.status === "pending");
  const decided = requests.filter(request => request.status !== "pending");
  return (
    <>
      <Part title={words.waiting} count={waiting.length}>{waiting.map(row)}</Part>
      <Part title={words.decided} count={decided.length}>{decided.map(row)}</Part>
    </>
  );
}
