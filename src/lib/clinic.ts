/**
 * The clinic a doctor works in, at the consultation desk. It is chosen once
 * and kept in this browser, as the facility is (`lib/facility.ts`): an id
 * only, never anything about a patient.
 */

const key = (facilityId: string) => `brixa.clinic.${facilityId}`;

/** The clinic last chosen at this facility in this browser. */
export function rememberedClinicId(facilityId: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key(facilityId)) ?? null;
  }
  catch {
    return null;
  }
}

/** Keeps the clinic chosen, for the next visit to the desk; null forgets it. */
export function rememberClinic(facilityId: string, clinicId: string | null): void {
  try {
    if (clinicId === null)
      globalThis.localStorage?.removeItem(key(facilityId));
    else
      globalThis.localStorage?.setItem(key(facilityId), clinicId);
  }
  catch {
    // Not kept: the doctor chooses again next time.
  }
}

/**
 * The clinic to work in: the one asked for, else the one remembered, while
 * it is open; else the only one open. Null asks the doctor to choose.
 */
export function clinicToWorkIn(open: readonly { id: string }[], asked: string | null, remembered: string | null): string | null {
  for (const id of [asked, remembered]) {
    if (id !== null && open.some(clinic => clinic.id === id))
      return id;
  }
  return open.length === 1 ? open[0]!.id : null;
}
