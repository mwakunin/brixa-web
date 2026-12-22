"use client";

import { useState } from "react";

import type { ControlledDrug } from "@/lib/controlled-drugs";

import { useWorking } from "@/components/facility-gate";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Part, Row } from "@/components/work-list";
import { useControlledDrugs } from "@/hooks/use-controlled-drugs";
import { hasAction } from "@/hooks/use-repeat-safe";
import { useAllStockItems, usePharmacyStore } from "@/hooks/use-stores";
import { failureText } from "@/lib/api/refusal";
import { drugName } from "@/lib/consultation";
import { balanceIn, listedAs, mayAddControlled, quantitySaid, unitOf } from "@/lib/controlled-drugs";
import { en } from "@/strings/en";

import { ADD, AddControlled } from "./add-controlled";
import { DrugRegister } from "./drug-register";

const words = en.controlledDrugs;

/** What the desk has on the right: a drug's register, by its code, or one being added to the list. */
type Chosen = { kind: "drug"; code: string } | { kind: "add" } | null;

/**
 * The Controlled drugs desk: what is controlled here on the left, with what
 * the pharmacy's register says it holds, and on the right the register of
 * the one opened. No register is read until it is opened: it names patients.
 */
export function ControlledDrugsDesk() {
  const { facility } = useWorking();
  const adds = mayAddControlled(facility.roles);
  const store = usePharmacyStore();
  const drugs = useControlledDrugs();
  // For the unit each is counted in: the list still reads without it.
  const items = useAllStockItems();
  // One being added, left waiting for its answer, is shown again for its Try again.
  const [chosen, setChosen] = useState<Chosen>(() => (adds && hasAction(ADD) ? { kind: "add" } : null));

  if (store.data === null) {
    return (
      <main className="flex min-h-0 w-full flex-1 px-6 py-4">
        <Empty title={en.stock.noStore} help={en.stock.noStoreHelp} />
      </main>
    );
  }

  const failed = store.error ?? drugs.error;
  const opened = chosen?.kind === "drug" ? drugs.data?.find(drug => drug.code === chosen.code) : undefined;
  const open = (drug: ControlledDrug) => setChosen({ kind: "drug", code: drug.code });

  return (
    <main className="flex min-h-0 w-full flex-1 gap-5 px-6 py-4">
      <section aria-label={words.list} className="flex min-h-0 w-[300px] shrink-0 flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-card p-5 lg:w-[340px] xl:w-[360px] 2xl:w-[400px]">
        {store.data && drugs.data && (
          <Part title={store.data.name} count={drugs.data.length}>
            {drugs.data.map(drug => (
              <Row
                key={drug.code}
                chosen={drug.code === opened?.code}
                name={drugName(drug)}
                line={[listedAs(drug), quantitySaid(balanceIn(drug, store.data!.id), unitOf(items.data ?? [], drug.code))].join(" · ")}
                action={words.open}
                actionLabel={words.openDrug(drugName(drug))}
                onChoose={() => open(drug)}
              />
            ))}
          </Part>
        )}
        {adds && drugs.data && (
          <Button variant="quiet" aria-pressed={chosen?.kind === "add"} className="self-start aria-pressed:border-2 aria-pressed:border-selected aria-pressed:bg-selected-tint" onClick={() => setChosen({ kind: "add" })}>
            {words.add}
          </Button>
        )}
        {(store.isPending || drugs.isPending) && failed === null && <p role="status" className="text-muted-foreground">{words.checking}</p>}
        {failed !== null && (
          <Alert variant="problem">
            <AlertDescription>{words.readFailed(failureText(failed))}</AlertDescription>
            <Button
              variant="link"
              className="self-start"
              onClick={() => {
                void store.refetch();
                void drugs.refetch();
              }}
            >
              {en.errors.tryAgain}
            </Button>
          </Alert>
        )}
      </section>
      {chosen?.kind === "add"
        ? <AddControlled onAdded={open} />
        : opened && store.data
          ? <DrugRegister key={opened.code} drug={opened} store={store.data} unit={unitOf(items.data ?? [], opened.code)} balancesReading={drugs.isFetching} />
          : <Empty title={words.nothingChosen} help={words.nothingChosenHelp} />}
    </main>
  );
}

function Empty({ title, help }: { title: string; help: string }) {
  return (
    <section aria-label={words.theRegister} className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-border bg-card p-6 text-center">
      <h1 className="text-title font-bold">{title}</h1>
      <p className="max-w-[460px] text-secondary-foreground">{help}</p>
    </section>
  );
}
