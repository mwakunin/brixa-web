"use client";

import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";

import type { PricedItem } from "@/lib/prices";
import type { PointBody, PointEdits, ServicePoint } from "@/lib/setup";
import type { Category } from "@/lib/staff";

import { Foot, HowItWorks, Pressed, Work } from "@/components/desk-panel";
import { TextField } from "@/components/text-field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { servicePointsKey } from "@/hooks/use-desk";
import { sentBody, useOnceDone, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, putAnswer, waitingIn } from "@/lib/api/repeat-safe";
import { formatKes } from "@/lib/money";
import { feeChoices, NAME_MOST, otherEmergencyArea, pointChange, pointEditsLeft, pointShown, setupRefusal, triageInUse } from "@/lib/setup";
import { en } from "@/strings/en";

const words = en.setup.point;

const CATEGORIES = ["hiv", "mental_health", "gbv", "reproductive_health"] as const satisfies readonly Category[];

/** Saving a point's changes, as an action: one per point. */
export const savePointAction = (id: string) => `setup:point:${id.toLowerCase()}`;

/** Stopping a point's use, or starting it again, as an action: one per point. */
export const pointUseAction = (id: string) => `setup:point-use:${id.toLowerCase()}`;

interface Saving { pointId: string; edits: PointEdits; body: PointBody }

/** In use or not; a clinic marked as the emergency area loses the mark when its use stops. */
interface UseBody { pointId: string; isActive: boolean; emergencyArea?: false }

type Point = Omit<ServicePoint, "waiting">;

/** Hooks a point as answered into the list read, in its place, keeping its count of who waits. */
function placed(saved: Point) {
  return (list: ServicePoint[] | undefined) => list?.map(one => (one.id === saved.id ? { ...one, ...saved } : one));
}

/**
 * A triage point or clinic: its name, and a clinic's fee, private mark and
 * whether emergencies go straight there, saved by one press, sending only
 * what was changed; and stopping its use, or starting it again.
 */
export function PointPanel({ point, added, points, items, itemsFailed, onOpen }: {
  point: ServicePoint;
  /** Whether it was just added: said beside the button, where the one that added it was pressed. */
  added: boolean;
  points: readonly ServicePoint[];
  /** The price list, for a clinic's fee; null while it is read, or when its read failed. */
  items: readonly PricedItem[] | null;
  itemsFailed: boolean;
  onOpen: (id: string) => void;
}) {
  const queryClient = useQueryClient();
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => head.current?.focus(), [point.isActive]);

  const use = useRepeatSafe<UseBody, Point>(pointUseAction(point.id), async ({ key, body }, signal) => {
    const saved = await unwrap(api.PATCH("/service-points/{id}", { params: { path: { id: body.pointId } }, body: { isActive: body.isActive, ...(body.emergencyArea === false ? { emergencyArea: false } : {}) }, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
    await putAnswer<ServicePoint[]>(queryClient, key, servicePointsKey, placed(saved));
    void queryClient.invalidateQueries({ queryKey: servicePointsKey });
    return saved;
  });
  const usedNow = use.state.kind === "done" ? use.state.result.isActive : null;
  const kind = words.kinds[point.kind];

  return (
    <section aria-label={point.name} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-secondary px-6 py-3.5">
        <h1 ref={head} tabIndex={-1} className="text-name font-bold">{point.name}</h1>
        <span className="text-lg text-secondary-foreground">{point.isActive ? [kind, en.setup.waiting(point.waiting)].join(" · ") : [kind, en.setup.notInUse].join(" · ")}</span>
      </div>
      {point.isActive
        ? <InUse point={point} points={points} items={items} itemsFailed={itemsFailed} onOpen={onOpen} use={use} usedAgain={usedNow === true} added={added && usedNow === null} />
        : <Retired point={point} points={points} use={use} stopped={usedNow === false} />}
    </section>
  );
}

type Use = ReturnType<typeof useRepeatSafe<UseBody, Point>>;

/** A point in use: what may be changed, and stopping its use. */
function InUse({ point, points, items, itemsFailed, onOpen, use, usedAgain, added }: { point: ServicePoint; points: readonly ServicePoint[]; items: readonly PricedItem[] | null; itemsFailed: boolean; onOpen: (id: string) => void; use: Use; usedAgain: boolean; added: boolean }) {
  const queryClient = useQueryClient();
  const id = useId();
  const [typed, setTyped] = useState<PointEdits>(() => sentBody<Saving>(savePointAction(point.id))?.edits ?? {});
  const [problem, setProblem] = useState(false);
  const [nothing, setNothing] = useState(false);

  const save = useRepeatSafe<Saving, Point>(savePointAction(point.id), async ({ key, body }, signal) => {
    const saved = await unwrap(api.PATCH("/service-points/{id}", { params: { path: { id: body.pointId } }, body: body.body, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
    await putAnswer<ServicePoint[]>(queryClient, key, servicePointsKey, placed(saved));
    void queryClient.invalidateQueries({ queryKey: servicePointsKey });
    return saved;
  });
  const { state } = save;
  const waiting = waitingIn(state);
  const held = waiting !== null || state.kind === "sending";
  // A new save waits for an unanswered Stop using: its answer would hide this save's Try again.
  const stopping = waiting === null && waitingIn(use.state) !== null;
  const edits = waiting ? waiting.body.edits : pointEditsLeft(point, typed);
  const shown = pointShown(point, edits);
  // Said to be added until it is first saved, not again while a later save runs.
  const [savedOnce, setSavedOnce] = useState(false);
  useOnceDone(state, () => {
    setTyped({});
    setSavedOnce(true);
  });

  function edit(patch: PointEdits) {
    // A change made back to what the record holds is dropped, so it follows the record again.
    setTyped(pointEditsLeft(point, { ...edits, ...patch }));
    setNothing(false);
    if (patch.name !== undefined)
      setProblem(false);
  }

  function press() {
    if (waiting) {
      void save.press(waiting.body);
      return;
    }
    const change = pointChange(point, edits);
    if (change.kind === "nothing") {
      setNothing(true);
      return;
    }
    if (change.kind === "problems") {
      setProblem(true);
      return;
    }
    void save.press({ pointId: point.id, edits, body: change.body });
  }

  const clinic = point.kind === "consultation";
  const fees = items ? feeChoices(items, point.consultationItemId, shown.feeItemId) : null;
  const other = otherEmergencyArea(points, point.id);
  const saved = state.kind === "done" && Object.keys(edits).length === 0;

  return (
    <>
      <Work>
        <TextField className="max-w-[460px]" label={en.setup.name} value={shown.name} maxLength={NAME_MOST} autoComplete="off" disabled={held} problem={problem ? en.setup.nameProblem : undefined} onChange={event => edit({ name: event.target.value })} />
        {clinic && (
          <>
            <fieldset className="flex min-w-0 flex-col gap-2.5">
              <legend className="pb-2.5 text-lg font-semibold">{words.fee}</legend>
              {fees === null
                ? <p role="status" className={itemsFailed ? "font-semibold" : "text-muted-foreground"}>{itemsFailed ? words.feesFailed : words.feesReading}</p>
                : (
                    <div className="flex flex-wrap gap-2">
                      <Pressed pressed={shown.feeItemId === null} disabled={held} onClick={() => edit({ feeItemId: null })}>{words.noFee}</Pressed>
                      {fees.map(item => (
                        <Pressed key={item.id} pressed={shown.feeItemId === item.id} disabled={held} onClick={() => edit({ feeItemId: item.id })}>
                          {words.feeChoice(item.name, !item.isActive ? words.retiredItem : item.cashPriceCents === null ? words.noPrice : formatKes(item.cashPriceCents))}
                        </Pressed>
                      ))}
                    </div>
                  )}
              <p className="text-sm text-muted-foreground">{fees?.length === 0 ? words.feesNone : words.feeHint}</p>
              {fees?.length === 0 && (
                <Button asChild variant="link" className="self-start">
                  <Link href="/prices">{words.openPrices}</Link>
                </Button>
              )}
            </fieldset>
            <fieldset className="flex min-w-0 flex-col gap-2.5">
              <legend className="pb-2.5 text-lg font-semibold">{words.sensitive}</legend>
              <div className="flex flex-wrap gap-2">
                <Pressed pressed={shown.sensitive === null} disabled={held} onClick={() => edit({ sensitive: null })}>{words.notPrivate}</Pressed>
                {CATEGORIES.map(category => (
                  <Pressed key={category} pressed={shown.sensitive === category} disabled={held} onClick={() => edit({ sensitive: category })}>
                    {en.staffDesk.member.categories[category]}
                  </Pressed>
                ))}
              </div>
              <p className="text-sm text-muted-foreground">{words.sensitiveHint}</p>
              {shown.sensitive !== null && <p className="text-sm font-semibold">{words.sensitiveStays}</p>}
            </fieldset>
            <fieldset className="flex min-w-0 flex-col gap-2.5">
              <legend className="pb-2.5 text-lg font-semibold">{words.emergency}</legend>
              <div className="flex flex-wrap gap-2">
                <Pressed pressed={!shown.emergency} disabled={held} onClick={() => edit({ emergency: false })}>{words.no}</Pressed>
                <Pressed pressed={shown.emergency} disabled={held || (other !== null && !shown.emergency)} describedBy={`${id}-emergency`} onClick={() => edit({ emergency: true })}>{words.yes}</Pressed>
              </div>
              <p id={`${id}-emergency`} className="text-sm text-muted-foreground">{other && !shown.emergency ? words.emergencyTaken(other.name) : words.emergencyHint}</p>
              {other && !shown.emergency && (
                <Button variant="link" className="self-start" onClick={() => onOpen(other.id)}>{words.openOther(other.name)}</Button>
              )}
            </fieldset>
          </>
        )}
        <StopUsing point={point} points={points} use={use} saving={held} />
        <HowItWorks lines={clinic ? words.howItWorksClinic : words.howItWorksTriage} />
      </Work>
      <Foot>
        <WriteProblem state={state} say={setupRefusal} />
        {saved && (
          <Alert variant="done">
            <AlertDescription>{words.saved(point.name)}</AlertDescription>
          </Alert>
        )}
        {added && !savedOnce && state.kind !== "done" && (
          <Alert variant="done">
            <AlertDescription>{clinic ? words.addedClinic(point.name) : words.addedTriage(point.name)}</AlertDescription>
          </Alert>
        )}
        {usedAgain && !saved && (
          <Alert variant="done">
            <AlertDescription>{words.usedAgain(point.name)}</AlertDescription>
          </Alert>
        )}
        {nothing && <p role="status" className="font-semibold">{en.setup.nothingChanged}</p>}
        <Button className="w-full" disabled={state.kind === "sending" || stopping} onClick={press}>
          {state.kind === "sending" ? en.setup.saving : state.kind === "no_answer" ? en.setup.tryAgain : words.save(point.name)}
        </Button>
        <p className="text-sm text-muted-foreground">{en.setup.keptLine}</p>
      </Foot>
    </>
  );
}

/**
 * Stopping a point's use: patients are no longer sent there, and it stays in
 * the records. Not while a save of its details is unanswered: that save's Try
 * again would be hidden, and an emergency mark it carries could land on a
 * point no longer in use, where nothing can take it off.
 */
function StopUsing({ point, points, use, saving }: { point: ServicePoint; points: readonly ServicePoint[]; use: Use; saving: boolean }) {
  const { state } = use;
  const waiting = waitingIn(state);
  const lastTriage = point.kind === "triage" && !triageInUse(points, point.id);
  return (
    <div className="flex flex-col gap-3 border-t border-secondary pt-4">
      <p className="text-secondary-foreground">{words.stopHelp}</p>
      {lastTriage && (
        <Alert variant="caution">
          <AlertDescription>{words.lastTriage(point.name)}</AlertDescription>
        </Alert>
      )}
      {point.emergencyArea && <p className="font-semibold">{words.stopEmergency(point.name)}</p>}
      <WriteProblem state={state} say={setupRefusal} />
      <Button
        variant="quiet"
        className="min-h-12 self-start text-base"
        disabled={state.kind === "sending" || saving}
        onClick={() => void use.press(waiting?.body ?? { pointId: point.id, isActive: false, ...(point.emergencyArea ? { emergencyArea: false as const } : {}) })}
      >
        {state.kind === "sending" ? en.setup.saving : state.kind === "no_answer" ? en.setup.tryAgain : words.stop(point.name)}
      </Button>
    </div>
  );
}

/** A point not in use: used again by the one button, unless another triage point is in use. */
function Retired({ point, points, use, stopped }: { point: ServicePoint; points: readonly ServicePoint[]; use: Use; stopped: boolean }) {
  const { state } = use;
  const waiting = waitingIn(state);
  const blocked = point.kind === "triage" && triageInUse(points, point.id) && waiting === null;
  return (
    <>
      <Work>
        <p className="text-secondary-foreground">{words.retiredNote(point.name)}</p>
        {blocked && (
          <Alert variant="caution">
            <AlertDescription>{words.triageTaken}</AlertDescription>
          </Alert>
        )}
      </Work>
      <Foot>
        <WriteProblem state={state} say={setupRefusal} />
        {stopped && (
          <Alert variant="done">
            <AlertDescription>{words.stopped(point.name)}</AlertDescription>
          </Alert>
        )}
        <Button className="w-full" disabled={state.kind === "sending" || blocked} onClick={() => void use.press(waiting?.body ?? { pointId: point.id, isActive: true })}>
          {state.kind === "sending" ? en.setup.saving : state.kind === "no_answer" ? en.setup.tryAgain : words.useAgain(point.name)}
        </Button>
      </Foot>
    </>
  );
}
