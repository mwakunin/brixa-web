"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import type { PriceChange } from "@/lib/prices";

import { Foot, Work } from "@/components/desk-panel";
import { useWorking } from "@/components/facility-gate";
import { PriceLines } from "@/components/price-lines";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { priceChangesKey } from "@/hooks/use-prices";
import { useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { failureText, unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, putAnswer } from "@/lib/api/repeat-safe";
import { printedSince } from "@/lib/dates";
import { fromDay } from "@/lib/prices";
import { en } from "@/strings/en";

const words = en.prices;

/**
 * A request opened: its prices, from when, why, who asked and who decided,
 * and what is left to do: withdraw it while it waits, if it is yours, or ask
 * for its prices again once it was rejected or withdrawn.
 */
export function PriceRequest({ request, today, held, onAgain }: { request: PriceChange; today: string; held: boolean; onAgain: () => void }) {
  const { facility } = useWorking();
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => head.current?.focus(), []);

  const mine = request.requestedBy === facility.membershipId;
  const from = fromDay(request.effectiveFrom, today);
  const when = (at: string) => printedSince(new Date(at), today);
  const why = request.rejectionReason ? [en.approvals.rejections[request.rejectionReason], request.rejectionNote].filter(Boolean).join(": ") : "";
  const said = {
    pending: [words.outcomes.pending, words.outcomes.pendingHelp(from)],
    approved: [words.outcomes.approved(from), words.outcomes.approvedHelp],
    rejected: [words.outcomes.rejected, [why && `${why}.`, words.outcomes.unchanged].filter(Boolean).join(" ")],
    withdrawn: [words.outcomes.withdrawn, words.outcomes.unchanged],
  }[request.status];

  return (
    <section aria-label={words.theRequest} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-secondary px-6 py-3.5">
        <h1 ref={head} tabIndex={-1} className="text-name font-bold">{words.newPrices}</h1>
        <span className="text-lg text-secondary-foreground">{words.requestName(request.lines.length, from)}</span>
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
          <Fact label={words.whyLabel}>{request.reason}</Fact>
        </dl>
        <PriceLines lines={request.lines} waits={request.status === "pending"} />
      </Work>
      {request.status === "pending" && mine && <Withdraw request={request} onWithdrawn={() => head.current?.focus()} />}
      {(request.status === "rejected" || request.status === "withdrawn") && (
        <Foot>
          <div className="flex flex-wrap gap-3">
            <Button variant="second" className="flex-[0_1_340px]" disabled={held} onClick={onAgain}>{words.askAgain}</Button>
          </div>
          <p className="text-sm text-muted-foreground">{words.askAgainHelp}</p>
        </Foot>
      )}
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
function Withdraw({ request, onWithdrawn }: { request: PriceChange; onWithdrawn: () => void }) {
  const queryClient = useQueryClient();
  const withdraw = useRepeatSafe<null, PriceChange>(`withdraw-prices:${request.id}`, async ({ key }, signal) => {
    try {
      const withdrawn = await unwrap(api.POST("/price-changes/{id}/withdraw", { params: { path: { id: request.id } }, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
      await putAnswer<PriceChange[]>(queryClient, key, priceChangesKey, list => list?.map(one => (one.id === withdrawn.id ? withdrawn : one)));
      return withdrawn;
    }
    finally {
      // Withdrawn, or refused because it was decided meanwhile: the list says which once read again.
      void queryClient.invalidateQueries({ queryKey: priceChangesKey });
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
      <WriteProblem state={state} say={failureText} />
      <div className="flex flex-wrap gap-3">
        <Button variant="second" className="flex-[0_1_260px]" disabled={state.kind === "sending"} onClick={() => void press()}>
          {state.kind === "sending" ? words.withdrawing : state.kind === "no_answer" ? words.tryAgain : words.withdraw}
        </Button>
      </div>
    </Foot>
  );
}
