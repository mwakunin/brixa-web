"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { Hospital, HospitalDraft, HospitalProblems } from "@/lib/hospitals";

import { Foot, showFirstProblem, Work } from "@/components/desk-panel";
import { OutcomeTitle } from "@/components/form-card";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { hospitalsKey, readHospitals } from "@/hooks/use-hospitals";
import { useKeptDraft } from "@/hooks/use-kept-draft";
import { sentBody, useOnceDone, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { apiNow, apiTime } from "@/lib/api/clock";
import { ApiError, EmptyAnswer, unwrap } from "@/lib/api/refusal";
import { waitingIn } from "@/lib/api/repeat-safe";
import {
  addedByFirstPress,
  ADMIN_NAME_MOST,
  BLANK_HOSPITAL,
  CODE_MOST,
  codeTaken,
  COUNTY_MOST,
  EMAIL_MOST,
  firstNumber,
  HOSPITAL_NAME_MOST,
  hospitalBody,
  hospitalProblems,
  hospitalRefusal,
  PREFIX_MOST,
} from "@/lib/hospitals";
import { dropSentDraft } from "@/lib/kept-drafts";
import { en } from "@/strings/en";

import { LevelChoice } from "./level-choice";
import { Panel } from "./panel";

const words = en.hospitals.form;

/** Adding a hospital, as an action. */
const ADD_HOSPITAL = "hospitals:add";

/** What was added, and whom the invitation went to. */
interface Added { hospital: Pick<Hospital, "name">; admin: { name: string; email: string } }

/** When each press was first sent, by its key: a press sent again may find its own hospital already added. */
const firstSent = new Map<string, Date>();

async function addHospital(key: string, draft: HospitalDraft, signal: AbortSignal): Promise<Added> {
  const body = hospitalBody(draft);
  const sentBefore = firstSent.get(key);
  // A list refused leaves the outcome awaited, as no answer does: Try again looks again.
  const added = async (since: Date) => addedByFirstPress(await readHospitals(signal).catch((error: unknown) => {
    throw error instanceof ApiError ? new EmptyAnswer(error.status ?? 200) : error;
  }), draft, since);
  if (sentBefore) {
    // Looked for before it is sent again: its code may have been corrected since, and the API would then add it twice.
    const ours = await added(sentBefore);
    if (ours)
      return { hospital: ours, admin: body.admin };
  }
  else {
    // Not known after the computer slept: any answer says it, and this computer's own clock may be wrong.
    if (apiTime.now() === null)
      await readHospitals(signal);
    firstSent.set(key, apiNow());
  }
  try {
    return { hospital: await unwrap(api.POST("/superadmin/facilities", { body, signal })), admin: body.admin };
  }
  catch (error) {
    // The first press may have gone through only since the list was read: the code is then its own hospital's.
    const ours = sentBefore && codeTaken(error) ? await added(sentBefore) : null;
    if (!ours)
      throw error;
    return { hospital: ours, admin: body.admin };
  }
}

/**
 * Adding a hospital (`POST /superadmin/facilities`): what it is, its first
 * administrator, who is emailed an invitation, and how its patients are
 * numbered. The administrator sets up everything else. Then what was added,
 * and what happens next. What was typed is kept while another page is open.
 */
export function NewHospital() {
  const queryClient = useQueryClient();
  const work = useRef<HTMLDivElement>(null);
  const { draft: typed, change, clear } = useKeptDraft<HospitalDraft>(ADD_HOSPITAL, () => sentBody<HospitalDraft>(ADD_HOSPITAL) ?? BLANK_HOSPITAL);
  const [problems, setProblems] = useState<HospitalProblems>({});

  const add = useRepeatSafe<HospitalDraft, Added>(ADD_HOSPITAL, async ({ key, body }, signal) => {
    try {
      const made = await addHospital(key, body, signal);
      dropSentDraft(ADD_HOSPITAL, key);
      return made;
    }
    finally {
      void queryClient.invalidateQueries({ queryKey: hospitalsKey });
    }
  });
  const { state } = add;
  // One added while this page was closed is said on opening it again, with whom the invitation went to.
  const [added, setAdded] = useState(() => (add.unseen && state.kind === "done" ? state.result : null));
  useOnceDone(state, (made) => {
    clear(BLANK_HOSPITAL);
    setAdded(made);
  });
  const waiting = waitingIn(state);
  const held = waiting !== null;
  const draft = waiting?.body ?? typed;

  function edit(patch: Partial<HospitalDraft>) {
    change(() => ({ ...draft, ...patch }));
    setProblems({});
  }

  function press() {
    if (waiting) {
      void add.press(waiting.body);
      return;
    }
    const found = hospitalProblems(draft);
    if (Object.keys(found).length > 0) {
      flushSync(() => setProblems(found));
      showFirstProblem(work.current);
      return;
    }
    void add.press(draft);
  }

  if (added)
    return <HospitalAdded added={added} onAnother={() => setAdded(null)} />;

  /** What every typed field shares. */
  const field = (name: Exclude<keyof HospitalDraft, "level">) => ({
    autoComplete: "off",
    disabled: held,
    value: draft[name],
    problem: problems[name],
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => edit({ [name]: event.target.value }),
  });
  const starts = (first: string | null) => (first ? words.startsAt(first) : undefined);

  return (
    <Panel label={words.title}>
      <div className="flex-none border-b border-secondary px-6 py-3.5">
        <h1 className="text-name font-bold">{words.title}</h1>
      </div>
      <Work workRef={work}>
        <TextField label={words.name} hint={words.nameHint} required maxLength={HOSPITAL_NAME_MOST} {...field("name")} />
        <div className="grid items-start gap-4 lg:grid-cols-2">
          <TextField label={words.code} hint={words.codeHint} required maxLength={CODE_MOST} {...field("code")} />
          <TextField label={words.county} hint={words.countyHint} maxLength={COUNTY_MOST} {...field("county")} />
        </div>
        <LevelChoice level={draft.level} problem={problems.level} disabled={held} onChange={level => edit({ level })} />
        <Group title={words.admin} help={words.adminHelp}>
          <div className="grid items-start gap-4 lg:grid-cols-2">
            <TextField label={words.adminName} required maxLength={ADMIN_NAME_MOST} {...field("adminName")} />
            <TextField label={words.adminEmail} hint={words.adminEmailHint} type="email" required maxLength={EMAIL_MOST} {...field("adminEmail")} />
          </div>
        </Group>
        <Group title={words.numbers} help={words.numbersHelp}>
          <div className="grid items-start gap-4 sm:grid-cols-2">
            <TextField label={words.outpatientPrefix} required maxLength={PREFIX_MOST} {...field("outpatientPrefix")} />
            <TextField label={words.nextOutpatient} hint={starts(firstNumber(draft.outpatientPrefix, draft.nextOutpatient))} inputMode="numeric" required {...field("nextOutpatient")} />
            <TextField label={words.inpatientPrefix} required maxLength={PREFIX_MOST} {...field("inpatientPrefix")} />
            <TextField label={words.nextInpatient} hint={starts(firstNumber(draft.inpatientPrefix, draft.nextInpatient))} inputMode="numeric" required {...field("nextInpatient")} />
            <TextField label={words.paperPrefix} hint={words.paperPrefixHint} required maxLength={PREFIX_MOST} {...field("paperPrefix")} />
          </div>
        </Group>
      </Work>
      <Foot>
        <WriteProblem state={state} say={hospitalRefusal} />
        <Button className="w-full" disabled={state.kind === "sending"} onClick={press}>
          {state.kind === "sending" ? words.adding : state.kind === "no_answer" ? en.errors.tryAgain : words.add}
        </Button>
        <p className="text-sm text-muted-foreground">{words.fixedLine}</p>
      </Foot>
    </Panel>
  );
}

function Group({ title, help, children }: { title: string; help: string; children: React.ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3 border-t border-secondary pt-5">
      <h2 id={id} className="text-lg font-semibold">{title}</h2>
      <p className="text-secondary-foreground">{help}</p>
      {children}
    </section>
  );
}

/** The hospital is added: who was invited, and what they do next. */
function HospitalAdded({ added, onAnother }: { added: Added; onAnother: () => void }) {
  const done = en.hospitals.done;
  return (
    <Panel label={done.title(added.hospital.name)}>
      <Work>
        <OutcomeTitle>{done.title(added.hospital.name)}</OutcomeTitle>
        <p>{done.invited(added.admin.name, added.admin.email)}</p>
        <section className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold">{done.next}</h2>
          <ol className="flex list-decimal flex-col gap-2 pl-6">
            {done.steps.map(step => <li key={step}>{step}</li>)}
          </ol>
        </section>
        <Button variant="second" className="self-start" onClick={onAnother}>{done.another}</Button>
      </Work>
    </Panel>
  );
}
