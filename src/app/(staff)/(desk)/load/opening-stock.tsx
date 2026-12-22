"use client";

import { TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { OpeningLoaded, OpeningRow, Sheet, SheetProblem } from "@/lib/load-sheets";
import type { Store } from "@/lib/stores";

import { Foot, HowItWorks, showFirstProblem, Work } from "@/components/desk-panel";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { useBusinessDate } from "@/hooks/use-business-date";
import { LOAD_OPENING, type LoadOpening, useLoadOpening, useOpeningCheck } from "@/hooks/use-load-sheets";
import { sentBody } from "@/hooks/use-repeat-safe";
import { useStockItems } from "@/hooks/use-stores";
import { waitingIn } from "@/lib/api/repeat-safe";
import { daysFrom, printedDate } from "@/lib/dates";
import { formatKes } from "@/lib/money";
import { grouped, storeSaid, unitsCounted } from "@/lib/stores";
import { en } from "@/strings/en";

import { CheckSaid, Counts, DoneTitle, Facts, ItemCell, Problems, ReadyBadge, RowsTable, SheetField, SheetPanel } from "./sheet-parts";

const all = en.loadSheets;
const words = all.opening;

/** Loads the store's opening stock: the counted sheet chosen and checked, then loaded whole, once. */
export function OpeningStock({ store }: { store: Store }) {
  const today = useBusinessDate();
  const work = useRef<HTMLDivElement>(null);
  const load = useLoadOpening();
  const { state } = load;
  const waiting = waitingIn(state);
  const [chosen, setChosen] = useState<Sheet | null>(() => sentBody<LoadOpening>(LOAD_OPENING)?.sheet ?? null);
  const [fileProblem, setFileProblem] = useState<SheetProblem | null>(null);
  const loaded = state.kind === "done" ? state.result : null;
  // As sent while it waits: nothing is checked then, as it may be loaded already.
  const check = useOpeningCheck(waiting || loaded ? null : chosen, store.id);
  // For those that are controlled: the sheet still reads without it.
  const items = useStockItems();
  const controlled = new Set(items.data?.filter(item => item.drug?.controlled).map(item => item.code));
  const answer = waiting || !chosen ? null : check.data ?? null;
  const rows = answer?.rows ?? null;
  const wrong = rows?.filter(row => row.problems.length > 0).length ?? 0;
  const warned = (warning: OpeningRow["warnings"][number]) => rows?.filter(row => row.warnings.includes(warning)).length ?? 0;
  const into = storeSaid(store);

  if (loaded)
    return <Loaded loaded={loaded} into={into} />;

  async function press() {
    if (waiting) {
      await load.press(waiting.body);
      return;
    }
    if (!chosen || !rows || wrong > 0) {
      if (!chosen)
        flushSync(() => setFileProblem(fileProblem ?? "none"));
      showFirstProblem(work.current);
      return;
    }
    await load.press({ sheet: chosen, storeId: store.id });
  }

  return (
    <SheetPanel title={words.title} where={words.into(into)}>
      <Work workRef={work}>
        <SheetField
          kind="opening"
          label={words.file}
          hint={words.fileHint}
          sheet={chosen}
          problem={fileProblem}
          disabled={waiting !== null}
          onSheet={(sheet) => {
            setChosen(sheet);
            setFileProblem(null);
          }}
          onProblem={(problem) => {
            setChosen(null);
            setFileProblem(problem);
          }}
        />
        <CheckSaid check={check} sheet={waiting ? null : chosen} />
        {rows && answer && (
          <>
            <Counts
              counts={[
                [rows.length - wrong, all.ready],
                [wrong, all.wrong],
                [warned("expired"), words.expired],
                [warned("expires_soon"), words.expiring],
              ]}
            >
              <span>
                {`${words.value} `}
                <strong>{formatKes(answer.totalCostCents)}</strong>
              </span>
            </Counts>
            <RowsTable
              key={chosen?.id}
              rows={rows}
              columns={[
                { title: words.columns.row },
                { title: words.columns.item },
                { title: words.columns.batch, whole: true },
                { title: words.columns.expires, whole: true },
                { title: words.columns.quantity, right: true },
                { title: words.columns.value, right: true },
                { title: words.columns.check },
              ]}
              cells={row => [
                row.row,
                <ItemCell key="item" name={row.name} code={row.code} />,
                row.batchNumber,
                row.expiresOn && printedDate(row.expiresOn),
                row.quantity !== null && (row.baseUnit ? unitsCounted(row.quantity, row.baseUnit) : grouped(row.quantity)),
                row.totalCostCents !== null && formatKes(row.totalCostCents),
                <Checked key="check" row={row} today={today} controlled={controlled.has(row.code)} />,
              ]}
            />
          </>
        )}
        <HowItWorks lines={words.how} />
      </Work>
      <Foot>
        <WriteProblem state={state} title={all.notLoaded} />
        <div className="flex flex-wrap gap-3">
          <Button className="flex-[1_1_300px]" disabled={state.kind === "sending" || (!waiting && check.isFetching)} onClick={() => void press()}>
            {state.kind === "sending" ? all.sending : state.kind === "no_answer" ? all.tryAgain : rows ? words.press(grouped(rows.length), rows.length === 1, into) : all.press}
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">{wrong > 0 ? all.footWrong(wrong) : all.foot}</p>
      </Foot>
    </SheetPanel>
  );
}

/** What the check says of a row: what to put right, or that it is ready, with what to know of its batch. */
function Checked({ row, today, controlled }: { row: OpeningRow; today: string; controlled: boolean }) {
  if (row.problems.length > 0)
    return <Problems problems={row.problems} />;
  const warning = row.expiresOn === null || row.warnings.length === 0
    ? null
    : row.warnings.includes("expired") ? words.expiredOn(printedDate(row.expiresOn)) : words.expiresIn(daysFrom(today, row.expiresOn));
  return (
    <span className="flex flex-wrap gap-1.5">
      {warning && (
        <Badge kind="range">
          <TriangleAlert aria-hidden="true" strokeWidth={2.5} />
          {warning}
        </Badge>
      )}
      {(controlled || !warning) && <ReadyBadge>{controlled ? words.controlled : undefined}</ReadyBadge>}
    </span>
  );
}

function Loaded({ loaded, into }: { loaded: OpeningLoaded; into: string }) {
  const expired = loaded.warnings.filter(warning => warning.code === "expired").length;
  return (
    <SheetPanel title={words.title} where={words.into(into)}>
      <Work>
        <DoneTitle>{words.done}</DoneTitle>
        <Facts
          facts={[
            [words.doneFacts.number, loaded.number],
            [words.doneFacts.lines, grouped(loaded.lines)],
            [words.doneFacts.value, formatKes(loaded.totalCostCents)],
          ]}
        />
        {expired > 0 && (
          <Alert variant="caution">
            <AlertTitle>{words.doneExpired(expired)}</AlertTitle>
            <AlertDescription>{words.doneExpiredHelp}</AlertDescription>
          </Alert>
        )}
      </Work>
      <Foot>
        <div className="flex flex-wrap gap-3">
          <Button asChild className="flex-[1_1_300px]"><Link href="/stock">{words.stock}</Link></Button>
        </div>
      </Foot>
    </SheetPanel>
  );
}
