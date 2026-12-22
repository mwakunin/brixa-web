"use client";

import { useEffect, useRef, useState } from "react";

import type { StockAdjustment, Take } from "@/lib/counts";
import type { Store } from "@/lib/stores";

import { Foot, Pressed, Work } from "@/components/desk-panel";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { useBusinessDate } from "@/hooks/use-business-date";
import { useAllStockItems, useStartCount } from "@/hooks/use-stores";
import { waitingIn } from "@/lib/api/repeat-safe";
import { countOutcome, differing, itemIdsOf } from "@/lib/counts";
import { printedDate, printedSince } from "@/lib/dates";
import { grouped, unitsCounted } from "@/lib/stores";
import { en } from "@/strings/en";

const words = en.counts.done;

/** A count finished or cancelled: what came of it, and what was counted beside what was expected, the differences first. */
export function CountDone({ take, store, counting, correction, onStarted }: { take: Take; store: Store; counting: boolean; correction: StockAdjustment | undefined; onStarted: (take: Take) => void }) {
  const today = useBusinessDate();
  const head = useRef<HTMLHeadingElement>(null);
  // One retired since may be counted again too.
  const items = useAllStockItems();
  const again = useStartCount(store.id, `again:${take.id}`);
  const outcome = countOutcome(take, correction);
  const different = differing(take.lines);
  const [all, setAll] = useState(false);
  const everything = all || different.length === 0;
  const lines = everything ? take.lines : different;
  const finished = take.status === "submitted";
  const recount = itemIdsOf(different, items.data ?? []);

  useEffect(() => head.current?.focus(), []);

  async function pressAgain() {
    const answer = await again.press(waitingIn(again.state)?.body ?? { stockItemIds: recount });
    if (answer.kind === "done")
      onStarted(answer.result);
  }

  const who = correction?.decidedByName ?? "";
  const why = correction?.rejectionReason ? [en.approvals.rejections[correction.rejectionReason], correction.rejectionNote].filter(Boolean).join(": ") : "";
  const said = {
    counting: null,
    cancelled: [words.cancelled, words.cancelledHelp],
    matched: [words.matched, words.matchedHelp],
    waiting: [words.waiting, words.waitingHelp],
    corrected: [words.corrected, words.correctedHelp(who)],
    rejected: [words.rejected, words.rejectedHelp(who, why)],
    withdrawn: [words.withdrawn, words.withdrawnHelp],
    sent: [words.sent, words.sentHelp],
  }[outcome];

  return (
    <section aria-label={en.counts.theCount} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-secondary px-6 py-3.5">
        <h1 ref={head} tabIndex={-1} className="text-name font-bold">{take.number}</h1>
        <span className="text-lg text-secondary-foreground">{[en.counts.scope[take.scope], en.counts.openedAt(printedSince(new Date(take.openedAt), today))].join(" · ")}</span>
      </div>
      <Work>
        {said && (
          <Alert variant={outcome === "rejected" ? "caution" : "done"}>
            <AlertTitle>{said[0]}</AlertTitle>
            {said[1] !== "" && <AlertDescription>{said[1]}</AlertDescription>}
          </Alert>
        )}
        {different.length > 0 && different.length < take.lines.length && (
          <div role="group" aria-label={en.counts.show} className="flex flex-wrap gap-2">
            <Pressed pressed={!all} onClick={() => setAll(false)}>{words.differences(different.length)}</Pressed>
            <Pressed pressed={all} onClick={() => setAll(true)}>{words.all(take.lines.length)}</Pressed>
          </div>
        )}
        {lines.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse">
              <caption className="sr-only">{everything ? words.all(take.lines.length) : words.differences(different.length)}</caption>
              <thead>
                <tr className="border-b border-border text-sm text-muted-foreground">
                  <th scope="col" className="py-2 pr-3 text-left font-semibold">{en.counts.itemAndBatch}</th>
                  <th scope="col" className="py-2 pr-3 text-right font-semibold">{words.counted}</th>
                  {finished && <th scope="col" className="py-2 pr-3 text-right font-semibold">{words.expected}</th>}
                  {finished && <th scope="col" className="py-2 text-right font-semibold">{words.difference}</th>}
                </tr>
              </thead>
              <tbody>
                {lines.map(line => (
                  <tr key={line.batchId} className="border-b border-secondary align-middle">
                    <td className="py-2.5 pr-3">
                      <span className="font-semibold">{line.name}</span>
                      <span className="block text-sm text-muted-foreground">{en.counts.add.batchLine(en.counts.batch(line.batchNumber), line.expiresOn && printedDate(line.expiresOn))}</span>
                    </td>
                    <td className="py-2.5 pr-3 text-right">{line.counted === null ? en.counts.notCounted : unitsCounted(line.counted, line.baseUnit)}</td>
                    {finished && <td className="py-2.5 pr-3 text-right">{line.expected !== null && unitsCounted(line.expected, line.baseUnit)}</td>}
                    {finished && <td className="py-2.5 text-right font-semibold">{line.difference !== null && differenceWords(line.difference)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Work>
      {counting && outcome === "rejected" && recount.length > 0 && (
        <Foot>
          <WriteProblem state={again.state} />
          <div className="flex flex-wrap gap-3">
            <Button className="flex-[0_1_320px]" disabled={again.state.kind === "sending"} onClick={() => void pressAgain()}>
              {again.state.kind === "sending" ? en.counts.starting : again.state.kind === "no_answer" ? en.counts.tryAgain : words.again}
            </Button>
          </div>
        </Foot>
      )}
    </section>
  );
}

/** How a count differs, in words: "2 fewer". */
function differenceWords(difference: number): string {
  if (difference === 0)
    return words.same;
  return difference > 0 ? words.more(grouped(difference)) : words.fewer(grouped(-difference));
}
