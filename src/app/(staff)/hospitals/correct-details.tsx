"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { CorrectionBody, DetailsDraft, DetailsProblems, Hospital } from "@/lib/hospitals";

import { Foot, showFirstProblem, Work } from "@/components/desk-panel";
import { OutcomeTitle } from "@/components/form-card";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { hospitalsKey, keepHospital } from "@/hooks/use-hospitals";
import { sentBody, useOnceDone, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";
import { waitingIn } from "@/lib/api/repeat-safe";
import { CODE_MOST, correctionBody, COUNTY_MOST, detailsOf, detailsProblems, HOSPITAL_NAME_MOST, hospitalRefusal } from "@/lib/hospitals";
import { en } from "@/strings/en";

import { LevelChoice } from "./level-choice";
import { Panel, PanelHead } from "./panel";

const words = en.hospitals.correct;
const form = en.hospitals.form;

interface Correcting { draft: DetailsDraft; body: CorrectionBody }
type Corrected = Pick<Hospital, "name" | "kmhfrCode" | "kephLevel" | "county">;

/**
 * A hospital's name, KMHFR code, level and county put right
 * (`PATCH /superadmin/facilities/{id}`), sending only what was changed. Safe
 * to press again after no answer: it asks for the same values.
 */
export function CorrectDetails({ hospital, onClose }: { hospital: Hospital; onClose: () => void }) {
  const queryClient = useQueryClient();
  const work = useRef<HTMLDivElement>(null);
  const action = `hospitals:correct:${hospital.id}`;
  const [typed, setTyped] = useState<DetailsDraft>(() => sentBody<Correcting>(action)?.draft ?? detailsOf(hospital));
  const [problems, setProblems] = useState<DetailsProblems>({});
  const [nothing, setNothing] = useState(false);

  const correct = useRepeatSafe<Correcting, Corrected>(action, async ({ body }, signal) => {
    try {
      const corrected = await unwrap(api.PATCH("/superadmin/facilities/{id}", { params: { path: { id: hospital.id } }, body: body.body, signal }));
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
  const draft = waiting?.body.draft ?? typed;

  function edit(patch: Partial<DetailsDraft>) {
    setTyped({ ...draft, ...patch });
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
    void correct.press({ draft, body });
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
          <Button variant="second" disabled={held} onClick={onClose}>{en.hospitals.again.cancel}</Button>
          <Button className="flex-[1_1_300px]" disabled={state.kind === "sending"} onClick={press}>
            {state.kind === "sending" ? words.saving : state.kind === "no_answer" ? en.errors.tryAgain : words.save}
          </Button>
        </div>
      </Foot>
    </Panel>
  );
}
