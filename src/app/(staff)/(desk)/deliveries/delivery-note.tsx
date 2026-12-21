"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import type { Note } from "@/lib/stores";

import { Foot, Work } from "@/components/desk-panel";
import { TextField } from "@/components/text-field";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { sentBody, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { alertsKey, deliveriesKey, deliveryKey, stockKey, useAllStockItems, useDelivery } from "@/hooks/use-stores";
import { api } from "@/lib/api/client";
import { failureText, unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, waitingIn } from "@/lib/api/repeat-safe";
import { printedDate } from "@/lib/dates";
import { formatKes } from "@/lib/money";
import { grouped, unitsCounted } from "@/lib/stores";
import { en } from "@/strings/en";

const words = en.deliveries;

type NoteLine = Note["items"][number];

/** A delivery received: who brought and checked it, and each line, a line typed wrong reversed with why. */
export function DeliveryNote({ id, receives }: { id: string; receives: boolean }) {
  const note = useDelivery(id);
  // Each line's base unit, from the items, retired ones too: the note gives the pack size alone.
  const items = useAllStockItems();
  const [reversing, setReversing] = useState<NoteLine | null>(null);

  // Said beside the note read before, too: a line just reversed may not show it yet.
  const failed = note.error && (
    <Alert variant="problem">
      <AlertDescription>{words.noteFailed(failureText(note.error))}</AlertDescription>
      <Button variant="link" className="self-start" onClick={() => void note.refetch()}>{en.errors.tryAgain}</Button>
    </Alert>
  );

  if (!note.data) {
    return (
      <section aria-label={words.theDelivery} className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-border bg-card p-6 text-center">
        {failed ?? <h1 role="status" className="text-title font-bold">{words.noteChecking}</h1>}
      </section>
    );
  }

  const shown = note.data;
  const unitOf = (line: NoteLine) => items.data?.find(item => item.id === line.stockItemId)?.baseUnit;
  const reversible = receives && shown.kind === "delivery";

  return (
    <section aria-label={words.theDelivery} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-secondary px-6 py-3.5">
        <h1 className="text-name font-bold">{shown.number}</h1>
        <span className="text-lg text-secondary-foreground">{[shown.supplier ?? words.opening, printedDate(shown.receivedOn)].join(" · ")}</span>
      </div>
      <Work>
        {failed}
        <dl className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2 xl:grid-cols-3">
          {shown.supplierReference && <Fact label={words.reference}>{shown.supplierReference}</Fact>}
          <Fact label={words.receivedBy}>{shown.receivedByName}</Fact>
          {shown.checkedByName && <Fact label={words.checkedBy}>{shown.checkedByName}</Fact>}
          <Fact label={words.total}>{shown.totalCostCents === 0 ? words.donated : formatKes(shown.totalCostCents)}</Fact>
        </dl>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse">
            <caption className="sr-only">{words.lines}</caption>
            <thead>
              <tr className="border-b border-border text-sm text-muted-foreground">
                <th scope="col" className="py-2 pr-3 text-left font-semibold">{words.item}</th>
                <th scope="col" className="py-2 pr-3 text-left font-semibold">{words.batch}</th>
                <th scope="col" className="py-2 pr-3 text-left font-semibold">{words.expires}</th>
                <th scope="col" className="py-2 pr-3 text-right font-semibold">{words.quantityShort}</th>
                <th scope="col" className="py-2 pr-3 text-right font-semibold">{words.lineCost}</th>
                {reversible && <th scope="col" className="py-2 text-left font-semibold"><span className="sr-only">{words.reverse}</span></th>}
              </tr>
            </thead>
            <tbody>
              {shown.items.map((line) => {
                const unit = unitOf(line);
                return (
                  <tr key={line.batchId} className="border-b border-secondary align-middle">
                    <td className="py-2.5 pr-3">
                      <span className="font-semibold">{line.name}</span>
                      {line.reversal && <span className="block text-sm text-muted-foreground">{words.reversed(line.reversal.reason)}</span>}
                    </td>
                    <td className="py-2.5 pr-3">{line.batchNumber ?? en.stock.noBatch}</td>
                    <td className="py-2.5 pr-3">{line.expiresOn === null ? en.stock.noExpiry : printedDate(line.expiresOn)}</td>
                    <td className="py-2.5 pr-3 text-right">{unit ? unitsCounted(line.quantity, unit) : grouped(line.quantity)}</td>
                    <td className="py-2.5 pr-3 text-right">{formatKes(line.totalCostCents)}</td>
                    {reversible && (
                      <td className="py-1.5">
                        {!line.reversal && reversing?.batchId !== line.batchId && (
                          <Button variant="quiet" aria-label={words.reverseLine(line.line, line.name)} onClick={() => setReversing(line)}>{words.reverse}</Button>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Work>
      {reversing && <ReverseLine key={reversing.batchId} note={shown} line={reversing} onKeep={() => setReversing(null)} />}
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

interface Reversing { reason: string }

/** A line typed wrong taken back off the shelf, with why, to be received again correctly. */
function ReverseLine({ note, line, onKeep }: { note: Note; line: NoteLine; onKeep: () => void }) {
  const queryClient = useQueryClient();
  const action = `reverse-batch:${line.batchId}`;
  const [typed, setTyped] = useState(() => sentBody<Reversing>(action)?.reason ?? "");
  const [problem, setProblem] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const reverse = useRepeatSafe<Reversing, Note>(action, async ({ key, body }, signal) => {
    try {
      return await unwrap(api.POST("/stock-batches/{id}/reverse", { params: { path: { id: line.batchId } }, body, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
    }
    finally {
      void queryClient.invalidateQueries({ queryKey: deliveryKey(note.id) });
      void queryClient.invalidateQueries({ queryKey: deliveriesKey(note.storeId) });
      void queryClient.invalidateQueries({ queryKey: stockKey(note.storeId) });
      void queryClient.invalidateQueries({ queryKey: alertsKey(note.storeId) });
    }
  });
  const { state } = reverse;
  const waiting = waitingIn(state);

  useEffect(() => field.current?.focus(), []);

  function press() {
    if (waiting) {
      void reverse.press(waiting.body);
      return;
    }
    const reason = typed.trim();
    setProblem(reason.length < 3);
    if (reason.length < 3) {
      field.current?.focus();
      return;
    }
    void reverse.press({ reason });
  }

  if (state.kind === "done") {
    return (
      <Foot>
        <Alert variant="done">
          <AlertTitle>{words.reversedDone(line.line)}</AlertTitle>
          <AlertDescription>{words.reversedHelp}</AlertDescription>
        </Alert>
      </Foot>
    );
  }

  return (
    <Foot>
      <h2 className="text-lg font-semibold">{words.reversing(line.line, line.name)}</h2>
      <TextField
        ref={field}
        label={words.reverseWhy}
        hint={words.reverseWhyHint}
        problem={problem ? words.reverseWhyProblem : undefined}
        maxLength={200}
        value={waiting?.body.reason ?? typed}
        disabled={waiting !== null}
        onChange={(event) => {
          setTyped(event.target.value);
          setProblem(false);
        }}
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
      <div className="flex flex-wrap gap-3">
        <Button className="flex-[1_1_280px]" disabled={state.kind === "sending"} onClick={press}>
          {state.kind === "sending" ? words.reverseSending : state.kind === "no_answer" ? words.tryAgain : words.reverseDo}
        </Button>
        {!waiting && <Button variant="second" className="flex-[0_1_200px]" onClick={onKeep}>{words.keep}</Button>}
      </div>
    </Foot>
  );
}
