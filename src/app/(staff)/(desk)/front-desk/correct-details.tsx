"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import { TextField } from "@/components/text-field";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { patientKey, searchesKey } from "@/hooks/use-patients";
import { sentBody, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { ApiError, failureText } from "@/lib/api/refusal";
import { ANSWER_WAIT_MS, IDEMPOTENCY_HEADER, putAnswer, unwrapReplayed, type WriteState } from "@/lib/api/repeat-safe";
import {
  addedContact,
  afterProgress,
  asksWhyNoId,
  changedSinceOpened,
  changesAnything,
  confirmed,
  type ContactDraft,
  contactEdited,
  contactKept,
  type Correction,
  correction,
  CorrectionRefused,
  type CorrectionForm,
  type DetailsDraft,
  detailsDraft,
  type DetailsField,
  detailsProblem,
  type DetailsProblems,
  edited,
  emptyContact,
  type IdDraft,
  idEdited,
  type IdentifierType,
  idKept,
  ID_TYPES,
  NO_ID_REASONS,
  openedForm,
  type Progress,
  refusedAt,
  seenSince,
  shownForm,
  type Step,
} from "@/lib/correct-details";
import { businessDate } from "@/lib/dates";
import { dropDraft, keepDraft, keptDraft } from "@/lib/kept-drafts";
import { type FoundPatient, fullName, type PatientRecord } from "@/lib/patients";
import { LIMITS } from "@/lib/registration";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

import { FoundLine } from "./found-line";
import { BirthAndAge, SexChoice } from "./register-patient";

/** A correction as sent: its requests, what changed since the form opened, and the form, to show again as it was. */
interface Correcting extends Resumed {
  patientId: string;
  correction: Correction;
  changed: string[];
}

/**
 * A form shown again (left unsent, or sent and not answered), with the record as the form first opened: what a press
 * refused part way saved is on the record now, and still counts as changed in the Done message of the press that ends it.
 */
interface Resumed {
  form: CorrectionForm;
  opened: PatientRecord;
}

/** What saving led to: the record as it is now, and what changed, in the words the Done message lists. */
export interface Corrected {
  record: PatientRecord;
  changed: string[];
}

/** A number another patient has, as the API said when it was added (`newId`) or an ID number on file corrected to it. */
interface DuplicateCheck {
  step: "newId" | { identifier: number };
  message: string;
  candidates: FoundPatient[];
  sent: { type: IdentifierType; value: string };
}

const words = en.correct;
const action = (patientId: string) => `correct:${patientId}`;

/** The form kept for the patient, dropped: once the two records are marked as one person, say. */
export const dropCorrection = (patientId: string) => dropDraft(action(patientId));

/** What a correction sent, while it waits or after a refusal not yet shown: for the form to open again as it was. */
function sentCorrection(patientId: string): Resumed | null {
  const sent = sentBody<Correcting>(action(patientId));
  return sent && { form: sent.form, opened: sent.opened };
}

/** The number another patient has that a correction was refused for, if that is what `state` holds. */
function duplicateIn(state: WriteState<Correcting, Corrected>): DuplicateCheck | null {
  if (state.kind !== "refused" || !(state.error instanceof CorrectionRefused))
    return null;
  const { refusal, step } = state.error;
  if (refusal.kind !== "refused" || refusal.code !== "possible_duplicate")
    return null;
  const candidates = Array.isArray(refusal.fields.candidates) ? refusal.fields.candidates as FoundPatient[] : [];
  const { correction: sent, form: { draft } } = state.action.body;
  if (step === "newId")
    return sent.newId && { step, message: refusal.message, candidates, sent: { type: sent.newId.type, value: sent.newId.value } };
  if (typeof step !== "object" || !("identifier" in step))
    return null;
  // The number as it was sent: its kind and number both, as the API checked them.
  const corrected = sent.ids.find(one => one.at === step.identifier);
  const typed = draft.ids[step.identifier];
  return corrected && typed ? { step, message: refusal.message, candidates, sent: { type: corrected.body.type ?? typed.type, value: corrected.body.value ?? typed.value.trim() } } : null;
}

/** Whether the number warned of is still the one typed: a change is checked again. */
function stillTyped(duplicate: DuplicateCheck, form: DetailsDraft): boolean {
  const typed = duplicate.step === "newId" ? { type: form.newIdType, value: form.newIdNumber } : form.ids[duplicate.step.identifier];
  return typed !== undefined && typed.type === duplicate.sent.type && typed.value.trim() === duplicate.sent.value;
}

/** The fields a change to the form may have put right. */
function fieldsOf(patch: Partial<DetailsDraft>): string[] {
  return Object.keys(patch).flatMap((key) => {
    if (key === "day" || key === "month" || key === "year" || key === "age")
      return ["dateOfBirth", "age"];
    return key === "newIdType" ? ["newIdNumber"] : [key];
  });
}

/**
 * Correcting a patient's details (board 12), on their word or an ID: the
 * record as a form, filling the patient panel below the name. The form
 * scrolls; Save and Leave as it was stay at the bottom, with what has
 * changed so far.
 *
 * Only what changed is sent, and the API keeps what was there before. A
 * save may be several requests, one press and one key: the details as
 * `<key>.details`, each ID number on file corrected as `<key>.identifier.<n>`,
 * a new ID number as `<key>.id`, each next of kin changed as
 * `<key>.contact.<n>` and each added as `<key>.new.<n>`. Each answer is
 * the record, kept at once, so a refusal part way leaves what was saved on
 * the record; the form then shows it as saved, and the next press sends
 * only the rest. A field the clerk has not changed follows the record as it
 * is read again, so a correction made meanwhile elsewhere is not undone.
 */
export function CorrectDetails({ record, onSaved, onBack, onSamePerson }: {
  record: PatientRecord;
  onSaved: (corrected: Corrected) => void;
  onBack: () => void;
  /** The new ID number is another patient's, and the clerk says they are one person: the two are marked from here. */
  onSamePerson: (other: FoundPatient) => void;
}) {
  const queryClient = useQueryClient();
  const today = businessDate();
  const main = useRef<HTMLButtonElement>(null);
  const fields = useRef<HTMLFieldSetElement>(null);
  const noIdProblem = useId();

  const save = useRepeatSafe<Correcting, Corrected>(action(record.id), async ({ key, body }) => {
    const id = body.patientId;
    const { correction: change } = body;
    const progress: Progress = { details: null, identifiers: [], idAdded: false, contacts: [] };
    const headers = (part: string) => ({ [IDEMPOTENCY_HEADER]: `${key}.${part}` });
    let answered = false;
    // Each answer is the whole record, kept as it comes: a later request refused finds the earlier ones' work on it. A read
    // of it begun before the answer would bring it back as it was: it is stopped first. One given again from the first
    // time its key was sent may be older than a read made since: it is not kept. Once the answers are in, the record is
    // read again: one read while they were awaited may know more than they do. Each request waits for its own answer as
    // long as one write does, so several on a slow connection are not cut short together.
    async function step<Answer extends PatientRecord>(which: Step, call: () => Promise<{ data?: Answer; error?: unknown; response: Response }>): Promise<Answer> {
      let answer: { data: Answer; replayed: boolean };
      try {
        answer = await unwrapReplayed(call());
      }
      catch (error) {
        throw error instanceof ApiError ? new CorrectionRefused(error, which, progress) : error;
      }
      answered = true;
      if (!answer.replayed)
        await putAnswer<PatientRecord>(queryClient, key, patientKey(id), answer.data);
      return answer.data;
    }

    let now: PatientRecord | null = null;
    const { details, newId } = change;
    try {
      if (details) {
        now = await step("details", () => api.PATCH("/patients/{id}", { params: { path: { id } }, body: details, headers: headers("details"), signal: AbortSignal.timeout(ANSWER_WAIT_MS) }));
        progress.details = now;
      }
      const correctId = async ({ at, id: identifierId, body: idChange }: Correction["ids"][number]) => {
        const answer = await step({ identifier: at }, () => api.PATCH("/patients/{id}/identifiers/{identifierId}", { params: { path: { id, identifierId } }, body: idChange, headers: headers(`identifier.${at}`), signal: AbortSignal.timeout(ANSWER_WAIT_MS) }));
        const saved = answer.identifiers.find(known => known.id === identifierId);
        if (saved)
          progress.identifiers.push({ at, identifier: saved });
        now = answer;
      };
      // A document corrected to another kind of number goes last: by then the new number, or another corrected to a
      // document, is on file, as the API needs.
      for (const one of change.ids.filter(one => !one.demotes))
        await correctId(one);
      if (newId) {
        now = await step("newId", () => api.POST("/patients/{id}/identifiers", { params: { path: { id } }, body: newId, headers: headers("id"), signal: AbortSignal.timeout(ANSWER_WAIT_MS) }));
        progress.idAdded = true;
      }
      for (const one of change.ids.filter(one => one.demotes))
        await correctId(one);
      for (const { at, id: contactId, body: contact } of change.contacts) {
        const answer = await step({ contact: at }, () => api.PATCH("/patients/{id}/contacts/{contactId}", { params: { path: { id, contactId } }, body: contact, headers: headers(`contact.${at}`), signal: AbortSignal.timeout(ANSWER_WAIT_MS) }));
        const saved = answer.contacts.find(known => known.id === contactId);
        if (saved)
          progress.contacts.push({ at, contact: saved });
        now = answer;
      }
      for (const { at, body: contact } of change.newContacts) {
        const answer = await step({ contact: at }, () => api.POST("/patients/{id}/contacts", { params: { path: { id } }, body: contact, headers: headers(`new.${at}`), signal: AbortSignal.timeout(ANSWER_WAIT_MS) }));
        const added = addedContact(answer);
        if (added)
          progress.contacts.push({ at, contact: added });
        now = answer;
      }
    }
    finally {
      // A name or number saved shows in the searches on screen, though a later request was refused.
      if (progress.details || progress.idAdded || progress.identifiers.length > 0)
        void queryClient.invalidateQueries({ queryKey: searchesKey });
      if (answered)
        void queryClient.invalidateQueries({ queryKey: patientKey(id), exact: true });
    }
    if (!now)
      throw new Error("A correction was sent with nothing in it");
    return { record: now, changed: body.changed };
  });
  const { state } = save;
  const held = state.kind === "sending" || state.kind === "no_answer";

  // The form, from the record; as it was sent when the panel was left with the save unanswered or refused; or as it was
  // left when the clerk was taken elsewhere before saving.
  const [resumed] = useState(() => sentCorrection(record.id) ?? keptDraft<Resumed>(action(record.id)));
  const [typed, setTyped] = useState<CorrectionForm>(() => resumed?.form ?? openedForm(record));
  // The record as the form first opened, kept with the form: what the clerk has changed since is theirs to send, and the
  // Done message lists it, over several presses, and across the form left and opened again.
  const [opened, setOpened] = useState(() => resumed?.opened ?? record);
  // An ID number added since (at another desk, or by a press) joins it as first seen: corrected here by a press that
  // stopped short, it is still listed against the number it was.
  const openedNow = seenSince(opened, record);
  if (openedNow !== opened)
    setOpened(openedNow);
  // Next of kin and ID numbers on file opened to be changed, by id; one added, or one changed in a form shown again, is
  // open already.
  const [changing, setChanging] = useState<Set<string>>(() => new Set(typed.edited.flatMap(key => (key.startsWith("contact.") ? [key.split(".")[1]] : []))));
  const [changingIds, setChangingIds] = useState<Set<string>>(() => new Set(typed.edited.flatMap(key => (key.startsWith("identifier.") ? [key.slice("identifier.".length)] : []))));
  const [problems, setProblems] = useState<DetailsProblems>({});
  const [refused, setRefused] = useState<string | null>(null);
  const [addingId, setAddingId] = useState(typed.draft.newIdNumber !== "");
  // Bumped each time problems are found, to bring the first into view: some fields sit below the fold.
  const [checked, setChecked] = useState(0);

  useEffect(() => {
    if (checked > 0)
      fields.current?.querySelector("[data-problem]")?.scrollIntoView({ block: "center" });
  }, [checked]);

  useEffect(() => {
    if (state.kind === "no_answer")
      main.current?.focus();
  }, [state.kind]);

  // Saved: acted on here, from the state, whichever press sent it, as the outside tests are. The form kept goes.
  useEffect(() => {
    if (state.kind !== "done")
      return;
    dropDraft(action(record.id));
    onSaved(state.result);
  }, [state, onSaved, record.id]);

  // What the clerk has typed and not saved is kept, for the form to open as they left it if they are taken elsewhere:
  // to another record, or to mark two records as one person. Leave as it was drops it, and so does Done: a form opened
  // on a save answered while the clerk was away is saved, and never kept again, or what it added would be added twice.
  useEffect(() => {
    if (state.kind === "done")
      return;
    if (typed.edited.length > 0 || typed.saved.length > 0 || typed.draft.newIdNumber !== "" || typed.draft.contacts.some(contact => contact.id === null))
      keepDraft(action(record.id), { form: typed, opened } satisfies Resumed);
    else
      dropDraft(action(record.id));
  }, [typed, opened, record.id, state.kind]);

  // What a press refused part way saved is on the record now: put into the form once, as it was sent, whichever screen
  // pressed, so the next press sends only the rest, and what is typed after it stays.
  const [progressShown, setProgressShown] = useState<unknown>(null);
  if (state.kind === "refused" && state.error instanceof CorrectionRefused && state.error !== progressShown) {
    setProgressShown(state.error);
    setTyped(afterProgress(state.action.body.form, state.action.body.correction, state.error.progress));
  }
  // What the clerk has not changed shows the record as read since.
  const form = shownForm(typed, detailsDraft(record));
  const now = correction(record, form, today);
  const duplicate = duplicateIn(state);
  // The other patient's number stands while the number typed is the one checked: a change is checked again.
  const stillChecked = duplicate !== null && stillTyped(duplicate, form);

  function change(patch: Partial<DetailsDraft>) {
    setTyped(edited(typed, form, patch));
    const cleared = fieldsOf(patch);
    setProblems(known => Object.fromEntries(Object.entries(known).filter(([field]) => !cleared.includes(field))));
  }

  function changeContact(at: number, patch: Partial<ContactDraft>) {
    setTyped(contactEdited(typed, at, patch));
    setProblems(known => Object.fromEntries(Object.entries(known).filter(([field]) => !Object.keys(patch).some(key => field === `contacts.${at}.${key}`))));
  }

  function changeId(at: number, patch: Partial<Pick<IdDraft, "type" | "value">>) {
    setTyped(idEdited(typed, form, at, patch));
    setProblems(known => Object.fromEntries(Object.entries(known).filter(([field]) => field !== `identifiers.${at}.value` && !("type" in patch && field === "noId"))));
  }

  /** An ID number on file put back as it is on the record, and closed. */
  function keepId(at: number, id: string) {
    setTyped(idKept(typed, id));
    setChangingIds(known => new Set([...known].filter(open => open !== id)));
    setProblems(known => Object.fromEntries(Object.entries(known).filter(([field]) => field !== `identifiers.${at}.value` && field !== "noId")));
  }

  /** A next of kin on file put back as they are on the record, and closed. */
  function keepContact(at: number, id: string) {
    setTyped(contactKept(typed, id));
    setChanging(known => new Set([...known].filter(open => open !== id)));
    setProblems(known => Object.fromEntries(Object.entries(known).filter(([field]) => !field.startsWith(`contacts.${at}.`))));
  }

  /** Someone added and taken off again: those after them move up, and their problems with them. */
  function removeContact(at: number) {
    setTyped({ ...typed, draft: { ...typed.draft, contacts: typed.draft.contacts.filter((_, index) => index !== at) } });
    setProblems(known => Object.fromEntries(Object.entries(known).filter(([field]) => !field.startsWith("contacts."))));
  }

  /** What the answer to saving means for the form. */
  function answered(ended: WriteState<Correcting, Corrected>) {
    if (ended.kind !== "refused" || duplicateIn(ended))
      return;
    const { error } = ended;
    const atField = error instanceof CorrectionRefused ? refusedAt(error) : null;
    if (atField) {
      setProblems({ [atField.field]: atField.problem });
      setRefused(en.register.checkFields);
      setChecked(times => times + 1);
      return;
    }
    const refusal = error instanceof ApiError ? error.refusal : null;
    if (refusal?.kind === "invalid" && error instanceof CorrectionRefused) {
      const found = refusal.issues.map(issue => detailsProblem(error.step, issue.path)).filter(found => found !== null);
      setProblems(Object.fromEntries(found.map(({ field, problem }) => [field, problem])));
      setRefused(found.length > 0 ? en.register.checkFields : en.errors.invalid);
      setChecked(times => times + 1);
      return;
    }
    setRefused(failureText(error));
  }

  /** Saves the form; `confirm` is the number another patient has, as checked, that the clerk says is still right. */
  async function send(confirm: DuplicateCheck | null = null) {
    setRefused(null);
    if (state.kind === "no_answer") {
      answered(await save.press(state.action.body));
      return;
    }
    if (!now.ok) {
      setProblems(now.problems);
      setRefused(en.register.checkFields);
      setChecked(times => times + 1);
      return;
    }
    setProblems({});
    if (!changesAnything(now.correction)) {
      setRefused(words.nothingToSave);
      return;
    }
    const request = confirm ? confirmed(now.correction, confirm) : now.correction;
    answered(await save.press({ patientId: record.id, correction: request, changed: changedSinceOpened(opened, record, typed, today), form: typed, opened }));
  }

  // "See the marked fields" goes once none is left; a refusal of the API's stays until the next press. One that
  // came while the panel was left, which this form never handled, is shown from the shared state, in general words.
  const shownRefusal = refused !== null
    ? (refused === en.register.checkFields && Object.keys(problems).length === 0 ? null : refused)
    : state.kind === "refused" && duplicate === null ? failureText(state.error) : null;
  const warning = (step: DuplicateCheck["step"]) => duplicate && stillChecked && (step === "newId" ? duplicate.step === "newId" : duplicate.step !== "newId" && duplicate.step.identifier === step.identifier)
    ? <DuplicateWarning duplicate={duplicate} held={held} onSamePerson={onSamePerson} onAnyway={() => void send(duplicate)} />
    : null;

  return (
    <>
      <fieldset ref={fields} disabled={held} aria-label={words.link} className="flex min-h-0 min-w-0 flex-1 flex-col gap-6 overflow-y-auto px-6 py-5 *:max-w-[1040px]">
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-3">
          <TextField label={en.register.givenName} autoComplete="off" maxLength={LIMITS.name} value={form.givenName} onChange={event => change({ givenName: event.target.value })} problem={problems.givenName} />
          <TextField
            label={(
              <>
                {en.register.middleNames}
                {" "}
                <span className="font-normal text-muted-foreground">{en.register.ifAny}</span>
              </>
            )}
            autoComplete="off"
            maxLength={LIMITS.name}
            value={form.middleNames}
            onChange={event => change({ middleNames: event.target.value })}
            problem={problems.middleNames}
          />
          <TextField label={en.register.familyName} autoComplete="off" maxLength={LIMITS.name} value={form.familyName} onChange={event => change({ familyName: event.target.value })} problem={problems.familyName} />
        </div>
        <div className="grid grid-cols-1 items-start gap-x-4 gap-y-6 xl:grid-cols-2">
          <SexChoice value={form.sex} notKnown={record.sex === null} onChange={sex => change({ sex })} problem={problems.sex} />
          <BirthAndAge draft={form} change={change} problems={problems} />
        </div>
        <div className="grid grid-cols-1 items-start gap-x-4 gap-y-6 lg:grid-cols-2">
          <TextField label={en.register.phone} type="tel" autoComplete="off" maxLength={LIMITS.phone} placeholder={en.register.phoneFormats} value={form.phone} onChange={event => change({ phone: event.target.value })} problem={problems.phone} />
          <fieldset className="flex min-w-0 flex-col gap-1.5">
            <legend className="pb-1.5 font-semibold">{words.idNumbers}</legend>
            {form.ids.length === 0
              ? <p className="text-secondary-foreground">{words.noIdOnFile}</p>
              : (
                  <ul className="flex flex-col gap-2">
                    {form.ids.map((identifier, at) => {
                      // Named as on file: the kind typed may be another.
                      const kind = en.patients.documents[record.identifiers.find(known => known.id === identifier.id)?.type ?? identifier.type];
                      const problem = problems[`identifiers.${at}.value`];
                      if (!changingIds.has(identifier.id) && !problem) {
                        return (
                          <li key={identifier.id} className="flex min-h-12 items-center gap-3 rounded-lg border border-border bg-muted py-1 pr-1 pl-3.5">
                            <span className="text-sm text-muted-foreground">{en.patients.documents[identifier.type]}</span>
                            <span className="flex-1 font-semibold">{identifier.value}</span>
                            <Button variant="quiet" aria-label={words.changeId(kind)} onClick={() => setChangingIds(known => new Set([...known, identifier.id]))}>{words.change}</Button>
                          </li>
                        );
                      }
                      return (
                        <li key={identifier.id} className="@container">
                          <fieldset className="flex flex-col gap-3 rounded-lg border border-border p-4">
                            <legend className="px-1 font-semibold">{words.changeId(kind)}</legend>
                            <div className="grid grid-cols-1 items-start gap-3 @md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
                              <label className="flex min-w-0 flex-col gap-1.5">
                                <span className="font-semibold">{words.idType}</span>
                                <select value={identifier.type} onChange={event => changeId(at, { type: event.target.value as IdentifierType })} className="h-12 rounded-lg border border-input bg-card px-3 text-base">
                                  {ID_TYPES.map(type => <option key={type} value={type}>{en.patients.documents[type]}</option>)}
                                </select>
                              </label>
                              <TextField label={words.idNumber} autoComplete="off" required maxLength={LIMITS.idNumber} value={identifier.value} onChange={event => changeId(at, { value: event.target.value })} problem={problem} />
                            </div>
                            {warning({ identifier: at })}
                            <Button variant="link" onClick={() => keepId(at, identifier.id)} className="self-start">{words.keepId(kind)}</Button>
                          </fieldset>
                        </li>
                      );
                    })}
                  </ul>
                )}
            {/* A document added says why there was none: the reason is asked only without one, and is put right, never taken
                off. The only document corrected to another kind of number asks for it. */}
            {asksWhyNoId(form) && (
              <div role="group" aria-label={words.whyNoId} aria-describedby={problems.noId ? noIdProblem : undefined} className="flex flex-wrap gap-2 pt-1">
                {NO_ID_REASONS.map(reason => (
                  <button
                    key={reason}
                    type="button"
                    aria-pressed={form.noId === reason}
                    onClick={() => change({ noId: reason })}
                    className={cn(
                      "min-h-12 rounded-lg border px-4",
                      form.noId === reason ? "border-selected bg-selected font-bold text-primary-foreground" : "border-input bg-card font-semibold text-foreground hover:bg-muted",
                    )}
                  >
                    {reason === "not_carried" ? en.register.notCarried : en.register.noneHeld}
                  </button>
                ))}
                {problems.noId && <p id={noIdProblem} data-problem className="basis-full text-sm font-semibold text-problem-foreground">{problems.noId}</p>}
              </div>
            )}
            {addingId
              ? (
                  <div className="@container flex flex-col gap-3 pt-2">
                    <div className="grid grid-cols-1 items-start gap-3 @md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
                      <label className="flex min-w-0 flex-col gap-1.5">
                        <span className="font-semibold">{words.newIdType}</span>
                        <select value={form.newIdType} onChange={event => change({ newIdType: event.target.value as IdentifierType })} className="h-12 rounded-lg border border-input bg-card px-3 text-base">
                          {ID_TYPES.map(type => <option key={type} value={type}>{en.patients.documents[type]}</option>)}
                        </select>
                      </label>
                      <TextField label={words.newIdNumber} autoComplete="off" autoFocus={form.newIdNumber === ""} maxLength={LIMITS.idNumber} value={form.newIdNumber} onChange={event => change({ newIdNumber: event.target.value })} problem={problems.newIdNumber} />
                    </div>
                    {warning("newId")}
                  </div>
                )
              : <Button variant="link" onClick={() => setAddingId(true)} className="self-start">{words.addId}</Button>}
          </fieldset>
        </div>
        <TextField
          label={(
            <>
              {en.register.residence}
              {" "}
              <span className="font-normal text-muted-foreground">{en.register.ifTheySay}</span>
            </>
          )}
          hint={en.register.residenceHint}
          autoComplete="off"
          maxLength={LIMITS.residence}
          value={form.residence}
          onChange={event => change({ residence: event.target.value })}
          problem={problems.residence}
        />
        <Contacts
          contacts={form.contacts}
          record={record}
          problems={problems}
          isOpen={(contact, at) => contact.id === null || changing.has(contact.id) || Object.keys(problems).some(field => field.startsWith(`contacts.${at}.`))}
          onOpen={id => setChanging(known => new Set([...known, id]))}
          onChange={changeContact}
          onKeep={keepContact}
          onRemove={removeContact}
          onAdd={() => change({ contacts: [...typed.draft.contacts, { ...emptyContact }] })}
        />
      </fieldset>
      <div className="flex flex-none flex-col gap-2 border-t border-border bg-card px-6 py-3.5 shadow-[0_-6px_16px_rgba(15,23,42,0.06)]">
        {state.kind === "no_answer"
          ? (
              <>
                <Alert variant="problem">
                  <AlertTitle>{en.writes.noAnswerTitle}</AlertTitle>
                  <AlertDescription>{en.writes.noAnswer}</AlertDescription>
                </Alert>
                <Button ref={main} onClick={() => void send()}>{words.tryAgain}</Button>
              </>
            )
          : (
              <>
                {shownRefusal && (
                  <Alert variant="problem">
                    <AlertTitle>{en.writes.notDone}</AlertTitle>
                    <AlertDescription>{shownRefusal}</AlertDescription>
                  </Alert>
                )}
                <div className="flex flex-wrap gap-3">
                  <Button ref={main} disabled={held} onClick={() => void send()} className="flex-[999_1_300px]">
                    {state.kind === "sending" ? words.saving : words.save}
                  </Button>
                  <Button
                    variant="second"
                    disabled={held}
                    onClick={() => {
                      dropDraft(action(record.id));
                      onBack();
                    }}
                    className="flex-[1_1_240px]"
                  >
                    {words.leave}
                  </Button>
                </div>
                <p className="text-sm text-muted-foreground">{now.changed.length > 0 ? words.changed(now.changed) : words.nothingYet}</p>
              </>
            )}
      </div>
    </>
  );
}

/**
 * Another patient has the number added, or an ID number on file corrected
 * to: the clerk marks the two as one person, or says it is still right.
 */
function DuplicateWarning({ duplicate, held, onSamePerson, onAnyway }: {
  duplicate: DuplicateCheck;
  held: boolean;
  onSamePerson: (other: FoundPatient) => void;
  onAnyway: () => void;
}) {
  return (
    <Alert variant="caution" role="alert">
      <div className="flex flex-col gap-3">
        <AlertTitle>{words.duplicateTitle}</AlertTitle>
        <AlertDescription>{duplicate.message}</AlertDescription>
        {duplicate.candidates.map(candidate => (
          <div key={candidate.id} className="flex flex-col gap-2 rounded-lg border border-caution-border bg-card p-3.5 text-foreground">
            <span className="flex flex-col gap-0.5">
              <span className="font-bold">{fullName(candidate)}</span>
              <FoundLine patient={candidate} />
            </span>
            <Button variant="quiet" disabled={held} onClick={() => onSamePerson(candidate)} className="self-start">{words.sameInstead}</Button>
          </div>
        ))}
        <Button variant="quiet" disabled={held} onClick={onAnyway} className="self-start border-caution-border text-caution-foreground">
          {duplicate.step === "newId" ? words.addAnyway : words.correctAnyway}
        </Button>
      </div>
    </Alert>
  );
}

/**
 * The next of kin and guardians on file, a row each, with Change; a row
 * opened to be changed, or someone added, becomes their fields in place.
 */
function Contacts({ contacts, record, problems, isOpen, onOpen, onChange, onKeep, onRemove, onAdd }: {
  contacts: ContactDraft[];
  record: PatientRecord;
  problems: DetailsProblems;
  isOpen: (contact: ContactDraft, at: number) => boolean;
  onOpen: (id: string) => void;
  onChange: (at: number, patch: Partial<ContactDraft>) => void;
  onKeep: (at: number, id: string) => void;
  onRemove: (at: number) => void;
  onAdd: () => void;
}) {
  const problem = (at: number, field: keyof ContactDraft) => problems[`contacts.${at}.${field}` as DetailsField];
  const onFileName = (id: string | null) => record.contacts.find(known => known.id === id)?.name ?? "";
  return (
    <section aria-labelledby="contacts-title" className="flex flex-col gap-3 border-t border-secondary pt-5">
      <h2 id="contacts-title" className="text-lg font-semibold">{words.contacts}</h2>
      {contacts.length === 0
        ? <p className="text-secondary-foreground">{words.nobodyOnFile}</p>
        : (
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-b border-border text-sm text-muted-foreground">
                  <th scope="col" className="py-2 pr-4 font-semibold">{words.contactName}</th>
                  <th scope="col" className="py-2 pr-4 font-semibold">{words.whoTheyAre}</th>
                  <th scope="col" className="py-2 pr-4 font-semibold">{words.contactPhone}</th>
                  <th scope="col" className="py-2"><span className="sr-only">{words.change}</span></th>
                </tr>
              </thead>
              <tbody>
                {contacts.map((contact, at) => {
                  // Someone added has no id until saved; they are only ever added at the end, or removed.
                  const key = contact.id ?? `new-${at}`;
                  if (!isOpen(contact, at)) {
                    return (
                      <tr key={key} className="border-b border-secondary">
                        <td className="py-2 pr-4">{contact.name}</td>
                        <td className="py-2 pr-4">{contact.relationship}</td>
                        <td className="py-2 pr-4">{contact.phone}</td>
                        <td className="py-2 text-right">
                          <Button variant="quiet" aria-label={words.changeContact(contact.name)} onClick={() => contact.id && onOpen(contact.id)}>{words.change}</Button>
                        </td>
                      </tr>
                    );
                  }
                  return (
                    <tr key={key} className="border-b border-secondary">
                      <td colSpan={4} className="py-3">
                        <fieldset className="flex flex-col gap-3 rounded-lg border border-border p-4">
                          <legend className="px-1 font-semibold">{contact.id === null ? words.newContact : words.changeContact(onFileName(contact.id))}</legend>
                          <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
                            <TextField label={words.contactName} autoComplete="off" maxLength={LIMITS.name} value={contact.name} onChange={event => onChange(at, { name: event.target.value })} problem={problem(at, "name")} />
                            <TextField label={words.whoTheyAre} hint={en.register.relationshipHint} autoComplete="off" maxLength={LIMITS.relationship} value={contact.relationship} onChange={event => onChange(at, { relationship: event.target.value })} problem={problem(at, "relationship")} />
                            <TextField label={words.contactPhone} type="tel" autoComplete="off" maxLength={LIMITS.phone} placeholder={en.register.phoneFormats} value={contact.phone} onChange={event => onChange(at, { phone: event.target.value })} problem={problem(at, "phone")} />
                            <TextField label={words.contactId} autoComplete="off" maxLength={LIMITS.idNumber} value={contact.idNumber} onChange={event => onChange(at, { idNumber: event.target.value })} problem={problem(at, "idNumber")} />
                          </div>
                          {contact.id === null
                            ? <Button variant="link" onClick={() => onRemove(at)} className="self-start">{words.removeNew}</Button>
                            : <Button variant="link" onClick={() => contact.id && onKeep(at, contact.id)} className="self-start">{words.keepContact(onFileName(contact.id))}</Button>}
                        </fieldset>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
      <Button variant="link" onClick={onAdd} className="self-start">{words.addContact}</Button>
    </section>
  );
}
