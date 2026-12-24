"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import { TextField } from "@/components/text-field";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Part, Row } from "@/components/work-list";
import { useBusinessDate } from "@/hooks/use-business-date";
import { leftOpenKey, leftShiftKey, useLeftOpenShifts, useShift } from "@/hooks/use-cashier";
import { sentBody, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { ApiError, failureText, unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, putAnswer, waitingIn } from "@/lib/api/repeat-safe";
import type { Shift } from "@/lib/cashier";
import { printedSince } from "@/lib/dates";
import { centsFromShillings, formatKes } from "@/lib/money";
import { en } from "@/strings/en";

const words = en.money.leftOpen;
const figures = en.cashier.shift;

const cashierOf = (shift: Shift) => shift.cashierName ?? words.aCashier;

/**
 * The shifts left open by a cashier who has left (gap 56), oldest first, on
 * the Money desk's left: shown only when there is one, as most days there is
 * none.
 */
export function LeftShifts({ chosenId, onChoose }: { chosenId: string | null; onChoose: (id: string) => void }) {
  const today = useBusinessDate();
  const shifts = useLeftOpenShifts();
  if (shifts.isError) {
    return (
      <Alert variant="problem">
        <AlertDescription>{words.readFailed(failureText(shifts.error))}</AlertDescription>
        <Button variant="link" className="self-start" onClick={() => void shifts.refetch()}>{en.errors.tryAgain}</Button>
      </Alert>
    );
  }
  if (!shifts.data || shifts.data.length === 0)
    return null;
  return (
    <section aria-label={words.title} className="flex shrink-0 flex-col gap-3 rounded-xl border border-border bg-card p-5">
      <Part title={words.title} count={shifts.data.length}>
        {shifts.data.map(shift => (
          <Row
            key={shift.id}
            chosen={shift.id === chosenId}
            name={words.whose(cashierOf(shift))}
            line={words.line(printedSince(new Date(shift.openedAt), today), formatKes(shift.expectedCashCents))}
            action={words.count}
            actionLabel={words.countLabel(cashierOf(shift))}
            onChoose={() => onChoose(shift.id)}
          />
        ))}
      </Part>
    </section>
  );
}

interface Closing {
  declaredCashCents: number;
}

/**
 * A shift left open, chosen on the left: its takings, and closing it with the
 * drawer counted, by finance or the administrator, who is recorded as closing
 * it. Repeat-safe, one action per shift: with no answer, the count is held as
 * sent and the button sends it again, under the same key. Once closed, the
 * shift as the API answered says how the drawer came out.
 */
export function LeftShift({ id }: { id: string }) {
  const headingId = useId();
  // The row's button goes once it is chosen, so the keyboard comes to whose shift this is.
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => head.current?.focus(), []);
  const today = useBusinessDate();
  const queryClient = useQueryClient();
  const shift = useShift(id);
  const action = `close-left-shift:${id}`;
  const close = useRepeatSafe<Closing, Shift>(action, async ({ key, body }, signal) => {
    let closed: Shift;
    try {
      closed = await unwrap(api.POST("/cashier-shifts/{id}/close", { params: { path: { id } }, body, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
    }
    catch (error) {
      // Refused, most often as closed elsewhere or its cashier back: both are read again to show where it stands.
      // With no answer, nothing is read again: the count stays held for Try again.
      if (error instanceof ApiError && error.refusal.kind === "refused") {
        void queryClient.invalidateQueries({ queryKey: leftOpenKey });
        void queryClient.invalidateQueries({ queryKey: leftShiftKey(id) });
      }
      throw error;
    }
    await putAnswer<Shift>(queryClient, key, leftShiftKey(id), closed);
    void queryClient.invalidateQueries({ queryKey: leftOpenKey });
    return closed;
  });
  const { state } = close;
  const waiting = waitingIn(state);
  const [typed, setTyped] = useState(() => {
    const sent = sentBody<Closing>(action);
    return sent ? String(sent.declaredCashCents / 100) : "";
  });
  const [problem, setProblem] = useState<string | null>(null);

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (waiting) {
      void close.press(waiting.body);
      return;
    }
    const cents = centsFromShillings(typed);
    if (cents === null) {
      setProblem(figures.countedProblem);
      return;
    }
    setProblem(null);
    void close.press({ declaredCashCents: cents });
  }

  const data = shift.data;
  return (
    <section aria-labelledby={headingId} className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto rounded-xl border border-border bg-card px-6 py-5">
      <h1 ref={head} id={headingId} tabIndex={-1} className="text-name font-bold">{data ? words.whose(cashierOf(data)) : words.panel}</h1>
      {data === undefined && !shift.isError && <p role="status" className="text-muted-foreground">{words.checking}</p>}
      {shift.isError && (
        <Alert variant="problem">
          <AlertDescription>{words.shiftReadFailed(failureText(shift.error))}</AlertDescription>
          <Button variant="link" className="self-start" onClick={() => void shift.refetch()}>{en.errors.tryAgain}</Button>
        </Alert>
      )}
      {/* A close waiting for its answer keeps its form and Try again, whatever a read says meanwhile. */}
      {data && (data.closedAt !== null && waiting === null
        ? <Closed shift={data} today={today} />
        : (
            <>
              <p className="max-w-[620px] text-secondary-foreground">{words.help(cashierOf(data))}</p>
              <dl className="grid max-w-[620px] grid-cols-2 gap-x-4 gap-y-2.5">
                {[
                  { label: figures.opened, value: figures.openedAt(printedSince(new Date(data.openedAt), today), formatKes(data.openingFloatCents)) },
                  { label: figures.payments, value: String(data.paymentCount) },
                  { label: figures.cashTaken, value: formatKes(data.cashCents) },
                  ...(data.cashRefundsCents > 0 ? [{ label: figures.cashRefunded, value: formatKes(data.cashRefundsCents) }] : []),
                  { label: figures.inDrawer, value: formatKes(data.expectedCashCents) },
                ].map(figure => (
                  <div key={figure.label}>
                    <dt className="text-sm text-muted-foreground">{figure.label}</dt>
                    <dd className="font-semibold">{figure.value}</dd>
                  </div>
                ))}
              </dl>
              <form onSubmit={submit} noValidate className="flex max-w-[620px] flex-col gap-3 border-t border-secondary pt-4">
                <TextField
                  label={figures.counted}
                  hint={figures.countedHint}
                  inputMode="numeric"
                  autoComplete="off"
                  value={waiting ? String(waiting.body.declaredCashCents / 100) : typed}
                  disabled={waiting !== null}
                  onChange={event => setTyped(event.target.value)}
                  problem={problem ?? undefined}
                />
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
                <Button type="submit" disabled={state.kind === "sending"} className="self-start">
                  {state.kind === "sending" ? figures.closing : state.kind === "no_answer" ? words.tryAgainClose : words.closeNow}
                </Button>
              </form>
            </>
          ))}
    </section>
  );
}

/** A shift closed: the cash counted against what was expected, as the API worked them out, and who closed it when. */
function Closed({ shift, today }: { shift: Shift; today: string }) {
  const variance = shift.varianceCents ?? 0;
  return (
    <Alert variant="done" className="max-w-[620px]">
      <AlertTitle>{words.closed}</AlertTitle>
      <AlertDescription>
        {figures.closedCounts(formatKes(shift.declaredCashCents ?? 0), formatKes(shift.expectedCashCents))}
        {" "}
        {variance === 0 ? figures.right : variance < 0 ? figures.short(formatKes(-variance)) : figures.over(formatKes(variance))}
        {" "}
        {words.closedBy(shift.closedByName ?? words.someone, printedSince(new Date(shift.closedAt!), today))}
      </AlertDescription>
    </Alert>
  );
}
