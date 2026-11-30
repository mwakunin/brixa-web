"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import type { CheckGroup, Specimen, ToCollect, Worklist } from "@/lib/lab";
import type { CheckDraft, LabDone, ResultDraft } from "@/lib/lab-press";

import { useWorking } from "@/components/facility-gate";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { labWorklistKey, useLabWorklist } from "@/hooks/use-lab";
import { useAwaitedAmong } from "@/hooks/use-repeat-safe";
import { apiNow } from "@/lib/api/clock";
import { failureText } from "@/lib/api/refusal";
import { businessDate, printedDay } from "@/lib/dates";
import { asListed, checkGroups, enteredByWords } from "@/lib/lab";
import { actedHere, emptyCheckDraft, emptyResultDraft } from "@/lib/lab-press";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

import { checkAction, CheckPanel } from "./check-panel";
import { collectAction, CollectPanel } from "./collect-panel";
import { NotPaidBadge, Shell, UrgentBadge } from "./parts";
import { enterAction, releaseAction, ResultPanel } from "./result-panel";

const words = en.lab;

/** How many pieces of finished work the list keeps to open again. */
const FINISHED_KEPT = 5;

/** Results, of a specimen or to check: work that is pressed, and finished. */
type Results = { kind: "specimen"; specimen: Specimen } | { kind: "check"; group: CheckGroup };

/** What the lab has chosen to work on: tests to collect, a specimen to result, or results to check. */
type Chosen = { kind: "collect"; due: ToCollect } | Results;

const collectKey = (due: ToCollect) => `collect:${due.orderId}:${due.specimenType}`;
const specimenKey = (id: string) => `specimen:${id}`;
const checkKey = (group: CheckGroup) => `check:${group.specimenId}:${group.mode}`;

function keyOf(chosen: Chosen): string {
  return chosen.kind === "collect" ? collectKey(chosen.due) : chosen.kind === "specimen" ? specimenKey(chosen.specimen.id) : checkKey(chosen.group);
}

/** Whose work it is, and its line in the list: the lab number once it has one, else the specimen, and the tests. */
function described(work: Chosen): { name: string; line: string[] } {
  if (work.kind === "collect")
    return { name: work.due.patient.name, line: [words.specimen[work.due.specimenType], work.due.tests.map(test => test.name).join(", ")] };
  const head = work.kind === "specimen" ? work.specimen : work.group.results[0];
  return { name: head.patient.name, line: [head.accessionNumber, (work.kind === "specimen" ? work.specimen.tests : work.group.results).map(test => test.name).join(", ")] };
}

/** The repeat-safe actions a press on this work sends. */
function actionsOf(work: Chosen): string[] {
  if (work.kind === "collect")
    return [collectAction(work.due)];
  return work.kind === "specimen" ? [enterAction(work.specimen.id), releaseAction(work.specimen.id)] : [checkAction(work.group)];
}

/**
 * The lab's desk: its work on the left (tests to collect, specimens in the
 * lab, results to verify), and what is chosen on the right, with one dark
 * button that does the work (`../api/SPEC.md` §7.9).
 *
 * What is typed for each specimen is kept here, so turning to another and
 * coming back loses nothing. What is chosen is held while the worklist's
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
  const [dones, setDones] = useState<Record<string, LabDone[]>>({});
  // The work finished here, newest first: once it leaves the worklist, it is opened again from here, its slip with it.
  const [finishedWork, setFinishedWork] = useState<{ key: string; work: Results }[]>([]);
  // The work pressed here: while an answer is missing it stays within reach, though the worklist may no longer list it.
  const [pressedWork, setPressedWork] = useState<Record<string, Chosen>>({});
  const awaited = useAwaitedAmong(Object.values(pressedWork).flatMap(actionsOf));
  const [results, setResults] = useState<Record<string, ResultDraft>>({});
  const [checks, setChecks] = useState<Record<string, CheckDraft>>({});
  // What is chosen now, for an answer that comes after the lab turned to another.
  const chosenNow = useRef<string | null>(null);
  const key = chosen ? keyOf(chosen) : null;
  useEffect(() => {
    chosenNow.current = key;
  }, [key]);

  // A specimen chosen is kept as the worklist last listed it.
  const fresh = chosen?.kind === "specimen" ? list?.inLab.find(specimen => specimen.id === chosen.specimen.id) : undefined;
  if (chosen?.kind === "specimen" && fresh && fresh !== chosen.specimen)
    setChosen({ kind: "specimen", specimen: fresh });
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

  function pressed(work: Chosen) {
    setPressedWork(known => ({ ...known, [keyOf(work)]: work }));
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
  const listed = new Set([...(list?.toCollect.map(collectKey) ?? []), ...(list?.inLab.map(specimen => specimenKey(specimen.id)) ?? []), ...groups.toCheck.map(checkKey)]);
  const unanswered = Object.entries(pressedWork).filter(([at, work]) => !listed.has(at) && actionsOf(work).some(name => awaited.includes(name)));
  const finishedShown = finishedWork
    .filter(({ key }) => !listed.has(key) && !unanswered.some(([at]) => at === key))
    .map(({ key, work }) => ({ key, work, acted: actedHere((work.kind === "specimen" ? results[work.specimen.id]?.results : checks[key]?.acted) ?? {}) }));

  return (
    <main className="flex min-h-0 w-full flex-1 gap-5 px-6 py-4">
      <WorkList
        list={list}
        toCheck={groups.toCheck}
        waiting={groups.waiting}
        chosenKey={key}
        failure={worklist.error}
        onRetry={() => void worklist.refetch()}
        onChoose={choose}
        unanswered={unanswered}
        finished={finishedShown}
      />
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
                onPress={() => pressed(chosen)}
                onPressed={readAgain}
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
                  onPress={() => pressed(chosen)}
                  onPressed={readAgain}
                  onDid={what => did(chosen, what)}
                />
              )
            : (
                <CheckPanel
                  key={key}
                  group={checkShown ?? chosen.group}
                  draft={checks[checkKey(chosen.group)] ?? emptyCheckDraft}
                  setDraft={update => setChecks(known => ({ ...known, [checkKey(chosen.group)]: update(known[checkKey(chosen.group)] ?? emptyCheckDraft) }))}
                  did={shownDid}
                  onPress={() => pressed({ kind: "check", group: checkShown ?? chosen.group })}
                  onPressed={readAgain}
                  onDid={what => did({ kind: "check", group: checkShown ?? chosen.group }, what)}
                />
              )}
    </main>
  );
}

/** The lab's work: to collect, in the lab, and to verify, each row opening its work on the right. */
function WorkList({ list, toCheck, waiting, chosenKey, failure, onRetry, onChoose, unanswered, finished }: {
  list: Worklist | undefined;
  toCheck: CheckGroup[];
  waiting: number;
  chosenKey: string | null;
  failure: unknown;
  onRetry: () => void;
  onChoose: (chosen: Chosen) => void;
  unanswered: [string, Chosen][];
  finished: { key: string; work: Results; acted: ReturnType<typeof actedHere> }[];
}) {
  const today = businessDate(apiNow());
  return (
    <section aria-label={words.work} className="flex min-h-0 w-[300px] shrink-0 flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-card p-5 lg:w-[320px] xl:w-[360px] 2xl:w-[400px]">
      {list
        ? (
            <>
              {unanswered.length > 0 && (
                <Part title={words.noAnswerYet} count={unanswered.length}>
                  {unanswered.map(([key, work]) => (
                    <Row
                      key={key}
                      chosen={chosenKey === key}
                      name={described(work).name}
                      line={described(work).line.join(" · ")}
                      action={words.open}
                      actionLabel={words.openWaiting(described(work).name)}
                      onChoose={() => onChoose(work)}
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
                    urgent={due.urgency === "urgent"}
                    unpaid={due.tests.some(test => test.unpaid)}
                    note={due.visitEndedAt ? words.visitEnded(printedDay(businessDate(new Date(due.visitEndedAt)), today)) : null}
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
                    urgent={specimen.urgency === "urgent"}
                    unpaid={specimen.tests.some(test => test.unpaid)}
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

function Part({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  const id = useId();
  return (
    <>
      <h2 id={id} className="pt-2 text-lg font-semibold first:pt-0">
        {title}
        <span className="font-normal text-muted-foreground">{` ${count}`}</span>
      </h2>
      {count === 0
        ? <p className="text-muted-foreground">{words.nothing}</p>
        : <ul aria-labelledby={id} className="flex flex-col gap-2">{children}</ul>}
    </>
  );
}

/** One piece of work: whose it is and what, and a button that opens it on the right. The one open is marked, with no button. */
function Row({ chosen, name, line, urgent = false, unpaid = false, note = null, action, actionLabel, onChoose }: {
  chosen: boolean;
  name: string;
  line: string;
  urgent?: boolean;
  unpaid?: boolean;
  note?: string | null;
  action: string;
  actionLabel: string;
  onChoose: () => void;
}) {
  return (
    <li
      aria-current={chosen ? "true" : undefined}
      className={cn(
        "flex items-center justify-between gap-3 rounded-lg px-3.5 py-2.5",
        chosen ? "border-2 border-selected bg-selected-tint" : "border border-border",
      )}
    >
      <span className="flex min-w-0 flex-col items-start gap-0.5">
        <span className={chosen ? "font-bold" : "font-semibold"}>{name}</span>
        <span className={cn("text-sm", chosen ? "text-foreground" : "text-muted-foreground")}>{line}</span>
        {note && <span className="text-sm text-muted-foreground">{note}</span>}
        {(urgent || unpaid) && (
          <span className="flex flex-wrap gap-1.5 pt-0.5">
            {urgent && <UrgentBadge />}
            {unpaid && <NotPaidBadge />}
          </span>
        )}
      </span>
      {!chosen && <Button variant="quiet" aria-label={actionLabel} onClick={onChoose}>{action}</Button>}
    </li>
  );
}
