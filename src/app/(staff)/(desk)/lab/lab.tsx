"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import type { CorrectDraft, Found } from "@/lib/correction";
import type { CheckGroup, Rejection, Specimen, ToCollect, Worklist } from "@/lib/lab";
import type { CheckDraft, LabDone, ResultDraft } from "@/lib/lab-press";
import type { ReasonPick } from "@/lib/reasons";

import { DeskLayout } from "@/components/desk-layout";
import { Shell } from "@/components/desk-panel";
import { useWorking } from "@/components/facility-gate";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Part, Row } from "@/components/work-list";
import { useDebounced } from "@/hooks/use-debounced";
import { useKept } from "@/hooks/use-kept";
import { FIND_MAX_LENGTH, FIND_MIN_LENGTH, FOUND_MOST, labWorklistKey, useFoundSpecimens, useLabWorklist } from "@/hooks/use-lab";
import { hasAction, useAwaitedAmong } from "@/hooks/use-repeat-safe";
import { apiNow } from "@/lib/api/clock";
import { failureText } from "@/lib/api/refusal";
import { emptyCorrectDraft, foundStatus } from "@/lib/correction";
import { businessDate, clockTime, dayWithin } from "@/lib/dates";
import { asListed, checkGroups, chosenListed, enteredByWords, rejectedWhy, retakeListed } from "@/lib/lab";
import { actedHere, emptyCheckDraft, emptyResultDraft } from "@/lib/lab-press";
import { pressEnded, pressing, type PressedWork, pressSeen } from "@/lib/pressed-work";
import { NO_REASON } from "@/lib/reasons";
import { ageWords } from "@/lib/triage";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

import { checkAction, CheckPanel } from "./check-panel";
import { collectAction, CollectPanel } from "./collect-panel";
import { correctAction, CorrectPanel, correctReleaseAction } from "./correct-panel";
import { WorkBadges } from "./parts";
import { rejectAction, RejectPanel, retakeAction } from "./reject-panel";
import { enterAction, releaseAction, ResultPanel } from "./result-panel";

const words = en.lab;
const said = en.lab.correction;

/** How many pieces of finished work the list keeps to open again. */
const FINISHED_KEPT = 5;

/** Results, of a specimen or to check: work that is pressed, and finished. */
type Results = { kind: "specimen"; specimen: Specimen } | { kind: "check"; group: CheckGroup };

/**
 * What the lab has chosen to work on: tests to collect, a specimen to result or to reject and take again, results to
 * check, or a finished specimen found to correct its results.
 */
type Chosen = { kind: "collect"; due: ToCollect } | Results | { kind: "reject"; specimen: Specimen; unasked?: true } | { kind: "correct"; found: Found };

const collectKey = (due: ToCollect) => `collect:${due.orderId}:${due.specimenType}`;
const specimenKey = (id: string) => `specimen:${id}`;
const checkKey = (group: CheckGroup) => `check:${group.specimenId}:${group.mode}`;
const rejectKey = (id: string) => `reject:${id}`;
const correctKey = (id: string) => `correct:${id}`;

function keyOf(chosen: Chosen): string {
  switch (chosen.kind) {
    case "collect": return collectKey(chosen.due);
    case "specimen": return specimenKey(chosen.specimen.id);
    case "reject": return rejectKey(chosen.specimen.id);
    case "check": return checkKey(chosen.group);
    case "correct": return correctKey(chosen.found.id);
  }
}

/** Whose work it is, and its line in the list: the lab number once it has one, else the specimen, and the tests. */
function described(work: Chosen): { name: string; line: string[] } {
  if (work.kind === "collect")
    return { name: work.due.patient.name, line: [words.specimen[work.due.specimenType], work.due.tests.map(test => test.name).join(", ")] };
  const head = work.kind === "check" ? work.group.results[0] : work.kind === "correct" ? work.found : work.specimen;
  return { name: head.patient.name, line: [head.accessionNumber, (work.kind === "check" ? work.group.results : work.kind === "correct" ? work.found.tests : work.specimen.tests).map(test => test.name).join(", ")] };
}

/** The repeat-safe actions a press on this work sends. */
function actionsOf(work: Chosen): string[] {
  switch (work.kind) {
    case "collect": return [collectAction(work.due)];
    case "specimen": return [enterAction(work.specimen.id), releaseAction(work.specimen.id)];
    case "reject": return [rejectAction(work.specimen.id), retakeAction(work.specimen.id)];
    case "check": return [checkAction(work.group)];
    case "correct": return [correctAction(work.found.id), correctReleaseAction(work.found.id)];
  }
}

/**
 * The lab's desk: its work on the left (tests to collect, specimens in the
 * lab, results to verify), and what is chosen on the right, with one dark
 * button that does the work (`../api/SPEC.md` §7.9).
 *
 * What is typed for each specimen is kept here, so turning to another and
 * coming back loses nothing; with what was pressed and finished, it is kept
 * while another desk is open too (`hooks/use-kept.ts`). What is chosen is held while the worklist's
 * next read no longer lists it, so a press that stopped short can go on.
 */
export function LabDesk() {
  const { facility } = useWorking();
  const queryClient = useQueryClient();
  const worklist = useLabWorklist();
  const list = worklist.data;
  const groups = list ? checkGroups(list.toVerify, facility.membershipId) : { toCheck: [], waiting: 0 };
  const [chosen, setChosen] = useState<Chosen | null>(null);
  // What was last done for each piece of work, shown with it whenever it is open: a slip released while the lab was
  // with another patient is still there to print.
  const [dones, setDones] = useKept<Record<string, LabDone[]>>("lab:dones", () => ({}));
  // The work finished here, newest first: once it leaves the worklist, it is opened again from here, its slip with it.
  const [finishedWork, setFinishedWork] = useKept<{ key: string; work: Results }[]>("lab:finished", () => []);
  // The work pressed here, within reach until what came of it was seen, though the worklist may no longer list it
  // (`lib/pressed-work.ts`).
  const [pressedWork, setPressedWork] = useKept<PressedWork<Chosen>>("lab:pressed", () => ({}));
  const awaited = useAwaitedAmong(Object.values(pressedWork).flatMap(({ work }) => actionsOf(work)));
  const [results, setResults] = useKept<Record<string, ResultDraft>>("lab:results", () => ({}));
  const [checks, setChecks] = useKept<Record<string, CheckDraft>>("lab:checks", () => ({}));
  const [whys, setWhys] = useKept<Record<string, ReasonPick<Rejection>>>("lab:whys", () => ({}));
  const [corrections, setCorrections] = useKept<Record<string, CorrectDraft>>("lab:corrections", () => ({}));
  // What is chosen now, for an answer that comes after the lab turned to another.
  const chosenNow = useRef<string | null>(null);
  const key = chosen ? keyOf(chosen) : null;
  useEffect(() => {
    chosenNow.current = key;
    // Once the desk is left, nothing is looked at: an answer that comes meanwhile is kept for when it is opened again.
    return () => {
      chosenNow.current = null;
    };
  }, [key]);

  // A specimen chosen is kept as the worklist last listed it. One chosen for its results that the list has to take
  // again was rejected meanwhile, and is shown so, with Take again, though nobody asked for whom to reach yet: unless a
  // write of its results has something to show, a Try again or an answer not seen, which its results panel shows first.
  const retake = chosen?.kind === "specimen" && !actionsOf(chosen).some(hasAction) ? retakeListed(chosen.specimen, list) : undefined;
  const fresh = chosen?.kind === "specimen" || chosen?.kind === "reject" ? chosenListed(chosen, list) : undefined;
  if (retake)
    setChosen({ kind: "reject", specimen: retake, unasked: true });
  else if ((chosen?.kind === "specimen" || chosen?.kind === "reject") && fresh && fresh !== chosen.specimen)
    setChosen({ ...chosen, specimen: fresh });
  // The specimens the worklist has listed: one it no longer has was dropped, not one just collected that it has yet to list.
  const [listedOnce, setListedOnce] = useState<ReadonlySet<string>>(new Set());
  const newlyListed = list?.inLab.filter(specimen => !listedOnce.has(specimen.id)) ?? [];
  if (newlyListed.length > 0)
    setListedOnce(new Set([...listedOnce, ...newlyListed.map(specimen => specimen.id)]));
  // What the list says at any time, for a press that is still running when it is read again.
  const listNow = useRef({ list, listedOnce });
  useEffect(() => {
    listNow.current = { list, listedOnce };
  }, [list, listedOnce]);

  function choose(next: Chosen) {
    setChosen(next);
    chosenNow.current = keyOf(next);
  }

  function readAgain() {
    void queryClient.invalidateQueries({ queryKey: labWorklistKey });
  }

  function collected(due: ToCollect, specimen: Specimen) {
    setDones(known => ({ ...known, [specimenKey(specimen.id)]: [{ kind: "collected", number: specimen.accessionNumber }] }));
    // Collected after the lab turned to another: the specimen is in the lab's list, and what is shown stays.
    if (chosenNow.current === collectKey(due))
      choose({ kind: "specimen", specimen });
  }

  /** Rejected while the lab looks at it, for rejecting or for its results: it is shown rejected, with Take again. */
  function rejected(specimen: Specimen) {
    if (chosenNow.current === rejectKey(specimen.id) || chosenNow.current === specimenKey(specimen.id))
      choose({ kind: "reject", specimen });
  }

  /** Taken again: the new specimen has the day's next number, shown large to write on the tube, as after collecting. */
  function retaken(from: Specimen, specimen: Specimen) {
    setDones(known => ({ ...known, [specimenKey(specimen.id)]: [{ kind: "collected", number: specimen.accessionNumber }] }));
    if (chosenNow.current === rejectKey(from.id))
      choose({ kind: "specimen", specimen });
  }

  function pressed(work: Chosen) {
    setPressedWork(known => pressing(known, keyOf(work), work));
  }

  /** The panel of this work is shown, and watches it itself from now on: a refusal on it is seen there. */
  function seen(at: string) {
    setPressedWork(known => pressSeen(known, at));
  }

  /** A press on this work ended, and the worklist is read again, whatever came of it. */
  function ending(at: string, outcome: "done" | "refused" | "no_answer") {
    const looking = chosenNow.current === at;
    setPressedWork(known => pressEnded(known, at, outcome, looking));
    readAgain();
    // A correction moves the specimen found on: its row says so once found again, and the specimen opened is read
    // again, for its next correction to start from what was sent.
    if (at.startsWith(correctKey(""))) {
      void queryClient.invalidateQueries({ queryKey: ["lab", "specimens"] });
      void queryClient.invalidateQueries({ queryKey: ["lab", "specimen", at.slice(correctKey("").length)], exact: true });
    }
  }

  function did(work: Results, what: LabDone[]) {
    const at = keyOf(work);
    setDones(known => ({ ...known, [at]: what }));
    if (what.some(done => done.kind === "released" || done.kind === "verified"))
      setFinishedWork(known => [{ key: at, work }, ...known.filter(done => done.key !== at)].slice(0, FINISHED_KEPT));
  }

  const shownDid = key ? dones[key] ?? [] : [];
  const checkShown = chosen?.kind === "check" ? groups.toCheck.find(group => checkKey(group) === key) ?? chosen.group : null;
  // Finished work the worklist no longer lists: still listed it is opened from there.
  const listed = new Set([
    ...(list?.toCollect.map(collectKey) ?? []),
    ...(list?.toRecollect.map(specimen => rejectKey(specimen.id)) ?? []),
    ...(list?.inLab.map(specimen => specimenKey(specimen.id)) ?? []),
    ...groups.toCheck.map(checkKey),
  ]);
  const unanswered = Object.entries(pressedWork).flatMap(([at, { work }]): [string, Chosen][] => (!listed.has(at) && actionsOf(work).some(name => awaited.includes(name)) ? [[at, work]] : []));
  const notDone = Object.entries(pressedWork).flatMap(([at, { work, refused }]): [string, Chosen][] => (refused ? [[at, work]] : []));
  const finishedShown = finishedWork
    .filter(({ key }) => !listed.has(key) && ![...unanswered, ...notDone].some(([at]) => at === key))
    .map(({ key, work }) => ({ key, work, acted: actedHere((work.kind === "specimen" ? results[work.specimen.id]?.results : checks[key]?.acted) ?? {}) }));

  return (
    <DeskLayout
      list={(
        <WorkList
          list={list}
          toCheck={groups.toCheck}
          waiting={groups.waiting}
          chosenKey={key}
          failure={worklist.error}
          onRetry={() => void worklist.refetch()}
          onChoose={choose}
          unanswered={unanswered}
          notDone={notDone}
          finished={finishedShown}
        />
      )}
      title={words.work}
      listName={en.desk.workList}
      open={chosen !== null}
      openKey={key}
    >
      {chosen === null
        ? (
            <Shell>
              <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
                <h1 className="text-title font-bold">{words.nobodyChosen}</h1>
                <p className="max-w-[460px] text-secondary-foreground">{words.nobodyChosenHelp}</p>
              </div>
            </Shell>
          )
        : chosen.kind === "collect"
          ? (
              <CollectPanel
                key={key}
                due={list?.toCollect.find(due => collectKey(due) === key) ?? chosen.due}
                onShown={() => seen(collectKey(chosen.due))}
                onPress={() => pressed(chosen)}
                onPressed={outcome => ending(collectKey(chosen.due), outcome)}
                onCollected={specimen => collected(chosen.due, specimen)}
              />
            )
          : chosen.kind === "specimen"
            ? (
                <ResultPanel
                  key={key}
                  specimen={asListed(chosen.specimen, list, listedOnce.has(chosen.specimen.id), results[chosen.specimen.id]?.results ?? {})}
                  latest={known => asListed(chosen.specimen, listNow.current.list, listNow.current.listedOnce.has(chosen.specimen.id), known)}
                  draft={results[chosen.specimen.id] ?? emptyResultDraft}
                  setDraft={update => setResults(known => ({ ...known, [chosen.specimen.id]: update(known[chosen.specimen.id] ?? emptyResultDraft) }))}
                  did={shownDid}
                  onShown={() => seen(specimenKey(chosen.specimen.id))}
                  onPress={() => pressed(chosen)}
                  onPressed={outcome => ending(specimenKey(chosen.specimen.id), outcome)}
                  onDid={what => did(chosen, what)}
                  onReject={() => choose({ kind: "reject", specimen: chosen.specimen })}
                />
              )
            : chosen.kind === "reject"
              ? (
                  <RejectPanel
                    key={key}
                    specimen={chosen.specimen}
                    why={whys[chosen.specimen.id] ?? NO_REASON}
                    setWhy={why => setWhys(known => ({ ...known, [chosen.specimen.id]: why }))}
                    onShown={() => seen(rejectKey(chosen.specimen.id))}
                    onPress={specimen => pressed({ kind: "reject", specimen })}
                    onPressed={outcome => ending(rejectKey(chosen.specimen.id), outcome)}
                    onRejected={rejected}
                    onRetaken={specimen => retaken(chosen.specimen, specimen)}
                    onBack={chosen.specimen.status === "rejected" ? null : () => choose({ kind: "specimen", specimen: chosen.specimen })}
                    contactAsked={!chosen.unasked}
                  />
                )
              : chosen.kind === "check"
                ? (
                <CheckPanel
                  key={key}
                  group={checkShown ?? chosen.group}
                  draft={checks[checkKey(chosen.group)] ?? emptyCheckDraft}
                  setDraft={update => setChecks(known => ({ ...known, [checkKey(chosen.group)]: update(known[checkKey(chosen.group)] ?? emptyCheckDraft) }))}
                  did={shownDid}
                  onShown={() => seen(checkKey(chosen.group))}
                  onPress={() => pressed({ kind: "check", group: checkShown ?? chosen.group })}
                  onPressed={outcome => ending(checkKey(chosen.group), outcome)}
                  onDid={what => did({ kind: "check", group: checkShown ?? chosen.group }, what)}
                />
              )
                : (
                    // A correction is not kept under Finished here: the specimen is found again from the search.
                    <CorrectPanel
                      key={key}
                      found={chosen.found}
                      draft={corrections[chosen.found.id] ?? emptyCorrectDraft}
                      setDraft={update => setCorrections(known => ({ ...known, [chosen.found.id]: update(known[chosen.found.id] ?? emptyCorrectDraft) }))}
                      did={shownDid}
                      onShown={() => seen(correctKey(chosen.found.id))}
                      onPress={() => pressed(chosen)}
                      onPressed={outcome => ending(correctKey(chosen.found.id), outcome)}
                      onDid={what => setDones(known => ({ ...known, [correctKey(chosen.found.id)]: what }))}
                    />
                  )}
    </DeskLayout>
  );
}

/** The lab's work: to collect, in the lab, and to verify, each row opening its work on the right. */
function WorkList({ list, toCheck, waiting, chosenKey, failure, onRetry, onChoose, unanswered, notDone, finished }: {
  list: Worklist | undefined;
  toCheck: CheckGroup[];
  waiting: number;
  chosenKey: string | null;
  failure: unknown;
  onRetry: () => void;
  onChoose: (chosen: Chosen) => void;
  unanswered: [string, Chosen][];
  /** Refused while the lab was with another patient, and not seen yet. */
  notDone: [string, Chosen][];
  finished: { key: string; work: Results; acted: ReturnType<typeof actedHere> }[];
}) {
  const today = businessDate(apiNow());
  return (
    <section aria-label={words.work} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-card p-5">
      <FindFinished chosenKey={chosenKey} onChoose={onChoose} />
      {list
        ? (
            <>
              <Kept title={words.notDone} kept={notDone} chosenKey={chosenKey} actionLabel={words.openNotDone} onChoose={onChoose} />
              <Kept title={words.noAnswerYet} kept={unanswered} chosenKey={chosenKey} actionLabel={words.openWaiting} onChoose={onChoose} />
              {list.toRecollect.length > 0 && (
                <Part title={words.toRecollect} count={list.toRecollect.length}>
                  {list.toRecollect.map(specimen => (
                    <Row
                      key={specimen.id}
                      chosen={chosenKey === rejectKey(specimen.id)}
                      name={specimen.patient.name}
                      line={[specimen.accessionNumber, words.specimen[specimen.specimenType], rejectedWhy(specimen)].join(" · ")}
                      badges={<WorkBadges work={specimen} />}
                      action={words.takeAgain}
                      actionLabel={words.takeAgainWho(specimen.patient.name)}
                      onChoose={() => onChoose({ kind: "reject", specimen })}
                    />
                  ))}
                </Part>
              )}
              <Part title={words.toCollect} count={list.toCollect.length}>
                {list.toCollect.map(due => (
                  <Row
                    key={collectKey(due)}
                    chosen={chosenKey === collectKey(due)}
                    name={due.patient.name}
                    line={[words.specimen[due.specimenType], due.tests.map(test => test.name).join(", ")].join(" · ")}
                    badges={<WorkBadges work={due} />}
                    note={due.visitEndedAt ? words.visitEnded(dayWithin(businessDate(new Date(due.visitEndedAt)), today)) : null}
                    action={words.collect}
                    actionLabel={words.collectWho(due.patient.name)}
                    onChoose={() => onChoose({ kind: "collect", due })}
                  />
                ))}
              </Part>
              <Part title={words.inLab} count={list.inLab.length}>
                {list.inLab.map(specimen => (
                  <Row
                    key={specimen.id}
                    chosen={chosenKey === specimenKey(specimen.id)}
                    name={specimen.patient.name}
                    line={[specimen.accessionNumber, words.specimen[specimen.specimenType], specimen.tests.map(test => test.name).join(", ")].join(" · ")}
                    badges={<WorkBadges work={specimen} />}
                    action={words.result}
                    actionLabel={words.resultWho(specimen.patient.name)}
                    onChoose={() => onChoose({ kind: "specimen", specimen })}
                  />
                ))}
              </Part>
              <Part title={words.toVerify} count={toCheck.length}>
                {toCheck.map((group) => {
                  const first = group.results[0];
                  const who = group.mode === "verify" ? enteredByWords(group.results) : words.savedByYou;
                  return (
                    <Row
                      key={checkKey(group)}
                      chosen={chosenKey === checkKey(group)}
                      name={first.patient.name}
                      line={[first.accessionNumber, group.results.map(result => result.name).join(", "), who].join(" · ")}
                      badges={group.results.some(result => result.correctionReason !== null) && <Badge kind="desk">{said.corrected}</Badge>}
                      action={group.mode === "verify" ? words.check : words.release}
                      actionLabel={group.mode === "verify" ? words.checkWho(first.patient.name) : words.releaseWho(first.patient.name)}
                      onChoose={() => onChoose({ kind: "check", group })}
                    />
                  );
                })}
              </Part>
              {waiting > 0 && <p className="text-sm text-secondary-foreground">{words.waitingForSecond(waiting)}</p>}
              {finished.length > 0 && (
                <Part title={words.finishedHere} count={finished.length}>
                  {finished.map(({ key, work, acted }) => (
                    <Row
                      key={key}
                      chosen={chosenKey === key}
                      name={described(work).name}
                      line={[
                        described(work).line[0],
                        acted?.tests.join(", "),
                        acted && (acted.kind === "verified" ? words.finishedVerified(acted.at) : words.finishedReleased(acted.at)),
                      ].filter(Boolean).join(" · ")}
                      action={words.open}
                      actionLabel={words.openWho(described(work).name)}
                      onChoose={() => onChoose(work)}
                    />
                  ))}
                </Part>
              )}
            </>
          )
        : !failure && <p role="status" className="text-muted-foreground">{words.checking}</p>}
      {failure !== null && (
        <Alert variant="problem">
          <AlertDescription>{words.readFailed(failureText(failure))}</AlertDescription>
          <Button variant="link" className="self-start" onClick={onRetry}>{en.errors.tryAgain}</Button>
        </Alert>
      )}
    </section>
  );
}

/** Work pressed here, kept within reach under its title: not done, or with no answer yet. */
function Kept({ title, kept, chosenKey, actionLabel, onChoose }: {
  title: string;
  kept: [string, Chosen][];
  chosenKey: string | null;
  actionLabel: (name: string) => string;
  onChoose: (chosen: Chosen) => void;
}) {
  if (kept.length === 0)
    return null;
  return (
    <Part title={title} count={kept.length}>
      {kept.map(([key, work]) => (
        <Row
          key={key}
          chosen={chosenKey === key}
          name={described(work).name}
          line={described(work).line.join(" · ")}
          action={words.open}
          actionLabel={actionLabel(described(work).name)}
          onChoose={() => onChoose(work)}
        />
      ))}
    </Part>
  );
}

/** How long the typing pauses before what is typed is looked for. */
const TYPING_PAUSE_MS = 350;

/**
 * Finding a finished specimen to correct its results (board 10): by its lab
 * number first, or the patient's name with the age, or their patient number,
 * any day. Each found says where it stands, and opens to correct.
 */
function FindFinished({ chosenKey, onChoose }: { chosenKey: string | null; onChoose: (chosen: Chosen) => void }) {
  const id = useId();
  const [term, setTerm] = useState("");
  const typed = term.trim();
  const q = useDebounced(typed, TYPING_PAUSE_MS);
  const search = useFoundSpecimens(q);
  const asking = typed.length >= FIND_MIN_LENGTH;
  const found = asking ? search.data : undefined;
  const searching = asking && (search.isFetching || typed !== q);
  const today = businessDate(apiNow());
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="font-semibold">{said.find}</label>
      <input
        id={id}
        type="search"
        maxLength={FIND_MAX_LENGTH}
        value={term}
        onChange={event => setTerm(event.target.value)}
        aria-describedby={`${id}-hint`}
        autoComplete="off"
        spellCheck={false}
        className="h-12 rounded-lg border border-input bg-card px-3 text-foreground"
      />
      <p id={`${id}-hint`} className="text-sm text-muted-foreground">{said.findHint}</p>
      <p role="status" className={cn("text-sm text-muted-foreground", !searching && "sr-only")}>{searching ? said.finding : ""}</p>
      {asking && search.isError && !search.isFetching && (
        <Alert variant="problem">
          <AlertDescription>{said.findFailed(failureText(search.error))}</AlertDescription>
          <Button variant="link" className="self-start" onClick={() => void search.refetch()}>{en.errors.tryAgain}</Button>
        </Alert>
      )}
      {found && found.length === 0 && !search.isPlaceholderData && !search.isError && <p className="text-secondary-foreground">{said.foundNone}</p>}
      {found && found.length > 0 && (
        <Part title={said.found} count={found.length}>
          {found.map((specimen) => {
            const collected = new Date(specimen.collectedAt);
            const day = businessDate(collected);
            const status = foundStatus(specimen);
            const { sex, ageYears } = specimen.patient;
            return (
              <Row
                key={specimen.id}
                chosen={chosenKey === correctKey(specimen.id)}
                name={specimen.patient.name}
                line={[specimen.accessionNumber, words.specimen[specimen.specimenType], day === today ? said.dayAndTime(dayWithin(day, today), clockTime(collected)) : dayWithin(day, today)].join(" · ")}
                note={[sex ? en.patients.sex[sex] : en.triage.sexNotKnown, ageWords(ageYears)].join(" · ")}
                badges={(
                  <Badge kind="desk">
                    {(status === "sent" || status === "verified") && <Check aria-hidden />}
                    {said.status[status]}
                  </Badge>
                )}
                action={words.open}
                actionLabel={said.openFound(specimen.accessionNumber, specimen.patient.name)}
                onChoose={() => onChoose({ kind: "correct", found: specimen })}
              />
            );
          })}
        </Part>
      )}
      {found?.length === FOUND_MOST && <p className="text-sm text-secondary-foreground">{said.foundMany(FOUND_MOST)}</p>}
    </div>
  );
}
