"use client";

import { ageWords } from "@/lib/triage";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

/** The patient a desk's row or panel names. */
export interface PanelPatient {
  name: string;
  opNumber: string | null;
  sex: "male" | "female" | "intersex" | null;
  ageYears: number;
}

/** The patient a desk's panel names: their number, sex and age. */
export function patientDetails(patient: PanelPatient): string {
  return [patient.opNumber, patient.sex ? en.patients.sex[patient.sex] : en.triage.sexNotKnown, ageWords(patient.ageYears)].filter(Boolean).join(" · ");
}

/** The right-hand panel: the patient in front of the desk, the work, and the one dark button pinned at the bottom. */
export function Shell({ children }: { children: React.ReactNode }) {
  return <section aria-label={en.desk.patient} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">{children}</section>;
}

/** The panel's head, which stays put: the patient's name and details, then what the panel adds. */
export function PatientHead({ patient, more, headingRef, children }: {
  patient: PanelPatient;
  /** What the desk adds to their details, such as a weight. */
  more?: string | null;
  /** For the panel to take the keyboard to whom it shows, once the button that opened it is gone. */
  headingRef?: React.Ref<HTMLHeadingElement>;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex flex-none flex-col gap-1.5 border-b border-secondary px-6 py-3.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h1 ref={headingRef} tabIndex={headingRef ? -1 : undefined} className="text-name font-bold">{patient.name}</h1>
        <span className="text-lg text-secondary-foreground">{[patientDetails(patient), more].filter(Boolean).join(" · ")}</span>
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

/** A choice pressed like a button, one of a few. */
export function Pressed({ pressed, onClick, disabled, describedBy, autoFocus, children, tall = false }: { pressed: boolean; onClick: () => void; disabled?: boolean; /** What must be put right, read out with the button. */ describedBy?: string; /** Whether the keyboard goes to it as it appears. */ autoFocus?: boolean; children: React.ReactNode; tall?: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-describedby={describedBy}
      disabled={disabled}
      autoFocus={autoFocus}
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
  const target = described.find(control => control.matches("input, textarea")) ?? described[0];
  // A group of buttons is taken to as a whole, so its problem is read and no key chooses for the person.
  if (target && !target.matches("input, select, textarea, button, a[href], [tabindex]"))
    target.setAttribute("tabindex", "-1");
  target?.focus({ preventScroll: true });
}

/** The explanation staff read once, closed by default. */
export function HowItWorks({ lines }: { lines: readonly string[] }) {
  return (
    <details className="border-t border-secondary pt-1">
      <summary className="flex min-h-11 cursor-pointer items-center font-semibold text-link">{en.desk.howItWorks}</summary>
      <div className="flex flex-col gap-2 pb-2 text-secondary-foreground">
        {lines.map(line => <p key={line}>{line}</p>)}
      </div>
    </details>
  );
}
