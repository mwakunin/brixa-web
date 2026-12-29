"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import type { MyFacility } from "@/lib/facility";
import type { ImageKind, Picture as Chosen } from "@/lib/facility-images";
import type { FacilityDetails } from "@/lib/setup";

import { Foot, HowItWorks, Work } from "@/components/desk-panel";
import { FacilityPicture, Picture } from "@/components/facility-picture";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { WriteProblem } from "@/components/write-problem";
import { myFacilitiesKey } from "@/hooks/use-my-facilities";
import { sentBody, useOnceDone, useRepeatSafe } from "@/hooks/use-repeat-safe";
import { facilityKey } from "@/hooks/use-setup";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/refusal";
import { IDEMPOTENCY_HEADER, putAnswer, waitingIn } from "@/lib/api/repeat-safe";
import { documentFailureText, documentTab, openPdf } from "@/lib/documents";
import { base64Of, imageInUse, readPicture } from "@/lib/facility-images";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

/** Saving a picture, or taking it off with none, as an action. */
const saveImage = (kind: ImageKind) => `setup:image:${kind}`;

interface Saving { picture: Chosen | null }

/** How a picture is shown here: a logo as large as it prints, a letterhead across the panel as it runs across the page. */
const SHOWN: Record<ImageKind, string> = {
  logo: "h-24 w-auto max-w-[240px]",
  letterhead: "h-auto max-h-48 w-full max-w-[800px]",
};

/**
 * The hospital's logo or its letterhead: the one in use, another chosen from
 * the computer, a made-up receipt to see how it prints, and saving it. One
 * picture at a time, so the panel has one main button.
 */
export function ImagePanel({ kind, facility }: { kind: ImageKind; facility: FacilityDetails }) {
  const words = en.setup.images[kind];
  const shared = en.setup.images;
  const queryClient = useQueryClient();
  const id = useId();
  const head = useRef<HTMLHeadingElement>(null);
  const field = useRef<HTMLInputElement>(null);
  // The file chosen last: one before it, read more slowly, is not put in its place.
  const last = useRef<File>(null);
  const [picked, setPicked] = useState<Chosen | null>(() => sentBody<Saving>(saveImage(kind))?.picture ?? null);
  const [problem, setProblem] = useState<string | null>(null);
  const [sample, setSample] = useState<{ opening: boolean; problem: string | null }>({ opening: false, problem: null });
  // A picture chosen since the last press: what that press came to is no longer said, as it was about another.
  const [chosenSince, setChosenSince] = useState(false);
  useEffect(() => head.current?.focus(), []);

  const save = useRepeatSafe<Saving, { facility: FacilityDetails; off: boolean }>(saveImage(kind), async ({ key, body }, signal) => {
    const saved = await unwrap(api.PUT("/facility/images/{kind}", { params: { path: { kind } }, body: { file: body.picture && base64Of(body.picture) }, headers: { [IDEMPOTENCY_HEADER]: key }, signal }));
    await putAnswer<FacilityDetails>(queryClient, key, facilityKey, saved);
    // The header above every desk shows the logo from this list.
    await putAnswer<MyFacility[]>(queryClient, key, myFacilitiesKey, mine => mine?.map(one => (one.id === saved.id ? { ...one, logoId: saved.logoId } : one)));
    return { facility: saved, off: body.picture === null };
  });
  const { state } = save;
  const waiting = waitingIn(state);
  const held = waiting !== null || state.kind === "sending";
  const inUse = imageInUse(facility, kind);
  useOnceDone(state, ({ off }) => {
    if (off)
      return;
    setPicked(null);
    // The field would go on naming the file, as if it were still to be saved.
    if (field.current)
      field.current.value = "";
  });

  async function choose(file: File | undefined) {
    if (!file)
      return;
    last.current = file;
    setChosenSince(true);
    setPicked(null);
    setProblem(null);
    setSample({ opening: false, problem: null });
    const read = await readPicture(kind, file);
    if (last.current !== file)
      return;
    setPicked(read);
    setProblem(read ? null : shared.notAPicture);
  }

  async function seeSample(picture: Chosen) {
    const tab = documentTab();
    setSample({ opening: true, problem: null });
    const failed = await openPdf(() => api.POST("/facility/images/{kind}/sample", { params: { path: { kind } }, body: { file: base64Of(picture) }, parseAs: "blob" }), tab).then(() => null, documentFailureText);
    setSample({ opening: false, problem: failed && shared.sampleFailed(failed) });
  }

  function send(body: Saving) {
    setChosenSince(false);
    void save.press(body);
  }

  function press() {
    if (waiting) {
      send(waiting.body);
    }
    else if (picked) {
      send({ picture: picked });
    }
    else {
      setProblem(problem ?? shared.chooseFirst);
      field.current?.focus();
    }
  }

  const done = state.kind === "done" && !chosenSince ? state.result : null;

  return (
    <section aria-label={words.title} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-none flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-secondary px-6 py-3.5">
        <h1 ref={head} tabIndex={-1} className="text-name font-bold">{words.title}</h1>
        <span className="text-lg text-secondary-foreground">{facility.name}</span>
      </div>
      <Work>
        <p>{words.help}</p>
        <section aria-labelledby={`${id}-now`} className="flex flex-col items-start gap-2">
          <h2 id={`${id}-now`} className="text-lg font-semibold">{shared.now}</h2>
          {inUse
            ? (
                <>
                  <FacilityPicture key={inUse} id={inUse} alt={words.alt(facility.name)} className={cn("rounded border border-border p-2", SHOWN[kind])} />
                  <Button variant="quiet" disabled={held} onClick={() => send({ picture: null })}>{words.takeOff}</Button>
                </>
              )
            : <p className="text-muted-foreground">{words.none}</p>}
        </section>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={id} className="font-semibold">{inUse ? shared.chooseAnother : shared.choose}</label>
          <input
            ref={field}
            id={id}
            type="file"
            accept="image/png,image/jpeg"
            disabled={held}
            aria-describedby={[`${id}-hint`, problem && `${id}-problem`].filter(Boolean).join(" ")}
            aria-invalid={problem ? true : undefined}
            onClick={(event) => {
              // Emptied as it is pressed, so the same file corrected is chosen again.
              event.currentTarget.value = "";
            }}
            onChange={event => void choose(event.target.files?.[0])}
            className={cn("min-h-12 w-full max-w-[640px] min-w-0 rounded-lg border border-input bg-card px-3 py-2.5 text-base text-foreground file:mr-3 file:rounded file:border file:border-input file:bg-muted file:px-3 file:font-semibold disabled:bg-muted", problem && "border-2 border-problem-foreground")}
          />
          <p id={`${id}-hint`} className="text-sm text-muted-foreground">{words.hint}</p>
          {problem && <p id={`${id}-problem`} data-problem className="text-sm font-semibold text-problem-foreground">{problem}</p>}
        </div>
        {picked && (
          <section aria-labelledby={`${id}-chosen`} className="flex flex-col items-start gap-2">
            <h2 id={`${id}-chosen`} className="text-lg font-semibold break-all">{shared.chosen(picked.name)}</h2>
            <Picture url={picked.url} alt={shared.chosenAlt} className={cn("rounded border border-border p-2", SHOWN[kind])} />
            <Button variant="quiet" disabled={sample.opening} onClick={() => void seeSample(picked)}>{sample.opening ? shared.sampleOpening : shared.sample}</Button>
            {sample.problem && (
              <Alert variant="problem">
                <AlertDescription>{sample.problem}</AlertDescription>
              </Alert>
            )}
          </section>
        )}
        <HowItWorks lines={words.howItWorks} />
      </Work>
      <Foot>
        {!chosenSince && <WriteProblem state={state} />}
        {done && (
          <Alert variant="done">
            <AlertDescription>{done.off ? words.takenOff : words.saved}</AlertDescription>
          </Alert>
        )}
        <Button className="w-full" disabled={state.kind === "sending"} onClick={press}>
          {state.kind === "sending" ? en.setup.saving : state.kind === "no_answer" ? en.setup.tryAgain : words.save}
        </Button>
        <p className="text-sm text-muted-foreground">{en.setup.keptLine}</p>
      </Foot>
    </section>
  );
}
