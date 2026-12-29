"use client";

import { useSearchParams } from "next/navigation";
import { useState } from "react";

import { type FindTerms, NO_TERMS, PaymentFinder } from "@/components/money/payment-finder";
import { PaymentPanel } from "@/components/money/payment-panel";
import { useKept } from "@/hooks/use-kept";
import { idParam } from "@/lib/navigation";
import { bankParam, type BankPaymentsShown, type UnrecordedPrompt } from "@/lib/payments";
import { en } from "@/strings/en";

import { BankPayments } from "./bank-payments";
import { LeftShift, LeftShifts } from "./left-shifts";
import { ToCheck } from "./to-check";
import { UnrecordedPrompts } from "./unrecorded-prompts";

const words = en.money;

/**
 * The Money desk: a payment found on the left, by its receipt, its M-Pesa
 * code or the patient, and the one chosen on the right, to put right. Above
 * it, only when there is one, a shift left open by a cashier who has left,
 * chosen to be counted and closed on the right; and the bank payments to
 * look for on the statement, with any phone prompt not recorded. A payment
 * opened from the bank payments goes back to them.
 *
 * What is chosen is in the address as an id, so a reload comes back to it;
 * what was searched for is not, as it may be a patient's name.
 */
export function Money() {
  const params = useSearchParams();
  const chosenId = idParam(params.get("payment"));
  const shiftId = idParam(params.get("shift"));
  const bank = bankParam(params.get("bank"));
  const prompts = params.get("prompts") !== null;
  const [terms, setTerms] = useState<FindTerms>(NO_TERMS);
  // The phone prompts pressed here, as last listed: what one comes to is shown, though it has left the list or its panel was left.
  const [pressed, setPressed] = useKept<UnrecordedPrompt[]>("money:prompts", () => []);

  function choose(id: string) {
    window.history.replaceState(null, "", `?payment=${id}`);
  }

  function chooseShift(id: string) {
    window.history.replaceState(null, "", `?shift=${id}`);
  }

  function showBank(shown: BankPaymentsShown) {
    window.history.replaceState(null, "", `?bank=${shown}`);
  }

  return (
    <main className="flex min-h-0 w-full flex-1 gap-5 px-6 py-4">
      <div className="flex min-h-0 w-[340px] shrink-0 flex-col gap-4 overflow-y-auto lg:w-[380px] xl:w-[420px] 2xl:w-[460px]">
        <LeftShifts chosenId={shiftId} onChoose={chooseShift} />
        <ToCheck
          pressed={pressed}
          chosen={shiftId || chosenId ? null : bank ? "bank" : prompts ? "prompts" : null}
          onBank={() => showBank("waiting")}
          onPrompts={() => window.history.replaceState(null, "", "?prompts=1")}
        />
        <PaymentFinder
          terms={terms}
          setTerms={setTerms}
          chosenId={shiftId ? null : chosenId}
          onChoose={choose}
          className="min-h-fit grow rounded-xl border border-border bg-card p-5"
        />
      </div>
      {shiftId
        ? <LeftShift key={shiftId} id={shiftId} />
        : chosenId
          ? <PaymentPanel key={chosenId} id={chosenId} asks={false} onBack={bank ? () => showBank(bank) : undefined} backLabel={words.bank.back} />
          : bank
            ? <BankPayments shown={bank} onShow={showBank} onOpen={id => window.history.replaceState(null, "", `?payment=${id}&bank=${bank}`)} />
            : prompts
              ? <UnrecordedPrompts pressed={pressed} onPress={prompt => setPressed(known => [...known.filter(one => one.id !== prompt.id), prompt])} />
              : (
                  <section aria-label={words.thePayment} className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-border bg-card p-6 text-center">
                    <h1 className="text-title font-bold">{words.nobodyChosen}</h1>
                    <p className="max-w-[420px] text-secondary-foreground">{words.nobodyChosenHelp}</p>
                  </section>
                )}
    </main>
  );
}
