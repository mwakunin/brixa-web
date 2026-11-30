"use client";

import { ArrowDown, ArrowUp, CircleAlert, Clock, TriangleAlert } from "lucide-react";
import { useId, useState } from "react";

import type { Flag, LabResult, Reason, ToldDraft, ToldField } from "@/lib/lab";
import type { Refused } from "@/lib/lab-press";

import { TextField } from "@/components/text-field";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { apiTime } from "@/lib/api/clock";
import { unwrap } from "@/lib/api/refusal";
import { type WriteState } from "@/lib/api/repeat-safe";
import { businessDate, clockTime, printedDay } from "@/lib/dates";
import { documentFailureText, documentTab, openDocument } from "@/lib/documents";
import { callDay, flagShown, labRefusalText, rangeWords, valueWords } from "@/lib/lab";
import { ageWords } from "@/lib/triage";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

const words = en.lab;

/** The patient a lab row or panel names: their number, sex and age. */
export function patientDetails(patient: LabResult["patient"]): string {
  return [patient.opNumber, patient.sex ? en.patients.sex[patient.sex] : en.triage.sexNotKnown, ageWords(patient.ageYears)].filter(Boolean).join(" · ");
}

/** The right-hand panel: the patient in front of the lab, the work, and the one dark button pinned at the bottom. */
export function Shell({ children }: { children: React.ReactNode }) {
  return <section aria-label={words.patient} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">{children}</section>;
}

/** The panel's head, which stays put: the patient's name and details, then what the panel adds. */
export function PatientHead({ patient, children }: { patient: LabResult["patient"]; children?: React.ReactNode }) {
  return (
    <div className="flex flex-none flex-col gap-1.5 border-b border-secondary px-6 py-3.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h1 className="text-name font-bold">{patient.name}</h1>
        <span className="text-lg text-secondary-foreground">{patientDetails(patient)}</span>
      </div>
      {children}
    </div>
  );
}

/** The work, which scrolls on its own. Positioned, so a label kept for screen readers stays inside it. */
export function Work({ children, workRef }: { children: React.ReactNode; workRef?: React.Ref<HTMLDivElement> }) {
  return (
    <div ref={workRef} className="relative flex min-h-0 flex-1 flex-col overflow-y-auto px-6 py-5">
      <div className="flex min-w-0 max-w-[1000px] flex-col gap-[22px]">{children}</div>
    </div>
  );
}

/** The panel's foot, always on screen: what went wrong, the buttons, and one line under them. */
export function Foot({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-none flex-col gap-2 border-t border-border bg-card px-6 py-3.5 shadow-[0_-6px_16px_rgba(15,23,42,0.06)]">{children}</div>;
}

export function UrgentBadge() {
  return <Badge kind="soon"><Clock aria-hidden="true" />{words.urgent}</Badge>;
}

export function NotPaidBadge() {
  return <Badge kind="desk">{words.notPaid}</Badge>;
}

/** The API's flag on a value, by word, with an icon to find it by. */
export function FlagBadge({ flag }: { flag: Flag | null }) {
  const shown = flagShown(flag);
  if (!shown)
    return null;
  const Icon = { down: ArrowDown, up: ArrowUp, mark: CircleAlert, warning: TriangleAlert }[shown.icon];
  return <Badge kind={shown.kind} className="justify-self-start"><Icon aria-hidden="true" />{shown.word}</Badge>;
}

/** A result's values as the API judged them: each with its unit, the usual range applied and its flag. */
export function ResultValues({ result }: { result: LabResult }) {
  return (
    // The flag's column is never narrower than its badge: on a tablet, a critical flag would otherwise be cut off.
    <dl className="grid grid-cols-[minmax(0,2fr)_minmax(0,1.2fr)_minmax(0,1.4fr)_minmax(max-content,1fr)] items-center gap-x-3.5 gap-y-2">
      {result.values.map(value => (
        <div key={value.analyteId} className="contents">
          <dt className="font-semibold">{value.name}</dt>
          <dd className="text-lg font-semibold">{valueWords(value)}</dd>
          <dd className="text-sm text-secondary-foreground">{rangeWords(value.range) ?? ""}</dd>
          <dd className="flex"><FlagBadge flag={value.flag} /></dd>
        </div>
      ))}
    </dl>
  );
}

/** A choice pressed like a button, one of a few. */
export function Pressed({ pressed, onClick, disabled, describedBy, children, tall = false }: { pressed: boolean; onClick: () => void; disabled?: boolean; /** What must be put right, read out with the button. */ describedBy?: string; children: React.ReactNode; tall?: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "rounded-lg border px-[22px] disabled:cursor-not-allowed disabled:opacity-60",
        tall ? "min-h-[52px]" : "min-h-12",
        pressed ? "border-selected bg-selected font-bold text-primary-foreground" : "border-input bg-card font-semibold text-foreground hover:bg-muted",
      )}
    >
      {children}
    </button>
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
  // The API's time, as a desk's own clock may be wrong; this computer's until an answer has said it.
  const now = () => apiTime.now() ?? new Date();
  const pressedAt = told.when?.kind === "now" ? told.when.at : null;
  const yesterday = told.when?.kind === "at" && told.when.date !== businessDate(now());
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
                  aria-describedby={[yesterday && `${id}-yesterday`, problemId("when")].filter(Boolean).join(" ") || undefined}
                  aria-invalid={problems.when ? true : undefined}
                  value={told.when?.kind === "at" ? told.when.time : ""}
                  onChange={event => onChange({ ...told, when: event.target.value ? { kind: "at", time: event.target.value, date: callDay(event.target.value, now()) } : null })}
                  className={cn("h-12 rounded-lg border border-input bg-card px-3.5 text-foreground disabled:bg-muted", problems.when && "border-2 border-problem-foreground")}
                />
                {yesterday && <span id={`${id}-yesterday`} className="font-semibold">{words.toldYesterday}</span>}
              </span>
            </div>
            {problem("when")}
          </div>
        </fieldset>
      </AlertDescription>
    </Alert>
  );
}

/** Who was told of a critical value, once recorded: with the day, for a call before today. */
export function ToldLine({ told }: { told: NonNullable<LabResult["told"]> }) {
  const [at, how] = [new Date(told.at), words.toldHowWords[told.how]];
  const [date, today] = [businessDate(at), businessDate()];
  return <p className="text-sm text-secondary-foreground">{date === today ? words.toldRecorded(told.name, how, clockTime(at)) : words.toldRecordedOn(told.name, how, printedDay(date, today), clockTime(at))}</p>;
}

/**
 * Brings the first thing to put right into view, and takes the keyboard to
 * the control it describes: a field before a button, which a key pressed
 * again would choose for the person.
 */
export function showFirstProblem(container: HTMLElement | null): void {
  const problem = container?.querySelector<HTMLElement>("[data-problem]");
  if (!container || !problem)
    return;
  problem.scrollIntoView({ block: "center" });
  const described = [...container.querySelectorAll<HTMLElement>(`[aria-describedby~="${CSS.escape(problem.id)}"]`)];
  (described.find(control => control.matches("input, textarea")) ?? described[0])?.focus({ preventScroll: true });
}

/**
 * What the last press met, beside the main button: no answer yet (Try
 * again), or a refusal in the API's words, naming the test it is about.
 */
export function StepProblem({ states, refused, title, after }: { states: WriteState<unknown, unknown>[]; refused: Refused; title: string; after?: string | null }) {
  if (states.some(state => state.kind === "no_answer")) {
    return (
      <Alert variant="problem">
        <AlertTitle>{en.writes.noAnswerTitle}</AlertTitle>
        <AlertDescription>{en.writes.noAnswer}</AlertDescription>
      </Alert>
    );
  }
  // Nothing pressed here yet: what an earlier press was refused, while nobody was looking.
  const earlier = refused === null ? states.find(state => state.kind === "refused") : undefined;
  const shown = refused !== null && refused !== "none" ? refused : earlier?.kind === "refused" ? { step: null, test: null, error: earlier.error } : null;
  if (!shown)
    return null;
  const named = { enter: words.testNotSaved, release: words.testNotReleased, verify: words.testNotVerified };
  return (
    <Alert variant="problem">
      <AlertTitle>{shown.step && shown.test ? named[shown.step](shown.test) : title}</AlertTitle>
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
        setNone(clockTime(new Date()));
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

/** The explanation staff read once, closed by default. */
export function HowItWorks({ lines }: { lines: string[] }) {
  return (
    <details className="border-t border-secondary pt-1">
      <summary className="flex min-h-11 cursor-pointer items-center font-semibold text-link">{words.howItWorks}</summary>
      <div className="flex flex-col gap-2 pb-2 text-secondary-foreground">
        {lines.map(line => <p key={line}>{line}</p>)}
      </div>
    </details>
  );
}
