"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import { Foot, HowItWorks, Pressed, showFirstProblem } from "@/components/desk-panel";
import { ReasonChoice } from "@/components/reason-choice";
import { TextField } from "@/components/text-field";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useBusinessDate } from "@/hooks/use-business-date";
import { appointmentsKey, useServicePoints } from "@/hooks/use-desk";
import { patientAppointmentsKey, patientKey, usePatientAppointments } from "@/hooks/use-patients";
import { hasAction, useAwaited, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { apiNow } from "@/lib/api/clock";
import { failureText, unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, putAnswer, readAfresh, unwrapReplayed, waitingIn } from "@/lib/api/repeat-safe";
import {
  type Appointment,
  type AppointmentDone,
  appointmentLine,
  bookableClinics,
  type BookBody,
  bookBody,
  type BookDraft,
  type BookProblems,
  CANCEL_REASONS,
  changeable,
  type ChangeBody,
  changeBody,
  type ChangeDraft,
  type ChangeProblems,
  chosenDay,
  dayBounds,
  type DayPick,
  EMPTY_BOOKING,
  heldPick,
  NO_DAY,
  NOTE_MAX,
  standing,
  WHENS,
} from "@/lib/appointments";
import { printedWeekday } from "@/lib/dates";
import { dropDraft, keepDraft, keptDraft } from "@/lib/kept-drafts";
import { type PatientRecord } from "@/lib/patients";
import { printedPhone } from "@/lib/phone";
import { NO_REASON } from "@/lib/reasons";
import { en } from "@/strings/en";

const words = en.appointments;

/** The form, kept for the patient until it is sent or left: being taken to another record, or to correct the phone, loses none of it. */
interface AppointmentsDraft {
  book: BookDraft;
  /** The appointment being moved or cancelled, if one is. */
  change: ChangeDraft | null;
}

const EMPTY: AppointmentsDraft = { book: EMPTY_BOOKING, change: null };

const draftName = (patientId: string) => `appointments:${patientId}`;
const bookAction = (patientId: string) => `book:${patientId}`;
const textsAction = (patientId: string) => `texts:${patientId}`;
const changeAction = (appointmentId: string) => `appointment:${appointmentId}`;

/**
 * Whether the patient's appointments have a write waiting for its answer,
 * or an answer no screen has shown: for the panel to open them again.
 */
export function appointmentsPending(patientId: string): boolean {
  const kept = keptDraft<AppointmentsDraft>(draftName(patientId));
  return hasAction(bookAction(patientId)) || hasAction(textsAction(patientId)) || (kept?.change != null && hasAction(changeAction(kept.change.appointment.id)));
}

/**
 * A patient's appointments (board 12b): those booked, latest day first,
 * each still booked moved or cancelled from its own form; and a new one
 * booked at a clinic for a day, with no time, since clinics are first come,
 * first served. The front desk checks the phone number with the patient,
 * and asks about reminder texts once: the answer is saved as it is pressed,
 * for a review the doctor booked as for one booked here.
 *
 * Each write is repeat-safe: with no answer, what was sent is held and the
 * only way on is Try again.
 */
export function Appointments({ record, saved, onDone, onBack, onCorrect }: {
  record: PatientRecord;
  /** What a correction made from here saved, for its Done. */
  saved: string[] | null;
  onDone: (done: AppointmentDone) => void;
  onBack: () => void;
  /** The phone number is wrong, or there is none: Correct the details opens, and comes back here. */
  onCorrect: () => void;
}) {
  const [draft, setDraft] = useState<AppointmentsDraft>(() => keptDraft<AppointmentsDraft>(draftName(record.id)) ?? EMPTY);
  useEffect(() => {
    if (draft.change === null && draft.book === EMPTY_BOOKING)
      dropDraft(draftName(record.id));
    else
      keepDraft(draftName(record.id), draft);
  }, [draft, record.id]);

  function back() {
    dropDraft(draftName(record.id));
    onBack();
  }

  if (draft.change) {
    return (
      <ChangeAppointment
        key={draft.change.appointment.id}
        patientId={record.id}
        draft={draft.change}
        onDraft={change => setDraft(known => ({ ...known, change }))}
        onDone={onDone}
        onBack={() => setDraft(known => ({ ...known, change: null }))}
      />
    );
  }
  return (
    <BookAppointment
      record={record}
      saved={saved}
      draft={draft.book}
      onDraft={book => setDraft(known => ({ ...known, book }))}
      onChange={appointment => setDraft(known => ({ ...known, change: { appointment, how: "move", pick: NO_DAY, reason: NO_REASON } }))}
      onDone={onDone}
      onBack={back}
      onCorrect={onCorrect}
    />
  );
}

/** The problem shown under a group of choices, read out with them. */
function ChoiceProblem({ id, text }: { id: string; text: string | undefined }) {
  return text ? <p id={id} data-problem className="text-sm font-semibold text-problem-foreground">{text}</p> : null;
}

function BookAppointment({ record, saved, draft, onDraft, onChange, onDone, onBack, onCorrect }: {
  record: PatientRecord;
  saved: string[] | null;
  draft: BookDraft;
  onDraft: (draft: BookDraft) => void;
  onChange: (appointment: Appointment) => void;
  onDone: (done: AppointmentDone) => void;
  onBack: () => void;
  onCorrect: () => void;
}) {
  const queryClient = useQueryClient();
  const today = useBusinessDate();
  const points = useServicePoints();
  const clinics = points.data ? bookableClinics(points.data) : null;
  const id = useId();
  const work = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLButtonElement>(null);
  const [problems, setProblems] = useState<BookProblems>({});
  // Each press that finds something to put right shows the first of it.
  const [tries, setTries] = useState(0);

  const book = useRepeatSafe<BookBody, AppointmentDone>(bookAction(record.id), async ({ key, body }, signal) => {
    const booked = await unwrap(api.POST("/appointments", { body: { patientId: body.patientId, servicePointId: body.servicePointId, date: body.date }, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
    // The patient's list and that day's bookings, the desk's own for today, are read again when next shown.
    void queryClient.invalidateQueries({ queryKey: patientAppointmentsKey(body.patientId), exact: true });
    void queryClient.invalidateQueries({ queryKey: appointmentsKey(booked.date), exact: true });
    return { how: "booked", clinic: body.clinic, date: booked.date, texts: body.texts };
  });
  const { state } = book;
  const waiting = waitingIn(state);
  const held = waiting !== null;
  // An answer about texts not saved yet is waited for: the Done says the one saved.
  const textsAwaited = useAwaited(textsAction(record.id));

  // An answer that came while the clerk was away is shown once they are back, as one that comes now is. The form kept goes.
  useEffect(() => {
    if (state.kind !== "done")
      return;
    dropDraft(draftName(record.id));
    onDone(state.result);
  }, [state, onDone, record.id]);
  // The button that pressed may be gone once an answer comes: the main one takes the keyboard's place.
  useEffect(() => {
    if (state.kind === "no_answer" || state.kind === "refused")
      main.current?.focus();
  }, [state.kind]);
  useEffect(() => {
    if (tries > 0)
      showFirstProblem(work.current);
  }, [tries]);

  function change(next: Partial<BookDraft>, put: keyof BookProblems) {
    onDraft({ ...draft, ...next });
    setProblems(known => ({ ...known, [put]: undefined }));
  }

  async function press() {
    if (waiting) {
      await book.press(waiting.body);
      return;
    }
    const built = bookBody(draft, record, clinics ?? [], today, textsAwaited, apiNow());
    if (!built.ok) {
      setProblems(built.problems);
      setTries(count => count + 1);
      return;
    }
    setProblems({});
    await book.press(built.body);
  }

  const clinic = clinics?.find(known => known.id === draft.clinicId);
  const day = chosenDay(draft.pick, today);
  const pressFor = (body: { date: string; clinic: string }) => words.press(printedWeekday(body.date, today), body.clinic);
  const label = waiting ? pressFor(waiting.body) : clinic && "day" in day ? pressFor({ date: day.day, clinic: clinic.name }) : words.pressNone;

  return (
    <>
      <div ref={work} className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
        {saved && (
          <Alert variant="done">
            <AlertTitle>{en.correct.saved(saved)}</AlertTitle>
          </Alert>
        )}
        <div className="@container">
          <div className="grid gap-x-8 gap-y-6 @3xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
            <BookedList patientId={record.id} given={record.givenName} today={today} held={held} onChange={onChange} />
            <section aria-labelledby={`${id}-book`} className="flex min-w-0 flex-col gap-5">
              <h2 id={`${id}-book`} className="text-lg font-semibold">{words.bookTitle}</h2>
              <fieldset disabled={held} className="flex min-w-0 flex-col">
                <legend className="pb-2.5 font-semibold">{words.clinic}</legend>
                {clinics
                  ? clinics.length === 0
                    ? <p className="text-secondary-foreground">{words.noClinics}</p>
                    : (
                        <div className="flex flex-wrap gap-2">
                          {clinics.map(known => (
                            <Pressed key={known.id} pressed={known.id === draft.clinicId} describedBy={problems.clinic ? `${id}-clinic` : undefined} onClick={() => change({ clinicId: known.id }, "clinic")}>
                              {known.name}
                            </Pressed>
                          ))}
                        </div>
                      )
                  : points.isError
                    ? (
                        <Alert variant="problem">
                          <AlertDescription>{failureText(points.error)}</AlertDescription>
                          <Button variant="link" className="self-start" onClick={() => void points.refetch()}>{en.errors.tryAgain}</Button>
                        </Alert>
                      )
                    : <p role="status" className="text-muted-foreground">{words.clinicsChecking}</p>}
                <ChoiceProblem id={`${id}-clinic`} text={problems.clinic} />
              </fieldset>
              <DayChoice legend={words.when} pick={draft.pick} sent={waiting?.body.date ?? null} today={today} problem={problems.day} onChange={pick => change({ pick }, "day")} />
              {record.phone
                ? (
                    <fieldset disabled={held} className="flex min-w-0 flex-col">
                      <legend className="pb-2.5 font-semibold">{words.phoneQuestion(printedPhone(record.phone), record.givenName)}</legend>
                      <div className="flex flex-wrap gap-2">
                        <Pressed pressed={draft.phoneChecked === record.phone} describedBy={problems.phone ? `${id}-phone` : undefined} onClick={() => change({ phoneChecked: record.phone }, "phone")}>
                          {words.phoneRight}
                        </Pressed>
                        <Button variant="quiet" className="min-h-12 px-[22px]" onClick={onCorrect}>{words.phoneChange}</Button>
                      </div>
                      <ChoiceProblem id={`${id}-phone`} text={problems.phone} />
                    </fieldset>
                  )
                : (
                    <div className="flex flex-wrap items-center gap-x-3">
                      <p className="text-secondary-foreground">{words.noPhone(record.givenName)}</p>
                      {!held && <Button variant="link" onClick={onCorrect}>{words.addPhone}</Button>}
                    </div>
                  )}
              {record.phone && <TextsAnswer record={record} problem={problems.texts} held={held} onAnswered={() => setProblems(known => ({ ...known, texts: undefined }))} />}
              <HowItWorks lines={words.how} />
            </section>
          </div>
        </div>
      </div>
      <Foot>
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
        <div className="flex flex-wrap gap-3">
          <Button ref={main} disabled={state.kind === "sending"} onClick={() => void press()} className="flex-[999_1_300px]">
            {state.kind === "sending" ? words.booking : state.kind === "no_answer" ? words.tryAgain(label) : label}
          </Button>
          {!held && <Button variant="second" onClick={onBack} className="flex-[1_1_240px]">{words.back}</Button>}
        </div>
        <p className="text-sm text-muted-foreground">{words.under}</p>
      </Foot>
    </>
  );
}

/** The patient's appointments, latest day first, read as they are opened. */
function BookedList({ patientId, given, today, held, onChange }: {
  patientId: string;
  given: string;
  today: string;
  held: boolean;
  onChange: (appointment: Appointment) => void;
}) {
  const id = useId();
  const list = usePatientAppointments(patientId);
  const shown = list.data?.appointments;
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-2.5">
      <h2 id={id} className="text-lg font-semibold">{words.listTitle(given)}</h2>
      {shown
        ? shown.length === 0
          ? <p className="text-secondary-foreground">{words.none(given)}</p>
          : (
              <ul className="flex flex-col">
                {shown.map(appointment => (
                  <li key={appointment.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-secondary py-2.5">
                    <span className="flex min-w-0 flex-col">
                      <span className="font-semibold">{printedWeekday(appointment.date, today)}</span>
                      <span className="text-sm text-secondary-foreground">{appointmentLine(appointment)}</span>
                      <span className="text-sm text-muted-foreground">{standing(appointment, today)}</span>
                    </span>
                    {changeable(appointment) && <Button variant="quiet" disabled={held} onClick={() => onChange(appointment)}>{words.moveOrCancel}</Button>}
                  </li>
                ))}
              </ul>
            )
        : !list.isError && <p role="status" className="text-muted-foreground">{words.checking}</p>}
      {list.data && list.data.total > list.data.appointments.length && <p className="text-sm text-muted-foreground">{words.latest(list.data.appointments.length, list.data.total)}</p>}
      {/* A read that failed says so, beside the list last read when there is one. */}
      {list.isError && (
        <Alert variant="problem">
          <AlertDescription>{words.readFailed(failureText(list.error))}</AlertDescription>
          <Button variant="link" className="self-start" onClick={() => void list.refetch()}>{en.errors.tryAgain}</Button>
        </Alert>
      )}
    </section>
  );
}

/**
 * When: a day in one press, or Another day, typed or chosen from the
 * calendar. The day chosen is said in words. Held for its answer (`sent`),
 * it shows the day sent, though midnight has moved the day chosen on since.
 */
function DayChoice({ legend, pick: chosen, sent, today, problem, onChange }: {
  legend: string;
  pick: DayPick;
  sent: string | null;
  today: string;
  problem: string | undefined;
  onChange: (pick: DayPick) => void;
}) {
  const id = useId();
  const held = sent !== null;
  const pick = sent === null ? chosen : heldPick(chosen, sent, today);
  const day = chosenDay(pick, today);
  const said = sent ?? ("day" in day ? day.day : null);
  const bounds = dayBounds(today);
  const typed = pick.when === "another";
  return (
    <fieldset disabled={held} className="flex min-w-0 flex-col gap-2.5">
      <legend className="pb-2.5 font-semibold">{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {WHENS.map(when => (
          <Pressed
            key={when}
            pressed={pick.when === when}
            describedBy={problem && !typed ? `${id}-problem` : undefined}
            // Another day starts from the day pressed before it, to be moved on from.
            onClick={() => onChange(when === "another" && !typed ? { when, day: "day" in day ? day.day : "" } : { ...pick, when })}
          >
            {words.whens[when]}
          </Pressed>
        ))}
      </div>
      {typed && (
        <TextField type="date" label={words.day} min={bounds.min} max={bounds.max} value={pick.day} problem={problem} onChange={event => onChange({ ...pick, day: event.target.value })} className="w-64" />
      )}
      {said !== null && <p aria-live="polite" className="text-lg font-semibold">{printedWeekday(said, today)}</p>}
      {!typed && <ChoiceProblem id={`${id}-problem`} text={problem} />}
    </fieldset>
  );
}

/**
 * Whether the patient wants reminder texts, saved as it is pressed: asked
 * once, and changed here when they say otherwise. The API needs the answer
 * before a first booking at the desk.
 */
function TextsAnswer({ record, problem, held, onAnswered }: {
  record: PatientRecord;
  problem: string | undefined;
  held: boolean;
  onAnswered: () => void;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const texts = useRepeatSafe<{ patientId: string; wanted: boolean }, boolean>(textsAction(record.id), async ({ key, body }, signal) => {
    const { data, replayed } = await unwrapReplayed(api.PUT("/patients/{id}/sms-reminders", { params: { path: { id: body.patientId } }, body: { wanted: body.wanted }, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
    // The record takes the answer. One given again, from the first time the key was sent, may be older than a read made
    // since: the record is read afresh instead, before the answer stands, so the Yes or No it shows meanwhile is never
    // taken for the one saved, and the Saved says the record's. A read with no answer leaves the answer awaited too: Try
    // again sends the same key, answered the same way, and reads again. An answer at a facility the tab has left reads
    // nothing here.
    if (!replayed) {
      await putAnswer<PatientRecord>(queryClient, key, patientKey(body.patientId), known => known && { ...known, smsReminders: data.smsReminders });
      return data.smsReminders;
    }
    const fresh = await readAfresh(queryClient, key, patientKey(body.patientId), () => unwrap(api.GET("/patients/{id}", { params: { path: { id: body.patientId } }, signal })));
    return fresh?.smsReminders ?? data.smsReminders;
  });
  const { state } = texts;
  const waiting = waitingIn(state);
  // What was sent stands while it waits; else the answer on the record.
  const answer = waiting ? waiting.body.wanted : record.smsReminders;

  function press(wanted: boolean) {
    if (wanted === record.smsReminders)
      return;
    onAnswered();
    void texts.press({ patientId: record.id, wanted });
  }

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <fieldset disabled={held || waiting !== null} aria-describedby={`${id}-hint`} className="flex min-w-0 flex-col">
        <legend className="pb-2.5 font-semibold">{words.texts(record.givenName)}</legend>
        <div className="flex flex-wrap gap-2">
          {([true, false] as const).map(wanted => (
            <Pressed key={String(wanted)} pressed={answer === wanted} describedBy={problem ? `${id}-problem` : undefined} onClick={() => press(wanted)}>
              {wanted ? words.textsYes : words.textsNo}
            </Pressed>
          ))}
        </div>
      </fieldset>
      <p id={`${id}-hint`} className="text-sm text-muted-foreground">{words.textsHint}</p>
      {state.kind === "sending" && <p role="status" className="text-sm text-muted-foreground">{words.textsSaving}</p>}
      {state.kind === "done" && <p role="status" className="text-sm font-semibold">{words.textsSaved(state.result)}</p>}
      {state.kind === "no_answer" && (
        <Alert variant="problem">
          <AlertTitle>{en.writes.noAnswerTitle}</AlertTitle>
          <AlertDescription>{en.writes.noAnswer}</AlertDescription>
          <Button variant="quiet" className="self-start" disabled={held} onClick={() => void texts.press(state.action.body)}>{words.tryAgainTexts(state.action.body.wanted)}</Button>
        </Alert>
      )}
      {state.kind === "refused" && (
        <Alert variant="problem">
          <AlertTitle>{en.writes.notDone}</AlertTitle>
          <AlertDescription>{failureText(state.error)}</AlertDescription>
        </Alert>
      )}
      <ChoiceProblem id={`${id}-problem`} text={problem} />
    </div>
  );
}

/**
 * One appointment still booked, moved to another day or cancelled with a
 * reason: one press, repeat-safe, the form held as it was sent until an
 * answer comes.
 */
function ChangeAppointment({ patientId, draft, onDraft, onDone, onBack }: {
  patientId: string;
  draft: ChangeDraft;
  onDraft: (draft: ChangeDraft) => void;
  onDone: (done: AppointmentDone) => void;
  onBack: () => void;
}) {
  const queryClient = useQueryClient();
  const today = useBusinessDate();
  const id = useId();
  const work = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLButtonElement>(null);
  const [problems, setProblems] = useState<ChangeProblems>({});
  const [tries, setTries] = useState(0);
  const { appointment } = draft;

  const change = useRepeatSafe<ChangeBody, AppointmentDone>(changeAction(appointment.id), async ({ key, body }, signal) => {
    const headers = { [IDEMPOTENCY_HEADER]: key };
    const path = { id: body.appointment.id };
    const clinic = body.appointment.servicePoint.name;
    const changed = body.how === "move"
      ? await unwrap(api.POST("/appointments/{id}/move", { params: { path }, body: { date: body.date }, headers, signal }))
      : await unwrap(api.POST("/appointments/{id}/cancel", { params: { path }, body: { reason: body.reason }, headers, signal }));
    // The patient's list, and the bookings of the day it was on and of the day it is on now, are read again when next shown.
    void queryClient.invalidateQueries({ queryKey: patientAppointmentsKey(patientId), exact: true });
    void queryClient.invalidateQueries({ queryKey: appointmentsKey(body.appointment.date), exact: true });
    void queryClient.invalidateQueries({ queryKey: appointmentsKey(changed.date), exact: true });
    return body.how === "move" ? { how: "moved", clinic, date: changed.date } : { how: "cancelled", clinic, date: changed.date };
  });
  const { state } = change;
  const waiting = waitingIn(state);
  const held = waiting !== null;

  // The change is done, and goes; a booking begun beside it stays, for the appointments to open as it was left.
  useEffect(() => {
    if (state.kind !== "done")
      return;
    const kept = keptDraft<AppointmentsDraft>(draftName(patientId));
    if (kept && kept.book !== EMPTY_BOOKING)
      keepDraft(draftName(patientId), { ...kept, change: null });
    else
      dropDraft(draftName(patientId));
    onDone(state.result);
  }, [state, onDone, patientId]);
  useEffect(() => {
    if (state.kind === "no_answer" || state.kind === "refused")
      main.current?.focus();
  }, [state.kind]);
  useEffect(() => {
    if (tries > 0)
      showFirstProblem(work.current);
  }, [tries]);

  async function press() {
    if (waiting) {
      await change.press(waiting.body);
      return;
    }
    const built = changeBody(draft, today);
    if (!built.ok) {
      setProblems(built.problems);
      setTries(count => count + 1);
      return;
    }
    setProblems({});
    await change.press(built.body);
  }

  // What was sent stands while it waits.
  const how = waiting?.body.how ?? draft.how;
  const day = chosenDay(draft.pick, today);
  const pressFor = (body: ChangeBody | null) => {
    if (body)
      return body.how === "move" ? words.pressMove(printedWeekday(body.date, today)) : words.pressCancel;
    if (how === "cancel")
      return words.pressCancel;
    return "day" in day && day.day !== appointment.date ? words.pressMove(printedWeekday(day.day, today)) : words.pressMoveNone;
  };
  const label = pressFor(waiting?.body ?? null);

  return (
    <>
      <div ref={work} className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-5 *:max-w-[1040px]">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3.5">
          <div>
            <dt className="text-sm text-muted-foreground">{words.theAppointment}</dt>
            <dd className="font-semibold">{printedWeekday(appointment.date, today)}</dd>
          </div>
          <div>
            <dt className="text-sm text-muted-foreground">{words.where}</dt>
            <dd className="font-semibold">{appointmentLine(appointment)}</dd>
          </div>
        </dl>
        <fieldset disabled={held} className="flex min-w-0 flex-col">
          <legend className="pb-2.5 text-lg font-semibold">{words.what}</legend>
          <div className="flex flex-wrap gap-2">
            {(["move", "cancel"] as const).map(choice => (
              <Pressed
                key={choice}
                pressed={how === choice}
                describedBy={problems.how ? `${id}-how` : undefined}
                onClick={() => {
                  onDraft({ ...draft, how: choice });
                  setProblems({});
                }}
              >
                {words.changes[choice]}
              </Pressed>
            ))}
          </div>
          <ChoiceProblem id={`${id}-how`} text={problems.how} />
        </fieldset>
        {how === "move" && (
          <DayChoice
            legend={words.moveTo}
            pick={draft.pick}
            sent={waiting?.body.how === "move" ? waiting.body.date : null}
            today={today}
            problem={problems.day}
            onChange={(pick) => {
              onDraft({ ...draft, pick });
              setProblems({});
            }}
          />
        )}
        {how === "cancel" && (
          <ReasonChoice
            legend={words.why}
            options={CANCEL_REASONS}
            pick={draft.reason}
            noteLabel={words.note}
            noteHint={words.noteHint}
            noteMax={NOTE_MAX}
            problem={problems.reason && { kind: problems.reason, text: problems.reason === "choose" ? words.chooseWhy : words.say }}
            held={held}
            onChange={(reason) => {
              onDraft({ ...draft, reason });
              setProblems({});
            }}
          />
        )}
      </div>
      <Foot>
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
        <div className="flex flex-wrap gap-3">
          <Button ref={main} disabled={state.kind === "sending"} onClick={() => void press()} className="flex-[999_1_300px]">
            {state.kind === "sending" ? words.changing : state.kind === "no_answer" ? words.tryAgain(label) : label}
          </Button>
          {!held && <Button variant="second" onClick={onBack} className="flex-[1_1_240px]">{words.backToList}</Button>}
        </div>
        <p className="text-sm text-muted-foreground">{how === "cancel" ? words.underCancel : words.underMove}</p>
      </Foot>
    </>
  );
}
