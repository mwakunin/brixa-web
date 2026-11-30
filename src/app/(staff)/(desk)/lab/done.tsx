"use client";

import type { LabDone } from "@/lib/lab-press";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { en } from "@/strings/en";

const words = en.lab;

/**
 * What the lab last did for the patient in the panel. It stays in the
 * panel until another is chosen: a message gone after a few seconds is
 * missed. Results that went out at another time, or for another reason, are
 * a message of their own.
 */
export function DoneMessages({ did }: { did: LabDone[] }) {
  return did.map((done, index) => {
    const tests = done.kind === "collected" ? "" : done.tests.join(", ");
    return (
      <Alert key={index} variant="done">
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
  });
}

/** The slip, as the last release or verification answered with it. */
export function slipAnswered(did: LabDone[]): string | null {
  const last = did.findLast(done => done.kind === "released" || done.kind === "verified");
  return last?.kind === "released" || last?.kind === "verified" ? last.report?.documentId ?? null : null;
}
