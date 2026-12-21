"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import type { StockAdjustment } from "@/lib/counts";

import { Foot, Work } from "@/components/desk-panel";
import { useWorking } from "@/components/facility-gate";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { useBusinessDate } from "@/hooks/use-business-date";
import { useRepeatSafe } from "@/hooks/use-repeat-safe";
import { stockAdjustmentsKey } from "@/hooks/use-stores";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, putAnswer } from "@/lib/api/repeat-safe";
import { printedDate, printedSince } from "@/lib/dates";
import { documentFailureText, documentTab, openDocument } from "@/lib/documents";
import { formatKes } from "@/lib/money";
import { unitsCounted } from "@/lib/stores";
import { mayPrintDisposal, mayWriteOff } from "@/lib/write-offs";
import { en } from "@/strings/en";

const words = en.writeOffs;

/** A request opened: what it asks, who decided it, and what is left to do: withdraw it, or print its disposal form. */
export function WriteOffRequest({ request }: { request: StockAdjustment }) {
  const { facility } = useWorking();
  const today = useBusinessDate();
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => head.current?.focus(), []);

  const mine = request.requestedBy === facility.membershipId;
  const when = (at: string) => printedSince(new Date(at), today);
  const why = request.rejectionReason ? [en.approvals.rejections[request.rejectionReason], request.rejectionNote].filter(Boolean).join(": ") : "";
  const prints = request.disposalFormId !== null && mayPrintDisposal(facility.roles);
  const said = {
    pending: [words.outcomes.pending, words.outcomes.pendingHelp],
    approved: [words.outcomes.approved, [words.outcomes.approvedHelp, prints ? words.outcomes.destroyHelp : ""].filter(Boolean).join(" ")],
    rejected: [words.outcomes.rejected, [why && `${why}.`, words.outcomes.unmoved].filter(Boolean).join(" ")],
    withdrawn: [words.outcomes.withdrawn, words.outcomes.unmoved],
  }[request.status];

  return (
    <section aria-label={words.theRequest} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-secondary px-6 py-3.5">
        <h1 ref={head} tabIndex={-1} className="text-name font-bold">{words.kinds[request.kind]}</h1>
        <span className="text-lg text-secondary-foreground">{words.batches(request.lines.length)}</span>
      </div>
      <Work>
        <Alert variant={request.status === "rejected" ? "caution" : "done"}>
          <AlertTitle>{said[0]}</AlertTitle>
          <AlertDescription>{said[1]}</AlertDescription>
        </Alert>
        <dl className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2 xl:grid-cols-3">
          <Fact label={words.askedByLabel}>{words.who(request.requestedByName ?? words.someone, when(request.requestedAt))}</Fact>
          {request.status !== "pending" && request.decidedAt !== null && (
            <Fact label={words.decidedByLabel[request.status]}>{words.who(request.decidedByName ?? words.someone, when(request.decidedAt))}</Fact>
          )}
          {request.witnessId !== null && <Fact label={words.witnessLabel}>{request.witnessName ?? words.someone}</Fact>}
          <Fact label={request.valueCents > 0 ? words.valueOn : words.valueOff}>{formatKes(Math.abs(request.valueCents))}</Fact>
          {request.reason !== null && <Fact label={words.noteLabel}>{request.reason}</Fact>}
        </dl>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse">
            <caption className="sr-only">{words.batches(request.lines.length)}</caption>
            <thead>
              <tr className="border-b border-border text-sm text-muted-foreground">
                <th scope="col" className="py-2 pr-3 text-left font-semibold">{words.itemAndBatch}</th>
                <th scope="col" className="py-2 pr-3 text-left font-semibold">{words.expires}</th>
                <th scope="col" className="py-2 pr-3 text-right font-semibold">{words.change}</th>
                <th scope="col" className="py-2 text-right font-semibold">{words.value}</th>
              </tr>
            </thead>
            <tbody>
              {request.lines.map(line => (
                <tr key={line.batchId} className="border-b border-secondary align-middle">
                  <td className="py-2.5 pr-3">
                    <span className="font-semibold">{line.name}</span>
                    <span className="block text-sm text-muted-foreground">{en.counts.batch(line.batchNumber)}</span>
                  </td>
                  <td className="py-2.5 pr-3">{line.expiresOn === null ? en.stock.noExpiry : printedDate(line.expiresOn)}</td>
                  <td className="py-2.5 pr-3 text-right">{(line.quantity < 0 ? words.goesOff : words.goesOn)(unitsCounted(Math.abs(line.quantity), line.baseUnit))}</td>
                  <td className="py-2.5 text-right">{formatKes(Math.abs(line.valueCents))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Work>
      {request.status === "pending" && mine && mayWriteOff(facility.roles) && <Withdraw request={request} onWithdrawn={() => head.current?.focus()} />}
      {prints && <PrintForm documentId={request.disposalFormId!} />}
    </section>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="font-semibold break-words">{children}</dd>
    </div>
  );
}

/** Whoever asked takes the request back while it waits. */
function Withdraw({ request, onWithdrawn }: { request: StockAdjustment; onWithdrawn: () => void }) {
  const queryClient = useQueryClient();
  const withdraw = useRepeatSafe<null, StockAdjustment>(`withdraw-write-off:${request.id}`, async ({ key }, signal) => {
    const listKey = stockAdjustmentsKey(request.storeId);
    try {
      const withdrawn = await unwrap(api.POST("/stock-adjustments/{id}/withdraw", { params: { path: { id: request.id } }, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
      await putAnswer<StockAdjustment[]>(queryClient, key, listKey, list => list?.map(one => (one.id === withdrawn.id ? withdrawn : one)));
      return withdrawn;
    }
    finally {
      // Withdrawn, or refused because it was decided meanwhile: the list says which once read again.
      void queryClient.invalidateQueries({ queryKey: listKey });
    }
  });
  const { state } = withdraw;

  async function press() {
    const answer = await withdraw.press(null);
    if (answer.kind === "done")
      onWithdrawn();
  }

  return (
    <Foot>
      <WriteProblem state={state} />
      <div className="flex flex-wrap gap-3">
        <Button variant="second" className="flex-[0_1_260px]" disabled={state.kind === "sending"} onClick={() => void press()}>
          {state.kind === "sending" ? words.withdrawing : state.kind === "no_answer" ? words.tryAgain : words.withdraw}
        </Button>
      </div>
    </Foot>
  );
}

/** The disposal form of what expired or was damaged, to sign when it is destroyed. */
function PrintForm({ documentId }: { documentId: string }) {
  const [problem, setProblem] = useState<string | null>(null);

  function print() {
    setProblem(null);
    openDocument(documentId, documentTab()).catch(error => setProblem(documentFailureText(error)));
  }

  return (
    <Foot>
      {problem !== null && (
        <Alert variant="problem">
          <AlertDescription>{words.printFailed(problem)}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap gap-3">
        <Button className="flex-[1_1_300px]" onClick={print}>{words.print}</Button>
      </div>
    </Foot>
  );
}
