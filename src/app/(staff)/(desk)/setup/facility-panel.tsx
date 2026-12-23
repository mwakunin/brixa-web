"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import type { FacilityBody, FacilityDetails, FacilityEdits } from "@/lib/setup";

import { Foot, HowItWorks, Work } from "@/components/desk-panel";
import { TextField } from "@/components/text-field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { sentBody, useOnceDone, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { facilityKey } from "@/hooks/use-setup";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, putAnswer, waitingIn } from "@/lib/api/repeat-safe";
import { ADDRESS_MOST, facilityChange, facilityEditsLeft, phoneShown, setupRefusal } from "@/lib/setup";
import { en } from "@/strings/en";

const words = en.setup.facility;

/** Saving the hospital's details, as an action. */
export const SAVE_FACILITY = "setup:facility";

interface Saving { edits: FacilityEdits; body: FacilityBody }

/**
 * The hospital's details: the phone and the address, saved by one press,
 * sending only the one changed. Its codes and paper numbers were set when
 * the hospital was added, and are shown as they are.
 */
export function FacilityPanel({ facility }: { facility: FacilityDetails }) {
  const queryClient = useQueryClient();
  const head = useRef<HTMLHeadingElement>(null);
  const [typed, setTyped] = useState<FacilityEdits>(() => sentBody<Saving>(SAVE_FACILITY)?.edits ?? {});
  const [nothing, setNothing] = useState(false);
  useEffect(() => head.current?.focus(), []);

  const save = useRepeatSafe<Saving, FacilityDetails>(SAVE_FACILITY, async ({ key, body }, signal) => {
    const saved = await unwrap(api.PATCH("/facility", { body: body.body, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
    await putAnswer<FacilityDetails>(queryClient, key, facilityKey, saved);
    return saved;
  });
  const { state } = save;
  const waiting = waitingIn(state);
  const held = waiting !== null || state.kind === "sending";
  const edits = waiting ? waiting.body.edits : facilityEditsLeft(facility, typed);
  // Saved: the fields follow the record, as the API keeps it (a phone number in its own form).
  useOnceDone(state, () => setTyped({}));

  function edit(patch: FacilityEdits) {
    // A field typed back to what the record holds is dropped, so it follows the record again.
    setTyped(facilityEditsLeft(facility, { ...edits, ...patch }));
    setNothing(false);
  }

  function press() {
    if (waiting) {
      void save.press(waiting.body);
      return;
    }
    const change = facilityChange(facility, edits);
    if (change.kind !== "change") {
      setNothing(true);
      return;
    }
    void save.press({ edits, body: change.body });
  }

  const saved = state.kind === "done" && Object.keys(edits).length === 0;
  const facts: [string, string][] = [
    [words.facts.code, facility.kmhfrCode],
    [words.facts.level, String(facility.kephLevel)],
    [words.facts.county, facility.county ?? words.notRecorded],
    [words.facts.sms, facility.smsSenderId ?? words.smsDefault],
    [words.facts.paper, words.paperFrom(facility.paperNumberPrefix)],
  ];

  return (
    <section aria-label={facility.name} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-secondary px-6 py-3.5">
        <h1 ref={head} tabIndex={-1} className="text-name font-bold">{facility.name}</h1>
        <span className="text-lg text-secondary-foreground">{words.codeLine(facility.kmhfrCode, facility.kephLevel)}</span>
      </div>
      <Work>
        <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
          <TextField
            className="flex-[1_1_240px]"
            label={words.phone}
            hint={words.phoneHint}
            type="tel"
            autoComplete="off"
            maxLength={30}
            value={edits.phone ?? phoneShown(facility)}
            disabled={held}
            onChange={event => edit({ phone: event.target.value })}
          />
          <TextField
            className="flex-[2_1_360px]"
            label={words.address}
            hint={words.addressHint}
            autoComplete="off"
            maxLength={ADDRESS_MOST}
            value={edits.address ?? facility.address ?? ""}
            disabled={held}
            onChange={event => edit({ address: event.target.value })}
          />
        </div>
        <section aria-labelledby="setup-fixed" className="flex flex-col gap-2">
          <h2 id="setup-fixed" className="text-lg font-semibold">{words.fixed}</h2>
          <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-6 gap-y-1.5">
            {facts.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-secondary-foreground">{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <p className="text-sm text-muted-foreground">{words.fixedHelp}</p>
        </section>
        <HowItWorks lines={words.howItWorks} />
      </Work>
      <Foot>
        <WriteProblem state={state} say={setupRefusal} />
        {saved && (
          <Alert variant="done">
            <AlertDescription>{words.saved}</AlertDescription>
          </Alert>
        )}
        {nothing && <p role="status" className="font-semibold">{en.setup.nothingChanged}</p>}
        <Button className="w-full" disabled={state.kind === "sending"} onClick={press}>
          {state.kind === "sending" ? en.setup.saving : state.kind === "no_answer" ? en.setup.tryAgain : words.save}
        </Button>
        <p className="text-sm text-muted-foreground">{en.setup.keptLine}</p>
      </Foot>
    </section>
  );
}
