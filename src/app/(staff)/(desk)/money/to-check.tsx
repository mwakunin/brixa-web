"use client";

import type { UnrecordedPrompt } from "@/lib/payments";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Row } from "@/components/work-list";
import { useBankPayments, useUnrecordedPrompts } from "@/hooks/use-payments";
import { useUnsettledAmong } from "@/hooks/use-repeat-safe";
import { failureText } from "@/lib/api/refusal";
import { en } from "@/strings/en";

import { recordAction } from "./unrecorded-prompts";

const words = en.money;

/**
 * What finance looks at besides one payment, on the Money desk's left: the
 * bank payments to look for on the statement, always there, and, only when
 * there is one, the phone prompts whose answer could not be recorded, or one
 * pressed whose outcome nobody has seen yet.
 */
export function ToCheck({ pressed, chosen, onBank, onPrompts }: { pressed: UnrecordedPrompt[]; chosen: "bank" | "prompts" | null; onBank: () => void; onPrompts: () => void }) {
  const bank = useBankPayments("waiting");
  const prompts = useUnrecordedPrompts();
  const count = prompts.data?.length ?? 0;
  const unsettled = useUnsettledAmong(pressed.map(prompt => recordAction(prompt.id))).length > 0;
  return (
    <section aria-label={words.toCheck} className="flex shrink-0 flex-col gap-3 rounded-xl border border-border bg-card p-5">
      <h2 className="text-lg font-semibold">{words.toCheck}</h2>
      <ul className="flex flex-col gap-2">
        <Row
          chosen={chosen === "bank"}
          name={words.bank.title}
          line={bank.data ? words.bank.line(bank.data.waiting, bank.data.notFound) : bank.isError ? words.bank.readFailed(failureText(bank.error)) : words.bank.checking}
          action={words.open}
          actionLabel={words.bank.openLabel}
          onChoose={onBank}
        />
        {(count > 0 || unsettled || (chosen === "prompts" && !prompts.isError)) && (
          <Row
            chosen={chosen === "prompts"}
            name={words.prompts.title}
            line={count > 0 ? words.prompts.line(count) : unsettled ? words.prompts.unsettled : prompts.data ? words.prompts.none : words.prompts.checking}
            action={words.open}
            actionLabel={words.prompts.openLabel}
            onChoose={onPrompts}
          />
        )}
      </ul>
      {prompts.isError && (
        <Alert variant="problem">
          <AlertDescription>{words.prompts.readFailed(failureText(prompts.error))}</AlertDescription>
          <Button variant="link" className="self-start" onClick={() => void prompts.refetch()}>{en.errors.tryAgain}</Button>
        </Alert>
      )}
    </section>
  );
}
