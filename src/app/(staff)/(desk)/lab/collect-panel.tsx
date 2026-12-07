"use client";

import { useEffect, useEffectEvent, useRef } from "react";

import type { Specimen, ToCollect } from "@/lib/lab";

import { Foot, HowItWorks, PatientHead, Shell, Work } from "@/components/desk-panel";
import { Button } from "@/components/ui/button";
import { useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, waitingIn } from "@/lib/api/repeat-safe";
import { askedByWords } from "@/lib/lab";
import { en } from "@/strings/en";

import { NotPaidBadge, StepProblem, UrgentBadge } from "./parts";

const words = en.lab;

/** The repeat-safe action of collecting an order's tests of one specimen type. */
export const collectAction = (due: Pick<ToCollect, "orderId" | "specimenType">) => `collect:${due.orderId}:${due.specimenType}`;

/**
 * Tests waiting to be collected: the tube, the tests, who asked, and a
 * warning when not paid, before the one dark button collects the specimen
 * (`POST /orders/{id}/specimens`). Collecting cannot be undone: the tests
 * are then done, and the specimen takes the day's next lab number.
 */
export function CollectPanel({ due: listed, unseen, onShown, onPress, onPressed, onCollected }: {
  due: ToCollect;
  /** Refused while the lab was with another patient, and not seen yet: said when the panel opens. */
  unseen: boolean;
  /** The panel is shown: what came of a press on its work is seen here from now on. */
  onShown: () => void;
  onPress: () => void;
  onPressed: (outcome: "done" | "refused" | "no_answer") => void;
  onCollected: (specimen: Specimen) => void;
}) {
  const head = useRef<HTMLHeadingElement>(null);
  const main = useRef<HTMLButtonElement>(null);
  const collect = useRepeatSafe<ToCollect, Specimen>(collectAction(listed), async ({ key, body }, signal) =>
    unwrap(api.POST("/orders/{id}/specimens", {
      params: { path: { id: body.orderId } },
      body: { specimenType: body.specimenType, orderItemIds: body.tests.map(test => test.orderItemId) },
      headers: { [IDEMPOTENCY_HEADER]: key },
      signal,
    })));
  const { state } = collect;
  // While a collection has no answer, the tests it was sent with are shown, whatever the worklist lists meanwhile.
  const due = waitingIn(state)?.body ?? listed;
  const name = due.patient.name;
  const specimen = words.specimen[due.specimenType];
  const unpaid = due.tests.some(test => test.unpaid);

  // The button that opened the panel is gone: the keyboard goes to whom it shows.
  const shown = useEffectEvent(onShown);
  useEffect(() => {
    head.current?.focus();
    shown();
  }, []);
  // The button that pressed may be gone once an answer comes: the main one takes the keyboard's place.
  useEffect(() => {
    if (state.kind === "no_answer")
      main.current?.focus();
  }, [state.kind]);

  async function press() {
    // What was seen is what is collected: a test cancelled since is refused, not collected with the rest.
    onPress();
    const ended = await collect.press(due);
    if (ended.kind === "done")
      onCollected(ended.result);
    onPressed(ended.kind === "done" || ended.kind === "refused" ? ended.kind : "no_answer");
  }

  return (
    <Shell>
      <PatientHead patient={due.patient} headingRef={head}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-lg font-semibold">{words.forTests(words.specimenTitle[due.specimenType], due.tests.map(test => test.name).join(", "))}</span>
          {due.urgency === "urgent" && <UrgentBadge />}
        </div>
        <p className="text-secondary-foreground">{askedByWords(due.requestedBy)}</p>
      </PatientHead>
      <Work>
        {unpaid && (
          <p className="flex flex-wrap items-center gap-2 text-secondary-foreground">
            <NotPaidBadge />
            {words.notPaidHelp(name)}
          </p>
        )}
        <HowItWorks lines={[words.howCollect]} />
      </Work>
      <Foot>
        <StepProblem states={[state]} refused={null} unseen={unseen} title={words.notCollected(name)} />
        <Button ref={main} disabled={state.kind === "sending"} onClick={() => void press()}>
          {state.kind === "sending" ? words.collecting : state.kind === "no_answer" ? words.tryAgainCollect : words.collectButton(specimen)}
        </Button>
        <p className="text-sm text-muted-foreground">{words.underCollect}</p>
      </Foot>
    </Shell>
  );
}
