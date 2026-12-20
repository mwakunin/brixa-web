"use client";

import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import type { paths } from "@/lib/api/schema";

import { TextField } from "@/components/text-field";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useDebounced } from "@/hooks/use-debounced";
import { patientKey, SEARCH_MAX_LENGTH, SEARCH_MIN_LENGTH, searchesKey, usePatientSearch } from "@/hooks/use-patients";
import { sentBody, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { failureText } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, madeHere, putAnswer, unwrapReplayed, waitingIn } from "@/lib/api/repeat-safe";
import { chosenFacilityId } from "@/lib/facility";
import { dropDraft, keepDraft, keptDraft } from "@/lib/kept-drafts";
import { type FoundPatient, fullName, type PatientRecord } from "@/lib/patients";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

import { FoundLine } from "./found-line";
import { TYPING_PAUSE_MS } from "./patient-search";

/** The two records once marked: the one kept, and the one marked as the same person as it. */
export type Marked = paths["/patients/{id}/same-person"]["post"]["responses"][200]["content"]["application/json"];
type RecordRef = Marked["kept"];

/**
 * The searches on screen say at once which record a record marked leads to, or that it leads to none now, while they
 * are asked again: a row read before the answer would open the record it led to before.
 */
async function rowsSay(queryClient: QueryClient, key: string, id: string, sameAs: FoundPatient["sameAs"]) {
  // Only at the facility the action was made at, as with any answer (`putAnswer`).
  if (!madeHere(key))
    return;
  await queryClient.cancelQueries({ queryKey: searchesKey });
  if (madeHere(key))
    queryClient.setQueriesData<FoundPatient[]>({ queryKey: searchesKey }, rows => rows?.map(row => (row.id === id ? { ...row, sameAs } : row)));
}

interface Marking {
  patientId: string;
  other: FoundPatient;
}

interface Undoing {
  markedId: string;
  reason: string;
}

const words = en.samePerson;
const markAction = (patientId: string) => `same-person:${patientId}`;
const undoAction = (markedId: string) => `undo-same:${markedId}`;
const REASON = { min: 3, max: 500 } as const;

/**
 * A patient registered twice (decided in the second walkthrough): the
 * clerk finds the other record, and the two are marked as one person. The
 * API keeps the older, whichever the clerk starts from; searches then lead
 * to it, and no visit or booking starts on the other. Joining the two
 * records is the administrator's, later.
 *
 * It fills the patient panel below the name, as the outside tests do.
 */
export function SamePerson({ record, chosen: first, onMarked, onBack }: {
  record: PatientRecord;
  /** The other record, when the clerk came here from a number it has. */
  chosen: FoundPatient | null;
  onMarked: (marked: Marked) => void;
  onBack: () => void;
}) {
  const queryClient = useQueryClient();
  const main = useRef<HTMLButtonElement>(null);
  const mark = useRepeatSafe<Marking, Marked>(markAction(record.id), async ({ key, body }, signal) => {
    const { data: marked, replayed } = await unwrapReplayed(api.POST("/patients/{id}/same-person", { params: { path: { id: body.patientId } }, body: { otherPatientId: body.other.id }, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
    // The record marked now says which is kept, and searches say so too, at once; then both are asked again, as one read
    // while the answer was awaited may know more than it does (the mark undone elsewhere). A read of the record begun
    // before the answer would bring it back unmarked: it is stopped first. An answer given again, from the first time the
    // key was sent, may be older than a read made since: it is not put in.
    if (!replayed) {
      await putAnswer<PatientRecord>(queryClient, key, patientKey(marked.marked.id), known => known && { ...known, sameAs: marked.kept });
      await rowsSay(queryClient, key, marked.marked.id, marked.kept);
    }
    void queryClient.invalidateQueries({ queryKey: patientKey(marked.marked.id), exact: true });
    void queryClient.invalidateQueries({ queryKey: searchesKey });
    return marked;
  });
  const { state } = mark;
  const held = state.kind === "sending" || state.kind === "no_answer";
  // The record chosen, or the one sent when the panel was left with the mark unanswered.
  const [chosen, setChosen] = useState<FoundPatient | null>(() => sentBody<Marking>(markAction(record.id))?.other ?? first);
  const [term, setTerm] = useState("");
  const [problem, setProblem] = useState<string | null>(null);

  const typed = term.trim();
  const q = useDebounced(typed, TYPING_PAUSE_MS);
  const search = usePatientSearch(q);
  const asking = typed.length >= SEARCH_MIN_LENGTH;
  const current = typed === q && !search.isPlaceholderData;
  const searching = asking && (search.isFetching || typed !== q);
  const others = (asking ? search.data ?? [] : []).filter(patient => patient.id !== record.id && patient.id !== chosen?.id);

  useEffect(() => {
    if (state.kind === "done")
      onMarked(state.result);
  }, [state, onMarked]);

  useEffect(() => {
    if (state.kind === "no_answer")
      main.current?.focus();
  }, [state.kind]);

  async function send() {
    setProblem(null);
    if (state.kind === "no_answer") {
      await mark.press(state.action.body);
      return;
    }
    if (!chosen) {
      setProblem(words.chooseFirst);
      return;
    }
    await mark.press({ patientId: record.id, other: chosen });
  }

  // A refusal stays until the next press, whichever screen sent it.
  const shownProblem = problem ?? (state.kind === "refused" ? failureText(state.error) : null);

  function row(patient: FoundPatient) {
    const pressed = patient.id === chosen?.id;
    return (
      <li key={patient.id}>
        <button
          type="button"
          aria-pressed={pressed}
          disabled={held || (!pressed && !current)}
          onClick={() => {
            setChosen(pressed ? null : patient);
            setProblem(null);
          }}
          className={cn(
            "flex min-h-16 w-full flex-col gap-0.5 rounded-lg border px-3.5 py-2.5 text-left disabled:cursor-wait disabled:opacity-60",
            pressed ? "border-selected bg-selected-tint shadow-[inset_0_0_0_1px_var(--selected)]" : "border-border bg-card hover:border-border-strong",
          )}
        >
          <span className={pressed ? "font-bold" : "font-semibold"}>{fullName(patient)}</span>
          {patient.sameAs
            ? <span className="text-sm text-secondary-foreground">{en.frontDesk.sameAs(patient.sameAs.opNumber)}</span>
            : <FoundLine patient={patient} />}
        </button>
      </li>
    );
  }

  return (
    <>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-5 *:max-w-[1040px]">
        <div className="flex flex-col gap-1.5">
          <h2 className="text-title font-bold">{words.title}</h2>
          <p className="text-secondary-foreground">{words.help}</p>
        </div>
        <TextField
          label={words.find}
          hint={en.frontDesk.findHint}
          type="search"
          autoComplete="off"
          spellCheck={false}
          autoFocus={chosen === null}
          maxLength={SEARCH_MAX_LENGTH}
          disabled={held}
          value={term}
          onChange={event => setTerm(event.target.value)}
          className="max-w-[480px]"
        />
        <p role="status" className={cn("text-sm text-muted-foreground", !searching && "sr-only")}>
          {searching ? en.frontDesk.searching : ""}
        </p>
        {asking && search.isError && !search.isFetching && (
          <Alert variant="problem">
            <AlertDescription>{failureText(search.error)}</AlertDescription>
            <Button variant="link" className="self-start" onClick={() => void search.refetch()}>{en.errors.tryAgain}</Button>
          </Alert>
        )}
        {asking && current && !search.isError && others.length === 0 && search.data && (
          <p className="text-secondary-foreground">{words.nobodyFound(q)}</p>
        )}
        {(chosen || others.length > 0) && (
          <ul aria-label={words.found} className="grid grid-cols-1 gap-2 xl:grid-cols-2">
            {chosen && row(chosen)}
            {others.map(row)}
          </ul>
        )}
      </div>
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
                {shownProblem && (
                  <Alert variant="problem">
                    <AlertTitle>{en.writes.notDone}</AlertTitle>
                    <AlertDescription>{shownProblem}</AlertDescription>
                  </Alert>
                )}
                <div className="flex flex-wrap gap-3">
                  <Button ref={main} disabled={held} onClick={() => void send()} className="flex-[999_1_300px]">
                    {state.kind === "sending" ? words.marking : chosen ? words.mark(chosen.opNumber) : words.markNone}
                  </Button>
                  <Button variant="second" disabled={held} onClick={onBack} className="flex-[1_1_240px]">{words.back}</Button>
                </div>
                <p className="text-sm text-muted-foreground">{words.hint}</p>
              </>
            )}
      </div>
    </>
  );
}

/**
 * Undoing a mark (`POST /patients/{id}/same-person/undo`), with why: the
 * record marked is one of its own again. Watched by the patient panel, not
 * by the note that offers it, so an answer that came while the clerk was on
 * another patient is said once on coming back, and never taken for the
 * answer to an undo of a mark made since. A refusal is seen once the note
 * says it: one that came while the note was hidden (Correct the details
 * open) is kept for it, even after the clerk was on another patient.
 */
export function useUndoSame(markedId: string) {
  const queryClient = useQueryClient();
  const facility = chosenFacilityId();
  return useRepeatSafe<Undoing, PatientRecord>(undoAction(markedId), async ({ key, body }, signal) => {
    const { data: record, replayed } = await unwrapReplayed(api.POST("/patients/{id}/same-person/undo", { params: { path: { id: body.markedId } }, body: { reason: body.reason }, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
    // The reason is sent, and done with: the form is not kept to open again, at the facility it was typed at.
    dropDraft(undoAction(body.markedId), facility);
    // The record as it is now, kept at once, then read again: one read while the answer was awaited may know more than it
    // does (marked again elsewhere). A read of it begun before the answer would bring the mark back, so it is stopped
    // first. One given again may be older than a read made since: it is not kept.
    if (!replayed) {
      await putAnswer<PatientRecord>(queryClient, key, patientKey(record.id), record);
      await rowsSay(queryClient, key, record.id, record.sameAs);
    }
    void queryClient.invalidateQueries({ queryKey: patientKey(record.id), exact: true });
    void queryClient.invalidateQueries({ queryKey: searchesKey });
    return record;
  }, { tellsRefusal: false });
}

/**
 * A record marked as the same person as another: just now, as Done, or as
 * found on opening it. The mark is undone here, with why, for two people
 * who are not one after all (`undo`, from `useUndoSame`: the panel watches
 * it, and says its Done); the panel's main button opens the one kept. A
 * reason typed and not sent is kept for the record while the clerk is taken
 * to another; Keep the mark drops it.
 */
export function SameAsNote({ marked, kept, justNow, undo }: {
  marked: RecordRef;
  kept: RecordRef;
  justNow: boolean;
  undo: ReturnType<typeof useUndoSame>;
}) {
  const main = useRef<HTMLButtonElement>(null);
  const { state } = undo;
  const held = state.kind === "sending" || state.kind === "no_answer";
  // Shown again: an undo waiting for its answer, as sent; else the reason left open. One refused, then put away with
  // Keep the mark, is not opened again.
  const sent = waitingIn(state)?.body ?? null;
  const [left] = useState(() => keptDraft<string>(undoAction(marked.id)));
  const [asking, setAsking] = useState(sent !== null || left !== null);
  const [reason, setReason] = useState(sent?.reason ?? left ?? "");
  const [problem, setProblem] = useState<string | null>(null);

  // A reason typed and not sent is kept, for the form to open as it was left; put away, it is dropped.
  useEffect(() => {
    if (asking && reason !== "")
      keepDraft(undoAction(marked.id), reason);
    else
      dropDraft(undoAction(marked.id));
  }, [asking, reason, marked.id]);

  useEffect(() => {
    if (state.kind === "no_answer")
      main.current?.focus();
  }, [state.kind]);
  // A refusal the form shows is said, and seen; one put away with Keep the mark is not.
  const { said } = undo;
  useEffect(() => {
    if (asking && state.kind === "refused")
      said();
  }, [asking, state.kind, said]);

  async function send() {
    setProblem(null);
    if (state.kind === "no_answer") {
      await undo.press(state.action.body);
      return;
    }
    const why = reason.trim();
    if (why.length < REASON.min) {
      setProblem(words.whyProblem);
      return;
    }
    const ended = await undo.press({ markedId: marked.id, reason: why });
    if (ended.kind === "refused")
      setProblem(failureText(ended.error));
  }

  const shownProblem = problem ?? (state.kind === "refused" ? failureText(state.error) : null);

  return (
    <div className="flex flex-col gap-3">
      <Alert variant={justNow ? "done" : "caution"}>
        <AlertTitle>{justNow ? words.done(marked.opNumber, kept.opNumber) : words.isMarked(kept.opNumber)}</AlertTitle>
        <AlertDescription>{justNow ? words.doneHelp : words.isMarkedHelp}</AlertDescription>
        {!asking && <Button variant="link" onClick={() => setAsking(true)} className="self-start">{words.notSame}</Button>}
      </Alert>
      {asking && (
        <div className="flex flex-col gap-3 rounded-lg border border-border p-4">
          <TextField
            label={words.why}
            autoComplete="off"
            autoFocus={reason === ""}
            maxLength={REASON.max}
            disabled={held}
            value={reason}
            onChange={(event) => {
              setReason(event.target.value);
              setProblem(null);
            }}
            problem={shownProblem === words.whyProblem ? shownProblem : undefined}
          />
          {state.kind === "no_answer" && (
            <Alert variant="problem">
              <AlertTitle>{en.writes.noAnswerTitle}</AlertTitle>
              <AlertDescription>{en.writes.noAnswer}</AlertDescription>
            </Alert>
          )}
          {shownProblem && shownProblem !== words.whyProblem && (
            <Alert variant="problem">
              <AlertTitle>{en.writes.notDone}</AlertTitle>
              <AlertDescription>{shownProblem}</AlertDescription>
            </Alert>
          )}
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <Button ref={main} variant="quiet" disabled={state.kind === "sending"} onClick={() => void send()}>
              {state.kind === "no_answer" ? words.tryAgainUndo : state.kind === "sending" ? words.undoing : words.undo}
            </Button>
            {!held && (
              <Button
                variant="link"
                onClick={() => {
                  setAsking(false);
                  setReason("");
                  setProblem(null);
                }}
              >
                {words.keep}
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
