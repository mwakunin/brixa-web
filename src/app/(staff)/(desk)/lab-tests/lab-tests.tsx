"use client";

import Link from "next/link";
import { useState } from "react";

import type { TestListed } from "@/lib/lab-tests";
import type { PricedItem } from "@/lib/prices";

import { useWorking } from "@/components/facility-gate";
import { TextField } from "@/components/text-field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Part, Row } from "@/components/work-list";
import { useLabTests, usePriceList } from "@/hooks/use-desk";
import { failureText } from "@/lib/api/refusal";
import { testsListed } from "@/lib/lab-tests";
import { mayLoadSheets } from "@/lib/load-sheets";
import { formatKes } from "@/lib/money";
import { en } from "@/strings/en";

import { SetUpForm } from "./set-up-form";
import { TestPanel } from "./test-panel";

const words = en.labTests;

/** What the desk has on the right: an item being set up, or a test, said to be set up when it just was. */
type Chosen = { kind: "item"; id: string } | { kind: "test"; id: string; justSetUp: boolean } | null;

const priceOf = (item: PricedItem | null) => (item === null || !item.isActive ? null : item.cashPriceCents === null ? words.noPrice : formatKes(item.cashPriceCents));

/**
 * The Lab tests desk, the lab supervisor's and the administrator's (from the
 * Rules board, unsketched): on the left the lab items on the price list that
 * no doctor can order yet, the tests in use, and those not; on the right
 * the one being set up, or the one opened. The API checks every call.
 */
export function LabTestsDesk() {
  const { facility } = useWorking();
  const tests = useLabTests({ afresh: true });
  const prices = usePriceList({ afresh: true });
  const [chosen, setChosen] = useState<Chosen>(null);
  const [find, setFind] = useState("");

  const failed = tests.error ?? prices.error;
  const read = tests.data && prices.data ? { tests: tests.data, items: prices.data } : null;
  const listed = read && testsListed(read.items, read.tests, find);
  const any = read !== null && (read.tests.length > 0 || read.items.some(item => item.category === "lab" && item.isActive));
  const found = listed !== null && listed.toSetUp.length + listed.inUse.length + listed.notInUse.length > 0;

  const openItem = chosen?.kind === "item" ? read?.items.find(item => item.id === chosen.id) : undefined;
  const openTest = chosen?.kind === "test" ? read?.tests.find(test => test.id === chosen.id) : undefined;

  const testRow = ({ test, item }: TestListed) => (
    <Row
      key={test.id}
      chosen={test.id === openTest?.id}
      name={test.name}
      line={[words.specimens[test.specimenType], words.results(test.analytes.filter(result => result.isActive).length), item && !item.isActive ? words.offPriceList : priceOf(item)].filter(Boolean).join(" · ")}
      badges={test.sensitiveCategory && <Badge kind="desk">{en.setup.point.privateBadge(en.staffDesk.member.categories[test.sensitiveCategory])}</Badge>}
      action={words.open}
      actionLabel={words.openOne(test.name)}
      onChoose={() => setChosen({ kind: "test", id: test.id, justSetUp: false })}
    />
  );

  return (
    <main className="flex min-h-0 w-full flex-1 gap-5 px-6 py-4">
      <section aria-label={words.list} className="flex min-h-0 w-[300px] shrink-0 flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-card p-5 lg:w-[340px] xl:w-[360px] 2xl:w-[400px]">
        {any && <TextField label={words.find} hint={words.findHint} type="search" autoComplete="off" value={find} onChange={event => setFind(event.target.value)} />}
        {read && !any && (
          <>
            <p className="font-semibold">{words.noItems}</p>
            <p className="text-secondary-foreground">{mayLoadSheets(facility.roles) ? words.noItemsAdmin : words.noItemsLab}</p>
            {mayLoadSheets(facility.roles) && (
              <Button asChild variant="quiet" className="self-start">
                <Link href="/load">{en.loadSheets.open}</Link>
              </Button>
            )}
          </>
        )}
        {any && !found && <p role="status" className="text-secondary-foreground">{words.noneFound}</p>}
        {listed && listed.toSetUp.length > 0 && (
          <Part title={words.toSetUp} count={listed.toSetUp.length} lead={<p className="text-sm text-secondary-foreground">{words.toSetUpHelp}</p>}>
            {listed.toSetUp.map(item => (
              <Row
                key={item.id}
                chosen={item.id === openItem?.id}
                name={item.name}
                line={[item.code, priceOf(item)].join(" · ")}
                action={words.setUp}
                actionLabel={words.setUpOne(item.name)}
                onChoose={() => setChosen({ kind: "item", id: item.id })}
              />
            ))}
          </Part>
        )}
        {listed && listed.inUse.length > 0 && <Part title={words.inUse} count={listed.inUse.length}>{listed.inUse.map(testRow)}</Part>}
        {listed && listed.notInUse.length > 0 && <Part title={words.notInUse} count={listed.notInUse.length}>{listed.notInUse.map(testRow)}</Part>}
        {!read && failed === null && <p role="status" className="text-muted-foreground">{words.checking}</p>}
        {failed !== null && (
          <Alert variant="problem">
            <AlertDescription>{words.readFailed(failureText(failed))}</AlertDescription>
            <Button
              variant="link"
              className="self-start"
              onClick={() => {
                void tests.refetch();
                void prices.refetch();
              }}
            >
              {en.errors.tryAgain}
            </Button>
          </Alert>
        )}
      </section>
      {openItem
        ? <SetUpForm key={openItem.id} item={openItem} onSetUp={test => setChosen({ kind: "test", id: test.id, justSetUp: true })} />
        : openTest && chosen?.kind === "test"
          ? <TestPanel key={openTest.id} test={openTest} item={read?.items.find(item => item.id === openTest.billableItemId) ?? null} justSetUp={chosen.justSetUp} />
          : (
              <section aria-label={words.nothingChosen} className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-border bg-card p-6 text-center">
                <h1 className="text-title font-bold">{words.nothingChosen}</h1>
                <p className="max-w-[460px] text-secondary-foreground">{words.nothingChosenHelp}</p>
              </section>
            )}
    </main>
  );
}
