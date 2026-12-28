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
type AddedContactAnswer = paths["/patients/{id}/contacts"]["post"]["responses"][200]["content"]["application/json"];
export type IdChange = paths["/patients/{id}/identifiers/{identifierId}"]["patch"]["requestBody"]["content"]["application/json"];
export type IdentifierType = NewIdBody["type"];

/** An ID number on file as typed: its kind and number may be put right, never taken off. */
export interface IdDraft {
  id: string;
  type: IdentifierType;
  value: string;
}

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
  ids: IdDraft[];
  newIdType: IdentifierType;
  newIdNumber: string;
  contacts: ContactDraft[];
}

/**
 * What the changes are sent as: each part only when something in it
 * changed. A next of kin keeps their place in the form. An identity document
 * corrected to another kind of number (`demotes`) is sent after the new
 * number and the other corrections: the API takes it only with another
 * document on file, or the reason there is none.
 */
export interface Correction {
  details: DetailsBody | null;
  ids: { at: number; id: string; body: IdChange; demotes: boolean }[];
  newId: NewIdBody | null;
  contacts: { at: number; id: string; body: ContactChange }[];
  newContacts: { at: number; body: ContactBody }[];
}

/** One of the requests a correction is sent as. */
export type Step = "details" | { identifier: number } | "newId" | { contact: number };

/**
 * What was saved before a request was refused, as each answer had it: the
 * details, each ID number corrected, the new ID number, and each next of kin
 * changed or added, by their place in the form as it was sent.
 */
export interface Progress {
  details: PatientRecord | null;
  identifiers: { at: number; identifier: PatientRecord["identifiers"][number] }[];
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
export type DetailsField = "givenName" | "middleNames" | "familyName" | "sex" | "dateOfBirth" | "age" | "phone" | "residence" | "noId" | `identifiers.${number}.value` | "newIdNumber" | `contacts.${number}.${ContactField}`;
export type DetailsProblems = Partial<Record<DetailsField, string>>;

/** The documents that say who a patient is, as against a number such as SHA's. */
export const IDENTITY_DOCUMENTS: readonly IdentifierType[] = ["national_id", "passport", "birth_certificate", "alien_id", "refugee_id"];

/** Why there is no identity document, as the clerk may put it right: one stays chosen. */
export const NO_ID_REASONS = ["not_carried", "none_held"] as const satisfies readonly NonNullable<DetailsDraft["noId"]>[];

const words = en.correct;
const problemWords = en.register.problems;
const shown = (phone: string | null) => (phone ? printedPhone(phone) : "");
const orNull = (text: string) => (filled(text) ? text.trim() : null);

export const emptyContact: ContactDraft = { id: null, name: "", relationship: "", phone: "", idNumber: "" };

/** Whether the record holds a document that says who the patient is. */
export function holdsIdentityDocument(record: PatientRecord): boolean {
  return record.identifiers.some(identifier => IDENTITY_DOCUMENTS.includes(identifier.type));
}

/** Whether the form, saved, leaves a document that says who the patient is on file: one on file as typed, or one added. */
function formHoldsDocument(draft: DetailsDraft, newId: { type: IdentifierType } | null): boolean {
  return draft.ids.some(identifier => IDENTITY_DOCUMENTS.includes(identifier.type)) || (newId !== null && IDENTITY_DOCUMENTS.includes(newId.type));
}

/** The new ID number typed, once it is: an empty one adds nothing. */
const typedNewId = (draft: DetailsDraft) => (filled(draft.newIdNumber) ? { type: draft.newIdType, value: draft.newIdNumber.trim() } : null);

/** Whether the form asks why there is no identity document: saved, it would leave none on file. A number being added counts once it is typed. */
export function asksWhyNoId(draft: DetailsDraft): boolean {
  return !formHoldsDocument(draft, typedNewId(draft));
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
    ids: record.identifiers.map(({ id, type, value }) => ({ id, type, value })),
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

  // A baby on file with only an age, brought in unidentified perhaps: something else is still put right without a date.
  const born = dateOrAge(draft, today, record.dobIsEstimated && record.age === 0);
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

  // An ID number on file is put right in place: its kind, its number or both, sent as a pair, so the API checks the number
  // as the clerk sees it, never a half changed at another desk between the read and the save. One emptied is kept, as
  // the API keeps it.
  const ids: Correction["ids"] = [];
  draft.ids.forEach((typed, at) => {
    const onFile = record.identifiers.find(known => known.id === typed.id);
    const value = typed.value.trim();
    if (!onFile || (typed.type === onFile.type && value === onFile.value))
      return;
    changed.push(words.changes.identifier(en.patients.documents[onFile.type]));
    if (!filled(value)) {
      problems[`identifiers.${at}.value`] = words.idKept;
      return;
    }
    const demotes = IDENTITY_DOCUMENTS.includes(onFile.type) && !IDENTITY_DOCUMENTS.includes(typed.type);
    ids.push({ at, id: onFile.id, body: { type: typed.type, value }, demotes });
  });

  const newId = typedNewId(draft);
  if (newId)
    changed.push(words.changes.newId);
  // A document added says why there was none; until then the reason may be put right, beside another number too. The
  // only identity document corrected to another kind of number needs the reason there is none, sent before it.
  if (asksWhyNoId(draft)) {
    if (draft.noId !== null && draft.noId !== record.noIdReason) {
      details.noIdReason = draft.noId;
      changed.push(words.changes.noId);
    }
    else if (draft.noId === null && holdsIdentityDocument(record)) {
      problems.noId = words.whyNoIdNeeded;
    }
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
    correction: { details: Object.keys(details).length > 0 ? details : null, ids, newId, contacts, newContacts },
    changed,
  };
}

/** The next of kin just added, by the id the answer names: another may have the same name. */
export function addedContact(answer: AddedContactAnswer): PatientRecord["contacts"][number] | null {
  return answer.contacts.find(contact => contact.id === answer.addedContactId) ?? null;
}

const ALONE = ["givenName", "middleNames", "familyName", "sex", "phone", "residence", "noId"] as const;
const BORN = ["day", "month", "year", "age"] as const;
const CONTACT_FIELDS = ["name", "relationship", "phone", "idNumber"] as const;

/**
 * A part of the form the clerk changes as one: each field on its own, the
 * date of birth and the age together, an ID number on file (its kind and
 * number together) and each field of a next of kin on file, by their id. A
 * new ID number and someone added are only ever typed.
 */
export type EditKey = typeof ALONE[number] | "born" | `identifier.${string}` | `contact.${string}.${ContactField}`;

/**
 * The form as the clerk has it: what is typed, the parts they changed since
 * it opened, and the parts a press saved since. A part neither changed nor
 * saved since follows the record as it is read again; one saved follows it
 * too, until the clerk changes it once more. A new ID number saved is typed
 * no longer, and is kept apart for the Done message.
 */
export interface CorrectionForm {
  draft: DetailsDraft;
  edited: EditKey[];
  saved: EditKey[];
  idSaved: { type: IdentifierType; value: string } | null;
}

/** The form as it opens on the record. */
export const openedForm = (record: PatientRecord): CorrectionForm => ({ draft: detailsDraft(record), edited: [], saved: [], idSaved: null });

/**
 * `draft` with the parts `keys` holds as typed, and the rest from `rest`; a new ID number and those added stay as
 * typed. An ID number on file in `rest` the draft never showed (added by a press, or at another desk) comes after
 * those it shows, which keep their places.
 */
function taking(draft: DetailsDraft, keys: ReadonlySet<string>, rest: DetailsDraft): DetailsDraft {
  return {
    ...draft,
    ...Object.fromEntries(ALONE.map(field => [field, keys.has(field) ? draft[field] : rest[field]])),
    ...Object.fromEntries(BORN.map(field => [field, keys.has("born") ? draft[field] : rest[field]])),
    ids: [
      ...draft.ids.map((identifier) => {
        const is = rest.ids.find(one => one.id === identifier.id);
        return !is || keys.has(`identifier.${identifier.id}`) ? identifier : is;
      }),
      ...rest.ids.filter(is => !draft.ids.some(one => one.id === is.id)),
    ],
    contacts: draft.contacts.map((contact) => {
      const is = contact.id === null ? undefined : rest.contacts.find(one => one.id === contact.id);
      if (!is)
        return contact;
      return { ...contact, ...Object.fromEntries(CONTACT_FIELDS.map(field => [field, keys.has(`contact.${contact.id}.${field}`) ? contact[field] : is[field]])) };
    }),
  };
}

/**
 * The form as shown, and sent: what the clerk changed as typed, the rest as
 * the record is read now (`now`), so a correction made meanwhile at another
 * desk shows, and is never sent back as it was.
 */
export const shownForm = (form: CorrectionForm, now: DetailsDraft): DetailsDraft => taking(form.draft, new Set(form.edited), now);

/**
 * The form as the clerk changed and saved it since it opened (`opened`):
 * for the Done message to list it all, over several presses. A new ID
 * number saved on an earlier press stands for one, unless another is typed.
 */
export function sinceOpened(form: CorrectionForm, opened: DetailsDraft): DetailsDraft {
  const since = taking(form.draft, new Set([...form.edited, ...form.saved]), opened);
  return form.idSaved && !filled(since.newIdNumber) ? { ...since, newIdType: form.idSaved.type, newIdNumber: form.idSaved.value } : since;
}

/**
 * The record as the form opened (`opened`), with each ID number on file in
 * `now` that it lacks, as first seen: one added at another desk since, or
 * by a press. Kept as the form's start, a correction of it saved by a press
 * that stopped short is still listed in the Done. `opened` itself when
 * there is none.
 */
export function seenSince(opened: PatientRecord, now: PatientRecord): PatientRecord {
  const added = now.identifiers.filter(is => !opened.identifiers.some(was => was.id === is.id));
  return added.length === 0 ? opened : { ...opened, identifiers: [...opened.identifiers, ...added] };
}

/**
 * The words for what the clerk has changed since the form opened (`opened`),
 * for the Done to list it all: an ID number added since, then corrected
 * here, is counted against it as first seen (`seenSince`), or else as the
 * record is read now (`now`).
 */
export function changedSinceOpened(opened: PatientRecord, now: PatientRecord, form: CorrectionForm, today: string): string[] {
  return correction(seenSince(opened, now), sinceOpened(form, detailsDraft(opened)), today).changed;
}

/**
 * The correction sent again with the clerk's word that the number another
 * patient has is still right: the number checked (`confirm`), at its place
 * in the form, or the new one. A number on file names its kind and its
 * number both, so the word applies to the pair checked, never to a half
 * changed meanwhile at another desk, which the API would save unchecked.
 */
export function confirmed(correction: Correction, confirm: { step: "newId" | { identifier: number }; sent: { type: IdentifierType; value: string } }): Correction {
  const { step, sent } = confirm;
  return {
    ...correction,
    ids: correction.ids.map(one => (step !== "newId" && one.at === step.identifier ? { ...one, body: { ...one.body, ...sent, confirmNotDuplicate: true } } : one)),
    newId: correction.newId && step === "newId" ? { ...correction.newId, confirmNotDuplicate: true } : correction.newId,
  };
}

/** The parts a change to the form changes. */
function editsOf(patch: Partial<DetailsDraft>): EditKey[] {
  return Object.keys(patch).flatMap((key) => {
    if ((BORN as readonly string[]).includes(key))
      return ["born" as const];
    return (ALONE as readonly string[]).includes(key) ? [key as typeof ALONE[number]] : [];
  });
}

const withKeys = (known: EditKey[], more: EditKey[]) => [...new Set([...known, ...more])];

/**
 * The form once the clerk changes it (`patch`), as shown (`shown`): a date
 * of birth begun to be changed starts from the one shown, so a part typed
 * keeps the rest of it as read since the form opened.
 */
export function edited(form: CorrectionForm, shown: DetailsDraft, patch: Partial<DetailsDraft>): CorrectionForm {
  const keys = editsOf(patch);
  const born = keys.includes("born") && !form.edited.includes("born") ? Object.fromEntries(BORN.map(field => [field, shown[field]])) : {};
  return { ...form, draft: { ...form.draft, ...born, ...patch }, edited: withKeys(form.edited, keys) };
}

/** The form once the clerk changes the next of kin at `at`: one on file is changed field by field, one added only typed. */
export function contactEdited(form: CorrectionForm, at: number, patch: Partial<ContactDraft>): CorrectionForm {
  const id = form.draft.contacts[at]?.id ?? null;
  const keys = id === null ? [] : CONTACT_FIELDS.filter(field => field in patch).map(field => `contact.${id}.${field}` as const);
  return {
    ...form,
    draft: { ...form.draft, contacts: form.draft.contacts.map((contact, index) => (index === at ? { ...contact, ...patch } : contact)) },
    edited: withKeys(form.edited, keys),
  };
}

/**
 * The form once the clerk changes the ID number on file at `at`, as shown
 * (`shown`): its kind and number are taken together, from those shown when
 * first changed. One the form did not open with is kept in its place too.
 */
export function idEdited(form: CorrectionForm, shown: DetailsDraft, at: number, patch: Partial<Pick<IdDraft, "type" | "value">>): CorrectionForm {
  const from = shown.ids[at];
  if (!from)
    return form;
  const key = `identifier.${from.id}` as const;
  return {
    ...form,
    draft: { ...form.draft, ids: shown.ids.map((identifier, index) => (index === at ? { ...from, ...patch } : form.draft.ids[index] ?? identifier)) },
    edited: withKeys(form.edited, [key]),
  };
}

/** The form with the ID number on file `id` put back: it follows the record again. */
export function idKept(form: CorrectionForm, id: string): CorrectionForm {
  return { ...form, edited: form.edited.filter(key => key !== `identifier.${id}`) };
}

/** The form with the next of kin on file `id` put back: they follow the record again. */
export function contactKept(form: CorrectionForm, id: string): CorrectionForm {
  return { ...form, edited: form.edited.filter(key => !key.startsWith(`contact.${id}.`)) };
}

/** The parts of the form each field of the details saves. */
const SAVES: Partial<Record<keyof DetailsBody, EditKey>> = {
  givenName: "givenName",
  middleNames: "middleNames",
  familyName: "familyName",
  sex: "sex",
  dateOfBirth: "born",
  estimatedAgeYears: "born",
  phone: "phone",
  residence: "residence",
  noIdReason: "noId",
};

/**
 * The form as it was sent, once what a press refused part way saved is
 * known: each part saved is the clerk's no longer, and follows the record,
 * which has it, until they change it again; it keeps the value saved (a
 * phone as printed) for the Done message. Each ID number corrected is as
 * saved, the new ID number is on the record and no longer typed, and each
 * next of kin added is on file by their id, so the next press sends none of
 * it again. Put into the form
 * once, when the refusal comes: what is typed after it stays.
 */
export function afterProgress(form: CorrectionForm, sent: Correction, progress: Progress): CorrectionForm {
  const answer = progress.details && detailsDraft(progress.details);
  const details = answer && sent.details ? Object.keys(sent.details).flatMap(key => SAVES[key as keyof DetailsBody] ?? []) : [];
  const contacts = progress.contacts.flatMap(({ at }) => {
    const id = form.draft.contacts[at]?.id;
    return id ? CONTACT_FIELDS.map(field => `contact.${id}.${field}` as const) : [];
  });
  const identifiers = progress.identifiers.map(({ identifier }) => `identifier.${identifier.id}` as const);
  const saved: EditKey[] = [...details, ...identifiers, ...contacts];
  const keys = new Set(saved);
  return {
    draft: {
      ...form.draft,
      ...(answer && Object.fromEntries(details.flatMap(key => (key === "born" ? BORN : [key as typeof ALONE[number]]).map(field => [field, answer[field]])))),
      ids: form.draft.ids.map((typed, at) => {
        const known = progress.identifiers.find(one => one.at === at)?.identifier;
        return known ? { id: known.id, type: known.type, value: known.value } : typed;
      }),
      ...(progress.idAdded && { newIdNumber: "" }),
      contacts: form.draft.contacts.map((contact, at) => {
        const known = progress.contacts.find(one => one.at === at);
        return known ? contactDraft(known.contact) : contact;
      }),
    },
    edited: form.edited.filter(key => !keys.has(key)),
    saved: withKeys(form.saved, saved),
    idSaved: progress.idAdded && sent.newId ? { type: sent.newId.type, value: sent.newId.value } : form.idSaved,
  };
}

/** Whether a correction changes anything. */
export function changesAnything(change: Correction): boolean {
  return change.details !== null || change.ids.length > 0 || change.newId !== null || change.contacts.length > 0 || change.newContacts.length > 0;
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
  if (typeof request === "object" && "identifier" in request) {
    // The only identity document corrected away, with no reason on file: asked for beside the numbers.
    if (first === "noIdReason")
      return { field: "noId", problem: words.whyNoIdNeeded };
    return { field: `identifiers.${request.identifier}.value`, problem: notAccepted.id };
  }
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

/**
 * A refusal said at the field it is about, in the API's words: an ID number
 * corrected to one this record has already.
 */
export function refusedAt(error: CorrectionRefused): { field: DetailsField; problem: string } | null {
  const { step, refusal } = error;
  if (typeof step === "object" && "identifier" in step && refusal.kind === "refused" && refusal.code === "already_on_file")
    return { field: `identifiers.${step.identifier}.value`, problem: refusal.message };
  return null;
}

/** The kinds of ID number a patient may have added, identity documents first. */
export const ID_TYPES: readonly IdentifierType[] = [...IDENTITY_DOCUMENTS, "sha_number", "client_registry_id", "other"];
