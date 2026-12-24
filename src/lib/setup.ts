/**
 * The Setup desk (from the Rules board, unsketched): the hospital's details,
 * its triage points and clinics, and its stores, apart from the screens
 * that show them. A change sends only what the administrator changed, so
 * nothing another administrator saved meanwhile is put back. The API
 * decides the rest, and refuses.
 */
import type { paths } from "@/lib/api/schema";
import type { PricedItem } from "@/lib/prices";
import type { Category } from "@/lib/staff";
import type { Store } from "@/lib/stores";

import { ApiError, failureText } from "@/lib/api/refusal";
import { printedPhone } from "@/lib/phone";
import { en } from "@/strings/en";

type Json<Path extends keyof paths, Method extends "get" | "patch" | "post", Status extends number> = paths[Path][Method] extends { responses: { [S in Status]: { content: { "application/json": infer Body } } } } ? Body : never;
type BodyOf<Path extends keyof paths, Method extends "patch" | "post"> = paths[Path][Method] extends { requestBody: { content: { "application/json": infer Body } } } ? Body : never;

export type FacilityDetails = Json<"/facility", "get", 200>;
export type ServicePoint = Json<"/service-points", "get", 200>["servicePoints"][number];
export type FacilityBody = BodyOf<"/facility", "patch">;
export type PointBody = BodyOf<"/service-points/{id}", "patch">;
export type StoreBody = BodyOf<"/stores/{id}", "patch">;

/** The most a store's or service point's name holds, as the API takes it. */
export const NAME_MOST = 80;

/** The most the address holds: one line. */
export const ADDRESS_MOST = 200;

/** What a change comes to: nothing to send, something to put right first, or the body to send. */
export type Change<Body, Problems> = { kind: "nothing" } | { kind: "problems"; problems: Problems } | { kind: "change"; body: Body };

// ---------------------------------------------------------------------------
// The hospital's details
// ---------------------------------------------------------------------------

/** The phone and the address as typed; a field not typed in is left out, and follows the record. */
export interface FacilityEdits { phone?: string; address?: string }

/** The phone as the field shows it: as staff dial it, or empty. */
export function phoneShown(facility: Pick<FacilityDetails, "phone">): string {
  return facility.phone ? printedPhone(facility.phone) : "";
}

/**
 * The edits that still differ from the record, as typed: one typed back to
 * just what it is follows the record again. A space typed at the end is kept,
 * so more can be typed after it.
 */
export function facilityEditsLeft(facility: Pick<FacilityDetails, "phone" | "address">, edits: FacilityEdits): FacilityEdits {
  const left: FacilityEdits = {};
  if (edits.phone !== undefined && edits.phone !== phoneShown(facility))
    left.phone = edits.phone;
  if (edits.address !== undefined && edits.address !== (facility.address ?? ""))
    left.address = edits.address;
  return left;
}

/**
 * The change to send: each field typed in, an empty one cleared, and one
 * that differs only by spaces at its ends left out. The API decides whether
 * a phone number is one it recognises.
 */
export function facilityChange(facility: Pick<FacilityDetails, "phone" | "address">, edits: FacilityEdits): Change<FacilityBody, never> {
  const phone = edits.phone?.trim();
  const address = edits.address?.trim();
  const body: FacilityBody = {};
  if (phone !== undefined && phone !== phoneShown(facility))
    body.phone = phone || null;
  if (address !== undefined && address !== (facility.address ?? ""))
    body.address = address || null;
  return Object.keys(body).length === 0 ? { kind: "nothing" } : { kind: "change", body };
}

// ---------------------------------------------------------------------------
// Triage points and clinics
// ---------------------------------------------------------------------------

/** A point's changes as made; one not made is left out, and follows the record. */
export interface PointEdits {
  name?: string;
  feeItemId?: string | null;
  sensitive?: Category | null;
  emergency?: boolean;
}

type PointFields = Pick<ServicePoint, "name" | "kind" | "consultationItemId" | "sensitiveCategory" | "emergencyArea">;

/** The edits that still differ from the record, a name as typed, as for the hospital's details. */
export function pointEditsLeft(point: PointFields, edits: PointEdits): PointEdits {
  const left: PointEdits = {};
  if (edits.name !== undefined && edits.name !== point.name)
    left.name = edits.name;
  if (edits.feeItemId !== undefined && edits.feeItemId !== point.consultationItemId)
    left.feeItemId = edits.feeItemId;
  if (edits.sensitive !== undefined && edits.sensitive !== point.sensitiveCategory)
    left.sensitive = edits.sensitive;
  if (edits.emergency !== undefined && edits.emergency !== point.emergencyArea)
    left.emergency = edits.emergency;
  return left;
}

/** The point as the panel shows it: the record, with the edits left over it. */
export function pointShown(point: PointFields, edits: PointEdits): { name: string; feeItemId: string | null; sensitive: Category | null; emergency: boolean } {
  return {
    name: edits.name ?? point.name,
    feeItemId: edits.feeItemId !== undefined ? edits.feeItemId : point.consultationItemId,
    sensitive: edits.sensitive !== undefined ? edits.sensitive : point.sensitiveCategory,
    emergency: edits.emergency ?? point.emergencyArea,
  };
}

/** The change to send: only what differs from the record. A name left empty must be put right. */
export function pointChange(point: PointFields, edits: PointEdits): Change<PointBody, { name: true }> {
  const left = pointEditsLeft(point, edits);
  const name = left.name?.trim();
  if (name === point.name)
    delete left.name;
  if (Object.keys(left).length === 0)
    return { kind: "nothing" };
  if (name === "")
    return { kind: "problems", problems: { name: true } };
  const body: PointBody = {};
  if (left.name !== undefined)
    body.name = name;
  if (left.feeItemId !== undefined)
    body.consultationItemId = left.feeItemId;
  if (left.sensitive !== undefined)
    body.sensitiveCategory = left.sensitive;
  if (left.emergency !== undefined)
    body.emergencyArea = left.emergency;
  return { kind: "change", body };
}

/** A new triage point or clinic, as typed. */
export interface NewPointDraft { name: string; kind: ServicePoint["kind"] | null }

export function newPointChecked(draft: NewPointDraft): { problems: { name?: true; kind?: true } } | { body: { name: string; kind: ServicePoint["kind"] } } {
  const name = draft.name.trim();
  const problems = { ...(name === "" ? { name: true as const } : {}), ...(draft.kind === null ? { kind: true as const } : {}) };
  if (problems.name || problems.kind)
    return { problems };
  return { body: { name, kind: draft.kind! } };
}

/** The points in use, triage first, as the API lists them, and those retired. */
export function pointsListed(points: readonly ServicePoint[]): { inUse: ServicePoint[]; retired: ServicePoint[] } {
  return { inUse: points.filter(point => point.isActive), retired: points.filter(point => !point.isActive) };
}

/**
 * Whether a triage point may be added or used again. A new visit joins the
 * one triage point in use: with two, the API knows of no default, and visits
 * would join no queue. So a second is not offered while one is in use.
 */
export function triageInUse(points: readonly Pick<ServicePoint, "id" | "kind" | "isActive">[], except?: string): boolean {
  return points.some(point => point.kind === "triage" && point.isActive && point.id !== except);
}

/** The clinic marked as the emergency area, other than `id`: the API allows one, retired or not. */
export function otherEmergencyArea<Point extends Pick<ServicePoint, "id" | "emergencyArea">>(points: readonly Point[], id: string): Point | null {
  return points.find(point => point.emergencyArea && point.id !== id) ?? null;
}

/**
 * The fees a clinic may charge: the consultation items in use, by name, and
 * those `kept` (the one it charges now and the one chosen), though they be
 * retired: the one charged now is still shown, and can be chosen back.
 */
export function feeChoices(items: readonly PricedItem[], ...kept: (string | null)[]): PricedItem[] {
  const offered = items.filter(item => item.category === "consultation" && (item.isActive || kept.includes(item.id)));
  return offered.sort((a, b) => a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------
// Stores
// ---------------------------------------------------------------------------

/** The stores in use, by name as the API lists them, and those retired. */
export function storesListed(stores: readonly Store[]): { inUse: Store[]; retired: Store[] } {
  return { inUse: stores.filter(store => store.isActive), retired: stores.filter(store => !store.isActive) };
}

/**
 * Whether a pharmacy store is in use, other than `except`. The pharmacy's
 * desks work with the one in use, so a second is not offered.
 */
export function pharmacyInUse(stores: readonly Pick<Store, "id" | "kind" | "isActive">[], except?: string): boolean {
  return stores.some(store => store.kind === "pharmacy" && store.isActive && store.id !== except);
}

/** A store's new name, once it differs from the record. A name left empty must be put right. */
export function storeChange(store: Pick<Store, "name">, typed: string | undefined): Change<StoreBody, { name: true }> {
  if (typed === undefined || typed.trim() === store.name)
    return { kind: "nothing" };
  if (typed.trim() === "")
    return { kind: "problems", problems: { name: true } };
  return { kind: "change", body: { name: typed.trim() } };
}

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

/**
 * A refusal in words. A field the API found not valid is named, as the form
 * cannot know which phone numbers the API recognises; anything else is said
 * as `failureText` says it.
 */
export function setupRefusal(error: unknown): string {
  if (error instanceof ApiError && error.refusal.kind === "invalid") {
    const paths = error.refusal.issues.map(issue => issue.path.split(".")[0]);
    if (paths.includes("phone"))
      return en.setup.facility.phoneProblem;
    if (paths.includes("address"))
      return en.setup.facility.addressProblem;
    if (paths.includes("name"))
      return en.setup.nameProblem;
  }
  return failureText(error);
}
