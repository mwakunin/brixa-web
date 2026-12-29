"use client";

import { useCallback, useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";

import { type Action, ActionStore, ANSWER_WAIT_MS, READY, sentIn, settle, toSend, waitingIn, type WriteState } from "@/lib/api/repeat-safe";
import { chosenFacilityId } from "@/lib/facility";

/** This tab's actions: in memory only, like everything the API returned. */
const actions = new ActionStore();

/**
 * An action's name at the facility this tab works in: one left waiting at
 * another facility is that facility's, and its Try again is never sent here.
 */
function atFacility(name: string, facility = chosenFacilityId()): string {
  return `${facility ?? ""}/${name}`;
}

/**
 * One repeat-safe write for a screen to send (`lib/api/repeat-safe.ts`),
 * named for what it is about ("start:<patient id>"), so the same action is
 * found again by any screen that sends it.
 *
 * `send` sends the action's body under its key, and stops waiting when the
 * signal says so. A press while the action is being sent does nothing. A
 * press after no answer came sends it again as it was first sent, under the
 * same key, whatever the press asks for: the screen offers only Try again
 * then. Any answer ends the action, and the next press is a new one.
 *
 * An action waiting for its answer outlives the screen that sent it: shown
 * again, the screen finds it sending, or with no answer and Try again. An
 * answer that comes while a screen shows the action is its to act on, from
 * `state`: the press that sent it may have been left with its screen.
 *
 * A screen that says a refusal only when its own work lets it, as the lab's
 * panels do, passes `tellsRefusal: false` and calls `said` when it says
 * one: a refusal it kept quiet is then kept for another screen sending the
 * same action, which finds it `unseen`.
 */
export function useRepeatSafe<Body, Result>(name: string, send: (action: Action<Body>, signal: AbortSignal) => Promise<Result>, { tellsRefusal = true }: { tellsRefusal?: boolean } = {}) {
  // The facility this screen shows: its actions are that facility's, and every request under their keys names it, even
  // one sent after the tab has moved to another (a press that awaited something first).
  const facility = chosenFacilityId();
  const scoped = atFacility(name, facility);
  const watch = useCallback((changed: () => void) => actions.watch(scoped, changed, { tellsRefusal }), [scoped, tellsRefusal]);
  const read = useCallback(() => actions.get(scoped) as WriteState<Body, Result>, [scoped]);
  const state = useSyncExternalStore(watch, read, () => READY);
  // Read as the screen opens, before it watches the action: whether what it came to was kept with no screen showing it.
  const [unseen] = useState(() => actions.unseen(scoped));

  /** Sends the action, and gives where it ended: done, refused, or no answer. A press while one is sent gives that one's state. */
  async function press(body: Body): Promise<WriteState<Body, Result>> {
    // Read from the store, not the render, so two presses before React renders again share one action.
    const current = actions.get(scoped) as WriteState<Body, Result>;
    if (current.kind === "sending")
      return current;
    const action = toSend(waitingIn(current), body, facility);
    actions.set(scoped, { kind: "sending", action });
    let ended: WriteState<Body, Result>;
    try {
      ended = settle(action, { ok: true, result: await send(action, AbortSignal.timeout(ANSWER_WAIT_MS)) });
    }
    catch (error) {
      ended = settle<Body, Result>(action, { ok: false, error });
    }
    actions.set(scoped, ended);
    return ended;
  }

  /** The refusal `state` came to was said: seen, so forgotten once the screen is left. */
  const said = useCallback(() => actions.said(scoped, state), [scoped, state]);

  return { state, press, unseen, said };
}

/**
 * Acts on what an action came to when that takes the person elsewhere: only
 * for the screen that saw it awaited, whichever showing of it sent it. Once
 * the screen is left, a late answer moves nobody from where they went; and
 * one that came before the screen was shown again is not acted on.
 */
export function useOnceDone<Body, Result>(state: WriteState<Body, Result>, act: (result: Result) => void): void {
  const awaited = useRef(false);
  const done = useEffectEvent(act);
  useEffect(() => {
    if (waitingIn(state) !== null) {
      awaited.current = true;
      return;
    }
    if (awaited.current && state.kind === "done")
      done(state.result);
    awaited.current = false;
  }, [state]);
}

/**
 * Whether the action `name` is being sent or waits for its answer, kept up
 * to date: for another write on the same thing to wait with it.
 */
export function useAwaited(name: string): boolean {
  const scoped = atFacility(name);
  const watch = useCallback((changed: () => void) => actions.watch(scoped, changed), [scoped]);
  const read = useCallback(() => waitingIn(actions.get(scoped)) !== null, [scoped]);
  return useSyncExternalStore(watch, read, () => false);
}

/** Which of the actions `names` hold for `holds`, kept up to date: for a list to keep their work within reach. */
function useAmong(names: string[], holds: (scoped: string) => boolean): string[] {
  const scoped = names.map(name => atFacility(name)).join("\n");
  const watch = useCallback((changed: () => void) => {
    // A list keeps the work within reach; what an action came to is seen where it is shown.
    const stop = (scoped ? scoped.split("\n") : []).map(name => actions.watch(name, changed, { shows: false }));
    return () => stop.forEach(end => end());
  }, [scoped]);
  const read = useCallback(() => (scoped ? scoped.split("\n") : []).filter(holds).join("\n"), [scoped, holds]);
  const among = useSyncExternalStore(watch, read, () => "").split("\n");
  return names.filter(name => among.includes(atFacility(name)));
}

const awaitedIn = (scoped: string) => waitingIn(actions.get(scoped)) !== null;

const unsettled = (scoped: string) => awaitedIn(scoped) || actions.unseen(scoped);

const refusedUnseen = (scoped: string) => actions.get(scoped).kind === "refused" && actions.unseen(scoped);

/** Which of the actions `names` are being sent or wait for their answer, kept up to date: for a list to keep their work within reach. */
export function useAwaitedAmong(names: string[]): string[] {
  return useAmong(names, awaitedIn);
}

/** Which of the actions `names` were refused with no screen showing it since, kept up to date: for a list to keep their work within reach until it is. */
export function useRefusedUnseenAmong(names: string[]): string[] {
  return useAmong(names, refusedUnseen);
}

/** Which of the actions `names` wait for their answer, or came to something no screen has shown, kept up to date: for a list to keep the way to them. */
export function useUnsettledAmong(names: string[]): string[] {
  return useAmong(names, unsettled);
}

/** Whether the action `name` has anything to show: an answer still awaited, or one that came while no screen showed it. */
export function hasAction(name: string): boolean {
  return actions.get(atFacility(name)).kind !== "ready";
}

/**
 * What the action `name` sent, while it waits for its answer or after a
 * refusal no screen has shown yet: for a screen shown again to show its form
 * as it was sent.
 */
export function sentBody<Body>(name: string): Body | null {
  return (sentIn(actions.get(atFacility(name)))?.body as Body | undefined) ?? null;
}
