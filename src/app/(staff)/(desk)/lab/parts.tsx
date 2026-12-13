"use client";

import { Clock, TriangleAlert } from "lucide-react";
import { useEffect, useId, useState } from "react";

import type { LabResult, Reason, Specimen, ToCollect, ToldDraft, ToldField } from "@/lib/lab";
import type { Refused } from "@/lib/lab-press";

import { Pressed } from "@/components/desk-panel";
import { useWorking } from "@/components/facility-gate";
import { FlagBadge } from "@/components/lab-result";
import { TextField } from "@/components/text-field";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { apiNow, apiTime } from "@/lib/api/clock";
import { unwrap } from "@/lib/api/refusal";
import { type WriteState } from "@/lib/api/repeat-safe";
import { businessDate, clockTime, dayWithin } from "@/lib/dates";
import { documentFailureText, documentTab, openDocument } from "@/lib/documents";
import { askedByWords, callDayShown, labRefusalText, valueWords, withDay } from "@/lib/lab";
import { markSaid, refusalSaid, wasSaid } from "@/lib/lab-press";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

const words = en.lab;

export function UrgentBadge() {
  return <Badge kind="soon"><Clock aria-hidden="true" />{words.urgent}</Badge>;
}

export function NotPaidBadge() {
  return <Badge kind="desk">{words.notPaid}</Badge>;
}

/** What a list says of a piece of work at a glance: urgent, not paid yet. */
export function WorkBadges({ work }: { work: Pick<ToCollect | Specimen, "urgency"> & { tests: { unpaid: boolean }[] } }) {
  return (
    <>
      {work.urgency === "urgent" && <UrgentBadge />}
      {work.tests.some(test => test.unpaid) && <NotPaidBadge />}
    </>
  );
}

/**
 * A specimen's lab number, large, for the tube; who collected it and when,
 * and who asked. `finished`: its number is not written on anything again, as it is rejected or its results are corrected.
 */
export function SpecimenLine({ specimen, finished = false }: { specimen: Specimen; finished?: boolean }) {
  const { facility } = useWorking();
  const kind = words.specimenTitle[specimen.specimenType];
  // Another day's, as one found to correct may be: the day is said too.
  const collected = new Date(specimen.collectedAt);
  const day = businessDate(collected);
  const today = businessDate(apiNow());
  const at = day === today ? clockTime(collected) : words.timeOn(clockTime(collected), dayWithin(day, today));
  const collectedBy = specimen.collectedBy.membershipId === facility.membershipId ? words.collectedByYou(kind, at) : words.collectedBy(kind, specimen.collectedBy.name, at);
  return (
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
      <span className="text-sm text-muted-foreground">{finished ? words.labNumberShort : words.labNumber}</span>
      <span className="text-name font-extrabold tracking-[0.02em]">{specimen.accessionNumber}</span>
      <span className="text-secondary-foreground">{`${collectedBy} ${askedByWords(specimen.requestedBy)}.`}</span>
      {specimen.urgency === "urgent" && <UrgentBadge />}
    </div>
  );
}

/** Why the results go out unverified: Alone on duty in one press, or another reason typed. Asked at every release, and never filled in. */
export function ReasonForm({ reason, problem, held, onChange }: { reason: Reason; problem?: string; held: boolean; onChange: (reason: Reason) => void }) {
  const id = useId();
  const problemId = `${id}-problem`;
  return (
    // The rule above is the wrapper's: a fieldset's own border runs through its legend.
    <div className="border-t border-secondary pt-[18px]">
      <fieldset disabled={held} className="flex flex-col gap-2">
        <legend className="pb-2 font-semibold">{words.reasonLegend}</legend>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Pressed pressed={reason?.kind === "alone"} describedBy={problem ? problemId : undefined} onClick={() => onChange({ kind: "alone" })}>{words.aloneOnDuty}</Pressed>
        <label htmlFor={id} className="text-muted-foreground">{words.otherReason}</label>
        <input
          id={id}
          value={reason?.kind === "other" ? reason.text : ""}
          maxLength={200}
          aria-describedby={problem ? problemId : undefined}
          aria-invalid={problem ? true : undefined}
          onChange={event => onChange({ kind: "other", text: event.target.value })}
          className={cn("h-12 min-w-0 flex-[1_1_220px] rounded-lg border border-input bg-card px-3.5 text-foreground disabled:bg-muted", problem && "border-2 border-problem-foreground")}
          />
        </div>
        {problem && <p id={problemId} data-problem className="text-sm font-semibold text-problem-foreground">{problem}</p>}
      </fieldset>
    </div>
  );
}

/**
 * Who was told of a critical value, how and when: asked before a critical
 * result is released or verified, with the critical values themselves, so
 * the lab has them at hand for the call.
 */
export function ToldForm({ told, problems, held, help, results, onChange }: {
  told: ToldDraft;
  problems: Partial<Record<ToldField, string>>;
  held: boolean;
  help: string;
  results: LabResult[];
  onChange: (told: ToldDraft) => void;
}) {
  const critical = results.flatMap(result => result.values.filter(value => value.flag === "critical_low" || value.flag === "critical_high"));
  const id = useId();
  const timeId = `${id}-time`;
  const problemId = (field: ToldField) => (problems[field] ? `${id}-${field}` : undefined);
  const pressedAt = told.when?.kind === "now" ? told.when.at : null;
  // By the API's time alone, as a record's day: not known, it is worked out once it is.
  const given = told.when?.kind === "at" ? told.when : null;
  const day = given && callDayShown(given, apiTime.now());
  const problem = (field: ToldField) => problems[field] && <p id={problemId(field)} data-problem className="text-sm font-semibold text-problem-foreground">{problems[field]}</p>;
  return (
    <Alert variant="caution" className="flex-col">
      <AlertTitle className="flex items-center gap-2"><TriangleAlert aria-hidden="true" className="size-5" />{words.criticalTitle}</AlertTitle>
      <AlertDescription className="flex flex-col gap-3">
        <ul className="flex flex-col gap-1">
          {critical.map(value => (
            <li key={value.analyteId} className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-semibold">{value.name}</span>
              <span className="text-lg font-bold">{valueWords(value)}</span>
              <FlagBadge flag={value.flag} />
            </li>
          ))}
        </ul>
        <p>{help}</p>
        <fieldset disabled={held} className="flex flex-col gap-3">
          <legend className="sr-only">{words.toldLegend}</legend>
          <TextField label={words.toldName} value={told.name} maxLength={120} problem={problems.name} onChange={event => onChange({ ...told, name: event.target.value })} className="max-w-[420px]" />
          <div className="flex flex-col gap-1.5" role="group" aria-label={words.toldHow}>
            <span className="font-semibold" aria-hidden="true">{words.toldHow}</span>
            <div className="flex flex-wrap gap-2">
              <Pressed pressed={told.how === "in_person"} describedBy={problemId("how")} onClick={() => onChange({ ...told, how: "in_person" })}>{words.toldInPerson}</Pressed>
              <Pressed pressed={told.how === "phone"} describedBy={problemId("how")} onClick={() => onChange({ ...told, how: "phone" })}>{words.toldByPhone}</Pressed>
            </div>
            {problem("how")}
          </div>
          <div className="flex flex-col gap-1.5" role="group" aria-label={words.toldWhen}>
            <span className="font-semibold" aria-hidden="true">{words.toldWhen}</span>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <Pressed pressed={told.when?.kind === "now"} describedBy={problemId("when")} onClick={() => onChange({ ...told, when: { kind: "now", at: apiTime.now()?.toISOString() ?? null } })}>{pressedAt ? words.toldNowAt(clockTime(new Date(pressedAt))) : words.toldNow}</Pressed>
              <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <label htmlFor={timeId} className="text-secondary-foreground">{words.toldAt}</label>
                <input
                  id={timeId}
                  type="time"
                  aria-describedby={[day && `${id}-day`, problemId("when")].filter(Boolean).join(" ") || undefined}
                  aria-invalid={problems.when ? true : undefined}
                  value={given?.time ?? ""}
                  onChange={event => onChange(withDay({ ...told, when: event.target.value ? { kind: "at", time: event.target.value, date: null } : null }, apiTime.now()))}
                  className={cn("h-12 rounded-lg border border-input bg-card px-3.5 text-foreground disabled:bg-muted", problems.when && "border-2 border-problem-foreground")}
                />
                {day && <span id={`${id}-day`} className="font-semibold">{day}</span>}
              </span>
            </div>
            {problem("when")}
          </div>
        </fieldset>
      </AlertDescription>
    </Alert>
  );
}

/** How a lab panel watches what it sends: a refusal is seen once `StepProblem` says it. */
export const LAB_WATCH = { tellsRefusal: false };

/**
 * What the last press met, beside the main button: no answer yet (Try
 * again), or a refusal in the API's words, naming the test it is about,
 * said once (`refusalSaid`), and marked said. One it keeps quiet stays for
 * the other panel sending the same action.
 */
export function StepProblem({ actions, refused, title, after }: {
  /** What a press here sends, as `useRepeatSafe` gives it, watched with `tellsRefusal: false`. */
  actions: { state: WriteState<unknown, unknown>; unseen: boolean; said: () => void }[];
  refused: Refused;
  /** What was not done: one for every action, or one title per action, in the order `actions` gives them. */
  title: string | string[];
  after?: string | null;
}) {
  const states = actions.map(action => action.state);
  // As things were when the panel opened, to tell a refusal seen before from one that comes now.
  const [opened] = useState(() => ({ states, refused, unseen: actions.map(action => action.unseen), saidBefore: wasSaid(refused) }));
  const noAnswer = states.some(state => state.kind === "no_answer");
  const shown = noAnswer ? null : refusalSaid({ states, refused }, opened);
  const said = shown ? actions[shown.at]?.said : undefined;
  // The error said, whoever's press met it: a panel opened again on that press keeps quiet about it.
  const shownError = shown?.error;
  useEffect(() => {
    said?.();
  }, [said]);
  useEffect(() => {
    markSaid(shownError);
  }, [shownError]);
  if (noAnswer) {
    return (
      <Alert variant="problem">
        <AlertTitle>{en.writes.noAnswerTitle}</AlertTitle>
        <AlertDescription>{en.writes.noAnswer}</AlertDescription>
      </Alert>
    );
  }
  if (!shown)
    return null;
  const named = { enter: words.testNotSaved, release: words.testNotReleased, verify: words.testNotVerified };
  return (
    <Alert variant="problem">
      <AlertTitle>{shown.step && shown.test ? named[shown.step](shown.test) : typeof title === "string" ? title : title[shown.at] ?? title[0]}</AlertTitle>
      <AlertDescription>
        <p>{labRefusalText(shown.error)}</p>
        {after && <p>{after}</p>}
      </AlertDescription>
    </Alert>
  );
}

/**
 * The result slip, printed for the patient to carry back: the order's lab
 * report (`GET /documents/{id}/pdf`). Verifying a result voids the report
 * and issues a new one, and the order's last result may come at another
 * desk, so the order's slip is read at each print: not printed with VOID
 * across it, nor refused because it was not there earlier.
 * It is the dark button once the slip is known.
 */
export function PrintSlip({ documentId, name, orderId }: { documentId: string | null; name: string; orderId: string }) {
  const [problem, setProblem] = useState<string | null>(null);
  const [found, setFound] = useState<string | null>(documentId);
  const [none, setNone] = useState<string | null>(null);
  async function print() {
    setProblem(null);
    setNone(null);
    const tab = documentTab();
    try {
      const slip = await currentSlip(orderId);
      setFound(slip);
      if (slip === null) {
        tab?.close();
        setNone(clockTime(apiNow()));
        return;
      }
      await openDocument(slip, tab);
    }
    catch (error) {
      tab?.close();
      setProblem(documentFailureText(error));
    }
  }
  return (
    <>
      {problem && (
        <Alert variant="problem">
          <AlertDescription>{words.printFailed(problem)}</AlertDescription>
        </Alert>
      )}
      {none && <p role="status" className="font-semibold">{words.noSlip(none)}</p>}
      <Button variant={found ? "main" : "second"} className="w-full" onClick={() => void print()}>{words.printSlip}</Button>
      <p className="text-sm text-muted-foreground">{found ? words.underPrint(name) : words.slipLater(name)}</p>
    </>
  );
}

/** The order's slip as it stands now, whatever the order's category: the lab's own work. */
async function currentSlip(orderId: string): Promise<string | null> {
  const { report } = await unwrap(api.GET("/orders/{id}/lab-report", { params: { path: { id: orderId } } }));
  return report?.documentId ?? null;
}
