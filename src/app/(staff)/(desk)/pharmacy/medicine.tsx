"use client";

import { useEffect, useId, useRef, useState } from "react";

import type { Medicine, MedicineDraft, MedicineProblems, NotSuppliedDraft, Product } from "@/lib/pharmacy";

import { Pressed, showFirstProblem } from "@/components/desk-panel";
import { TextField } from "@/components/text-field";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { formatKes } from "@/lib/money";
import { batchGone, batchLine, batchOf, canGive, choosing, countedAlike, directions, givable, NOT_SUPPLIED_REASONS, productChosen, productsShown, quantityShown, spansBatches, toGiveLabel, toGiveWords, unitName, unitsOf } from "@/lib/pharmacy";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

const words = en.pharmacy;

/** More products than this scroll on their own, so the rest of the prescription stays near. */
const PRODUCTS_SHOWN = 6;

/**
 * One medicine of the prescription: how it is taken, what it can be given
 * from, how many, from which batch and at what price; or why it is not given
 * here; or that it is not supplied.
 */
export function MedicineSection({ medicine, draft, several, problems, price, pricing, held, onChange, notSuppliedProblems, marking, onMark }: {
  medicine: Medicine;
  draft: MedicineDraft;
  /** Whether other medicines can be prepared with it, so it may be left for later. */
  several: boolean;
  problems: MedicineProblems;
  /** What the API charges for it, once asked. */
  price: { quantity: number; amountCents: number } | null;
  pricing: boolean;
  held: boolean;
  onChange: (change: Partial<MedicineDraft>) => void;
  notSuppliedProblems: { reason?: string; note?: string };
  marking: boolean;
  onMark: () => void;
}) {
  const id = useId();
  const standing = givable(medicine);
  // Opened or closed from here, the keyboard goes with the form: the button that had it is gone.
  const [turned, setTurned] = useState(false);
  const product = standing === "give" ? productChosen(medicine, draft) : null;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3.5 border-t border-secondary pt-[22px] first:border-t-0 first:pt-0">
      <div className="flex flex-col gap-1.5">
        <h2 id={id} className="text-title font-bold">{medicine.description}</h2>
        <p>
          {`${directions(medicine)} `}
          <strong>{toGiveWords(medicine)}</strong>
          {medicine.instructions && ` ${medicine.instructions}`}
        </p>
      </div>
      {medicine.allergyOverrideReason && (
        <Alert variant="caution">
          <AlertTitle>{words.despiteAllergy}</AlertTitle>
          <AlertDescription>{medicine.allergyOverrideReason}</AlertDescription>
        </Alert>
      )}
      {standing === "prepared" && <p className="font-semibold">{words.isPrepared}</p>}
      {standing === "pharmacist" && (
        <div>
          <p className="font-semibold">{words.needsPharmacist}</p>
          <p className="text-secondary-foreground">{words.needsPharmacistHelp}</p>
        </div>
      )}
      {standing === "not_stocked" && <p className="font-semibold">{words.notStocked}</p>}
      {standing === "give" && !draft.notSupplied && (
        <>
          <Products medicine={medicine} draft={draft} several={several} problem={problems.product} held={held} onChange={onChange} />
          {product && <Giving medicine={medicine} product={product} draft={draft} problems={problems} price={price} pricing={pricing} held={held} onChange={onChange} />}
        </>
      )}
      {standing !== "prepared" && (draft.notSupplied
        ? (
            <NotSuppliedForm
              draft={draft.notSupplied}
              rest={medicine.given > 0 || medicine.givenOtherUnits}
              problems={notSuppliedProblems}
              held={held}
              marking={marking}
              medicine={medicine.description}
              onChange={notSupplied => onChange({ notSupplied })}
              onMark={onMark}
              autoFocus={turned}
              onClose={() => {
                setTurned(true);
                onChange({ notSupplied: null });
              }}
            />
          )
        : (
            <Button
              variant="link"
              disabled={held}
              autoFocus={turned}
              className="self-start"
              onClick={() => {
                setTurned(true);
                onChange({ notSupplied: { reason: null, note: "" } });
              }}
            >
              {medicine.given > 0 || medicine.givenOtherUnits ? words.cannotSupplyRest : words.cannotSupply}
              <span className="sr-only">{`: ${medicine.description}`}</span>
            </Button>
          ))}
    </section>
  );
}

/** The facility's products of a medicine, whatever is left of them: one that can be given is chosen when it is the only one. */
function Products({ medicine, draft, several, problem, held, onChange }: {
  medicine: Medicine;
  draft: MedicineDraft;
  several: boolean;
  problem: string | undefined;
  held: boolean;
  onChange: (change: Partial<MedicineDraft>) => void;
}) {
  const shown = productsShown(medicine.products);
  const chosen = productChosen(medicine, draft);
  const possible = shown.some(canGive);
  const problemId = `${useId()}-problem`;
  const describedBy = problem ? problemId : undefined;
  return (
    <fieldset disabled={held} className="flex flex-col gap-2">
      <legend className="pb-2.5 text-lg font-semibold">{words.giveFrom}</legend>
      <div className={cn("relative flex flex-wrap gap-2", shown.length > PRODUCTS_SHOWN && "max-h-[232px] overflow-y-auto")}>
        {shown.map(product => (
          <ProductButton
            key={product.stockItemId}
            product={product}
            pressed={chosen?.stockItemId === product.stockItemId}
            describedBy={describedBy}
            onPress={() => onChange(choosing(medicine, draft, product))}
          />
        ))}
      </div>
      {!possible && <p className="font-semibold">{words.noneLeft}</p>}
      {possible && several && (
        <span><Pressed pressed={draft.notNow === true} describedBy={describedBy} onClick={() => onChange({ notNow: true })}>{words.notNow}</Pressed></span>
      )}
      {problem && <p id={problemId} data-problem className="text-sm font-semibold text-problem-foreground">{problem}</p>}
    </fieldset>
  );
}

function ProductButton({ product, pressed, describedBy, onPress }: { product: Product; pressed: boolean; describedBy: string | undefined; onPress: () => void }) {
  const each = product.unitPriceCents === null ? words.notPriced : words.priceEach(formatKes(product.unitPriceCents), unitName(product.baseUnit));
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-describedby={describedBy}
      disabled={!canGive(product)}
      onClick={onPress}
      className={cn(
        "flex min-h-16 min-w-0 flex-[1_1_260px] flex-col items-start justify-center gap-0.5 rounded-lg border px-4 py-2.5 text-left disabled:cursor-not-allowed",
        pressed ? "border-selected bg-selected text-primary-foreground" : "border-input bg-card text-foreground enabled:hover:bg-muted",
        !canGive(product) && "border-dashed bg-muted",
      )}
    >
      <span className={pressed ? "font-bold" : "font-semibold"}>{product.name}</span>
      <span className={cn("text-sm", !pressed && "text-muted-foreground")}>{[product.onHand > 0 ? words.onShelf(product.onHand) : words.noneOnShelf, each].join(" · ")}</span>
    </button>
  );
}

/** How many, from which batch, and at what price. */
function Giving({ medicine, product, draft, problems, price, pricing, held, onChange }: {
  medicine: Medicine;
  product: Product;
  draft: MedicineDraft;
  problems: MedicineProblems;
  price: { quantity: number; amountCents: number } | null;
  pricing: boolean;
  held: boolean;
  onChange: (change: Partial<MedicineDraft>) => void;
}) {
  const id = useId();
  const [choosingBatch, setChoosingBatch] = useState(false);
  const [turned, setTurned] = useState(false);
  function showBatches(shown: boolean) {
    setTurned(true);
    setChoosingBatch(shown);
  }
  // What is typed is of this product, though it was chosen by itself: should another be the only one left, it is not carried to it.
  const type = (change: Partial<MedicineDraft>) => onChange({ stockItemId: product.stockItemId, ...change });
  const batch = batchOf(product, draft);
  // A batch that is gone is asked about where it was chosen, whatever is left to choose from.
  const asking = batchGone(product, draft);
  const quantity = useRef<HTMLInputElement>(null);
  function choose(batchId: string | null) {
    type({ batchId });
    // Asked about and answered, the batches close: the keyboard goes on to how many.
    if (asking && !choosingBatch)
      quantity.current?.focus();
  }
  const choices = (choosingBatch && product.batches.length > 1) || asking;
  const first = product.batches.at(0);
  const batchProblemId = `${id}-batch`;
  const problemId = `${id}-finishes`;
  return (
    <>
      <div className="flex flex-wrap items-start gap-x-6 gap-y-4">
        <TextField
          label={toGiveLabel(product.baseUnit)}
          ref={quantity}
          value={quantityShown(medicine, product, draft)}
          problem={problems.quantity}
          inputMode="numeric"
          autoComplete="off"
          disabled={held}
          onChange={event => type({ quantity: event.target.value })}
          className="w-[200px]"
          inputClassName="h-[52px] text-title font-semibold"
        />
        <div className="flex min-w-0 flex-[1_1_240px] flex-col gap-0.5">
          <span className="font-semibold">{batch || asking ? words.batchChosen : words.batchFirst}</span>
          {problems.batch && <p id={batchProblemId} data-problem className="text-sm font-semibold text-problem-foreground">{problems.batch}</p>}
          {first && !asking && <span>{batchLine(batch ?? first)}</span>}
          {first && !asking && spansBatches(product, draft, quantityShown(medicine, product, draft)) && <span className="text-secondary-foreground">{words.batchSpans(first.onHand)}</span>}
          {product.batches.length > 1 && !choices && <Button variant="link" disabled={held} autoFocus={turned} className="self-start" onClick={() => showBatches(true)}>{words.useAnother}</Button>}
        </div>
        <div aria-live="polite" className="flex min-w-0 flex-[1_1_160px] flex-col gap-0.5">
          {price
            ? (
                <>
                  <span className="font-semibold">{words.priceFor(unitsOf(price.quantity, product.baseUnit))}</span>
                  <span className="text-title font-bold">{formatKes(price.amountCents)}</span>
                  <span className="text-sm text-muted-foreground">{words.quoted}</span>
                </>
              )
            : pricing && (
              <>
                <span className="font-semibold">{words.price}</span>
                <span className="text-muted-foreground">{words.pricing}</span>
              </>
            )}
        </div>
      </div>
      {choices && (
        <fieldset disabled={held} className="flex flex-col gap-2">
          <legend className="sr-only">{words.useAnother}</legend>
          <div className="flex flex-wrap gap-2">
            <Pressed pressed={batch === null && !asking} autoFocus={choosingBatch} describedBy={asking ? batchProblemId : undefined} onClick={() => choose(null)}>{words.earliestFirst}</Pressed>
            {product.batches.map(one => (
              <Pressed key={one.batchId} pressed={batch?.batchId === one.batchId} describedBy={asking ? batchProblemId : undefined} onClick={() => choose(one.batchId)}>
                {[batchLine(one), words.onShelf(one.onHand)].join(" · ")}
              </Pressed>
            ))}
          </div>
          {!asking && <Button variant="link" className="self-start" onClick={() => showBatches(false)}>{words.closeBatches}</Button>}
        </fieldset>
      )}
      {!countedAlike(medicine, product) && (
        <fieldset disabled={held} className="flex flex-col gap-2">
          <legend className="pb-2 font-semibold">{words.finishesLegend}</legend>
          <div className="flex flex-wrap gap-2">
            <Pressed pressed={draft.finishes === true} describedBy={problems.finishes ? problemId : undefined} onClick={() => type({ finishes: true })}>{words.finishesYes}</Pressed>
            <Pressed pressed={draft.finishes === false} describedBy={problems.finishes ? problemId : undefined} onClick={() => type({ finishes: false })}>{words.finishesNo}</Pressed>
          </div>
          {problems.finishes && <p id={problemId} data-problem className="text-sm font-semibold text-problem-foreground">{problems.finishes}</p>}
        </fieldset>
      )}
    </>
  );
}

/** Why a medicine, or the rest of it, is not supplied: it ends there, with no charge for what was not given. */
function NotSuppliedForm({ draft, rest, problems, held, marking, medicine, autoFocus, onChange, onMark, onClose }: {
  draft: NotSuppliedDraft;
  rest: boolean;
  problems: { reason?: string; note?: string };
  held: boolean;
  marking: boolean;
  medicine: string;
  autoFocus: boolean;
  onChange: (draft: NotSuppliedDraft) => void;
  onMark: () => void;
  onClose: () => void;
}) {
  const id = useId();
  const problemId = `${id}-problem`;
  const form = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (problems.reason || problems.note)
      showFirstProblem(form.current);
  }, [problems]);
  return (
    <div ref={form} className="flex flex-col gap-3 rounded-lg border border-border p-4">
      <fieldset disabled={held} className="flex flex-col gap-3">
        <legend className="pb-2 font-semibold">
          {words.whyNot}
          <span className="sr-only">{` ${medicine}`}</span>
        </legend>
        <div className="flex flex-wrap gap-2">
          {NOT_SUPPLIED_REASONS.map((reason, at) => (
            <Pressed key={reason} pressed={draft.reason === reason} autoFocus={autoFocus && at === 0} describedBy={problems.reason ? problemId : undefined} onClick={() => onChange({ ...draft, reason })}>{words.reasons[reason]}</Pressed>
          ))}
        </div>
        {problems.reason && <p id={problemId} data-problem className="text-sm font-semibold text-problem-foreground">{problems.reason}</p>}
        {draft.reason === "other" && <TextField label={words.otherNote} value={draft.note} problem={problems.note} maxLength={200} onChange={event => onChange({ ...draft, note: event.target.value })} />}
      </fieldset>
      <p className="text-secondary-foreground">{words.notSuppliedHelp}</p>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <Button variant="second" disabled={held} className="max-w-full shrink" onClick={onMark}>{marking ? words.marking : rest ? words.markRestNotSupplied : words.markNotSupplied}</Button>
        <Button variant="link" disabled={held} onClick={onClose}>{words.doNotMark}</Button>
      </div>
    </div>
  );
}
