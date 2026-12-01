"use client";

import { useQueryClient } from "@tanstack/react-query";
import type { Ref } from "react";

import { useState } from "react";

import type { paths } from "@/lib/api/schema";
import type { Allergy } from "@/lib/consultation";
import type { AllergyDraft } from "@/lib/triage";

import { TextField } from "@/components/text-field";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { changeConsultation } from "@/hooks/use-consultation";
import { useRepeatSafe } from "@/hooks/use-repeat-safe";
import { allergiesKey } from "@/hooks/use-triage";
import { api } from "@/lib/api/client";
import { failureText, unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, waitingIn } from "@/lib/api/repeat-safe";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

type AllergyBody = NonNullable<paths["/patients/{id}/allergies"]["post"]["requestBody"]>["content"]["application/json"];

const words = en.consultation;
const asked = en.triage;

/** As long as the API takes an allergen and a reaction. */
const LIMITS = { allergen: 100, reaction: 200 };

/**
 * Recording an allergy the doctor finds (`POST /patients/{id}/allergies`),
 * as the nurse does at triage. What is typed is kept by the desk with the
 * patient, so turning to another patient loses nothing. Repeat-safe: with no
 * answer, what was sent is held and the only way on is Try again.
 */
export function AllergyForm({ patientId, encounterId, allergy, onChange, onDone, saveRef, running, first }: {
  patientId: string;
  encounterId: string;
  allergy: AllergyDraft;
  onChange: (update: Partial<AllergyDraft>) => void;
  /** Closes the form, once the allergy is saved or the doctor decides not to record one. */
  onDone: () => void;
  /** The save button, for the main button to take the keyboard to it. */
  saveRef: Ref<HTMLButtonElement>;
  /** Whether the main button is sending the patient on: it checked this form as it started, so nothing changes in it meanwhile. */
  running: boolean;
  /** Why the patient was not sent on: this allergy is to be saved first. */
  first: string | null;
}) {
  const queryClient = useQueryClient();
  const { allergen, category, reaction, severity } = allergy;
  const [problem, setProblem] = useState<string | undefined>();
  const record = useRepeatSafe<AllergyBody, Allergy>(`allergy:${patientId}`, async ({ key, body }, signal) =>
    unwrap(api.POST("/patients/{id}/allergies", { params: { path: { id: patientId } }, body, headers: { [IDEMPOTENCY_HEADER]: key }, signal })) as Promise<Allergy>);
  const { state } = record;
  const waiting = waitingIn(state);

  async function press() {
    const named = allergen.trim();
    if (!waiting && named.length === 0) {
      setProblem(asked.problems.allergen);
      return;
    }
    setProblem(undefined);
    const body: AllergyBody = waiting?.body ?? { category, allergen: named, ...(reaction.trim() ? { reaction: reaction.trim() } : {}), ...(severity ? { severity } : {}) };
    const ended = await record.press(body);
    if (ended.kind !== "done")
      return;
    const allergy = ended.result;
    // A standing "none known" gives way to the allergy found, as the API records it.
    changeConsultation(queryClient, encounterId, known => ({ ...known, allergies: [...known.allergies.filter(standing => standing.category !== "none_known" && standing.id !== allergy.id), allergy] }));
    void queryClient.invalidateQueries({ queryKey: allergiesKey(patientId) });
    onDone();
  }

  return (
    <div className="flex max-w-[900px] flex-col gap-4 rounded-lg border border-border p-4">
      <fieldset disabled={waiting !== null || running} className="flex min-w-0 flex-col gap-4">
        <legend className="pb-1 font-semibold">{words.recordAllergy}</legend>
        <TextField label={asked.allergen} hint={asked.allergenHint} autoComplete="off" maxLength={LIMITS.allergen} value={allergen} onChange={event => onChange({ allergen: event.target.value })} problem={problem} />
        <Choice legend={asked.category} options={(["drug", "food", "environment", "other"] as const).map(value => ({ value, label: asked.categories[value] }))} value={category} onChange={value => onChange({ category: value })} />
        <TextField label={asked.reaction} hint={asked.reactionHint} autoComplete="off" maxLength={LIMITS.reaction} value={reaction} onChange={event => onChange({ reaction: event.target.value })} />
        <Choice legend={asked.severity} options={(["mild", "moderate", "severe"] as const).map(value => ({ value, label: asked.severities[value] }))} value={severity} onChange={value => onChange({ severity: severity === value ? null : value })} />
      </fieldset>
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
      {first && <p role="alert" className="font-semibold text-problem-foreground">{first}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <Button ref={saveRef} variant="quiet" disabled={state.kind === "sending" || running} onClick={() => void press()}>
          {state.kind === "sending" ? words.savingAllergy : state.kind === "no_answer" ? words.tryAgainAllergy : words.saveAllergy}
        </Button>
        {waiting === null && <Button variant="link" disabled={running} onClick={onDone}>{words.cancel}</Button>}
      </div>
    </div>
  );
}

function Choice<Value extends string>({ legend, options, value, onChange }: { legend: string; options: { value: Value; label: string }[]; value: Value | null; onChange: (value: Value) => void }) {
  return (
    <fieldset className="flex min-w-0 flex-col gap-2.5">
      <legend className="pb-2.5 font-semibold">{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map(option => (
          <button
            key={option.value}
            type="button"
            aria-pressed={option.value === value}
            onClick={() => onChange(option.value)}
            className={cn(
              "min-h-12 rounded-lg border px-[18px]",
              option.value === value ? "border-selected bg-selected font-bold text-primary-foreground" : "border-input bg-card font-semibold text-foreground hover:bg-muted",
            )}
          >
            {option.label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}
