"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { Member, StandIn, StandInDraft, StandInProblems, StandInRole } from "@/lib/staff";

import { useWorking } from "@/components/facility-gate";
import { Foot, Pressed, showFirstProblem, Work } from "@/components/desk-panel";
import { TextField } from "@/components/text-field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { useBusinessDate } from "@/hooks/use-business-date";
import { sentBody, useOnceDone, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { standInsKey } from "@/hooks/use-staff";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, putAnswer, waitingIn } from "@/lib/api/repeat-safe";
import { addDays } from "@/lib/dates";
import { STAND_IN_MOST_DAYS, staffRefusalText, standInChoices, standInProblems } from "@/lib/staff";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

const words = en.staffDesk.standIn;

/** Naming a stand-in, as an action. */
export const NAME_STAND_IN = "staff:stand-in";

const ROLES = ["facility_admin", "finance_manager"] as const satisfies readonly StandInRole[];

/**
 * Naming a stand-in (board 21): someone to decide in Approvals what the
 * administrator or the finance manager decides, from one day to another, at
 * most 31 days. It stops by itself after the last.
 */
export function StandInForm({ members, onNamed }: { members: readonly Member[]; onNamed: (standIn: StandIn) => void }) {
  const queryClient = useQueryClient();
  const { facility } = useWorking();
  const today = useBusinessDate();
  const head = useRef<HTMLHeadingElement>(null);
  const work = useRef<HTMLDivElement>(null);
  const whoId = useId();
  const roleProblem = useId();
  const [typed, setTyped] = useState<StandInDraft>(() => sentBody<StandInDraft>(NAME_STAND_IN) ?? { membershipId: "", forRole: "facility_admin", startsOn: today, endsOn: "" });
  const [problems, setProblems] = useState<StandInProblems>({});
  useEffect(() => head.current?.focus(), []);

  const name = useRepeatSafe<StandInDraft, StandIn>(NAME_STAND_IN, async ({ key, body }, signal) => {
    try {
      const named = await unwrap(api.POST("/stand-ins", { body: { membershipId: body.membershipId, forRole: body.forRole as StandInRole, startsOn: body.startsOn, endsOn: body.endsOn }, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
      await putAnswer<StandIn[]>(queryClient, key, standInsKey, list => list && [named, ...list.filter(one => one.id !== named.id)]);
      return named;
    }
    finally {
      void queryClient.invalidateQueries({ queryKey: standInsKey });
    }
  });
  const { state } = name;
  useOnceDone(state, onNamed);
  const waiting = waitingIn(state);
  const held = waiting !== null || state.kind === "sending";
  const draft = waiting?.body ?? typed;
  const choices = draft.forRole === "" ? [] : standInChoices(members, draft.forRole, facility.membershipId);

  function edit(patch: Partial<StandInDraft>) {
    setTyped({ ...draft, ...patch });
    setProblems({});
  }

  function press() {
    if (waiting) {
      void name.press(waiting.body);
      return;
    }
    const found = standInProblems(draft, today);
    if (Object.keys(found).length > 0) {
      flushSync(() => setProblems(found));
      showFirstProblem(work.current);
      return;
    }
    void name.press(draft);
  }

  return (
    <section aria-label={words.title} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex-none border-b border-secondary px-6 py-3.5">
        <h1 ref={head} tabIndex={-1} className="text-name font-bold">{words.title}</h1>
      </div>
      <Work workRef={work}>
        <fieldset className="flex min-w-0 flex-col" aria-describedby={problems.role ? roleProblem : undefined}>
          <legend className="pb-2.5 text-lg font-semibold">{words.forRole}</legend>
          <div className="flex flex-wrap gap-2">
            {ROLES.map(role => (
              <Pressed
                key={role}
                pressed={draft.forRole === role}
                disabled={held}
                describedBy={problems.role ? roleProblem : undefined}
                // Someone chosen who holds the role now cannot stand in for it.
                onClick={() => edit({ forRole: role, membershipId: standInChoices(members, role, facility.membershipId).some(one => one.id === draft.membershipId) ? draft.membershipId : "" })}
              >
                {words.roles[role]}
              </Pressed>
            ))}
          </div>
          {problems.role && <p id={roleProblem} data-problem className="pt-1.5 text-sm font-semibold text-problem-foreground">{words.problems.role}</p>}
        </fieldset>
        <div className="flex min-w-0 flex-col gap-1.5">
          <label htmlFor={whoId} className="font-semibold">{words.who}</label>
          <select
            id={whoId}
            value={draft.membershipId}
            disabled={held}
            required
            aria-describedby={problems.who ? `${whoId}-problem` : undefined}
            aria-invalid={problems.who ? true : undefined}
            onChange={event => edit({ membershipId: event.target.value })}
            className={cn("h-12 max-w-[420px] min-w-0 rounded-lg border border-input bg-card px-3 text-base text-foreground disabled:bg-muted", problems.who && "border-2 border-problem-foreground")}
          >
            <option value="">{words.choose}</option>
            {choices.map(one => <option key={one.id} value={one.id}>{one.name}</option>)}
          </select>
          {problems.who && <p id={`${whoId}-problem`} data-problem className="text-sm font-semibold text-problem-foreground">{words.problems.who}</p>}
        </div>
        <div className="grid grid-cols-2 items-start gap-4">
          <TextField
            label={words.first}
            type="date"
            required
            min={today}
            disabled={held}
            value={draft.startsOn}
            problem={problems.first ? words.problems.first : undefined}
            onChange={event => edit({ startsOn: event.target.value })}
          />
          <TextField
            label={words.last}
            type="date"
            required
            min={draft.startsOn || today}
            max={draft.startsOn ? addDays(draft.startsOn, STAND_IN_MOST_DAYS - 1) : undefined}
            hint={words.lastHint}
            disabled={held}
            value={draft.endsOn}
            problem={problems.last ? words.problems.last : undefined}
            onChange={event => edit({ endsOn: event.target.value })}
          />
        </div>
        <Alert variant="caution">
          <AlertDescription>{words.what}</AlertDescription>
        </Alert>
      </Work>
      <Foot>
        <WriteProblem state={state} say={staffRefusalText} />
        <div className="flex flex-wrap gap-3">
          <Button className="flex-[1_1_300px]" disabled={state.kind === "sending"} onClick={press}>
            {state.kind === "sending" ? words.sending : state.kind === "no_answer" ? words.tryAgain : words.press}
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">{en.staffDesk.keptLine}</p>
      </Foot>
    </section>
  );
}
