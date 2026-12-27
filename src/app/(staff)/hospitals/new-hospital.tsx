"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { Hospital, HospitalDraft, HospitalProblems } from "@/lib/hospitals";

import { Foot, Pressed, showFirstProblem, Work } from "@/components/desk-panel";
import { OutcomeTitle } from "@/components/form-card";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { hospitalsKey, readHospitals } from "@/hooks/use-hospitals";
import { sentBody, useOnceDone, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { apiNow } from "@/lib/api/clock";
import { unwrap } from "@/lib/api/refusal";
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
  LEVELS,
  PREFIX_MOST,
} from "@/lib/hospitals";
import { en } from "@/strings/en";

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
  if (!sentBefore)
    firstSent.set(key, apiNow());
  try {
    return { hospital: await unwrap(api.POST("/superadmin/facilities", { body, signal })), admin: body.admin };
  }
  catch (error) {
    // Sent again after no answer: the code may be taken by the first press's own hospital.
    const ours = sentBefore && codeTaken(error) ? addedByFirstPress(await readHospitals(signal), draft, sentBefore) : null;
    if (!ours)
      throw error;
    return { hospital: ours, admin: body.admin };
  }
}

/** The right side: the form, then what was added and what happens next. */
export function NewHospital() {
  const [added, setAdded] = useState<Added | null>(null);
  if (added)
    return <HospitalAdded added={added} onAnother={() => setAdded(null)} />;
  return <HospitalForm onAdded={setAdded} />;
}

function Panel({ label, children }: { label: string; children: React.ReactNode }) {
  return <section aria-label={label} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">{children}</section>;
}

/**
 * Adding a hospital (`POST /superadmin/facilities`): what it is, its first
 * administrator, who is emailed an invitation, and how its patients are
 * numbered. The administrator sets up everything else.
 */
function HospitalForm({ onAdded }: { onAdded: (added: Added) => void }) {
  const queryClient = useQueryClient();
  const work = useRef<HTMLDivElement>(null);
  const [typed, setTyped] = useState<HospitalDraft>(() => sentBody<HospitalDraft>(ADD_HOSPITAL) ?? BLANK_HOSPITAL);
  const [problems, setProblems] = useState<HospitalProblems>({});

  const add = useRepeatSafe<HospitalDraft, Added>(ADD_HOSPITAL, async ({ key, body }, signal) => {
    try {
      return await addHospital(key, body, signal);
    }
    finally {
      void queryClient.invalidateQueries({ queryKey: hospitalsKey });
    }
  });
  const { state } = add;
  useOnceDone(state, onAdded);
  const waiting = waitingIn(state);
  const held = waiting !== null;
  const draft = waiting?.body ?? typed;

  function edit(patch: Partial<HospitalDraft>) {
    setTyped({ ...draft, ...patch });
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

function LevelChoice({ level, problem, disabled, onChange }: { level: number | null; problem?: string; disabled: boolean; onChange: (level: number) => void }) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} aria-describedby={problem ? `${id}-problem` : undefined} className="flex flex-col gap-1.5">
      <span id={id} className="font-semibold">{words.level}</span>
      <div className="flex flex-wrap gap-2">
        {LEVELS.map(one => <Pressed key={one} pressed={one === level} disabled={disabled} onClick={() => onChange(one)}>{words.levelOf(one)}</Pressed>)}
      </div>
      {problem && <p id={`${id}-problem`} data-problem className="text-sm font-semibold text-problem-foreground">{problem}</p>}
    </div>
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
