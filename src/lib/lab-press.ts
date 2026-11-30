/**
 * What a press of the lab's dark button does, apart from the panel that
 * shows it, so every order in which answers can come, be lost or be refused
 * is tested (`lab-press.test.ts`).
 *
 * Four rules hold for both panels:
 * - a step with no answer is sent again first, as it was sent, before
 *   anything is checked or asked: its form is held, so nothing on it could
 *   be put right;
 * - work is finished only once no step waits for its answer;
 * - who was told covers only the critical results that were on the form as
 *   it was filled in;
 * - a result the API says someone else has since released, verified or
 *   corrected is dropped, and the press goes on with the rest. Nothing else
 *   drops one: work leaves the panel only once the API says it is done.
 */
import type { WriteState } from "@/lib/api/repeat-safe";

import { ApiError } from "@/lib/api/refusal";
import { clockTime } from "@/lib/dates";
import { type Acted, type CheckGroup, emptyTold, type EnterBody, type LabResult, type Reason, reasonText, type Specimen, type SpecimenTest, testsTyped, type Told, toldBody, type ToldDraft, type ToldField, type Typed, valuesBody } from "@/lib/lab";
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

/** How a press ended: what to put right, what was done, or stopped (an answer is missing, refused, or something is now asked). */
export type Pressed = { kind: "problems"; problems: Problems } | { kind: "done"; done: LabDone } | { kind: "stopped" };

const STOPPED: Pressed = { kind: "stopped" };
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

/**
 * What the last press was refused, and for which test: shown until the next
 * press, though the press went on with the rest. `none` once a press was
 * refused nothing; null until one is made here, when the action's own state
 * says what an earlier desk was refused.
 */
export type Refused = { step: "enter" | "release" | "verify"; test: string | null; error: unknown } | "none" | null;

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
  /** Of those, the ones released, or saved for a second person, since the last Done. */
  released: string[];
  saved: string[];
  /** The slip, as the last release answered. */
  report: Acted["report"];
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
  released: [],
  saved: [],
  report: null,
  intent: "release",
  pressing: false,
  refused: null,
};

/** The steps of a specimen's results sent and not answered yet. */
export interface ResultWaiting { enter: EnterSent | null; release: ReleaseSent | null }

const RANK = { entered: 0, released: 1, verified: 2, superseded: 3 } as const;

/**
 * Where a specimen's results stand: what is open, typed, to release, asked
 * about, waiting and finished. `listed` is whether the lab's list still has
 * the specimen, as it does until every test on it has a result.
 */
export function resultWork(specimen: Specimen, draft: ResultDraft, waiting: ResultWaiting, listed = true) {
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
  const releasedHere = Object.values(draft.results).some(result => result.status === "released");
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
    /**
     * Where the order's slip may be asked for, once something on the specimen
     * was released from here: on finished work; or beside the form, when the
     * list has dropped the specimen with a test still open here, so another
     * desk may have resulted it. Not while this desk has something to release.
     */
    slip: !releasedHere ? null : finished ? "finished" as const : !listed && !held && toRelease.length === 0 ? "left" as const : null,
  };
}

/** The values to show for a test sent with no answer yet: as they were sent, whatever else is typed. */
export function typedAsSent(body: EnterBody): Typed {
  return Object.fromEntries(body.values.map(value => [value.analyteId, String(value.value)]));
}

function resultProblems(work: ReturnType<typeof resultWork>, draft: ResultDraft, intent: "release" | "save", today: string): Problems {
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
    const told = toldBody(work.told, today);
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
  { specimen, draft, waiting, today }: { specimen: Specimen; draft: ResultDraft; waiting: ResultWaiting; today: string },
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
  const work = () => resultWork(specimen, { ...now, pressing: false }, { enter: null, release: null });

  const testNamed = (item: string | undefined) => specimen.tests.find(test => test.orderItemId === item)?.name ?? null;

  async function enter(sent: EnterSent): Promise<boolean> {
    const ended = await send.enter(sent);
    if (ended.kind !== "done") {
      if (ended.kind === "refused")
        apply(known => ({ ...known, refused: { step: "enter", test: testNamed(sent.body.orderItemId), error: ended.error } }));
      return false;
    }
    const result = ended.result;
    apply(known => ({
      ...known,
      results: { ...known.results, [result.orderItemId]: result },
      ...(intent === "release" ? { toRelease: [...known.toRelease, result.orderItemId] } : { saved: [...known.saved, result.orderItemId] }),
    }));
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
      return dropped;
    }
    if (ended.kind !== "done")
      return false;
    const acted = ended.result;
    apply(known => ({
      ...known,
      results: { ...known.results, [acted.orderItemId]: acted },
      toRelease: known.toRelease.filter(item => item !== acted.orderItemId),
      released: [...known.released, acted.orderItemId],
      report: acted.report,
    }));
    return true;
  }

  async function releaseAll(): Promise<boolean> {
    const left = work();
    const told = left.asked.length > 0 ? toldBody(left.told, today) : null;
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
    const named = (items: string[]) => items.map(item => now.results[item]).filter((result): result is LabResult => result !== undefined);
    // One the worklist shows dealt with since is not waiting for a second person: its part of the panel says where it is.
    const waitingForSecond = new Set([...now.toRelease, ...now.saved]);
    const handedOver = intent === "save" ? work().shown.flatMap(({ known }) => (known && waitingForSecond.has(known.orderItemId) ? [known] : [])) : [];
    const released = intent === "release" ? named(now.released) : [];
    const { report } = now;
    // The reason and who was told are asked again at the next press: never carried over.
    apply(known => ({ ...known, reason: null, told: emptyTold, toldFor: [], ...(intent === "save" ? { toRelease: [], saved: [] } : { released: [] }) }));
    const last = released.at(-1);
    if (last)
      return { kind: "done", done: { kind: "released", tests: released.map(result => result.name), at: clockTime(new Date(last.releasedAt ?? Date.now())), reason: last.releaseReason ?? "", report } };
    return handedOver.length > 0 ? { kind: "done", done: { kind: "saved", tests: handedOver.map(result => result.name), at: clockTime(new Date()) } } : STOPPED;
  }

  apply(known => ({ ...known, intent, refused: "none" }));
  const replayed = waiting.enter !== null || waiting.release !== null;
  if (waiting.enter && !(await enter(waiting.enter)))
    return STOPPED;
  if (waiting.release && !(await release(waiting.release)))
    return STOPPED;

  const left = work();
  if (replayed && left.typed.length === 0 && (intent === "save" || left.toRelease.length === 0))
    return finish();
  // Sent again, and only now asked about: nobody has been told yet, which is not a mistake to point at.
  if (replayed && intent === "release" && left.asked.length > 0 && untouched(left.told))
    return STOPPED;
  const problems = resultProblems(left, now, intent, today);
  if (any(problems))
    return { kind: "problems", problems };

  // What is known already goes out first, with the call made about it, before anything new is entered.
  if (intent === "release" && !(await releaseAll()))
    return STOPPED;
  for (const test of left.typed) {
    const body = valuesBody(test, now.typed);
    if (!body.ok || !(await enter({ specimenId: specimen.id, body: body.body })))
      return STOPPED;
  }
  if (intent === "save")
    return finish();
  if (work().asked.length > 0)
    return STOPPED;
  return (await releaseAll()) ? finish() : STOPPED;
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
  /** Of those, the ones since the last Done. */
  round: string[];
  /** Results someone else has dealt with since. */
  gone: string[];
  pressing: boolean;
  refused: Refused;
}

export const emptyCheckDraft: CheckDraft = { reason: null, told: emptyTold, toldFor: [], acted: {}, round: [], gone: [], pressing: false, refused: null };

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
  { group, draft, waiting, today }: { group: CheckGroup; draft: CheckDraft; waiting: ReleaseSent | VerifySent | null; today: string },
  send: (sent: ReleaseSent | VerifySent) => Promise<WriteState<ReleaseSent | VerifySent, Acted>>,
  change: (update: (known: CheckDraft) => CheckDraft) => void,
): Promise<Pressed> {
  let now = draft;
  const apply = (update: (known: CheckDraft) => CheckDraft) => {
    now = update(now);
    change(update);
  };
  const work = () => checkWork(group, { ...now, pressing: false }, null);

  /** Whether the press goes on: done, or dealt with by someone else. */
  async function act(sent: ReleaseSent | VerifySent): Promise<boolean> {
    const ended = await send(sent);
    if (ended.kind === "refused") {
      const dropped = dealtWith(ended.error);
      const test = group.results.find(result => result.id === sent.resultId)?.name ?? null;
      apply(known => ({ ...known, refused: { step: group.mode, test, error: ended.error }, gone: dropped ? [...known.gone, sent.resultId] : known.gone }));
      return dropped;
    }
    if (ended.kind !== "done")
      return false;
    const answer = ended.result;
    apply(known => ({ ...known, acted: { ...known.acted, [answer.id]: answer }, round: [...known.round, answer.id] }));
    return true;
  }

  function finish(): Pressed {
    const round = now.round.map(id => now.acted[id]);
    apply(known => ({ ...known, reason: null, told: emptyTold, toldFor: [], round: [] }));
    const last = round.at(-1);
    if (!last)
      return STOPPED;
    const tests = round.map(result => result.name);
    return {
      kind: "done",
      done: group.mode === "verify"
        ? { kind: "verified", tests, at: clockTime(new Date(last.verifiedAt ?? Date.now())), report: last.report }
        : { kind: "released", tests, at: clockTime(new Date(last.releasedAt ?? Date.now())), reason: last.releaseReason ?? "", report: last.report },
    };
  }

  apply(known => ({ ...known, refused: "none" }));
  if (waiting && !(await act(waiting)))
    return STOPPED;
  const left = work();
  if (waiting && left.left.length === 0)
    return finish();
  if (waiting && left.asked.length > 0 && untouched(left.told))
    return STOPPED;

  const problems: Problems = {};
  const reason = reasonText(now.reason);
  if (group.mode === "release" && reason === null)
    problems.reason = words.problems.reason;
  const told = left.asked.length > 0 ? toldBody(left.told, today) : null;
  if (told && !told.ok)
    problems.told = told.problems;
  if (any(problems))
    return { kind: "problems", problems };

  for (const result of left.left) {
    const toldFor = told?.ok && left.asked.includes(result) ? { told: told.told } : {};
    const sent: ReleaseSent | VerifySent = group.mode === "verify"
      ? { resultId: result.id, body: toldFor }
      : { resultId: result.id, body: { reason: reason!, ...toldFor } };
    if (!(await act(sent)))
      return STOPPED;
  }
  return finish();
}
