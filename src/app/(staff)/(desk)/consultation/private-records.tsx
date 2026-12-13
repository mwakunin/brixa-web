"use client";

import { useId } from "react";

import type { GlassReason } from "@/lib/private-records";
import type { ReasonPick, ReasonProblem } from "@/lib/reasons";

import { ReasonChoice } from "@/components/reason-choice";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { failureText } from "@/lib/api/refusal";
import { glassReasons } from "@/lib/private-records";
import { en } from "@/strings/en";

const words = en.consultation.privateRecords;

/** The longest words that fit the API's one line of 300 with the longest reason before them. */
const NOTE_MAX = 270;

/**
 * What a read withholds from this clinician, and the way to open it
 * (board 11c): shut, a box with a button; open, the box asks why. The
 * panel's foot opens them, or leaves them shut.
 */
export function PrivateRecords({ count, dates, name, asking, onOpen, openDisabled = false, openLabel = words.open, headingRef }: {
  count: number;
  /** The days they were recorded, in words. */
  dates: string;
  /** The patient's name, for the warning. */
  name: string;
  /** Open: why so far, what stops it, and whether it is held as sent. Null while shut. */
  asking: {
    pick: ReasonPick<GlassReason>;
    problem: ReasonProblem | null;
    held: boolean;
    onChange: (pick: ReasonPick<GlassReason>) => void;
  } | null;
  onOpen: () => void;
  openDisabled?: boolean;
  /** What the button says: Open them, unless they are open to the reader already and only to be read again. */
  openLabel?: string;
  headingRef?: React.Ref<HTMLHeadingElement>;
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border-strong px-4 py-3">
        <div className="flex flex-col">
          <h2 id={headingId} ref={headingRef} tabIndex={-1} className="font-semibold">{words.count(count)}</h2>
          <p className="text-secondary-foreground">{words.when(dates)}</p>
        </div>
        {!asking && <Button variant="quiet" disabled={openDisabled} onClick={onOpen}>{openLabel}</Button>}
      </div>
      {asking && (
        <>
          <Alert variant="caution" role="note">
            <AlertDescription>
              <strong>{words.warn(name)}</strong>
              {" "}
              {words.warnWhy}
            </AlertDescription>
          </Alert>
          <ReasonChoice
            legend={words.why}
            options={glassReasons}
            pick={asking.pick}
            noteLabel={words.note}
            noteHint={words.noteHint}
            noteMax={NOTE_MAX}
            problem={asking.problem && { kind: asking.problem, text: asking.problem === "choose" ? words.choose : words.say }}
            held={asking.held}
            onChange={asking.onChange}
          />
          <details className="border-t border-secondary pt-1">
            <summary className="flex min-h-11 cursor-pointer items-center font-semibold text-link">{words.how}</summary>
            <div className="flex flex-col gap-2 pb-2 text-secondary-foreground">
              <p>{words.howOpen}</p>
              <p>{words.howAccess}</p>
              <p>{words.howWhich}</p>
            </div>
          </details>
        </>
      )}
    </section>
  );
}

/** The foot while opening is asked: open them, or leave them shut; held as sent while no answer has come. */
export function GlassFoot({ sending, noAnswer, sent, refused, onPress, onKeep, mainRef }: {
  sending: boolean;
  noAnswer: boolean;
  /** Sent, and no answer yet: only Try again goes on. */
  sent: boolean;
  refused: unknown;
  onPress: () => void;
  onKeep: () => void;
  mainRef: React.Ref<HTMLButtonElement>;
}) {
  return (
    <>
      {noAnswer && (
        <Alert variant="problem">
          <AlertTitle>{en.writes.noAnswerTitle}</AlertTitle>
          <AlertDescription>{en.writes.noAnswer}</AlertDescription>
        </Alert>
      )}
      {refused !== null && (
        <Alert variant="problem">
          <AlertTitle>{words.notOpened}</AlertTitle>
          <AlertDescription>{failureText(refused)}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap gap-3">
        <Button ref={mainRef} className="flex-[1_1_300px]" disabled={sending} onClick={onPress}>{sending ? words.pressing : sent ? words.tryAgain : words.press}</Button>
        {!sent && <Button variant="second" className="flex-[0_1_260px]" onClick={onKeep}>{words.keep}</Button>}
      </div>
      <p className="text-sm text-muted-foreground">{words.under}</p>
    </>
  );
}
