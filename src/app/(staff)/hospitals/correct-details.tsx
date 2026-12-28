"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { CorrectionBody, DetailsDraft, DetailsProblems, Hospital } from "@/lib/hospitals";
import type { DraftOn } from "@/lib/kept-drafts";

import { Foot, showFirstProblem, Work } from "@/components/desk-panel";
import { OutcomeTitle } from "@/components/form-card";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { hospitalsKey, keepHospital } from "@/hooks/use-hospitals";
import { useKeptDraft } from "@/hooks/use-kept-draft";
import { sentBody, useOnceDone, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";
import { waitingIn } from "@/lib/api/repeat-safe";
import { CODE_MOST, correctionBody, COUNTY_MOST, detailsOf, detailsProblems, HOSPITAL_NAME_MOST, hospitalRefusal } from "@/lib/hospitals";
import { dropSentDraft, overRecord } from "@/lib/kept-drafts";
import { en } from "@/strings/en";

import { LevelChoice } from "./level-choice";
import { Panel, PanelHead } from "./panel";

const words = en.hospitals.correct;
const form = en.hospitals.form;

interface Correcting { typed: DraftOn<DetailsDraft>; body: CorrectionBody }
type Corrected = Pick<Hospital, "name" | "kmhfrCode" | "kephLevel" | "county">;

/**
 * A hospital's name, KMHFR code, level and county put right
 * (`PATCH /superadmin/facilities/{id}`), sending only what was changed. Safe
 * to press again after no answer: it asks for the same values. What was typed
 * is kept until it is saved or left with Cancel.
 */
export function CorrectDetails({ hospital, onClose }: { hospital: Hospital; onClose: () => void }) {
  const queryClient = useQueryClient();
  const work = useRef<HTMLDivElement>(null);
  const action = `hospitals:correct:${hospital.id}`;
  const now = detailsOf(hospital);
  const { draft: typed, change, clear } = useKeptDraft<DraftOn<DetailsDraft>>(action, () => sentBody<Correcting>(action)?.typed ?? { draft: now, base: now });
  const [problems, setProblems] = useState<DetailsProblems>({});
  const [nothing, setNothing] = useState(false);

  const correct = useRepeatSafe<Correcting, Corrected>(action, async ({ key, body }, signal) => {
    try {
      const corrected = await unwrap(api.PATCH("/superadmin/facilities/{id}", { params: { path: { id: hospital.id } }, body: body.body, signal }));
      dropSentDraft(action, key);
      await keepHospital(queryClient, hospital.id, corrected);
      return corrected;
    }
    finally {
      void queryClient.invalidateQueries({ queryKey: hospitalsKey });
    }
  });
  const { state } = correct;
  // One that ended while this was closed is said on opening it again, so nobody sends it twice.
  const [corrected, setCorrected] = useState(() => (correct.unseen && state.kind === "done" ? state.result : null));
  useOnceDone(state, setCorrected);
  const waiting = waitingIn(state);
  const held = waiting !== null;
  // Kept from before, it may be older than the hospital: only what was changed in it stands.
  const draft = waiting?.body.typed.draft ?? overRecord(typed, now);

  function edit(patch: Partial<DetailsDraft>) {
    change(() => ({ draft: { ...draft, ...patch }, base: now }));
    setProblems({});
    setNothing(false);
  }

  function press() {
    if (waiting) {
      void correct.press(waiting.body);
      return;
    }
    const found = detailsProblems(draft);
    if (Object.keys(found).length > 0) {
      flushSync(() => setProblems(found));
      showFirstProblem(work.current);
      return;
    }
    const body = correctionBody(hospital, draft);
    if (!body) {
      setNothing(true);
      return;
    }
    void correct.press({ typed: { draft, base: now }, body });
  }

  if (corrected) {
    const line = [en.setup.facility.codeLine(corrected.kmhfrCode, corrected.kephLevel), corrected.county].filter(Boolean).join(" · ");
    return (
      <Panel label={words.doneTitle}>
        <Work>
          <OutcomeTitle>{words.doneTitle}</OutcomeTitle>
          <p>{words.done(corrected.name, line)}</p>
          <p>{words.seen}</p>
          <Button variant="second" className="self-start" onClick={onClose}>{en.hospitals.again.close}</Button>
        </Work>
      </Panel>
    );
  }

  function cancel() {
    clear({ draft: now, base: now });
    onClose();
  }

  const field = (name: Exclude<keyof DetailsDraft, "level">) => ({
    autoComplete: "off",
    disabled: held,
    value: draft[name],
    problem: problems[name],
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => edit({ [name]: event.target.value }),
  });

  return (
    <Panel label={words.title}>
      <PanelHead title={words.title} about={hospital.name} />
      <Work workRef={work}>
        <TextField label={form.name} hint={form.nameHint} required maxLength={HOSPITAL_NAME_MOST} {...field("name")} />
        <div className="grid items-start gap-4 lg:grid-cols-2">
          <TextField label={form.code} hint={form.codeHint} required maxLength={CODE_MOST} {...field("code")} />
          <TextField label={form.county} hint={form.countyHint} maxLength={COUNTY_MOST} {...field("county")} />
        </div>
        <LevelChoice level={draft.level} problem={problems.level} disabled={held} onChange={level => edit({ level })} />
        <p className="text-secondary-foreground">{words.help}</p>
      </Work>
      <Foot>
        <WriteProblem state={state} say={hospitalRefusal} />
        {nothing && <p role="status" className="font-semibold">{words.nothing}</p>}
        <div className="flex flex-wrap gap-3">
          <Button variant="second" disabled={held} onClick={cancel}>{en.hospitals.again.cancel}</Button>
          <Button className="flex-[1_1_300px]" disabled={state.kind === "sending"} onClick={press}>
            {state.kind === "sending" ? words.saving : state.kind === "no_answer" ? en.errors.tryAgain : words.save}
          </Button>
        </div>
      </Foot>
    </Panel>
  );
}
