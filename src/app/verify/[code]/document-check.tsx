"use client";

import { useQuery } from "@tanstack/react-query";

import type { paths } from "@/lib/api/schema";

import { formCard, primaryAction } from "@/components/form-card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { api } from "@/lib/api/client";
import { ApiError, failureText, unwrap } from "@/lib/api/refusal";
import { businessDate, printedDate } from "@/lib/dates";
import { en } from "@/strings/en";

type VerifiedDocument = paths["/verify/{code}"]["get"]["responses"][200]["content"]["application/json"];

/** No document carries the code, or it is not shaped like one: to whoever holds the paper, the same answer. */
const isUnknownCode = (error: unknown) =>
  error instanceof ApiError && (error.refusal.kind === "not_found" || error.refusal.kind === "invalid");

/**
 * Asks the API whether a document was issued, and says so in words. A check
 * that did not go through is kept apart from a document that was not found:
 * only the second says anything about the paper. Nor does an earlier answer
 * stand in for a check that failed or still waits for a connection: the
 * document may have been withdrawn since.
 */
export function DocumentCheck({ code }: { code: string }) {
  const check = useQuery({
    queryKey: ["verify", code],
    queryFn: ({ signal }) => unwrap(api.GET("/verify/{code}", { params: { path: { code } }, signal })),
    // Asked again each time the page is opened, however lately it was checked.
    staleTime: 0,
    // The hospital's audit trail records each check: coming back to the tab is not another one.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  return (
    <div className={formCard}>
      <h1 className="text-title font-semibold">{en.verify.title}</h1>
      {check.isFetching
        ? <p role="status" className="text-muted-foreground">{en.verify.checking}</p>
        : check.isPaused
          ? <p role="status">{en.verify.offline}</p>
          : check.isSuccess
            ? <Found document={check.data} />
            : isUnknownCode(check.error)
              ? (
                  <Alert variant="problem">
                    <AlertTitle>{en.verify.notFound}</AlertTitle>
                    <AlertDescription>{en.verify.notFoundHelp}</AlertDescription>
                  </Alert>
                )
              : (
                <>
                  <p role="alert">{`${en.verify.notChecked} ${failureText(check.error)}`}</p>
                  <button type="button" onClick={() => check.refetch()} className={primaryAction}>{en.errors.tryAgain}</button>
                </>
              )}
    </div>
  );
}

function Found({ document }: { document: VerifiedDocument }) {
  const withdrawn = document.status === "withdrawn";
  const details = [
    [en.verify.document, document.title],
    [en.verify.number, document.number],
    [en.verify.issuedOn, printedDate(businessDate(new Date(document.issuedAt)))],
    [en.verify.issuedBy, document.issuer.name],
    [en.verify.kmhfrCode, document.issuer.kmhfrCode],
  ];
  return (
    <>
      <Alert variant={withdrawn ? "problem" : "done"}>
        <AlertTitle>{withdrawn ? en.verify.withdrawn : en.verify.genuine}</AlertTitle>
        <AlertDescription>{withdrawn ? en.verify.withdrawnHelp : en.verify.genuineHelp}</AlertDescription>
      </Alert>
      <dl className="flex flex-col gap-3">
        {details.map(([label, value]) => (
          <div key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-semibold break-words">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-muted-foreground">{en.verify.notShown}</p>
    </>
  );
}
