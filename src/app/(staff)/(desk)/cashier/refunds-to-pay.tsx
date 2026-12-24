"use client";

import { useId } from "react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { useWorking } from "@/components/facility-gate";
import { useChosenAgain } from "@/components/desk-layout";
import { Button } from "@/components/ui/button";
import { useBusinessDate } from "@/hooks/use-business-date";
import { useRefundsToPay } from "@/hooks/use-payments";
import { failureText } from "@/lib/api/refusal";
import { printedSince } from "@/lib/dates";
import { formatKes } from "@/lib/money";
import { payoutStage } from "@/lib/payments";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

const words = en.cashier.refunds;

/**
 * Refunds approved and not paid out yet, the oldest approved first: any
 * cashier with a shift pays them. Shown only when there are some. One
 * being paid out says by whom, since when.
 */
export function RefundsToPay({ chosenId, onChoose }: { chosenId: string | null; onChoose: (id: string) => void }) {
  const id = useId();
  const today = useBusinessDate();
  const { facility } = useWorking();
  const toPay = useRefundsToPay();
  const again = useChosenAgain();
  const refunds = toPay.data;
  if (!toPay.isError && (!refunds || refunds.length === 0))
    return null;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2.5 rounded-xl border border-border bg-card p-5">
      <h2 id={id} className="text-lg font-semibold">
        {words.toPayOut}
        {refunds && <span className="font-normal text-muted-foreground">{` ${refunds.length}`}</span>}
      </h2>
      {refunds && (
        <ul aria-labelledby={id} className="flex flex-col gap-2">
          {refunds.map((refund) => {
            const pressed = refund.id === chosenId;
            const stage = payoutStage(refund, facility.membershipId);
            const since = (at: string) => printedSince(new Date(at), today);
            const line = stage === "mine"
              ? words.yoursSince(since(refund.payoutStartedAt!))
              : stage === "theirs"
                ? words.beingPaidOut(refund.payoutStartedByName ?? "", since(refund.payoutStartedAt!))
                : words.approvedBy(refund.decidedByName ?? "", since(refund.decidedAt ?? refund.requestedAt));
            return (
              <li key={refund.id}>
                <button
                  type="button"
                  aria-pressed={pressed}
                  onClick={() => {
                    onChoose(refund.id);
                    if (pressed)
                      again();
                  }}
                  className={cn(
                    "flex min-h-[60px] w-full items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-left",
                    pressed ? "border-selected bg-selected-tint shadow-[inset_0_0_0_1px_var(--selected)]" : "border-border bg-card hover:border-border-strong",
                  )}
                >
                  <span className="flex min-w-0 flex-col">
                    <span className={pressed ? "font-bold" : "font-semibold"}>{refund.patient?.name ?? en.money.noPatient}</span>
                    <span className={cn("text-sm", pressed ? "text-foreground" : "text-muted-foreground")}>{line}</span>
                  </span>
                  <span className={cn("whitespace-nowrap", pressed ? "font-bold" : "font-semibold")}>{formatKes(refund.amountCents)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {toPay.isError && (
        <Alert variant="problem">
          <AlertDescription>{words.readFailed(failureText(toPay.error))}</AlertDescription>
          <Button variant="link" className="self-start" onClick={() => void toPay.refetch()}>{en.errors.tryAgain}</Button>
        </Alert>
      )}
    </section>
  );
}
