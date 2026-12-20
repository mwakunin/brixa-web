"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Check, X } from "lucide-react";
import { useId } from "react";

import type { MyRequest } from "@/lib/payments";

import { useWorking } from "@/components/facility-gate";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { approvalsKey } from "@/hooks/use-approvals";
import { useBusinessDate } from "@/hooks/use-business-date";
import { refundsKey, reversalsKey, useRequestsMade } from "@/hooks/use-payments";
import { useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { failureText, unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER } from "@/lib/api/repeat-safe";
import { printedSince } from "@/lib/dates";
import { formatKes } from "@/lib/money";
import { myRequests } from "@/lib/payments";
import { en } from "@/strings/en";

const words = en.cashier.requests;

/**
 * The cashier's own requests to give money back or to reverse a payment:
 * those waiting for approval, each to withdraw, and those decided today, a
 * rejected one with why. Shown only when there are some.
 */
export function YourRequests() {
  const id = useId();
  const { facility } = useWorking();
  const today = useBusinessDate();
  const { refunds, reversals } = useRequestsMade(true);
  const failed = refunds.error ?? reversals.error;
  const mine = refunds.data && reversals.data ? myRequests(refunds.data, reversals.data, facility.membershipId, today) : null;

  if (!failed && (!mine || mine.waiting.length + mine.decided.length === 0))
    return null;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2.5 rounded-xl border border-border bg-card p-5">
      <h2 id={id} className="text-lg font-semibold">{words.title}</h2>
      {mine && mine.waiting.length > 0 && <List heading={words.waiting} requests={mine.waiting} today={today} />}
      {mine && mine.decided.length > 0 && <List heading={words.decidedToday} requests={mine.decided} today={today} />}
      {failed && (
        <Alert variant="problem">
          <AlertDescription>{words.readFailed(failureText(failed))}</AlertDescription>
          <Button
            variant="link"
            className="self-start"
            onClick={() => {
              void refunds.refetch();
              void reversals.refetch();
            }}
          >
            {en.errors.tryAgain}
          </Button>
        </Alert>
      )}
    </section>
  );
}

function List({ heading, requests, today }: { heading: string; requests: readonly MyRequest[]; today: string }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <h3 id={id} className="font-semibold text-secondary-foreground">
        {heading}
        <span className="font-normal text-muted-foreground">{` ${requests.length}`}</span>
      </h3>
      <ul aria-labelledby={id} className="flex flex-col gap-2">
        {requests.map(request => <li key={request.id}><Request request={request} today={today} /></li>)}
      </ul>
    </div>
  );
}

function Request({ request, today }: { request: MyRequest; today: string }) {
  const queryClient = useQueryClient();
  const what = words.types[request.type];
  const patient = request.patientName ?? en.money.noPatient;

  const withdraw = useRepeatSafe<null, null>(`withdraw-request:${request.id}`, async ({ key }, signal) => {
    const sent = { params: { path: { id: request.id } }, headers: { [IDEMPOTENCY_HEADER]: key }, signal };
    try {
      if (request.type === "refund")
        await unwrap(api.POST("/refunds/{id}/withdraw", sent));
      else
        await unwrap(api.POST("/payment-reversals/{id}/withdraw", sent));
      return null;
    }
    finally {
      // Withdrawn, or refused because it was decided meanwhile: the lists say which once read again.
      void queryClient.invalidateQueries({ queryKey: request.type === "refund" ? refundsKey : reversalsKey });
      void queryClient.invalidateQueries({ queryKey: approvalsKey });
      void queryClient.invalidateQueries({ queryKey: ["payments"] });
    }
  });
  const { state } = withdraw;
  const decidedWhen = request.decidedAt ? printedSince(new Date(request.decidedAt), today) : "";

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border px-3.5 py-2.5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-sm font-semibold text-secondary-foreground">{what}</span>
          <span className="font-semibold">{patient}</span>
          <span className="text-sm text-muted-foreground">{words.line(request.receiptNumber, printedSince(new Date(request.requestedAt), today))}</span>
        </div>
        <span className="font-semibold whitespace-nowrap">{formatKes(request.amountCents)}</span>
      </div>
      {request.status === "pending"
        ? (
            <>
              {state.kind === "refused" && <p className="text-sm font-semibold text-problem-foreground">{failureText(state.error)}</p>}
              {state.kind === "no_answer" && <p className="text-sm font-semibold text-problem-foreground">{en.writes.noAnswer}</p>}
              <Button variant="second" aria-label={state.kind === "ready" || state.kind === "refused" ? words.withdrawOf(what, patient) : undefined} disabled={state.kind === "sending"} onClick={() => void withdraw.press(null)} className="self-start">
                {state.kind === "sending" ? words.withdrawing : state.kind === "no_answer" ? words.withdrawTryAgain : words.withdraw}
              </Button>
            </>
          )
        : (
            <div className="flex flex-col gap-1 text-sm">
              <span className="flex flex-wrap items-center gap-1.5">
                <Badge kind="desk">
                  {request.status === "rejected" ? <X aria-hidden="true" strokeWidth={2.5} /> : <Check aria-hidden="true" strokeWidth={2.5} />}
                  {request.status === "rejected" ? words.rejected : words.approved}
                </Badge>
                {words.decidedBy(request.decidedByName ?? "", decidedWhen)}
              </span>
              {request.status === "rejected" && request.rejectionReason && (
                <span>{words.rejectedWhy([en.approvals.rejections[request.rejectionReason], request.rejectionNote].filter(Boolean).join(": "))}</span>
              )}
            </div>
          )}
    </div>
  );
}
