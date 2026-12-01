"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";

import type { Dispense, Drafts, Ended, Medicine, MedicineDraft, MedicineProblems, PrepareBody, Prescription, Waiting } from "@/lib/pharmacy";
import type { NotSuppliedSent, PrepareSent } from "@/lib/pharmacy-press";

import { Foot, HowItWorks, PatientHead, Shell, showFirstProblem, Work } from "@/components/desk-panel";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useDebounced } from "@/hooks/use-debounced";
import { forgetPrescription, usePrescription, useQuote } from "@/hooks/use-pharmacy";
import { useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { apiNow } from "@/lib/api/clock";
import { ApiError, failureText, unwrap, unwrapDone } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, waitingIn } from "@/lib/api/repeat-safe";
import { businessDate } from "@/lib/dates";
import { formatKes } from "@/lib/money";
import { emptyMedicine, notSuppliedBody, pharmacyRefusal, refusedAt, severalToGive, shownEarly, stillToGive, whenWords } from "@/lib/pharmacy";
import { fillWork } from "@/lib/pharmacy-press";
import { en } from "@/strings/en";

import { MedicineSection } from "./medicine";
import { Allergies, AsSent, NoAnswer, Problem } from "./parts";

const words = en.pharmacy;

/** How long the form rests before its price is asked: a quantity being typed is not asked about digit by digit. */
const PRICE_WAIT_MS = 300;

/** The repeat-safe action of preparing a prescription. */
export const prepareAction = (orderId: string) => `prepare:${orderId}`;
/** The repeat-safe action of marking one of a prescription's medicines not supplied: one at a time. */
export const notSuppliedAction = (orderId: string) => `not-supplied:${orderId}`;

/** The prescription a panel opens, as the list named it. */
export type Opened = Pick<Waiting, "orderId" | "number" | "patient">;

/**
 * A prescription opened to prepare it: a section for each medicine, its
 * price, and one dark button that prepares what is chosen (`POST
 * /dispenses`). A medicine that is not supplied is marked so in its section
 * (`POST /order-items/{id}/not-supplied`). What the panel may do at any
 * moment is in `lib/pharmacy-press.ts`.
 */
export function FillPanel({ opened, ended, drafts, setDraft, marked, onShown, onPress, onPressed, onPrepared, onMarked, next, onNext }: {
  opened: Opened;
  /** What was dealt with from here, which a read may not have yet. */
  ended: Ended;
  drafts: Drafts;
  setDraft: (orderItemId: string, change: Partial<MedicineDraft>) => void;
  /** The medicines marked not supplied from here, latest last. */
  marked: string[];
  /** The panel is on the screen, and watches its work. */
  onShown: () => void;
  onPress: () => void;
  onPressed: (outcome: "done" | "refused" | "no_answer") => void;
  onPrepared: (dispense: Dispense) => void;
  onMarked: (medicine: string, orderItemId: string) => void;
  /** The prescription to prepare next, once nothing is left of this one. */
  next: Waiting | null;
  onNext: (next: Waiting) => void;
}) {
  const { orderId } = opened;
  const queryClient = useQueryClient();
  const main = useRef<HTMLButtonElement>(null);
  const head = useRef<HTMLHeadingElement>(null);
  const work = useRef<HTMLDivElement>(null);
  const read = usePrescription(orderId);
  const notFound = read.error instanceof ApiError && read.error.refusal.kind === "not_found";
  const prescription = notFound || !read.data ? null : stillToGive(read.data, ended);
  const gone = notFound || prescription?.medicines.length === 0;

  const prepare = useRepeatSafe<PrepareSent, Dispense>(prepareAction(orderId), async ({ key, body }, signal) =>
    unwrap(api.POST("/dispenses", { body: body.body, headers: { [IDEMPOTENCY_HEADER]: key }, signal })));
  const notSupplied = useRepeatSafe<NotSuppliedSent, null>(notSuppliedAction(orderId), async ({ key, body }, signal) =>
    unwrapDone(api.POST("/order-items/{id}/not-supplied", { params: { path: { id: body.orderItemId } }, body: body.body, headers: { [IDEMPOTENCY_HEADER]: key }, signal })));
  const waiting = { prepare: waitingIn(prepare.state)?.body ?? null, notSupplied: waitingIn(notSupplied.state)?.body ?? null };
  const sending = prepare.state.kind === "sending" || notSupplied.state.kind === "sending";
  const noAnswer = prepare.state.kind === "no_answer" || notSupplied.state.kind === "no_answer";
  // Sent before this panel was shown, or sent again: shown as it was sent. Sent for the first time, the form stays as it is.
  const [again, setAgain] = useState(noAnswer || sending);

  const form = fillWork({ prescription, drafts, waiting, price: { body: null, asking: true, quote: undefined, error: null } });
  // From a press until what comes of it is on the screen: the price of what was just prepared or marked is not asked again.
  const [pressing, setPressing] = useState(false);
  // As text: the body is made anew at each render, and would never come to rest.
  const wanted = JSON.stringify(form.body);
  const settledText = useDebounced(wanted, PRICE_WAIT_MS);
  const settled = useMemo(() => JSON.parse(settledText) as PrepareBody | null, [settledText]);
  const price = useQuote(settled, read.dataUpdatedAt, form.sent === null && !pressing && !read.isFetching && settledText === wanted);
  const now = fillWork({
    prescription,
    drafts,
    waiting,
    price: { body: settled, asking: price.isFetching || read.isFetching, quote: price.data, error: price.error },
  });
  const asSent = now.sent !== null && (noAnswer || again) ? now.sent : null;

  // What a press was refused stays until something on the form is changed, or that button is pressed again: the form may
  // have moved by itself since. Pressing the other button does not bring it back.
  const [changed, setChanged] = useState({ prepare: false, mark: false });
  const [pointed, setPointed] = useState(0);
  const [markProblems, setMarkProblems] = useState<Record<string, { reason?: string; note?: string }>>({});

  // The button that opened the panel is gone: the keyboard goes to whom it shows, or to what must be tried again.
  const shown = useEffectEvent(onShown);
  useEffect(() => {
    head.current?.focus();
    shown();
  }, []);
  useEffect(() => {
    if (noAnswer)
      main.current?.focus();
  }, [noAnswer]);

  useEffect(() => {
    if (pointed > 0)
      showFirstProblem(work.current);
  }, [pointed]);

  function change(orderItemId: string, draft: Partial<MedicineDraft>) {
    setChanged({ prepare: true, mark: true });
    setMarkProblems(known => ({ ...known, [orderItemId]: {} }));
    setDraft(orderItemId, draft);
  }

  // A press may be answered after the pharmacy turned to another patient: nobody is looking, so nothing is read.
  const looking = useRef(true);
  useEffect(() => {
    looking.current = true;
    return () => {
      looking.current = false;
    };
  }, []);

  /** Once a press was refused, or marked a medicine: the prescription as it is now, with what was typed kept. */
  function readAgain() {
    if (looking.current)
      void read.refetch();
    else
      forgetPrescription(queryClient, orderId, false);
  }

  async function pressPrepare(sent: PrepareSent) {
    onPress();
    setChanged(known => ({ ...known, prepare: false }));
    setPointed(0);
    setAgain(waiting.prepare !== null);
    setPressing(true);
    const answer = await prepare.press(sent);
    // Pressed twice before the first was shown: it is the first one's.
    if (answer.kind === "sending" || answer.kind === "ready")
      return;
    if (answer.kind === "done") {
      forgetPrescription(queryClient, orderId, looking.current);
      onPrepared(answer.result);
    }
    else {
      if (answer.kind === "refused")
        readAgain();
      setPressing(false);
    }
    onPressed(answer.kind);
  }

  async function pressNotSupplied(sent: NotSuppliedSent) {
    onPress();
    setChanged(known => ({ ...known, mark: false }));
    setAgain(waiting.notSupplied !== null);
    setPressing(true);
    const answer = await notSupplied.press(sent);
    if (answer.kind === "sending" || answer.kind === "ready")
      return;
    if (answer.kind === "done") {
      onMarked(sent.medicine, sent.orderItemId);
      head.current?.focus();
    }
    if (answer.kind === "done" || answer.kind === "refused")
      readAgain();
    setPressing(false);
    onPressed(answer.kind);
  }

  function mark(medicine: Medicine) {
    const body = notSuppliedBody(drafts[medicine.orderItemId]?.notSupplied ?? { reason: null, note: "" });
    if (body.ok)
      void pressNotSupplied({ orderItemId: medicine.orderItemId, medicine: medicine.description, body: body.body });
    else
      setMarkProblems(known => ({ ...known, [medicine.orderItemId]: body.problems }));
  }

  function press() {
    if (waiting.prepare)
      void pressPrepare(waiting.prepare);
    else if (waiting.notSupplied)
      void pressNotSupplied(waiting.notSupplied);
    else if (now.button === "prepare" && now.body)
      void pressPrepare({ body: now.body, said: now.of.said });
    else if (now.button === "problems")
      setPointed(known => known + 1);
  }

  const problemsOf = (medicine: Medicine): MedicineProblems => {
    const problems = now.of.problems[medicine.orderItemId];
    return pointed > 0 ? problems ?? {} : shownEarly(problems, drafts[medicine.orderItemId] ?? emptyMedicine);
  };
  const named = (orderItemId: string | null | undefined) => prescription?.medicines.find(medicine => medicine.orderItemId === orderItemId)?.description ?? null;
  const several = prescription !== null && severalToGive(prescription);
  const { said } = now.of;
  const prepareRefused = !changed.prepare && prepare.state.kind === "refused" ? prepareRefusal(prepare.state.error, prepare.state.action.body) : null;
  const markRefused = !changed.mark && notSupplied.state.kind === "refused" ? notSupplied.state : null;
  // What the price is refused is said as well, unless it is what the press was refused: one never hides the other.
  const priceRefused = !asSent && now.priceRefused && !(prepareRefused && prepareRefused.orderItemId === now.priceRefused.orderItemId && prepareRefused.text === now.priceRefused.text) ? now.priceRefused : null;
  const nothingChosen = now.button === "problems" && Object.keys(now.of.problems).length === 0;

  return (
    <Shell>
      <PatientHead patient={opened.patient} headingRef={head} more={prescription?.weight ? words.weight(prescription.weight.value, prescription.weight.unit) : null}>
        <PrescriptionLine opened={opened} prescription={prescription} />
      </PatientHead>
      <Work workRef={work}>
        {marked.length > 0 && <Alert variant="done"><AlertTitle>{words.markedNotSupplied(marked.join(", "))}</AlertTitle></Alert>}
        {asSent
          ? asSent.kind === "prepare"
            ? <AsSent title={words.sentToPrepare} lines={asSent.said.map(line => words.sentLine(line.quantity, line.product))} />
            : <AsSent title={words.sentNotSupplied} lines={[[asSent.medicine, asSent.reason].join(" · ")]} />
          : (
              <>
                {gone && (
                  <div className="flex flex-col gap-1">
                    <h2 className="text-lg font-semibold">{words.nothingLeft}</h2>
                    <p className="text-secondary-foreground">{words.nothingLeftHelp}</p>
                  </div>
                )}
                {!gone && !prescription && read.isPending && <p role="status" className="text-muted-foreground">{words.opening}</p>}
                {prescription && (
                  <div className="flex flex-col gap-[22px]">
                    {prescription.medicines.map(medicine => (
                      <MedicineSection
                        key={medicine.orderItemId}
                        medicine={medicine}
                        draft={drafts[medicine.orderItemId] ?? emptyMedicine}
                        several={several}
                        problems={problemsOf(medicine)}
                        price={now.priced?.lines.find(line => line.orderItemId === medicine.orderItemId) ?? null}
                        pricing={now.button === "wait_for_price" && now.of.lines.some(line => line.orderItemId === medicine.orderItemId)}
                        held={now.held}
                        onChange={draft => change(medicine.orderItemId, draft)}
                        notSuppliedProblems={markProblems[medicine.orderItemId] ?? {}}
                        marking={notSupplied.state.kind === "sending" && waiting.notSupplied?.orderItemId === medicine.orderItemId}
                        onMark={() => mark(medicine)}
                      />
                    ))}
                  </div>
                )}
                {prescription && !gone && <HowItWorks lines={[words.howPrepare, words.howPay, words.howCancel, words.howAnother]} />}
              </>
            )}
      </Work>
      <FootOf show={noAnswer || now.button !== "none" || (!notFound && read.error !== null) || prepareRefused !== null || markRefused !== null || (gone && next !== null)}>
        {noAnswer && <NoAnswer />}
        {!notFound && read.error !== null && !asSent && (
          <Problem>
            <p>{prescription ? words.readAgainFailed(failureText(read.error)) : words.openFailed(failureText(read.error))}</p>
            <Button variant="link" className="self-start" onClick={() => void read.refetch()}>{en.errors.tryAgain}</Button>
          </Problem>
        )}
        {prepareRefused && <Problem title={prepareRefused.medicine ? words.medicineNotPrepared(prepareRefused.medicine) : words.notPrepared(opened.patient.name)}>{prepareRefused.text}</Problem>}
        {markRefused && <Problem title={words.notMarked(markRefused.action.body.medicine)}>{pharmacyRefusal(markRefused.error)}</Problem>}
        {priceRefused && <Problem title={named(priceRefused.orderItemId) ? words.notPossible(named(priceRefused.orderItemId)!) : words.cannotPrepare}>{priceRefused.text}</Problem>}
        {!asSent && now.priceFailed !== null && (
          <Problem>
            <p>{words.quoteFailed(failureText(now.priceFailed))}</p>
            <Button variant="link" className="self-start" onClick={() => void price.refetch()}>{en.errors.tryAgain}</Button>
          </Problem>
        )}
        {pointed > 0 && nothingChosen && <Problem>{words.problems.nothing}</Problem>}
        {!asSent && now.priced && now.priced.lines.length > 1 && (
          <p className="flex flex-wrap items-baseline gap-x-3">
            <span className="font-semibold">{words.totalPrice}</span>
            <span className="text-title font-bold">{formatKes(now.priced.totalCents)}</span>
          </p>
        )}
        {now.button !== "none" && (
          <>
            <Button ref={main} disabled={sending || now.button === "wait_for_price" || now.button === "stopped"} onClick={press}>
              {sending
                ? waiting.prepare ? words.preparing : words.marking
                : now.sent
                  ? now.sent.kind === "prepare" ? words.tryAgainPrepare : words.tryAgainNotSupplied
                  : said.length === 0 ? words.prepareBare : prescription?.medicines.length === 1 ? words.prepareOne(said[0].quantity) : words.prepareMany(said.length)}
            </Button>
            {!asSent && <p className="text-sm text-muted-foreground">{words.underPrepare(opened.patient.name)}</p>}
          </>
        )}
        {gone && !now.sent && next && <Button onClick={() => onNext(next)}>{words.openNext(next.patient.name)}</Button>}
      </FootOf>
    </Shell>
  );
}

/** The foot, when there is something to say or press in it. */
function FootOf({ show, children }: { show: boolean; children: React.ReactNode }) {
  return show ? <Foot>{children}</Foot> : null;
}

/** The prescription's number, who wrote it and when, and the patient's allergies. */
function PrescriptionLine({ opened, prescription }: { opened: Opened; prescription: Prescription | null }) {
  const when = prescription && whenWords(prescription.orderedAt, businessDate(apiNow()));
  return (
    <p className="text-secondary-foreground">
      {`${words.prescription} `}
      <strong className="text-foreground">{opened.number}</strong>
      {prescription && when && ` ${prescription.prescribedByName ? words.prescribedBy(prescription.prescribedByName, when) : words.prescribedAt(when)} `}
      {prescription && <Allergies allergies={prescription.allergies} />}
    </p>
  );
}

/** What preparing was refused, and the medicine it is about by what was sent: the prescription may have changed since. */
function prepareRefusal(error: unknown, sent: PrepareSent): { orderItemId: string | null; medicine: string | null; text: string } {
  const about = refusedAt(error, sent.body.lines);
  const line = sent.body.lines.findIndex(line => line.orderItemId === about?.orderItemId);
  return { orderItemId: about?.orderItemId ?? null, medicine: sent.said[line]?.medicine ?? null, text: pharmacyRefusal(error) };
}
