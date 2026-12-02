import type { paths } from "@/lib/api/schema";

import type { WriteState } from "@/lib/api/repeat-safe";
import type { Visit } from "@/lib/visits";

import { ApiError } from "@/lib/api/refusal";
import { businessDate, dayWithin, printedDay, printedSince } from "@/lib/dates";
import { mayBeThousands } from "@/lib/typed-number";
import { offeredTests } from "@/lib/walk-in";
import { en } from "@/strings/en";

/** The patient in front of the doctor (`GET /encounters/{id}/consultation`). */
export type Consultation = paths["/encounters/{id}/consultation"]["get"]["responses"][200]["content"]["application/json"];
export type Diagnosis = Consultation["diagnoses"][number];
export type Order = Consultation["orders"][number];
export type Note = Consultation["notes"][number];
export type Vital = Consultation["vitals"][number];
export type Allergy = Consultation["allergies"][number];

/** A lab result as the doctor sees it: released or verified. */
export type Result = Consultation["results"][number];

/** A diagnosis found by name (`GET /icd-codes?q=`). */
export type IcdCode = paths["/icd-codes"]["get"]["responses"][200]["content"]["application/json"]["codes"][number];
/** A medicine found by name (`GET /drugs?q=`). */
export type Drug = paths["/drugs"]["get"]["responses"][200]["content"]["application/json"]["drugs"][number];

export type NoteBody = NonNullable<paths["/notes/{id}"]["put"]["requestBody"]>["content"]["application/json"];
export type PrescriptionBody = NonNullable<paths["/encounters/{id}/prescriptions"]["post"]["requestBody"]>["content"]["application/json"];
export type Frequency = PrescriptionBody["items"][number]["frequency"];
type LabTest = paths["/lab-tests"]["get"]["responses"][200]["content"]["application/json"]["tests"][number];
type PricedItem = paths["/billable-items"]["get"]["responses"][200]["content"]["application/json"]["items"][number];

/** A lab test or a procedure the doctor can pick: which it is, its name, and today's cash price, or null while it has none. */
export interface Orderable {
  kind: "test" | "procedure";
  /** A test's id, or a procedure's catalogue item, as an order names each. */
  id: string;
  name: string;
  priceCents: number | null;
}

/**
 * The lab's tests in use and the procedures a clinician does in the room, by
 * name, so one search finds both, each with its price. Imaging and the other
 * services stay out until a desk does them. One already `picked` stays even
 * once it is out of use, so its row can still be removed.
 */
export function orderables(tests: readonly LabTest[], items: readonly PricedItem[], picked: ReadonlySet<string> = new Set()): Orderable[] {
  const kept = tests.map(test => (picked.has(test.id) ? { ...test, isActive: true } : test));
  return [
    ...offeredTests(kept, items).map(test => ({ kind: "test" as const, ...test })),
    ...items.filter(item => item.category === "procedure" && (item.isActive || picked.has(item.id))).map(item => ({ kind: "procedure" as const, id: item.id, name: item.name, priceCents: item.cashPriceCents })),
  ].sort((a, b) => a.name.localeCompare(b.name));
}

const words = en.consultation;

/** How many letters a search needs before it is sent, as the API asks. */
export const SEARCH_FROM = 2;

/** As long as the API takes each part of a note, and a medicine's instructions and reason. */
export const LIMITS = { noteSection: 10_000, instructions: 200, reason: 200 } as const;

/** The vital signs the header shows, in the mockup's order; blood pressure is its two readings as one. */
const SHOWN_VITALS = ["temperature", "pulse", "respiratory_rate", "bp", "spo2", "weight", "height", "muac", "blood_glucose", "pain_score"] as const;
type ShownVital = (typeof SHOWN_VITALS)[number];

/** A number as a reading is said: no trailing zeros. */
const said = (value: number) => String(Number(value.toFixed(2)));

/**
 * Today's vital signs as the header shows them: the latest standing reading
 * of each, with its value in words, and blood pressure as upper / lower.
 */
export function vitalsShown(vitals: readonly Vital[]): { code: ShownVital; label: string; value: string }[] {
  const latest = new Map<string, Vital>();
  for (const vital of vitals) {
    if (vital.enteredInError)
      continue;
    const known = latest.get(vital.code);
    if (!known || vital.observedAt > known.observedAt)
      latest.set(vital.code, vital);
  }
  const shown: { code: ShownVital; label: string; value: string }[] = [];
  for (const code of SHOWN_VITALS) {
    if (code === "bp") {
      const upper = latest.get("bp_systolic");
      const lower = latest.get("bp_diastolic");
      if (upper && lower)
        shown.push({ code, label: words.vitals.bp, value: words.vitalValues.bp(said(upper.value), said(lower.value)) });
      continue;
    }
    const vital = latest.get(code);
    if (vital)
      shown.push({ code, label: words.vitals[code], value: words.vitalValues[code](said(vital.value)) });
  }
  return shown;
}

/** The allergies standing on record: those found, a standing "none known", or nobody has asked. */
export function allergiesShown(allergies: readonly (Pick<Allergy, "category" | "allergen" | "severity"> & { /** Left out where the API gives only those standing. */ removedAt?: Allergy["removedAt"] })[]): { kind: "found"; lines: string[] } | { kind: "none_known" } | { kind: "not_asked" } {
  const standing = allergies.filter(allergy => !allergy.removedAt);
  const found = standing.filter(allergy => allergy.category !== "none_known");
  if (found.length > 0)
    return { kind: "found", lines: found.map(allergy => (allergy.severity ? words.allergyWithSeverity(allergy.allergen ?? "", en.triage.severities[allergy.severity]) : allergy.allergen ?? "")) };
  return standing.length > 0 ? { kind: "none_known" } : { kind: "not_asked" };
}

/** The last visit in one line: when, where, what was found and what was given. */
export function lastVisitWords(last: Consultation["lastVisit"], today: string): string | null {
  if (!last)
    return null;
  const when = dayWithin(businessDate(new Date(last.startedAt)), today);
  if (last.restricted)
    return words.lastVisitRestricted(when);
  const what = [last.diagnoses.join(", ").toLowerCase() || null, last.medicines.length > 0 ? words.given(last.medicines.join(", ").toLowerCase()) : null].filter(part => part !== null);
  return words.lastVisit([when, last.clinic].filter(Boolean).join(", "), what.join(", "));
}

/** The doctor's note as typed: its four parts. */
export interface NoteDraft {
  presentingComplaint: string;
  history: string;
  examination: string;
  plan: string;
}

export const NOTE_PARTS = ["presentingComplaint", "history", "examination", "plan"] as const;

/** This doctor's own draft note on this visit, if they have begun one. */
export function myDraft(notes: readonly Note[], membershipId: string): Note | null {
  return notes.find(note => note.kind === "consultation" && note.status === "draft" && note.writtenBy.membershipId === membershipId && !note.enteredInError) ?? null;
}

/** The note to show: the draft as saved, else a new one that starts from the complaint taken at triage. */
export function draftFrom(note: Note | null, complaint: string | null): NoteDraft {
  if (note)
    return { presentingComplaint: note.presentingComplaint ?? "", history: note.history ?? "", examination: note.examination ?? "", plan: note.plan ?? "" };
  return { presentingComplaint: complaint ?? "", history: "", examination: "", plan: "" };
}

/** What a draft saves: each part as typed, trimmed; a blank part is left out. */
export function noteBody(draft: NoteDraft): NoteBody {
  return Object.fromEntries(NOTE_PARTS.map(part => [part, draft[part].trim()]).filter(([, text]) => text !== ""));
}

/** Whether two notes say the same, once trimmed. */
export function sameNote(a: NoteDraft, b: NoteDraft): boolean {
  return NOTE_PARTS.every(part => a[part].trim() === b[part].trim());
}

/** Whether the note says anything. */
export function hasWords(draft: NoteDraft): boolean {
  return NOTE_PARTS.some(part => draft[part].trim() !== "");
}

/** The lab tests ordered on this visit that the lab has not done: the patient has not been sent for them yet. */
export function labNotSent(orders: readonly Order[]): Order["items"] {
  return orders.flatMap(order => order.items.filter(item => item.kind === "lab" && item.status === "ordered"));
}

/** The lab tests taken whose result is not out yet: the patient waits for them. */
export function labWaiting(orders: readonly Order[], results: readonly Result[]): Order["items"] {
  const back = new Set(results.map(result => result.orderItemId));
  return orders.flatMap(order => order.items.filter(item => item.kind === "lab" && item.status === "done" && !back.has(item.id)));
}

/** Where a lab test on this visit stands: taken is not done, until its result is out. */
export function testStatus(item: Pick<Order["items"][number], "id" | "status">, results: readonly Result[]): string {
  if (item.status !== "done")
    return words.itemStatus[item.status];
  return results.some(result => result.orderItemId === item.id) ? words.itemStatus.back : words.itemStatus.withLab;
}

/** How soon a result needs reading: critical, outside the usual range, or neither. */
const weight = (result: Result) => (result.hasCritical ? 0 : result.values.some(value => value.flag !== null) ? 1 : 2);

/** The results in the order the doctor reads them: critical first, then outside the usual range, then by name. */
export function resultsShown(results: readonly Result[]): Result[] {
  return [...results].sort((a, b) => weight(a) - weight(b) || a.name.localeCompare(b.name));
}

/** Who entered a result, and who verified it, or why it went out with nobody to. */
export function resultBy(result: Result, today: string): string {
  const at = (when: string | null) => printedSince(new Date(when ?? result.enteredAt), today);
  return result.verifiedBy
    ? words.results.verifiedBy(result.enteredBy.name, result.verifiedBy.name, at(result.verifiedAt))
    : words.results.releasedBy(result.enteredBy.name, at(result.releasedAt), result.releaseReason ?? "");
}

/** The patient's other visits, newest first, each in one line: when, what kind, and whom they saw. */
export function earlierVisits(visits: readonly Visit[], current: string, today: string): { id: string; line: string }[] {
  return visits
    .filter(visit => visit.id !== current && visit.status !== "cancelled")
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .map(visit => ({ id: visit.id, line: [printedDay(businessDate(new Date(visit.startedAt)), today), words.earlier.kinds[visit.kind], visit.attending?.name].filter(Boolean).join(" · ") }));
}

/** A medicine as the doctor sees it: "Artemether / lumefantrine 20 mg / 120 mg, tablet". */
export function drugName(drug: Pick<Drug, "genericName" | "strength" | "form">): string {
  return `${drug.genericName} ${drug.strength}, ${drug.form.toLowerCase()}`;
}

/** One medicine on the prescription, as typed. */
export interface MedicineDraft {
  /** This line's own id on the screen, as one drug may be written twice. */
  line: string;
  drug: Drug;
  doseAmount: string;
  frequency: Frequency | null;
  days: string;
  /** Only when needed (prn): how many to give in all. */
  quantity: string;
  instructions: string;
  /** Asked for once the API finds an allergy to it. */
  allergyOverride: string | null;
}

export type MedicineField = "doseAmount" | "frequency" | "days" | "quantity" | "allergyOverride";
export type MedicineProblems = Record<string, Partial<Record<MedicineField, string>>>;

/** A dose or quantity as typed, as the API takes it: digits, with a decimal point or comma. A comma that may be a thousand's is asked about. */
function decimal(typed: string): string | null {
  if (mayBeThousands(typed))
    return null;
  const text = typed.trim().replace(",", ".");
  return /^\d+(?:\.\d+)?$/.test(text) && Number(text) > 0 ? text : null;
}

/** The prescription to send for the medicines as typed, or what must be put right first. */
export function prescriptionBody(lines: readonly MedicineDraft[]): { ok: true; body: PrescriptionBody } | { ok: false; problems: MedicineProblems } {
  const problems: MedicineProblems = {};
  const items: PrescriptionBody["items"] = [];
  for (const line of lines) {
    const found: Partial<Record<MedicineField, string>> = {};
    const dose = decimal(line.doseAmount);
    if (dose === null)
      found.doseAmount = mayBeThousands(line.doseAmount) ? en.numbers.comma : words.problems.dose;
    if (line.frequency === null)
      found.frequency = words.problems.frequency;
    const days = /^\d+$/.test(line.days.trim()) ? Number(line.days.trim()) : null;
    const regular = line.frequency !== null && line.frequency !== "stat" && line.frequency !== "prn";
    if (regular && (days === null || days < 1 || days > 365))
      found.days = words.problems.days;
    const quantity = decimal(line.quantity);
    if (line.frequency === "prn" && quantity === null)
      found.quantity = mayBeThousands(line.quantity) ? en.numbers.comma : words.problems.quantity;
    if (line.allergyOverride !== null && line.allergyOverride.trim().length < 3)
      found.allergyOverride = words.problems.reason;
    if (Object.keys(found).length > 0 || dose === null || line.frequency === null) {
      problems[line.line] = found;
      continue;
    }
    const instructions = line.instructions.trim();
    items.push({
      drugCode: line.drug.code,
      doseAmount: dose,
      frequency: line.frequency,
      // Days only where the field is shown: a value left in it before the doctor chose "when needed" is not sent.
      ...(regular && days !== null ? { durationDays: days } : {}),
      ...(line.frequency === "prn" && quantity !== null ? { quantity } : {}),
      ...(instructions ? { instructions } : {}),
      ...(line.allergyOverride !== null ? { allergyOverride: line.allergyOverride.trim() } : {}),
    });
  }
  return Object.keys(problems).length > 0 ? { ok: false, problems } : { ok: true, body: { items } };
}

/**
 * The medicine field a refused prescription's 422 names (`items.0.doseAmount`),
 * by its place in what was sent, with the problem in our words. None for a
 * path the screen has no field for.
 */
export function medicineFieldProblem(path: string, lines: readonly MedicineDraft[]): { line: string; field: MedicineField; problem: string } | null {
  const [first, index, field] = path.split(".");
  const line = first === "items" && /^\d+$/.test(index ?? "") ? lines[Number(index)] : undefined;
  if (!line)
    return null;
  const fields: Partial<Record<string, MedicineField>> = { doseAmount: "doseAmount", durationDays: "days", quantity: "quantity", frequency: "frequency", allergyOverride: "allergyOverride" };
  const named = field ? fields[field] : undefined;
  // Too many to give, for a medicine taken regularly, is put right in its days.
  const mapped = named === "quantity" && line.frequency !== "prn" ? "days" : named;
  return mapped ? { line: line.line, field: mapped, problem: words.notAccepted[mapped] } : null;
}

/**
 * What the doctor's one dark button does, from what is on the screen:
 * - tests picked: order them (and the medicines written, if any), and send
 *   the patient to the lab, to come back with the results;
 * - tests ordered but the patient not sent: send them to the lab;
 * - medicines written, or prescribed by an earlier press that stopped short:
 *   prescribe, sign the note, and send them to the pharmacy;
 * - else: sign the note, if there is one, and finish with them.
 * A step that was done is not done again: what it made shows on the screen.
 */
export type Send
  = | { kind: "lab"; tests: number; prescribe: boolean }
    | { kind: "to_lab"; prescribe: boolean }
    | { kind: "wait"; prescribe: boolean }
    | { kind: "pharmacy"; prescribe: boolean; sign: boolean }
    | { kind: "finish"; sign: boolean };

export function sendFor(on: { picked: number; notSent: number; /** Tests taken, whose result is not out. */ waiting: number; comeBack: boolean; medicines: number; prescribed: boolean; noteHasWords: boolean }): Send {
  const prescribe = on.medicines > 0;
  if (on.picked > 0)
    return { kind: "lab", tests: on.picked, prescribe };
  if (on.notSent > 0)
    return { kind: "to_lab", prescribe };
  if (on.waiting > 0 && on.comeBack)
    return { kind: "wait", prescribe };
  if (prescribe || on.prescribed)
    return { kind: "pharmacy", prescribe, sign: on.noteHasWords };
  return { kind: "finish", sign: on.noteHasWords };
}

/** The button's words for what it does, naming the patient. */
export function sendLabel(send: Send, name: string): string {
  switch (send.kind) {
    case "lab":
      return send.prescribe ? words.send.labPrescribe(send.tests, name) : words.send.lab(send.tests, name);
    case "to_lab":
      return send.prescribe ? words.send.toLabPrescribe(name) : words.send.toLab(name);
    case "wait":
      return send.prescribe ? words.send.waitPrescribe(name) : words.send.wait(name);
    case "pharmacy":
      if (send.prescribe)
        return send.sign ? words.send.pharmacySign(name) : words.send.pharmacy(name);
      return send.sign ? words.send.toPharmacySign(name) : words.send.toPharmacy(name);
    case "finish":
      return send.sign ? words.send.finishSign(name) : words.send.finish(name);
  }
}

/** The label of a medicine's dose, in its dose unit: "Tablets each time", "mL each time". */
export function doseLabel(unit: string): string {
  const counted = /^[a-z]+$/.test(unit);
  return words.doseEach(counted ? `${unit.charAt(0).toUpperCase()}${unit.slice(1)}s` : unit);
}

/**
 * The word a medicine search sends: the first typed. The API matches words
 * against the medicine's name alone, so "paracetamol 500" would find
 * nothing; the rest narrow what it gives here (`drugsMatching`).
 */
export function drugSearchWord(typed: string): string {
  return typed.trim().split(/\s+/)[0] ?? "";
}

/** The medicines whose name, strength and form hold every word typed, in any order and any case. */
export function drugsMatching(drugs: readonly Drug[], typed: string): Drug[] {
  const wanted = typed.toLowerCase().split(/\s+/).filter(Boolean);
  return drugs.filter(drug => wanted.every(word => `${drug.genericName} ${drug.strength} ${drug.form}`.toLowerCase().includes(word)));
}

/**
 * The medicine fields a refused prescription named, in our words, by their
 * place in what was sent: none for any other state. Read from the action's
 * state, so a panel shown again after a refusal that came while the doctor
 * was with another patient shows them too.
 */
export function refusedMedicineFields(state: WriteState<PrescriptionBody, unknown>, lines: readonly MedicineDraft[]): MedicineProblems {
  if (state.kind !== "refused" || !(state.error instanceof ApiError) || state.error.refusal.kind !== "invalid")
    return {};
  const found: MedicineProblems = {};
  for (const issue of state.error.refusal.issues) {
    const at = medicineFieldProblem(issue.path, lines);
    if (at)
      found[at.line] = { ...found[at.line], [at.field]: at.problem };
  }
  return found;
}

/** The medicines a refused prescription found the patient allergic to, by drug code: each then asks for a reason. */
export function allergicCodes(state: WriteState<PrescriptionBody, unknown>): string[] {
  if (state.kind !== "refused" || !(state.error instanceof ApiError))
    return [];
  const refusal = state.error.refusal;
  if (refusal.kind !== "refused" || refusal.code !== "drug_allergy" || !Array.isArray(refusal.fields.allergies))
    return [];
  return refusal.fields.allergies.map(match => (match as { drugCode?: unknown }).drugCode).filter((code): code is string => typeof code === "string");
}
