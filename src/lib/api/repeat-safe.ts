/**
 * Writes a screen may send again, made safe to repeat (CLAUDE.md §3).
 *
 * One key belongs to one action. It is made at the first press of the
 * button, and every resend of that action carries it, until an answer
 * arrives; the API answers a repeated key with its first answer and does
 * not do the write again. While no answer has come, what was sent is held
 * as sent: an edited body under the same key would be refused, and a new key
 * could repeat a write that did go through. Once any answer arrives, done or
 * refused, the action is over, and the next press makes a new key.
 */
import type { QueryClient, QueryKey, Updater } from "@tanstack/react-query";

import { stillAt } from "@/lib/facility";

import { ApiError, EmptyAnswer, unwrap } from "./refusal";

export const IDEMPOTENCY_HEADER = "Idempotency-Key";

/** Says that the API answered a repeated key with its first answer: what that holds may be older than a read made since. */
export const REPLAYED_HEADER = "Idempotent-Replayed";

/** A typed call's answer, as `unwrap` gives it, and whether it is the first answer to a key sent before (`REPLAYED_HEADER`). */
export async function unwrapReplayed<T>(call: Promise<{ data?: T; error?: unknown; response: Response }>): Promise<{ data: T; replayed: boolean }> {
  const answer = await call;
  return { data: await unwrap(Promise.resolve(answer)), replayed: answer.response.headers.get(REPLAYED_HEADER) === "true" };
}

/** How long a write waits for its answer before the screen says that none came. */
export const ANSWER_WAIT_MS = 30_000;

/** One action: its key, and what it sends, as it was first sent. */
export interface Action<Body> {
  key: string;
  body: Body;
}

/** 32 random hex digits. Not `crypto.randomUUID`, which a page served over plain http lacks. */
function newKey(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
}

/** The facility each action was made at, by its key: kept for the tab's life, a few hundred keys a day. */
const madeAt = new Map<string, string>();

/**
 * What a press sends: the action still waiting for its answer, as it was
 * sent, else a new one, made at `facility`, the one its screen shows. Every
 * request under its key names that facility (`client.ts`), resends and
 * steps too, though the tab has moved to another since.
 */
export function toSend<Body>(waiting: Action<Body> | null, body: Body, facility: string | null): Action<Body> {
  if (waiting)
    return waiting;
  const key = newKey();
  if (facility !== null)
    madeAt.set(key, facility);
  return { key, body };
}

/** The facility the action was made at, for a request under its key, or a step's (`<key>.<step>`); null if none. */
export function keyFacility(key: string): string | null {
  return madeAt.get(key.split(".")[0]) ?? null;
}

/**
 * Whether the answer to a request under `key` may go into what the screens
 * have read: only while this tab still works at the facility its action was
 * made at (`stillAt`). One that comes after the tab has moved is the other
 * facility's, kept with the action for its screen there.
 */
export function madeHere(key: string): boolean {
  return stillAt(keyFacility(key));
}

/**
 * Puts the answer to the action under `key` into the read `queryKey` at
 * once, a read of it begun before the answer stopped first so it does not
 * bring back what was there. Only while the tab still works at the facility
 * the action was made at (`madeHere`): one that comes after it has moved is
 * put into nothing read at the other, nor stops a read there.
 */
export async function putAnswer<Data>(queryClient: QueryClient, key: string, queryKey: QueryKey, update: Updater<Data | undefined, Data | undefined>): Promise<void> {
  if (!madeHere(key))
    return;
  await queryClient.cancelQueries({ queryKey, exact: true });
  if (madeHere(key))
    queryClient.setQueryData<Data>(queryKey, update);
}

/**
 * Reads `queryKey` afresh for the action under `key`, whose answer was given
 * again and may be older than a read made since: a read of it already under
 * way is stopped first, not joined, since it may have begun before the write.
 * The record as read, or null once the tab has moved to another facility.
 * It is sent even while the browser says it is offline: the write's
 * deadline, in `read`, ends it, not the connection's return.
 */
export async function readAfresh<Data>(queryClient: QueryClient, key: string, queryKey: QueryKey, read: () => Promise<Data>): Promise<Data | null> {
  if (!madeHere(key))
    return null;
  await queryClient.cancelQueries({ queryKey, exact: true });
  if (!madeHere(key))
    return null;
  return queryClient.fetchQuery({ queryKey, queryFn: read, staleTime: 0, networkMode: "always" });
}

/**
 * A gateway's answer in front of the API (502, 503, 504): it cannot say whether the write behind it was done.
 * The API's own 503s are held the same way, and safely: its startup gate's comes before any route runs, and a
 * route's `try_again` (a write that met another) kept nothing, its key's claim included. Either way the resend
 * under the same key runs afresh.
 */
const GATEWAY_FAILURES = new Set([502, 503, 504]);

/**
 * Whether a write's failure means that no answer came, so the write may or
 * may not have been done: the request did not get through (`fetch` throws a
 * TypeError), its answer did not come back in time, a gateway in front of
 * the API failed, or a success's body could not be read or came empty (a
 * `SyntaxError`, an `EmptyAnswer`: the write went through, but what it
 * returned is unknown). Only an answer the API gave ends the action. Sending
 * again under the same key is safe whichever it was: the API answers a write
 * it did with its first answer, and does one it did not.
 */
export function noAnswer(error: unknown): boolean {
  if (error instanceof TypeError || error instanceof SyntaxError || error instanceof EmptyAnswer)
    return true;
  if (error instanceof ApiError && error.refusal.kind === "failed" && error.status !== null && GATEWAY_FAILURES.has(error.status))
    return true;
  return error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError");
}

/** Where an action stands, as its screen shows it. */
export type WriteState<Body, Result>
  = | { kind: "ready" }
    | { kind: "sending"; action: Action<Body> }
    | { kind: "no_answer"; action: Action<Body> }
    | { kind: "done"; result: Result }
    | { kind: "refused"; error: unknown; action: Action<Body> };

/** The state once `action` was answered, or failed to be. Only no answer keeps it waiting. */
export function settle<Body, Result>(action: Action<Body>, outcome: { ok: true; result: Result } | { ok: false; error: unknown }): WriteState<Body, Result> {
  if (outcome.ok)
    return { kind: "done", result: outcome.result };
  return noAnswer(outcome.error) ? { kind: "no_answer", action } : { kind: "refused", error: outcome.error, action };
}

/** The action that is still waiting for its answer in `state`, if any. */
export function waitingIn<Body, Result>(state: WriteState<Body, Result>): Action<Body> | null {
  return state.kind === "sending" || state.kind === "no_answer" ? state.action : null;
}

/**
 * What `state` sent, while it waits or after it was refused: for a screen
 * shown again to show its form as it was, refusal and all. A refused action
 * no longer waits, so a press makes a new key for the corrected form.
 */
export function sentIn<Body, Result>(state: WriteState<Body, Result>): Action<Body> | null {
  return state.kind === "sending" || state.kind === "no_answer" || state.kind === "refused" ? state.action : null;
}

export const READY: WriteState<never, never> = { kind: "ready" };

/**
 * A tab's actions by name ("start:<patient id>", "register"), kept apart
 * from the screens that send them. A screen left while its action waits for
 * an answer (another patient chosen, the browser's Back) finds it again when
 * shown again, with its key and what it sent, and offers Try again. An
 * action that has ended is kept until a screen has shown it, and forgotten
 * once that screen is left: its Done goes with the patient it was for, and
 * an answer that came while nobody watched is still shown, never lost, so
 * nobody sends again what was done.
 */
export class ActionStore {
  private readonly states = new Map<string, { state: WriteState<unknown, unknown>; seen: boolean }>();
  private readonly watchers = new Map<string, Set<Watcher>>();

  get(name: string): WriteState<unknown, unknown> {
    return this.states.get(name)?.state ?? READY;
  }

  set(name: string, state: WriteState<unknown, unknown>): void {
    const watching = [...(this.watchers.get(name) ?? [])];
    this.states.set(name, { state, seen: watching.some(watcher => sees(watcher, state)) });
    watching.forEach(watcher => watcher.changed());
  }

  /** Whether what the action `name` came to is kept, and no screen that shows it has watched it since. */
  unseen(name: string): boolean {
    const kept = this.states.get(name);
    return kept !== undefined && !kept.seen;
  }

  /** A screen said the refusal `state`: it is seen. Nothing if the action has moved on since. */
  said(name: string, state: WriteState<unknown, unknown>): void {
    const kept = this.states.get(name);
    if (kept?.state === state && !kept.seen)
      this.seenNow(name, kept);
  }

  /** What the action `name` came to is seen: those watching it are told, for a list keeping it within reach to let it go. */
  private seenNow(name: string, kept: { seen: boolean }): void {
    kept.seen = true;
    [...(this.watchers.get(name) ?? [])].forEach(watcher => watcher.changed());
  }

  /**
   * Tells `changed` of each change to the action `name`, until the returned
   * function is called. A screen that shows the action sees what it came to;
   * a list that only keeps the work within reach (`shows: false`) does not,
   * so a refusal that came while only the list watched is kept for a screen.
   * A screen that says a refusal only when its own work lets it
   * (`tellsRefusal: false`) sees one only once it says it (`said`): one it
   * kept quiet is kept for the next screen that shows the action.
   */
  watch(name: string, changed: () => void, { shows = true, tellsRefusal = true }: { shows?: boolean; tellsRefusal?: boolean } = {}): () => void {
    const watcher = { changed, shows, tellsRefusal };
    const kept = this.states.get(name);
    if (kept && !kept.seen && sees(watcher, kept.state))
      this.seenNow(name, kept);
    const watching = this.watchers.get(name) ?? new Set();
    watching.add(watcher);
    this.watchers.set(name, watching);
    return () => {
      watching.delete(watcher);
      // A list still watching keeps only what no screen has shown, or what still waits.
      if ([...watching].some(one => one.shows))
        return;
      if (watching.size === 0)
        this.watchers.delete(name);
      const left = this.states.get(name);
      if (left && left.seen && waitingIn(left.state) === null)
        this.states.delete(name);
    };
  }
}

/** One that watches an action: a screen, or a list (`ActionStore.watch`). */
interface Watcher {
  changed: () => void;
  shows: boolean;
  tellsRefusal: boolean;
}

/** Whether `watcher`, watching the action as it came to `state`, has shown it: a refusal only if it says every one it shows. */
function sees(watcher: Watcher, state: WriteState<unknown, unknown>): boolean {
  return watcher.shows && (state.kind !== "refused" || watcher.tellsRefusal);
}

/**
 * Runs `write` once every earlier run under `name` has ended, and hands it
 * what the last of them returned (nothing if it failed). Writes to one
 * record then reach the API in the order they were started, whichever screen
 * started them: an old one still running after its screen was left never
 * lands after a newer one.
 */
export function inTurn<Result>(runs: Map<string, Promise<Result>>, name: string, write: (earlier: Result | undefined) => Promise<Result>): Promise<Result> {
  const before = runs.get(name);
  const run = (before ?? Promise.resolve(undefined)).then(earlier => earlier, () => undefined).then(write);
  runs.set(name, run);
  const forget = () => {
    if (runs.get(name) === run)
      runs.delete(name);
  };
  run.then(forget, forget);
  return run;
}
