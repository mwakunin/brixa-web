"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useState } from "react";

import type { DueVisit } from "@/lib/cashier";

import { DeskLayout } from "@/components/desk-layout";
import { type FindTerms, NO_TERMS, PaymentFinder } from "@/components/money/payment-finder";
import { PaymentPanel } from "@/components/money/payment-panel";
import { Button } from "@/components/ui/button";
import { billKey, useMoneyDue } from "@/hooks/use-cashier";
import { useRefundsToPay } from "@/hooks/use-payments";
import { idParam } from "@/lib/navigation";
import { en } from "@/strings/en";

import { MoneyDue } from "./money-due";
import { OwedBills } from "./owed-bills";
import { RefundPanel } from "./refund-panel";
import { RefundsToPay } from "./refunds-to-pay";
import { VisitBill } from "./visit-bill";
import { YourRequests } from "./your-requests";
import { LongShiftWarning, YourShift } from "./your-shift";

/**
 * The cashier: who has money due on the left, with the cashier's own shift
 * under it, and the patient's bill on the right.
 *
 * The visit chosen is in the address as an id, so a reload or a slow
 * connection's retry comes back to it. The front desk sends a patient who
 * owes on bills already out as `?patient=`, for those bills. Finding a
 * payment to put right is `?find`, and the payment found `?payment=`; what
 * was searched for is not in the address, as it may be a patient's name.
 */
export function Cashier() {
  const params = useSearchParams();
  const visitId = idParam(params.get("visit"));
  // A patient sent from the front desk, for what they owe on bills already out.
  const patientId = visitId ? null : idParam(params.get("patient"));
  const paymentId = visitId || patientId ? null : idParam(params.get("payment"));
  // A refund approved, to pay out.
  const refundId = visitId || patientId || paymentId ? null : idParam(params.get("refund"));
  const toPay = useRefundsToPay();
  const finding = !visitId && !patientId && !paymentId && !refundId && params.has("find");
  const [terms, setTerms] = useState<FindTerms>(NO_TERMS);
  const due = useMoneyDue();
  const queryClient = useQueryClient();

  // What the panel shows: on an upright tablet, the list fills the screen while nothing is.
  const opened = visitId ? `visit:${visitId}` : patientId ? `patient:${patientId}` : refundId ? `refund:${refundId}` : paymentId ? `payment:${paymentId}` : finding ? "find" : null;

  function choose(visit: DueVisit) {
    // Choosing a visit is asking to see its bill now: what was read before shows while it is read again.
    void queryClient.invalidateQueries({ queryKey: billKey(visit.encounterId) });
    window.history.replaceState(null, "", `?visit=${visit.encounterId}`);
  }

  return (
    // Who has money due, and the shift: a column that scrolls on its own.
    <DeskLayout
      list={(
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
          <LongShiftWarning />
          <Button variant="second" onClick={() => window.history.replaceState(null, "", "?find")}>{en.cashier.findPayment}</Button>
          <RefundsToPay chosenId={refundId} onChoose={id => window.history.replaceState(null, "", `?refund=${id}`)} />
          <YourRequests />
          <MoneyDue chosenId={visitId} onChoose={choose} />
          <YourShift />
        </div>
      )}
      title={en.cashier.work}
      listName={en.desk.workList}
      open={opened !== null}
      openKey={opened}
      listWidth="lg:w-[340px] xl:w-[380px] 2xl:w-[440px]"
    >
      {visitId
        ? (
            <VisitBill
              key={visitId}
              id={visitId}
              listed={due.data?.find(visit => visit.encounterId === visitId) ?? null}
              listRead={due.isSuccess}
            />
          )
        : patientId
          ? <OwedBills key={patientId} patientId={patientId} />
          : refundId
            ? <RefundPanel key={refundId} id={refundId} listed={toPay.data?.find(refund => refund.id === refundId) ?? null} listRead={toPay.isSuccess} />
            : paymentId
            ? <PaymentPanel key={paymentId} id={paymentId} asks onBack={() => window.history.replaceState(null, "", "?find")} backLabel={en.money.backToSearch} />
            : finding
              ? (
                  <section aria-labelledby="find-payment" className="flex min-w-0 flex-1 flex-col gap-2 overflow-y-auto rounded-xl border border-border bg-card p-6">
                    <h1 id="find-payment" className="text-title font-bold">{en.cashier.findPayment}</h1>
                    <p className="text-secondary-foreground">{en.cashier.findHelp}</p>
                    <PaymentFinder terms={terms} setTerms={setTerms} chosenId={null} onChoose={id => window.history.replaceState(null, "", `?payment=${id}`)} labelledBy="find-payment" className="max-w-[720px]" />
                  </section>
                )
              : (
            <section aria-label={en.cashier.patient} className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-border bg-card p-6 text-center">
              <h1 className="text-title font-bold">{en.cashier.nobodyChosen}</h1>
              <p className="max-w-[420px] text-secondary-foreground">{en.cashier.nobodyChosenHelp}</p>
            </section>
          )}
    </DeskLayout>
  );
}
