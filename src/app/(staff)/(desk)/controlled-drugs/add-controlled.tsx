"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { Drug } from "@/lib/consultation";
import type { ControlledDrug } from "@/lib/controlled-drugs";

import { Foot, showFirstProblem, Work } from "@/components/desk-panel";
import { TextField } from "@/components/text-field";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { useDrugs } from "@/hooks/use-consultation";
import { controlledDrugsKey } from "@/hooks/use-controlled-drugs";
import { useDebounced } from "@/hooks/use-debounced";
import { sentBody, useOnceDone, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { stockItemsKey } from "@/hooks/use-stores";
import { api } from "@/lib/api/client";
import { failureText, unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, putAnswer, waitingIn } from "@/lib/api/repeat-safe";
import { drugName, searchedNow } from "@/lib/consultation";
import { en } from "@/strings/en";

const words = en.controlledDrugs.adding;

/** Adding a drug to the controlled list, as an action. */
export const ADD = "add-controlled-drug";

interface Adding { drug: Drug }

/** Adds a medicine to those controlled here, found by its name. For good, so it says so before it is pressed. */
export function AddControlled({ onAdded }: { onAdded: (drug: ControlledDrug) => void }) {
  const queryClient = useQueryClient();
  const head = useRef<HTMLHeadingElement>(null);
  const work = useRef<HTMLDivElement>(null);
  const [find, setFind] = useState("");
  const typed = useDebounced(find, 300);
  const drugs = useDrugs(typed);
  const [picked, setPicked] = useState<Drug | null>(() => sentBody<Adding>(ADD)?.drug ?? null);
  const [problem, setProblem] = useState(false);
  useEffect(() => head.current?.focus(), []);

  const add = useRepeatSafe<Adding, ControlledDrug>(ADD, async ({ key, body }, signal) => {
    try {
      const added = await unwrap(api.POST("/controlled-drugs", { body: { drugCode: body.drug.code }, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
      await putAnswer<ControlledDrug[]>(queryClient, key, controlledDrugsKey, list => list && [...list.filter(one => one.code !== added.code), added]);
      return added;
    }
    finally {
      // Every read that says whether a medicine is controlled.
      for (const queryKey of [controlledDrugsKey, stockItemsKey, ["drugs"]])
        void queryClient.invalidateQueries({ queryKey });
    }
  });
  const { state } = add;
  useOnceDone(state, onAdded);
  const waiting = waitingIn(state);
  const chosen = waiting?.body.drug ?? picked;
  const current = searchedNow(find, typed);
  const found = current ? drugs.data ?? [] : [];

  function press() {
    if (!chosen) {
      flushSync(() => setProblem(true));
      showFirstProblem(work.current);
      return;
    }
    void add.press({ drug: chosen });
  }

  return (
    <section aria-label={words.title} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex-none border-b border-secondary px-6 py-3.5">
        <h1 ref={head} tabIndex={-1} className="text-name font-bold">{words.title}</h1>
      </div>
      <Work workRef={work}>
        {chosen
          ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border-2 border-selected bg-selected-tint px-3.5 py-2.5">
                <span className="text-lg font-bold">{drugName(chosen)}</span>
                <Button variant="quiet" disabled={waiting !== null} onClick={() => setPicked(null)}>{words.other}</Button>
              </div>
            )
          : (
              <>
                <TextField
                  label={words.find}
                  hint={words.findHint}
                  problem={problem ? words.problem : undefined}
                  type="search"
                  autoComplete="off"
                  value={find}
                  onChange={(event) => {
                    setFind(event.target.value);
                    setProblem(false);
                  }}
                />
                {drugs.isError && <p role="alert" className="text-sm font-semibold text-problem-foreground">{words.searchFailed(failureText(drugs.error))}</p>}
                {current && drugs.isLoading && <p role="status" className="text-muted-foreground">{words.searching}</p>}
                {current && drugs.data && found.length === 0 && <p className="text-secondary-foreground">{words.none}</p>}
                {found.length > 0 && (
                  <ul aria-label={words.found} className="flex flex-col gap-1">
                    {found.map(drug => (
                      <li key={drug.code}>
                        {drug.controlled
                          ? (
                              <span className="flex min-h-11 items-center justify-between gap-3 rounded-lg border border-border bg-muted px-3.5">
                                {drugName(drug)}
                                <Badge kind="desk">{words.already}</Badge>
                              </span>
                            )
                          : (
                              <button
                                type="button"
                                onClick={() => {
                                  setPicked(drug);
                                  setProblem(false);
                                }}
                                className="flex min-h-11 w-full items-center rounded-lg border border-border px-3.5 text-left hover:bg-muted"
                              >
                                {drugName(drug)}
                              </button>
                            )}
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
        <Alert variant="caution">
          <AlertTitle>{words.forGood}</AlertTitle>
          <AlertDescription>{words.forGoodHelp}</AlertDescription>
        </Alert>
      </Work>
      <Foot>
        <WriteProblem state={state} />
        <div className="flex flex-wrap gap-3">
          <Button className="flex-[1_1_300px]" disabled={state.kind === "sending"} onClick={press}>
            {state.kind === "sending" ? words.sending : state.kind === "no_answer" ? words.tryAgain : words.press}
          </Button>
        </div>
      </Foot>
    </section>
  );
}
