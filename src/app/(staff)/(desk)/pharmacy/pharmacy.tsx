"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";

import type { Answered, Dispense, Drafts, Ended, MedicineDraft, Waiting, Worklist } from "@/lib/pharmacy";

import { DeskLayout } from "@/components/desk-layout";
import { PatientHead, Shell, Work } from "@/components/desk-panel";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Part, Row } from "@/components/work-list";
import { useKept } from "@/hooks/use-kept";
import { pharmacyWorklistKey, usePharmacyWorklist } from "@/hooks/use-pharmacy";
import { useAwaitedAmong } from "@/hooks/use-repeat-safe";
import { apiNow } from "@/lib/api/clock";
import { failureText } from "@/lib/api/refusal";
import { answersSince, draftsAfter, handedOverWords, nextToFill, nothingEnded, restWords, toFill, withAnswers, withoutEnded } from "@/lib/pharmacy";
import { pressEnded, pressing, type PressedWork, pressSeen } from "@/lib/pressed-work";
import { waitingWords } from "@/lib/triage";
import { en } from "@/strings/en";

import { cancelAction, DispensePanel, handOverAction } from "./dispense-panel";
import { FillPanel, notSuppliedAction, type Opened, prepareAction } from "./fill-panel";
import { PaidBadge, StockBadges } from "./parts";

const words = en.pharmacy;

/** Work that is pressed: a prescription to prepare, or what is prepared to hand over. */
type Pressable = { kind: "fill"; opened: Opened } | { kind: "dispense"; dispense: Dispense };

/** What the pharmacy has on the right: work, or what was just done with it. */
type Chosen = Pressable | { kind: "handed_over" | "cancelled"; dispense: Dispense };

const fillKey = (opened: Pick<Opened, "orderId">) => `fill:${opened.orderId}`;
const dispenseKey = (dispense: Pick<Dispense, "id">) => `dispense:${dispense.id}`;

function keyOf(chosen: Chosen): string {
  return chosen.kind === "fill" ? fillKey(chosen.opened) : chosen.kind === "dispense" ? dispenseKey(chosen.dispense) : `done:${chosen.dispense.id}`;
}

/** The repeat-safe actions a press on this work sends. */
function actionsOf(work: Pressable): string[] {
  return work.kind === "fill"
    ? [prepareAction(work.opened.orderId), notSuppliedAction(work.opened.orderId)]
    : [handOverAction(work.dispense.id), cancelAction(work.dispense.id)];
}

/**
 * The pharmacy's desk: its work on the left (prescriptions to prepare, and
 * what is ready to hand over), and what is chosen on the right, with one
 * dark button that does the work (`../api/SPEC.md` §7.9).
 *
 * What is chosen and typed for each prescription is kept here, so turning to
 * another patient and coming back loses nothing; with what was pressed and
 * answered, it is kept while another desk is open too (`hooks/use-kept.ts`).
 */
export function PharmacyDesk() {
  const queryClient = useQueryClient();
  const worklist = usePharmacyWorklist();
  // What was dealt with from here: ids alone, off the list and the prescription from the answer on.
  const [ended, setEnded] = useKept<Ended>("pharmacy:ended", () => nothingEnded);
  // What was answered here, in the list until it is read again.
  const [answers, setAnswers] = useKept<Answered[]>("pharmacy:answers", () => []);
  const list = useMemo(
    () => withAnswers(withoutEnded(worklist.data, ended), answersSince(answers, worklist.dataUpdatedAt)),
    [worklist.data, worklist.dataUpdatedAt, ended, answers],
  );
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [drafts, setDrafts] = useKept<Record<string, Drafts>>("pharmacy:drafts", () => ({}));
  // Why a preparation is cancelled, as typed, by dispense.
  const [reasons, setReasons] = useKept<Record<string, string | null>>("pharmacy:reasons", () => ({}));
  // What was marked not supplied from here, by prescription, until it was seen: once the pharmacy turns from it to another.
  const [marked, setMarked] = useKept<Record<string, string[]>>("pharmacy:marked", () => ({}));
  const [justPrepared, setJustPrepared] = useState<string | null>(null);
  // The work pressed here, within reach until what came of it was seen (`lib/pharmacy-press.ts`).
  const [pressedWork, setPressedWork] = useKept<PressedWork<Pressable>>("pharmacy:pressed", () => ({}));
  const awaited = useAwaitedAmong(Object.values(pressedWork).flatMap(({ work }) => actionsOf(work)));
  // What is chosen now, for an answer that comes after the pharmacy turned to another.
  const key = chosen ? keyOf(chosen) : null;
  const chosenNow = useRef<string | null>(null);
  useEffect(() => {
    chosenNow.current = key;
    // Once the desk is left, nothing is looked at: an answer that comes meanwhile is kept for when it is opened again.
    return () => {
      chosenNow.current = null;
    };
  }, [key]);

  // What the list has had ready to hand over: one it no longer has was dealt with, not one just prepared that it has yet to list.
  const [listedOnce, setListedOnce] = useState<ReadonlySet<string>>(new Set());
  const newlyListed = list?.prepared.filter(dispense => !listedOnce.has(dispense.id)) ?? [];
  if (newlyListed.length > 0)
    setListedOnce(new Set([...listedOnce, ...newlyListed.map(dispense => dispense.id)]));

  function show(next: Chosen) {
    setChosen(next);
    chosenNow.current = keyOf(next);
  }

  function choose(next: Chosen) {
    if (chosen?.kind === "fill")
      setMarked(known => ({ ...known, [chosen.opened.orderId]: [] }));
    setJustPrepared(null);
    show(next);
  }

  function open(waiting: Opened) {
    choose({ kind: "fill", opened: waiting });
  }

  function readAgain() {
    void queryClient.invalidateQueries({ queryKey: pharmacyWorklistKey });
  }

  function pressed(work: Pressable) {
    setPressedWork(known => pressing(known, keyOf(work), work));
  }

  /** The panel of this work is shown, and watches it itself from now on: a refusal on it is seen there. */
  function seen(at: string) {
    setPressedWork(known => pressSeen(known, at));
  }

  /** A press on this work ended, and the list is read again, whatever came of it. */
  function ending(at: string, outcome: "done" | "refused" | "no_answer") {
    const looking = chosenNow.current === at;
    setPressedWork(known => pressEnded(known, at, outcome, looking));
    readAgain();
  }

  function setDraft(orderId: string, orderItemId: string, change: Partial<MedicineDraft>) {
    setDrafts(known => ({ ...known, [orderId]: { ...known[orderId], [orderItemId]: { ...known[orderId]?.[orderItemId], ...change } } }));
  }

  function answered(answer: Dispense) {
    const since = queryClient.getQueryState(pharmacyWorklistKey)?.dataUpdatedAt ?? 0;
    setAnswers(known => [...known.filter(one => one.since === since), { answer, since }]);
  }

  function prepared(opened: Opened, dispense: Dispense) {
    answered(dispense);
    setDrafts(known => ({ ...known, [opened.orderId]: draftsAfter(known[opened.orderId] ?? {}, dispense) }));
    // Answered after the pharmacy turned to another: it is in Ready to hand over, and what is shown stays.
    if (chosenNow.current === fillKey(opened)) {
      choose({ kind: "dispense", dispense });
      setJustPrepared(dispense.id);
    }
  }

  function notSupplied(opened: Opened, medicine: string, orderItemId: string) {
    setDraft(opened.orderId, orderItemId, { notSupplied: null });
    setEnded(known => ({ ...known, medicines: new Set([...known.medicines, orderItemId]) }));
    setMarked(known => ({ ...known, [opened.orderId]: [...known[opened.orderId] ?? [], medicine] }));
  }

  function done(kind: "handed_over" | "cancelled", dispense: Dispense) {
    setReasons(known => ({ ...known, [dispense.id]: null }));
    setEnded(known => ({ ...known, dispenses: new Set([...known.dispenses, dispense.id]) }));
    answered(dispense);
    if (chosenNow.current === dispenseKey(dispense))
      choose({ kind, dispense });
  }

  const listed = new Set([...(list?.waiting.filter(toFill).map(fillKey) ?? []), ...(list?.prepared.map(dispenseKey) ?? [])]);
  const unanswered = Object.entries(pressedWork).flatMap(([at, { work }]): [string, Pressable][] => (!listed.has(at) && actionsOf(work).some(name => awaited.includes(name)) ? [[at, work]] : []));
  const notDone = Object.entries(pressedWork).flatMap(([at, { work, refused }]): [string, Pressable][] => (refused ? [[at, work]] : []));
  const shown = chosen?.kind === "dispense" ? list?.prepared.find(dispense => dispense.id === chosen.dispense.id) ?? chosen.dispense : null;

  return (
    <DeskLayout
      list={(
        <PharmacyWork
          list={list}
          chosenKey={key}
          failure={worklist.error}
          onRetry={() => void worklist.refetch()}
          onOpen={open}
          onChoose={choose}
          unanswered={unanswered}
          notDone={notDone}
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
        : chosen.kind === "fill"
          ? (
              <FillPanel
                key={key}
                opened={chosen.opened}
                ended={ended}
                drafts={drafts[chosen.opened.orderId] ?? {}}
                setDraft={(orderItemId, change) => setDraft(chosen.opened.orderId, orderItemId, change)}
                marked={marked[chosen.opened.orderId] ?? []}
                onShown={() => seen(fillKey(chosen.opened))}
                onPress={() => pressed(chosen)}
                onPressed={outcome => ending(fillKey(chosen.opened), outcome)}
                onPrepared={dispense => prepared(chosen.opened, dispense)}
                onMarked={(medicine, orderItemId) => notSupplied(chosen.opened, medicine, orderItemId)}
                next={nextToFill(list, chosen.opened.orderId)}
                onNext={open}
              />
            )
          : shown
            ? (
                <DispensePanel
                  key={key}
                  dispense={shown}
                  justPrepared={justPrepared === shown.id}
                  gone={ended.dispenses.has(shown.id) || listedOnce.has(shown.id) && list !== undefined && !list.prepared.some(dispense => dispense.id === shown.id)}
                  reason={reasons[shown.id] ?? null}
                  setReason={reason => setReasons(known => ({ ...known, [shown.id]: reason }))}
                  onShown={() => seen(dispenseKey(shown))}
                  onPress={() => pressed({ kind: "dispense", dispense: shown })}
                  onPressed={outcome => ending(dispenseKey(shown), outcome)}
                  onHandedOver={dispense => done("handed_over", dispense)}
                  onCancelled={dispense => done("cancelled", dispense)}
                  next={nextToFill(list, shown.orderId)}
                  onNext={open}
                />
              )
            : <DonePanel key={key} chosen={chosen} next={nextToFill(list, chosen.kind === "dispense" ? null : chosen.dispense.orderId)} onOpen={open} />}
    </DeskLayout>
  );
}

/** What was just handed over, or cancelled, and the way on. */
function DonePanel({ chosen, next, onOpen }: { chosen: Chosen; next: Waiting | null; onOpen: (opened: Opened) => void }) {
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => head.current?.focus(), []);
  if (chosen.kind !== "handed_over" && chosen.kind !== "cancelled")
    return null;
  const { dispense } = chosen;
  const { name } = dispense.patient;
  const handedOver = chosen.kind === "handed_over";
  const rest = handedOver ? restWords(dispense) : null;
  return (
    <Shell>
      <PatientHead patient={dispense.patient} headingRef={head} />
      <Work>
        <Alert variant="done">
          <AlertTitle>{handedOver ? words.handedOver(name) : words.cancelledFor(name)}</AlertTitle>
          <AlertDescription>
            <p>{handedOver ? handedOverWords(dispense, apiNow()) : words.cancelledHelp}</p>
            {rest && <p>{rest}</p>}
          </AlertDescription>
        </Alert>
        {handedOver
          ? next && <Button className="max-w-full shrink self-start" onClick={() => onOpen(next)}>{words.openNext(next.patient.name)}</Button>
          : <Button className="max-w-full shrink self-start" onClick={() => onOpen(dispense)}>{words.openAgain}</Button>}
      </Work>
    </Shell>
  );
}

/** The pharmacy's work: to prepare, and ready to hand over, each row opening its work on the right. */
function PharmacyWork({ list, chosenKey, failure, onRetry, onOpen, onChoose, unanswered, notDone }: {
  list: Worklist | undefined;
  chosenKey: string | null;
  failure: unknown;
  onRetry: () => void;
  onOpen: (opened: Opened) => void;
  onChoose: (chosen: Chosen) => void;
  unanswered: [string, Pressable][];
  /** Refused while the pharmacy was with another patient, and not seen yet. */
  notDone: [string, Pressable][];
}) {
  const now = apiNow();
  const toPrepare = list?.waiting.filter(toFill) ?? [];
  return (
    <section aria-label={words.work} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-card p-5">
      {list
        ? (
            <>
              <Kept title={words.notDone} kept={notDone} chosenKey={chosenKey} actionLabel={words.openNotDone} onChoose={onChoose} />
              <Kept title={words.noAnswerYet} kept={unanswered} chosenKey={chosenKey} actionLabel={words.openWaiting} onChoose={onChoose} />
              <Part title={words.toPrepare} count={toPrepare.length}>
                {toPrepare.map(waiting => (
                  <Row
                    key={waiting.orderId}
                    chosen={chosenKey === fillKey(waiting)}
                    name={waiting.patient.name}
                    line={[waiting.number, words.medicines(waiting.medicines.filter(medicine => !medicine.prepared).length), waitingWords(waiting.orderedAt, now)].join(" · ")}
                    badges={<StockBadges waiting={waiting} />}
                    action={words.open}
                    actionLabel={words.openWho(waiting.patient.name)}
                    onChoose={() => onOpen(waiting)}
                  />
                ))}
              </Part>
              <Part title={words.toHandOver} count={list.prepared.length}>
                {list.prepared.map(dispense => (
                  <Row
                    key={dispense.id}
                    chosen={chosenKey === dispenseKey(dispense)}
                    name={dispense.patient.name}
                    line={[dispense.number, words.medicines(dispense.lines.length)].join(" · ")}
                    badges={<PaidBadge unpaid={dispense.unpaid} />}
                    action={words.handOver}
                    actionLabel={words.handOverWho(dispense.patient.name)}
                    onChoose={() => onChoose({ kind: "dispense", dispense })}
                  />
                ))}
              </Part>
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

/** Work kept within reach for what came of its press, when there is any. */
function Kept({ title, kept, chosenKey, actionLabel, onChoose }: {
  title: string;
  kept: [string, Pressable][];
  chosenKey: string | null;
  actionLabel: (name: string) => string;
  onChoose: (chosen: Chosen) => void;
}) {
  if (kept.length === 0)
    return null;
  return (
    <Part title={title} count={kept.length}>
      {kept.map(([key, work]) => {
        const { number, patient } = work.kind === "fill" ? work.opened : work.dispense;
        return (
          <Row
            key={key}
            chosen={chosenKey === key}
            name={patient.name}
            line={number}
            action={words.open}
            actionLabel={actionLabel(patient.name)}
            onChoose={() => onChoose(work)}
          />
        );
      })}
    </Part>
  );
}
