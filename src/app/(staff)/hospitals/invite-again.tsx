"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { AdminDraft, AdminProblems, AwaitedAdmin, Hospital } from "@/lib/hospitals";
import type { DraftOn } from "@/lib/kept-drafts";

import { Foot, showFirstProblem, Work } from "@/components/desk-panel";
import { OutcomeTitle } from "@/components/form-card";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { hospitalsKey, keepHospital } from "@/hooks/use-hospitals";
import { useKeptDraft } from "@/hooks/use-kept-draft";
import { sentBody, useOnceDone, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";
import { waitingIn } from "@/lib/api/repeat-safe";
import { ADMIN_NAME_MOST, adminBody, adminProblems, EMAIL_MOST, hospitalRefusal } from "@/lib/hospitals";
import { dropSentDraft, overRecord } from "@/lib/kept-drafts";
import { en } from "@/strings/en";

import { Panel, PanelHead } from "./panel";

const words = en.hospitals.again;

/**
 * A hospital's first administrator invited again
 * (`POST /superadmin/facilities/{id}/admin-invitation`), to the same address
 * or a corrected one, while nobody has joined. Safe to press again after no
 * answer: each invitation withdraws the one before, so the newest link works.
 * What was typed is kept until it is sent or left with Cancel.
 */
export function InviteAgain({ hospital, awaited, onClose }: { hospital: Pick<Hospital, "id" | "name">; awaited: AwaitedAdmin; onClose: () => void }) {
  const queryClient = useQueryClient();
  const work = useRef<HTMLDivElement>(null);
  const action = `hospitals:invite:${hospital.id}`;
  const now: AdminDraft = { adminName: awaited.name, adminEmail: awaited.email };
  const { draft: typed, change, clear } = useKeptDraft<DraftOn<AdminDraft>>(action, () => sentBody<DraftOn<AdminDraft>>(action) ?? { draft: now, base: now });
  const [problems, setProblems] = useState<AdminProblems>({});

  const invite = useRepeatSafe<DraftOn<AdminDraft>, AwaitedAdmin>(action, async ({ key, body }, signal) => {
    try {
      const awaitedAdmin = await unwrap(api.POST("/superadmin/facilities/{id}/admin-invitation", { params: { path: { id: hospital.id } }, body: adminBody(body.draft), signal }));
      dropSentDraft(action, key);
      // On the list at once: this form opened again from the old address would withdraw the link just sent.
      await keepHospital(queryClient, hospital.id, { awaitedAdmin });
      return awaitedAdmin;
    }
    finally {
      void queryClient.invalidateQueries({ queryKey: hospitalsKey });
    }
  });
  const { state } = invite;
  // One that ended while this was closed is said on opening it again, so nobody sends it twice.
  const [sent, setSent] = useState(() => (invite.unseen && state.kind === "done" ? state.result : null));
  useOnceDone(state, setSent);
  const waiting = waitingIn(state);
  // Kept from before, it may be older than the invitation: only what was changed in it stands.
  const draft = waiting?.body.draft ?? overRecord(typed, now);

  function edit(patch: Partial<AdminDraft>) {
    change(() => ({ draft: { ...draft, ...patch }, base: now }));
    setProblems({});
  }

  function press() {
    const found = waiting ? {} : adminProblems(draft);
    if (Object.keys(found).length > 0) {
      flushSync(() => setProblems(found));
      showFirstProblem(work.current);
      return;
    }
    void invite.press({ draft, base: now });
  }

  function cancel() {
    clear({ draft: now, base: now });
    onClose();
  }

  if (sent) {
    return (
      <Panel label={words.sentTitle}>
        <Work>
          <OutcomeTitle>{words.sentTitle}</OutcomeTitle>
          <p>{en.hospitals.done.invited(sent.name, sent.email)}</p>
          <p>{words.earlier}</p>
          <Button variant="second" className="self-start" onClick={onClose}>{words.close}</Button>
        </Work>
      </Panel>
    );
  }

  const field = (name: keyof AdminDraft) => ({
    autoComplete: "off",
    required: true,
    disabled: waiting !== null,
    value: draft[name],
    problem: problems[name],
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => edit({ [name]: event.target.value }),
  });

  return (
    <Panel label={words.title}>
      <PanelHead title={words.title} about={hospital.name} />
      <Work workRef={work}>
        <p>{words.help}</p>
        <div className="grid items-start gap-4 lg:grid-cols-2">
          <TextField label={en.hospitals.form.adminName} maxLength={ADMIN_NAME_MOST} {...field("adminName")} />
          <TextField label={en.hospitals.form.adminEmail} hint={words.emailHint} type="email" maxLength={EMAIL_MOST} {...field("adminEmail")} />
        </div>
      </Work>
      <Foot>
        <WriteProblem state={state} say={hospitalRefusal} />
        <div className="flex flex-wrap gap-3">
          <Button variant="second" disabled={waiting !== null} onClick={cancel}>{words.cancel}</Button>
          <Button className="flex-[1_1_300px]" disabled={state.kind === "sending"} onClick={press}>
            {state.kind === "sending" ? words.sending : state.kind === "no_answer" ? en.errors.tryAgain : words.send}
          </Button>
        </div>
      </Foot>
    </Panel>
  );
}
