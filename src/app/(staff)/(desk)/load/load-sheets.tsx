"use client";

import { Check } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import type { ItemListed, NoteListed, Store } from "@/lib/stores";

import { useWorking } from "@/components/facility-gate";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LOAD_ITEMS, LOAD_OPENING, LOAD_PATIENTS } from "@/hooks/use-load-sheets";
import { hasAction } from "@/hooks/use-repeat-safe";
import { useDeliveries, usePharmacyStore, useStockItems } from "@/hooks/use-stores";
import { failureText } from "@/lib/api/refusal";
import { printedDate } from "@/lib/dates";
import { mayLoadSheets, openingStands } from "@/lib/load-sheets";
import { grouped } from "@/lib/stores";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

import { ItemList } from "./item-list";
import { OpeningStock } from "./opening-stock";
import { PatientList } from "./patient-list";

const words = en.loadSheets;

/**
 * Loading the sheets the hospital is set up from, by the administrator: once
 * what is set up already is known, so the sheet opened first is the one that
 * comes next. Reached from Stock and from Staff.
 */
export function LoadSheets() {
  const { facility } = useWorking();
  const loads = mayLoadSheets(facility.roles);
  const store = usePharmacyStore();
  const items = useStockItems();
  const notes = useDeliveries(loads ? store.data?.id : undefined);
  const failed = store.error ?? items.error ?? notes.error;

  if (!loads)
    return <Whole><Empty title={words.adminOnly} help={words.adminOnlyHelp} /></Whole>;
  // With no pharmacy store yet, only the opening stock waits for one: the item and patient lists need none.
  if (store.data === null && items.data)
    return <Steps store={null} items={items.data} notes={[]} />;
  if (store.data && items.data && notes.data)
    return <Steps store={store.data} items={items.data} notes={notes.data} />;
  if (failed === null)
    return <Whole><p role="status" className="text-muted-foreground">{words.checking}</p></Whole>;
  return (
    <Whole>
      <Alert variant="problem" className="self-start">
        <AlertDescription>{words.readFailed(failureText(failed))}</AlertDescription>
        <Button
          variant="link"
          className="self-start"
          onClick={() => {
            void store.refetch();
            void items.refetch();
            void notes.refetch();
          }}
        >
          {en.errors.tryAgain}
        </Button>
      </Alert>
    </Whole>
  );
}

function Whole({ children }: { children: React.ReactNode }) {
  return <main className="flex min-h-0 w-full flex-1 px-6 py-4">{children}</main>;
}

function Empty({ title, help }: { title: string; help: string }) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-border bg-card p-6 text-center">
      <h1 className="text-title font-bold">{title}</h1>
      <p className="max-w-[460px] text-secondary-foreground">{help}</p>
      <BackToStock />
    </section>
  );
}

function BackToStock() {
  return <Link href="/stock" className="flex min-h-11 items-center self-start text-link underline underline-offset-2">{words.back}</Link>;
}

type Step = "items" | "opening" | "patients";

/** The three sheets on the left, and the one being loaded on the right. */
function Steps({ store, items, notes }: { store: Store | null; items: ItemListed[]; notes: NoteListed[] }) {
  const stands = store ? openingStands(notes) : null;
  // One left waiting for its answer is shown again for its Try again; else the sheet that comes next.
  const [chosen, setStep] = useState<Step>(() => {
    if (hasAction(LOAD_ITEMS))
      return "items";
    if (hasAction(LOAD_OPENING))
      return "opening";
    if (hasAction(LOAD_PATIENTS))
      return "patients";
    return stands?.kind === "open" && items.length > 0 ? "opening" : "items";
  });
  // The opening stock goes into the pharmacy's store: with none (retired meanwhile), the item list is shown.
  const step = chosen === "opening" && !store ? "items" : chosen;

  return (
    <main className="flex min-h-0 w-full flex-1 gap-5 px-6 py-4">
      <section aria-label={words.title} className="flex min-h-0 w-[300px] shrink-0 flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-card p-5 lg:w-[340px] xl:w-[360px] 2xl:w-[400px]">
        <h2 className="text-lg font-semibold">{words.title}</h2>
        <p className="text-secondary-foreground">{words.intro}</p>
        <ol className="flex flex-col gap-3">
          <StepCard current={step === "items"} title={words.items.step} line={items.length === 0 ? words.items.none : words.items.some(grouped(items.length), items.length === 1)}>
            <Button variant="quiet" className="self-start" onClick={() => setStep("items")}>{words.items.open}</Button>
          </StepCard>
          <StepCard
            current={step === "opening"}
            title={words.opening.step}
            badge={stands?.kind === "loaded"}
            line={stands === null
              ? words.opening.noStore
              : stands.kind === "loaded"
                ? words.opening.loadedLine(printedDate(stands.note.receivedOn), grouped(stands.note.lines), stands.note.lines === 1)
                : stands.kind === "moved" ? words.opening.moved : words.opening.help}
          >
            {stands?.kind === "open" && <Button variant="quiet" className="self-start" onClick={() => setStep("opening")}>{words.opening.open}</Button>}
          </StepCard>
          <StepCard current={step === "patients"} title={words.patients.step} line={words.patients.help}>
            <Button variant="quiet" className="self-start" onClick={() => setStep("patients")}>{words.patients.open}</Button>
          </StepCard>
        </ol>
        {stands !== null && stands.kind !== "moved" && <p className="text-sm text-muted-foreground">{words.opening.once}</p>}
      </section>
      {step === "patients"
        ? <PatientList />
        : step === "opening" && store
          ? <OpeningStock store={store} />
          : <ItemList onNext={stands?.kind === "open" ? () => setStep("opening") : null} />}
    </main>
  );
}

/** One of the sheets: where it stands, and the way to it when another is open. */
function StepCard({ current, title, line, badge = false, children }: { current: boolean; title: string; line: string; badge?: boolean; children: React.ReactNode }) {
  return (
    <li aria-current={current ? "step" : undefined} className={cn("flex flex-col gap-1.5 rounded-lg px-3.5 py-3", current ? "border-2 border-selected bg-selected-tint" : "border border-border")}>
      <span className="flex flex-wrap items-center justify-between gap-1.5">
        <span className={current ? "font-bold" : "font-semibold"}>{title}</span>
        {badge && (
          <Badge kind="desk">
            <Check aria-hidden="true" strokeWidth={2.5} />
            {words.opening.loaded}
          </Badge>
        )}
      </span>
      <span className={cn("text-sm", current ? "text-foreground" : "text-muted-foreground")}>{line}</span>
      {!current && children}
    </li>
  );
}
