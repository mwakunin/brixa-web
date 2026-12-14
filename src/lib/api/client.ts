import createClient, { type Middleware } from "openapi-fetch";

import { API_URL } from "@/lib/env";
import { chosenFacilityId } from "@/lib/facility";

import { apiTime } from "./clock";
import { IDEMPOTENCY_HEADER, keyFacility } from "./repeat-safe";
import type { paths } from "./schema";

/**
 * The one way this app talks to the API.
 *
 * Paths, parameters, bodies and responses are typed from `schema.d.ts`, which
 * is generated from the API's own OpenAPI document (`pnpm codegen`) and never
 * edited by hand: a contract change shows up as a type error here, not as a
 * surprise at a service point.
 *
 *   const { data, error, response } = await api.GET("/patients/{id}", { params: { path: { id } } });
 *
 * `error` is the API's body for a refusal; `refusalOf` (./refusal) turns it
 * into what the screen should say.
 */
export const FACILITY_HEADER = "X-Facility-Id";

/**
 * Names the facility on every request that has not named one itself: for a
 * write under a key, the facility its action was made at, so a resend or a
 * later step never goes to another the tab has moved to meanwhile; else the
 * one this tab is working in.
 */
export const facilityHeader: Middleware = {
  onRequest({ request }) {
    if (request.headers.has(FACILITY_HEADER))
      return request;
    const key = request.headers.get(IDEMPOTENCY_HEADER);
    const facilityId = (key === null ? null : keyFacility(key)) ?? chosenFacilityId();
    if (facilityId)
      request.headers.set(FACILITY_HEADER, facilityId);
    return request;
  },
};

/** When each request was sent, for what its answer says of the API's time. */
const sentAt = new WeakMap<Request, ReturnType<typeof apiTime.sent>>();

/** Learns the API's time from every answer (`clock.ts`). */
export const timeKept: Middleware = {
  onRequest({ request }) {
    sentAt.set(request, apiTime.sent());
  },
  onResponse({ request, response }) {
    const sent = sentAt.get(request);
    if (sent !== undefined)
      apiTime.answered(response.headers.get("date"), sent);
  },
};

/**
 * An operation as a screen calls it: the API requires the facility header on
 * every tenant route, and `facilityHeader` adds it, so a call need not.
 */
type FacilityAdded<Operation> = Operation extends { parameters: { header: infer Header } }
  ? Omit<Operation, "parameters"> & {
    parameters: Omit<Operation["parameters"], "header"> & { header?: Omit<Header, "x-facility-id"> & { "x-facility-id"?: string } };
  }
  : Operation;

type ClientPaths = { [Path in keyof paths]: { [Method in keyof paths[Path]]: FacilityAdded<paths[Path][Method]> } };

export const api = createClient<ClientPaths>({
  baseUrl: API_URL,
  // The session is a cookie the API set; it is sent on every call.
  credentials: "include",
});

api.use(facilityHeader, timeKept);
