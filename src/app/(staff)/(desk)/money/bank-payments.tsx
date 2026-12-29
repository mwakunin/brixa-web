"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import type { BankOutcome, BankPayment, BankPaymentsShown } from "@/lib/payments";

import { Pressed } from "@/components/desk-panel";
import { useWorking } from "@/components/facility-gate";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { useBusinessDate } from "@/hooks/use-business-date";
import { bankPaymentsKey, paymentKey, useBankPayments } from "@/hooks/use-payments";
import { useOnceDone, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { failureText, unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, waitingIn } from "@/lib/api/repeat-safe";
import { printedSince } from "@/lib/dates";
import { formatKes } from "@/lib/money";
import { BANK_PAYMENTS_SHOWN } from "@/lib/payments";
import { en } from "@/strings/en";

const words = en.money.bank;

/** What a payment in each list may still be marked. */
const MARKS: Record<BankPaymentsShown, readonly BankOutcome[]> = {
  waiting: ["found", "not_found"],
  not_found: ["found"],
  found: ["not_found"],
};

/**
 * Bank payments against the bank's statement, on the Money desk's right:
 * each marked found or not found, and marked again if that was wrong.
 * Marking changes no money; one that never came is opened and reversed.
 */
export function BankPayments({ shown, onShow, onOpen }: { shown: BankPaymentsShown; onShow: (shown: BankPaymentsShown) => void; onOpen: (id: string) => void }) {
  const headingId = useId();
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => head.current?.focus(), []);
  const list = useBankPayments(shown);
  const [said, setSaid] = useState<string | null>(null);
  const data = list.data;
  const counts: Record<BankPaymentsShown, number | null> = { waiting: data?.waiting ?? null, not_found: data?.notFound ?? null, found: null };
  const more = data && shown !== "found" && (counts[shown] ?? 0) > data.payments.length;

  return (
    <section aria-labelledby={headingId} className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto rounded-xl border border-border bg-card px-6 py-5">
      <h1 ref={head} id={headingId} tabIndex={-1} className="text-name font-bold">{words.title}</h1>
      <p className="max-w-[620px] text-secondary-foreground">{words.help}</p>
      <div role="group" aria-label={words.show} className="flex flex-wrap gap-2">
        {BANK_PAYMENTS_SHOWN.map(tab => (
          <Pressed
            key={tab}
            pressed={tab === shown}
            onClick={() => {
              setSaid(null);
              onShow(tab);
            }}
          >
            {tab === "found" ? words.tabs.found : words.tabs[tab](counts[tab])}
          </Pressed>
        ))}
      </div>
      {/* Always there, so what it comes to say is read out. */}
      <p role="status" className="min-h-6 font-semibold">{said}</p>
      {list.isError && (
        <Alert variant="problem">
          <AlertDescription>{words.readFailed(failureText(list.error))}</AlertDescription>
          <Button variant="link" className="self-start" onClick={() => void list.refetch()}>{en.errors.tryAgain}</Button>
        </Alert>
      )}
      {!data && !list.isError && <p role="status" className="text-muted-foreground">{words.checking}</p>}
      {data && (data.payments.length === 0
        ? <p className="text-secondary-foreground">{words.none[shown]}</p>
        : (
            <>
              {shown === "not_found" && <p className="max-w-[620px] text-secondary-foreground">{words.notFoundHelp}</p>}
              <ul key={shown} aria-labelledby={headingId} className="flex max-w-[1000px] flex-col gap-2">
                {data.payments.map(payment => (
                  <Payment
                    key={payment.id}
                    payment={payment}
                    marks={MARKS[shown]}
                    onOpen={() => onOpen(payment.id)}
                    onMarked={(outcome) => {
                      setSaid(words.done[outcome](payment.receiptNumber));
                      // The row and its button are gone: the keyboard stays in the panel, and the list where it was.
                      head.current?.focus({ preventScroll: true });
                    }}
                  />
                ))}
              </ul>
              {more && <p className="text-sm text-secondary-foreground">{words.onlyOldest(data.payments.length)}</p>}
              {shown === "found" && data.payments.length >= MOST_SHOWN && <p className="text-sm text-secondary-foreground">{words.onlyLatest(data.payments.length)}</p>}
            </>
          ))}
    </section>
  );
}

/** The API's most bank payments in one read. */
const MOST_SHOWN = 100;

/** One bank payment, and marking it: repeat-safe, so with no answer the only way on is to send the same again. */
function Payment({ payment, marks, onOpen, onMarked }: { payment: BankPayment; marks: readonly BankOutcome[]; onOpen: () => void; onMarked: (outcome: BankOutcome) => void }) {
  const today = useBusinessDate();
  const { facility } = useWorking();
  const queryClient = useQueryClient();
  const mark = useRepeatSafe<{ outcome: BankOutcome }, BankOutcome>(`check-bank-payment:${payment.id}`, async ({ key, body }, signal) => {
    try {
      await unwrap(api.POST("/payments/{id}/bank-checks", { params: { path: { id: payment.id } }, headers: { [IDEMPOTENCY_HEADER]: key }, body, signal }));
    }
    finally {
      // Marked, or refused, most often as reversed meanwhile: the list says where it stands once read again.
      void queryClient.invalidateQueries({ queryKey: paymentKey(payment.id) });
      void queryClient.invalidateQueries({ queryKey: bankPaymentsKey });
    }
    return body.outcome;
  });
  const { state } = mark;
  const waiting = waitingIn(state);
  const yours = payment.receivedBy === facility.membershipId;

  // Marked, it leaves this list once that is read again; sent again from the list it had already gone to, it stays.
  const leaves = (outcome: BankOutcome) => marks.includes(outcome);
  const leaving = state.kind === "done" && leaves(state.result);
  // Pressed in this list: a mark sent from another may be answered once its payment has come to this one.
  const pressedHere = useRef(false);
  // An answer that comes after another list was chosen moves nobody from it.
  useOnceDone(state, (outcome) => {
    if (pressedHere.current || leaves(outcome))
      onMarked(outcome);
  });

  function press(body: { outcome: BankOutcome }) {
    pressedHere.current = true;
    void mark.press(body);
  }

  return (
    <li className="flex flex-col gap-2 rounded-lg border border-border px-3.5 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="font-semibold">{`${formatKes(payment.amountCents)} · ${words.code(payment.reference)}`}</span>
          <span className="text-sm text-muted-foreground">
            {words.whose(payment.receiptNumber, payment.patient?.name ?? en.money.noPatient, payment.receivedByName ?? en.money.someone, printedSince(new Date(payment.receivedAt), today))}
          </span>
          {payment.sameCodeReceipts.length > 0 && <span className="text-sm font-semibold">{words.sameCode(payment.sameCodeReceipts.join(", "))}</span>}
          {payment.checkedAt && (
            <span className="text-sm text-muted-foreground">
              {/* In the list of those found it was marked found; in the other, not found. */}
              {words.marked[marks[0] === "found" ? "not_found" : "found"](payment.checkedByName ?? en.money.someone, printedSince(new Date(payment.checkedAt), today))}
            </span>
          )}
          {payment.reversalRequestId && <span className="text-sm font-semibold">{words.reversalWaits}</span>}
          {yours && <span className="text-sm text-secondary-foreground">{words.yours}</span>}
        </span>
        <span className="flex flex-wrap items-center gap-2">
          <Button variant="link" aria-label={words.openPaymentLabel(payment.receiptNumber)} onClick={onOpen}>{words.openPayment}</Button>
          {waiting
            ? <Button variant="quiet" disabled={state.kind === "sending"} onClick={() => press(waiting.body)}>{state.kind === "sending" ? words.sending : words.tryAgain}</Button>
            : !yours && !leaving && marks.map(outcome => (
                <Button key={outcome} variant="quiet" aria-label={outcome === "found" ? words.foundLabel(payment.receiptNumber) : words.notFoundLabel(payment.receiptNumber)} onClick={() => press({ outcome })}>
                  {outcome === "found" ? words.found : words.notFound}
                </Button>
              ))}
        </span>
      </div>
      <WriteProblem state={state} say={failureText} />
    </li>
  );
}
