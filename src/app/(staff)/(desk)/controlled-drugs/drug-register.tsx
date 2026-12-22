"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { ControlledDrug, DayProblem, Days, Register, RegisterLine } from "@/lib/controlled-drugs";
import type { Store } from "@/lib/stores";

import { Foot, HowItWorks, showFirstProblem, Work } from "@/components/desk-panel";
import { useWorking } from "@/components/facility-gate";
import { TextField } from "@/components/text-field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { useBusinessDate } from "@/hooks/use-business-date";
import { controlledDrugsKey, useRegister } from "@/hooks/use-controlled-drugs";
import { useOnceDone } from "@/hooks/use-repeat-safe";
import { useAllStockItems, useStartCount, useStock } from "@/hooks/use-stores";
import { failureText } from "@/lib/api/refusal";
import { drugName } from "@/lib/consultation";
import { balanceIn, countable, entrySaid, listedAs, movedOn, peopleSaid, personSaid, quantitySaid, rangeChecked } from "@/lib/controlled-drugs";
import { mayCount } from "@/lib/counts";
import { businessDate, clockTime, printedDate, printedDateThisYear } from "@/lib/dates";
import { grouped } from "@/lib/stores";
import { en } from "@/strings/en";

import { RegisterSheet } from "./register-sheet";

const words = en.controlledDrugs;

/**
 * A drug's register in the pharmacy: every entry over the days shown, this
 * month's to begin with, and what is done from here: counting what is in the
 * cupboard, and printing the inspection copy.
 */
export function DrugRegister({ drug, store, unit, balancesReading }: { drug: ControlledDrug; store: Store; unit: string | null; balancesReading: boolean }) {
  const { facility } = useWorking();
  const queryClient = useQueryClient();
  const today = useBusinessDate();
  const head = useRef<HTMLHeadingElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const [typed, setTyped] = useState<Days>(() => ({ from: `${today.slice(0, 8)}01`, to: today }));
  const [shown, setShown] = useState(typed);
  const [problems, setProblems] = useState<Partial<Record<keyof Days, DayProblem>>>({});
  const [printed, setPrinted] = useState<{ register: Register; days: Days; at: Date } | null>(null);
  const [printing, setPrinting] = useState<"reading" | { problem: string } | null>(null);
  const register = useRegister(drug.code, store.id, shown);
  useEffect(() => head.current?.focus(), []);
  // The balances are read with each register: the list may have been open since before something was entered at another desk.
  useEffect(() => void queryClient.invalidateQueries({ queryKey: controlledDrugsKey }), [queryClient, shown]);

  const name = drugName(drug);
  const balance = balanceIn(drug, store.id);

  /** Reads the days shown again, and the balances, so the two agree. A sheet printed before is out of date, and goes. */
  function readAgain() {
    setPrinted(null);
    void queryClient.invalidateQueries({ queryKey: controlledDrugsKey });
    return register.refetch();
  }

  function show(event: React.FormEvent) {
    event.preventDefault();
    const found = rangeChecked(typed, today);
    flushSync(() => setProblems(found));
    if (Object.keys(found).length > 0) {
      showFirstProblem(form.current);
      return;
    }
    if (typed.from === shown.from && typed.to === shown.to) {
      void readAgain();
    }
    else {
      setPrinted(null);
      setShown(typed);
    }
  }

  /** Prints the days shown, read again first: what is printed is the register as it stands. */
  async function print() {
    setPrinting("reading");
    const { data, error } = await readAgain();
    // Closed meanwhile, for another medicine or desk: its sheet is not there to print.
    if (!head.current)
      return;
    if (error || !data) {
      setPrinting({ problem: failureText(error) });
      return;
    }
    flushSync(() => {
      setPrinting(null);
      setPrinted({ register: data, days: shown, at: new Date() });
    });
    window.print();
  }

  function day(which: keyof Days, label: string) {
    const problem = problems[which];
    return (
      <TextField
        className="min-w-[180px] flex-1"
        type="date"
        label={label}
        max={today}
        value={typed[which]}
        problem={problem && words.dayProblems[problem]}
        onChange={(event) => {
          setTyped({ ...typed, [which]: event.target.value });
          setProblems({});
        }}
      />
    );
  }

  return (
    <section aria-label={words.theRegister} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-secondary px-6 py-3.5">
        <h1 ref={head} tabIndex={-1} className="text-name font-bold">{name}</h1>
        <span className="text-lg text-secondary-foreground">{[listedAs(drug), words.balance(quantitySaid(balance, unit))].join(" · ")}</span>
      </div>
      <Work>
        <form ref={form} noValidate onSubmit={show} className="flex flex-wrap items-start gap-4">
          {day("from", words.firstDay)}
          {day("to", words.lastDay)}
          <Button type="submit" variant="quiet" className="min-h-12 lg:mt-[30px]" disabled={register.isFetching}>{words.show}</Button>
        </form>
        {register.isFetching && <p role="status" className="text-muted-foreground">{words.reading}</p>}
        {register.isError && !register.isFetching && (
          <Alert variant="problem">
            <AlertDescription>{words.registerFailed(failureText(register.error))}</AlertDescription>
            <Button variant="link" className="self-start" onClick={() => void readAgain()}>{en.errors.tryAgain}</Button>
          </Alert>
        )}
        {register.data && !register.isFetching && !balancesReading && movedOn(register.data, shown.to, today, balance) && (
          <Alert variant="caution">
            <AlertDescription>{words.movedOn}</AlertDescription>
            <Button variant="link" className="self-start" onClick={() => void readAgain()}>{words.readAgain}</Button>
          </Alert>
        )}
        {register.data && <Entries register={register.data} days={shown} name={name} today={today} />}
        <HowItWorks lines={words.how} />
      </Work>
      <Foot>
        {printing !== null && printing !== "reading" && (
          <Alert variant="problem">
            <AlertDescription>{words.printFailed(printing.problem)}</AlertDescription>
          </Alert>
        )}
        <CountNow drug={drug} store={store} counts={mayCount(facility.roles)}>
          {counting => (
            <Button variant={counting ? "second" : "main"} className="flex-[0_1_260px]" disabled={printing === "reading" || register.isFetching} onClick={() => void print()}>
              {printing === "reading" ? words.preparingPrint : words.print}
            </Button>
          )}
        </CountNow>
        <p className="text-sm text-muted-foreground">{words.mustEqual(quantitySaid(balance, unit))}</p>
      </Foot>
      {printed && <RegisterSheet register={printed.register} days={printed.days} at={printed.at} unit={unit} />}
    </section>
  );
}

/** The foot's buttons: counting every item of the drug on the shelf, for whoever counts, and printing beside it. */
function CountNow({ drug, store, counts, children }: { drug: ControlledDrug; store: Store; counts: boolean; children: (counting: boolean) => React.ReactNode }) {
  const router = useRouter();
  const items = useAllStockItems();
  const stock = useStock(counts ? store.id : undefined);
  const count = useStartCount(store.id, `drug:${drug.code}`);
  const { state } = count;
  useOnceDone(state, () => router.push("/counts"));
  const stockItemIds = countable(items.data ?? [], stock.data ?? [], drug.code);
  const failed = counts ? (items.data ? null : items.error) ?? (stock.data ? null : stock.error) : null;
  const offered = counts && (stockItemIds.length > 0 || state.kind !== "ready");

  return (
    <>
      <WriteProblem state={state} />
      {failed && (
        <Alert variant="problem">
          <AlertDescription>{en.stock.readFailed(failureText(failed))}</AlertDescription>
          <Button
            variant="link"
            className="self-start"
            onClick={() => {
              void items.refetch();
              void stock.refetch();
            }}
          >
            {en.errors.tryAgain}
          </Button>
        </Alert>
      )}
      <div className="flex flex-wrap gap-3">
        {offered && (
          <Button className="flex-[1_1_300px]" disabled={state.kind === "sending"} onClick={() => void count.press({ stockItemIds })}>
            {state.kind === "sending" ? words.counting : state.kind === "no_answer" ? words.tryAgain : words.count(drug.genericName.toLowerCase())}
          </Button>
        )}
        {children(offered)}
      </div>
    </>
  );
}

/** Every entry over the days shown, after the balance brought into them. On a tablet, the patient and prescriber go under what was done. */
function Entries({ register, days, name, today }: { register: Register; days: Days; name: string; today: string }) {
  return (
    <div>
      <table className="w-full border-collapse">
        <caption className="sr-only">{words.entries(name, printedDate(days.from), printedDate(days.to))}</caption>
        <thead>
          <tr className="border-b border-border text-sm text-muted-foreground">
            <th scope="col" className="py-2 pr-3 text-left font-semibold">{words.when}</th>
            <th scope="col" className="py-2 pr-3 text-left font-semibold">{words.what}</th>
            <th scope="col" className="hidden py-2 pr-3 text-left font-semibold xl:table-cell">{words.patientAndPrescriber}</th>
            <th scope="col" className="py-2 pr-3 text-right font-semibold">{words.in}</th>
            <th scope="col" className="py-2 pr-3 text-right font-semibold">{words.out}</th>
            <th scope="col" className="py-2 text-right font-semibold">{words.balanceColumn}</th>
          </tr>
        </thead>
        <tbody>
          <tr className="border-b border-secondary">
            <td className="py-2.5 pr-3">{printedDateThisYear(days.from, today)}</td>
            <td className="py-2.5 pr-3">{words.broughtForward}</td>
            <td className="hidden xl:table-cell" />
            <td />
            <td />
            <td className="py-2.5 text-right">{grouped(register.balanceBefore)}</td>
          </tr>
          {register.lines.map((line, at) => {
            const recorded = new Date(line.at);
            return (
              // The register is only ever added to: an entry keeps its place.
              <tr key={at} className="border-b border-secondary align-top">
                <td className="py-2.5 pr-3">{en.dates.dayAndTime(printedDateThisYear(businessDate(recorded), today), clockTime(recorded))}</td>
                <td className="py-2.5 pr-3 break-words">
                  {entrySaid(line)}
                  <span className="block text-sm text-muted-foreground">{peopleSaid(line)}</span>
                  <span className="block xl:hidden"><ForWhom line={line} /></span>
                </td>
                <td className="hidden py-2.5 pr-3 break-words xl:table-cell"><ForWhom line={line} /></td>
                <td className="py-2.5 pr-3 text-right">{line.quantityIn > 0 && grouped(line.quantityIn)}</td>
                <td className="py-2.5 pr-3 text-right">{line.quantityOut > 0 && grouped(line.quantityOut)}</td>
                <td className="py-2.5 text-right font-semibold">{grouped(line.balance)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {register.lines.length === 0 && <p className="pt-3 text-secondary-foreground">{words.noEntries}</p>}
    </div>
  );
}

/** Whom a dose was for, and who prescribed it. A patient this person may not see is said so, and nothing more. */
function ForWhom({ line }: { line: RegisterLine }) {
  const patient = line.patientHidden ? words.privateRecord : [line.patient?.name, line.patient?.opNumber].filter(Boolean).join(", ");
  return (
    <>
      {patient}
      {line.prescriber && <span className="block text-sm text-muted-foreground">{personSaid(line.prescriber)}</span>}
    </>
  );
}
