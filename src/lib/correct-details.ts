import type { paths } from "@/lib/api/schema";
import type { PatientRecord } from "@/lib/patients";

import { ApiError } from "@/lib/api/refusal";
import { printedPhone } from "@/lib/phone";
import { dateOrAge, filled, longEnough, type Sex } from "@/lib/registration";
import { en } from "@/strings/en";

/**
 * Correcting a patient's details (board 12): the record as a form, and what
 * the clerk changed, as the requests that put it right. Only what changed is
 * sent; the API keeps what was there before, who changed it and when.
 */
export type DetailsBody = paths["/patients/{id}"]["patch"]["requestBody"]["content"]["application/json"];
export type NewIdBody = paths["/patients/{id}/identifiers"]["post"]["requestBody"]["content"]["application/json"];
export type ContactBody = paths["/patients/{id}/contacts"]["post"]["requestBody"]["content"]["application/json"];
export type ContactChange = paths["/patients/{id}/contacts/{contactId}"]["patch"]["requestBody"]["content"]["application/json"];
export type IdentifierType = NewIdBody["type"];

/** A next of kin or guardian as typed: one on file has its id, one being added has none. */
export interface ContactDraft {
  id: string | null;
  name: string;
  relationship: string;
  phone: string;
  idNumber: string;
}

/** The form, as typed. */
export interface DetailsDraft {
  givenName: string;
  middleNames: string;
  familyName: string;
  sex: Sex | null;
  day: string;
  month: string;
  year: string;
  age: string;
  phone: string;
  residence: string;
  /** Why there is no identity document, said only while none is on file. */
  noId: "not_carried" | "none_held" | null;
  newIdType: IdentifierType;
  newIdNumber: string;
  contacts: ContactDraft[];
}

/** What the changes are sent as: each part only when something in it changed. A next of kin keeps their place in the form. */
export interface Correction {
  details: DetailsBody | null;
  newId: NewIdBody | null;
  contacts: { at: number; id: string; body: ContactChange }[];
  newContacts: { at: number; body: ContactBody }[];
}

/** One of the requests a correction is sent as. */
export type Step = "details" | "newId" | { contact: number };

/**
 * What was saved before a request was refused, as each answer had it: the
 * details, the new ID number, and each next of kin changed or added, by
 * their place in the form as it was sent.
 */
export interface Progress {
  details: PatientRecord | null;
  idAdded: boolean;
  contacts: { at: number; contact: PatientRecord["contacts"][number] }[];
}

/**
 * A refusal of one of the requests a correction is sent as: which, and what
 * the requests before it saved, for the form to stop sending that again.
 */
export class CorrectionRefused extends ApiError {
  constructor(error: ApiError, readonly step: Step, readonly progress: Progress) {
    super(error.refusal, error.status);
    this.name = "CorrectionRefused";
  }
}

type ContactField = "name" | "relationship" | "phone" | "idNumber";
export type DetailsField = "givenName" | "middleNames" | "familyName" | "sex" | "dateOfBirth" | "age" | "phone" | "residence" | "newIdNumber" | `contacts.${number}.${ContactField}`;
export type DetailsProblems = Partial<Record<DetailsField, string>>;

/** The documents that say who a patient is, as against a number such as SHA's. */
export const IDENTITY_DOCUMENTS: readonly IdentifierType[] = ["national_id", "passport", "birth_certificate", "alien_id", "refugee_id"];

const words = en.correct;
const problemWords = en.register.problems;
const shown = (phone: string | null) => (phone ? printedPhone(phone) : "");
const orNull = (text: string) => (filled(text) ? text.trim() : null);

export const emptyContact: ContactDraft = { id: null, name: "", relationship: "", phone: "", idNumber: "" };

/** Whether the record holds a document that says who the patient is. */
export function holdsIdentityDocument(record: PatientRecord): boolean {
  return record.identifiers.some(identifier => IDENTITY_DOCUMENTS.includes(identifier.type));
}

/** A next of kin on file as the form shows them. */
export function contactDraft(contact: PatientRecord["contacts"][number]): ContactDraft {
  return {
    id: contact.id,
    name: contact.name,
    relationship: contact.relationship ?? "",
    phone: shown(contact.phone),
    idNumber: contact.idDocument?.value ?? "",
  };
}

/** The record as the form starts: a birth date worked out from an age given shows as that age. */
export function detailsDraft(record: PatientRecord): DetailsDraft {
  const [year, month, day] = record.dobIsEstimated ? ["", "", ""] : record.dateOfBirth.split("-").map(part => String(Number(part)));
  return {
    givenName: record.givenName,
    middleNames: record.middleNames ?? "",
    familyName: record.familyName,
    sex: record.sex,
    day,
    month,
    year,
    age: record.dobIsEstimated ? String(record.age) : "",
    phone: shown(record.phone),
    residence: record.residence ?? "",
    noId: record.noIdReason === "not_carried" || record.noIdReason === "none_held" ? record.noIdReason : null,
    newIdType: "national_id",
    newIdNumber: "",
    contacts: record.contacts.map(contactDraft),
  };
}

/**
 * What changed from the record, as the requests that put it right and the
 * words the footer lists them in, or what must be put right first. Nothing
 * changed is an empty correction, not a problem.
 */
export function correction(record: PatientRecord, draft: DetailsDraft, today: string): { ok: true; correction: Correction; changed: string[] } | { ok: false; problems: DetailsProblems; changed: string[] } {
  const problems: DetailsProblems = {};
  const changed: string[] = [];
  const details: DetailsBody = {};

  for (const field of ["givenName", "middleNames", "familyName"] as const) {
    const typed = draft[field];
    if (field === "middleNames" ? filled(typed) && !longEnough(typed) : !longEnough(typed))
      problems[field] = problemWords.name;
    const now = field === "middleNames" ? orNull(typed) : typed.trim();
    if (now !== record[field]) {
      details[field] = now as string;
      changed.push(words.changes[field]);
    }
  }
  // Named at last: someone registered unable to say who they were is identified.
  if (record.unidentified && (details.givenName !== undefined || details.familyName !== undefined))
    details.unidentified = false;

  if (draft.sex !== record.sex) {
    if (draft.sex === null)
      problems.sex = problemWords.sex;
    else
      details.sex = draft.sex;
    changed.push(words.changes.sex);
  }

  const born = dateOrAge(draft, today);
  if ("problem" in born) {
    problems[born.problem.field] = born.problem.says;
  }
  else if ("dateOfBirth" in born) {
    if (record.dobIsEstimated || born.dateOfBirth !== record.dateOfBirth) {
      details.dateOfBirth = born.dateOfBirth;
      changed.push(words.changes.dateOfBirth);
    }
  }
  else if (!record.dobIsEstimated || born.age !== record.age) {
    details.estimatedAgeYears = born.age;
    changed.push(words.changes.age);
  }

  if (draft.phone.trim() !== shown(record.phone)) {
    if (!filled(draft.phone))
      problems.phone = words.phoneKept;
    else
      details.phone = draft.phone.trim();
    changed.push(words.changes.phone);
  }

  const residence = orNull(draft.residence);
  if (residence !== record.residence) {
    details.residence = residence;
    changed.push(words.changes.residence);
  }

  const newId = filled(draft.newIdNumber) ? { type: draft.newIdType, value: draft.newIdNumber.trim() } : null;
  if (newId)
    changed.push(words.changes.newId);
  // A document added says why there was none; until then the reason may be put right.
  else if (!holdsIdentityDocument(record) && draft.noId !== null && draft.noId !== record.noIdReason) {
    details.noIdReason = draft.noId;
    changed.push(words.changes.noId);
  }

  const contacts: Correction["contacts"] = [];
  const newContacts: Correction["newContacts"] = [];
  draft.contacts.forEach((contact, at) => {
    const onFile = contact.id === null ? undefined : record.contacts.find(known => known.id === contact.id);
    if (!onFile && !Object.values({ ...contact, id: "" }).some(filled))
      return;
    if (!longEnough(contact.name))
      problems[`contacts.${at}.name`] = problemWords.name;
    if (filled(contact.relationship) && !longEnough(contact.relationship))
      problems[`contacts.${at}.relationship`] = problemWords.relationship;
    if (!onFile) {
      newContacts.push({
        at,
        body: {
          name: contact.name.trim(),
          ...(filled(contact.relationship) && { relationship: contact.relationship.trim() }),
          ...(filled(contact.phone) && { phone: contact.phone.trim() }),
          ...(filled(contact.idNumber) && { idDocument: { type: "national_id" as const, value: contact.idNumber.trim() } }),
        },
      });
      return;
    }
    const body: ContactChange = {};
    if (contact.name.trim() !== onFile.name)
      body.name = contact.name.trim();
    if (orNull(contact.relationship) !== onFile.relationship)
      body.relationship = orNull(contact.relationship);
    if (contact.phone.trim() !== shown(onFile.phone))
      body.phone = orNull(contact.phone);
    // An ID number is corrected, never taken off: the API keeps one once given.
    if (contact.idNumber.trim() !== (onFile.idDocument?.value ?? "")) {
      if (!filled(contact.idNumber))
        problems[`contacts.${at}.idNumber`] = words.contactIdKept;
      else
        body.idDocument = { type: onFile.idDocument?.type ?? "national_id", value: contact.idNumber.trim() };
    }
    if (Object.keys(body).length > 0) {
      contacts.push({ at, id: onFile.id, body });
      changed.push(words.changes.contact(onFile.name));
    }
  });

  if (newContacts.length > 0)
    changed.push(words.changes.newContacts(newContacts.length));

  if (Object.keys(problems).length > 0)
    return { ok: false, problems, changed };
  return {
    ok: true,
    correction: { details: Object.keys(details).length > 0 ? details : null, newId, contacts, newContacts },
    changed,
  };
}

/**
 * The next of kin an answer holds that the form did not know of: the one
 * just added, found by the name sent. Those added before it in the same
 * press are passed as `taken`.
 */
export function addedContact(draft: DetailsDraft, answer: PatientRecord, name: string, taken: string[]): PatientRecord["contacts"][number] | null {
  const known = new Set([...draft.contacts.flatMap(contact => (contact.id === null ? [] : [contact.id])), ...taken]);
  return answer.contacts.find(contact => !known.has(contact.id) && contact.name === name) ?? null;
}

/** The fields of the form each field of the details sets. */
const SET_BY: Partial<Record<keyof DetailsBody, (keyof DetailsDraft)[]>> = {
  givenName: ["givenName"],
  middleNames: ["middleNames"],
  familyName: ["familyName"],
  sex: ["sex"],
  dateOfBirth: ["day", "month", "year", "age"],
  estimatedAgeYears: ["day", "month", "year", "age"],
  phone: ["phone"],
  residence: ["residence"],
  noIdReason: ["noId"],
};

/**
 * The form as it was sent (`draft`, sent as `sent`), once what a press
 * refused part way saved is known: each field saved shows as the answer
 * has it (a phone as printed), the new ID number is on the record and no
 * longer typed, and each next of kin saved is on file by their id, so the
 * next press sends none of it again. Put into the form once, when the
 * refusal comes: what is typed after it stays.
 */
export function afterProgress(draft: DetailsDraft, sent: Correction, progress: Progress): DetailsDraft {
  const saved = progress.details && sent.details ? detailsDraft(progress.details) : null;
  const fields = saved && sent.details ? Object.keys(sent.details).flatMap(key => SET_BY[key as keyof DetailsBody] ?? []) : [];
  return {
    ...draft,
    ...(saved && Object.fromEntries(fields.map(field => [field, saved[field]]))),
    ...(progress.idAdded && { newIdNumber: "" }),
    contacts: draft.contacts.map((contact, at) => {
      const known = progress.contacts.find(one => one.at === at);
      return known ? contactDraft(known.contact) : contact;
    }),
  };
}

const ALONE = ["givenName", "middleNames", "familyName", "sex", "phone", "residence", "noId"] as const;
const BORN = ["day", "month", "year", "age"] as const;
const CONTACT_FIELDS = ["name", "relationship", "phone", "idNumber"] as const;

/**
 * The form as the record now stands: what the clerk has not changed since
 * the form opened (`opened`) follows the record as read since (`now`), so a
 * correction made meanwhile at another desk shows, and is never sent back
 * as it was. The date of birth and the age go together.
 */
export function rebased(draft: DetailsDraft, opened: DetailsDraft, now: DetailsDraft): DetailsDraft {
  const follow = (fields: readonly (keyof DetailsDraft)[]) =>
    fields.every(field => draft[field] === opened[field]) ? Object.fromEntries(fields.map(field => [field, now[field]])) : {};
  return {
    ...draft,
    ...Object.assign({}, ...ALONE.map(field => follow([field]))),
    ...follow(BORN),
    contacts: draft.contacts.map((contact) => {
      const was = contact.id === null ? undefined : opened.contacts.find(one => one.id === contact.id);
      const is = contact.id === null ? undefined : now.contacts.find(one => one.id === contact.id);
      if (!was || !is)
        return contact;
      return { ...contact, ...Object.fromEntries(CONTACT_FIELDS.filter(field => contact[field] === was[field]).map(field => [field, is[field]])) };
    }),
  };
}

/** Whether a correction changes anything. */
export function changesAnything(change: Correction): boolean {
  return change.details !== null || change.newId !== null || change.contacts.length > 0 || change.newContacts.length > 0;
}

/**
 * The field a refused value belongs to, from the request that was refused and
 * the path the API gave, with what to say there in our words.
 */
export function detailsProblem(request: Step, path: string): { field: DetailsField; problem: string } | null {
  const notAccepted = problemWords.notAccepted;
  const [first] = path.split(".");
  if (request === "newId")
    return { field: "newIdNumber", problem: notAccepted.id };
  if (typeof request === "object") {
    const at = request.contact;
    if (first === "phone")
      return { field: `contacts.${at}.phone`, problem: notAccepted.phone };
    if (first === "idDocument")
      return { field: `contacts.${at}.idNumber`, problem: notAccepted.id };
    if (first === "relationship")
      return { field: `contacts.${at}.relationship`, problem: notAccepted.relationship };
    return { field: `contacts.${at}.name`, problem: notAccepted.name };
  }
  switch (first) {
    case "givenName":
    case "middleNames":
    case "familyName":
      return { field: first, problem: notAccepted.name };
    case "dateOfBirth":
      return { field: "dateOfBirth", problem: notAccepted.date };
    case "estimatedAgeYears":
      return { field: "age", problem: problemWords.age };
    case "phone":
      return { field: "phone", problem: notAccepted.phone };
    case "residence":
      return { field: "residence", problem: notAccepted.residence };
    case "sex":
      return { field: "sex", problem: problemWords.sex };
    default:
      return null;
  }
}

/** The kinds of ID number a patient may have added, identity documents first. */
export const ID_TYPES: readonly IdentifierType[] = [...IDENTITY_DOCUMENTS, "sha_number", "client_registry_id", "other"];
