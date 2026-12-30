"use client";

import { useQueryClient } from "@tanstack/react-query";
import { ChevronLeft } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";

import type { PaymentRecord, PutRight, PutRightDraft, PutRightField, PutRightSend } from "@/lib/payments";

import { Foot, HowItWorks, Pressed, showFirstProblem, Work } from "@/components/desk-panel";
import { howPaid } from "@/components/money/payment-finder";
import { ReasonChoice } from "@/components/reason-choice";
import { TextField } from "@/components/text-field";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { approvalsKey } from "@/hooks/use-approvals";
import { useBusinessDate } from "@/hooks/use-business-date";
import { accountKey, dueKey, useBills } from "@/hooks/use-cashier";
import { bankPaymentsKey, paymentKey, paymentSearchKey, refundsKey, readPaymentNow, reversalsKey, toPayKey, useInvoices, usePaymentRecord } from "@/hooks/use-payments";
import { sentBody, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { adjustmentsKey } from "@/hooks/use-waivers";
import { api } from "@/lib/api/client";
import { failureText, unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, waitingIn } from "@/lib/api/repeat-safe";
import { printedSince } from "@/lib/dates";
import { documentFailureText, documentTab, openDocument } from "@/lib/documents";
import { centsFromShillings, formatKes } from "@/lib/money";
import { codeCanBeAllowed, creditLines, emptyPutRight, heldPayouts, liveAllocations, putRightFor, receiptOf, refundAmount, REVERSAL_REASONS, slipOf, unbilledCharges } from "@/lib/payments";
import { en } from "@/strings/en";

const words = en.money;

/** As long a reason as the API keeps. */
const REASON_MAX = 200;

/** What is sent: the API's part, and the form as it was, to show again while it waits. */
interface Sending {
  send: PutRightSend;
  draft: PutRightDraft;
}

type Sent = PutRightSend["kind"];

const putRightAction = (paymentId: string) => `put-right-payment:${paymentId}`;

async function sendPutRight(paymentId: string, send: PutRightSend, key: string, signal: AbortSignal): Promise<Sent> {
  const headers = { [IDEMPOTENCY_HEADER]: key };
  const payment = { params: { path: { id: paymentId } }, headers, signal };
  switch (send.kind) {
    case "reverse":
      await unwrap(api.POST("/payments/{id}/reverse", { ...payment, body: { reason: send.reason } }));
      break;
    case "ask_reversal":
      await unwrap(api.POST("/payments/{id}/reversals", { ...payment, body: send.note ? { reason: send.reason, note: send.note } : { reason: send.reason } }));
      break;
    case "move":
      await unwrap(api.POST("/allocations/{id}/reverse", { params: { path: { id: send.allocationId } }, headers, signal, body: { reason: send.reason } }));
      break;
    case "refund":
      await unwrap(api.POST("/payments/{id}/refunds", { ...payment, body: { amountCents: send.amountCents, reason: send.reason } }));
      break;
    case "credit":
      await unwrap(api.POST("/invoices/{id}/adjustments", { params: { path: { id: send.invoiceId } }, headers, signal, body: { kind: "credit_note", amountCents: send.amountCents, reason: send.reason } }));
      break;
    case "cancel_charge":
      await unwrap(api.POST("/charges/{id}/cancel", { params: { path: { id: send.chargeId } }, headers, signal, body: { reason: send.reason } }));
      break;
    case "release":
      await unwrap(api.POST("/refunds/{id}/release-payout", { params: { path: { id: send.refundId } }, headers, signal, body: { reason: send.reason } }));
      break;
    case "allow_code":
      await unwrap(api.POST("/payments/{id}/code-allowances", { ...payment, body: { reason: send.reason } }));
      break;
  }
  return send.kind;
}

/**
 * A payment found, and putting it right (board 13). On the Money desk,
 * finance or the administrator reverses it, takes it off the wrong bill,
 * asks to give money back, asks for a credit note on a wrong charge or
 * cancels one not billed yet, or releases a payout a cashier started and
 * cannot finish, or allows its code once more when one transfer paid for
 * two. Its receipt prints again here, until the payment is reversed, and so
 * does the slip of a refund paid out. At the cashier (`asks`), the cashier
 * asks to reverse it or to give money back, and finance or the in-charge
 * decides under Approvals.
 *
 * One press sends what is chosen, repeat-safe: with no answer, it is held
 * as sent, and the only way on is Try again. The API refuses a reversal by
 * whoever took the payment, an amount larger than what is left, and a
 * second request while one waits, in its own words.
 */
export function PaymentPanel({ id, asks, onBack, backLabel }: {
  id: string;
  /** At the cashier: asking, never doing. */
  asks: boolean;
  /** The way back to the search, or to the list it was opened from, where there is one. */
  onBack?: () => void;
  backLabel?: string;
}) {
  const queryClient = useQueryClient();
  const today = useBusinessDate();
  const record = usePaymentRecord(id);
  const action = putRightAction(id);
  const [draft, setDraft] = useState<PutRightDraft>(() => sentBody<Sending>(action)?.draft ?? emptyPutRight);
  const [problems, setProblems] = useState<Partial<Record<PutRightField, string>>>({});
  const [pointed, setPointed] = useState(0);
  const main = useRef<HTMLButtonElement>(null);
  const work = useRef<HTMLDivElement>(null);
  const choiceId = useId();
  const [printProblem, setPrintProblem] = useState<string | null>(null);

  const payment = record.data;
  const allocations = payment ? liveAllocations(payment) : [];
  const asked = !asks && draft.choice === "credit";
  const invoices = useInvoices([...new Set(allocations.map(allocation => allocation.invoiceId))], asked);
  const invoicesRead = invoices.every(invoice => invoice.isSuccess);
  const lines = invoicesRead ? creditLines(invoices.map(invoice => invoice.data!)) : [];
  // The visits the payment touches: its own, and its bills'. Their charges no bill asks for yet are cancelled, not credited.
  const visits = invoicesRead ? [...new Set([payment?.encounterId, ...invoices.map(invoice => invoice.data!.encounterId)].filter((visit): visit is string => !!visit))] : [];
  const bills = useBills(visits, asked && invoicesRead);
  const chargesRead = invoicesRead && bills.every(bill => bill.isSuccess);
  const unbilled = chargesRead ? unbilledCharges(bills.flatMap(bill => bill.data!.charges)) : [];
  const chargesFailed = [...invoices, ...bills].find(read => read.isError)?.error;
  const held = payment ? heldPayouts(payment) : [];

  const putRight = useRepeatSafe<Sending, Sent>(action, async ({ key, body }, signal) => {
    try {
      return await sendPutRight(id, body.send, key, signal);
    }
    finally {
      // Done or refused, the payment, its bills and the lists that show it may have changed: they say so once read again.
      void queryClient.invalidateQueries({ queryKey: paymentKey(id) });
      void queryClient.invalidateQueries({ queryKey: paymentSearchKey });
      void queryClient.invalidateQueries({ queryKey: refundsKey });
      void queryClient.invalidateQueries({ queryKey: reversalsKey });
      void queryClient.invalidateQueries({ queryKey: approvalsKey });
      void queryClient.invalidateQueries({ queryKey: adjustmentsKey });
      void queryClient.invalidateQueries({ queryKey: dueKey });
      void queryClient.invalidateQueries({ queryKey: ["invoices"] });
      void queryClient.invalidateQueries({ queryKey: ["encounters"] });
      void queryClient.invalidateQueries({ queryKey: toPayKey });
      void queryClient.invalidateQueries({ queryKey: bankPaymentsKey });
      // What the patient owes, and the credit they hold, at the cashier.
      const patientId = queryClient.getQueryData<PaymentRecord>(paymentKey(id))?.patient?.id;
      if (patientId)
        void queryClient.invalidateQueries({ queryKey: accountKey(patientId) });
    }
  });
  const { state } = putRight;
  // Done, at the first press, a Try again, or while this payment was left and opened again: the form is left empty, so
  // the same thing is not sent twice.
  const [seen, setSeen] = useState(state);
  if (seen !== state) {
    setSeen(state);
    if (state.kind === "done")
      setDraft(emptyPutRight);
  }
  const waiting = waitingIn(state);
  const sendingHeld = state.kind === "sending" || waiting !== null;
  // While what was sent waits for its answer, it shows as it was sent.
  const shown = waiting?.body.draft ?? draft;

  useEffect(() => {
    if (pointed > 0)
      showFirstProblem(work.current);
  }, [pointed]);

  // The button that pressed may be gone once an answer comes: the main one takes the keyboard's place.
  useEffect(() => {
    if (state.kind === "done" || state.kind === "no_answer")
      main.current?.focus();
  }, [state.kind]);


  const back = onBack && (
    <Button variant="link" className="self-start" onClick={onBack}>
      <ChevronLeft aria-hidden="true" />
      {backLabel}
    </Button>
  );

  if (!payment) {
    return (
      <section aria-label={words.thePayment} className="flex min-w-0 flex-1 flex-col gap-2 rounded-xl border border-border bg-card p-6">
        {back}
        {record.isError
          ? (
              <Alert variant="problem">
                <AlertDescription>{words.readFailed(failureText(record.error))}</AlertDescription>
                <Button variant="link" className="self-start" onClick={() => void record.refetch()}>{en.errors.tryAgain}</Button>
              </Alert>
            )
          : <h1 role="status" className="text-title font-bold">{words.checking}</h1>}
      </section>
    );
  }

  function change(next: Partial<PutRightDraft>) {
    setDraft(known => ({ ...known, ...next }));
    setProblems({});
  }

  async function press() {
    if (waiting) {
      await putRight.press(waiting.body);
    }
    else {
      const result = putRightFor(draft, { asks, unallocatedCents: payment!.unallocatedCents, lines, unbilled, held });
      if (!result.ok) {
        setProblems(result.problems);
        setPointed(count => count + 1);
        return;
      }
      setProblems({});
      // A refund's amount kept as sent, all that was left unless typed, so it shows as sent while its answer is awaited.
      const sent = draft.choice === "refund" ? { ...draft, amount: refundAmount(draft, payment!.unallocatedCents) } : draft;
      await putRight.press({ send: result.send, draft: sent });
    }
  }

  const offered: PutRight[] = asks
    ? ["reverse", "refund"]
    : [
        "reverse",
        ...(allocations.length > 0 ? ["move" as const] : []),
        "refund",
        // A charge is wrong on a bill the payment is on, or on its visit, billed or not.
        ...(allocations.length > 0 || payment.encounterId ? ["credit" as const] : []),
        // A payout a cashier started and cannot finish.
        ...(held.length > 0 ? ["release" as const] : []),
        ...(codeCanBeAllowed(payment) ? ["allow_code" as const] : []),
      ];
  // A reversal already asked for is decided in Approvals, not asked for again.
  const choices = payment.reversalRequestId ? offered.filter(choice => choice !== "reverse") : offered;
  const amount = formatKes(payment.amountCents);
  const refundCents = centsFromShillings(refundAmount(shown, payment.unallocatedCents));
  // What the payment allows limits a new press, never the Try again of one awaiting its answer.
  const nothingLeft = shown.choice === "refund" && payment.unallocatedCents === 0 && !waiting;
  const chosenBill = allocations.find(allocation => allocation.id === shown.allocationId);
  const chosenLine = lines.find(line => line.id === shown.lineId);
  const chosenCharge = unbilled.find(charge => charge.id === shown.lineId);
  const chosenPayout = held.length === 1 ? held[0] : held.find(refund => refund.id === shown.refundId);
  const label = state.kind === "sending"
    ? words.sending
    : state.kind === "no_answer"
      ? words.tryAgain
      : shown.choice === "reverse"
        ? (asks ? words.askReverse(amount) : words.reverse(amount))
        : shown.choice === "move"
          ? (chosenBill ? words.move(chosenBill.invoiceNumber ?? "") : words.moveBare)
          : shown.choice === "refund"
            ? (refundCents ? words.refund(formatKes(refundCents)) : words.refundBare)
            : shown.choice === "credit"
              ? (chosenLine ? words.credit(formatKes(chosenLine.amountCents)) : chosenCharge ? words.cancelCharge(formatKes(chosenCharge.amountCents)) : words.creditBare)
              : shown.choice === "release"
                ? (chosenPayout ? words.release(formatKes(chosenPayout.amountCents)) : words.releaseBare)
                : shown.choice === "allow_code"
                  ? words.allowCode
                  : words.choose;

  /**
   * Prints the receipt, or a refund's slip, if it still counts. One reversed since the payment was opened here does
   * not: the payment, read again, then says so on the panel, and nothing opens marked VOID.
   */
  async function print(documentOf: (now: PaymentRecord) => string | null) {
    setPrintProblem(null);
    const tab = documentTab();
    // Not read: the panel says why, as for any read of it, or a second press prints instead.
    const now = await readPaymentNow(queryClient, id).catch(() => null);
    const documentId = now && documentOf(now);
    if (documentId === null) {
      tab?.close();
      return;
    }
    try {
      await openDocument(documentId, tab);
    }
    catch (error) {
      setPrintProblem(documentFailureText(error));
    }
  }

  return (
    <section aria-label={words.thePayment} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-col gap-1 border-b border-secondary px-6 py-3.5">
        {back}
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h1 className="text-name font-bold">{amount}</h1>
          <span className="text-lg text-secondary-foreground">{[payment.receiptNumber, payment.patient?.name ?? words.noPatient, payment.patient?.opNumber].filter(Boolean).join(" · ")}</span>
        </div>
      </div>
      <Work workRef={work}>
        {record.isError && (
          <Alert variant="problem">
            <AlertDescription>{words.readAgainFailed(failureText(record.error))}</AlertDescription>
            <Button variant="link" className="self-start" onClick={() => void record.refetch()}>{en.errors.tryAgain}</Button>
          </Alert>
        )}
        {state.kind === "done" && (
          <Alert variant="done">
            <AlertTitle>{words.done[state.result]}</AlertTitle>
            <AlertDescription>{words.doneHelp[state.result]}</AlertDescription>
          </Alert>
        )}
        {printProblem && (
          <Alert variant="problem">
            <AlertDescription>{printProblem}</AlertDescription>
          </Alert>
        )}
        {payment.reversedAt && (
          <Alert variant="caution">
            <AlertTitle>{words.reversed(printedSince(new Date(payment.reversedAt), today))}</AlertTitle>
            <AlertDescription>{[payment.reversalReason, words.reversedHelp].filter(Boolean).join(". ")}</AlertDescription>
          </Alert>
        )}
        {!payment.reversedAt && payment.reversalRequestId && (
          <Alert variant="caution">
            <AlertTitle>{words.reversalWaits}</AlertTitle>
            {!asks && (
              <AlertDescription>
                {`${words.reversalWaitsMoney} `}
                <Link href={`/approvals?request=${payment.reversalRequestId}`} className="font-semibold text-link underline underline-offset-2">{words.openApprovals}</Link>
              </AlertDescription>
            )}
          </Alert>
        )}
        <dl className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2">
          {/* A reversed payment's receipt no longer counts: it is not offered. */}
          {receiptOf(payment) && (
            <Fact label={words.itsReceipt}>
              <Button variant="link" onClick={() => void print(receiptOf)}>{words.print(payment.receiptNumber)}</Button>
            </Fact>
          )}
          <Fact label={words.how}>{howPaid(payment)}</Fact>
          <Fact label={words.takenBy}>{words.takenAt(payment.receivedByName ?? "", printedSince(new Date(payment.receivedAt), today))}</Fact>
          {!asks && payment.method === "bank" && (
            <Fact label={words.onStatement}>
              {payment.bankCheck
                ? words.statementChecks[payment.bankCheck.outcome](payment.bankCheck.byName ?? words.someone, printedSince(new Date(payment.bankCheck.at), today))
                : words.notChecked}
            </Fact>
          )}
          {!asks && payment.codeAllowed && (
            <Fact label={words.theCode}>{words.codeAllowed(payment.codeAllowed.byName ?? words.someone, printedSince(new Date(payment.codeAllowed.at), today))}</Fact>
          )}
          <Fact label={words.towards}>
            {allocations.length === 0 ? words.noBill : allocations.map(allocation => <span key={allocation.id} className="block">{words.towardsBill(allocation.invoiceNumber ?? "", formatKes(allocation.amountCents))}</span>)}
          </Fact>
          {payment.unallocatedCents > 0 && <Fact label={words.leftOver}>{formatKes(payment.unallocatedCents)}</Fact>}
          <Fact label={words.givenBack}>
            {payment.refunds.length === 0
              ? words.nothingBack
              : payment.refunds.map(refund => (
                  <span key={refund.id} className="flex flex-wrap items-center gap-x-3">
                    {refund.payoutStartedAt && !refund.paidAt
                      ? words.refundLine(formatKes(refund.amountCents), words.beingPaidOut(refund.payoutStartedByName ?? "", printedSince(new Date(refund.payoutStartedAt), today)))
                      : words.refundLine(formatKes(refund.amountCents), words.refundStates[refundState(refund)])}
                    {/* Its slip, for the patient to sign, printed again. */}
                    {slipOf(payment, refund.id) && refund.number && (
                      <Button variant="link" onClick={() => void print(now => slipOf(now, refund.id))}>{words.print(refund.number)}</Button>
                    )}
                  </span>
                ))}
          </Fact>
        </dl>
        {!payment.reversedAt && (
          // Held as sent while its answer is awaited.
          <fieldset disabled={sendingHeld} className="flex min-w-0 flex-col gap-4 border-t border-secondary pt-5">
            <div role="group" aria-labelledby={choiceId} className="flex flex-col gap-2">
              <p id={choiceId} className="text-lg font-semibold">{words.whatWrong}</p>
              <div className="flex flex-wrap gap-2">
                {choices.map(choice => (
                  <Pressed key={choice} pressed={shown.choice === choice} describedBy={problems.choice ? `${choiceId}-problem` : undefined} onClick={() => change({ choice })}>
                    {words.choices[choice]}
                  </Pressed>
                ))}
              </div>
              {problems.choice && <p id={`${choiceId}-problem`} data-problem className="text-sm font-semibold text-problem-foreground">{problems.choice}</p>}
            </div>
            {shown.choice === "reverse" && (
              <ReasonChoice
                legend={words.why}
                options={REVERSAL_REASONS.map(value => ({ value, label: words.reasons[value] }))}
                pick={shown.why}
                noteLabel={words.note}
                noteHint={asks ? words.noteSeen : words.noteKept}
                noteMax={REASON_MAX - 20}
                problem={problems.why ? { kind: shown.why.code === null ? "choose" : "say", text: problems.why } : null}
                held={sendingHeld}
                onChange={why => change({ why })}
              />
            )}
            {shown.choice === "move" && (
              <>
                <Choose
                  label={words.whichBill}
                  problem={problems.bill}
                  options={allocations.map(allocation => ({ id: allocation.id, label: words.towardsBill(allocation.invoiceNumber ?? "", formatKes(allocation.amountCents)) }))}
                  chosen={shown.allocationId}
                  onChoose={allocationId => change({ allocationId })}
                />
                <TextField label={words.why} hint={words.moveHint} autoComplete="off" maxLength={REASON_MAX} value={shown.reason} problem={problems.reason} onChange={event => change({ reason: event.target.value })} />
              </>
            )}
            {shown.choice === "refund" && (nothingLeft
              ? (
                  <div role="status" className="flex flex-col gap-1">
                    <p className="font-semibold">{words.nothingLeft}</p>
                    <p className="text-secondary-foreground">{asks ? words.nothingLeftCashier : words.nothingLeftMoney}</p>
                  </div>
                )
              : (
                  <>
                    <TextField
                      className="w-[300px] max-w-full"
                      label={words.refundAmount}
                      hint={words.refundAmountHint(formatKes(payment.unallocatedCents))}
                      inputMode="numeric"
                      autoComplete="off"
                      value={refundAmount(shown, payment.unallocatedCents)}
                      problem={problems.amount}
                      onChange={event => change({ amount: event.target.value })}
                    />
                    <TextField label={words.why} autoComplete="off" maxLength={REASON_MAX} value={shown.reason} problem={problems.reason} onChange={event => change({ reason: event.target.value })} />
                  </>
                ))}
            {shown.choice === "credit" && (
              <>
                {chargesFailed
                  ? (
                      <Alert variant="problem">
                        <AlertDescription>{words.chargesFailed(failureText(chargesFailed))}</AlertDescription>
                        <Button variant="link" className="self-start" onClick={() => [...invoices, ...bills].forEach(read => read.isError && void read.refetch())}>{en.errors.tryAgain}</Button>
                      </Alert>
                    )
                  : !chargesRead
                      ? <p role="status" className="text-muted-foreground">{words.chargesChecking}</p>
                      : lines.length === 0 && unbilled.length === 0
                        ? <p className="text-secondary-foreground">{words.noCharges}</p>
                        : (
                            <Choose
                              label={words.whichCharge}
                              problem={problems.line}
                              options={[
                                ...lines.map(line => ({ id: line.id, label: words.chargeLine(line.description, formatKes(line.amountCents)) })),
                                ...unbilled.map(charge => ({ id: charge.id, label: words.unbilledLine(charge.description, formatKes(charge.amountCents)) })),
                              ]}
                              chosen={shown.lineId}
                              onChoose={lineId => change({ lineId })}
                            />
                          )}
                <TextField
                  label={words.why}
                  hint={chosenCharge ? words.cancelHint : words.creditHint}
                  autoComplete="off"
                  maxLength={REASON_MAX - (chosenLine ? chosenLine.description.length + 2 : 0)}
                  value={shown.reason}
                  problem={problems.reason}
                  onChange={event => change({ reason: event.target.value })}
                />
              </>
            )}
            {shown.choice === "release" && (
              <>
                {held.length > 1 && (
                  <Choose
                    label={words.whichPayout}
                    problem={problems.payout}
                    options={held.map(refund => ({ id: refund.id, label: words.payoutLine(formatKes(refund.amountCents), refund.payoutStartedByName ?? "", printedSince(new Date(refund.payoutStartedAt!), today)) }))}
                    chosen={shown.refundId}
                    onChoose={refundId => change({ refundId })}
                  />
                )}
                <TextField label={words.why} hint={words.releaseHint} autoComplete="off" maxLength={REASON_MAX} value={shown.reason} problem={problems.reason} onChange={event => change({ reason: event.target.value })} />
              </>
            )}
            {shown.choice === "allow_code" && (
              <TextField label={words.why} hint={words.allowCodeHint} autoComplete="off" maxLength={REASON_MAX} value={shown.reason} problem={problems.reason} onChange={event => change({ reason: event.target.value })} />
            )}
          </fieldset>
        )}
        <HowItWorks lines={words.howLines} />
      </Work>
      {(!payment.reversedAt || waiting) && (
        <Foot>
          {state.kind === "no_answer" && (
            <Alert variant="problem">
              <AlertTitle>{en.writes.noAnswerTitle}</AlertTitle>
              <AlertDescription>{en.writes.noAnswer}</AlertDescription>
            </Alert>
          )}
          {state.kind === "refused" && (
            <Alert variant="problem">
              <AlertTitle>{en.writes.notDone}</AlertTitle>
              <AlertDescription>{failureText(state.error)}</AlertDescription>
            </Alert>
          )}
          {!nothingLeft && (
            <Button ref={main} disabled={state.kind === "sending"} onClick={() => void press()}>
              {label}
            </Button>
          )}
          <p className="text-sm text-muted-foreground">{asks ? words.footCashier : words.footMoney}</p>
        </Foot>
      )}
    </section>
  );
}

/** Where a refund out of the payment stands, in the words the payment shows. */
function refundState(refund: PaymentRecord["refunds"][number]): keyof typeof words.refundStates {
  if (refund.reversedAt)
    return "undone";
  if (refund.paidAt)
    return "paid";
  return refund.status;
}

/** One of a few, pressed like a button: a bill or a charge. */
function Choose({ label, problem, options, chosen, onChoose }: {
  label: string;
  problem: string | undefined;
  options: readonly { id: string; label: string }[];
  chosen: string | null;
  onChoose: (id: string) => void;
}) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className="flex flex-col gap-2">
      <p id={id} className="font-semibold">{label}</p>
      <div className="flex flex-wrap gap-2">
        {options.map(option => (
          <Pressed key={option.id} pressed={chosen === option.id} describedBy={problem ? `${id}-problem` : undefined} onClick={() => onChoose(option.id)}>
            {option.label}
          </Pressed>
        ))}
      </div>
      {problem && <p id={`${id}-problem`} data-problem className="text-sm font-semibold text-problem-foreground">{problem}</p>}
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="font-semibold">{children}</dd>
    </div>
  );
}
