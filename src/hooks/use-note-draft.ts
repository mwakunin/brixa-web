"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";

import type { Note, NoteBody, NoteDraft } from "@/lib/consultation";

import { changeConsultation } from "@/hooks/use-consultation";
import { api } from "@/lib/api/client";
import { failureText, unwrap } from "@/lib/api/refusal";
import { ANSWER_WAIT_MS, IDEMPOTENCY_HEADER, inTurn, noAnswer, toSend } from "@/lib/api/repeat-safe";
import { withNote } from "@/lib/consult-answers";
import { draftFrom, hasWords, noteBody, sameNote } from "@/lib/consultation";
import { chosenFacilityId } from "@/lib/facility";

/** How long after the typing pauses the draft is saved, and how soon a save with no answer is tried again. */
const SAVE_AFTER_MS = 2_000;
const RETRY_AFTER_MS = 10_000;

type CreateBody = NoteBody & { kind: "consultation" };

/**
 * A first save still waiting for its answer, by visit, kept beyond the
 * screen that sent it: it is sent again under its key, as it was sent, until
 * one comes, so a dropped connection never makes two drafts (CLAUDE.md §3).
 */
const pendingCreates = new Map<string, { key: string; body: CreateBody }>();

/**
 * A replacement still waiting for its answer, by note: it too is sent again
 * under its key, as it was sent, until one comes. Only then are newer words
 * sent, so an old replacement arriving late never undoes a newer one.
 */
const pendingReplacements = new Map<string, { key: string; body: NoteBody }>();

/**
 * The save running for each visit, whichever panel started it. A panel left
 * while its save runs lets it finish; a save from the panel shown again waits
 * for it, so the older words never land after the newer. Each hands the next
 * the note as the API last answered it, even when its own words were not
 * saved: a draft it made is never made twice.
 */
const runs = new Map<string, Promise<{ note: Note | null; saved: boolean }>>();

/** Where the doctor's draft stands: saved (when, if ever), being saved, or not saved and why. */
export type NoteSaving
  = | { kind: "saved"; at: string | null }
    | { kind: "saving" }
    | { kind: "unsaved"; why: string; noAnswer: boolean };

/**
 * What the save says: a failed save stands while there are words to save
 * (`unsaved`) or a write awaits its answer (`awaited`); once the words are
 * put back as the API has them, saved `at`, it is over.
 */
export function shownSaving(status: NoteSaving, unsaved: boolean, awaited: boolean, at: string | null): NoteSaving {
  return status.kind === "unsaved" && !unsaved && !awaited ? { kind: "saved", at } : status;
}

/**
 * Saves the doctor's draft note as they type: the first save makes the draft
 * (`POST /encounters/{id}/notes`), and each later one replaces its words
 * (`PUT /notes/{id}`), once the typing has paused. Typing never waits on a
 * save: the words stay on the screen whatever the connection does.
 *
 * Each save waits for its answer under one key, sent again as it was until
 * one comes, and only then are the newer words sent: a dropped connection
 * never makes two drafts, and an old replacement never lands after a newer.
 * Saves for one visit run one at a time, even across panels.
 *
 * `flush` saves what is typed now, for the main button to sign it.
 */
export function useNoteDraft({ encounterId, saved, start, draft }: {
  encounterId: string;
  /** The draft as the API has it, if there is one. */
  saved: Note | null;
  /** What a new note starts from, so opening the patient saves nothing. */
  start: NoteDraft;
  draft: NoteDraft;
}) {
  const queryClient = useQueryClient();
  // The facility the visit is at: every save names it, even one sent as the panel goes because the tab moved to another.
  const facility = chosenFacilityId();
  const [status, setStatus] = useState<NoteSaving>({ kind: "saved", at: saved?.updatedAt ?? null });
  const draftNow = useRef(draft);
  const savedNow = useRef(saved);
  const running = useRef<Promise<Note | null> | null>(null);
  useEffect(() => {
    draftNow.current = draft;
    savedNow.current = saved;
  }, [draft, saved]);

  const save = useCallback(async (): Promise<Note | null> => {
    if (running.current)
      return running.current;
    setStatus({ kind: "saving" });
    const run = inTurn(runs, encounterId, async (earlier) => {
      // The note as the save before this one left it is what the API has now, though this panel may not have seen it yet.
      if (earlier?.note)
        savedNow.current = earlier.note;
      try {
        let note = savedNow.current;
        if (!note) {
          const pending = pendingCreates.get(encounterId) ?? { ...toSend<CreateBody>(null, { kind: "consultation", ...noteBody(draftNow.current) }, facility) };
          pendingCreates.set(encounterId, pending);
          try {
            note = await unwrap(api.POST("/encounters/{id}/notes", { params: { path: { id: encounterId } }, body: pending.body, headers: { [IDEMPOTENCY_HEADER]: pending.key }, signal: AbortSignal.timeout(ANSWER_WAIT_MS) })) as Note;
          }
          catch (error) {
            // An answer, done or refused, ends the first save; none keeps it waiting under its key.
            if (!noAnswer(error))
              pendingCreates.delete(encounterId);
            throw error;
          }
          pendingCreates.delete(encounterId);
          const made = note;
          savedNow.current = made;
          changeConsultation(queryClient, encounterId, known => withNote(known, made), facility);
        }
        // A replacement still awaiting its answer goes first, as it was sent; then the words typed now, if they differ.
        for (let round = 0; round < 2; round++) {
          const id = note.id;
          const pending = pendingReplacements.get(id);
          if (!pending && sameNote(draftNow.current, draftFrom(note, null)))
            break;
          const sent = pending ?? toSend(null, noteBody(draftNow.current), facility);
          pendingReplacements.set(id, sent);
          try {
            note = await unwrap(api.PUT("/notes/{id}", { params: { path: { id } }, body: sent.body, headers: { [IDEMPOTENCY_HEADER]: sent.key }, signal: AbortSignal.timeout(ANSWER_WAIT_MS) })) as Note;
          }
          catch (error) {
            if (!noAnswer(error))
              pendingReplacements.delete(id);
            throw error;
          }
          pendingReplacements.delete(id);
          const replaced = note;
          savedNow.current = replaced;
          changeConsultation(queryClient, encounterId, known => withNote(known, replaced), facility);
        }
        setStatus({ kind: "saved", at: note.updatedAt });
        return { note, saved: true };
      }
      catch (error) {
        setStatus({ kind: "unsaved", why: failureText(error), noAnswer: noAnswer(error) });
        return { note: savedNow.current, saved: false };
      }
    }).then(ended => (ended.saved ? ended.note : null));
    running.current = run;
    try {
      return await run;
    }
    finally {
      running.current = null;
    }
  }, [encounterId, queryClient, facility]);

  // What the API has differs from what is typed: a new note once it differs from where it started, else the saved words.
  const unsaved = saved ? !sameNote(draft, draftFrom(saved, null)) : !sameNote(draft, start) && hasWords(draft);
  // Saved once the typing pauses; tried again a little later while the last save failed.
  const awaited = pendingCreates.has(encounterId) || (saved !== null && pendingReplacements.has(saved.id));
  useEffect(() => {
    if (!unsaved && !awaited)
      return;
    const timer = setTimeout(() => void save(), status.kind === "unsaved" ? RETRY_AFTER_MS : SAVE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [draft, unsaved, awaited, status.kind, save]);

  // Words not saved yet are saved as the panel goes, when the doctor turns to another patient before the typing paused.
  const unsavedNow = useRef(unsaved);
  useEffect(() => {
    unsavedNow.current = unsaved;
  }, [unsaved]);
  useEffect(() => () => {
    if (unsavedNow.current || pendingCreates.has(encounterId) || (savedNow.current !== null && pendingReplacements.has(savedNow.current.id)))
      void save();
  }, [encounterId, save]);

  /** Saves the words typed now, if there are any to save: the note to sign, or null if it could not be saved (`status` says why). */
  const flush = useCallback(async (): Promise<Note | null> => {
    await running.current;
    const note = savedNow.current;
    const words = draftNow.current;
    if (note && sameNote(words, draftFrom(note, null)))
      return note;
    if (!note && !hasWords(words))
      return null;
    return save();
  }, [save]);

  return { status: shownSaving(status, unsaved, awaited, saved?.updatedAt ?? null), flush };
}
