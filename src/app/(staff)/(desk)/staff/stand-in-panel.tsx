"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import type { StandIn } from "@/lib/staff";

import { Foot, Work } from "@/components/desk-panel";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { useBusinessDate } from "@/hooks/use-business-date";
import { useRepeatSafe } from "@/hooks/use-repeat-safe";
import { standInsKey } from "@/hooks/use-staff";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, putAnswer, waitingIn } from "@/lib/api/repeat-safe";
import { businessDate, dayWithin } from "@/lib/dates";
import { staffRefusalText, standInDays } from "@/lib/staff";
import { en } from "@/strings/en";

const words = en.staffDesk.standIn;

/** Ending a stand-in early, as an action. */
const endAction = (id: string) => `staff:stand-in-end:${id.toLowerCase()}`;

/** One stand-in (board 21): who, for whom, and when; ended early from here, what they decided standing. */
export function StandInPanel({ standIn }: { standIn: StandIn }) {
  const queryClient = useQueryClient();
  const today = useBusinessDate();
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => head.current?.focus(), []);

  const end = useRepeatSafe<{ id: string }, StandIn>(endAction(standIn.id), async ({ key, body }, signal) => {
    try {
      const ended = await unwrap(api.POST("/stand-ins/{id}/end", { params: { path: { id: body.id } }, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
      await putAnswer<StandIn[]>(queryClient, key, standInsKey, list => list?.map(one => (one.id === ended.id ? ended : one)));
      return ended;
    }
    finally {
      void queryClient.invalidateQueries({ queryKey: standInsKey });
    }
  });
  const { state } = end;
  const waiting = waitingIn(state);
  const name = standIn.name ?? words.byNobody;

  return (
    <section aria-label={name} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-secondary px-6 py-3.5">
        <h1 ref={head} tabIndex={-1} className="text-name font-bold">{name}</h1>
        <span className="text-lg text-secondary-foreground">{words.roles[standIn.forRole]}</span>
      </div>
      <Work>
        <p className="text-lg">{en.staffDesk.decidesAs(en.staffDesk.standInRoles[standIn.forRole], standInDays(standIn.startsOn, standIn.endsOn, today))}</p>
        <p className="text-secondary-foreground">{words.named(standIn.namedByName ?? words.byNobody, dayWithin(businessDate(new Date(standIn.namedAt)), today))}</p>
        <p className="text-secondary-foreground">{words.what}</p>
        {standIn.state === "ended" && (
          <Alert variant="done">
            <AlertDescription>{`${en.staffDesk.standInEnded} ${words.endHelp}`}</AlertDescription>
          </Alert>
        )}
      </Work>
      {standIn.state !== "ended" && (
        <Foot>
          <WriteProblem state={state} say={staffRefusalText} />
          <div className="flex flex-wrap gap-3">
            <Button variant="second" className="flex-[0_1_320px]" disabled={state.kind === "sending"} onClick={() => void end.press(waiting?.body ?? { id: standIn.id })}>
              {state.kind === "sending" ? words.ending : state.kind === "no_answer" ? words.tryAgain : words.end}
            </Button>
          </div>
          <p className="text-sm text-muted-foreground">{words.endHelp}</p>
        </Foot>
      )}
    </section>
  );
}
