"use client";

import { Check } from "lucide-react";
import { useState } from "react";

import type { PriceChange, PricedItem, PricesDraft } from "@/lib/prices";

import { useWorking } from "@/components/facility-gate";
import { TextField } from "@/components/text-field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Part, Row } from "@/components/work-list";
import { useBusinessDate } from "@/hooks/use-business-date";
import { usePriceList } from "@/hooks/use-desk";
import { useKeptDraft } from "@/hooks/use-kept-draft";
import { usePriceChanges } from "@/hooks/use-prices";
import { sentBody, useAwaitedAmong } from "@/hooks/use-repeat-safe";
import { failureText } from "@/lib/api/refusal";
import { printedSince } from "@/lib/dates";
import { formatKes } from "@/lib/money";
import { askedAgain, emptyPrices, fromDay, itemsFound, mayKeepPrices, requestsListed, toggled } from "@/lib/prices";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

import { ASK_PRICES, type AskingPrices, PriceForm } from "./price-form";
import { PriceRequest } from "./price-request";

const words = en.prices;

const ASKING = [ASK_PRICES];

/** What the desk has on the right: new prices, or a request opened, as it was read or as its asking answered. */
type Chosen = { kind: "new" } | { kind: "request"; request: PriceChange };

/**
 * The Prices desk (board 22), for finance and the administrator: the
 * requests and the price list on the left, and on the right new prices to
 * ask for, or a request opened. An item chosen from the list goes into the
 * new prices, and chosen again comes out.
 *
 * What is typed is kept, so opening a request, or another desk, and coming
 * back loses nothing.
 */
export function PricesDesk() {
  const { facility } = useWorking();
  const today = useBusinessDate();
  const keeps = mayKeepPrices(facility.roles);
  const items = usePriceList();
  const changes = usePriceChanges(keeps);
  const [chosen, setChosen] = useState<Chosen>({ kind: "new" });
  const [find, setFind] = useState("");
  // As sent, while it waits for its answer or after it was refused, for the form to show again.
  const { draft, change, clear } = useKeptDraft<PricesDraft>(ASK_PRICES, () => sentBody<AskingPrices>(ASK_PRICES)?.draft ?? emptyPrices(today));
  // While the new prices wait for their answer, they are shown as sent: nothing is put into them.
  // Watched as a list does, so their Done is not kept for the form opened again.
  const asking = useAwaitedAmong(ASKING).length > 0;

  if (!keeps) {
    return (
      <main className="flex min-h-0 w-full flex-1 px-6 py-4">
        <Empty title={words.keepersOnly} help={words.keepersOnlyHelp} />
      </main>
    );
  }

  const failed = items.error ?? changes.error;
  const listed = changes.data ? requestsListed(changes.data) : null;
  const opened = chosen.kind === "request" ? (changes.data?.find(one => one.id === chosen.request.id) ?? chosen.request) : null;
  const found = items.data ? itemsFound(items.data, find) : null;
  const inForm = new Set(draft.lines.map(line => line.itemId));
  const open = (request: PriceChange) => setChosen({ kind: "request", request });

  function choose(item: PricedItem) {
    change(known => toggled(known, item.id));
    setChosen({ kind: "new" });
  }

  return (
    <main className="flex min-h-0 w-full flex-1 gap-5 px-6 py-4">
      <section aria-label={words.list} className="flex min-h-0 w-[300px] shrink-0 flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-card p-5 lg:w-[340px] xl:w-[360px] 2xl:w-[400px]">
        <Button variant="quiet" aria-pressed={chosen.kind === "new"} className="self-start aria-pressed:border-2 aria-pressed:border-selected aria-pressed:bg-selected-tint" onClick={() => setChosen({ kind: "new" })}>
          {words.newPrices}
        </Button>
        {listed && <Requests waiting={listed.waiting} decided={listed.decided} openedId={opened?.id ?? null} onOpen={open} />}
        {found && items.data && (
          <>
            <h2 className="pt-2 text-lg font-semibold">
              {words.priceList}
              <span className="font-normal text-muted-foreground">{` ${items.data.filter(item => item.isActive).length}`}</span>
            </h2>
            <TextField label={words.find} hint={words.findHint} type="search" autoComplete="off" value={find} onChange={event => setFind(event.target.value)} />
            {found.total === 0
              ? <p className="text-secondary-foreground">{words.noneFound}</p>
              : (
                  <ul aria-label={words.priceList} className="flex flex-col gap-2">
                    {found.shown.map(item => <ItemRow key={item.id} item={item} chosen={inForm.has(item.id)} held={asking} onChoose={() => choose(item)} />)}
                  </ul>
                )}
            {found.total > found.shown.length && <p className="text-sm text-muted-foreground">{words.more(found.total - found.shown.length)}</p>}
          </>
        )}
        {(!items.data || !listed) && failed === null && <p role="status" className="text-muted-foreground">{words.checking}</p>}
        {failed !== null && (
          <Alert variant="problem">
            <AlertDescription>{words.readFailed(failureText(failed))}</AlertDescription>
            <Button
              variant="link"
              className="self-start"
              onClick={() => {
                void items.refetch();
                void changes.refetch();
              }}
            >
              {en.errors.tryAgain}
            </Button>
          </Alert>
        )}
      </section>
      {opened
        ? (
            <PriceRequest
              key={opened.id}
              request={opened}
              today={today}
              held={asking}
              onAgain={() => {
                change(known => askedAgain(known, opened));
                setChosen({ kind: "new" });
              }}
            />
          )
        : (
            <PriceForm
              draft={draft}
              setDraft={change}
              items={items.data ?? null}
              changes={changes.data ?? null}
              onAsked={(made) => {
                clear(emptyPrices(today));
                open(made);
              }}
              onStartAgain={() => clear(emptyPrices(today))}
            />
          )}
    </main>
  );
}

function Empty({ title, help }: { title: string; help: string }) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-border bg-card p-6 text-center">
      <h1 className="text-title font-bold">{title}</h1>
      <p className="max-w-[460px] text-secondary-foreground">{help}</p>
    </section>
  );
}

/** The requests waiting, oldest first, and the latest decided. */
function Requests({ waiting, decided, openedId, onOpen }: { waiting: PriceChange[]; decided: PriceChange[]; openedId: string | null; onOpen: (request: PriceChange) => void }) {
  const { facility } = useWorking();
  const today = useBusinessDate();
  const row = (request: PriceChange) => {
    const by = request.requestedBy === facility.membershipId ? words.you : (request.requestedByName ?? words.someone);
    const name = words.requestName(request.lines.length, fromDay(request.effectiveFrom, today));
    const when = request.status === "pending"
      ? words.askedBy(by, printedSince(new Date(request.requestedAt), today))
      : words.decidedWhen(printedSince(new Date(request.decidedAt ?? request.requestedAt), today));
    return (
      <Row
        key={request.id}
        chosen={request.id === openedId}
        name={name}
        line={when}
        badges={request.status !== "pending" && (
          <Badge kind={request.status === "rejected" ? "now" : "desk"}>
            {request.status === "approved" && <Check aria-hidden="true" />}
            {words.statuses[request.status]}
          </Badge>
        )}
        action={words.open}
        actionLabel={words.openRequest(name)}
        onChoose={() => onOpen(request)}
      />
    );
  };
  return (
    <>
      <Part title={words.waiting} count={waiting.length}>{waiting.map(row)}</Part>
      {decided.length > 0 && <Part title={words.decided} count={decided.length}>{decided.map(row)}</Part>}
    </>
  );
}

/** An item of the price list, with today's price: pressed, it goes into the new prices, or comes out. */
function ItemRow({ item, chosen, held, onChoose }: { item: PricedItem; chosen: boolean; held: boolean; onChoose: () => void }) {
  return (
    <li>
      <button
        type="button"
        aria-pressed={chosen}
        disabled={held}
        onClick={onChoose}
        className={cn(
          "flex min-h-[60px] w-full items-center justify-between gap-3 rounded-lg px-3.5 py-2.5 text-left disabled:cursor-not-allowed disabled:opacity-60",
          chosen ? "border-2 border-selected bg-selected-tint" : "border border-border hover:bg-muted",
        )}
      >
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className={chosen ? "font-bold" : "font-semibold"}>{item.name}</span>
          <span className={cn("text-sm", chosen ? "text-foreground" : "text-muted-foreground")}>{words.itemLine(words.kinds[item.category], item.code)}</span>
        </span>
        <span className={cn("flex-none", chosen ? "font-bold" : "font-semibold")}>{item.cashPriceCents === null ? words.noPrice : formatKes(item.cashPriceCents)}</span>
      </button>
    </li>
  );
}
