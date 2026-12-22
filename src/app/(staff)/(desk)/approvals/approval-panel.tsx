"use client";

import { useQueryClient } from "@tanstack/react-query";
import { ChevronLeft } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { Approval, Deciding, Rejection, ShownType } from "@/lib/approvals";

import { Foot, HowItWorks, showFirstProblem, Work } from "@/components/desk-panel";
import { PriceLines } from "@/components/price-lines";
import { ReasonChoice } from "@/components/reason-choice";
import { StockLines } from "@/components/stock-lines";
import { TextField } from "@/components/text-field";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { approvalsKey, unreviewedKey, usePriceRequest, useStockRequest } from "@/hooks/use-approvals";
import { useBusinessDate } from "@/hooks/use-business-date";
import { dueKey } from "@/hooks/use-cashier";
import { priceListKey } from "@/hooks/use-desk";
import { toPayKey } from "@/hooks/use-payments";
import { priceChangesKey } from "@/hooks/use-prices";
import { sentBody, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { storesKey } from "@/hooks/use-stores";
import { adjustmentsKey } from "@/hooks/use-waivers";
import { api } from "@/lib/api/client";
import { failureText, unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, waitingIn } from "@/lib/api/repeat-safe";
import { sentNote, sentWhy, stockWay } from "@/lib/approvals";
import { printedDateThisYear, printedSince } from "@/lib/dates";
import { formatKes } from "@/lib/money";
import { codedReason, type ReasonPick, reasonProblem } from "@/lib/reasons";
import { en } from "@/strings/en";

const words = en.approvals;

const REJECTIONS: readonly Rejection[] = ["not_justified", "wrong_amount_or_item", "talk_first", "other"];

/** Who or what a request is for, as Approvals names it: the patient, the payer's bill it is on, the price list or the store. */
export function requestFor(approval: Approval): string {
  if (approval.type === "price_change")
    return words.priceList(approval.reference ?? "");
  if (approval.type === "stock_adjustment")
    return approval.reference ?? "";
  return approval.patient?.name ?? words.payerBill;
}

/** What kind of request it is: a stock change, by which way it goes. */
export function requestName(approval: Approval): string {
  return approval.type === "stock_adjustment" ? words.stockNames[stockWay(approval)] : words.types[approval.type as ShownType];
}

/** How much a request is worth, or null: a stock change without its sign, which its name says. */
export function requestAmount(approval: Approval): string | null {
  if (approval.amountCents === null)
    return null;
  return formatKes(approval.type === "stock_adjustment" ? Math.abs(approval.amountCents) : approval.amountCents);
}

/** What a decision came to, whatever the type's own answer. */
type Decided = "approved" | "rejected" | "reviewed";

/** Sends a decision on a request to its own route, and gives what it came to. */
async function sendDecision(type: ShownType, id: string, body: Deciding, key: string, signal: AbortSignal): Promise<Decided> {
  const request = { params: { path: { id } }, headers: { [IDEMPOTENCY_HEADER]: key }, signal };
  if (body.decision === "review") {
    await unwrap(api.POST("/break-glass/{id}/review", { ...request, body: body.note ? { note: body.note } : {} }));
    return "reviewed";
  }
  if (type === "break_glass")
    throw new Error("A private record opened is reviewed, not approved or rejected.");
  const approve = body.decision === "approve";
  const why = body.decision === "reject" ? body.why : undefined;
  switch (type) {
    case "waiver":
    case "credit_note":
    case "write_off":
      await unwrap(approve ? api.POST("/adjustments/{id}/approve", request) : api.POST("/adjustments/{id}/reject", { ...request, body: why! }));
      break;
    case "adjustment_reversal":
      await unwrap(approve ? api.POST("/adjustment-reversals/{id}/approve", request) : api.POST("/adjustment-reversals/{id}/reject", { ...request, body: why! }));
      break;
    case "refund":
      await unwrap(approve ? api.POST("/refunds/{id}/approve", request) : api.POST("/refunds/{id}/reject", { ...request, body: why! }));
      break;
    case "payment_reversal":
      await unwrap(approve ? api.POST("/payment-reversals/{id}/approve", request) : api.POST("/payment-reversals/{id}/reject", { ...request, body: why! }));
      break;
    case "price_change":
      await unwrap(approve ? api.POST("/price-changes/{id}/approve", request) : api.POST("/price-changes/{id}/reject", { ...request, body: why! }));
      break;
    case "stock_adjustment":
      await unwrap(approve ? api.POST("/stock-adjustments/{id}/approve", request) : api.POST("/stock-adjustments/{id}/reject", { ...request, body: why! }));
      break;
  }
  return approve ? "approved" : "rejected";
}

/**
 * One request: what it is, for whom, how much, on what, who asked and why,
 * and the decision. Deciding is repeat-safe: with no answer, the decision is
 * held and the only way on is Try again. A rejection says why, in one press;
 * a private record opened is reviewed, with a note if wanted. New prices
 * and stock are approved once what they change has been read. The API
 * refuses a request decided by whoever asked, or a payment's reversal by
 * whoever took it (rule 24), in its own words. A request decided already
 * shows who decided it, when, and why a rejection.
 */
export function ApprovalPanel({ id, approval, listsRead, readProblem, locked, person, why: drafted, setWhy, note: typed, setNote, next, more, onChoose }: {
  id: string;
  /** The request as the lists last said, null while they are read or once it has left them. */
  approval: Approval | null;
  listsRead: boolean;
  /** The lists' read failed: said here too, as on a phone the lists are hidden while a request is chosen. */
  readProblem: React.ReactNode;
  /** A private record opened that is a staff member's or a known person's whole record. */
  locked: boolean;
  /** For a private record opened: how many this person opened that wait for a review. */
  person: { unreviewed: number; locked: number } | undefined;
  /** Why it is rejected, as chosen so far: kept by the screen; undefined until chosen. */
  why: ReasonPick<Rejection> | undefined;
  setWhy: (why: ReasonPick<Rejection>) => void;
  /** A review's note, as typed so far: kept by the screen; undefined until typed. */
  note: string | undefined;
  setNote: (note: string) => void;
  /** The next request waiting, to go on to once this one is decided. */
  next: Approval | null;
  /** How many others wait, for the way back to the list on a phone. */
  more: number;
  onChoose: (id: string | null) => void;
}) {
  const queryClient = useQueryClient();
  const today = useBusinessDate();
  // The request last seen: it still shows while this screen's decision is sent, awaited or shown, as the lists are read again.
  const [known, setKnown] = useState(approval);
  if (approval && approval !== known)
    setKnown(approval);
  const main = useRef<HTMLButtonElement>(null);
  const work = useRef<HTMLDivElement>(null);
  const action = `decide-request:${id}`;
  // Until one is chosen or typed here, a decision as sent, shown again while it waits or after it was refused, to put right.
  const [sent] = useState(() => sentBody<Deciding>(action));
  const why = drafted ?? sentWhy(sent);
  const note = typed ?? sentNote(sent);
  // Kept at the screen as chosen, so what is recovered as sent outlives a turn to another request.
  useEffect(() => {
    if (drafted === undefined && sent?.decision === "reject")
      setWhy(sentWhy(sent));
    if (typed === undefined && sent?.decision === "review")
      setNote(sentNote(sent));
  }, [drafted, typed, sent, setWhy, setNote]);
  const [problem, setProblem] = useState<ReturnType<typeof reasonProblem>>(null);
  // Counts the presses that found something to put right, to bring it into view each time.
  const [pointed, setPointed] = useState(0);
  const shownType = (approval ?? known)?.type as ShownType | undefined;

  const stock = useStockRequest(shownType === "stock_adjustment" ? id : null);
  const prices = usePriceRequest(shownType === "price_change" ? id : null);

  const decide = useRepeatSafe<Deciding, Decided>(action, async ({ key, body }, signal) => {
    try {
      return await sendDecision(shownType!, id, body, key, signal);
    }
    finally {
      // Decided, or refused because it was withdrawn or decided meanwhile: the lists say which once read again.
      void queryClient.invalidateQueries({ queryKey: approvalsKey });
      // An approved waiver, credit note, write-off or reversal changes what is due at the cashier; a refund, what is to pay out.
      void queryClient.invalidateQueries({ queryKey: dueKey });
      void queryClient.invalidateQueries({ queryKey: adjustmentsKey });
      void queryClient.invalidateQueries({ queryKey: toPayKey });
      void queryClient.invalidateQueries({ queryKey: unreviewedKey });
      // Approved stock changes the shelf, and approved prices the price list.
      if (shownType === "stock_adjustment")
        void queryClient.invalidateQueries({ queryKey: storesKey });
      if (shownType === "price_change") {
        void queryClient.invalidateQueries({ queryKey: priceListKey });
        void queryClient.invalidateQueries({ queryKey: priceChangesKey });
      }
    }
  });
  const { state } = decide;
  const waiting = waitingIn(state);
  // Gone from both lists with nothing of this screen's to show, as when it was withdrawn: no longer to decide.
  const shown = approval ?? (state.kind === "ready" || state.kind === "refused" ? null : known);

  useEffect(() => {
    if (pointed > 0)
      showFirstProblem(work.current);
  }, [pointed]);

  // The button that pressed may be gone once an answer comes: the main one takes the keyboard's place.
  useEffect(() => {
    if (state.kind === "done" || state.kind === "no_answer")
      main.current?.focus();
  }, [state.kind]);

  const back = (
    <Button variant="link" className="self-start md:hidden" onClick={() => onChoose(null)}>
      <ChevronLeft aria-hidden="true" />
      {words.backToList(more)}
    </Button>
  );

  if (!shown) {
    return (
      <section aria-label={words.theRequest} className="flex min-w-0 flex-1 flex-col gap-2 rounded-xl border border-border bg-card p-4 md:items-center md:justify-center md:p-6 md:text-center">
        {back}
        {listsRead
          ? (
              <>
                <h1 className="text-title font-bold">{words.notFound}</h1>
                <p className="max-w-[420px] text-secondary-foreground">{words.notFoundHelp}</p>
              </>
            )
          : readProblem || <h1 role="status" className="text-title font-bold">{words.checking}</h1>}
      </section>
    );
  }

  const type = shown.type as ShownType;
  const isReview = type === "break_glass";
  const typeName = isReview && locked ? words.lockedOpened : requestName(shown);
  // What a request for new prices or a stock change asks, read apart: nobody approves what they cannot see.
  const changes = type === "stock_adjustment" ? stock : type === "price_change" ? prices : null;
  const unread = changes !== null && !changes.data;
  const asker = shown.requestedByName ?? "";
  const result = state.kind === "done" ? state.result : null;
  const pending = shown.status === "pending" && !result;
  // While a decision waits for its answer, what was sent shows as it was sent.
  const shownWhy = waiting?.body.decision === "reject" ? sentWhy(waiting.body) : why;
  const shownNote = waiting?.body.decision === "review" ? sentNote(waiting.body) : note;
  const held = state.kind === "sending" || waiting !== null;
  const after = words.after[type];

  function reject() {
    const found = reasonProblem(why, "other");
    setProblem(found);
    if (found || why.code === null) {
      setPointed(count => count + 1);
      return;
    }
    void decide.press({ decision: "reject", why: codedReason({ ...why, code: why.code }) });
  }

  function approve() {
    if (waiting) {
      void decide.press(waiting.body);
      return;
    }
    const trimmed = note.trim();
    void decide.press(isReview ? { decision: "review", ...(trimmed ? { note: trimmed } : {}) } : { decision: "approve" });
  }

  const onWhat = type === "refund" || type === "payment_reversal" ? words.onThePayment : type === "adjustment_reversal" ? words.onWhat : words.onTheBill;
  const decidedAt = shown.decidedAt ? printedSince(new Date(shown.decidedAt), today) : "";

  return (
    <section aria-label={words.theRequest} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-col gap-1 border-b border-secondary px-4 py-3 md:px-6 md:py-3.5">
        {back}
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h1 className="text-name font-bold">{(type === "stock_adjustment" ? words.stockTitle : words.titleOf)(typeName, requestAmount(shown))}</h1>
          <span className="text-lg text-secondary-foreground">{[requestFor(shown), shown.patient?.opNumber].filter(Boolean).join(" · ")}</span>
        </div>
      </div>
      <Work workRef={work}>
        {/* On a phone the list, and the failed read it tells, are hidden while a request is open: said here too. */}
        {readProblem && <div className="flex flex-col md:hidden">{readProblem}</div>}
        {result && (
          <Alert variant="done">
            <AlertTitle>{result === "reviewed" ? words.reviewedDone : result === "rejected" ? words.rejectedDone(typeName) : words.approvedDone(typeName)}</AlertTitle>
            <AlertDescription>{result === "rejected" ? words.rejectedHelp(asker) : words.doneHelp[type]}</AlertDescription>
          </Alert>
        )}
        {isReview && locked && (
          <Alert variant="caution">
            <AlertTitle>{words.locked}</AlertTitle>
            <AlertDescription>{words.lockedHelp}</AlertDescription>
          </Alert>
        )}
        <dl className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2">
          <Fact label={isReview ? words.openedBy : words.askedBy}>{words.askedAt(asker, printedSince(new Date(shown.requestedAt), today))}</Fact>
          <Fact label={words.why}>{shown.reason}</Fact>
          {shown.reference && changes === null && <Fact label={onWhat}>{shown.reference}</Fact>}
          {prices.data && <Fact label={words.prices.from}>{printedDateThisYear(prices.data.effectiveFrom, today)}</Fact>}
          {stock.data?.witnessName && <Fact label={en.writeOffs.witnessLabel}>{stock.data.witnessName}</Fact>}
          {isReview && person && <Fact label={words.byPerson}>{words.byPersonLine(person.unreviewed, person.locked)}</Fact>}
          {!pending && shown.status !== "pending" && (
            <Fact label={words.decision}>
              {`${shown.status === "rejected" ? words.rejected : shown.status === "reviewed" ? words.reviewed : words.approved} ${shown.standingIn ? words.decidedByStandingIn(shown.decidedByName ?? "", decidedAt) : words.decidedBy(shown.decidedByName ?? "", decidedAt)}`}
            </Fact>
          )}
          {shown.status === "rejected" && shown.rejectionReason && (
            <Fact label={words.rejectedWhy}>{[words.rejections[shown.rejectionReason], shown.rejectionNote].filter(Boolean).join(": ")}</Fact>
          )}
        </dl>
        {pending && prices.data && prices.data.effectiveFrom < today && (
          <Alert variant="caution">
            <AlertTitle>{words.prices.dayPassed}</AlertTitle>
            <AlertDescription>{words.prices.dayPassedHelp}</AlertDescription>
          </Alert>
        )}
        {stock.data && <StockLines lines={stock.data.lines} />}
        {prices.data && <PriceLines lines={prices.data.lines} waits={pending} />}
        {unread && (changes.isError
          ? (
              <Alert variant="problem">
                <AlertDescription>{[words.changesFailed(failureText(changes.error)), pending ? words.approveOnceRead : ""].filter(Boolean).join(" ")}</AlertDescription>
                <Button variant="link" className="self-start" onClick={() => void changes.refetch()}>{en.errors.tryAgain}</Button>
              </Alert>
            )
          : <p role="status" className="text-muted-foreground">{words.changesReading}</p>)}
        {(pending || waiting) && (isReview
          ? (
              <TextField
                label={words.reviewNote}
                hint={words.reviewNoteHint}
                value={shownNote}
                maxLength={500}
                disabled={held}
                onChange={event => setNote(event.target.value)}
              />
            )
          : (
              <ReasonChoice
                legend={words.rejectWhy}
                options={REJECTIONS.map(value => ({ value, label: words.rejections[value] }))}
                pick={shownWhy}
                noteLabel={words.rejectNote}
                noteHint={words.rejectNoteHint(asker)}
                noteMax={200}
                problem={problem && { kind: problem, text: problem === "choose" ? words.rejectChoose : words.rejectSay }}
                held={held}
                onChange={(pick) => {
                  setWhy(pick);
                  setProblem(null);
                }}
              />
            ))}
        <HowItWorks lines={words.how} />
      </Work>
      <Foot>
        {state.kind === "no_answer" && (
          <Alert variant="problem">
            <AlertTitle>{en.writes.noAnswerTitle}</AlertTitle>
            <AlertDescription>{en.writes.noAnswer}</AlertDescription>
          </Alert>
        )}
        {state.kind === "refused" && (
          <Alert variant="problem">
            <AlertTitle>{en.writes.notDone}</AlertTitle>
            <AlertDescription>{failureText(state.error)}</AlertDescription>
          </Alert>
        )}
        {pending || waiting
          ? (
              <>
                <div className="flex flex-wrap gap-3">
                  <Button ref={main} disabled={state.kind === "sending" || (unread && !waiting)} onClick={approve} className="flex-[999_1_280px]">
                    {state.kind === "sending" ? words.deciding : state.kind === "no_answer" ? words.tryAgain : isReview ? words.review : words.approve[type as Exclude<ShownType, "break_glass">]}
                  </Button>
                  {/* While the decision waits for its answer, the only way on is Try again. */}
                  {!waiting && !isReview && (
                    <Button variant="second" onClick={reject} className="flex-[1_1_220px]">
                      {words.reject}
                    </Button>
                  )}
                </div>
                <p className="text-sm text-muted-foreground">{`${after} ${type === "stock_adjustment" ? words.notYoursStock : words.notYours}`}</p>
              </>
            )
          : next && <Button ref={main} onClick={() => onChoose(next.id)}>{words.next(requestFor(next))}</Button>}
      </Foot>
    </section>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="font-semibold">{children}</dd>
    </div>
  );
}
