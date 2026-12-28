"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useCallback, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { useKeptDraft } from "@/hooks/use-kept-draft";
import { patientKey } from "@/hooks/use-patients";
import { sentBody } from "@/hooks/use-repeat-safe";
import { idParam } from "@/lib/navigation";
import { type FoundPatient, opNumberOf, type PatientRecord } from "@/lib/patients";
import { emptyDraft, namesFromSearch, type RegistrationDraft } from "@/lib/registration";
import { en } from "@/strings/en";

import { BookedToday } from "./booked-today";
import { OpenVisits } from "./open-visits";
import { type Arrival, PatientPanel } from "./patient-panel";
import { PatientSearch } from "./patient-search";
import { REGISTER, type Registering, RegisterPatient, type Then } from "./register-patient";

/**
 * The front desk: who to find on the left, the patient in front of you on
 * the right, and one dark button that starts their visit. Registering a new
 * patient takes the whole desk until they are registered, and so does the
 * list of visits still open at closing.
 *
 * The patient chosen is in the address as an id, so a reload or a slow
 * connection's retry comes back to them; registering is `?new`, and the
 * list at closing `?closing`, so the browser's Back leaves them. What was typed, in the search or the form, is
 * never in the address. The form is kept until the patient is registered:
 * going back to the search, or to another desk or page, and returning finds
 * it as it was left. The search is kept while the desk is open.
 */
export function FrontDesk() {
  const params = useSearchParams();
  const patientId = idParam(params.get("patient"));
  const registering = params.has("new");
  const closing = params.has("closing");
  const [term, setTerm] = useState("");
  // The search's own row for the patient chosen, shown while their record opens.
  const [chosen, setChosen] = useState<FoundPatient | null>(null);
  // The row chosen when it was marked as the same person as the record that opened instead: for its mark to be undone.
  const [foundAs, setFoundAs] = useState<FoundPatient | null>(null);
  // A registration still waiting for its answer, or refused while the desk was left, shows its form as it was sent.
  const { draft, change: changeDraft, clear: clearDraft } = useKeptDraft<RegistrationDraft>(REGISTER, () => sentBody<Registering>(REGISTER)?.draft ?? emptyDraft);
  // A patient just registered, with what the clerk asked to follow.
  const [arrival, setArrival] = useState<(Arrival & { patientId: string }) | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const queryClient = useQueryClient();

  // Opening a patient is asking to see them now: what was read before shows while their record and visits are read again.
  const open = useCallback((id: string, row: FoundPatient | null) => {
    void queryClient.invalidateQueries({ queryKey: patientKey(id) });
    setChosen(row);
    setFoundAs(null);
    setArrival(null);
    window.history.replaceState(null, "", `?patient=${id}`);
  }, [queryClient]);

  // A record marked as the same person as another leads to the one kept, whose row this is not; it says which was chosen.
  function choose(patient: FoundPatient) {
    if (patient.sameAs) {
      open(patient.sameAs.id, null);
      setFoundAs(patient);
    }
    else {
      open(patient.id, patient);
    }
  }

  // A visit or a check-in refused for a record marked as the same person opens the one kept.
  const openKept = useCallback((id: string) => open(id, null), [open]);
  // The record chosen, marked as the same person as the one that opened instead, opened after all: its mark is undone there.
  const openMarked = useCallback((marked: FoundPatient) => open(marked.id, marked), [open]);

  function findNext() {
    setTerm("");
    setChosen(null);
    setFoundAs(null);
    setArrival(null);
    window.history.replaceState(null, "", window.location.pathname);
    searchInput.current?.focus();
  }

  function startRegistering() {
    // A search that found nobody was most often for the name: the form starts with it, kept only once something is typed.
    if (draft === emptyDraft)
      clearDraft({ ...emptyDraft, ...namesFromSearch(term) });
    window.history.pushState(null, "", "?new");
  }

  const registered = useCallback((record: PatientRecord, then: Then) => {
    clearDraft(emptyDraft);
    setTerm("");
    setChosen(null);
    setArrival({ patientId: record.id, registeredAs: opNumberOf(record) ?? "", then });
    window.history.replaceState(null, "", `?patient=${record.id}`);
  }, [clearDraft]);

  // Once sent, the visit asked for on registering is not sent again, whatever is shown again.
  const arrivalSent = useCallback(() => setArrival(known => known && { ...known, then: null }), []);

  function openFound(patient: FoundPatient) {
    clearDraft(emptyDraft);
    choose(patient);
  }

  if (closing)
    return <OpenVisits onBack={() => window.history.replaceState(null, "", window.location.pathname)} />;

  if (registering) {
    return (
      <RegisterPatient
        draft={draft}
        onDraft={next => changeDraft(() => next)}
        onBack={() => window.history.replaceState(null, "", window.location.pathname)}
        onRegistered={registered}
        onOpen={openFound}
      />
    );
  }

  return (
    <main className="flex min-h-0 w-full flex-1 gap-5 px-6 py-4">
      {/* Who to find, and who is booked: a column that scrolls on its own. */}
      <div className="flex min-h-0 w-[300px] shrink-0 flex-col gap-4 overflow-y-auto lg:w-[340px] xl:w-[380px] 2xl:w-[440px]">
        <PatientSearch inputRef={searchInput} term={term} onTerm={setTerm} chosenId={patientId} onChoose={choose} onRegister={startRegistering} />
        <BookedToday onOpenKept={openKept} />
        <Button variant="quiet" className="self-start" onClick={() => window.history.pushState(null, "", "?closing")}>{en.leftUnseen.closing.link}</Button>
      </div>
      {patientId
        ? (
            <PatientPanel
              key={patientId}
              id={patientId}
              found={chosen?.id === patientId ? chosen : null}
              foundAs={foundAs}
              arrival={arrival?.patientId === patientId ? arrival : null}
              onArrivalSent={arrivalSent}
              onNext={findNext}
              onOpenKept={openKept}
              onOpenMarked={openMarked}
            />
          )
        : (
            <section aria-label={en.frontDesk.patient} className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-border bg-card p-6 text-center">
              <h1 className="text-title font-bold">{en.frontDesk.nobodyChosen}</h1>
              <p className="max-w-[420px] text-secondary-foreground">{en.frontDesk.nobodyChosenHelp}</p>
            </section>
          )}
    </main>
  );
}
