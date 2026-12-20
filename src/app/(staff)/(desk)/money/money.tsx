"use client";

import { useSearchParams } from "next/navigation";
import { useState } from "react";

import { type FindTerms, NO_TERMS, PaymentFinder } from "@/components/money/payment-finder";
import { PaymentPanel } from "@/components/money/payment-panel";
import { idParam } from "@/lib/navigation";
import { en } from "@/strings/en";

const words = en.money;

/**
 * The Money desk: a payment found on the left, by its receipt, its M-Pesa
 * code or the patient, and the one chosen on the right, to put right.
 *
 * The payment chosen is in the address as an id, so a reload comes back to
 * it; what was searched for is not, as it may be a patient's name.
 */
export function Money() {
  const params = useSearchParams();
  const chosenId = idParam(params.get("payment"));
  const [terms, setTerms] = useState<FindTerms>(NO_TERMS);

  function choose(id: string) {
    window.history.replaceState(null, "", `?payment=${id}`);
  }

  return (
    <main className="flex min-h-0 w-full flex-1 gap-5 px-6 py-4">
      <PaymentFinder
        terms={terms}
        setTerms={setTerms}
        chosenId={chosenId}
        onChoose={choose}
        className="w-[340px] shrink-0 overflow-y-auto rounded-xl border border-border bg-card p-5 lg:w-[380px] xl:w-[420px] 2xl:w-[460px]"
      />
      {chosenId
        ? <PaymentPanel key={chosenId} id={chosenId} asks={false} />
        : (
            <section aria-label={words.thePayment} className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-border bg-card p-6 text-center">
              <h1 className="text-title font-bold">{words.nobodyChosen}</h1>
              <p className="max-w-[420px] text-secondary-foreground">{words.nobodyChosenHelp}</p>
            </section>
          )}
    </main>
  );
}
