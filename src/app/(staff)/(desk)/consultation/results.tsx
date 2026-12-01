"use client";

import type { Order, Result } from "@/lib/consultation";

import { ResultValues, ToldLine } from "@/components/lab-result";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { apiNow } from "@/lib/api/clock";
import { resultBy, resultsShown } from "@/lib/consultation";
import { businessDate } from "@/lib/dates";
import { en } from "@/strings/en";

const words = en.consultation.results;

/** Reading the results again, when the doctor asked to. */
export type Checking = { kind: "idle" } | { kind: "checking" } | { kind: "checked"; at: string } | { kind: "failed"; why: string };

/** One result: its values, who entered and verified it, whether it was corrected, and who was told of a critical value. */
export function ResultCard({ result }: { result: Result }) {
  return (
    <li className="flex flex-col gap-2 rounded-lg border border-border px-3.5 py-3">
      <span className="font-semibold">{result.name}</span>
      <ResultValues result={result} />
      <p className="text-sm text-secondary-foreground">{resultBy(result, businessDate(apiNow()))}</p>
      {result.correctionReason && <p className="text-sm font-semibold">{words.corrected(result.correctionReason)}</p>}
      {result.told && <ToldLine told={result.told} />}
    </li>
  );
}

/**
 * The visit's lab results, for the doctor to read: critical first. Those
 * still to come are named, and the doctor can ask whether any has come since
 * the patient was called in: each reading is audited, so it is not read on
 * its own.
 */
export function Results({ results, waiting, checking, held, onCheck }: { results: Result[]; waiting: Order["items"]; checking: Checking; held: boolean; onCheck: () => void }) {
  return (
    <section aria-label={words.title} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h2 className="text-lg font-semibold">{words.title}</h2>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span role="status" className="text-sm text-muted-foreground">{checking.kind === "checking" ? words.checking : checking.kind === "checked" ? words.checked(checking.at) : ""}</span>
          <Button variant="quiet" disabled={held || checking.kind === "checking"} onClick={onCheck}>{words.check}</Button>
        </span>
      </div>
      {checking.kind === "failed" && (
        <Alert variant="problem">
          <AlertDescription>{words.checkFailed(checking.why)}</AlertDescription>
        </Alert>
      )}
      {results.length > 0 && <ul className="flex flex-col gap-2">{resultsShown(results).map(result => <ResultCard key={result.id} result={result} />)}</ul>}
      {waiting.length > 0 && <p className="text-secondary-foreground">{words.toCome(waiting.map(item => item.name).join(", "))}</p>}
    </section>
  );
}
