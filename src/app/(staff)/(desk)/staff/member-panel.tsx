"use client";

import type { QueryClient } from "@tanstack/react-query";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { Category, Member, MemberChange, MemberEdits } from "@/lib/staff";

import { Foot, HowItWorks, Pressed, showFirstProblem, Work } from "@/components/desk-panel";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { useBusinessDate } from "@/hooks/use-business-date";
import { leftOpenKey } from "@/hooks/use-cashier";
import { sentBody, useOnceDone, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { membersKey } from "@/hooks/use-staff";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";
import { ANSWER_WAIT_MS, IDEMPOTENCY_HEADER, putAnswer, unwrapReplayed, waitingIn } from "@/lib/api/repeat-safe";
import { printedDate } from "@/lib/dates";
import { editsLeft, memberChange, NO_EDITS, shownMember, staffRefusalText } from "@/lib/staff";
import { en } from "@/strings/en";

import { LicenceFields, RoleChoice } from "./staff-fields";

const words = en.staffDesk.member;

const CATEGORIES = ["hiv", "mental_health", "gbv", "reproductive_health"] as const satisfies readonly Category[];

/** Saving a member's changes, as an action: one per member. */
export const saveAction = (memberId: string) => `staff:save:${memberId.toLowerCase()}`;

/** Ending a member's access, as an action. */
export const endAction = (memberId: string) => `staff:end:${memberId.toLowerCase()}`;

interface Saving { memberId: string; edits: MemberEdits; change: MemberChange }

export interface Ended { name: string; openShift: boolean }

/** Puts a member as answered into the list read, in their place. */
async function keep(queryClient: QueryClient, key: string, member: Member): Promise<void> {
  await putAnswer<Member[]>(queryClient, key, membersKey, list => list?.map(one => (one.id === member.id ? member : one)));
}

/**
 * One member of staff (board 21): their licence, what they do here and the
 * private records they work with, saved by one press; and ending their access
 * when they leave.
 *
 * A save may be two requests, one press and one key: the roles (with the
 * licence typed, when it goes with them) as `<key>.roles`, or the licence
 * alone as `<key>.licence`; then the private records as `<key>.private`.
 * Each answer is kept at once, so a refusal part way leaves what was saved
 * on the record, and the form shows only what is left to send. A part the
 * administrator has not changed follows the record as it is read again.
 */
export function MemberPanel({ member, self, onEnded }: { member: Member; self: boolean; onEnded: (ended: Ended) => void }) {
  const queryClient = useQueryClient();
  const today = useBusinessDate();
  const head = useRef<HTMLHeadingElement>(null);
  const work = useRef<HTMLDivElement>(null);
  const [typed, setTyped] = useState<MemberEdits>(() => sentBody<Saving>(saveAction(member.id))?.edits ?? NO_EDITS);
  const [problems, setProblems] = useState<Extract<ReturnType<typeof memberChange>, { kind: "problems" }> | null>(null);
  const [nothing, setNothing] = useState(false);
  const [ending, setEnding] = useState(() => sentBody(endAction(member.id)) !== null);
  useEffect(() => head.current?.focus(), []);

  const save = useRepeatSafe<Saving, Member>(saveAction(member.id), async ({ key, body }) => {
    const id = body.memberId;
    const headers = (part: string) => ({ [IDEMPOTENCY_HEADER]: `${key}.${part}` });
    const signal = () => AbortSignal.timeout(ANSWER_WAIT_MS);
    // An answer given again from the first time its key was sent may be older than a read made since: it is not kept.
    const step = async (call: Promise<{ data?: Member; error?: unknown; response: Response }>) => {
      const answer = await unwrapReplayed(call);
      if (!answer.replayed)
        await keep(queryClient, key, answer.data);
      return answer.data;
    };
    let now = member;
    try {
      const { roles, licence, categories } = body.change;
      if (roles) {
        now = await step(api.PUT("/staff/members/{id}/roles", { params: { path: { id } }, body: roles, headers: headers("roles"), signal: signal() }));
        // One's own roles decide the desks the header offers.
        if (self)
          void queryClient.invalidateQueries({ queryKey: ["me", "facilities"] });
        // A cashier no longer handling money may have left a shift open, for the Money desk to close.
        void queryClient.invalidateQueries({ queryKey: leftOpenKey });
      }
      else if (licence)
        now = await step(api.PUT("/staff/members/{id}/licence", { params: { path: { id } }, body: licence, headers: headers("licence"), signal: signal() }));
      if (categories) {
        const answer = await unwrapReplayed(api.PUT("/staff/members/{id}/sensitive-access", { params: { path: { id } }, body: { categories }, headers: headers("private"), signal: signal() }));
        now = { ...now, sensitiveCategories: answer.data.sensitiveCategories };
        if (!answer.replayed)
          await keep(queryClient, key, now);
      }
    }
    finally {
      void queryClient.invalidateQueries({ queryKey: membersKey });
    }
    return now;
  });
  const { state } = save;
  const waiting = waitingIn(state);
  const held = waiting !== null || state.kind === "sending";
  // What is still to send: a part saved, or put back as it was, follows the record again.
  const edits = waiting ? waiting.body.edits : editsLeft(member, typed);
  const shown = shownMember(member, edits);
  const outcome = memberChange(member, edits);

  function edit(patch: Partial<MemberEdits>) {
    setTyped({ ...edits, ...patch });
    setProblems(null);
    setNothing(false);
  }

  function press() {
    if (waiting) {
      void save.press(waiting.body);
      return;
    }
    if (outcome.kind === "nothing") {
      setNothing(true);
      return;
    }
    if (outcome.kind === "problems") {
      flushSync(() => setProblems(outcome));
      showFirstProblem(work.current);
      return;
    }
    void save.press({ memberId: member.id, edits, change: outcome.change });
  }

  const name = member.name;
  const licence = member.licence;
  const parts = outcome.kind === "nothing" ? [] : outcome.parts.filter(part => !(part === "licence" && outcome.parts.includes("roles")));
  const label = parts.length === 1 ? words.save[parts[0]](name) : words.save.several;
  const saved = state.kind === "done" && outcome.kind === "nothing";

  return (
    <section aria-label={name} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-secondary px-6 py-3.5">
        <h1 ref={head} tabIndex={-1} className="text-name font-bold">{name}</h1>
        <span className="text-lg text-secondary-foreground">{self ? `${member.email} · ${words.you}` : member.email}</span>
      </div>
      <Work workRef={work}>
        {licence?.state === "expired" && (
          <Alert variant="problem">
            <AlertTitle>{words.expiredNote(name)}</AlertTitle>
            <AlertDescription>{words.typeIt}</AlertDescription>
          </Alert>
        )}
        {licence?.state === "expiring" && (
          <Alert variant="caution">
            <AlertTitle>{words.expiringNote(name, printedDate(licence.expiresOn))}</AlertTitle>
            <AlertDescription>{words.typeIt}</AlertDescription>
          </Alert>
        )}
        {licence === null && shown.licenceAsked && edits.roles === null && (
          <Alert variant="problem">
            <AlertTitle>{words.noneNote(name)}</AlertTitle>
            <AlertDescription>{words.typeIt}</AlertDescription>
          </Alert>
        )}
        {shown.licenceAsked && (
          <LicenceFields
            roles={shown.roles}
            licence={shown.licence}
            onChange={next => edit({ licence: next })}
            problems={problems?.licence ?? {}}
            today={today}
            disabled={held}
          />
        )}
        <RoleChoice
          legend={words.roles(name)}
          roles={shown.roles}
          onChange={roles => edit({ roles })}
          problem={problems?.roles ? words.problems.roles : undefined}
          disabled={held}
        />
        <fieldset className="flex min-w-0 flex-col">
          <legend className="pb-2.5 text-lg font-semibold">{words.privateRecords(name)}</legend>
          <div className="flex flex-wrap gap-2">
            {CATEGORIES.map(category => (
              <Pressed
                key={category}
                pressed={shown.categories.includes(category)}
                disabled={held}
                onClick={() => edit({ categories: shown.categories.includes(category) ? shown.categories.filter(one => one !== category) : [...shown.categories, category] })}
              >
                {words.categories[category]}
              </Pressed>
            ))}
            <Pressed pressed={shown.categories.length === 0} disabled={held} onClick={() => edit({ categories: [] })}>{words.none}</Pressed>
          </div>
        </fieldset>
        {!self && <EndAccess member={member} asking={ending} onAsk={setEnding} onEnded={onEnded} />}
        <HowItWorks lines={words.howItWorks} />
      </Work>
      <Foot>
        <WriteProblem state={state} say={staffRefusalText} />
        {saved && (
          <Alert variant="done">
            <AlertDescription>{words.saved(name)}</AlertDescription>
          </Alert>
        )}
        {nothing && <p role="status" className="font-semibold">{words.nothingChanged}</p>}
        <div className="flex flex-wrap gap-3">
          <Button className="flex-[1_1_300px]" disabled={state.kind === "sending"} onClick={press}>
            {state.kind === "sending" ? words.saving : state.kind === "no_answer" ? words.tryAgain : label}
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">{en.staffDesk.keptLine}</p>
      </Foot>
    </section>
  );
}

/** Ending a member's access, asked once more before it is sent. */
function EndAccess({ member, asking, onAsk, onEnded }: { member: Member; asking: boolean; onAsk: (asking: boolean) => void; onEnded: (ended: Ended) => void }) {
  // The list is read again once the desk has shown the end: taken off it first, the panel would go before its answer came.
  const end = useRepeatSafe<{ memberId: string; name: string }, Ended>(endAction(member.id), async ({ key, body }, signal) => {
    const ended = await unwrap(api.POST("/staff/members/{id}/end-access", { params: { path: { id: body.memberId } }, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
    return { name: body.name, openShift: ended.openShift };
  });
  const { state } = end;
  useOnceDone(state, onEnded);
  const waiting = waitingIn(state);

  if (!asking) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-secondary pt-4">
        <span className="text-secondary-foreground">{words.leaves(member.name)}</span>
        <Button variant="emergency" className="min-h-12 text-base" onClick={() => onAsk(true)}>{words.end}</Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3 border-t border-secondary pt-4">
      <Alert variant="caution">
        <AlertTitle>{words.confirmEnd(member.name)}</AlertTitle>
        <AlertDescription>{words.confirmEndHelp(member.name)}</AlertDescription>
      </Alert>
      <WriteProblem state={state} say={staffRefusalText} />
      <div className="flex flex-wrap gap-3">
        <Button
          variant="emergency"
          className="min-h-12 text-base"
          disabled={state.kind === "sending"}
          onClick={() => void end.press(waiting?.body ?? { memberId: member.id, name: member.name })}
        >
          {state.kind === "sending" ? words.ending : state.kind === "no_answer" ? words.tryAgain : words.endNow}
        </Button>
        {waiting === null && state.kind !== "sending" && <Button variant="quiet" className="min-h-12" onClick={() => onAsk(false)}>{words.keep}</Button>}
      </div>
    </div>
  );
}
