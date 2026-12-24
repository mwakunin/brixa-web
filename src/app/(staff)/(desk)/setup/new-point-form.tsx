"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { NewPointDraft, ServicePoint } from "@/lib/setup";

import { Foot, HowItWorks, Pressed, showFirstProblem, Work } from "@/components/desk-panel";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { servicePointsKey } from "@/hooks/use-desk";
import { sentBody, useOnceDone, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, putAnswer, waitingIn } from "@/lib/api/repeat-safe";
import { NAME_MOST, newPointChecked, setupRefusal } from "@/lib/setup";
import { en } from "@/strings/en";

const words = en.setup.newPoint;

/** The one triage point or clinic a tab adds at a time. */
export const ADD_POINT = "setup:add-point";

interface Adding { draft: NewPointDraft; body: { name: string; kind: ServicePoint["kind"] } }

/**
 * A new triage point or clinic (`POST /service-points`), opened once added
 * for its fee and the rest. A triage point is offered only while none is in
 * use: a new visit joins the one in use, and with two it would join none.
 */
export function NewPointForm({ triageTaken, onAdded }: { triageTaken: boolean; onAdded: (point: ServicePoint) => void }) {
  const queryClient = useQueryClient();
  const id = useId();
  const head = useRef<HTMLHeadingElement>(null);
  const work = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<NewPointDraft>(() => sentBody<Adding>(ADD_POINT)?.draft ?? { name: "", kind: triageTaken ? "consultation" : null });
  const [problems, setProblems] = useState<{ name?: true; kind?: true }>({});
  useEffect(() => head.current?.focus(), []);

  const add = useRepeatSafe<Adding, ServicePoint>(ADD_POINT, async ({ key, body }, signal) => {
    const made = await unwrap(api.POST("/service-points", { body: body.body, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
    const point = { ...made, waiting: 0 };
    await putAnswer<ServicePoint[]>(queryClient, key, servicePointsKey, list => list && (list.some(one => one.id === point.id) ? list : [...list, point]));
    void queryClient.invalidateQueries({ queryKey: servicePointsKey });
    return point;
  });
  const { state } = add;
  const waiting = waitingIn(state);
  const held = waiting !== null || state.kind === "sending";
  const shown = waiting?.body.draft ?? draft;
  useOnceDone(state, onAdded);

  function change(fields: Partial<NewPointDraft>) {
    setDraft(known => ({ ...known, ...fields }));
    setProblems(known => ({ ...known, ...("name" in fields ? { name: undefined } : {}), ...("kind" in fields ? { kind: undefined } : {}) }));
  }

  function press() {
    if (waiting) {
      void add.press(waiting.body);
      return;
    }
    const checked = newPointChecked(draft);
    if ("problems" in checked) {
      flushSync(() => setProblems(checked.problems));
      showFirstProblem(work.current);
      return;
    }
    setProblems({});
    void add.press({ draft, body: checked.body });
  }

  const name = shown.name.trim();
  const label = shown.kind === null || name === "" ? words.add : words.addNamed(name);

  return (
    <section aria-label={words.title} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none border-b border-secondary px-6 py-3.5">
        <h1 ref={head} tabIndex={-1} className="text-name font-bold">{words.title}</h1>
      </div>
      <Work workRef={work}>
        <div className="flex min-w-0 flex-col gap-2.5">
          <span id={`${id}-kind`} className="text-lg font-semibold">{words.kind}</span>
          <div role="group" aria-labelledby={`${id}-kind`} className="flex flex-wrap gap-2">
            {!triageTaken && <Pressed pressed={shown.kind === "triage"} disabled={held} describedBy={problems.kind ? `${id}-kind-problem` : undefined} onClick={() => change({ kind: "triage" })}>{en.setup.point.kinds.triage}</Pressed>}
            <Pressed pressed={shown.kind === "consultation"} disabled={held} describedBy={problems.kind ? `${id}-kind-problem` : undefined} onClick={() => change({ kind: "consultation" })}>{en.setup.point.kinds.consultation}</Pressed>
          </div>
          {triageTaken && <p className="text-sm text-muted-foreground">{words.triageInUse}</p>}
          {problems.kind && <p id={`${id}-kind-problem`} data-problem className="text-sm font-semibold text-problem-foreground">{words.kindProblem}</p>}
        </div>
        <TextField className="max-w-[460px]" label={en.setup.name} hint={words.nameHint} value={shown.name} maxLength={NAME_MOST} autoComplete="off" disabled={held} problem={problems.name && en.setup.nameProblem} onChange={event => change({ name: event.target.value })} />
        <HowItWorks lines={words.howItWorks} />
      </Work>
      <Foot>
        <WriteProblem state={state} say={setupRefusal} />
        <Button className="w-full" disabled={state.kind === "sending"} onClick={press}>
          {state.kind === "sending" ? words.adding : state.kind === "no_answer" ? en.setup.tryAgain : label}
        </Button>
        <p className="text-sm text-muted-foreground">{words.after}</p>
      </Foot>
    </section>
  );
}
