"use client";

import { useState } from "react";

import type { ImageKind } from "@/lib/facility-images";
import type { MpesaSettings } from "@/lib/mpesa-setup";
import type { PricedItem } from "@/lib/prices";
import type { FacilityDetails, ServicePoint } from "@/lib/setup";
import type { Store } from "@/lib/stores";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Part, Row } from "@/components/work-list";
import { usePriceList, useServicePoints } from "@/hooks/use-desk";
import { sentBody } from "@/hooks/use-repeat-safe";
import { useAllStores, useFacilityDetails, useMpesaSettings } from "@/hooks/use-setup";
import { failureText } from "@/lib/api/refusal";
import { imageInUse } from "@/lib/facility-images";
import { printedPhone } from "@/lib/phone";
import { pharmacyInUse, pointsListed, storesListed, triageInUse } from "@/lib/setup";
import { en } from "@/strings/en";

import { FacilityPanel } from "./facility-panel";
import { ImagePanel } from "./image-panel";
import { MpesaPanel, SAVE_MPESA } from "./mpesa-panel";
import { ADD_POINT, NewPointForm } from "./new-point-form";
import { ADD_STORE, NewStoreForm } from "./new-store-form";
import { PointPanel } from "./point-panel";
import { StorePanel } from "./store-panel";

const words = en.setup;

/** The hospital's pictures, in the list's order. */
const IMAGES: ImageKind[] = ["logo", "letterhead"];

/** What the desk has on the right. */
type Chosen
  = | { kind: "facility" }
    | { kind: "image"; image: ImageKind }
    | { kind: "mpesa" }
    /** `added` when it was opened by being added, for its panel to say so. */
    | { kind: "point"; id: string; added?: true }
    | { kind: "store"; id: string; added?: true }
    | { kind: "newPoint" }
    | { kind: "newStore" }
    | null;

/**
 * The Setup desk, the administrator's (from the Rules board, unsketched): on
 * the left the hospital, its logo and letterhead and its M-Pesa paybill, its triage points and clinics, its
 * stores, and those no longer in use; on the right the one opened, or one being added.
 * The API checks every call: the desk is listed for the administrator alone.
 */
export function SetupDesk() {
  const facility = useFacilityDetails();
  const mpesa = useMpesaSettings();
  const points = useServicePoints();
  const stores = useAllStores();
  const prices = usePriceList();
  // A form left waiting for its answer, or refused with no screen showing it, is shown again for its Try again.
  // One added while away is not: its form would offer to add another, and the list shows the one added.
  const [chosen, setChosen] = useState<Chosen>(() => (sentBody(ADD_POINT) !== null ? { kind: "newPoint" } : sentBody(ADD_STORE) !== null ? { kind: "newStore" } : sentBody(SAVE_MPESA) !== null ? { kind: "mpesa" } : null));

  const failed = facility.error ?? mpesa.error ?? points.error ?? stores.error ?? prices.error;
  const reading = (facility.isPending || mpesa.isPending || points.isPending || stores.isPending) && failed === null;
  const allPoints = points.data ?? [];
  const allStores = stores.data ?? [];
  const pointList = pointsListed(allPoints);
  const storeList = storesListed(allStores);
  const items = prices.data ?? null;
  const triageTaken = triageInUse(allPoints);
  // Each list's retired rows show once that list is read, whether or not the other one is.
  const retired = pointList.retired.length + storeList.retired.length;

  const openedPoint = chosen?.kind === "point" ? allPoints.find(point => point.id === chosen.id) : undefined;
  const openedStore = chosen?.kind === "store" ? allStores.find(store => store.id === chosen.id) : undefined;

  const pointRow = (point: ServicePoint) => (
    <Row
      key={point.id}
      chosen={point.id === openedPoint?.id}
      name={point.name}
      line={pointLine(point, items)}
      badges={point.isActive && <PointBadges point={point} />}
      action={words.open}
      actionLabel={words.openOne(point.name)}
      onChoose={() => setChosen({ kind: "point", id: point.id })}
    />
  );
  const storeRow = (store: Store) => (
    <Row
      key={store.id}
      chosen={store.id === openedStore?.id}
      name={store.name}
      line={store.isActive ? words.store.kinds[store.kind] : [words.store.kinds[store.kind], words.notInUse].join(" · ")}
      action={words.open}
      actionLabel={words.openOne(store.name)}
      onChoose={() => setChosen({ kind: "store", id: store.id })}
    />
  );
  const addButton = (pressed: boolean, label: string, open: () => void) => (
    <Button variant="quiet" aria-pressed={pressed} className="self-start aria-pressed:border-2 aria-pressed:border-selected aria-pressed:bg-selected-tint" onClick={open}>
      {label}
    </Button>
  );

  return (
    <main className="flex min-h-0 w-full flex-1 gap-5 px-6 py-4">
      <section aria-label={words.list} className="flex min-h-0 w-[300px] shrink-0 flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-card p-5 lg:w-[340px] xl:w-[360px] 2xl:w-[400px]">
        {facility.data && (
          <Part title={words.hospital} count={mpesa.data === undefined ? 3 : 4}>
            <Row
              chosen={chosen?.kind === "facility"}
              name={facility.data.name}
              line={facilityLine(facility.data)}
              action={words.open}
              actionLabel={words.openOne(facility.data.name)}
              onChoose={() => setChosen({ kind: "facility" })}
            />
            {IMAGES.map(image => (
              <Row
                key={image}
                chosen={chosen?.kind === "image" && chosen.image === image}
                name={words.images[image].title}
                line={imageInUse(facility.data, image) ? words.images.rowInUse : words.images.rowNone}
                action={words.open}
                actionLabel={words.openOne(words.images[image].title)}
                onChoose={() => setChosen({ kind: "image", image })}
              />
            ))}
            {mpesa.data !== undefined && (
              <Row
                chosen={chosen?.kind === "mpesa"}
                name={words.mpesa.title}
                line={mpesaLine(mpesa.data)}
                action={words.open}
                actionLabel={words.openOne(words.mpesa.title)}
                onChoose={() => setChosen({ kind: "mpesa" })}
              />
            )}
          </Part>
        )}
        {points.data && (
          <>
            <Part title={words.points} count={pointList.inUse.length}>
              {pointList.inUse.map(pointRow)}
            </Part>
            {!triageTaken && <p className="text-sm font-semibold">{words.noTriage}</p>}
            {/* Setup offers no second, but the API allows one: with two, the API knows of no default. */}
            {pointList.inUse.filter(point => point.kind === "triage").length > 1 && <p className="text-sm font-semibold">{words.twoTriage}</p>}
            {!pointList.inUse.some(point => point.kind === "consultation") && <p className="text-sm font-semibold">{words.noClinic}</p>}
            {addButton(chosen?.kind === "newPoint", triageTaken ? words.addClinic : words.addPoint, () => setChosen({ kind: "newPoint" }))}
          </>
        )}
        {stores.data && (
          <>
            <Part title={words.stores} count={storeList.inUse.length}>
              {storeList.inUse.map(storeRow)}
            </Part>
            {!pharmacyInUse(allStores) && (
              <>
                <p className="text-sm font-semibold">{words.noPharmacy}</p>
                {addButton(chosen?.kind === "newStore", words.addPharmacy, () => setChosen({ kind: "newStore" }))}
              </>
            )}
          </>
        )}
        {retired > 0 && (
          <Part title={words.retired} count={retired}>
            {pointList.retired.map(pointRow)}
            {storeList.retired.map(storeRow)}
          </Part>
        )}
        {reading && <p role="status" className="text-muted-foreground">{words.checking}</p>}
        {failed !== null && (
          <Alert variant="problem">
            <AlertDescription>{words.readFailed(failureText(failed))}</AlertDescription>
            <Button
              variant="link"
              className="self-start"
              onClick={() => {
                void facility.refetch();
                void mpesa.refetch();
                void points.refetch();
                void stores.refetch();
                void prices.refetch();
              }}
            >
              {en.errors.tryAgain}
            </Button>
          </Alert>
        )}
      </section>
      {chosen?.kind === "newPoint" && points.data
        ? <NewPointForm triageTaken={triageTaken} onAdded={(point: ServicePoint) => setChosen({ kind: "point", id: point.id, added: true })} />
        : chosen?.kind === "newStore"
          ? <NewStoreForm onAdded={(store: Store) => setChosen({ kind: "store", id: store.id, added: true })} />
          : chosen?.kind === "facility" && facility.data
            ? <FacilityPanel facility={facility.data} />
            : chosen?.kind === "image" && facility.data
              ? <ImagePanel key={chosen.image} kind={chosen.image} facility={facility.data} />
              : chosen?.kind === "mpesa" && mpesa.data !== undefined
                ? <MpesaPanel settings={mpesa.data} />
                : openedPoint
                  ? <PointPanel key={openedPoint.id} point={openedPoint} added={chosen?.kind === "point" && chosen.added === true} points={allPoints} items={items} itemsFailed={prices.error !== null} onOpen={id => setChosen({ kind: "point", id })} />
                  : openedStore
                    ? <StorePanel key={openedStore.id} store={openedStore} added={chosen?.kind === "store" && chosen.added === true} stores={allStores} />
                    : <Empty />}
    </main>
  );
}

/** The hospital's phone and address, as the list says them. */
function facilityLine(facility: FacilityDetails): string {
  const known = [facility.phone && printedPhone(facility.phone), facility.address].filter(Boolean);
  return known.length > 0 ? known.join(" · ") : words.facility.noDetails;
}

/** Whether M-Pesa is connected, and by which paybill. */
function mpesaLine(settings: MpesaSettings | null): string {
  if (!settings)
    return words.mpesa.rowNone;
  return settings.urlsRegisteredAt === null ? words.mpesa.rowNotYet(settings.shortcode) : words.mpesa.rowConnected(settings.shortcode);
}

/** A point's kind, a clinic's fee, and who waits there, when anyone does. */
function pointLine(point: ServicePoint, items: readonly PricedItem[] | null): string {
  const kind = words.point.kinds[point.kind];
  if (!point.isActive)
    return [kind, words.notInUse].join(" · ");
  const fee = point.kind !== "consultation"
    ? null
    : point.consultationItemId === null
      ? words.point.noFee
      : items?.find(item => item.id === point.consultationItemId)?.name ?? null;
  const waiting = point.waiting > 0 ? words.waiting(point.waiting) : null;
  return [kind, fee, waiting].filter(Boolean).join(" · ");
}

function PointBadges({ point }: { point: ServicePoint }) {
  return (
    <>
      {point.emergencyArea && <Badge kind="desk">{words.point.emergency}</Badge>}
      {point.sensitiveCategory && <Badge kind="desk">{words.point.privateBadge(en.staffDesk.member.categories[point.sensitiveCategory])}</Badge>}
    </>
  );
}

function Empty() {
  return (
    <section aria-label={words.nothingChosen} className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-border bg-card p-6 text-center">
      <h1 className="text-title font-bold">{words.nothingChosen}</h1>
      <p className="max-w-[460px] text-secondary-foreground">{words.nothingChosenHelp}</p>
    </section>
  );
}
