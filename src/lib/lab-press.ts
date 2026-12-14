/**
 * What a press of the lab's dark button does, apart from the panel that
 * shows it, so every order in which answers can come, be lost or be refused
 * is tested (`lab-press.test.ts`).
 *
 * Five rules hold for both panels:
 * - a step with no answer is sent again first, as it was sent, before
 *   anything is checked or asked: its form is held, so nothing on it could
 *   be put right;
 * - work is finished only once no step waits for its answer;
 * - who was told covers only the critical results that were on the form as
 *   it was filled in;
 * - a result the API says someone else has since released, verified or
 *   corrected is dropped, and the press goes on with the rest. Nothing else
 *   drops one: work leaves the panel only once the API says it is done;
 * - a press says what it did, however it ended, each result with its own
 *   time and reason.
 */
import type { WriteState } from "@/lib/api/repeat-safe";

import { apiNow, apiTime } from "@/lib/api/clock";
import { ApiError } from "@/lib/api/refusal";
import { clockTime } from "@/lib/dates";
import { type Acted, type CheckGroup, emptyTold, type EnterBody, type LabResult, type Reason, reasonText, type Specimen, type SpecimenTest, testsTyped, type Told, toldBody, type ToldDraft, type ToldField, type Typed, valuesBody, withDay } from "@/lib/lab";
import { asTyped } from "@/lib/typed-number";
import { en } from "@/strings/en";

const words = en.lab;

export interface EnterSent { specimenId: string; body: EnterBody }
export interface ReleaseSent { resultId: string; body: { reason: string; told?: Told } }
export interface VerifySent { resultId: string; body: { told?: Told } }

/** What the lab last did for the work in the panel. */
export type LabDone
  = | { kind: "collected"; number: string }
    | { kind: "released"; tests: string[]; at: string; reason: string; report: Acted["report"] }
    | { kind: "saved"; tests: string[]; at: string }
    | { kind: "verified"; tests: string[]; at: string; report: Acted["report"] };

/** What must be put right before a press sends anything. */
export interface Problems {
  values?: Record<string, string>;
  nothing?: string;
  reason?: string;
  told?: Partial<Record<ToldField, string>>;
}

/**
 * How a press ended: something to put right, done, or stopped (an answer is
 * missing, refused, or something is now asked; `refused` when a refusal
 * stopped it); and what it did by then.
 */
export type Pressed = { did: LabDone[] } & ({ kind: "problems"; problems: Problems } | { kind: "done" } | { kind: "stopped"; refused: boolean });

/**
 * What came of a press, for the desk to keep its work within reach
 * (`pressed-work.ts`): done, refused, or else kept as it is, as an answer may
 * still be missing.
 */
export function pressOutcome(ended: Pressed): "done" | "refused" | "no_answer" {
  return ended.kind !== "stopped" ? "done" : ended.refused ? "refused" : "no_answer";
}

const any = (problems: Problems) => Object.keys(problems).length > 0;
const untouched = (told: ToldDraft) => told.name.trim() === "" && told.how === null && told.when === null;
const critical = (results: LabResult[]) => results.filter(result => result.hasCritical && result.told === null);

/** Who was told, as typed, when every critical result now asked about was on the form as it was filled in; else nothing. */
export function toldCovering(told: ToldDraft, toldFor: string[], asked: LabResult[]): ToldDraft {
  return asked.every(result => toldFor.includes(result.id)) ? told : emptyTold;
}

/**
 * Whether a refusal says the result is no longer one to release or verify:
 * someone else has dealt with it (`not_pending`). A 404 says no such thing:
 * the API answers one for a membership or a facility it does not know too.
 */
function dealtWith(error: unknown): boolean {
  return error instanceof ApiError && error.refusal.kind === "refused" && error.refusal.code === "not_pending";
}

/** What a press released or verified: one message for the results, in turn, that share their time and reason. */
function said(acted: Acted[]): LabDone[] {
  const messages: Exclude<LabDone, { kind: "collected" | "saved" }>[] = [];
  for (const result of acted) {
    const { report } = result;
    const now: (typeof messages)[number] = result.status === "verified"
      ? { kind: "verified", tests: [result.name], at: timeOf(result), report }
      : { kind: "released", tests: [result.name], at: timeOf(result), reason: result.releaseReason ?? "", report };
    const last = messages.at(-1);
    const together = last?.kind === now.kind && last.at === now.at && (last.kind === "verified" || (now.kind === "released" && last.reason === now.reason));
    if (last && together)
      messages[messages.length - 1] = { ...last, tests: [...last.tests, result.name], report };
    else
      messages.push(now);
  }
  return messages;
}

const actedAt = (result: LabResult) => (result.status === "verified" ? result.verifiedAt : result.releasedAt);
const timeOf = (result: LabResult) => clockTime(new Date(actedAt(result) ?? Date.now()));

/** What was released or verified from here on one piece of work, and when last; nothing if nothing was. */
export function actedHere(results: Record<string, LabResult>): { kind: "released" | "verified"; tests: string[]; at: string } | null {
  const acted = Object.values(results).filter(result => result.status === "released" || result.status === "verified");
  if (acted.length === 0)
    return null;
  const last = acted.reduce((latest, result) => ((actedAt(result) ?? "") > (actedAt(latest) ?? "") ? result : latest));
  return { kind: last.status === "verified" ? "verified" : "released", tests: acted.map(result => result.name), at: timeOf(last) };
}

/**
 * What the last press was refused, and for which test: shown until the next
 * press, though the press went on with the rest. `none` once a press was
 * refused nothing; null until one is made here, when the action's own state
 * says what an earlier desk was refused.
 */
export type Refused = { step: "enter" | "release" | "verify"; test: string | null; error: unknown } | "none" | null;

/** The refusals the lab's panels have said, by the error itself: a press's refusal may be said by another panel sending the same action. */
const saidErrors = new WeakSet<object>();

/** A panel said this refusal: one opened again on the press that met it keeps quiet once its action has moved on. */
export function markSaid(error: unknown) {
  if (typeof error === "object" && error !== null)
    saidErrors.add(error);
}

/** Whether a panel said the refusal a press here met, whichever panel it was. */
export const wasSaid = (refused: Refused): boolean =>
  typeof refused === "object" && refused !== null && typeof refused.error === "object" && refused.error !== null && saidErrors.has(refused.error);

/**
 * What a panel says was refused: what a press here was (`refused`), else, with
 * nothing pressed here yet, what an earlier press was (`states`). Either is
 * said when it came while the panel was open; one that was there when it
 * opened (`opened`), only if no screen had said it yet (`unseen`, of the
 * action it came to): refused while the lab was with another patient, or
 * after the lab was left. The pharmacy says a refusal once in the same way.
 * `at` is the action whose refusal is said, for the panel to mark it said
 * (-1 when its action has moved on, as when it answered another test's press
 * since): one kept quiet stays unseen, for the other panel sending the same
 * action to say. A press's refusal whose action has moved on is said unless a
 * screen said it before (`saidBefore`).
 */
export function refusalSaid(
  now: { states: WriteState<unknown, unknown>[]; refused: Refused },
  opened: { states: WriteState<unknown, unknown>[]; refused: Refused; unseen: boolean[]; saidBefore: boolean },
): { step: "enter" | "release" | "verify" | null; test: string | null; error: unknown; at: number } | null {
  if (now.refused === "none")
    return null;
  if (now.refused !== null) {
    const { error } = now.refused;
    const at = now.states.findIndex(state => state.kind === "refused" && state.error === error);
    const unseen = at === -1 ? !opened.saidBefore : opened.unseen[at] === true;
    return now.refused !== opened.refused || unseen ? { ...now.refused, at } : null;
  }
  // The later step's, of two refused since: the actions go in the order a press sends them.
  const at = now.states.findLastIndex((state, i) => state.kind === "refused" && (opened.unseen[i] === true || state !== opened.states[i]));
  const earlier = now.states[at];
  return earlier?.kind === "refused" ? { step: null, test: null, error: earlier.error, at } : null;
}

// ---------------------------------------------------------------------------
// A specimen's results: entered, then released or saved
// ---------------------------------------------------------------------------

/** What is typed and done for one specimen's results, kept by the desk while the lab works on others. */
export interface ResultDraft {
  typed: Typed;
  reason: Reason;
  told: ToldDraft;
  /** The critical results on the form as `told` was filled in. */
  toldFor: string[];
  /** The results entered or released from here, by order item, as the API answered. */
  results: Record<string, LabResult>;
  /** Of those, the ones a release press entered and has not released yet, by order item. */
  toRelease: string[];
  intent: "release" | "save";
  /** Whether a press is running. Kept with the specimen: a press goes on when the lab turns to another. */
  pressing: boolean;
  refused: Refused;
}

export const emptyResultDraft: ResultDraft = {
  typed: {},
  reason: null,
  told: emptyTold,
  toldFor: [],
  results: {},
  toRelease: [],
  intent: "release",
  pressing: false,
  refused: null,
};

/** The steps of a specimen's results sent and not answered yet. */
export interface ResultWaiting { enter: EnterSent | null; release: ReleaseSent | null }

/** How far a result has gone: entered, then released, then verified; superseded by a correction last. */
export const RANK = { entered: 0, released: 1, verified: 2, superseded: 3 } as const;

/** Where a specimen's results stand: what is open, typed, to release, asked about, waiting and finished. */
export function resultWork(specimen: Specimen, draft: ResultDraft, waiting: ResultWaiting) {
  // The worklist may know better: released or verified by someone else, or corrected, since this desk entered it.
  const movedOn = (test: SpecimenTest, known: LabResult) =>
    test.result !== null && (test.result.id !== known.id || RANK[test.result.status] > RANK[known.status]);
  const shown = specimen.tests.map((test) => {
    const known = draft.results[test.orderItemId];
    const sent = waiting.enter?.body.orderItemId === test.orderItemId ? waiting.enter.body : null;
    return { test, sent, known: known && !movedOn(test, known) ? known : null };
  });
  const open = shown.filter(({ test, sent, known }) => !sent && !known && test.result === null).map(({ test }) => test);
  const typed = testsTyped(open, draft.typed);
  const toRelease = shown.filter(({ test, known }) => known?.status === "entered" && draft.toRelease.includes(test.orderItemId)).map(({ known }) => known!);
  const asked = critical(toRelease);
  const waits = waiting.enter ? "enter" as const : waiting.release ? "release" as const : null;
  const held = draft.pressing || waits !== null;
  const finished = open.length === 0 && toRelease.length === 0 && !held;
  return {
    shown,
    open,
    typed,
    blank: open.filter(test => !typed.includes(test)),
    toRelease,
    asked,
    told: toldCovering(draft.told, draft.toldFor, asked),
    waits,
    /** While a step waits, the one button that goes on: the press that sent it. A release is only ever a release's. */
    tryAgain: waits === "release" ? "release" as const : waits ? draft.intent : null,
    held,
    finished,
    /** Whether the order's slip may be asked for: the work is finished, and something on the specimen was released from here. */
    slip: finished && actedHere(draft.results) !== null,
  };
}

/** The values to show for a test sent with no answer yet: as they were sent, whatever else is typed. */
export function typedAsSent(body: EnterBody): Typed {
  return Object.fromEntries(body.values.map(value => [value.analyteId, typeof value.value === "number" ? asTyped(value.value) : value.value]));
}

export function resultProblems(work: ReturnType<typeof resultWork>, draft: ResultDraft, intent: "release" | "save"): Problems {
  const problems: Problems = {};
  for (const test of work.typed) {
    const body = valuesBody(test, draft.typed);
    if (!body.ok)
      problems.values = { ...problems.values, ...body.problems };
  }
  if (work.typed.length === 0 && work.toRelease.length === 0)
    problems.nothing = words.problems.nothingTyped;
  if (intent === "release" && reasonText(draft.reason) === null)
    problems.reason = words.problems.reason;
  if (intent === "release" && work.asked.length > 0) {
    const told = toldBody(work.told);
    if (!told.ok)
      problems.told = told.problems;
  }
  return problems;
}

/**
 * Presses Release or Save for a specimen's results. What waits for its
 * answer goes first. A release then sends what earlier presses entered, with
 * who was told; enters each test typed; stops if one is critical, for who
 * was told to be asked; and releases them. A save only enters them, and
 * hands over any not released yet.
 */
export async function pressResults(
  intent: "release" | "save",
  { latest, draft, waiting }: {
    /** The specimen as the list now has it, given the results known here: the list is read while a press runs. */
    latest: (known: ResultDraft["results"]) => Specimen;
    draft: ResultDraft;
    waiting: ResultWaiting;
  },
  send: {
    enter: (sent: EnterSent) => Promise<WriteState<EnterSent, LabResult>>;
    release: (sent: ReleaseSent) => Promise<WriteState<ReleaseSent, Acted>>;
  },
  change: (update: (known: ResultDraft) => ResultDraft) => void,
): Promise<Pressed> {
  let now = draft;
  const apply = (update: (known: ResultDraft) => ResultDraft) => {
    now = update(now);
    change(update);
  };
  const work = () => resultWork(latest(now.results), { ...now, pressing: false }, { enter: null, release: null });

  const released: Acted[] = [];
  const saved = new Set<string>();
  const did = (): LabDone[] => {
    // One the list shows dealt with since is not waiting for a second person: its part of the panel says where it is.
    const waits = work().shown.flatMap(({ known }) => (known && saved.has(known.orderItemId) ? [known.name] : []));
    return [...said(released), ...(waits.length > 0 ? [{ kind: "saved" as const, tests: waits, at: clockTime(apiNow()) }] : [])];
  };
  // Whether a refusal stopped the press: one it went on past, as dealt with by someone else, did not.
  let stoppedRefused = false;
  const stopped = (): Pressed => ({ kind: "stopped", refused: stoppedRefused, did: did() });

  const testNamed = (item: string | undefined) => latest(now.results).tests.find(test => test.orderItemId === item)?.name ?? null;

  async function enter(sent: EnterSent): Promise<boolean> {
    const ended = await send.enter(sent);
    if (ended.kind !== "done") {
      if (ended.kind === "refused") {
        stoppedRefused = true;
        apply(known => ({ ...known, refused: { step: "enter", test: testNamed(sent.body.orderItemId), error: ended.error } }));
      }
      return false;
    }
    const result = ended.result;
    apply(known => ({
      ...known,
      results: { ...known.results, [result.orderItemId]: result },
      ...(intent === "release" ? { toRelease: [...known.toRelease, result.orderItemId] } : {}),
    }));
    if (intent === "save")
      saved.add(result.orderItemId);
    return true;
  }

  /** Whether the press goes on: released, or dealt with by someone else. */
  async function release(sent: ReleaseSent): Promise<boolean> {
    const ended = await send.release(sent);
    if (ended.kind === "refused") {
      const item = Object.keys(now.results).find(known => now.results[known]?.id === sent.resultId);
      const dropped = dealtWith(ended.error);
      apply(known => ({
        ...known,
        refused: { step: "release", test: testNamed(item), error: ended.error },
        toRelease: dropped ? known.toRelease.filter(known => known !== item) : known.toRelease,
      }));
      stoppedRefused = !dropped;
      return dropped;
    }
    if (ended.kind !== "done")
      return false;
    const acted = ended.result;
    apply(known => ({
      ...known,
      results: { ...known.results, [acted.orderItemId]: acted },
      toRelease: known.toRelease.filter(item => item !== acted.orderItemId),
    }));
    released.push(acted);
    return true;
  }

  async function releaseAll(): Promise<boolean> {
    const left = work();
    const told = left.asked.length > 0 ? toldBody(left.told) : null;
    for (const result of left.toRelease) {
      const asked = left.asked.includes(result);
      if (asked && !told?.ok)
        return false;
      if (!(await release({ resultId: result.id, body: { reason: reasonText(now.reason)!, ...(asked && told?.ok ? { told: told.told } : {}) } })))
        return false;
    }
    return true;
  }

  function finish(): Pressed {
    if (intent === "save")
      now.toRelease.forEach(item => saved.add(item));
    // The reason and who was told are asked again at the next press: never carried over.
    apply(known => ({ ...known, reason: null, told: emptyTold, toldFor: [], ...(intent === "save" ? { toRelease: [] } : {}) }));
    return { kind: "done", did: did() };
  }

  apply(known => ({ ...known, intent, refused: "none" }));
  const replayed = waiting.enter !== null || waiting.release !== null;
  if (waiting.enter && !(await enter(waiting.enter)))
    return stopped();
  if (waiting.release && !(await release(waiting.release)))
    return stopped();

  // An answer just come may be the first to say the API's time: the day is kept before anything is sent on it. The time
  // is read once, as the screen takes the change in later, when it may say another day.
  const time = apiTime.now();
  apply(known => ({ ...known, told: withDay(known.told, time) }));
  const left = work();
  if (replayed && left.typed.length === 0 && (intent === "save" || left.toRelease.length === 0))
    return finish();
  // Sent again, and only now asked about: nobody has been told yet, which is not a mistake to point at.
  if (replayed && intent === "release" && left.asked.length > 0 && untouched(left.told))
    return stopped();
  const problems = resultProblems(left, now, intent);
  if (any(problems))
    return { kind: "problems", problems, did: did() };

  // What is known already goes out first, with the call made about it, before anything new is entered.
  if (intent === "release" && !(await releaseAll()))
    return stopped();
  for (const test of left.typed) {
    const body = valuesBody(test, now.typed);
    if (!body.ok || !(await enter({ specimenId: latest(now.results).id, body: body.body })))
      return stopped();
  }
  if (intent === "save")
    return finish();
  if (work().asked.length > 0)
    return stopped();
  return (await releaseAll()) ? finish() : stopped();
}

// ---------------------------------------------------------------------------
// Results to check: verified, or one's own released
// ---------------------------------------------------------------------------

/** What is chosen and done for one specimen's results to check, kept by the desk while the lab works on others. */
export interface CheckDraft {
  reason: Reason;
  told: ToldDraft;
  toldFor: string[];
  /** The results verified or released from here, by result, as the API answered. */
  acted: Record<string, Acted>;
  /** Results someone else has dealt with since. */
  gone: string[];
  pressing: boolean;
  refused: Refused;
}

export const emptyCheckDraft: CheckDraft = { reason: null, told: emptyTold, toldFor: [], acted: {}, gone: [], pressing: false, refused: null };

/** Where a group of results to check stands. `waiting` is the result whose step has no answer yet. */
export function checkWork(group: CheckGroup, draft: CheckDraft, waiting: string | null) {
  const left = group.results.filter(result => !draft.acted[result.id] && !draft.gone.includes(result.id));
  const asked = critical(left);
  return {
    left,
    asked,
    told: toldCovering(draft.told, draft.toldFor, asked),
    waits: waiting !== null,
    held: draft.pressing || waiting !== null,
    finished: left.length === 0 && waiting === null && !draft.pressing,
  };
}

/** Presses Verify, or Release for one's own: what waits for its answer first, then each result left. */
export async function pressCheck(
  { group, draft, waiting }: { group: CheckGroup; draft: CheckDraft; waiting: ReleaseSent | VerifySent | null },
  send: (sent: ReleaseSent | VerifySent) => Promise<WriteState<ReleaseSent | VerifySent, Acted>>,
  change: (update: (known: CheckDraft) => CheckDraft) => void,
): Promise<Pressed> {
  let now = draft;
  const apply = (update: (known: CheckDraft) => CheckDraft) => {
    now = update(now);
    change(update);
  };
  const work = () => checkWork(group, { ...now, pressing: false }, null);

  const acted: Acted[] = [];
  let stoppedRefused = false;
  const stopped = (): Pressed => ({ kind: "stopped", refused: stoppedRefused, did: said(acted) });

  /** Whether the press goes on: done, or dealt with by someone else. */
  async function act(sent: ReleaseSent | VerifySent): Promise<boolean> {
    const ended = await send(sent);
    if (ended.kind === "refused") {
      const dropped = dealtWith(ended.error);
      const test = group.results.find(result => result.id === sent.resultId)?.name ?? null;
      apply(known => ({ ...known, refused: { step: group.mode, test, error: ended.error }, gone: dropped ? [...known.gone, sent.resultId] : known.gone }));
      stoppedRefused = !dropped;
      return dropped;
    }
    if (ended.kind !== "done")
      return false;
    const answer = ended.result;
    apply(known => ({ ...known, acted: { ...known.acted, [answer.id]: answer } }));
    acted.push(answer);
    return true;
  }

  function finish(): Pressed {
    apply(known => ({ ...known, reason: null, told: emptyTold, toldFor: [] }));
    return { kind: "done", did: said(acted) };
  }

  apply(known => ({ ...known, refused: "none" }));
  if (waiting && !(await act(waiting)))
    return stopped();
  const time = apiTime.now();
  apply(known => ({ ...known, told: withDay(known.told, time) }));
  const left = work();
  if (waiting && left.left.length === 0)
    return finish();
  if (waiting && left.asked.length > 0 && untouched(left.told))
    return stopped();

  const problems: Problems = {};
  const reason = reasonText(now.reason);
  if (group.mode === "release" && reason === null)
    problems.reason = words.problems.reason;
  const told = left.asked.length > 0 ? toldBody(left.told) : null;
  if (told && !told.ok)
    problems.told = told.problems;
  if (any(problems))
    return { kind: "problems", problems, did: said(acted) };

  for (const result of left.left) {
    const toldFor = told?.ok && left.asked.includes(result) ? { told: told.told } : {};
    const sent: ReleaseSent | VerifySent = group.mode === "verify"
      ? { resultId: result.id, body: toldFor }
      : { resultId: result.id, body: { reason: reason!, ...toldFor } };
    if (!(await act(sent)))
      return stopped();
  }
  return finish();
}
