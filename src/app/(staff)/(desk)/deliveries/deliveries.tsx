"use client";

import { useEffect, useRef, useState } from "react";

import type { Received, Store } from "@/lib/stores";

import { Foot, Work } from "@/components/desk-panel";
import { useWorking } from "@/components/facility-gate";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Part, Row } from "@/components/work-list";
import { useBusinessDate } from "@/hooks/use-business-date";
import { useKeptDraft } from "@/hooks/use-kept-draft";
import { sentBody } from "@/hooks/use-repeat-safe";
import { useDeliveries, usePharmacyStore } from "@/hooks/use-stores";
import { failureText } from "@/lib/api/refusal";
import { printedDate, printedDay } from "@/lib/dates";
import { formatKes } from "@/lib/money";
import { emptyDelivery, mayReceive, receivedWarnings, storeSaid } from "@/lib/stores";
import { en } from "@/strings/en";

import { DeliveryForm, RECEIVE, type Receiving } from "./delivery-form";
import { DeliveryNote } from "./delivery-note";

const words = en.deliveries;

/** What the desk has on the right: a new delivery, one just received, or a note opened. */
type Chosen = { kind: "new" } | { kind: "received"; received: Received } | { kind: "note"; id: string } | null;

/**
 * The Deliveries desk: the store's deliveries on the left, newest first, and
 * on the right a new one to receive, or one received to read, and to reverse
 * a line of it typed wrong.
 *
 * The delivery being typed is kept, so opening a note or another desk and
 * coming back loses nothing.
 */
export function DeliveriesDesk() {
  const { facility } = useWorking();
  const today = useBusinessDate();
  const receives = mayReceive(facility.roles);
  const store = usePharmacyStore();
  const notes = useDeliveries(store.data?.id);
  const [chosen, setChosen] = useState<Chosen>(receives ? { kind: "new" } : null);
  // As sent, while it waits for its answer or after it was refused, for the form to show again.
  const { draft, change, clear } = useKeptDraft(RECEIVE, () => sentBody<Receiving>(RECEIVE)?.draft ?? emptyDelivery(today));

  function received(answer: Received) {
    clear(emptyDelivery(today));
    setChosen({ kind: "received", received: answer });
  }

  if (store.data === null) {
    return (
      <main className="flex min-h-0 w-full flex-1 px-6 py-4">
        <Empty title={en.stock.noStore} help={en.stock.noStoreHelp} />
      </main>
    );
  }

  const chosenNote = chosen?.kind === "note" ? chosen.id : chosen?.kind === "received" ? chosen.received.id : null;

  return (
    <main className="flex min-h-0 w-full flex-1 gap-5 px-6 py-4">
      <section aria-label={words.list} className="flex min-h-0 w-[300px] shrink-0 flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-card p-5 lg:w-[340px] xl:w-[360px] 2xl:w-[400px]">
        {receives && (
          <Button variant="quiet" aria-pressed={chosen?.kind === "new"} className="self-start aria-pressed:border-2 aria-pressed:border-selected aria-pressed:bg-selected-tint" onClick={() => setChosen({ kind: "new" })}>
            {words.newDelivery}
          </Button>
        )}
        {notes.data && (
          <Part title={words.lately} count={notes.data.length}>
            {notes.data.map(note => (
              <Row
                key={note.id}
                chosen={note.id === chosenNote}
                name={note.number}
                line={words.noteLine(note.supplier ?? words.opening, printedDay(note.receivedOn, today), note.lines, formatKes(note.totalCostCents))}
                action={words.open}
                actionLabel={words.openNote(note.number)}
                onChoose={() => setChosen({ kind: "note", id: note.id })}
              />
            ))}
          </Part>
        )}
        {(store.isPending || notes.isPending) && !store.error && !notes.error && <p role="status" className="text-muted-foreground">{words.checking}</p>}
        {(store.error ?? notes.error) !== null && (
          <Alert variant="problem">
            <AlertDescription>{words.readFailed(failureText(store.error ?? notes.error))}</AlertDescription>
            <Button
              variant="link"
              className="self-start"
              onClick={() => {
                void store.refetch();
                void notes.refetch();
              }}
            >
              {en.errors.tryAgain}
            </Button>
          </Alert>
        )}
      </section>
      {chosen === null || !store.data
        ? <Empty title={words.nothingChosen} help={words.nothingChosenHelp} />
        : chosen.kind === "new"
          ? <DeliveryForm store={store.data} draft={draft} setDraft={change} onReceived={received} />
          : chosen.kind === "received"
            ? (
                <ReceivedPanel
                  received={chosen.received}
                  store={store.data}
                  receives={receives}
                  onAnother={() => setChosen({ kind: "new" })}
                  onOpen={() => setChosen({ kind: "note", id: chosen.received.id })}
                />
              )
            : <DeliveryNote key={chosen.id} id={chosen.id} receives={receives} />}
    </main>
  );
}

function Empty({ title, help }: { title: string; help: string }) {
  return (
    <section aria-label={words.theDelivery} className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-border bg-card p-6 text-center">
      <h1 className="text-title font-bold">{title}</h1>
      <p className="max-w-[460px] text-secondary-foreground">{help}</p>
    </section>
  );
}

/** A delivery just received: its number, what it warns of, and the way on. */
function ReceivedPanel({ received, store, receives, onAnother, onOpen }: { received: Received; store: Store; receives: boolean; onAnother: () => void; onOpen: () => void }) {
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => head.current?.focus(), []);
  const warned = receivedWarnings(received);
  return (
    <section aria-label={words.theDelivery} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-secondary px-6 py-3.5">
        <h1 ref={head} tabIndex={-1} className="text-name font-bold">{received.number}</h1>
        <span className="text-lg text-secondary-foreground">{words.into(storeSaid(store))}</span>
      </div>
      <Work>
        <Alert variant="done">
          <AlertTitle>{words.received(received.number)}</AlertTitle>
          <AlertDescription>{words.receivedHelp(received.items.length)}</AlertDescription>
        </Alert>
        {warned.length > 0 && (
          <Alert variant="caution">
            <AlertDescription>
              {warned.map(one => <p key={one.line}>{words.warned(one.name, one.batchNumber, printedDate(one.expiresOn))}</p>)}
            </AlertDescription>
          </Alert>
        )}
      </Work>
      <Foot>
        <div className="flex flex-wrap gap-3">
          {receives && <Button className="flex-[1_1_300px]" onClick={onAnother}>{words.another}</Button>}
          <Button variant="second" className="flex-[0_1_260px]" onClick={onOpen}>{words.openReceived}</Button>
        </div>
      </Foot>
    </section>
  );
}
