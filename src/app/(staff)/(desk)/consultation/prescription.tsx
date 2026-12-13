"use client";

import { useId, useState } from "react";

import type { CancelTarget } from "@/lib/cancel-order";
import type { Drug, Frequency, MedicineDraft, MedicineField, MedicineProblems, Order } from "@/lib/consultation";

import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import { useDebounced } from "@/hooks/use-debounced";
import { useDrugs } from "@/hooks/use-consultation";
import { failureText } from "@/lib/api/refusal";
import { cancellablePrescription } from "@/lib/cancel-order";
import { doseLabel, drugName, LIMITS, searchedNow } from "@/lib/consultation";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

const words = en.consultation;

const FREQUENCIES = ["od", "bd", "tds", "qid", "nocte", "prn", "stat"] as const satisfies readonly Frequency[];

/** A new line for a medicine found, with nothing yet typed. */
function newLine(drug: Drug): MedicineDraft {
  return { line: `${drug.code}-${Date.now()}`, drug, doseAmount: "", frequency: null, days: "", quantity: "", instructions: "", allergyOverride: null };
}

/**
 * The prescription being written: medicines found by name (`GET /drugs?q=`),
 * each with its dose, how often and for how many days, and what to tell the
 * patient. Nothing is sent until the main button; the pharmacy works out how
 * many to give, except for a medicine taken when needed.
 */
export function Prescription({ lines, onChange, problems, needsReason, held, allergies, written, cancelLocked, onCancel }: {
  lines: MedicineDraft[];
  onChange: (update: (known: MedicineDraft[]) => MedicineDraft[]) => void;
  problems: MedicineProblems;
  /** The medicines, by drug code, the API found the patient allergic to: each asks for a reason. */
  needsReason: ReadonlySet<string>;
  held: boolean;
  /** The allergies on record, as the header says them, for the line on what was checked. */
  allergies: string;
  /** What was already prescribed on this visit. */
  written: Order[];
  /** Whether a cancel cannot be opened now: a write waits for its answer. */
  cancelLocked: boolean;
  onCancel: (target: CancelTarget) => void;
}) {
  const searchId = useId();
  const [find, setFind] = useState("");
  const typed = useDebounced(find, 300);
  const drugs = useDrugs(typed);
  const current = searchedNow(find, typed);
  const shown = current ? drugs.data ?? [] : [];

  function change(line: string, update: Partial<MedicineDraft>) {
    onChange(known => known.map(medicine => (medicine.line === line ? { ...medicine, ...update } : medicine)));
  }

  return (
    <section aria-labelledby={searchId} className="flex flex-col gap-2.5 border-t border-secondary pt-5">
      <h2 id={searchId} className="text-lg font-semibold">{words.prescription}</h2>
      {written.map(order => (
        <div key={order.id} className="flex items-start justify-between gap-3 rounded-lg border border-border bg-muted px-3.5 py-2.5">
          <div className="flex flex-col gap-1">
            <span>
              <span className="font-semibold">{order.prescription ? words.prescriptionNumber(order.prescription.number) : words.prescribed}</span>
              {order.prescription?.voided && <span className="text-secondary-foreground">{` ${words.cancelling.cancelled}`}</span>}
            </span>
            {order.items.map(item => <span key={item.id} className="text-secondary-foreground">{item.name}</span>)}
          </div>
          {order.prescription && cancellablePrescription(order) && (
            <Button
              variant="quiet"
              aria-label={words.cancelling.prescriptionWho(order.prescription.number)}
              disabled={cancelLocked}
              onClick={() => order.prescription && onCancel({ kind: "prescription", orderId: order.id, number: order.prescription.number })}
            >
              {words.cancelling.prescription}
            </Button>
          )}
        </div>
      ))}
      <fieldset disabled={held} className="flex min-w-0 flex-col gap-2.5">
        <TextField
          label={words.findMedicine}
          labelClassName="sr-only"
          type="search"
          autoComplete="off"
          placeholder={words.findMedicineHint}
          value={find}
          onChange={event => setFind(event.target.value)}
          inputClassName="h-[52px]"
        />
        {drugs.isError && <p role="alert" className="text-sm font-semibold text-problem-foreground">{words.searchFailed(failureText(drugs.error))}</p>}
        {current && drugs.data && shown.length === 0 && <p className="text-secondary-foreground">{words.noMedicine}</p>}
        {shown.length > 0 && (
          <ul aria-label={words.medicinesFound} className="flex max-h-[360px] flex-col gap-1 overflow-y-auto">
            {shown.map(drug => (
              <li key={drug.code}>
                <button
                  type="button"
                  onClick={() => {
                    onChange(known => [...known, newLine(drug)]);
                    setFind("");
                  }}
                  className="flex min-h-11 w-full items-center rounded-lg border border-border px-3.5 text-left hover:bg-muted"
                >
                  {drugName(drug)}
                </button>
              </li>
            ))}
          </ul>
        )}
        {lines.map(line => (
          <Medicine key={line.line} line={line} needsReason={needsReason.has(line.drug.code)} problems={problems[line.line] ?? {}} onChange={update => change(line.line, update)} onRemove={() => onChange(known => known.filter(medicine => medicine.line !== line.line))} />
        ))}
      </fieldset>
      {lines.length > 0 && <p className="text-sm text-muted-foreground">{words.allergyCheck(allergies)}</p>}
    </section>
  );
}

function Medicine({ line, needsReason, problems, onChange, onRemove }: {
  line: MedicineDraft;
  needsReason: boolean;
  problems: Partial<Record<MedicineField, string>>;
  onChange: (update: Partial<MedicineDraft>) => void;
  onRemove: () => void;
}) {
  const frequencyId = useId();
  const name = drugName(line.drug);
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <span className="font-bold">{name}</span>
        <Button variant="link" aria-label={words.removeWho(name)} onClick={onRemove}>{words.remove}</Button>
      </div>
      <div className="grid grid-cols-1 items-start gap-3.5 md:grid-cols-3">
        {/* No length limit on the dose, the days or how many: a number cut short is another number, and a valid one. */}
        <TextField
          label={doseLabel(line.drug.doseUnit)}
          inputMode="decimal"
          autoComplete="off"
          value={line.doseAmount}
          onChange={event => onChange({ doseAmount: event.target.value })}
          problem={problems.doseAmount}
          inputClassName="text-lg font-semibold"
        />
        <div className="flex min-w-0 flex-col gap-1.5">
          <label htmlFor={frequencyId} className="font-semibold">{words.howOften}</label>
          <select
            id={frequencyId}
            value={line.frequency ?? ""}
            onChange={event => onChange({ frequency: (event.target.value || null) as Frequency | null })}
            aria-invalid={problems.frequency ? true : undefined}
            aria-describedby={problems.frequency ? `${frequencyId}-problem` : undefined}
            className={cn("h-12 min-w-0 rounded-lg border border-input bg-card px-3 text-base text-foreground", problems.frequency && "border-2 border-problem-foreground")}
          >
            <option value="">{words.chooseFrequency}</option>
            {FREQUENCIES.map(frequency => <option key={frequency} value={frequency}>{words.frequencies[frequency]}</option>)}
          </select>
          {problems.frequency && <p id={`${frequencyId}-problem`} data-problem className="text-sm font-semibold text-problem-foreground">{problems.frequency}</p>}
        </div>
        {line.frequency === "prn"
          ? <TextField label={words.howManyInAll} hint={words.howManyInAllHint} inputMode="decimal" autoComplete="off" value={line.quantity} onChange={event => onChange({ quantity: event.target.value })} problem={problems.quantity} inputClassName="text-lg font-semibold" />
          : line.frequency !== "stat" && <TextField label={words.forDays} inputMode="numeric" autoComplete="off" value={line.days} onChange={event => onChange({ days: event.target.value })} problem={problems.days} inputClassName="text-lg font-semibold" />}
      </div>
      <TextField label={words.tellPatient} hint={words.tellPatientHint} autoComplete="off" maxLength={LIMITS.instructions} value={line.instructions} onChange={event => onChange({ instructions: event.target.value })} />
      {(line.allergyOverride !== null || needsReason) && (
        <TextField label={words.allergyReason} hint={words.allergyReasonHint} autoComplete="off" maxLength={LIMITS.reason} value={line.allergyOverride ?? ""} onChange={event => onChange({ allergyOverride: event.target.value })} problem={problems.allergyOverride} />
      )}
    </div>
  );
}
