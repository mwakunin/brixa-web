import { keyFacility } from "@/lib/api/repeat-safe";
import { chosenFacilityId } from "@/lib/facility";

/**
 * Forms left unsent when the member of staff went elsewhere (another record
 * or desk opened, or marking two records as one person), by name ("correct:<patient
 * id>"), at the facility this tab works in: shown as they were left when
 * the form opens again. In memory only, like everything the API returned. A
 * form left on purpose (Back), or whose work is done, is dropped.
 */
const kept = new Map<string, unknown>();

const atFacility = (name: string, facility = chosenFacilityId()) => `${facility ?? ""}/${name}`;

export function keptDraft<Draft>(name: string): Draft | null {
  return (kept.get(atFacility(name)) as Draft | undefined) ?? null;
}

export function keepDraft(name: string, draft: unknown): void {
  kept.set(atFacility(name), draft);
}

/** Drops the form kept at `facility`, by default the one this tab works in: for work done after the tab moved, the one it was done at. */
export function dropDraft(name: string, facility = chosenFacilityId()): void {
  kept.delete(atFacility(name, facility));
}

/**
 * Drops the form the action under `key` sent and the API has done, at the
 * facility it was sent from. For the send itself to call, not its screen:
 * the answer may come once that screen is left, and the form must not then
 * open again as if it were still to send.
 */
export function dropSentDraft(name: string, key: string): void {
  dropDraft(name, keyFacility(key));
}

/** A form that changes a record: what is typed, and the record's own values as they were when it was typed. */
export interface DraftOn<Draft> { draft: Draft; base: Draft }

/**
 * The form as it should show over the record as it is `now`: what was typed
 * in the fields that were changed, and the record's own values in the rest.
 * A form opened again then never puts back what someone else corrected
 * meanwhile in a field nobody touched here.
 */
export function overRecord<Draft extends object>({ draft, base }: DraftOn<Draft>, now: Draft): Draft {
  const shown = { ...now };
  for (const field of Object.keys(now) as (keyof Draft)[]) {
    if (draft[field] !== base[field])
      shown[field] = draft[field];
  }
  return shown;
}
