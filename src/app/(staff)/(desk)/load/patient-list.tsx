"use client";

import { useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { PatientRow, PatientsLoaded, Sheet, SheetProblem } from "@/lib/load-sheets";

import { Foot, HowItWorks, showFirstProblem, Work } from "@/components/desk-panel";
import { WriteProblem } from "@/components/write-problem";
import { Button } from "@/components/ui/button";
import { LOAD_PATIENTS, type LoadPatients, useLoadPatients, usePatientsCheck } from "@/hooks/use-load-sheets";
import { sentBody } from "@/hooks/use-repeat-safe";
import { waitingIn } from "@/lib/api/repeat-safe";
import { grouped } from "@/lib/stores";
import { en } from "@/strings/en";

import { CheckSaid, Counts, DoneTitle, Facts, Problems, ReadyBadge, RowsTable, SheetField, SheetPanel } from "./sheet-parts";

const all = en.loadSheets;
const words = all.patients;

/**
 * Loads the paper register's patient list (gap 51), once: the sheet chosen
 * and checked, then loaded whole. The check names patients, so it is shown
 * here and kept nowhere else.
 */
export function PatientList() {
  const work = useRef<HTMLDivElement>(null);
  const load = useLoadPatients();
  const { state } = load;
  const waiting = waitingIn(state);
  const [chosen, setChosen] = useState<Sheet | null>(() => sentBody<LoadPatients>(LOAD_PATIENTS)?.sheet ?? null);
  const [fileProblem, setFileProblem] = useState<SheetProblem | null>(null);
  const loaded = state.kind === "done" ? state.result : null;
  // As sent while it waits: nothing is checked then, as it may be loaded already.
  const check = usePatientsCheck(waiting || loaded ? null : chosen);
  const rows = waiting || !chosen ? null : check.data?.rows ?? null;
  const wrong = rows?.filter(row => row.problems.length > 0).length ?? 0;
  const kept = rows?.filter(row => row.opNumber !== null).length ?? 0;
  const same = rows?.filter(row => row.warnings.length > 0).length ?? 0;

  if (loaded)
    return <Loaded loaded={loaded} />;

  async function press() {
    if (waiting) {
      await load.press(waiting.body);
      return;
    }
    const problem = chosen ? fileProblem : fileProblem ?? "none";
    if (!chosen || problem || !rows || wrong > 0) {
      flushSync(() => setFileProblem(problem));
      showFirstProblem(work.current);
      return;
    }
    await load.press({ sheet: chosen });
  }

  return (
    <SheetPanel title={words.title} where={words.where}>
      <Work workRef={work}>
        <SheetField
          kind="patients"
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
        {rows && (
          <>
            <Counts
              counts={[
                [rows.length - wrong, all.ready],
                [wrong, all.wrong],
                [kept, words.kept],
                [rows.length - kept, words.given],
                [same, words.same],
              ]}
            />
            <RowsTable
              key={chosen?.id}
              rows={rows}
              columns={[{ title: words.columns.row }, { title: words.columns.patient }, { title: words.columns.sex }, { title: words.columns.born }, { title: words.columns.phone, whole: true }, { title: words.columns.check }]}
              cells={row => [
                row.row,
                <PatientCell key="patient" row={row} />,
                row.sex && words.sexes[row.sex],
                row.dateOfBirth?.slice(0, 4),
                row.phone,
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

/** A patient as the row would be loaded: their names, and the number kept or that one will be given. */
function PatientCell({ row }: { row: PatientRow }) {
  const name = [row.givenName, row.middleNames, row.familyName].filter(Boolean).join(" ");
  return (
    <>
      {name && <span className="block font-semibold">{name}</span>}
      <span className="block text-sm text-muted-foreground">{row.opNumber ?? words.newNumber}</span>
    </>
  );
}

/** What is wrong with a row; else that it may be someone on another row, which still loads; else that it is ready. */
function Checked({ row }: { row: PatientRow }) {
  if (row.problems.length > 0)
    return <Problems problems={row.problems} />;
  return (
    <div className="flex flex-col items-start gap-1.5">
      <ReadyBadge />
      {row.warnings.map(warning => <span key={warning} className="text-sm text-secondary-foreground">{warning}</span>)}
    </div>
  );
}

function Loaded({ loaded }: { loaded: PatientsLoaded }) {
  return (
    <SheetPanel title={words.title} where={words.where}>
      <Work>
        <DoneTitle>{words.done}</DoneTitle>
        <Facts
          facts={[
            [words.doneFacts.imported, grouped(loaded.imported)],
            [words.doneFacts.numbersKept, grouped(loaded.numbersKept)],
            [words.doneFacts.numbersIssued, grouped(loaded.numbersIssued)],
            [words.doneFacts.nextOpNumber, loaded.nextOpNumber],
          ]}
        />
        <p className="text-secondary-foreground">{words.doneHelp}</p>
      </Work>
    </SheetPanel>
  );
}
