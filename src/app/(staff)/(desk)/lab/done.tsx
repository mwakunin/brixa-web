"use client";

import type { Acted, LabResult } from "@/lib/lab";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { en } from "@/strings/en";

const words = en.lab;

type Report = Acted["report"];

/**
 * What the lab last did for the patient in the panel. It stays in the
 * panel until another is chosen: a message gone after a few seconds is missed.
 */
export type LabDone
  = | { kind: "collected"; number: string }
    | { kind: "released"; tests: string[]; at: string; reason: string; report: Report; results: Acted[] }
    | { kind: "saved"; tests: string[]; at: string; results: LabResult[] }
    | { kind: "verified"; tests: string[]; at: string; report: Report; results: Acted[] };

export function DoneMessage({ done }: { done: LabDone }) {
  const tests = done.kind === "collected" ? "" : done.tests.join(", ");
  return (
    <Alert variant="done">
      {done.kind === "collected" && <AlertTitle>{words.collected(done.number)}</AlertTitle>}
      {done.kind === "released" && (
        <>
          <AlertTitle>{words.released(tests)}</AlertTitle>
          <AlertDescription>{words.releasedAt(done.at, done.reason)}</AlertDescription>
        </>
      )}
      {done.kind === "saved" && (
        <>
          <AlertTitle>{words.saved(tests)}</AlertTitle>
          <AlertDescription>{words.savedAt(done.at)}</AlertDescription>
        </>
      )}
      {done.kind === "verified" && (
        <>
          <AlertTitle>{words.verified(tests)}</AlertTitle>
          <AlertDescription>{words.verifiedAt(done.at)}</AlertDescription>
        </>
      )}
    </Alert>
  );
}
