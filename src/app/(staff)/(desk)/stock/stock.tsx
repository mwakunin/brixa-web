"use client";

import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import type { Alerts, StockItem, Store } from "@/lib/stores";

import { Foot, HowItWorks, Work } from "@/components/desk-panel";
import { useWorking } from "@/components/facility-gate";
import { TextField } from "@/components/text-field";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Part, Row } from "@/components/work-list";
import { WriteProblem } from "@/components/write-problem";
import { sentBody, useOnceDone, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { alertsKey, stockKey, usePharmacyStore, useStartCount, useStock, useStockAlerts } from "@/hooks/use-stores";
import { api } from "@/lib/api/client";
import { failureText, unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, waitingIn } from "@/lib/api/repeat-safe";
import { mayCount } from "@/lib/counts";
import { printedDate } from "@/lib/dates";
import { mayLoadSheets } from "@/lib/load-sheets";
import { formatKes } from "@/lib/money";
import { unitName } from "@/lib/pharmacy";
import { grouped, itemsFound, levelTyped, mayReceive, maySetLevels, unitsCounted } from "@/lib/stores";
import { en } from "@/strings/en";

const words = en.stock;

/**
 * The Stock desk: what needs attention in the pharmacy's store on the left,
 * or an item found by name, and the item chosen on the right, with its
 * batches and its reorder level. Nothing here names a patient.
 */
export function StockDesk() {
  const { facility } = useWorking();
  const store = usePharmacyStore();
  const storeId = store.data?.id;
  const stock = useStock(storeId);
  const alerts = useStockAlerts(storeId);
  const [typed, setTyped] = useState("");
  const [chosenId, setChosenId] = useState<string | null>(null);
  const chosen = stock.data?.find(item => item.stockItemId === chosenId) ?? null;

  if (store.data === null) {
    return (
      <main className="flex min-h-0 w-full flex-1 px-6 py-4">
        <Empty title={words.noStore} help={words.noStoreHelp} />
      </main>
    );
  }

  return (
    <main className="flex min-h-0 w-full flex-1 gap-5 px-6 py-4">
      <section aria-label={words.attention} className="flex min-h-0 w-[300px] shrink-0 flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-card p-5 lg:w-[340px] xl:w-[360px] 2xl:w-[400px]">
        <TextField label={words.find} hint={words.findHint} type="search" value={typed} onChange={event => setTyped(event.target.value)} />
        {typed.trim() !== ""
          ? stock.data && (
            <Part title={words.found} count={itemsFound(stock.data, typed).length}>
              {itemsFound(stock.data, typed).map(item => (
                <Row
                  key={item.stockItemId}
                  chosen={item.stockItemId === chosenId}
                  name={item.name}
                  line={[item.code, unitsCounted(item.onHand, item.baseUnit)].join(" · ")}
                  action={words.open}
                  actionLabel={words.openItem(item.name)}
                  onChoose={() => setChosenId(item.stockItemId)}
                />
              ))}
            </Part>
          )
          : alerts.data && <AttentionList alerts={alerts.data} chosenId={chosenId} onChoose={setChosenId} />}
        {(store.isPending || (storeId !== undefined && (stock.isPending || (typed.trim() === "" && alerts.isPending)))) && !store.error && <p role="status" className="text-muted-foreground">{words.checking}</p>}
        {[store.error, stock.error, alerts.error].filter(error => error !== null).slice(0, 1).map(error => (
          <Alert key="failed" variant="problem">
            <AlertDescription>{words.readFailed(failureText(error))}</AlertDescription>
            <Button
              variant="link"
              className="self-start"
              onClick={() => {
                void store.refetch();
                void stock.refetch();
                void alerts.refetch();
              }}
            >
              {en.errors.tryAgain}
            </Button>
          </Alert>
        ))}
        {mayLoadSheets(facility.roles) && (
          <Button asChild variant="quiet" className="self-start">
            <Link href="/load">{en.loadSheets.open}</Link>
          </Button>
        )}
      </section>
      {chosen && store.data
        ? <ItemPanel key={chosen.stockItemId} item={chosen} store={store.data} />
        : chosenId !== null && stock.data
          ? <Empty title={words.nothingChosen} help={words.gone} />
          : <Empty title={words.nothingChosen} help={words.nothingChosenHelp} />}
    </main>
  );
}

function Empty({ title, help }: { title: string; help: string }) {
  return (
    <section aria-label={words.theItem} className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-border bg-card p-6 text-center">
      <h1 className="text-title font-bold">{title}</h1>
      <p className="max-w-[460px] text-secondary-foreground">{help}</p>
    </section>
  );
}

/** What needs attention: expired batches still held, those expiring within 90 days, and items running low. */
function AttentionList({ alerts, chosenId, onChoose }: { alerts: Alerts; chosenId: string | null; onChoose: (id: string) => void }) {
  return (
    <>
      <Part title={words.expired} count={alerts.expired.length}>
        {alerts.expired.map(batch => (
          <Row
            key={batch.batchId}
            chosen={batch.stockItemId === chosenId}
            name={batch.name}
            line={words.batchLine(batch.batchNumber, unitsCounted(batch.onHand, batch.baseUnit))}
            badges={<Badge kind="desk">{words.toWriteOff}</Badge>}
            action={words.open}
            actionLabel={words.openItem(batch.name)}
            onChoose={() => onChoose(batch.stockItemId)}
          />
        ))}
      </Part>
      <Part title={words.expiring} count={alerts.expiring.length}>
        {alerts.expiring.map(batch => (
          <Row
            key={batch.batchId}
            chosen={batch.stockItemId === chosenId}
            name={batch.name}
            line={[words.batchLine(batch.batchNumber, unitsCounted(batch.onHand, batch.baseUnit)), words.daysLeft(batch.daysLeft)].join(" · ")}
            action={words.open}
            actionLabel={words.openItem(batch.name)}
            onChoose={() => onChoose(batch.stockItemId)}
          />
        ))}
      </Part>
      <Part title={words.low} count={alerts.belowReorder.length}>
        {alerts.belowReorder.map(item => (
          <Row
            key={item.stockItemId}
            chosen={item.stockItemId === chosenId}
            name={item.name}
            line={words.lowLine(grouped(item.onHand), grouped(item.reorderLevel))}
            action={words.open}
            actionLabel={words.openItem(item.name)}
            onChoose={() => onChoose(item.stockItemId)}
          />
        ))}
      </Part>
    </>
  );
}

interface LevelBody { level: number }

/** An item: how much is on the shelf, each batch, and the level below which it is reordered. */
function ItemPanel({ item, store }: { item: StockItem; store: Store }) {
  const queryClient = useQueryClient();
  const { facility } = useWorking();
  // The row's button goes once it is chosen, so the keyboard comes to the item.
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => head.current?.focus(), []);
  const action = `reorder-level:${store.id}:${item.stockItemId}`;
  const [typed, setTyped] = useState(() => {
    const sent = sentBody<LevelBody>(action);
    return sent ? String(sent.level) : item.reorderLevel === null ? "" : String(item.reorderLevel);
  });
  const [problem, setProblem] = useState(false);
  const [edited, setEdited] = useState(false);
  const save = useRepeatSafe<LevelBody, unknown>(action, async ({ key, body }, signal) => {
    try {
      return await unwrap(api.PUT("/stores/{id}/reorder-levels", {
        params: { path: { id: store.id } },
        body: { levels: [{ stockItemId: item.stockItemId, level: body.level }] },
        headers: { [IDEMPOTENCY_HEADER]: key },
        signal,
      }));
    }
    finally {
      void queryClient.invalidateQueries({ queryKey: stockKey(store.id) });
      void queryClient.invalidateQueries({ queryKey: alertsKey(store.id) });
    }
  });
  const { state } = save;
  const waiting = waitingIn(state);
  const shown = waiting ? String(waiting.body.level) : typed;
  const setsLevels = maySetLevels(facility.roles);
  const units = unitName(item.baseUnit, 2);

  function pressSave() {
    if (waiting) {
      void save.press(waiting.body);
      return;
    }
    const level = levelTyped(typed);
    setProblem(level === null);
    if (level === null)
      return;
    setEdited(false);
    void save.press({ level });
  }

  return (
    <section aria-label={words.theItem} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-col gap-1.5 border-b border-secondary px-6 py-3.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h1 ref={head} tabIndex={-1} className="text-name font-bold">{item.name}</h1>
          <span className="text-lg text-secondary-foreground">{[item.code, words.onShelf(unitsCounted(item.onHand, item.baseUnit))].join(" · ")}</span>
        </div>
      </div>
      <Work>
        {item.batches.length === 0
          ? <p className="text-secondary-foreground">{words.noneOnShelf}</p>
          : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse">
                  <caption className="sr-only">{words.batches}</caption>
                  <thead>
                    <tr className="border-b border-border text-sm text-muted-foreground">
                      <th scope="col" className="py-2 pr-3 text-left font-semibold">{words.batch}</th>
                      <th scope="col" className="py-2 pr-3 text-left font-semibold">{words.expires}</th>
                      <th scope="col" className="py-2 pr-3 text-right font-semibold">{words.onTheShelf}</th>
                      <th scope="col" className="py-2 text-right font-semibold">{words.value}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {item.batches.map(batch => (
                      <tr key={batch.batchId} className="border-b border-secondary">
                        <td className="py-2.5 pr-3">{batch.batchNumber ?? words.noBatch}</td>
                        <td className="py-2.5 pr-3">
                          <span className="flex flex-wrap items-center gap-2">
                            {batch.expiresOn === null ? words.noExpiry : printedDate(batch.expiresOn)}
                            {batch.expired && <Badge kind="desk">{words.expiredBadge}</Badge>}
                          </span>
                        </td>
                        <td className="py-2.5 pr-3 text-right">{unitsCounted(batch.onHand, item.baseUnit)}</td>
                        <td className="py-2.5 text-right">{formatKes(batch.valueCents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
        {setsLevels
          ? (
              <div className="flex flex-wrap items-start gap-4">
                <TextField
                  className="w-[260px]"
                  label={words.level}
                  hint={words.levelHint(units)}
                  problem={problem ? words.levelProblem : undefined}
                  inputMode="numeric"
                  value={shown}
                  disabled={waiting !== null}
                  onChange={(event) => {
                    setTyped(event.target.value);
                    setProblem(false);
                    setEdited(true);
                  }}
                />
                <div className="flex flex-col gap-2 pt-[30px]">
                  <Button variant="quiet" className="min-h-12" disabled={state.kind === "sending"} onClick={pressSave}>
                    {state.kind === "sending" ? words.savingLevel : state.kind === "no_answer" ? words.tryAgain : words.saveLevel}
                  </Button>
                  {state.kind === "done" && !edited && <p role="status" className="font-semibold">{words.levelSaved}</p>}
                </div>
              </div>
            )
          : (
              <dl>
                <dt className="text-sm text-muted-foreground">{words.level}</dt>
                <dd className="font-semibold">{item.reorderLevel === null || item.reorderLevel === 0 ? words.levelNone : unitsCounted(item.reorderLevel, item.baseUnit)}</dd>
              </dl>
            )}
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
        <HowItWorks lines={words.how} />
      </Work>
      {mayCount(facility.roles) && <ItemFoot item={item} store={store} />}
    </section>
  );
}

/** What is done with the item from here: counting it on the shelf, or receiving more. */
function ItemFoot({ item, store }: { item: StockItem; store: Store }) {
  const router = useRouter();
  const { facility } = useWorking();
  const count = useStartCount(store.id, item.stockItemId);
  const { state } = count;
  useOnceDone(state, () => router.push("/counts"));

  return (
    <Foot>
      <WriteProblem state={state} />
      <div className="flex flex-wrap gap-3">
        <Button className="flex-[0_1_320px]" disabled={state.kind === "sending"} onClick={() => void count.press({ stockItemIds: [item.stockItemId] })}>
          {state.kind === "sending" ? words.counting : state.kind === "no_answer" ? words.tryAgain : words.count}
        </Button>
        {mayReceive(facility.roles) && (
          <Button asChild variant="second" className="flex-[0_1_260px]">
            <Link href="/deliveries">{words.receive}</Link>
          </Button>
        )}
        {item.batches.some(batch => batch.expired) && (
          <Button asChild variant="second" className="flex-[0_1_300px]">
            <Link href="/write-offs">{words.writeOff}</Link>
          </Button>
        )}
      </div>
      <p className="text-sm text-muted-foreground">{words.pricesLine}</p>
    </Foot>
  );
}
