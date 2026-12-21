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
