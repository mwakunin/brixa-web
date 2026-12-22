"use client";

import { useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { ItemRow, ItemsLoaded, Sheet, SheetProblem } from "@/lib/load-sheets";

import { Foot, HowItWorks, showFirstProblem, Work } from "@/components/desk-panel";
import { TextField } from "@/components/text-field";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { useBusinessDate } from "@/hooks/use-business-date";
import { LOAD_ITEMS, type LoadItems, useItemsCheck, useLoadItems } from "@/hooks/use-load-sheets";
import { sentBody } from "@/hooks/use-repeat-safe";
import { waitingIn } from "@/lib/api/repeat-safe";
import { startDay } from "@/lib/load-sheets";
import { formatKes } from "@/lib/money";
import { grouped } from "@/lib/stores";
import { en } from "@/strings/en";

import { CheckSaid, Counts, DoneTitle, Facts, ItemCell, Problems, ReadyBadge, RowsTable, SheetField, SheetPanel } from "./sheet-parts";

const all = en.loadSheets;
const words = all.items;

/**
 * Loads the item list with its prices: the sheet chosen and checked, the day
 * its prices start, then loaded whole. `onNext` goes to the opening stock,
 * while that can still be loaded.
 */
export function ItemList({ onNext }: { onNext: (() => void) | null }) {
  const today = useBusinessDate();
  const work = useRef<HTMLDivElement>(null);
  const load = useLoadItems();
  const { state } = load;
  const waiting = waitingIn(state);
  const [chosen, setChosen] = useState<Sheet | null>(() => sentBody<LoadItems>(LOAD_ITEMS)?.sheet ?? null);
  const [typedDay, setTypedDay] = useState(() => sentBody<LoadItems>(LOAD_ITEMS)?.effectiveFrom ?? "");
  const [fileProblem, setFileProblem] = useState<SheetProblem | null>(null);
  const [dayProblem, setDayProblem] = useState(false);
  // What was loaded is said until another sheet is to be loaded.
  const [another, setAnother] = useState(false);
  const day = startDay(typedDay, today);
  const loaded = state.kind === "done" && !another ? state.result : null;
  // As sent while it waits: nothing is checked then, as it may be loaded already.
  const check = useItemsCheck(waiting || loaded ? null : chosen, day);
  const rows = waiting || !chosen ? null : check.data?.rows ?? null;
  const wrong = rows?.filter(row => row.problems.length > 0).length ?? 0;
  const priced = rows?.filter(row => row.requestedPriceCents !== null).length ?? 0;
  const count = (action: ItemRow["action"]) => rows?.filter(row => row.action === action).length ?? 0;

  if (loaded)
    return <Loaded loaded={loaded} onNext={onNext} onAnother={() => { setAnother(true); setChosen(null); }} />;

  async function press() {
    if (waiting) {
      await load.press(waiting.body);
      return;
    }
    // Prices are asked for from a day: chosen, never taken to be today, as they cannot be approved once it has passed.
    const problems = { file: chosen ? fileProblem : fileProblem ?? "none", day: day === null && (priced > 0 || typedDay !== "") };
    if (!chosen || problems.file || problems.day || !rows || wrong > 0) {
      flushSync(() => {
        setFileProblem(problems.file);
        setDayProblem(problems.day);
      });
      showFirstProblem(work.current);
      return;
    }
    setAnother(false);
    await load.press({ sheet: chosen, effectiveFrom: day });
  }

  return (
    <SheetPanel title={words.title} where={words.where}>
      <Work workRef={work}>
        <SheetField
          kind="items"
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
        <TextField
          className="max-w-[460px]"
          label={words.starts}
          hint={words.startsHint}
          problem={dayProblem ? words.startsProblem : undefined}
          type="date"
          min={today}
          value={typedDay}
          disabled={waiting !== null}
          onChange={(event) => {
            setTypedDay(event.target.value);
            setDayProblem(false);
          }}
        />
        <CheckSaid check={check} sheet={waiting ? null : chosen} />
        {rows && (
          <>
            <Counts
              counts={[
                [rows.length - wrong, all.ready],
                [wrong, all.wrong],
                [count("create"), words.isNew],
                [count("add_stock_item"), words.stocked],
                [count("unchanged"), words.unchanged],
                [priced, words.prices],
              ]}
            />
            <RowsTable
              key={chosen?.id}
              rows={rows}
              columns={[{ title: words.columns.row }, { title: words.columns.item }, { title: words.columns.price, right: true }, { title: words.columns.check }]}
              cells={row => [
                row.row,
                <ItemCell key="item" name={row.name || null} code={row.code} />,
                row.problems.length > 0 ? null : row.requestedPriceCents === null ? words.noPrice : formatKes(row.requestedPriceCents),
                <Checked key="check" row={row} />,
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
            {state.kind === "sending" ? all.sending : state.kind === "no_answer" ? all.tryAgain : rows ? words.press(grouped(rows.length), rows.length === 1) : all.press}
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">{wrong > 0 ? all.footWrong(wrong) : all.foot}</p>
      </Foot>
    </SheetPanel>
  );
}

/** What the check says of a row: what loading does with it, or what to put right, with the drug list's codes when its name suggests some. */
function Checked({ row }: { row: ItemRow }) {
  if (row.problems.length === 0)
    return <ReadyBadge>{row.action && words.actions[row.action]}</ReadyBadge>;
  return (
    <div className="flex flex-col gap-1.5">
      <Problems problems={row.problems} />
      {row.suggestions.length > 0 && (
        <div className="text-sm text-secondary-foreground">
          <p>{words.suggested}</p>
          <ul className="list-disc pl-5">
            {row.suggestions.map(drug => <li key={drug.code}>{words.suggestion(drug)}</li>)}
          </ul>
        </div>
      )}
    </div>
  );
}

function Loaded({ loaded, onNext, onAnother }: { loaded: ItemsLoaded; onNext: (() => void) | null; onAnother: () => void }) {
  return (
    <SheetPanel title={words.title} where={words.where}>
      <Work>
        <DoneTitle>{words.done}</DoneTitle>
        <Facts
          facts={[
            [words.doneCounts.created, grouped(loaded.created)],
            [words.doneCounts.stockItemsAdded, grouped(loaded.stockItemsAdded)],
            [words.doneCounts.unchanged, grouped(loaded.unchanged)],
          ]}
        />
        {loaded.priceChangeId === null
          ? <p>{words.noPrices}</p>
          : (
              <Alert variant="caution">
                <AlertTitle>{words.pricesWait}</AlertTitle>
                <AlertDescription>{words.pricesWaitHelp}</AlertDescription>
              </Alert>
            )}
      </Work>
      <Foot>
        <div className="flex flex-wrap gap-3">
          {onNext && <Button className="flex-[1_1_300px]" onClick={onNext}>{words.next}</Button>}
          <Button variant="second" className="flex-[0_1_300px]" onClick={onAnother}>{words.again}</Button>
        </div>
      </Foot>
    </SheetPanel>
  );
}
