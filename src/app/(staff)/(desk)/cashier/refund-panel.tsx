"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import type { Refund, RefundMethod, RefundPayDraft } from "@/lib/payments";

import { Foot, HowItWorks, Pressed, showFirstProblem, Work } from "@/components/desk-panel";
import { TextField } from "@/components/text-field";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useBusinessDate } from "@/hooks/use-business-date";
import { shiftKey } from "@/hooks/use-cashier";
import { refundsKey, toPayKey } from "@/hooks/use-payments";
import { sentBody, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { failureText, unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, waitingIn } from "@/lib/api/repeat-safe";
import { printedSince } from "@/lib/dates";
import { documentFailureText, documentTab, openDocument } from "@/lib/documents";
import { formatKes } from "@/lib/money";
import { NO_REFUND_PAY, REFUND_METHODS, refundPayFor } from "@/lib/payments";
import { en } from "@/strings/en";

const words = en.cashier.refunds;

/** As long a reference as the API takes. */
const REFERENCE_MAX = 40;

/** What is sent: the API's part, and the form as it was, to show again while it waits. */
interface Paying {
  pay: { method: RefundMethod; reference?: string };
  draft: RefundPayDraft;
}

interface Paid {
  documentId: string | null;
  number: string;
  amountCents: number;
}

/**
 * Paying out a refund approved (board 13b): how it is given back, and its
 * slip, printed at once for the patient to sign. Cash comes out of the
 * cashier's drawer and card needs the shift open; M-Pesa, card and bank are
 * paid outside the app, so their reference is typed. Repeat-safe: with no
 * answer, it is held as sent, and the only way on is Try again.
 */
export function RefundPanel({ id, listed, listRead }: {
  id: string;
  /** The refund as the list of those to pay out last said, null while it is read or once it has left it. */
  listed: Refund | null;
  listRead: boolean;
}) {
  const queryClient = useQueryClient();
  const today = useBusinessDate();
  const howId = useId();
  // The refund last seen: it still shows once paid, as the list is read again.
  const [known, setKnown] = useState(listed);
  if (listed && listed !== known)
    setKnown(listed);
  const action = `pay-refund:${id}`;
  const [draft, setDraft] = useState<RefundPayDraft>(() => sentBody<Paying>(action)?.draft ?? NO_REFUND_PAY);
  const [problems, setProblems] = useState<Partial<Record<"method" | "reference", string>>>({});
  const [pointed, setPointed] = useState(0);
  const [printProblem, setPrintProblem] = useState<string | null>(null);
  const main = useRef<HTMLButtonElement>(null);
  const work = useRef<HTMLDivElement>(null);
  // The slip's tab, opened at the press so the browser does not take it for a pop-up.
  const tab = useRef<Window | null>(null);
  const slipWanted = useRef(false);

  const pay = useRepeatSafe<Paying, Paid>(action, async ({ key, body }, signal) => {
    try {
      const paid = await unwrap(api.POST("/refunds/{id}/pay", { params: { path: { id } }, headers: { [IDEMPOTENCY_HEADER]: key }, body: body.pay, signal }));
      return { documentId: paid.documentId, number: paid.number ?? "", amountCents: paid.amountCents };
    }
    finally {
      // Paid, or refused because it was paid or undone meanwhile: the lists say which once read again. Cash leaves the drawer.
      void queryClient.invalidateQueries({ queryKey: toPayKey });
      void queryClient.invalidateQueries({ queryKey: refundsKey });
      void queryClient.invalidateQueries({ queryKey: shiftKey });
      void queryClient.invalidateQueries({ queryKey: ["payments"] });
    }
  });
  const { state } = pay;
  const waiting = waitingIn(state);
  const held = state.kind === "sending" || waiting !== null;
  const shown = waiting?.body.draft ?? draft;
  const paid = state.kind === "done" ? state.result : null;

  // The slip goes to the tab opened at the press; a press that ended any other way leaves the tab nothing to show.
  useEffect(() => {
    if (state.kind === "sending" || !slipWanted.current)
      return;
    slipWanted.current = false;
    const opened = tab.current;
    tab.current = null;
    if (state.kind === "done" && state.result.documentId)
      openDocument(state.result.documentId, opened).catch(error => setPrintProblem(documentFailureText(error)));
    else
      opened?.close();
  }, [state]);
  // A tab still waiting when the refund is left has nothing coming.
  useEffect(() => () => tab.current?.close(), []);

  useEffect(() => {
    if (pointed > 0)
      showFirstProblem(work.current);
  }, [pointed]);

  // The button that pressed may be gone once an answer comes: the main one takes the keyboard's place.
  useEffect(() => {
    if (state.kind === "done" || state.kind === "no_answer")
      main.current?.focus();
  }, [state.kind]);

  const refund = listed ?? (paid || waiting || state.kind === "sending" ? known : null);
  if (!refund) {
    return (
      <section aria-label={words.theRefund} className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-border bg-card p-6 text-center">
        {listRead
          ? (
              <>
                <h1 className="text-title font-bold">{words.gone}</h1>
                <p className="max-w-[420px] text-secondary-foreground">{words.goneHelp}</p>
              </>
            )
          : <h1 role="status" className="text-title font-bold">{words.checking}</h1>}
      </section>
    );
  }

  function change(next: Partial<RefundPayDraft>) {
    setDraft(known => ({ ...known, ...next }));
    setProblems({});
  }

  function press() {
    if (waiting) {
      tab.current = documentTab();
      slipWanted.current = true;
      void pay.press(waiting.body);
      return;
    }
    const result = refundPayFor(draft);
    if (!result.ok) {
      setProblems(result.problems);
      setPointed(count => count + 1);
      return;
    }
    setProblems({});
    setPrintProblem(null);
    tab.current = documentTab();
    slipWanted.current = true;
    void pay.press({ pay: result.pay, draft });
  }

  function printAgain(documentId: string) {
    setPrintProblem(null);
    openDocument(documentId, documentTab()).catch(error => setPrintProblem(documentFailureText(error)));
  }

  const amount = formatKes(refund.amountCents);
  return (
    <section aria-label={words.theRefund} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-secondary px-6 py-3.5">
        <h1 className="text-name font-bold">{words.title(amount)}</h1>
        <span className="text-lg text-secondary-foreground">{[refund.patient?.name ?? en.money.noPatient, refund.patient?.opNumber].filter(Boolean).join(" · ")}</span>
      </div>
      <Work workRef={work}>
        {paid && (
          <Alert variant="done">
            <AlertTitle>{words.paid(formatKes(paid.amountCents), paid.number)}</AlertTitle>
            <AlertDescription>{words.paidHelp}</AlertDescription>
          </Alert>
        )}
        {printProblem && (
          <Alert variant="problem">
            <AlertDescription>{printProblem}</AlertDescription>
          </Alert>
        )}
        <dl className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2">
          <Fact label={words.why}>{refund.reason}</Fact>
          <Fact label={words.fromPayment}>{refund.receiptNumber}</Fact>
          <Fact label={words.askedBy}>{words.at(refund.requestedByName ?? "", printedSince(new Date(refund.requestedAt), today))}</Fact>
          <Fact label={words.approvedByLabel}>{words.at(refund.decidedByName ?? "", printedSince(new Date(refund.decidedAt ?? refund.requestedAt), today))}</Fact>
        </dl>
        {!paid && (
          // Held as sent while its answer is awaited.
          <fieldset disabled={held} className="flex min-w-0 flex-col gap-4 border-t border-secondary pt-5">
            <div role="group" aria-labelledby={howId} className="flex flex-col gap-2">
              <p id={howId} className="text-lg font-semibold">{words.how}</p>
              <div className="flex flex-wrap gap-2">
                {REFUND_METHODS.map(method => (
                  <Pressed key={method} pressed={shown.method === method} describedBy={problems.method ? `${howId}-problem` : undefined} onClick={() => change({ method })}>
                    {words.methods[method]}
                  </Pressed>
                ))}
              </div>
              {problems.method && <p id={`${howId}-problem`} data-problem className="text-sm font-semibold text-problem-foreground">{problems.method}</p>}
            </div>
            {shown.method && shown.method !== "cash" && (
              <TextField
                className="w-[360px] max-w-full"
                label={words.reference[shown.method]}
                hint={words.referenceHint}
                autoComplete="off"
                maxLength={REFERENCE_MAX}
                value={shown.reference}
                problem={problems.reference}
                onChange={event => change({ reference: event.target.value })}
              />
            )}
            <Alert variant="caution">
              <AlertDescription>{words.check}</AlertDescription>
            </Alert>
          </fieldset>
        )}
        <HowItWorks lines={words.howLines} />
      </Work>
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
        {paid
          ? paid.documentId && <Button ref={main} variant="second" onClick={() => printAgain(paid.documentId!)}>{words.printAgain}</Button>
          : (
              <Button ref={main} disabled={state.kind === "sending"} onClick={press}>
                {state.kind === "sending" ? words.paying : state.kind === "no_answer" ? words.tryAgain : words.pay(amount)}
              </Button>
            )}
        <p className="text-sm text-muted-foreground">{words.foot}</p>
      </Foot>
    </section>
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
