import type { paths } from "@/lib/api/schema";

import { ApiError } from "@/lib/api/refusal";
import { printedAge, printedDate } from "@/lib/dates";
import { printedPhone } from "@/lib/phone";
import { en } from "@/strings/en";

/** A patient as a search finds them (`GET /patients?q=`). */
export type FoundPatient = paths["/patients"]["get"]["responses"][200]["content"]["application/json"]["patients"][number];

/** A patient's record, as opening it returns it (`GET /patients/{id}`). */
export type PatientRecord = paths["/patients/{id}"]["get"]["responses"][200]["content"]["application/json"];

/** The record kept of a patient registered twice, as a refusal to use the other names it. */
export type KeptRecord = Extract<paths["/encounters"]["post"]["responses"][409]["content"]["application/json"], { code: "same_person" }>["keptPatient"];

/** One labelled fact, as a record lists them. */
export interface Fact {
  label: string;
  value: string;
}

export function fullName(patient: Pick<FoundPatient, "givenName" | "middleNames" | "familyName">): string {
  return [patient.givenName, patient.middleNames, patient.familyName].filter(Boolean).join(" ");
}

function sexWord(sex: FoundPatient["sex"]): string {
  return sex ? en.patients.sex[sex] : en.patients.sexNotKnown;
}

/** How old, said as "about" when the date of birth was worked out from an age given. */
function ageText(patient: Pick<FoundPatient, "dateOfBirth" | "dobIsEstimated">, today: string): string {
  const age = printedAge(patient.dateOfBirth, today);
  return patient.dobIsEstimated ? en.patients.about(age) : age;
}

/** The outpatient number, which staff quote, if one has been issued. */
export function opNumberOf(record: PatientRecord): string | null {
  return record.numbers.find(number => number.kind === "outpatient")?.number ?? null;
}

/**
 * The line under a found patient's name, part by part: what tells two people
 * of the same name apart without opening either record, since each opening
 * is audited. A line breaks between parts, never inside one ("no ID").
 */
export function foundLine(patient: FoundPatient, today: string): string[] {
  const { inLine } = en.patients;
  return [
    patient.opNumber,
    sexWord(patient.sex),
    ageText(patient, today),
    patient.phone ? printedPhone(patient.phone) : inLine.noPhone,
    patient.idDocument ? `${inLine.documents[patient.idDocument.type]} ${patient.idDocument.value}` : inLine.noId,
  ].filter(part => part !== null);
}

/**
 * The facts the front desk confirms a patient by, in the order they are
 * asked: sex and age, birth, phone, each document, where they live if they
 * said, then the visit and the reminders. What is missing says why, as it
 * was recorded.
 */
export function recordFacts(record: PatientRecord, today: string, visit: Fact): Fact[] {
  const words = en.patients;
  const documents = record.identifiers.map(identifier => ({ label: words.documents[identifier.type], value: identifier.value }));
  return [
    { label: words.sexAndAgeLabel, value: words.sexAndAge(sexWord(record.sex), ageText(record, today)) },
    { label: words.born, value: record.dobIsEstimated ? words.bornEstimated : printedDate(record.dateOfBirth) },
    { label: words.phone, value: record.phone ? printedPhone(record.phone) : record.noPhoneReason ? words.noPhone[record.noPhoneReason] : words.notRecorded },
    ...(documents.length > 0 ? documents : [{ label: words.idNumber, value: record.noIdReason ? words.noId[record.noIdReason] : words.notRecorded }]),
    ...(record.residence ? [{ label: words.livesIn, value: record.residence }] : []),
    visit,
    { label: words.reminders, value: record.smsReminders === null ? words.remindersSaid.notAsked : record.smsReminders ? words.remindersSaid.yes : words.remindersSaid.no },
  ];
}

/**
 * The record kept, when a visit or a booking was refused because the record
 * used is marked as the same person as it (`same_person`); else null.
 */
export function keptRecordOf(error: unknown): KeptRecord | null {
  if (!(error instanceof ApiError) || error.refusal.kind !== "refused" || error.refusal.code !== "same_person")
    return null;
  const kept = error.refusal.fields.keptPatient as Partial<KeptRecord> | undefined;
  return typeof kept?.id === "string" ? { id: kept.id, opNumber: kept.opNumber ?? null } : null;
}
