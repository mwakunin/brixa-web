"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import type { FoundPayment, PaymentMethod } from "@/lib/payments";

import { TextField } from "@/components/text-field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useBusinessDate } from "@/hooks/use-business-date";
import { paymentSearchKey, usePaymentSearch } from "@/hooks/use-payments";
import { failureText } from "@/lib/api/refusal";
import { printedSince } from "@/lib/dates";
import { formatKes } from "@/lib/money";
import { paymentSearch } from "@/lib/payments";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

const words = en.money;

/** The API's most payments found at once. */
const MOST_FOUND = 20;

/** What is typed to find a payment: kept by the screen, so going back to the search finds it as it was. */
export interface FindTerms {
  typed: string;
  /** The day it was paid, `YYYY-MM-DD`, or empty. */
  on: string;
  /** What was last looked for, null until Find is pressed. */
  search: { q: string; on?: string } | null;
}

export const NO_TERMS: FindTerms = { typed: "", on: "", search: null };

/** How a payment was made, as staff say it: the method, and its M-Pesa code or reference. */
export function howPaid(payment: { method: PaymentMethod; reference: string | null }): string {
  return [words.methods[payment.method], payment.reference].filter(Boolean).join(" ");
}

/**
 * Finding a payment (gap 35): by its receipt number, its M-Pesa code or
 * reference, or the patient's number, each whole; or by the patient's name
 * with the day it was paid. Searched when Find is pressed, as the API
 * audits each search, and the newest 20 found listed, reversed ones too.
 */
export function PaymentFinder({ terms, setTerms, chosenId, onChoose, labelledBy, className }: {
  terms: FindTerms;
  setTerms: React.Dispatch<React.SetStateAction<FindTerms>>;
  chosenId: string | null;
  onChoose: (id: string) => void;
  /** A heading of the screen's that names the search, in place of its own. */
  labelledBy?: string;
  className?: string;
}) {
  const ownId = useId();
  const id = labelledBy ?? ownId;
  const today = useBusinessDate();
  const queryClient = useQueryClient();
  const found = usePaymentSearch(terms.search);
  const [problem, setProblem] = useState<string | undefined>(undefined);

  function find(event: React.FormEvent) {
    event.preventDefault();
    const search = paymentSearch(terms.typed, terms.on);
    setProblem(search ? undefined : words.tooShort);
    if (!search)
      return;
    // The same search again is a look for what has changed since.
    if (JSON.stringify(search) === JSON.stringify(terms.search))
      void queryClient.invalidateQueries({ queryKey: [...paymentSearchKey, search] });
    setTerms(known => ({ ...known, search }));
  }

  const payments = found.data;
  return (
    <section aria-labelledby={id} className={cn("flex min-h-0 flex-col gap-4", className)}>
      {!labelledBy && <h2 id={id} className="text-lg font-semibold">{words.find}</h2>}
      <form role="search" aria-labelledby={id} onSubmit={find} className="flex flex-col gap-3">
        <TextField
          label={words.findLabel}
          autoComplete="off"
          maxLength={100}
          value={terms.typed}
          problem={problem}
          onChange={(event) => {
            setTerms(known => ({ ...known, typed: event.target.value }));
            setProblem(undefined);
          }}
        />
        <div className="flex flex-wrap items-end gap-3">
          <TextField type="date" label={words.paidOn} hint={words.paidOnHint} max={today} value={terms.on} onChange={event => setTerms(known => ({ ...known, on: event.target.value }))} className="flex-[1_1_200px]" />
          <Button type="submit" variant="second" disabled={found.isFetching} className="mb-7 flex-[0_0_auto]">
            {found.isFetching ? words.finding : words.findButton}
          </Button>
        </div>
      </form>
      {found.isError && (
        <Alert variant="problem">
          <AlertDescription>{words.findFailed(failureText(found.error))}</AlertDescription>
        </Alert>
      )}
      {payments && (payments.length === 0
        ? (
            <div role="status" className="flex flex-col gap-1">
              <p className="font-semibold">{words.noneFound}</p>
              <p className="text-secondary-foreground">{words.noneFoundHelp}</p>
            </div>
          )
        : (
            <div className="flex flex-col gap-2">
              <h3 id={`${id}-found`} className="font-semibold">
                {words.found}
                {" "}
                <span className="font-normal text-muted-foreground">{payments.length}</span>
              </h3>
              <ul aria-labelledby={`${id}-found`} className="flex flex-col gap-2">
                {payments.map(payment => (
                  <li key={payment.id}>
                    <Found payment={payment} chosen={payment.id === chosenId} today={today} onChoose={() => onChoose(payment.id)} />
                  </li>
                ))}
              </ul>
              {payments.length >= MOST_FOUND && <p className="text-sm text-secondary-foreground">{words.foundMore}</p>}
            </div>
          ))}
    </section>
  );
}

function Found({ payment, chosen, today, onChoose }: { payment: FoundPayment; chosen: boolean; today: string; onChoose: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={chosen}
      onClick={onChoose}
      className={cn(
        "flex min-h-[60px] w-full items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-left",
        chosen ? "border-selected bg-selected-tint shadow-[inset_0_0_0_1px_var(--selected)]" : "border-border bg-card hover:border-border-strong",
      )}
    >
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm font-semibold text-secondary-foreground">{words.receipt(payment.receiptNumber)}</span>
        <span className={chosen ? "font-bold" : "font-semibold"}>{payment.patient?.name ?? words.noPatient}</span>
        <span className={cn("flex flex-wrap items-center gap-1.5 text-sm", chosen ? "text-foreground" : "text-muted-foreground")}>
          {payment.reversedAt && <Badge kind="desk">{words.reversedBadge}</Badge>}
          {`${howPaid(payment)} · ${printedSince(new Date(payment.receivedAt), today)}`}
        </span>
      </span>
      <span className={cn("whitespace-nowrap", chosen ? "font-bold" : "font-semibold")}>{formatKes(payment.amountCents)}</span>
    </button>
  );
}
