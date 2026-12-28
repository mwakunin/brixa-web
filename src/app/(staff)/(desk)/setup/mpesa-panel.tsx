"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { MpesaDraft, MpesaProblems, MpesaSettings } from "@/lib/mpesa-setup";

import { Foot, HowItWorks, showFirstProblem, Work } from "@/components/desk-panel";
import { TextField } from "@/components/text-field";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { sentBody, useOnceDone, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { keepMpesa } from "@/hooks/use-setup";
import { api } from "@/lib/api/client";
import { apiNow } from "@/lib/api/clock";
import { unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, madeHere, waitingIn } from "@/lib/api/repeat-safe";
import { businessDate, printedDate, printedSince } from "@/lib/dates";
import { keepDraft, keptDraft } from "@/lib/kept-drafts";
import { BLANK_MPESA, keysRefused, mpesaBody, mpesaProblems, SECRET_MOST, standingOf } from "@/lib/mpesa-setup";
import { en } from "@/strings/en";

const words = en.setup.mpesa;

/** Connecting M-Pesa, and asking Safaricom again, as actions. */
export const SAVE_MPESA = "setup:mpesa";
const ASK_AGAIN = "setup:mpesa:ask";

/** The last try there had been when Safaricom was last asked from here. */
interface Asked { lastTry: string | null }

/** Kept while something else is open on Setup: the old refusal is not shown again as the new answer. By the send itself, as the panel may be closed by then. */
const ASKED = "setup:mpesa:asked";
function keepAsked(key: string, asked: Asked) {
  if (madeHere(key))
    keepDraft(ASKED, asked);
}

/**
 * M-Pesa: the hospital's paybill connected, by its number and the three
 * secrets Safaricom gives with it (`PUT /mpesa/settings`), and whether
 * Safaricom has accepted it, which the API asks in the background. The
 * secrets are typed again for any change, as the API never shows them.
 */
export function MpesaPanel({ settings }: { settings: MpesaSettings | null }) {
  const head = useRef<HTMLHeadingElement>(null);
  // Nothing connected yet is the form too, until it is saved: a first save whose answer was lost keeps its Try again
  // when the paybill it connected is read meanwhile.
  const [changing, setChanging] = useState(() => settings === null || sentBody(SAVE_MPESA) !== null);
  const [asked, setAsked] = useState(() => keptDraft<Asked>(ASKED));
  useEffect(() => head.current?.focus(), []);

  return (
    <section aria-label={words.title} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-secondary px-6 py-3.5">
        <h1 ref={head} tabIndex={-1} className="text-name font-bold">{words.title}</h1>
        <span className="text-lg text-secondary-foreground">{settings ? words.paybillLine(settings.shortcode) : words.rowNone}</span>
      </div>
      {settings && !changing
        ? <Standing settings={settings} asked={asked} onAsked={setAsked} onChange={() => setChanging(true)} />
        : (
            <MpesaForm
              settings={settings}
              onSaved={(lastTry) => {
                setAsked({ lastTry });
                setChanging(false);
                head.current?.focus();
              }}
              onCancel={() => setChanging(false)}
            />
          )}
    </section>
  );
}

/** The paybill as it stands with Safaricom, and what can be done about it. */
function Standing({ settings, asked, onAsked, onChange }: { settings: MpesaSettings; asked: Asked | null; onAsked: (asked: Asked) => void; onChange: () => void }) {
  const queryClient = useQueryClient();
  const standing = standingOf(settings, asked);
  const ask = useRepeatSafe<Asked, Asked>(ASK_AGAIN, async ({ key, body }, signal) => {
    await keepMpesa(queryClient, key, await unwrap(api.POST("/mpesa/settings/registration", { headers: { [IDEMPOTENCY_HEADER]: key }, signal })), signal);
    keepAsked(key, body);
    return body;
  });
  const { state } = ask;
  useOnceDone(state, onAsked);
  // Asking again cannot help while the keys are wrong: they are changed instead.
  const wrongKeys = standing === "refused" && keysRefused(settings.lastRegistrationError ?? "");
  const waiting = waitingIn(state);
  const when = (at: string) => printedSince(new Date(at), businessDate(apiNow()));

  return (
    <>
      <Work>
        {standing === "connected" && settings.urlsRegisteredAt && (
          <Alert variant="done">
            <AlertDescription>{words.connected(settings.shortcode, printedDate(businessDate(new Date(settings.urlsRegisteredAt))))}</AlertDescription>
          </Alert>
        )}
        {standing === "waiting" && (
          <div role="status" className="flex flex-col gap-1">
            <p className="text-lg font-semibold">{words.waitingTitle}</p>
            <p>{words.waiting}</p>
          </div>
        )}
        {standing === "refused" && settings.lastRegistrationError && (
          <Alert variant="problem">
            <AlertTitle>{words.refusedTitle}</AlertTitle>
            <AlertDescription>
              <span className="block">{wrongKeys ? words.wrongKeys : words.refused}</span>
              {settings.lastRegistrationAt && <span className="mt-1.5 block text-sm break-words">{words.lastTry(when(settings.lastRegistrationAt), settings.lastRegistrationError)}</span>}
            </AlertDescription>
          </Alert>
        )}
        <HowItWorks lines={words.howItWorks} />
      </Work>
      <Foot>
        <WriteProblem state={state} />
        <div className="flex flex-wrap gap-3">
          <Button variant={wrongKeys ? "main" : "second"} className={wrongKeys ? "flex-[1_1_300px]" : undefined} disabled={waiting !== null} onClick={onChange}>{words.change}</Button>
          {((standing === "refused" && !wrongKeys) || waiting) && (
            <Button className="flex-[1_1_300px]" disabled={state.kind === "sending"} onClick={() => void ask.press(waiting?.body ?? { lastTry: settings.lastRegistrationAt })}>
              {state.kind === "sending" ? words.asking : state.kind === "no_answer" ? en.setup.tryAgain : words.askAgain}
            </Button>
          )}
        </div>
        <p className="text-sm text-muted-foreground">{en.setup.keptLine}</p>
      </Foot>
    </>
  );
}

/** The paybill's number and its three secrets, typed whole each time. */
function MpesaForm({ settings, onSaved, onCancel }: { settings: MpesaSettings | null; onSaved: (lastTry: string | null) => void; onCancel: () => void }) {
  const queryClient = useQueryClient();
  const work = useRef<HTMLDivElement>(null);
  const [typed, setTyped] = useState<MpesaDraft>(() => sentBody<MpesaDraft>(SAVE_MPESA) ?? { ...BLANK_MPESA, shortcode: settings?.shortcode ?? "" });
  const [problems, setProblems] = useState<MpesaProblems>({});

  const save = useRepeatSafe<MpesaDraft, MpesaSettings>(SAVE_MPESA, async ({ key, body }, signal) => {
    const saved = await keepMpesa(queryClient, key, await unwrap(api.PUT("/mpesa/settings", { body: mpesaBody(body), headers: { [IDEMPOTENCY_HEADER]: key }, signal })), signal);
    keepAsked(key, { lastTry: saved.lastRegistrationAt });
    return saved;
  });
  const { state } = save;
  useOnceDone(state, saved => onSaved(saved.lastRegistrationAt));
  const waiting = waitingIn(state);
  const held = waiting !== null;
  const draft = waiting?.body ?? typed;

  function press() {
    const found = waiting ? {} : mpesaProblems(draft);
    if (Object.keys(found).length > 0) {
      flushSync(() => setProblems(found));
      showFirstProblem(work.current);
      return;
    }
    void save.press(draft);
  }

  const field = (name: keyof MpesaDraft) => ({
    required: true,
    disabled: held,
    value: draft[name],
    problem: problems[name],
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
      setTyped({ ...draft, [name]: event.target.value });
      setProblems({});
    },
  });
  // A new password to the browser, so it fills none it keeps into them.
  const secret = { type: "password", autoComplete: "new-password", spellCheck: false, maxLength: SECRET_MOST } as const;

  return (
    <>
      <Work workRef={work}>
        <p>{settings ? words.changeHelp : words.help}</p>
        <p>{words.needs}</p>
        <div className="grid items-start gap-4 lg:grid-cols-2">
          <TextField label={words.paybill} hint={words.paybillHint} inputMode="numeric" autoComplete="off" maxLength={10} {...field("shortcode")} />
          <TextField label={words.passkey} hint={words.passkeyHint} {...secret} {...field("passkey")} />
          <TextField label={words.consumerKey} {...secret} {...field("consumerKey")} />
          <TextField label={words.consumerSecret} {...secret} {...field("consumerSecret")} />
        </div>
        <HowItWorks lines={words.howItWorks} />
      </Work>
      <Foot>
        <WriteProblem state={state} />
        <div className="flex flex-wrap gap-3">
          {settings && <Button variant="second" disabled={held} onClick={onCancel}>{words.cancel}</Button>}
          <Button className="flex-[1_1_300px]" disabled={state.kind === "sending"} onClick={press}>
            {state.kind === "sending" ? words.connecting : state.kind === "no_answer" ? en.setup.tryAgain : words.connect}
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">{en.setup.keptLine}</p>
      </Foot>
    </>
  );
}
