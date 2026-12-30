/**
 * The staff app's flows, walked in a real browser against the running API:
 * how a screen is checked to behave, as `pnpm screens` checks how it looks
 * (CLAUDE.md §7).
 *
 *   pnpm flows                        # every flow
 *   pnpm flows sign-in picker         # some, by name
 *
 * Needs the app (`pnpm dev`) and the API with its development seed
 * (`pnpm db:seed` in brixa-api), on this machine, and the machine's Chromium
 * (`CHROMIUM_PATH`, else /usr/bin/chromium). Reads the app's .env files as
 * `next dev` does; a value set in the shell wins.
 *
 * Emails: the development API keeps each email it would have sent as a file
 * in its `.dev-mail/` folder; flows read invitation and reset links from
 * there (`DEV_MAIL_DIR`, else ../api/.dev-mail beside this repository).
 *
 * Data: flows sign in as seeded staff, and as the seeded Brixa support
 * account, without changing them, and invite
 * made-up people (`flows-…@sample-hospital.test`) into the dev database,
 * who set up two-step sign-in and whose passwords the reset flow changes. A
 * re-seed clears them.
 *
 * Codes: every sign-in asks for a code after the password. Seeded staff share
 * the development authenticator, whose code the flows work out
 * (`dev-code.mts`); a made-up person's comes from the setup key they were
 * shown.
 *
 * Rate limits: the development API counts every browser request as one
 * address. It allows 10 sign-in and password requests a minute, which a full
 * run exceeds, so the run keeps count, across runs too, and waits for room
 * before a step that needs it, saying so. Codes have their own, looser limit,
 * and are not counted. It also allows 10 sign-ins per account and 10
 * invitation answers every 15 minutes; one run uses half of the second, so
 * two runs fit in 15 minutes. A step that still meets a limit says how long
 * to wait.
 *
 * Exits 1 if any step of any flow fails, naming the flow and the step.
 */
import type { APIRequestContext, APIResponse, Browser, BrowserContext, Locator, Page, Request as PageRequest, Response as PageResponse, Route } from "playwright-core";

import { readFileSync, writeFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import nextEnv from "@next/env";
import path from "node:path";
import { chromium, request } from "playwright-core";

import { DEV_TOTP_SECRET, keyBytes, totp, wrongCode } from "./dev-code.mts";

// The app's own settings, read by Next's own loader as `next dev` reads them: the same files in the same
// order, `$NAME` references expanded, and a value set in the shell winning over them all.
nextEnv.loadEnvConfig(path.resolve(import.meta.dirname, ".."), true, { info: () => {}, error: console.error });

const APP_URL = process.env.APP_URL ?? "http://localhost:3000";
const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:9999";
const SEED_PASSWORD = process.env.SEED_PASSWORD ?? "brixa-dev-password";
const DEV_MAIL_DIR = process.env.DEV_MAIL_DIR ?? path.resolve(import.meta.dirname, "../../api/.dev-mail");
const RUN = Date.now().toString(36);

const seeded = (desk: string) => `${desk}@sample-hospital.test`;
const madeUp = (what: string) => `flows-${RUN}-${what}@sample-hospital.test`;

// ---------------------------------------------------------------------------
// Running a flow
// ---------------------------------------------------------------------------

/** The API's rate limit, as last seen by any browser or request in this run: undefined until it answers 429. */
let rateLimited: string | null | undefined;

const limitMessage = (retryAfter: string | null) => `the API's rate limit was reached: wait ${retryAfter ? `${retryAfter} s` : "a few minutes"} and run again`;

/** The API's own limit on sign-in and password requests from one address, less one in hand. Codes are limited apart. */
const AUTH_POSTS_PER_MINUTE = 9;

/**
 * The sign-in and password requests of the last minute. They are kept between
 * runs, in the system's temp folder, so a run started straight after another
 * waits for room rather than meeting the limit. Requests made by hand in a
 * browser are not counted.
 */
const AUTH_POSTS_FILE = path.join(tmpdir(), "brixa-flows-auth-posts.json");
const authPosts: number[] = (() => {
  try {
    return (JSON.parse(readFileSync(AUTH_POSTS_FILE, "utf8")) as number[]).filter(at => Date.now() - at < 60_000).sort((a, b) => a - b);
  }
  catch {
    return [];
  }
})();

/** Notes a sign-in or password request sent to the API, by any browser or request in this run. */
function noteAuthPost(): void {
  authPosts.push(Date.now());
  try {
    writeFileSync(AUTH_POSTS_FILE, JSON.stringify(authPosts));
  }
  catch {
    // Not kept: a run straight after this one may meet the limit, and will say so.
  }
}

/** Waits, if need be, until `needed` more sign-in or password requests fit in the API's minute. */
async function authRoom(needed: number): Promise<void> {
  for (;;) {
    const now = Date.now();
    while (authPosts.length > 0 && now - authPosts[0] >= 60_000)
      authPosts.shift();
    if (authPosts.length + needed <= AUTH_POSTS_PER_MINUTE)
      return;
    const wait = 60_000 - (now - authPosts[authPosts.length + needed - AUTH_POSTS_PER_MINUTE - 1]) + 250;
    console.log(`      … waiting ${Math.ceil(wait / 1000)} s for room under the API's rate limit`);
    await new Promise(resolve => setTimeout(resolve, wait));
  }
}

interface Flow {
  name: string;
  about: string;
  run: (browser: Browser, step: Step) => Promise<void>;
}

/** One step of a flow. Once a step has failed the rest are skipped, except clean-up, marked `always`. */
type Step = (label: string, check: () => Promise<void>, options?: { always?: boolean }) => Promise<void>;

/** A fresh browser, as a new person at a new desk would have, that notices the API's rate limit. */
async function freshContext(browser: Browser): Promise<{ context: BrowserContext }> {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  context.setDefaultTimeout(15_000);
  context.on("request", (sent) => {
    if (sent.method() === "POST" && sent.url().startsWith(`${API_URL}/api/auth/`) && !sent.url().startsWith(`${API_URL}/api/auth/two-factor/`))
      noteAuthPost();
  });
  context.on("response", (response) => {
    if (response.status() === 429 && response.url().startsWith(API_URL))
      rateLimited = response.headers()["retry-after"] ?? null;
  });
  return { context };
}

/**
 * Types a number key by key, as a person would, and checks the field took all
 * of it: a length limit cuts it short to another number, which is as valid.
 */
async function typeInFull(what: string, field: Locator, typed: string): Promise<void> {
  // Over what is there, as a person would.
  await field.press("ControlOrMeta+a");
  await field.pressSequentially(typed);
  expect(`${what}, in full`, await field.inputValue(), typed);
}

/** Fails a step with what was expected, and what was there. */
function expect(what: string, actual: unknown, wanted: unknown): void {
  if (JSON.stringify(actual) !== JSON.stringify(wanted))
    throw new Error(`${what}: expected ${JSON.stringify(wanted)}, got ${JSON.stringify(actual)}`);
}

/** What `waited` gives, or a failure naming `what` once `ms` pass with nothing: a step never waits for ever on a request held. */
async function within<T>(what: string, waited: Promise<T>, ms = 30_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, fail) => {
    timer = setTimeout(() => fail(new Error(`${what}: nothing came in ${ms / 1000} s`)), ms);
  });
  try {
    return await Promise.race([waited, late]);
  }
  finally {
    clearTimeout(timer);
  }
}

/**
 * The next GET from `on` that `call` matches is answered as the API has it now, but held back from the page until
 * `give` is called: a read under way while the page writes, bringing what was true before the write. `answered` waits
 * until the API has answered the read, for the write to come after it; `give` gives the answer to the page, waits until
 * the page has had it, and stops holding.
 */
async function holdRead(on: Page, call: (url: URL) => boolean): Promise<{ answered: () => Promise<void>; give: () => Promise<void> }> {
  let give!: () => void;
  const given = new Promise<void>((resolve) => {
    give = resolve;
  });
  let fetched!: () => void;
  const answered = new Promise<void>((resolve) => {
    fetched = resolve;
  });
  let ended: Promise<void> | null = null;
  await on.route(call, async (route) => {
    if (ended || route.request().method() !== "GET")
      return route.fallback();
    const held = route.request();
    ended = new Promise<void>((resolve) => {
      const done = (request: PageRequest) => {
        if (request === held)
          resolve();
      };
      on.on("requestfinished", done);
      on.on("requestfailed", done);
    });
    const answer = await route.fetch();
    fetched();
    await given;
    // The page may have stopped waiting for it.
    await route.fulfill({ response: answer }).catch(() => undefined);
  });
  return {
    answered: () => within("the read held, answered by the API", answered),
    give: async () => {
      if (!ended)
        throw new Error("the read to hold was never sent");
      give();
      await within("the read held, given to the page", ended);
      await on.unroute(call);
      // Long enough for the page to act on what it was given.
      await on.waitForTimeout(300);
    },
  };
}

interface Mail { to: string; subject: string; body: string; at: string }

/** What `find` finds in the newest email to `to` since `since` that has it, from the development API's mail folder. */
async function inEmail(to: string, since: number, what: string, find: (mail: Mail) => string | undefined): Promise<string> {
  for (let tries = 0; tries < 40; tries++) {
    let names: string[] = [];
    try {
      names = (await readdir(DEV_MAIL_DIR)).filter(name => name.endsWith(".json")).sort().reverse();
    }
    catch {
      // Not made yet: the API has kept no email so far.
    }
    for (const name of names) {
      const mail = JSON.parse(await readFile(path.join(DEV_MAIL_DIR, name), "utf8")) as Mail;
      if (Date.parse(mail.at) < since)
        break;
      const found = mail.to === to ? find(mail) : undefined;
      if (found)
        return found;
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(`no email to ${to} with ${what} in ${DEV_MAIL_DIR}. Is the API running in development, with no mail provider?`);
}

/** The newest link to `linkPath` emailed to `to` since `since`. */
function emailedLink(to: string, linkPath: string, since: number): Promise<string> {
  return inEmail(to, since, `a ${linkPath} link`, mail => mail.body.match(new RegExp(`https?://\\S+${linkPath}\\?token=[\\w-]+`))?.[0]);
}

async function fillSignIn(page: Page, email: string, password: string): Promise<void> {
  await page.goto(`${APP_URL}/sign-in`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

/**
 * Signs in: the password, then the code `secret` gives now, when the page
 * asks for one (someone who has not set up two-step sign-in is not asked).
 * Fails with what the page said, rather than with a wait that ran out.
 */
async function signInAs(page: Page, email: string, password: string, secret: string | Uint8Array = DEV_TOTP_SECRET): Promise<void> {
  await fillSignIn(page, email, password);
  const said = page.getByRole("alert").filter({ hasText: /\S/ }).first();
  const askedForCode = page.getByRole("heading", { name: "Enter your code" });
  const left = page.waitForURL(url => !url.pathname.startsWith("/sign-in"));
  await Promise.race([left, said.waitFor(), askedForCode.waitFor()]);
  if (await askedForCode.isVisible()) {
    await page.getByLabel("Code", { exact: true }).fill(totp(secret));
    await page.getByRole("button", { name: "Sign in" }).click();
    await Promise.race([left, said.waitFor()]);
  }
  if (new URL(page.url()).pathname.startsWith("/sign-in"))
    throw new Error(`signing in as ${email} was refused: ${await said.textContent()}`);
}

/** Signs a request context in through the API, as a browser elsewhere would: the password, then the code. */
async function apiSignIn(api: APIRequestContext, email: string, password: string, secret: string | Uint8Array = DEV_TOTP_SECRET): Promise<void> {
  await authRoom(1);
  noteAuthPost();
  const signedIn = await api.post(`${API_URL}/api/auth/sign-in/email`, { data: { email, password }, headers: { origin: APP_URL } });
  if (signedIn.status() === 429)
    rateLimited = signedIn.headers()["retry-after"] ?? null;
  expect(`signing in as ${email}`, signedIn.status(), 200);
  if ((await signedIn.json() as { twoFactorRedirect?: boolean }).twoFactorRedirect) {
    const verified = await api.post(`${API_URL}/api/auth/two-factor/verify-totp`, { data: { code: totp(secret) }, headers: { origin: APP_URL } });
    expect(`the code for ${email}`, verified.status(), 200);
  }
  sessions.set(email, await api.storageState());
}

/** The sessions signed in through the API so far in this run, by email. */
const sessions = new Map<string, Awaited<ReturnType<APIRequestContext["storageState"]>>>();

/**
 * A seeded member of staff at another computer, with the session an earlier
 * flow signed in, if one did: the API allows each account 10 sign-ins every
 * 15 minutes, and a full run is near that for the front desk.
 */
async function elsewhereAs(desk: string): Promise<APIRequestContext> {
  const known = sessions.get(seeded(desk));
  const api = await request.newContext(known ? { storageState: known } : {});
  if (known)
    return api;
  try {
    await apiSignIn(api, seeded(desk), SEED_PASSWORD);
    return api;
  }
  catch (error) {
    await api.dispose();
    throw error;
  }
}

/**
 * Has the seeded administrator invite `email`, from another computer whose
 * session never reaches the browser, and returns the invitation link.
 */
async function invite(email: string): Promise<string> {
  const since = Date.now();
  const admin = await request.newContext();
  try {
    await apiSignIn(admin, seeded("admin"), SEED_PASSWORD);
    const { facilities } = await (await admin.get(`${API_URL}/me/facilities`)).json() as { facilities: { id: string }[] };
    const invited = await admin.post(`${API_URL}/staff/invitations`, { data: { name: "Flows Newcomer", email, roles: ["records_clerk"] }, headers: { "x-facility-id": facilities[0].id, "origin": APP_URL } });
    expect("the invitation", invited.status(), 201);
    return await emailedLink(email, "/accept-invitation", since);
  }
  finally {
    await admin.dispose();
  }
}

/** Someone made up for this run, with two-step sign-in set up: their secret, and the backup codes not yet used. */
interface Newcomer { email: string; password: string; secret: Uint8Array; backupCodes: string[] }

/** The account the invitation flow made in this run, for the later flows to use rather than invite another. */
let invitedAccount: Newcomer | null = null;

/**
 * Someone invited now, who accepts and sets up two-step sign-in through the
 * API, from another computer, for a flow run without the invitation flow.
 */
async function newcomer(what: string): Promise<Newcomer> {
  const email = madeUp(what);
  const password = "chosen-password-1";
  const token = new URL(await invite(email)).searchParams.get("token");
  const elsewhere = await request.newContext();
  try {
    const accepted = await elsewhere.post(`${API_URL}/invitations/accept`, { data: { token, password }, headers: { origin: APP_URL } });
    if (accepted.status() === 429)
      rateLimited = accepted.headers()["retry-after"] ?? null;
    expect("accepting the invitation", accepted.status(), 200);
    await apiSignIn(elsewhere, email, password);
    const enabled = await elsewhere.post(`${API_URL}/api/auth/two-factor/enable`, { data: { password }, headers: { origin: APP_URL } });
    expect("setting up two-step sign-in", enabled.status(), 200);
    const { totpURI, backupCodes } = await enabled.json() as { totpURI: string; backupCodes: string[] };
    const secret = keyBytes(new URL(totpURI).searchParams.get("secret") ?? "");
    const confirmed = await elsewhere.post(`${API_URL}/api/auth/two-factor/verify-totp`, { data: { code: totp(secret) }, headers: { origin: APP_URL } });
    expect("confirming the authenticator", confirmed.status(), 200);
    return { email, password, secret, backupCodes };
  }
  finally {
    await elsewhere.dispose();
  }
}

const alert = (page: Page, text: string) => page.getByRole("alert").filter({ hasText: text });
/** A route's test for an outside request's tests, one function so `unroute` finds the route it set. */
const walkInOrders = (url: URL) => url.pathname.endsWith("/walk-in-orders");
const heading = (page: Page) => page.getByRole("heading", { level: 1 });

/** Whether the keyboard is at this element. */
/** What a control is described by, as a screen reader reads it out with the control. */
const readOut = (locator: Locator) => locator.evaluate(element => (element.getAttribute("aria-describedby") ?? "").split(" ").map(id => document.getElementById(id)?.textContent ?? "").join(" "));
const focused = (locator: Locator) => locator.evaluate(element => element === document.activeElement);

/** On the front desk, where a records clerk lands, working where the header says. */
async function atFrontDesk(page: Page, facility = "Sample Hospital"): Promise<void> {
  await page.waitForURL("**/front-desk");
  await page.locator("header").getByText(facility, { exact: true }).waitFor();
}

// ---------------------------------------------------------------------------
// The flows
// ---------------------------------------------------------------------------

const signInFlow: Flow = {
  name: "sign-in",
  about: "the front desk clerk signs in with a password and a code, is refused a wrong one of each, and signs out",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();

    await step("a signed-out visit to / goes to sign in", async () => {
      await page.goto(`${APP_URL}/`);
      await page.waitForURL("**/sign-in");
    });

    await step("a wrong password keeps the email, clears the password and says so", async () => {
      await authRoom(1);
      await fillSignIn(page, seeded("frontdesk"), "not-the-password");
      await alert(page, "do not match").waitFor();
      expect("the email", await page.getByLabel("Email").inputValue(), seeded("frontdesk"));
      expect("the password", await page.getByLabel("Password").inputValue(), "");
    });

    await step("the right password asks for a code; a wrong code is refused and cleared", async () => {
      await authRoom(1);
      await fillSignIn(page, seeded("frontdesk"), SEED_PASSWORD);
      await page.getByRole("heading", { name: "Enter your code" }).waitFor();
      await page.getByLabel("Code", { exact: true }).fill(wrongCode(DEV_TOTP_SECRET));
      await page.getByRole("button", { name: "Sign in" }).click();
      await alert(page, "not right").waitFor();
      expect("the code", await page.getByLabel("Code", { exact: true }).inputValue(), "");
    });

    await step("the right code lands on the front desk, with the facility and the person in the header", async () => {
      await page.getByLabel("Code", { exact: true }).fill(totp(DEV_TOTP_SECRET));
      await page.getByRole("button", { name: "Sign in" }).click();
      await atFrontDesk(page);
      const header = await page.locator("header").innerText();
      if (!header.includes("Sample Hospital") || !header.includes("Joyce Mwangi"))
        throw new Error(`the header reads ${JSON.stringify(header)}`);
    });

    await step("the sign-in page sends someone signed in onward, to their desk", async () => {
      await page.goto(`${APP_URL}/sign-in`);
      await page.waitForURL("**/front-desk");
    });

    await step("signing out returns to sign in and forgets the facility chosen at the picker", async () => {
      // Landing at a single facility does not store it, so it is chosen at the picker first, as a returning clerk might.
      await page.goto(`${APP_URL}/facilities`);
      await page.getByRole("button", { name: /^Sample Hospital/ }).click();
      await atFrontDesk(page);
      if (await page.evaluate(() => localStorage.getItem("brixa.facilityId")) === null)
        throw new Error("choosing at the picker stored no facility, so sign-out has nothing to forget");
      await authRoom(1);
      await page.getByRole("button", { name: "Sign out" }).click();
      await page.waitForURL("**/sign-in");
      expect("the stored facility", await page.evaluate(() => localStorage.getItem("brixa.facilityId")), null);
      await page.goto(`${APP_URL}/`);
      await page.waitForURL("**/sign-in");
    });

    await context.close();
  },
};

const pickerFlow: Flow = {
  name: "picker",
  about: "the relief clerk, at three facilities, chooses, switches, and works in two tabs, one of whose facility closes to them; a correction answered once its tab has moved puts nothing there",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    let ids: { facilities: { id: string; name: string }[] } = { facilities: [] };
    const named = (id: string | undefined) => ids.facilities.find(f => f.id === id)?.name ?? id;
    let other: Page | undefined;

    await step("someone at several open facilities is asked where they are working", async () => {
      await authRoom(1);
      await signInAs(page, seeded("relief"), SEED_PASSWORD);
      await page.waitForURL("**/facilities");
    });

    await step("open facilities come first; the suspended one is last, locked, with why", async () => {
      const items = await page.getByRole("listitem").allInnerTexts();
      expect("the facilities, in order", items.map(item => item.split("\n")[0]), ["Sample Hospital", "Sample Hospital, Westside", "Sample Hospital, East"]);
      if (!items[2].includes("Closed to staff"))
        throw new Error(`the suspended facility reads ${JSON.stringify(items[2])}`);
      expect("buttons for", await page.getByRole("listitem").getByRole("button").count(), 2);
    });

    await step("choosing one lands on the desk for the roles held there", async () => {
      await page.getByRole("button", { name: /Westside/ }).click();
      await atFrontDesk(page, "Sample Hospital, Westside");
    });

    await step("switching facility from the header, and a reload stays there", async () => {
      await page.getByRole("link", { name: "Switch facility" }).click();
      await page.waitForURL("**/facilities");
      await page.getByRole("button", { name: /^Sample Hospital Records clerk$/ }).click();
      await atFrontDesk(page);
      await page.reload();
      await atFrontDesk(page);
    });

    await step("a second tab choosing another facility does not move the first tab's requests", async () => {
      ids = await (await context.request.get(`${API_URL}/me/facilities`)).json() as typeof ids;
      other = await context.newPage();
      await other.goto(`${APP_URL}/facilities`);
      await other.getByRole("button", { name: /Westside/ }).click();
      await atFrontDesk(other, "Sample Hospital, Westside");
      // The first tab asks again once its list is stale (15 s) and the window is looked at.
      await page.waitForTimeout(16_000);
      const sent = page.waitForRequest(request => request.url().endsWith("/me/facilities"));
      await page.bringToFront();
      await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
      expect("the first tab's facility", named((await sent).headers()["x-facility-id"]), "Sample Hospital");
    });

    await step("a tab whose facility closes to them, with one other open, starts afresh there, keeping nothing it read or had typed at the first", async () => {
      const tab = other!;
      const none = tab.getByText("Nobody is booked for today.", { exact: true });
      await none.waitFor();
      const search = tab.getByRole("searchbox", { name: "Find a patient" });
      await search.fill("Flows");
      // The next list of facilities says Westside is closed to staff now.
      const facilitiesCall = (url: URL) => url.pathname === "/me/facilities";
      await tab.route(facilitiesCall, async (route) => {
        const answered = await route.fetch();
        const { facilities } = await answered.json() as { facilities: { name: string; status: string }[] };
        await route.fulfill({ response: answered, json: { facilities: facilities.map(facility => (facility.name === "Sample Hospital, Westside" ? { ...facility, status: "suspended" } : facility)) } });
      });
      // The day's bookings at Sample Hospital are held, so what shows meanwhile can only be what was read at Westside.
      const there = ids.facilities.find(facility => facility.name === "Sample Hospital")?.id;
      const bookingsThere = (request: PageRequest) => new URL(request.url()).pathname === "/appointments" && request.headers()["x-facility-id"] === there;
      let release = () => {};
      const held = new Promise<void>(resolve => (release = resolve));
      const bookingsCall = (url: URL) => url.pathname === "/appointments";
      await tab.route(bookingsCall, async (route) => {
        if (bookingsThere(route.request()))
          await held;
        await route.continue();
      });
      const asked = tab.waitForRequest(bookingsThere);
      // Its list is stale by now (15 s): it is asked for again as the window is looked at.
      await tab.bringToFront();
      await tab.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
      await atFrontDesk(tab);
      await asked;
      expect("the search typed at Westside", await search.inputValue(), "");
      expect("Westside's bookings, shown at Sample Hospital", [await none.count(), await tab.getByText("Checking today's bookings…").count()], [0, 1]);
      release();
      await tab.getByText("Checking today's bookings…").waitFor({ state: "detached" });
      await tab.unroute(bookingsCall);
      await tab.unroute(facilitiesCall);
    });

    await step("a correction made at a facility that closes to them, answered once the tab is at the other, puts nothing in what the tab shows there", async () => {
      const westside = ids.facilities.find(facility => facility.name === "Sample Hospital, Westside")?.id ?? "";
      const there = ids.facilities.find(facility => facility.name === "Sample Hospital")?.id ?? "";
      const name = `Bahati FlowsP${RUN}`;
      const registered = await context.request.post(`${API_URL}/patients`, {
        headers: { "x-facility-id": westside, "origin": APP_URL },
        data: { givenName: "Bahati", familyName: `FlowsP${RUN}`, sex: "male", dateOfBirth: "1988-05-05", phone: "0700 000 003", noIdReason: "not_carried" },
      });
      expect("registering the patient at Westside", registered.status(), 201);
      const patientId = (await registered.json() as { id: string }).id;
      const tab = await context.newPage();
      await tab.goto(`${APP_URL}/facilities`);
      await tab.getByRole("button", { name: /Westside/ }).click();
      await atFrontDesk(tab, "Sample Hospital, Westside");
      const listRead = Date.now();
      await tab.getByRole("searchbox", { name: "Find a patient" }).fill(name);
      await tab.getByRole("button", { name: new RegExp(`^${name}`) }).click();
      await heading(tab).filter({ hasText: name }).waitFor();
      await tab.getByRole("button", { name: "Correct the details" }).click();
      await tab.getByLabel("Phone", { exact: true }).fill("0700 000 004");
      // The correction's answer is held until the tab is at Sample Hospital, and so is the record's read there.
      let giveAnswer = () => {};
      const answerHeld = new Promise<void>(resolve => (giveAnswer = resolve));
      let corrected: (status: number) => void = () => {};
      const correctedThere = new Promise<number>(resolve => (corrected = resolve));
      let giveRead = () => {};
      const readHeld = new Promise<void>(resolve => (giveRead = resolve));
      let readAsked = () => {};
      const askedThere = new Promise<void>(resolve => (readAsked = resolve));
      const recordCall = (url: URL) => url.pathname === `/patients/${patientId}`;
      await tab.route(recordCall, async (route) => {
        const made = route.request();
        const westsides = made.method() === "PATCH";
        if (!westsides && !(made.method() === "GET" && made.headers()["x-facility-id"] === there))
          return route.fallback();
        const answer = await route.fetch();
        if (westsides)
          corrected(answer.status());
        else
          readAsked();
        await (westsides ? answerHeld : readHeld);
        await route.fulfill({ response: answer }).catch(() => undefined);
      });
      await tab.getByRole("button", { name: "Save the changes" }).click();
      expect("the correction, saved at Westside", await within("the correction, made at Westside", correctedThere), 200);
      // The next list of facilities says Westside is closed to staff now; the list is stale after 15 s.
      const facilitiesCall = (url: URL) => url.pathname === "/me/facilities";
      await tab.route(facilitiesCall, async (route) => {
        const answered = await route.fetch();
        const { facilities } = await answered.json() as { facilities: { name: string; status: string }[] };
        await route.fulfill({ response: answered, json: { facilities: facilities.map(facility => (facility.name === "Sample Hospital, Westside" ? { ...facility, status: "suspended" } : facility)) } });
      });
      await tab.waitForTimeout(Math.max(0, listRead + 16_000 - Date.now()));
      await tab.bringToFront();
      await tab.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
      // At the patient's address still, now at Sample Hospital.
      await tab.locator("header").getByText("Sample Hospital", { exact: true }).waitFor();
      await within("the record, read again at Sample Hospital", askedThere);
      const opening = tab.getByRole("heading", { level: 1, name: "Opening the record…" });
      await opening.waitFor();
      const answerGiven = tab.waitForEvent("requestfinished", made => made.method() === "PATCH" && recordCall(new URL(made.url())));
      giveAnswer();
      await within("the correction's answer, given to the page", answerGiven);
      await tab.waitForTimeout(300);
      expect("the record, shown at Sample Hospital from Westside's answer", [await opening.count(), await heading(tab).filter({ hasText: name }).count()], [1, 0]);
      giveRead();
      await tab.waitForTimeout(300);
      expect("the record, shown at Sample Hospital", await heading(tab).filter({ hasText: name }).count(), 0);
      await tab.unroute(recordCall);
      await tab.unroute(facilitiesCall);
    });

    await context.close();
  },
};

const invitationFlow: Flow = {
  name: "invitation",
  about: "the administrator invites someone new, who accepts, signs in and sets up two-step sign-in",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    const newcomer = madeUp("invited");
    const password = "chosen-password-1";
    let link = "";

    await step("the administrator invites someone new, and the email reaches the mail folder", async () => {
      link = await invite(newcomer);
    });

    await step("two different passwords are caught before anything is sent", async () => {
      await page.goto(link);
      await page.getByLabel("Choose a password").fill(password);
      await page.getByLabel("Type it again").fill("something-else-1");
      await page.getByRole("button", { name: "Accept the invitation" }).click();
      await alert(page, "not the same").waitFor();
      expect("the second field", await page.getByLabel("Type it again").inputValue(), "");
    });

    await step("a new account needs a password, and a short one is refused", async () => {
      await page.getByLabel("Choose a password").fill("");
      await page.getByRole("button", { name: "Accept the invitation" }).click();
      await alert(page, "Choose a password to set up").waitFor();
      await page.getByLabel("Choose a password").fill("short");
      await page.getByLabel("Type it again").fill("short");
      await page.getByRole("button", { name: "Accept the invitation" }).click();
      await alert(page, "at least 10").waitFor();
    });

    await step("accepted in a browser someone else is signed in to, it sets up the account, says where they can now work, and signs the other person out before signing in", async () => {
      await apiSignIn(context.request, seeded("frontdesk"), SEED_PASSWORD);
      // Signed out below, so no later flow may take this session up.
      sessions.delete(seeded("frontdesk"));
      await page.goto(link);
      await page.getByLabel("Choose a password").fill(password);
      await page.getByLabel("Type it again").fill(password);
      // On a slow connection, or one that drops, no way on to signing in shows before the page knows who is signed in.
      let answer = () => {};
      const held = new Promise<void>((resolve) => {
        answer = resolve;
      });
      await page.route("**/get-session*", async (route) => {
        await held;
        await route.abort();
      });
      await page.getByRole("button", { name: "Accept the invitation" }).click();
      await page.getByRole("heading", { name: "Your account is ready" }).waitFor();
      await page.getByText("You can now work at Sample Hospital").waitFor();
      expect("links to signing in while it is not known", await page.getByRole("link", { name: "Sign in" }).count(), 0);
      answer();
      await alert(page, "No connection").waitFor();
      expect("links to signing in after a failed read", await page.getByRole("link", { name: "Sign in" }).count(), 0);
      await page.unroute("**/get-session*");
      await page.getByRole("button", { name: "Try again" }).click();
      await page.getByText("This browser is still signed in as ").waitFor();
      await page.getByRole("button", { name: "Sign out, then sign in" }).click();
      await page.waitForURL(url => url.pathname === "/sign-in");
      await page.getByRole("heading", { name: "Sign in" }).waitFor();
    });

    await step("the same link again says it was accepted already, and leads to signing in", async () => {
      await page.goto(link);
      await page.getByLabel("Choose a password").fill(password);
      await page.getByLabel("Type it again").fill(password);
      await page.getByRole("button", { name: "Accept the invitation" }).click();
      await alert(page, "already been accepted").waitFor();
      await page.getByRole("link", { name: "Sign in" }).waitFor();
    });

    await step("a link without a token, or with a made-up one, says so", async () => {
      await page.goto(`${APP_URL}/accept-invitation`);
      await alert(page, "not complete").waitFor();
      await page.goto(`${APP_URL}/accept-invitation?token=${"x".repeat(43)}`);
      await page.getByRole("button", { name: "Accept the invitation" }).click();
      await alert(page, "not valid").waitFor();
    });

    await step("the newcomer signs in with the chosen password, and is asked to set up two-step sign-in first", async () => {
      await authRoom(1);
      await signInAs(page, newcomer, password);
      await page.waitForURL("**/set-up-sign-in");
      await page.getByRole("heading", { name: "Set up two-step sign-in" }).waitFor();
    });

    await step("a wrong password is refused before anything is set up", async () => {
      await page.getByLabel("Your password").fill("not-the-password");
      await page.getByRole("button", { name: "Continue" }).click();
      await alert(page, "password is not right").waitFor();
      expect("the password", await page.getByLabel("Your password").inputValue(), "");
    });

    let secret: Uint8Array = new Uint8Array();
    await step("the right password shows a code to scan, and a key to type instead", async () => {
      await page.getByLabel("Your password").fill(password);
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("heading", { name: "Add Brixa HMIS to your app" }).waitFor();
      await page.getByRole("img", { name: "A code for your authenticator app to scan" }).waitFor();
      secret = keyBytes(await page.locator("code").innerText());
    });

    let backupCodes: string[] = [];
    await step("a wrong first code is refused; the right one shows ten backup codes", async () => {
      await page.getByLabel("Code from the app").fill(wrongCode(secret));
      await page.getByRole("button", { name: "Confirm" }).click();
      await alert(page, "code is not right").waitFor();
      // Key by key, as a person types it: each key must leave the cursor in the field.
      const code = totp(secret);
      await page.getByLabel("Code from the app").pressSequentially(code);
      expect("the code typed", await page.getByLabel("Code from the app").inputValue(), code);
      await page.getByRole("button", { name: "Confirm" }).click();
      await page.getByRole("heading", { name: "Keep your backup codes" }).waitFor();
      backupCodes = await page.getByRole("list", { name: "Your backup codes" }).getByRole("listitem").allInnerTexts();
      expect("how many backup codes", backupCodes.length, 10);
    });

    await step("keeping them goes on to the desk", async () => {
      await page.getByRole("button", { name: "I have kept them" }).click();
      await atFrontDesk(page);
      invitedAccount = { email: newcomer, password, secret, backupCodes };
    });

    await context.close();
  },
};

const twoStepFlow: Flow = {
  name: "two-step",
  about: "someone without their phone signs in with a backup code, which then works no more",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    let account = invitedAccount;

    await step("someone with two-step sign-in set up: the newcomer from the invitation flow, or one set up now", async () => {
      account ??= await newcomer("two-step");
    });
    if (!account)
      return;
    const { email, password } = account;
    const backupCode = account.backupCodes.shift()!;

    await step("a backup code signs in in place of the app's code, typed with a space for its hyphen", async () => {
      await authRoom(1);
      await fillSignIn(page, email, password);
      await page.getByRole("button", { name: "Use a backup code instead" }).click();
      await page.getByLabel("Backup code").fill(backupCode.replace("-", " "));
      await page.getByRole("button", { name: "Sign in" }).click();
      await atFrontDesk(page);
    });

    await step("the same backup code is refused the next time", async () => {
      await authRoom(2);
      await page.getByRole("button", { name: "Sign out" }).click();
      await page.waitForURL("**/sign-in");
      await fillSignIn(page, email, password);
      await page.getByRole("button", { name: "Use a backup code instead" }).click();
      await page.getByLabel("Backup code").fill(backupCode);
      await page.getByRole("button", { name: "Sign in" }).click();
      await alert(page, "used already").waitFor();
    });

    await step("starting again goes back to the password, keeping the email", async () => {
      await page.getByRole("button", { name: "Start again" }).click();
      await page.getByRole("heading", { name: "Sign in" }).waitFor();
      expect("the email", await page.getByLabel("Email").inputValue(), email);
      expect("the password", await page.getByLabel("Password").inputValue(), "");
    });

    await context.close();
  },
};

const resetFlow: Flow = {
  name: "reset",
  about: "someone who forgot their password asks for a link and chooses a new one",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    const elsewhere = await (await freshContext(browser)).context.newPage();
    let account = invitedAccount;
    const newPassword = "reset-password-1";
    let link = "";

    await step("someone to reset: the newcomer from the invitation flow, or one invited now", async () => {
      account ??= await newcomer("reset");
    });
    if (!account)
      return;
    const person = account;
    const { email, password, secret } = person;

    await step("asking for a link says the same for an address with no account", async () => {
      await authRoom(1);
      await page.goto(`${APP_URL}/forgot-password`);
      await page.getByLabel("Email").fill(madeUp("nobody"));
      await page.getByRole("button", { name: "Email me a link" }).click();
      await page.getByRole("heading", { name: "Check your email" }).waitFor();
    });

    await step("they are signed in on another device before the reset", async () => {
      await authRoom(1);
      await signInAs(elsewhere, email, password, secret);
      await atFrontDesk(elsewhere);
    });

    await step("asking for a link for their address emails one", async () => {
      await authRoom(1);
      const since = Date.now();
      await page.goto(`${APP_URL}/forgot-password`);
      await page.getByLabel("Email").fill(email);
      await page.getByRole("button", { name: "Email me a link" }).click();
      await page.getByRole("heading", { name: "Check your email" }).waitFor();
      link = await emailedLink(email, "/reset-password", since);
    });

    await step("two different passwords are caught before anything is sent", async () => {
      await page.goto(link);
      await page.getByLabel("New password").fill(newPassword);
      await page.getByLabel("Type it again").fill("something-else-1");
      await page.getByRole("button", { name: "Change my password" }).click();
      await alert(page, "not the same").waitFor();
    });

    await step("the new password is set, and the other device is signed out", async () => {
      await authRoom(1);
      await page.getByLabel("New password").fill(newPassword);
      await page.getByLabel("Type it again").fill(newPassword);
      await page.getByRole("button", { name: "Change my password" }).click();
      await page.getByRole("heading", { name: "Your password is changed" }).waitFor();
      await elsewhere.reload();
      // Its session ended there, not by signing out, so sign-in brings it back to the desk it was on.
      await elsewhere.waitForURL(url => url.pathname === "/sign-in" && url.searchParams.get("next") === "/front-desk");
    });

    await step("the used link cannot be used again, and offers a new one", async () => {
      await authRoom(1);
      await page.goto(link);
      await page.getByLabel("New password").fill("another-password-1");
      await page.getByLabel("Type it again").fill("another-password-1");
      await page.getByRole("button", { name: "Change my password" }).click();
      await page.getByRole("heading", { name: "This link cannot be used" }).waitFor();
      await page.getByRole("link", { name: "Ask for a new link" }).waitFor();
    });

    await step("the old password is refused, and the new one signs in", async () => {
      await authRoom(2);
      await fillSignIn(page, email, password);
      await alert(page, "do not match").waitFor();
      await signInAs(page, email, newPassword, secret);
      await atFrontDesk(page);
      // The new password is the one to use from now on, for a flow after this one.
      person.password = newPassword;
    });

    await context.close();
    await elsewhere.context().close();
  },
};

const changePasswordFlow: Flow = {
  name: "change-password",
  about: "someone changes their password from their name in the header: told of two that differ and of a wrong one; it is changed, signing out their other device and not this one; changed again through a lost answer, they are told it probably changed, and the new one signs in",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    const elsewhere = await (await freshContext(browser)).context.newPage();
    let account = invitedAccount;
    const second = "changed-password-1";
    const third = "changed-password-2";
    const changeCall = (url: URL) => url.pathname === "/api/auth/change-password";
    const type = async (now: string, chosen: string, again = chosen) => {
      await page.getByLabel("The password you use now").fill(now);
      await page.getByLabel("New password").fill(chosen);
      await page.getByLabel("Type it again").fill(again);
      await page.getByRole("button", { name: "Change my password" }).click();
    };

    await step("someone whose password to change: the newcomer from the invitation flow, or one invited now", async () => {
      account ??= await newcomer("change-password");
    });
    if (!account)
      return;
    const person = account;
    const { email, secret } = person;

    await step("signed in here and on another device, they open it from their name in the header, and it says who they are", async () => {
      await authRoom(2);
      await signInAs(elsewhere, email, person.password, secret);
      await atFrontDesk(elsewhere);
      await signInAs(page, email, person.password, secret);
      await atFrontDesk(page);
      await page.locator("header").getByRole("link", { name: "Flows Newcomer: change your password" }).click();
      await page.getByRole("heading", { name: "Change your password" }).waitFor();
      await page.getByText(`You are signed in as Flows Newcomer, ${email}.`).waitFor();
    });

    await step("two different new passwords are caught before anything is sent; a wrong current one is refused, and the new one typed is kept", async () => {
      let sent = 0;
      page.on("request", made => (sent += made.method() === "POST" && changeCall(new URL(made.url())) ? 1 : 0));
      await type(person.password, second, "something-else-1");
      await alert(page, "not the same").waitFor();
      expect("sent", sent, 0);
      await authRoom(1);
      await type("not-the-password", second);
      await alert(page, "not the password you use now").waitFor();
      expect("the current password", await page.getByLabel("The password you use now").inputValue(), "");
      expect("the new password", await page.getByLabel("New password").inputValue(), second);
      await page.waitForTimeout(100);
      expect("the keyboard, at the current password", await focused(page.getByLabel("The password you use now")), true);
    });

    await step("a current password too long to be one is not blamed on the new one", async () => {
      await authRoom(1);
      await type("x".repeat(129), second);
      await alert(page, "One of the passwords is too long").waitFor();
    });

    await step("it is changed: the other device is signed out, and this one goes back to its desk, signed in until the browser closes", async () => {
      await authRoom(1);
      await type(person.password, second);
      await page.getByRole("heading", { name: "Your password is changed" }).waitFor();
      person.password = second;
      await elsewhere.reload();
      await elsewhere.waitForURL("**/sign-in**");
      await page.getByRole("link", { name: "Back to your work" }).click();
      await atFrontDesk(page);
      await page.reload();
      await atFrontDesk(page);
      const cookie = (await context.cookies(API_URL)).find(found => found.name.endsWith("session_token"));
      expect("the session's cookie, gone when the browser closes", cookie?.expires, -1);
    });

    await step("changed with only the answer's words lost, its new session kept: the old password is refused, and it says the change may have been made; the new one typed as the one used now goes through", async () => {
      await page.locator("header").getByRole("link", { name: "Flows Newcomer: change your password" }).click();
      let made = 0;
      await page.route(changeCall, async (route) => {
        if (route.request().method() !== "POST")
          return route.fallback();
        // From the browser's own cookies, so the new session reaches them.
        made = (await context.request.post(route.request().url(), { data: route.request().postDataJSON(), headers: { origin: APP_URL } })).status();
        await route.abort();
      });
      await authRoom(5);
      await type(second, third);
      await alert(page, "may or may not have changed").waitFor();
      expect("the change, made at the API", made, 200);
      expect("the way back, saying nothing was changed", await page.getByRole("link", { name: "Go back without changing it" }).count(), 0);
      await page.getByRole("link", { name: "Back to your work" }).waitFor();
      person.password = third;
      await page.unroute(changeCall);
      await page.getByRole("button", { name: "Try again" }).click();
      await alert(page, "The first try may have changed it already").waitFor();
      // Another new one, refused for its length, says nothing of that first try: it is still said.
      await type(second, "short");
      await alert(page, "Choose a password of at least 10 characters.").waitFor();
      await type(second, third);
      await alert(page, "The first try may have changed it already").waitFor();
      await type(third, second);
      await page.getByRole("heading", { name: "Your password is changed" }).waitFor();
      person.password = second;
      await page.getByRole("link", { name: "Back to your work" }).click();
      await atFrontDesk(page);
    });

    await step("someone else signing in on the same computer ends the page, with what was typed, even after a try that must wait", async () => {
      const shared = await browser.newContext({ viewport: { width: 1366, height: 768 }, storageState: await context.storageState() });
      const clerk = await elsewhereAs("frontdesk");
      try {
        shared.setDefaultTimeout(15_000);
        const open = await shared.newPage();
        await open.route(changeCall, route => (route.request().method() === "POST"
          ? route.fulfill({ status: 429, headers: { "access-control-allow-origin": APP_URL, "access-control-allow-credentials": "true" }, json: { message: "Flows: wait a little" } })
          : route.fallback()));
        await open.goto(`${APP_URL}/change-password`);
        await open.getByLabel("The password you use now").fill(second);
        await open.getByLabel("New password").fill(third);
        await open.getByLabel("Type it again").fill(third);
        await open.getByRole("button", { name: "Change my password" }).click();
        await alert(open, "Flows: wait a little").waitFor();
        await shared.addCookies((await clerk.storageState()).cookies);
        // The session is looked at again as the window is.
        await open.waitForTimeout(5_500);
        await open.evaluate(() => {
          window.dispatchEvent(new Event("online"));
          document.dispatchEvent(new Event("visibilitychange"));
        });
        await open.waitForURL(url => !url.pathname.startsWith("/change-password"));
      }
      finally {
        await shared.close();
        await clerk.dispose();
      }
    });

    await step("told only to wait, nothing is in doubt: the session ending then sends them to sign in, not left on the form", async () => {
      const ending = await browser.newContext({ viewport: { width: 1366, height: 768 }, storageState: await context.storageState() });
      try {
        ending.setDefaultTimeout(15_000);
        const open = await ending.newPage();
        await open.route(changeCall, route => (route.request().method() === "POST"
          ? route.fulfill({ status: 429, headers: { "access-control-allow-origin": APP_URL, "access-control-allow-credentials": "true" }, json: { message: "Flows: wait a little" } })
          : route.fallback()));
        await open.goto(`${APP_URL}/change-password`);
        await open.getByLabel("The password you use now").fill(second);
        await open.getByLabel("New password").fill(third);
        await open.getByLabel("Type it again").fill(third);
        await open.getByRole("button", { name: "Change my password" }).click();
        await alert(open, "Flows: wait a little").waitFor();
        await ending.clearCookies();
        // The session is looked at again as the window is.
        await open.waitForTimeout(5_500);
        await open.evaluate(() => {
          window.dispatchEvent(new Event("online"));
          document.dispatchEvent(new Event("visibilitychange"));
        });
        await open.waitForURL("**/sign-in**");
      }
      finally {
        await ending.close();
      }
    });

    await step("changed again through a lost answer, what was sent is held, and the page stays though the session has ended; trying again says it probably changed", async () => {
      await page.locator("header").getByRole("link", { name: "Flows Newcomer: change your password" }).click();
      // Made from outside the browser, so the answer's new session never reaches it, as when the connection drops.
      const outside = await request.newContext({ storageState: await context.storageState() });
      let made = 0;
      await page.route(changeCall, async (route) => {
        if (route.request().method() !== "POST")
          return route.fallback();
        made = (await outside.post(route.request().url(), { data: route.request().postDataJSON(), headers: { origin: APP_URL } })).status();
        await route.abort();
      });
      await authRoom(2);
      await type(second, third);
      await alert(page, "may or may not have changed").waitFor();
      expect("the change, made at the API", made, 200);
      person.password = third;
      await page.unroute(changeCall);
      await outside.dispose();
      expect("the new password, held", await page.getByLabel("New password").getAttribute("readonly") !== null, true);
      // The page looks at the session again as the connection comes back: it must not send them away unsaid.
      await page.evaluate(() => {
        window.dispatchEvent(new Event("online"));
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await page.waitForTimeout(1_500);
      await page.getByRole("button", { name: "Try again" }).click();
      await page.getByRole("heading", { name: "Your password has probably changed" }).waitFor();
    });

    await step("from there, the old password is refused, and the new one signs in", async () => {
      await page.getByRole("button", { name: "Sign in" }).click();
      await page.waitForURL("**/sign-in**");
      await authRoom(2);
      await fillSignIn(page, email, second);
      await alert(page, "do not match").waitFor();
      await signInAs(page, email, third, secret);
      await atFrontDesk(page);
    });

    await context.close();
    await elsewhere.context().close();
  },
};

const frontDeskFlow: Flow = {
  name: "front-desk",
  about: "the clerk finds a patient, starts their visit through a dropped answer, sends them on as an emergency, keeps an outside request typed while another patient is open, enters an outside request's tests, checks in a booking, and is led from a record registered twice to the one kept, whether it was read before the mark or after",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    const search = page.getByRole("searchbox", { name: "Find a patient" });
    // Someone made up for this run, found by a family name no one else has.
    const familyName = `Flows${RUN}`;
    const name = `Amani ${familyName}`;
    const idNumber = String(Date.now()).slice(-8);
    const match = page.getByRole("button", { name: new RegExp(`^${name}`) });
    let facilityId = "";
    let patientId = "";
    let bookedId = "";
    let markedBookingId = "";
    let readsBeforeRetry = 0;

    const visitsOf = async (id: string) => (await (await context.request.get(`${API_URL}/encounters?patientId=${id}`, { headers: { "x-facility-id": facilityId } })).json() as { encounters: { id: string; kind: string; status: string }[] }).encounters;
    // Opening a record, or the list of a patient's visits, is an audited read: the page makes none until asked.
    const recordReads: string[] = [];
    // Every write the page sends to the API.
    const writes: string[] = [];
    page.on("request", (sent) => {
      const url = new URL(sent.url());
      if (url.origin !== new URL(API_URL).origin)
        return;
      if (sent.method() === "GET" && (/^\/patients\/[\w-]+$/.test(url.pathname) || url.pathname === "/encounters"))
        recordReads.push(url.pathname + url.search);
      if (sent.method() === "POST" && !url.pathname.startsWith("/api/auth/"))
        writes.push(url.pathname);
    });

    await step("the clerk lands on the front desk, named in the header, with nobody chosen", async () => {
      await authRoom(1);
      await signInAs(page, seeded("frontdesk"), SEED_PASSWORD);
      await atFrontDesk(page);
      await page.locator("header").getByText("Front desk", { exact: true }).waitFor();
      await heading(page).filter({ hasText: "Nobody chosen yet" }).waitFor();
    });

    await step("a made-up patient is registered through the API, in the clerk's session", async () => {
      const { facilities } = await (await context.request.get(`${API_URL}/me/facilities`)).json() as { facilities: { id: string; name: string }[] };
      facilityId = facilities.find(facility => facility.name === "Sample Hospital")?.id ?? "";
      const registered = await context.request.post(`${API_URL}/patients`, {
        headers: { "x-facility-id": facilityId, "origin": APP_URL },
        data: { givenName: "Amani", familyName, sex: "female", dateOfBirth: "1990-04-12", noPhoneReason: "no_phone", identifiers: [{ type: "national_id", value: idNumber }] },
      });
      expect("registering the patient", registered.status(), 201);
      patientId = (await registered.json() as { id: string }).id;
    });

    await step("a search shows each match with its sex, age, phone and ID, and opens no record, even on hover", async () => {
      await search.fill(familyName);
      await match.waitFor();
      const line = await match.innerText();
      if (!/Female · \d+ years · no phone/.test(line) || !line.includes(`ID ${idNumber}`))
        throw new Error(`the match reads ${JSON.stringify(line)}`);
      await match.hover();
      await page.waitForTimeout(1_000);
      expect("records read before choosing", recordReads, []);
    });

    await step("choosing the match opens the record, which says they have not been here before", async () => {
      await match.click();
      await heading(page).filter({ hasText: name }).waitFor();
      await page.getByText("Not here before").waitFor();
      expect("the address", new URL(page.url()).search, `?patient=${patientId}`);
      expect("the match, marked chosen", await match.getAttribute("aria-pressed"), "true");
    });

    await step("a lost answer holds the visit; Try again resends its key, and the API answers with its first answer", async () => {
      const keys: string[] = [];
      let answerLost = false;
      await page.route(`${API_URL}/encounters`, async (route) => {
        if (route.request().method() !== "POST")
          return route.continue();
        keys.push(route.request().headers()["idempotency-key"] ?? "");
        if (answerLost)
          return route.continue();
        answerLost = true;
        // The visit is opened, but its answer never reaches the page.
        await route.fetch();
        await route.abort("connectionreset");
      });
      await page.getByRole("button", { name: "Start today's visit" }).click();
      await alert(page, "No answer: the connection dropped").waitFor();
      // Another patient chosen meanwhile, and this one again: the visit still waits for its answer, with only Try again.
      await search.fill("Amina Njeri");
      await page.getByRole("button", { name: /^Amina Njeri/ }).click();
      await heading(page).filter({ hasText: "Amina Njeri" }).waitFor();
      await search.fill(familyName);
      await match.click();
      await alert(page, "No answer: the connection dropped").waitFor();
      expect("the Emergency button, while an answer is awaited", await page.getByRole("button", { name: "Emergency" }).count(), 0);
      const second = page.waitForResponse(response => response.url() === `${API_URL}/encounters` && response.request().method() === "POST");
      // Counted from before Try again, so a read the answer set off is not hidden in the count.
      readsBeforeRetry = recordReads.length;
      await page.getByRole("button", { name: "Try again: start today's visit" }).click();
      expect("the answer, replayed", (await second).headers()["idempotent-replayed"], "true");
      expect("one key, sent twice", keys.length === 2 && keys[0] === keys[1] && keys[0].length >= 8, true);
      await page.getByRole("status").filter({ hasText: `${name} is in the Triage queue.` }).waitFor();
      await page.unroute(`${API_URL}/encounters`);
    });

    await step("the visit was opened once; the record says where the patient waits, without reading it again", async () => {
      const reads = readsBeforeRetry;
      await page.getByText(/^Outpatient visit, waiting at Triage since \d\d:\d\d$/).waitFor();
      expect("records read since", recordReads.length, reads);
      expect("visits opened", (await visitsOf(patientId)).map(visit => [visit.kind, visit.status]), [["opd", "open"]]);
    });

    await step("Find the next patient empties the search and the panel, and puts the cursor in the search", async () => {
      await page.getByRole("button", { name: "Find the next patient" }).click();
      await heading(page).filter({ hasText: "Nobody chosen yet" }).waitFor();
      expect("the search", await search.inputValue(), "");
      expect("the cursor in the search", await search.evaluate(input => input === document.activeElement), true);
      expect("the address", new URL(page.url()).search, "");
    });

    await step("a patient with a visit open is sent on with Emergency, as an emergency", async () => {
      await search.fill(familyName);
      await match.click();
      await page.getByText(`${name} has a visit open already.`).waitFor();
      await page.getByRole("button", { name: "Emergency" }).click();
      await page.getByRole("status").filter({ hasText: new RegExp(`^${name} is in the .+ queue, as an emergency\\.`) }).waitFor();
    });

    await step("a second emergency is refused in the API's own words, beside the button", async () => {
      await page.getByRole("button", { name: "Find the next patient" }).click();
      await search.fill(familyName);
      await match.click();
      await page.getByText(`${name} has a visit open already.`).waitFor();
      await page.getByRole("button", { name: "Emergency" }).click();
      await alert(page, "Not done").filter({ hasText: "already has an open visit of that kind" }).waitFor();
      expect("visits opened", (await visitsOf(patientId)).map(visit => visit.kind).sort(), ["emergency", "opd"]);
    });

    const cancelOpenVisits = async (id: string) => {
      if (!id)
        return;
      for (const visit of (await visitsOf(id)).filter(visit => visit.status === "open")) {
        const cancelled = await context.request.post(`${API_URL}/encounters/${visit.id}/cancel`, { headers: { "x-facility-id": facilityId, "origin": APP_URL }, data: { reason: "Opened by pnpm flows" } });
        expect(`cancelling the ${visit.kind} visit`, cancelled.status(), 200);
      }
    };

    await step("the visits opened are cancelled, so no queue keeps a made-up patient", async () => {
      await cancelOpenVisits(patientId);
    });

    let testItems: string[] = [];
    await step("an outside request's tests: what is missing is marked, and nothing is sent", async () => {
      await page.getByRole("button", { name: "Find the next patient" }).click();
      await search.fill(familyName);
      await match.click();
      await page.getByText("Not here before").waitFor();
      await page.getByRole("button", { name: "Tests only, from an outside doctor's request" }).click();
      await page.getByRole("heading", { name: "Tests from an outside request" }).waitFor();
      const sent = writes.length;
      await page.getByRole("button", { name: `Send ${name} to the lab` }).click();
      await page.getByText("Give the doctor's name, or tick that the patient asks for the tests.").waitFor();
      await page.getByText("Choose at least one test.").waitFor();
      const offered = page.getByRole("group", { name: "Tests", exact: true }).getByRole("checkbox");
      expect("tests offered", await offered.count() > 0, true);
      expect("read out with each test", [...new Set(await Promise.all((await offered.all()).map(readOut)))], ["Choose at least one test."]);
      // While the search shows no test, the group still says it.
      const tests = page.getByRole("group", { name: "Tests", exact: true });
      await page.getByLabel("Find a test").fill("no such test");
      await offered.first().waitFor({ state: "detached" });
      expect("read out with the group", await readOut(tests), "Choose at least one test.");
      await page.getByLabel("Find a test").fill("");
      await offered.first().waitFor();
      expect("writes sent meanwhile", writes.slice(sent), []);
    });

    await step("an outside request typed and not sent is kept while another patient is open, and opens again as it was left", async () => {
      await page.getByLabel("Doctor's name").fill("Dr Flows");
      await page.getByRole("checkbox", { name: /^Malaria rapid test/ }).check();
      await search.fill("Amina Njeri");
      await page.getByRole("button", { name: /^Amina Njeri/ }).click();
      await heading(page).filter({ hasText: "Amina Njeri" }).waitFor();
      await search.fill(familyName);
      await match.click();
      await page.getByRole("button", { name: "Tests only, from an outside doctor's request" }).click();
      expect("the request, as the clerk left it", [await page.getByLabel("Doctor's name").inputValue(), await page.getByRole("checkbox", { name: /^Malaria rapid test/ }).isChecked()], ["Dr Flows", true]);
    });

    await step("a lost answer is tried again under the one key, and the patient goes to the lab in no queue", async () => {
      await page.getByLabel("Doctor's name").fill("Dr Flows");
      await page.getByLabel("Their hospital or clinic").fill("Riverside Clinic");
      await page.getByRole("checkbox", { name: /^Malaria rapid test/ }).check();
      const keys: Record<string, string[]> = { visit: [], tests: [] };
      let answerLost = false;
      // Kept, as `unroute` removes only the route registered with this same function.
      const visitOrTests = (url: URL) => url.href === `${API_URL}/encounters` || /\/encounters\/[\w-]+\/walk-in-orders$/.test(url.pathname);
      await page.route(visitOrTests, async (route) => {
        if (route.request().method() !== "POST")
          return route.continue();
        const tests = route.request().url().endsWith("/walk-in-orders");
        keys[tests ? "tests" : "visit"].push(route.request().headers()["idempotency-key"] ?? "");
        if (!tests || answerLost)
          return route.continue();
        answerLost = true;
        // The visit is opened and the tests entered, but the answer never reaches the page. Their ids are
        // kept from it now, so clean-up cancels them even if a later check fails.
        const answered = await route.fetch();
        testItems = (await answered.json() as { items: { id: string }[] }).items.map(item => item.id);
        await route.abort("connectionreset");
      });
      await page.getByRole("button", { name: `Enter 1 test and send ${name} to the lab` }).click();
      await alert(page, "No answer: the connection dropped").waitFor();
      const replayed = page.waitForResponse(response => response.url().endsWith("/walk-in-orders") && response.request().method() === "POST");
      await page.getByRole("button", { name: "Try again: enter the tests" }).click();
      const answer = await replayed;
      expect("the tests' answer, replayed", answer.headers()["idempotent-replayed"], "true");
      expect("the tests replayed, as first entered", (await answer.json() as { items: { id: string }[] }).items.map(item => item.id), testItems);
      await page.unroute(visitOrTests);
      const [first] = keys.visit;
      expect("one key for the action, sent twice for each request", [keys.visit.length, keys.tests.length, keys.visit[1] === first, keys.tests[1] === keys.tests[0], first.endsWith(".visit"), keys.tests[0] === `${first.slice(0, -".visit".length)}.tests`], [2, 2, true, true, true, true]);
      await page.getByRole("status").filter({ hasText: `${name} can go to the lab: 1 test is entered.` }).waitFor();
      await page.getByText(/^Outpatient visit, open since \d\d:\d\d, in no queue$/).waitFor();
      expect("visits open", (await visitsOf(patientId)).filter(visit => visit.status === "open").length, 1);
    });

    await step("an outside request still sending when its patient is left ends, once chosen again, in its Done, not its form", async () => {
      await page.getByRole("button", { name: "Find the next patient" }).click();
      await search.fill(familyName);
      await match.click();
      await page.getByRole("button", { name: "Tests only, from an outside doctor's request" }).click();
      await page.getByLabel("Doctor's name").fill("Dr Flows");
      await page.getByLabel("Their hospital or clinic").fill("Riverside Clinic");
      await page.getByRole("checkbox", { name: /^Full blood count/ }).check();
      // The tests' answer is held back until the clerk has left the patient and come back.
      let release = () => {};
      const held = new Promise<void>(resolve => (release = resolve));
      await page.route(walkInOrders, async (route) => {
        if (route.request().method() !== "POST")
          return route.continue();
        const answered = await route.fetch();
        testItems.push(...(await answered.json() as { items: { id: string }[] }).items.map(item => item.id));
        await held;
        await route.fulfill({ response: answered });
      });
      try {
        await page.getByRole("button", { name: `Enter 1 test and send ${name} to the lab` }).click();
        await search.fill("Amina Njeri");
        await page.getByRole("button", { name: /^Amina Njeri/ }).click();
        await heading(page).filter({ hasText: "Amina Njeri" }).waitFor();
        await search.fill(familyName);
        await match.click();
        await page.getByRole("button", { name: "Entering the tests…" }).waitFor();
      }
      finally {
        // Let the answer through even if a check failed, so the tests' ids reach clean-up.
        release();
      }
      await page.getByRole("status").filter({ hasText: `${name} can go to the lab: 1 test is entered.` }).waitFor();
      await page.unroute(walkInOrders);
      expect("the form, to send a second time", await page.getByRole("heading", { name: "Tests from an outside request" }).count(), 0);
    });

    await step("an outside request answered while its patient was left shows its Done when chosen again, not its form", async () => {
      await page.getByRole("button", { name: "Find the next patient" }).click();
      await search.fill(familyName);
      await match.click();
      await page.getByRole("button", { name: "Tests only, from an outside doctor's request" }).click();
      await page.getByLabel("Doctor's name").fill("Dr Flows");
      await page.getByLabel("Their hospital or clinic").fill("Riverside Clinic");
      await page.getByRole("checkbox", { name: /^Malaria rapid test/ }).check();
      // The answer is held back until the clerk is on another patient, then let through while they are away.
      let release = () => {};
      const held = new Promise<void>(resolve => (release = resolve));
      await page.route(walkInOrders, async (route) => {
        if (route.request().method() !== "POST")
          return route.continue();
        const answered = await route.fetch();
        testItems.push(...(await answered.json() as { items: { id: string }[] }).items.map(item => item.id));
        await held;
        await route.fulfill({ response: answered });
      });
      try {
        await page.getByRole("button", { name: `Enter 1 test and send ${name} to the lab` }).click();
        await search.fill("Amina Njeri");
        await page.getByRole("button", { name: /^Amina Njeri/ }).click();
        await heading(page).filter({ hasText: "Amina Njeri" }).waitFor();
      }
      finally {
        release();
      }
      await page.waitForResponse(response => response.url().endsWith("/walk-in-orders") && response.request().method() === "POST");
      await page.unroute(walkInOrders);
      await search.fill(familyName);
      await match.click();
      await page.getByRole("status").filter({ hasText: `${name} can go to the lab: 1 test is entered.` }).waitFor();
      expect("the form, to send a second time", await page.getByRole("heading", { name: "Tests from an outside request" }).count(), 0);
      // The request entered is not kept as one still to send.
      await page.getByRole("button", { name: "Tests only, from an outside doctor's request" }).click();
      expect("the next request's form, empty", [await page.getByLabel("Doctor's name").inputValue(), await page.getByRole("checkbox", { name: /^Malaria rapid test/ }).isChecked()], ["", false]);
      await page.getByRole("button", { name: "Back to the record" }).click();
    });

    await step("a booking for today is checked in with one press, and says so", async () => {
      const { servicePoints } = await (await context.request.get(`${API_URL}/service-points`, { headers: { "x-facility-id": facilityId } })).json() as { servicePoints: { id: string; kind: string }[] };
      const clinic = servicePoints.find(point => point.kind === "consultation")?.id;
      const booked = await context.request.post(`${API_URL}/patients`, {
        headers: { "x-facility-id": facilityId, "origin": APP_URL },
        data: { givenName: "Zawadi", familyName, sex: "female", dateOfBirth: "1985-08-02", noPhoneReason: "no_phone", noIdReason: "not_carried" },
      });
      expect("registering the booked patient", booked.status(), 201);
      bookedId = (await booked.json() as { id: string }).id;
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Nairobi" }).format(new Date());
      const appointment = await context.request.post(`${API_URL}/appointments`, { headers: { "x-facility-id": facilityId, "origin": APP_URL }, data: { patientId: bookedId, servicePointId: clinic, date: today, time: "23:59" } });
      expect("booking for today", appointment.status(), 201);
      await page.goto(`${APP_URL}/front-desk`);
      const row = page.getByRole("listitem").filter({ hasText: `Zawadi ${familyName}` });
      await row.getByText("23:59 · ").waitFor();
      await row.getByRole("button", { name: "Check in" }).click();
      await row.getByText("Checked in").waitFor();
      const { appointments } = await (await context.request.get(`${API_URL}/appointments?date=${today}`, { headers: { "x-facility-id": facilityId } })).json() as { appointments: { patient: { id: string }; status: string; encounterId: string | null }[] };
      const checked = appointments.find(listed => listed.patient.id === bookedId);
      expect("the booking, checked in with a visit", [checked?.status, Boolean(checked?.encounterId)], ["checked_in", true]);
    });

    await step("a record marked as the same person leads to the one kept: a visit or a check-in on it is refused with that record to open, and its search row opens it", async () => {
      const as = { "x-facility-id": facilityId, "origin": APP_URL };
      // The same patient registered again, later, booked for today before anyone noticed.
      const twice = await context.request.post(`${API_URL}/patients`, { headers: as, data: { givenName: "Amani", middleNames: "Wema", familyName, sex: "female", dateOfBirth: "1990-04-21", noPhoneReason: "no_phone", noIdReason: "not_carried" } });
      expect("registering the patient again", twice.status(), 201);
      const marked = await twice.json() as { id: string; numbers: { number: string }[] };
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Nairobi" }).format(new Date());
      const { servicePoints } = await (await context.request.get(`${API_URL}/service-points`, { headers: { "x-facility-id": facilityId } })).json() as { servicePoints: { id: string; kind: string }[] };
      const booked = await context.request.post(`${API_URL}/appointments`, { headers: as, data: { patientId: marked.id, servicePointId: servicePoints.find(point => point.kind === "consultation")?.id, date: today, time: "23:58" } });
      expect("booking the second record for today", booked.status(), 201);
      markedBookingId = (await booked.json() as { id: string }).id;
      const kept = (await (await context.request.get(`${API_URL}/patients/${patientId}`, { headers: { "x-facility-id": facilityId } })).json() as { numbers: { kind: string; number: string }[] }).numbers.find(number => number.kind === "outpatient")?.number ?? "";
      const twiceName = `Amani Wema ${familyName}`;
      // Its record open at the desk, as the clerk works, when another desk marks it.
      await page.goto(`${APP_URL}/front-desk?patient=${marked.id}`);
      await heading(page).filter({ hasText: twiceName }).waitFor();
      const marking = await context.request.post(`${API_URL}/patients/${marked.id}/same-person`, { headers: as, data: { otherPatientId: patientId } });
      expect("marking the later record as the same person", marking.status(), 200);
      const said = `This record is marked as the same person as ${kept}: use that record`;
      // Its visit, started from the record as read before the mark.
      await page.getByRole("button", { name: "Start today's visit" }).click();
      await alert(page, "Not done").filter({ hasText: said }).waitFor();
      await page.getByRole("button", { name: `Open ${kept}` }).click();
      await heading(page).filter({ hasText: name }).waitFor();
      expect("the record opened from the visit refused", new URL(page.url()).search, `?patient=${patientId}`);
      // Its booking, checked in.
      const row = page.getByRole("listitem").filter({ hasText: twiceName });
      await row.getByRole("button", { name: "Check in" }).click();
      await row.getByRole("alert").filter({ hasText: said }).waitFor();
      await row.getByRole("button", { name: `Open ${kept}` }).click();
      await heading(page).filter({ hasText: name }).waitFor();
      expect("the record opened from the booking", new URL(page.url()).search, `?patient=${patientId}`);
      // Opened again, the record says it is marked, and offers only the one kept: nothing starts on it.
      await page.goto(`${APP_URL}/front-desk?patient=${marked.id}`);
      await heading(page).filter({ hasText: twiceName }).waitFor();
      await page.getByText(`Marked as the same person as ${kept}`).waitFor();
      expect("the buttons that start a visit", await page.getByRole("button", { name: /^(Start today's visit|Emergency)$/ }).count(), 0);
      await page.getByRole("button", { name: `Open ${kept}` }).click();
      await heading(page).filter({ hasText: name }).waitFor();
      expect("the record opened from the one marked", new URL(page.url()).search, `?patient=${patientId}`);
      // Found by a search, the record marked says which is kept, and opens it.
      await page.goto(`${APP_URL}/front-desk`);
      await search.fill(familyName);
      const marks = page.getByRole("button", { name: new RegExp(`^${twiceName}`) });
      await marks.waitFor();
      expect("the row of the record marked", (await marks.innerText()).split("\n"), [`${twiceName} ${marked.numbers[0]?.number}`, `Same person as ${kept}: opens that record`]);
      await marks.click();
      await heading(page).filter({ hasText: name }).waitFor();
      expect("the record opened from the search", new URL(page.url()).search, `?patient=${patientId}`);
      expect("the row of the record kept, marked chosen", await match.getAttribute("aria-pressed"), "true");
    });

    await step("their own password page, opened from their name, leads back to the patient open, and to a registration half typed", async () => {
      const ownName = page.locator("header").getByRole("link", { name: /: change your password$/ });
      const back = page.getByRole("link", { name: "Go back without changing it" });
      await ownName.click();
      await back.click();
      await heading(page).filter({ hasText: name }).waitFor();
      expect("the patient open", new URL(page.url()).search, `?patient=${patientId}`);
      await page.getByRole("button", { name: "Find the next patient" }).click();
      await search.fill("Flowsnobody");
      await page.getByRole("button", { name: "Not here? Register a new patient" }).click();
      await page.getByLabel("First name").fill("Half");
      await page.getByLabel("Family name").fill("Typed");
      await ownName.click();
      await back.click();
      await heading(page).filter({ hasText: "New patient" }).waitFor();
      expect("the names, as typed", [await page.getByLabel("First name").inputValue(), await page.getByLabel("Family name").inputValue()], ["Half", "Typed"]);
    });

    await step("the tests and the visits opened are cancelled, so no list keeps a made-up patient", async () => {
      for (const item of testItems) {
        const cancelled = await context.request.post(`${API_URL}/order-items/${item}/cancel`, { headers: { "x-facility-id": facilityId, "origin": APP_URL }, data: { reason: "Entered by pnpm flows" } });
        expect("cancelling a test", cancelled.status(), 200);
      }
      await cancelOpenVisits(patientId);
      await cancelOpenVisits(bookedId);
      if (markedBookingId) {
        const cancelled = await context.request.post(`${API_URL}/appointments/${markedBookingId}/cancel`, { headers: { "x-facility-id": facilityId, "origin": APP_URL }, data: { reason: "Booked by pnpm flows" } });
        expect("cancelling the booking", cancelled.status(), 200);
      }
    }, { always: true });

    await context.close();
  },
};

const registerFlow: Flow = {
  name: "register",
  about: "the clerk registers a child with a guardian through a lost answer, meets a likely duplicate, registers an unidentified patient as an emergency, and one registered on paper during a blackout with their PO number",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    const search = page.getByRole("searchbox", { name: "Find a patient" });
    // A made-up child, found by a family name no one else has: letters only, as a search for a name is. The R keeps it
    // from being the front desk flow's, whose run has no digits about a quarter of the time.
    const familyName = `FlowsR${RUN.replace(/\d/g, digit => "abcdefghij"[Number(digit)])}`;
    const name = `Baraka ${familyName}`;
    const born = String(new Date().getFullYear() - 4);
    let facilityId = "";
    const keys: string[] = [];
    const posted = () => keys.length;
    page.on("request", (sent) => {
      if (sent.method() === "POST" && sent.url() === `${API_URL}/patients`)
        keys.push(sent.headers()["idempotency-key"] ?? "");
    });
    // Every patient registered, as the API answers, so clean-up finds them even if a later check fails.
    const registered: string[] = [];
    page.on("response", (answer) => {
      if (answer.request().method() === "POST" && answer.url() === `${API_URL}/patients` && answer.status() === 201)
        void answer.json().then((record: { id: string }) => registered.push(record.id), () => {});
    });
    const api = (path: string) => context.request.get(`${API_URL}${path}`, { headers: { "x-facility-id": facilityId } });
    const found = async () => (await (await api(`/patients?q=${familyName}`)).json() as { patients: { id: string }[] }).patients;
    const register = page.getByRole("button", { name: "Not here? Register a new patient" });

    /** Fills in the child as the clerk would: names, sex, date of birth, and why there is no phone or ID. */
    async function fillChild(): Promise<void> {
      await page.getByLabel("First name").fill("Baraka");
      await page.getByLabel("Family name").fill(familyName);
      await page.getByRole("button", { name: "Male", exact: true }).click();
      await page.getByLabel("Day", { exact: true }).selectOption("10");
      await page.getByLabel("Month", { exact: true }).selectOption("3");
      await page.getByLabel("Year", { exact: true }).selectOption(born);
      await page.getByLabel("Has no phone").check();
      await page.getByLabel("Has none, such as a young child").check();
    }

    await step("the clerk lands on the front desk", async () => {
      await authRoom(1);
      await signInAs(page, seeded("frontdesk"), SEED_PASSWORD);
      await atFrontDesk(page);
      const { facilities } = await (await context.request.get(`${API_URL}/me/facilities`)).json() as { facilities: { id: string; name: string }[] };
      facilityId = facilities.find(facility => facility.name === "Sample Hospital")?.id ?? "";
    });

    await step("a search that finds nobody leads to registering, with the name searched for typed in", async () => {
      await search.fill(name);
      await page.getByText(`Nobody found for “${name}”`).waitFor();
      await register.click();
      await heading(page).filter({ hasText: "New patient" }).waitFor();
      expect("the names", [await page.getByLabel("First name").inputValue(), await page.getByLabel("Family name").inputValue()], ["Baraka", familyName]);
      expect("the address", new URL(page.url()).search, "?new");
    });

    await step("what is missing is marked at each field, and nothing is sent", async () => {
      await page.getByRole("button", { name: "Register and start today's visit" }).click();
      await alert(page, "see the marked fields").waitFor();
      for (const said of ["Choose the sex.", "Give the date of birth, or about how old.", "Give a phone number, or tick that the patient has none.", "Give an ID number, or tick why there is none."])
        await page.getByText(said).waitFor();
      expect("registrations sent", posted(), 0);
    });

    await step("a date of birth is chosen by typing its numbers, and one no calendar has is asked for again; an age with a digit too many is too, never cut to another", async () => {
      const problem = (text: string) => page.getByText(text, { exact: true });
      const submit = page.getByRole("button", { name: "Register and start today's visit" });
      for (const [part, typed] of [["Day", "31"], ["Month", "2"], ["Year", "1990"]] as const) {
        const list = page.getByLabel(part, { exact: true });
        await list.focus();
        await page.keyboard.type(typed);
        expect(`the ${part.toLowerCase()}`, await list.inputValue(), typed);
      }
      await submit.click();
      await problem("Not a possible date of birth: check the day, month and year.").waitFor();
      for (const part of ["Day", "Month", "Year"])
        await page.getByLabel(part, { exact: true }).selectOption("");
      const age = page.getByLabel("Or about how old, in years");
      await typeInFull("the age", age, "  340");
      await submit.click();
      await problem("Give the age in whole years, up to 120.").waitFor();
      // A baby: taken as born today, if the age were sent.
      await age.fill("0");
      await submit.click();
      await problem("For a baby under 1 year, leave the age empty and choose a date of birth, even a rough one.").waitFor();
      await age.fill("");
      expect("registrations sent", posted(), 0);
    });

    await step("a child with a guardian: a lost answer holds the form, and Try again registers once and starts the visit", async () => {
      await fillChild();
      await page.getByRole("button", { name: "Add a guardian" }).click();
      const guardian = page.getByRole("group", { name: "Guardian 1" });
      await guardian.getByLabel("Name", { exact: true }).fill("Grace Flows");
      await guardian.getByLabel("Relationship").fill("Mother");
      await guardian.getByLabel("Phone").fill("0711 000 111");
      let answerLost = false;
      await page.route(`${API_URL}/patients`, async (route) => {
        if (route.request().method() !== "POST" || answerLost)
          return route.continue();
        answerLost = true;
        // The patient is registered, but the answer never reaches the page.
        await route.fetch();
        await route.abort("connectionreset");
      });
      await page.getByRole("button", { name: "Register and start today's visit" }).click();
      await alert(page, "No answer: the connection dropped").waitFor();
      // Left with the browser's Back and opened again: the registration still waits, held as it was sent.
      await page.goBack();
      await register.click();
      await alert(page, "No answer: the connection dropped").waitFor();
      expect("the form, held as sent", [await page.getByLabel("First name").isDisabled(), await page.getByLabel("Family name").inputValue()], [true, familyName]);
      const second = page.waitForResponse(response => response.url() === `${API_URL}/patients` && response.request().method() === "POST");
      await page.getByRole("button", { name: "Try again: register and start today's visit" }).click();
      expect("the answer, replayed", (await second).headers()["idempotent-replayed"], "true");
      expect("one key, sent twice", keys.length === 2 && keys[0] === keys[1], true);
      await page.unroute(`${API_URL}/patients`);
      await page.getByRole("status").filter({ hasText: `${name} is in the Triage queue.` }).waitFor();
      await page.getByText(/^Registered as \S+, and started at \d\d:\d\d\.$/).waitFor();
      const patients = await found();
      expect("patients registered", patients.length, 1);
      const record = await (await api(`/patients/${patients[0].id}`)).json() as { contacts: { name: string; relationship: string; phone: string }[] };
      expect("the guardian", record.contacts.map(contact => [contact.name, contact.relationship, contact.phone]), [["Grace Flows", "Mother", "+254711000111"]]);
    });

    await step("registering the child again meets the likely duplicate, whose record opens", async () => {
      await page.getByRole("button", { name: "Find the next patient" }).click();
      await register.click();
      await fillChild();
      await page.getByRole("button", { name: "Register only" }).click();
      await page.getByRole("heading", { name: "Is this the same person?" }).waitFor();
      await page.getByRole("button", { name: "Yes, open this record" }).click();
      await heading(page).filter({ hasText: name }).waitFor();
      const patients = await found();
      expect("the record opened", new URL(page.url()).search, `?patient=${patients[0].id}`);
      expect("patients registered", patients.length, 1);
    });

    await step("saying it is someone else registers another of that name, as the clerk asked", async () => {
      await page.getByRole("button", { name: "Find the next patient" }).click();
      await register.click();
      await fillChild();
      await page.getByRole("button", { name: "Register only" }).click();
      await page.getByRole("button", { name: "No, this is someone else" }).click();
      await page.getByRole("status").filter({ hasText: new RegExp(`^${name} is registered, as \\S+\\.$`) }).waitFor();
      await page.getByRole("button", { name: "Start today's visit" }).waitFor();
      expect("patients registered", (await found()).length, 2);
    });

    await step("someone who cannot say who they are is registered as an emergency, under a placeholder name", async () => {
      await search.fill(familyName);
      await register.click();
      await page.getByRole("button", { name: "Register an unidentified patient" }).click();
      await heading(page).filter({ hasText: "Unidentified patient" }).waitFor();
      await page.getByRole("button", { name: "Male", exact: true }).click();
      await typeInFull("the age", page.getByLabel("About how old, in years"), "    30");
      await page.getByRole("button", { name: "Register as an emergency" }).click();
      // An earlier run's "Unknown Male" of the same age is a likely duplicate: this is someone else.
      const done = page.getByRole("status").filter({ hasText: /^Unknown Male is in the .+ queue, as an emergency\./ });
      const same = page.getByRole("button", { name: "No, this is someone else" });
      await Promise.race([done.waitFor(), same.waitFor()]);
      if (await same.isVisible())
        await same.click();
      await done.waitFor();
    });

    // A number from the paper series no other run has used: nine digits from the time.
    const paper = `PO${Date.now() % 900_000_000 + 100_000_000}`;

    /** Fills in an adult registered on paper during a blackout, by age, with where they live and the PO number typed as it may be. */
    async function fillOnPaper(givenName: string, sex: "Female" | "Male", age: string): Promise<void> {
      await page.getByLabel("First name").fill(givenName);
      await page.getByLabel("Family name").fill(familyName);
      await page.getByRole("button", { name: sex, exact: true }).click();
      await page.getByLabel("Or about how old, in years").fill(age);
      await page.getByLabel("Has no phone").check();
      await page.getByLabel("Not carrying it today").check();
      await page.getByLabel(/^Where they live/).fill("Flows estate, near the water tank");
      await page.getByRole("button", { name: "Enter a PO number" }).click();
      await page.getByLabel("PO number").fill(`po ${paper.slice(2)}`);
    }

    await step("a patient registered on paper during a blackout keeps the PO number, and search shows where they live and that the age is about that", async () => {
      await page.getByRole("button", { name: "Find the next patient" }).click();
      await register.click();
      await fillOnPaper("Juma", "Male", "30");
      await page.getByRole("button", { name: "Register only" }).click();
      await page.getByRole("status").filter({ hasText: `Juma ${familyName} is registered, as ${paper}.` }).waitFor();
      const fact = (label: string) => page.locator("dt", { hasText: label }).locator("xpath=following-sibling::dd").innerText();
      expect("the record's facts", [await fact("Sex and age"), await fact("Lives in")], ["Male, about 30 years", "Flows estate, near the water tank"]);
      await search.fill(familyName);
      const row = page.getByRole("button", { name: new RegExp(`^Juma ${familyName}`) });
      await row.waitFor();
      expect("the search's row", (await row.innerText()).split("\n"), [`Juma ${familyName}`, `${paper} · Male · about 30 years · no phone · no ID`, "Flows estate, near the water tank"]);
    });

    await step("a PO number another patient has is refused at its field, in the API's words, and nobody is registered", async () => {
      const before = (await found()).length;
      await register.click();
      await fillOnPaper("Zuri", "Female", "25");
      const [answered] = await Promise.all([
        page.waitForResponse(response => response.url() === `${API_URL}/patients` && response.request().method() === "POST"),
        page.getByRole("button", { name: "Register only" }).click(),
      ]);
      expect("the answer", answered.status(), 409);
      await page.getByText(`${paper} is already another patient's number`, { exact: true }).waitFor();
      expect("the PO number, marked", await page.getByLabel("PO number").getAttribute("aria-invalid"), "true");
      await alert(page, "see the marked fields").waitFor();
      expect("patients registered", (await found()).length, before);
      await page.getByRole("button", { name: "Back to search" }).click();
    });

    await step("someone who cannot say who they are, registered on paper during a blackout, keeps the PO number too", async () => {
      const unknownPaper = `PO${(Number(paper.slice(2)) - 99_999_999) % 900_000_000 + 100_000_000}`;
      await register.click();
      await page.getByRole("button", { name: "Register an unidentified patient" }).click();
      await heading(page).filter({ hasText: "Unidentified patient" }).waitFor();
      await page.getByRole("button", { name: "Female", exact: true }).click();
      await page.getByLabel("About how old, in years").fill("40");
      // The form opens as it was left, with the number refused just now: on the unidentified form too, it is shown, as it
      // would be sent. Typed afresh otherwise.
      const po = page.getByLabel("PO number");
      if (!(await po.isVisible()))
        await page.getByRole("button", { name: "Enter a PO number" }).click();
      await po.fill(unknownPaper);
      await page.getByRole("button", { name: "Register only" }).click();
      // An earlier run's "Unknown Female" of the same age is a likely duplicate: this is someone else.
      const done = page.getByRole("status").filter({ hasText: `Unknown Female is registered, as ${unknownPaper}.` });
      const same = page.getByRole("button", { name: "No, this is someone else" });
      await Promise.race([done.waitFor(), same.waitFor()]);
      if (await same.isVisible())
        await same.click();
      await done.waitFor();
    });

    await step("the visits opened are cancelled, so no queue keeps a made-up patient", async () => {
      // Signing in failed: nothing was made.
      if (!facilityId)
        return;
      const ids = new Set([...(await found()).map(patient => patient.id), ...registered]);
      for (const id of ids) {
        const { encounters } = await (await api(`/encounters?patientId=${id}`)).json() as { encounters: { id: string; status: string }[] };
        for (const visit of encounters.filter(visit => visit.status === "open")) {
          const cancelled = await context.request.post(`${API_URL}/encounters/${visit.id}/cancel`, { headers: { "x-facility-id": facilityId, "origin": APP_URL }, data: { reason: "Opened by pnpm flows" } });
          expect("cancelling a visit", cancelled.status(), 200);
        }
      }
    }, { always: true });

    await context.close();
  },
};

const detailsFlow: Flow = {
  name: "details",
  about: "the clerk corrects a made-up patient's middle name, phone and where they live through a lost answer under one key, sending only what changed, and keeps the record as read since, not as the answer given again; is stopped from taking a phone off; changes the middle name and a next of kin and adds two, one refused at their phone, and the next press, after a blank row is removed, adds only that one; adds a passport another record has and marks the two as one person from there; finds the record marked through the one kept, undoes the mark there with why through a read under way, and adds the number anyway; corrects the national ID number on file, and is told at the number when it is corrected to one the record has; corrects the other record's passport to that national ID anyway, then to an SHA number with a second passport added first in the same press, and that passport to an SHA number too, asked first why there is no ID; keeps a correction made at another desk meanwhile; and marks the two again from the newer record through a read under way; someone added while another record is open is said Done on coming back, and not added again; and the searches shown take a mark or an undo from its answer",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    const search = page.getByRole("searchbox", { name: "Find a patient" });
    // Two made-up records of one family name no one else has: the patient, and someone registered with a passport.
    const familyName = `FlowsC${RUN}`;
    const name = `Asha ${familyName}`;
    const otherName = `Asha Mwende ${familyName}`;
    const kinName = `Juma ${familyName}`;
    const passport = `P${RUN}`.toUpperCase();
    const match = page.getByRole("button", { name: new RegExp(`^${name}`) });
    // The patient once their middle name is corrected, and the other record.
    const asha = page.getByRole("button", { name: new RegExp(`^Asha (Wanjiku )?(Amani )?${familyName}`) });
    const otherRow = page.getByRole("button", { name: new RegExp(`^${otherName}`) });
    let facilityId = "";
    let patientId = "";
    let otherId = "";
    let otherVisitId = "";
    let opNumber = "";
    let otherOp = "";

    interface Patient { phone: string | null; residence: string | null; middleNames: string | null; sameAs: { id: string } | null; noIdReason: string | null; identifiers: { id: string; type: string; value: string }[]; contacts: { id: string; name: string; phone: string | null; relationship: string | null }[]; numbers: { kind: string; number: string }[] }
    const as = () => ({ "x-facility-id": facilityId, "origin": APP_URL });
    const recordOf = async (id: string) => await (await context.request.get(`${API_URL}/patients/${id}`, { headers: { "x-facility-id": facilityId } })).json() as Patient;
    /** A record's read, held back while the page writes (`holdRead`). */
    const holdRecord = (id: string) => holdRead(page, url => url.pathname === `/patients/${id}`);
    /** A correction made at another desk, through the API. */
    const elsewhere = async (what: string, data: Record<string, unknown>) =>
      expect(what, (await context.request.patch(`${API_URL}/patients/${patientId}`, { headers: as(), data })).status(), 200);
    // Every change the page sends to the API, with what it sends.
    const sent: { method: string; path: string; body: unknown; key: string }[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.origin !== new URL(API_URL).origin || !["POST", "PATCH"].includes(request.method()) || url.pathname.startsWith("/api/auth/"))
        return;
      sent.push({ method: request.method(), path: url.pathname, body: request.postDataJSON(), key: request.headers()["idempotency-key"] ?? "" });
    });
    const save = page.getByRole("button", { name: "Save the changes" });
    const correct = page.getByRole("button", { name: "Correct the details" });

    await step("the clerk signs in, and two made-up patients are registered through the API, in the clerk's session", async () => {
      await authRoom(1);
      await signInAs(page, seeded("frontdesk"), SEED_PASSWORD);
      await atFrontDesk(page);
      const { facilities } = await (await context.request.get(`${API_URL}/me/facilities`)).json() as { facilities: { id: string; name: string }[] };
      facilityId = facilities.find(facility => facility.name === "Sample Hospital")?.id ?? "";
      const registered = await context.request.post(`${API_URL}/patients`, {
        headers: as(),
        data: { givenName: "Asha", familyName, sex: "female", dateOfBirth: "1992-03-02", phone: "0700 000 001", identifiers: [{ type: "national_id", value: String(Date.now()).slice(-8) }], contacts: [{ name: kinName, relationship: "Brother", phone: "0700 000 002" }] },
      });
      expect("registering the patient", registered.status(), 201);
      const record = await registered.json() as Patient & { id: string };
      patientId = record.id;
      opNumber = record.numbers.find(number => number.kind === "outpatient")?.number ?? "";
      const other = await context.request.post(`${API_URL}/patients`, {
        headers: as(),
        data: { givenName: "Asha", middleNames: "Mwende", familyName, sex: "female", dateOfBirth: "1992-09-30", noPhoneReason: "no_phone", identifiers: [{ type: "passport", value: passport }] },
      });
      expect("registering the other patient", other.status(), 201);
      const otherRecord = await other.json() as Patient & { id: string };
      otherId = otherRecord.id;
      otherOp = otherRecord.numbers.find(number => number.kind === "outpatient")?.number ?? "";
      // Here today before any mark: their visit carries on once they are marked.
      const visit = await context.request.post(`${API_URL}/encounters`, { headers: as(), data: { patientId: otherId, kind: "opd" } });
      expect("opening the other patient's visit", visit.status(), 201);
      otherVisitId = (await visit.json() as { id: string }).id;
    });

    await step("Correct the details shows the record as a form, the phone as printed and the next of kin in a table, with nothing changed yet", async () => {
      await search.fill(familyName);
      await match.click();
      await heading(page).filter({ hasText: name }).waitFor();
      await correct.click();
      expect("the first name", await page.getByLabel("First name").inputValue(), "Asha");
      expect("the phone", await page.getByLabel("Phone", { exact: true }).inputValue(), "0700 000 001");
      await page.getByRole("group", { name: "ID numbers" }).getByText("National ID").waitFor();
      await page.getByRole("row").filter({ hasText: kinName }).getByText("Brother").waitFor();
      await page.getByText("Nothing changed yet.").waitFor();
    });

    await step("a phone taken off is said at its field, and nothing is sent; the form is kept as typed while another record is opened, and Leave as it was keeps the record as it was", async () => {
      const phone = page.getByLabel("Phone", { exact: true });
      await phone.fill("");
      await save.click();
      expect("the phone, said kept", await readOut(phone), "Type the right number: a phone number cannot be taken off.");
      expect("changes sent", sent, []);
      await otherRow.click();
      await heading(page).filter({ hasText: otherName }).waitFor();
      await match.click();
      await heading(page).filter({ hasText: name }).waitFor();
      await correct.click();
      expect("the phone, as the clerk left it", await phone.inputValue(), "");
      await page.getByRole("button", { name: "Leave as it was" }).click();
      await page.getByRole("definition").filter({ hasText: "0700 000 001" }).waitFor();
      await correct.click();
      expect("the phone, as the record has it once the form was left", await phone.inputValue(), "0700 000 001");
      await page.getByRole("button", { name: "Leave as it was" }).click();
    });

    await step("the middle name, the phone and where they live are saved through a lost answer: Try again resends the one key, only what changed is sent, and the record shows as read since, not as the answer given again", async () => {
      await correct.click();
      await page.getByLabel(/^Middle names/).fill("Wanjiku");
      await page.getByLabel("Phone", { exact: true }).fill("0700 000 009");
      await page.getByLabel(/^Where they live/).fill(" Mlimani village ");
      await page.getByText("Changed: the middle names, the phone number and where they live.").waitFor();
      const keys: string[] = [];
      let answerLost = false;
      await page.route(`${API_URL}/patients/${patientId}`, async (route) => {
        if (route.request().method() !== "PATCH")
          return route.continue();
        keys.push(route.request().headers()["idempotency-key"] ?? "");
        if (answerLost)
          return route.continue();
        answerLost = true;
        // Saved, but its answer never reaches the page.
        await route.fetch();
        await route.abort("connectionreset");
      });
      await save.click();
      await alert(page, "No answer: the connection dropped").waitFor();
      expect("the form, held as sent", await page.getByLabel("Phone", { exact: true }).isDisabled(), true);
      // Corrected at another desk meanwhile, and read here on coming back to the patient: newer than the answer given again.
      await elsewhere("the date of birth, corrected elsewhere", { dateOfBirth: "1992-03-03" });
      await otherRow.click();
      await heading(page).filter({ hasText: otherName }).waitFor();
      await asha.click();
      await heading(page).filter({ hasText: /^Asha Wanjiku / }).waitFor();
      const replayed = page.waitForResponse(response => response.url() === `${API_URL}/patients/${patientId}` && response.request().method() === "PATCH");
      await page.getByRole("button", { name: "Try again: save the changes" }).click();
      expect("the answer, replayed", (await replayed).headers()["idempotent-replayed"], "true");
      expect("one key, sent twice", keys.length === 2 && keys[0] === keys[1] && keys[0].endsWith(".details"), true);
      await page.getByRole("status").filter({ hasText: "Saved: the middle names, the phone number and where they live." }).waitFor();
      await page.unroute(`${API_URL}/patients/${patientId}`);
      expect("what was sent", sent.map(change => [change.method, change.body]), [["PATCH", { middleNames: "Wanjiku", phone: "0700 000 009", residence: "Mlimani village" }], ["PATCH", { middleNames: "Wanjiku", phone: "0700 000 009", residence: "Mlimani village" }]]);
      await heading(page).filter({ hasText: `Asha Wanjiku ${familyName}` }).waitFor();
      await page.locator("dl > div").filter({ has: page.getByText("Born", { exact: true }) }).getByText("3 March 1992", { exact: true }).waitFor({ timeout: 10_000 });
      const record = await recordOf(patientId);
      expect("the record", [record.middleNames, record.phone, record.residence], ["Wanjiku", "+254700000009", "Mlimani village"]);
    });

    await step("the middle name and a next of kin changed and two added: one refused at their phone is said there, the name saved shows in the search, and the next press, once a blank row is removed, adds only them", async () => {
      sent.length = 0;
      await correct.click();
      await page.getByLabel(/^Middle names/).fill("Wanjiku Amani");
      await page.getByRole("button", { name: `Change ${kinName}'s details` }).click();
      // Typed as dialled, without spaces: saved, it is printed with them, and is not sent again.
      await page.getByRole("group", { name: `Change ${kinName}'s details` }).getByLabel("Phone").fill("0700000003");
      for (let row = 0; row < 3; row++)
        await page.getByRole("button", { name: "Add another person" }).click();
      const added = page.getByRole("group", { name: "Someone new" });
      // The first row added is left blank, and sends nothing.
      await added.nth(1).getByLabel("Name").fill(`Grace ${familyName}`);
      await added.nth(1).getByLabel(/^Who they are/).fill("Sister");
      await added.nth(2).getByLabel("Name").fill(`Peter ${familyName}`);
      await added.nth(2).getByLabel("Phone").fill("0712");
      await page.getByText(`Changed: the middle names, ${kinName}'s details and 2 new next of kin.`).waitFor();
      await save.click();
      await alert(page, "Not done").filter({ hasText: "Some details are missing or need checking" }).waitFor();
      // Grace was added before Peter was refused: on file now, a row of the table.
      await page.getByRole("row").filter({ hasText: `Grace ${familyName}` }).getByRole("button", { name: `Change Grace ${familyName}'s details` }).waitFor();
      expect("people still to add", await added.count(), 2);
      expect("the next of kin's phone, as saved", await page.getByRole("group", { name: `Change ${kinName}'s details` }).getByLabel("Phone").inputValue(), "0700 000 003");
      await page.getByRole("button", { name: new RegExp(`^Asha Wanjiku Amani ${familyName}`) }).waitFor();
      const peterPhone = added.nth(1).getByLabel("Phone");
      expect("Peter's phone, said not accepted", await readOut(peterPhone), "Not a phone number we recognise. A number from outside Kenya needs its country code, starting with +.");
      expect("what was sent", sent.map(change => [change.method, change.path.replace(patientId, "…").replace(/contacts\/[\w-]+/, "contacts/…")]), [["PATCH", "/patients/…"], ["PATCH", "/patients/…/contacts/…"], ["POST", "/patients/…/contacts"], ["POST", "/patients/…/contacts"]]);
      sent.length = 0;
      // Taken to another record and back, the form opens as it was left; what was saved part way is still said as changed
      // once the rest is saved.
      await otherRow.click();
      await heading(page).filter({ hasText: otherName }).waitFor();
      await asha.click();
      await correct.click();
      await added.nth(1).waitFor();
      expect("people still to add, the form opened again", await added.count(), 2);
      // The blank row taken off: those after it move up.
      await added.nth(0).getByRole("button", { name: "Remove" }).click();
      expect("people still to add", await added.count(), 1);
      await added.getByLabel("Phone").fill("0700 000 004");
      await save.click();
      await page.getByRole("status").filter({ hasText: `Saved: the middle names, ${kinName}'s details and 2 new next of kin.` }).waitFor();
      expect("what was sent again", sent.map(change => [change.method, change.body]), [["POST", { name: `Peter ${familyName}`, phone: "0700 000 004" }]]);
      const { contacts } = await recordOf(patientId);
      expect("the next of kin", contacts.map(contact => [contact.name, contact.phone]).sort(), [[`Grace ${familyName}`, null], [kinName, "+254700000003"], [`Peter ${familyName}`, "+254700000004"]]);
    });

    await step("someone added, answered while another record is open, is said Done on coming back, and the next correction adds nobody again", async () => {
      sent.length = 0;
      await correct.click();
      await page.getByRole("button", { name: "Add another person" }).click();
      await page.getByRole("group", { name: "Someone new" }).getByLabel("Name").fill(`Mosi ${familyName}`);
      // The answer is held back until the clerk is on the other record, then let through while they are away.
      const contactsCall = `${API_URL}/patients/${patientId}/contacts`;
      let release = () => {};
      const held = new Promise<void>(resolve => (release = resolve));
      await page.route(contactsCall, async (route) => {
        if (route.request().method() !== "POST")
          return route.fallback();
        const answered = await route.fetch();
        await held;
        await route.fulfill({ response: answered });
      });
      const answered = page.waitForResponse(response => response.url() === contactsCall && response.request().method() === "POST");
      try {
        await save.click();
        await otherRow.click();
        await heading(page).filter({ hasText: otherName }).waitFor();
      }
      finally {
        release();
      }
      await answered;
      await page.unroute(contactsCall);
      await asha.click();
      await page.getByRole("status").filter({ hasText: "Saved: a new next of kin." }).waitFor();
      await correct.click();
      await page.getByRole("row").filter({ hasText: `Mosi ${familyName}` }).waitFor();
      expect("people still to add", await page.getByRole("group", { name: "Someone new" }).count(), 0);
      await page.getByRole("button", { name: "Leave as it was" }).click();
      expect("what was sent", sent.map(change => [change.method, change.body]), [["POST", { name: `Mosi ${familyName}` }]]);
      expect("Mosi, on file once", (await recordOf(patientId)).contacts.filter(contact => contact.name === `Mosi ${familyName}`).length, 1);
    });

    await step("a passport another record has is said, with that record; marking the two is left and the form is as it was, then they are marked as one person from there, the older kept", async () => {
      await correct.click();
      await page.getByRole("button", { name: "Add another number" }).click();
      await page.getByLabel("Kind of ID").selectOption("passport");
      await page.getByLabel("The new number").fill(passport);
      // Someone added is sent after the number, so not while it is refused.
      await page.getByRole("button", { name: "Add another person" }).click();
      const added = page.getByRole("group", { name: "Someone new" });
      await added.getByLabel("Name").fill(`Neema ${familyName}`);
      await save.click();
      const caution = page.getByRole("alert").filter({ hasText: "Another patient has this number" });
      await caution.getByText(otherName).waitFor();
      const sameInstead = caution.getByRole("button", { name: "This is the same person: mark the two" });
      await sameInstead.click();
      await page.getByRole("heading", { name: "Registered twice" }).waitFor();
      await page.getByRole("button", { name: "Leave as it was" }).click();
      await correct.click();
      expect("the form, as the clerk left it", [await page.getByLabel("The new number").inputValue(), await added.getByLabel("Name").inputValue()], [passport, `Neema ${familyName}`]);
      await save.click();
      await sameInstead.click();
      await page.getByRole("heading", { name: "Registered twice" }).waitFor();
      expect("the other record, chosen", await page.getByRole("list", { name: "Other records found" }).getByRole("button", { name: new RegExp(`^${otherName}`) }).getAttribute("aria-pressed"), "true");
      await page.getByRole("button", { name: `Mark as the same person as ${otherOp}` }).click();
      await page.getByRole("status").filter({ hasText: `${otherOp} is marked as the same person as ${opNumber}` }).waitFor();
      expect("the record marked", (await recordOf(otherId)).sameAs?.id, patientId);
      expect("the record kept", (await recordOf(patientId)).sameAs, null);
    });

    const foundAs = page.getByText(`Opened from ${otherOp}, marked as the same person as this one`, { exact: true });
    const openMarked = page.getByRole("button", { name: `Open ${otherOp}`, exact: true });
    const openKept = page.getByRole("button", { name: `Open ${opNumber}`, exact: true });

    await step("the record marked, chosen in a search, opens the one kept, which says so and opens it after all; with its visit open, it offers Next and the one kept", async () => {
      await search.fill(otherOp);
      await otherRow.click();
      await heading(page).filter({ hasText: /^Asha Wanjiku / }).waitFor();
      await foundAs.waitFor();
      await openMarked.click();
      await heading(page).filter({ hasText: otherName }).waitFor();
      await page.getByText(`Marked as the same person as ${opNumber}`, { exact: true }).waitFor();
      await page.getByRole("button", { name: "Find the next patient" }).waitFor();
      await openKept.click();
      await heading(page).filter({ hasText: /^Asha Wanjiku / }).waitFor();
      expect("the note, once the record kept is opened from the one marked", await foundAs.count(), 0);
    });

    await step("an undo refused, then put away with Keep the mark, is not opened again on coming back from Correct the details", async () => {
      await search.fill(otherOp);
      await otherRow.click();
      await foundAs.waitFor();
      await openMarked.click();
      await heading(page).filter({ hasText: otherName }).waitFor();
      const undoCall = (url: URL) => url.pathname === `/patients/${otherId}/same-person/undo`;
      await page.route(undoCall, route => (route.request().method() === "POST"
        ? route.fulfill({ status: 409, headers: { "access-control-allow-origin": APP_URL, "access-control-allow-credentials": "true" }, json: { message: "Flows: refused, as made up", code: "flows_refused" } })
        : route.continue()));
      await page.getByRole("button", { name: "Not the same person: undo" }).click();
      const why = page.getByLabel("Why they are not the same person");
      await why.fill("Flows: to be refused");
      await page.getByRole("button", { name: "Undo the mark" }).click();
      await page.getByRole("alert").filter({ hasText: "Flows: refused, as made up" }).waitFor();
      await page.unroute(undoCall);
      await page.getByRole("button", { name: "Keep the mark" }).click();
      await correct.click();
      await page.getByRole("button", { name: "Leave as it was" }).click();
      await page.getByRole("button", { name: "Not the same person: undo" }).waitFor();
      expect("the undo refused and put away, opened again", await why.count(), 0);
    });

    await step("an undo refused while Correct the details hides it is said once the record is opened again, after another patient", async () => {
      await search.fill(otherOp);
      await otherRow.click();
      await foundAs.waitFor();
      await openMarked.click();
      await heading(page).filter({ hasText: otherName }).waitFor();
      const undoCall = (url: URL) => url.pathname === `/patients/${otherId}/same-person/undo`;
      let refuse!: () => void;
      const refusing = new Promise<void>(resolve => (refuse = resolve));
      await page.route(undoCall, async (route) => {
        if (route.request().method() !== "POST")
          return route.continue();
        await refusing;
        await route.fulfill({ status: 409, headers: { "access-control-allow-origin": APP_URL, "access-control-allow-credentials": "true" }, json: { message: "Flows: refused, as made up", code: "flows_refused" } });
      });
      await page.getByRole("button", { name: "Not the same person: undo" }).click();
      const why = page.getByLabel("Why they are not the same person");
      await why.fill("Flows: refused out of sight");
      const answered = page.waitForEvent("requestfinished", request => request.method() === "POST" && undoCall(new URL(request.url())));
      await page.getByRole("button", { name: "Undo the mark" }).click();
      // The refusal comes while Correct the details hides the note; the clerk then goes to another patient.
      await correct.click();
      await save.waitFor();
      refuse();
      await within("the undo, refused", answered);
      await page.unroute(undoCall);
      await page.waitForTimeout(300);
      await search.fill(otherOp);
      await otherRow.click();
      await foundAs.waitFor();
      await openMarked.click();
      await heading(page).filter({ hasText: otherName }).waitFor();
      await page.getByRole("alert").filter({ hasText: "Flows: refused, as made up" }).waitFor();
      expect("the reason, as it was sent", await why.inputValue(), "Flows: refused out of sight");
      await page.getByRole("button", { name: "Keep the mark" }).click();
    });

    await step("the mark is undone with why there, too short said at its field, and a read of the record under way does not bring the mark back", async () => {
      await search.fill(otherOp);
      await otherRow.click();
      await foundAs.waitFor();
      const held = await holdRecord(otherId);
      await openMarked.click();
      await page.getByRole("button", { name: "Not the same person: undo" }).click();
      const why = page.getByLabel("Why they are not the same person");
      await why.fill("no");
      await page.getByRole("button", { name: "Undo the mark" }).click();
      expect("the reason, said too short", await readOut(why), "Say why, in 3 to 500 characters.");
      await why.fill("Different mothers, checked with the patient");
      // The read held has the record as it was before the undo.
      await held.answered();
      // The search asked again after the undo is held too: the row shown says it from the answer.
      const rows = await holdRead(page, url => url.pathname === "/patients" && url.searchParams.has("q"));
      await page.getByRole("button", { name: "Undo the mark" }).click();
      await page.getByRole("status").filter({ hasText: `${otherOp} is a record of its own again` }).waitFor();
      expect("the row found, leading to the record kept", await otherRow.getByText("Same person as", { exact: false }).count(), 0);
      await rows.give();
      await held.give();
      expect("the mark, shown again", await page.getByText(`Marked as the same person as ${opNumber}`, { exact: true }).count(), 0);
      await page.getByRole("button", { name: "Registered twice" }).waitFor();
      expect("the record marked before", (await recordOf(otherId)).sameAs, null);
    });

    await step("the passport is added anyway, as someone else's number too", async () => {
      sent.length = 0;
      await search.fill(familyName);
      await asha.click();
      await heading(page).filter({ hasText: /^Asha Wanjiku / }).waitFor();
      await correct.click();
      await page.getByRole("button", { name: "Add another number" }).click();
      await page.getByLabel("Kind of ID").selectOption("passport");
      await page.getByLabel("The new number").fill(passport);
      await save.click();
      const caution = page.getByRole("alert").filter({ hasText: "Another patient has this number" });
      await caution.getByRole("button", { name: "Add it anyway: this is someone else" }).click();
      await page.getByRole("status").filter({ hasText: "Saved: a new ID number." }).waitFor();
      expect("what was sent", sent.map(change => change.body), [{ type: "passport", value: passport }, { type: "passport", value: passport, confirmNotDuplicate: true }]);
      expect("the ID numbers", (await recordOf(patientId)).identifiers.map(identifier => identifier.type).sort(), ["national_id", "passport"]);
    });

    const nationalId = `N${RUN}`.toUpperCase();
    await step("an ID number on file is corrected in place, its kind and number sent together; corrected to one the record has already, that is said at the number", async () => {
      sent.length = 0;
      const onFile = (await recordOf(patientId)).identifiers.find(identifier => identifier.type === "national_id")!;
      await correct.click();
      await page.getByRole("button", { name: "Change the National ID" }).click();
      const changing = page.getByRole("group", { name: "Change the National ID" });
      await changing.getByLabel("Number", { exact: true }).fill(nationalId);
      await save.click();
      await page.getByRole("status").filter({ hasText: "Saved: the National ID on file." }).waitFor();
      expect("what was sent", sent.map(change => [change.method, change.path, change.body]), [["PATCH", `/patients/${patientId}/identifiers/${onFile.id}`, { type: "national_id", value: nationalId }]]);
      expect("the ID number", (await recordOf(patientId)).identifiers.find(identifier => identifier.id === onFile.id)?.value, nationalId);

      sent.length = 0;
      await correct.click();
      await page.getByRole("button", { name: "Change the National ID" }).click();
      await changing.getByLabel("Kind of ID").selectOption("passport");
      await changing.getByLabel("Number", { exact: true }).fill(passport);
      await save.click();
      const number = changing.getByLabel("Number", { exact: true });
      await page.getByText("This patient already has this number", { exact: true }).waitFor();
      expect("the number, said not right", await readOut(number), "This patient already has this number");
      expect("what was sent", sent.map(change => change.body), [{ type: "passport", value: passport }]);
      await changing.getByRole("button", { name: "Leave the National ID as it was" }).click();
      expect("the number, as on file", await page.getByRole("listitem").filter({ hasText: "National ID" }).getByText(nationalId, { exact: true }).count(), 1);
      await page.getByRole("button", { name: "Leave as it was" }).click();
    });

    await step("corrected to another record's number, that record is said and it is corrected anyway; the only identity document corrected to another kind asks why there is none, and asks no longer once a passport is typed, which is added first; asked again, the reason is sent first", async () => {
      sent.length = 0;
      const onFile = (await recordOf(otherId)).identifiers[0];
      await search.fill(otherName);
      await otherRow.click();
      await heading(page).filter({ hasText: otherName }).waitFor();
      await correct.click();
      await page.getByRole("button", { name: "Change the Passport" }).click();
      const changing = page.getByRole("group", { name: "Change the Passport" });
      await changing.getByLabel("Kind of ID").selectOption("national_id");
      await changing.getByLabel("Number", { exact: true }).fill(nationalId);
      await save.click();
      const caution = changing.getByRole("alert").filter({ hasText: "Another patient has this number" });
      await caution.getByText(/^Asha Wanjiku /).waitFor();
      await caution.getByRole("button", { name: "Correct it anyway: this is someone else" }).click();
      await page.getByRole("status").filter({ hasText: "Saved: the Passport on file." }).waitFor();
      const asSent = { type: "national_id", value: nationalId };
      expect("what was sent", sent.map(change => [change.path, change.body]), [[`/patients/${otherId}/identifiers/${onFile.id}`, asSent], [`/patients/${otherId}/identifiers/${onFile.id}`, { ...asSent, confirmNotDuplicate: true }]]);

      // Corrected to another kind with a passport added in the same press: the passport is added first.
      sent.length = 0;
      const secondPassport = `Q${RUN}`.toUpperCase();
      await correct.click();
      await page.getByRole("button", { name: "Change the National ID" }).click();
      await page.getByRole("group", { name: "Change the National ID" }).getByLabel("Kind of ID").selectOption("sha_number");
      await save.click();
      await page.getByText("No identity document would be left on file: choose why there is none.", { exact: true }).waitFor();
      expect("what was sent", sent.length, 0);
      await page.getByRole("button", { name: "Add another number" }).click();
      await page.getByLabel("Kind of ID").last().selectOption("passport");
      await page.getByLabel("The new number").fill(secondPassport);
      // With a passport typed, why there is none is no longer asked.
      await page.getByRole("group", { name: "Why there is none" }).waitFor({ state: "detached" });
      await save.click();
      await page.getByRole("status").filter({ hasText: "Saved: the National ID on file and a new ID number." }).waitFor();
      expect("what was sent, the passport first", sent.map(change => [change.path, change.body]), [[`/patients/${otherId}/identifiers`, { type: "passport", value: secondPassport }], [`/patients/${otherId}/identifiers/${onFile.id}`, { type: "sha_number", value: nationalId }]]);
      const added = (await recordOf(otherId)).identifiers.find(identifier => identifier.type === "passport")!;
      expect("the ID numbers", (await recordOf(otherId)).identifiers.map(identifier => [identifier.type, identifier.value]).sort(), [["passport", secondPassport], ["sha_number", nationalId]]);

      sent.length = 0;
      await correct.click();
      await page.getByRole("button", { name: "Change the Passport" }).click();
      await page.getByRole("group", { name: "Change the Passport" }).getByLabel("Kind of ID").selectOption("sha_number");
      await save.click();
      await page.getByText("No identity document would be left on file: choose why there is none.", { exact: true }).waitFor();
      expect("what was sent", sent.length, 0);
      await page.getByRole("group", { name: "Why there is none" }).getByRole("button", { name: "Not carrying it today" }).click();
      await save.click();
      await page.getByRole("status").filter({ hasText: "Saved: the Passport on file and why there is no ID." }).waitFor();
      expect("what was sent, the reason first", sent.map(change => [change.path, change.body]), [[`/patients/${otherId}`, { noIdReason: "not_carried" }], [`/patients/${otherId}/identifiers/${added.id}`, { type: "sha_number", value: secondPassport }]]);
      const record = await recordOf(otherId);
      expect("the record", [record.noIdReason, record.identifiers.map(identifier => [identifier.type, identifier.value]).sort()], ["not_carried", [["sha_number", nationalId], ["sha_number", secondPassport]]]);
      await search.fill(familyName);
    });

    await step("a correction made at another desk, read once the form is open, shows in it and is kept: only what this clerk changed is sent", async () => {
      sent.length = 0;
      await elsewhere("where they live, corrected elsewhere", { residence: "Soko ya Pili" });
      // Opened again from the search: the record read before shows at once, and the form opens from it.
      const held = await holdRecord(patientId);
      await asha.click();
      await correct.click();
      const residence = page.getByLabel(/^Where they live/);
      expect("where they live, as read before", await residence.inputValue(), "Mlimani village");
      await page.getByLabel("Phone", { exact: true }).fill("0700 000 011");
      await held.give();
      expect("where they live, as read since", await residence.inputValue(), "Soko ya Pili");
      await save.click();
      await page.getByRole("status").filter({ hasText: "Saved: the phone number." }).waitFor();
      expect("what was sent", sent.map(change => change.body), [{ phone: "0700 000 011" }]);
      const record = await recordOf(patientId);
      expect("the record", [record.phone, record.residence], ["+254700000011", "Soko ya Pili"]);
    });

    await step("marked again from the newer record while its read is under way: the read does not undo the mark on screen", async () => {
      sent.length = 0;
      await search.fill(otherName);
      const held = await holdRecord(otherId);
      await otherRow.click();
      await heading(page).filter({ hasText: otherName }).waitFor();
      await page.getByRole("button", { name: "Registered twice" }).click();
      await page.getByRole("searchbox", { name: "Find the other record" }).fill(familyName);
      await page.getByRole("list", { name: "Other records found" }).getByRole("button", { name: /^Asha Wanjiku / }).click();
      // The read held has the record as it was before the mark.
      await held.answered();
      const rows = await holdRead(page, url => url.pathname === "/patients" && url.searchParams.get("q") === otherName);
      await page.getByRole("button", { name: `Mark as the same person as ${opNumber}` }).click();
      await page.getByRole("status").filter({ hasText: `${otherOp} is marked as the same person as ${opNumber}` }).waitFor();
      expect("the row found, leading to the record kept", await otherRow.getByText(`Same person as ${opNumber}`, { exact: false }).count(), 1);
      await rows.give();
      await held.give();
      // With their visit open: Next, and the record kept a press away.
      await openKept.waitFor();
      expect("the record marked", (await recordOf(otherId)).sameAs?.id, patientId);
    });

    await step("an undo's reason left for another patient is kept; one answered while the clerk is away is said once back, not again once marked anew; the keyboard goes back to the main button", async () => {
      await page.getByRole("button", { name: "Not the same person: undo" }).click();
      const why = page.getByLabel("Why they are not the same person");
      await why.fill("Flows: different fathers");
      await search.fill(familyName);
      await asha.click();
      await heading(page).filter({ hasText: /^Asha Wanjiku / }).waitFor();
      await search.fill(otherOp);
      await otherRow.click();
      await foundAs.waitFor();
      await openMarked.click();
      await heading(page).filter({ hasText: otherName }).waitFor();
      expect("the reason, as it was left", await why.inputValue(), "Flows: different fathers");
      // The answer is held back until the clerk is on another patient, then let through while they are away.
      const undoCall = `${API_URL}/patients/${otherId}/same-person/undo`;
      let release = () => {};
      const held = new Promise<void>(resolve => (release = resolve));
      let landed = () => {};
      const given = new Promise<void>(resolve => (landed = resolve));
      await page.route(undoCall, async (route) => {
        const answered = await route.fetch();
        await held;
        await route.fulfill({ response: answered });
        landed();
      });
      await page.getByRole("button", { name: "Undo the mark" }).click();
      await search.fill(familyName);
      await asha.click();
      await heading(page).filter({ hasText: /^Asha Wanjiku / }).waitFor();
      release();
      await within("the undo's answer", given);
      await page.unroute(undoCall);
      await search.fill(otherOp);
      await otherRow.getByText("Same person as", { exact: false }).waitFor({ state: "detached" });
      await otherRow.click();
      await heading(page).filter({ hasText: otherName }).waitFor();
      const ownAgain = page.getByRole("status").filter({ hasText: `${otherOp} is a record of its own again` });
      await ownAgain.waitFor();
      const next = page.getByRole("button", { name: "Find the next patient" });
      expect("the keyboard, on the main button once the undo is said", await focused(next), true);
      // Another form opened clears what was said; left, the keyboard is back on the main button.
      await page.getByRole("button", { name: "Tests only, from an outside doctor's request" }).click();
      await page.getByRole("button", { name: "Back to the record" }).click();
      expect("the undo, said once", await ownAgain.count(), 0);
      expect("the keyboard, back from the outside request", await focused(next), true);
      await page.getByRole("button", { name: "Registered twice" }).click();
      await page.getByRole("button", { name: "Leave as it was" }).click();
      expect("the keyboard, back from marking", await focused(next), true);
      await page.getByRole("button", { name: "Registered twice" }).click();
      await page.getByRole("searchbox", { name: "Find the other record" }).fill(familyName);
      await page.getByRole("list", { name: "Other records found" }).getByRole("button", { name: /^Asha Wanjiku / }).click();
      await page.getByRole("button", { name: `Mark as the same person as ${opNumber}` }).click();
      await page.getByRole("status").filter({ hasText: `${otherOp} is marked as the same person as ${opNumber}` }).waitFor();
      expect("the undo answered before, said again", await ownAgain.count(), 0);
      expect("the reason sent before, kept", await why.count(), 0);
      expect("the record marked", (await recordOf(otherId)).sameAs?.id, patientId);
    });

    await step("the mark is undone, and the other patient's visit closed, through the API", async () => {
      if (!facilityId || !otherId)
        return;
      if ((await recordOf(otherId)).sameAs)
        expect("undoing the mark", (await context.request.post(`${API_URL}/patients/${otherId}/same-person/undo`, { headers: as(), data: { reason: "Flows: put back as it was" } })).status(), 200);
      if (otherVisitId)
        expect("the other patient's visit, closed", (await context.request.post(`${API_URL}/encounters/${otherVisitId}/left-unseen`, { headers: as() })).status(), 200);
    }, { always: true });

    await context.close();
  },
};

const cashierFlow: Flow = {
  name: "cashier",
  about: "the cashier sees who has money due, opens a patient's bill, takes part in cash, asks for a waiver, uses credit and takes the rest of what the patient owes, and closes the shift",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    // The front desk, at another computer: it sends a made-up patient to the lab, so a visit has money due.
    const clerk = await request.newContext();
    const familyName = `Flows${RUN}`;
    const name = `Neema ${familyName}`;
    const row = page.getByRole("button", { name: new RegExp(`^${name}`) });
    let facilityId = "";
    let visitId = "";
    let patientId = "";
    let waiverId = "";
    let testItems: string[] = [];
    let paid = false;
    const asClerk = { "x-facility-id": "", "origin": APP_URL };
    // A visit's bill is part of the patient's record, and reading it is audited: the page reads none until one is chosen.
    const billReads: string[] = [];
    page.on("request", (sent) => {
      const url = new URL(sent.url());
      if (url.origin === new URL(API_URL).origin && sent.method() === "GET" && /^\/encounters\/[\w-]+\/charges$/.test(url.pathname))
        billReads.push(url.pathname);
    });
    // What the API's list of money due says of the made-up visit. The list comes oldest first, 200 at a time, so pages are read until it is found or the list ends.
    const dueOnVisit = async (): Promise<{ encounterId: string; dueCents: number } | undefined> => {
      for (let offset = 0; ;) {
        const answered = await context.request.get(`${API_URL}/cashier/due?offset=${offset}`, { headers: { "x-facility-id": facilityId } });
        expect("reading the list of money due", answered.status(), 200);
        const { visits } = await answered.json() as { visits: { encounterId: string; dueCents: number }[] };
        const visit = visits.find(due => due.encounterId === visitId);
        if (visit || visits.length < 200)
          return visit;
        offset += visits.length;
      }
    };

    await step("the front desk sends a made-up patient to the lab with tests they asked for, which are charged", async () => {
      await apiSignIn(clerk, seeded("frontdesk"), SEED_PASSWORD);
      const { facilities } = await (await clerk.get(`${API_URL}/me/facilities`)).json() as { facilities: { id: string; name: string }[] };
      facilityId = facilities.find(facility => facility.name === "Sample Hospital")?.id ?? "";
      asClerk["x-facility-id"] = facilityId;
      const registered = await clerk.post(`${API_URL}/patients`, { headers: asClerk, data: { givenName: "Neema", familyName, sex: "female", dateOfBirth: "1993-02-17", noPhoneReason: "no_phone", noIdReason: "not_carried" } });
      expect("registering the patient", registered.status(), 201);
      patientId = (await registered.json() as { id: string }).id;
      const opened = await clerk.post(`${API_URL}/encounters`, { headers: asClerk, data: { patientId, kind: "opd", queueAt: null } });
      expect("opening the visit", opened.status(), 201);
      visitId = (await opened.json() as { id: string }).id;
      const { tests } = await (await clerk.get(`${API_URL}/lab-tests`, { headers: { "x-facility-id": facilityId } })).json() as { tests: { id: string; name: string }[] };
      const malaria = tests.find(test => test.name === "Malaria rapid test");
      const entered = await clerk.post(`${API_URL}/encounters/${visitId}/walk-in-orders`, { headers: asClerk, data: { selfRequested: true, labTestIds: [malaria?.id] } });
      expect("entering the test", entered.status(), 201);
      testItems = (await entered.json() as { items: { id: string }[] }).items.map(item => item.id);
    });

    await step("the cashier lands on the cashier's desk, named in the header, with nobody chosen", async () => {
      await authRoom(1);
      await signInAs(page, seeded("cashier"), SEED_PASSWORD);
      await page.waitForURL("**/cashier");
      await page.locator("header").getByText("Cashier", { exact: true }).waitFor();
      await heading(page).filter({ hasText: "Nobody chosen yet" }).waitFor();
    });

    await step("the money due list names the patient with what is due, and no bill is read before one is chosen", async () => {
      await row.waitFor();
      expect("the amount due on the row", await row.getByText(/^KES /).innerText(), "KES 300");
      await row.hover();
      await page.waitForTimeout(1_000);
      expect("bills read before choosing", billReads, []);
    });

    await step("choosing the patient opens their bill: who, which visit, each line, and what is to pay", async () => {
      await row.click();
      await heading(page).filter({ hasText: name }).waitFor();
      expect("the address", new URL(page.url()).search, `?visit=${visitId}`);
      expect("the row, marked chosen", await row.getAttribute("aria-pressed"), "true");
      await page.getByText(/· today's outpatient visit$/).waitFor();
      const bill = page.getByRole("table", { name: "The bill" });
      await bill.locator("tbody tr").first().waitFor();
      expect("the lines", await bill.locator("tbody tr").allInnerTexts(), ["Malaria rapid test\t1\tKES 300"]);
      expect("what is to pay", await bill.locator("tfoot tr").allInnerTexts(), ["To pay\tKES 300"]);
      expect("bills read", billReads, [`/encounters/${visitId}/charges`]);
    });

    await step("the shift shows its float, not the cash taken nor what should be in the drawer", async () => {
      const shift = page.getByRole("region", { name: "Your shift" });
      await shift.getByText(/^(Opened|No shift open)$/).first().waitFor();
      // A run stopped between closing the shift and opening the next leaves none: one is opened, as at a shift's start.
      if (await shift.getByText("No shift open").count() > 0) {
        await shift.getByLabel("Cash in the drawer now, in shillings").fill("2000");
        await shift.getByRole("button", { name: "Open my shift" }).click();
      }
      await shift.getByText(/, float KES [\d,]+$/).waitFor();
      expect("the figures the count is checked against", await shift.getByText(/^(Cash taken|Should be in the drawer)$/).count(), 0);
    });

    await step("an M-Pesa payment not chosen yet is asked for, and read out with the payments, though none is shown", async () => {
      const posts: string[] = [];
      const listen = (sent: PageRequest) => void (sent.method() === "POST" && posts.push(new URL(sent.url()).pathname));
      page.on("request", listen);
      await page.getByRole("button", { name: "M-Pesa, paid to the paybill" }).click();
      const payments = page.getByRole("group", { name: "M-Pesa, paid to the paybill" });
      await payments.getByLabel("Find the payment").fill("no such payment");
      await page.getByRole("button", { name: "Record the payment chosen and print the receipt" }).click();
      await page.getByText("Choose the payment from the list.", { exact: true }).waitFor();
      expect("payments shown", await payments.getByRole("button").count(), 0);
      expect("read out with the group", await readOut(payments), "Choose the payment from the list.");
      page.off("request", listen);
      expect("writes sent", posts, []);
    });

    await step("part paid in cash through a lost answer is billed and recorded once, under one key, and its receipt opens", async () => {
      await page.getByRole("button", { name: "Cash", exact: true }).click();
      const amount = page.getByLabel("Amount, in shillings");
      expect("the amount, at first what is due", await amount.inputValue(), "300");
      // Spaces before it count towards a length limit, which would leave another amount.
      await typeInFull("the amount", amount, "          100");
      const keys: Record<string, string[]> = { bill: [], pay: [] };
      let answerLost = false;
      // A refused payment fails the step at once, with its status, instead of waiting for the lost answer.
      let refused: (status: number) => void = () => {};
      const refusal = new Promise<never>((_, reject) => {
        refused = status => reject(new Error(`the payment, before its answer is lost: expected it recorded, got HTTP ${status}`));
      });
      refusal.catch(() => {});
      const billOrPay = (url: URL) => url.pathname === `/encounters/${visitId}/bill-now` || url.pathname === "/payments";
      await page.route(billOrPay, async (route) => {
        const pay = new URL(route.request().url()).pathname === "/payments";
        keys[pay ? "pay" : "bill"].push(route.request().headers()["idempotency-key"] ?? "");
        if (!pay || answerLost)
          return route.continue();
        answerLost = true;
        // Billed and paid, but the answer never reaches the page. A refusal goes through to the page.
        const answered = await route.fetch();
        if (!answered.ok()) {
          refused(answered.status());
          return route.fulfill({ response: answered });
        }
        paid = true;
        await route.abort("connectionreset");
      });
      // The receipt's tab opens at the press, and closes when no answer comes.
      const [lost] = await Promise.all([context.waitForEvent("page"), page.getByRole("button", { name: "Record KES 100 in cash and print the receipt" }).click()]);
      await Promise.race([alert(page, "No answer: the connection dropped").waitFor(), refusal]);
      if (!lost.isClosed())
        await lost.waitForEvent("close");
      expect("the amount, held as sent", [await amount.inputValue(), await amount.isDisabled()], ["100", true]);
      const [receipt, replayed] = await Promise.all([
        context.waitForEvent("page"),
        page.waitForResponse(response => new URL(response.url()).pathname === "/payments" && response.request().method() === "POST"),
        page.getByRole("button", { name: "Try again: record the payment" }).click(),
      ]);
      expect("the payment's answer, replayed", replayed.headers()["idempotent-replayed"], "true");
      await page.unroute(billOrPay);
      const [first] = keys.bill;
      expect("one key for the action, sent twice for each request", [keys.bill.length, keys.pay.length, keys.bill[1] === first, keys.pay[1] === keys.pay[0], first.endsWith(".bill"), keys.pay[0] === `${first.slice(0, -".bill".length)}.pay`], [2, 2, true, true, true, true]);
      await page.getByRole("status").filter({ hasText: /^KES 100 paid\. Receipt RCT-/ }).waitFor();
      await page.getByText("KES 200 is still to pay on this visit.").waitFor();
      await receipt.waitForURL(/^blob:/);
      await receipt.close();
      expect("the row on Money due", await row.getByText(/^KES /).innerText(), "KES 200");
    });

    await step("a waiver is asked for on the bill, with the reason, and until approved the amount is still due; what was typed for the payment and the waiver is kept between them", async () => {
      // Typed for the payment, then the waiver asked for first.
      await page.getByLabel("Amount, in shillings").fill("150");
      await page.getByRole("button", { name: "Ask for a waiver" }).click();
      const bill = page.getByRole("button", { name: /^INV-\S+, KES 200 owed$/ });
      await bill.waitFor();
      await page.getByRole("button", { name: "Ask for the waiver" }).click();
      await page.getByText("Choose the bill.", { exact: true }).waitFor();
      expect("read out with the bill", await readOut(bill), "Choose the bill.");
      await bill.click();
      const amount = page.getByLabel("Amount to waive, in shillings");
      expect("the amount, at first all the bill owes", await amount.inputValue(), "200");
      // Backspaced over, as a cashier would: it stays empty, rather than filling itself with the bill again for "50" to follow.
      // From its end: the keyboard starts at its beginning, where there is nothing to backspace over.
      await amount.press("End");
      const left: string[] = [];
      for (let digit = 0; digit < 3; digit++) {
        await amount.press("Backspace");
        left.push(await amount.inputValue());
      }
      await amount.pressSequentially("50");
      expect("the amount, backspaced over and typed again", [...left, await amount.inputValue()], ["20", "2", "", "50"]);
      await typeInFull("the amount to waive", amount, "           50");
      await page.getByLabel("Why").fill("Flows: the in-charge said so");
      // Back to the payment and here again: what was typed for the waiver is still there.
      await page.getByRole("button", { name: "Back to taking payment" }).click();
      await page.getByRole("button", { name: "Ask for a waiver" }).click();
      expect("the waiver, as typed before going back", [await bill.getAttribute("aria-pressed"), await amount.inputValue(), await page.getByLabel("Why").inputValue()], ["true", "           50", "Flows: the in-charge said so"]);
      const [asked] = await Promise.all([
        page.waitForResponse(response => /\/invoices\/[\w-]+\/adjustments$/.test(new URL(response.url()).pathname) && response.request().method() === "POST"),
        page.getByRole("button", { name: "Ask for a waiver of KES 50" }).click(),
      ]);
      waiverId = (await asked.json() as { id: string }).id;
      await page.getByRole("status").filter({ hasText: /^Waiver of KES 50 asked for, on INV-/ }).waitFor();
      // The bill says the waiver waits for the in-charge, so nobody asks for it again.
      await page.getByText(/^A waiver of KES 50 on INV-\S+, asked for at \d\d:\d\d, waits for the in-charge\.$/).waitFor();
      expect("what the API says is due, the waiver not approved yet", (await dueOnVisit())?.dueCents, 20_000);
      await page.getByRole("button", { name: "Back to taking payment" }).click();
      expect("the payment's amount, as typed before the waiver", await page.getByLabel("Amount, in shillings").inputValue(), "150");
    });

    await step("what the patient owes on bills out opens at the cashier for them, credit on the account goes on the bill, and the rest by bank transfer settles it", async () => {
      // Paid before, naming only the patient: credit on their account.
      const credited = await context.request.post(`${API_URL}/payments`, { headers: { "x-facility-id": facilityId, "origin": APP_URL }, data: { patientId, method: "bank", reference: `FT FLOWS ${RUN} CREDIT`, amountCents: 10_000 } });
      expect("paying in credit", credited.status(), 201);
      paid = true;
      await page.goto(`${APP_URL}/cashier?patient=${patientId}`);
      await heading(page).filter({ hasText: name }).waitFor();
      const bill = page.getByRole("button", { name: /^INV-.*KES 200 still owed, of KES 300/ });
      expect("the oldest bill owing, chosen", await bill.getAttribute("aria-pressed"), "true");
      const credit = page.getByRole("region", { name: "Credit on the account" });
      await credit.getByText(/^KES 100, paid \d\d:\d\d$/).waitFor();
      await credit.getByRole("button", { name: /^Use the credit on INV-/ }).click();
      await page.getByRole("status").filter({ hasText: /^KES 100 of the credit went on INV-/ }).waitFor();
      await page.getByRole("button", { name: /^INV-.*KES 100 still owed, of KES 300/ }).waitFor();
      await page.getByRole("button", { name: "Card or bank" }).click();
      await page.getByRole("button", { name: "Bank transfer" }).click();
      await page.getByText("Paid to the bank's own paybill? It goes here, not under M-Pesa.").waitFor();
      await page.getByLabel("The transfer's reference").fill(`FT FLOWS ${RUN}`);
      expect("the amount, what the bill owes", await page.getByLabel("Amount, in shillings").inputValue(), "100");
      const [receipt] = await Promise.all([context.waitForEvent("page"), page.getByRole("button", { name: "Record KES 100 by bank transfer and print the receipt" }).click()]);
      await page.getByRole("status").filter({ hasText: /^Paid in full\. Receipt RCT-/ }).waitFor();
      await page.getByText("Nothing more is owed on this bill.").waitFor();
      await receipt.waitForURL(/^blob:/);
      await receipt.close();
      await row.waitFor({ state: "detached" });
      expect("the visit, on the API's list of money due", await dueOnVisit(), undefined);
    });

    await step("closing the shift with the drawer counted says what was expected only then, and that it is right; a new shift opens with its float", async () => {
      const shift = page.getByRole("region", { name: "Your shift" });
      // The screen does not say what should be there, so the API is asked.
      const read = await context.request.get(`${API_URL}/cashier-shifts/current`, { headers: { "x-facility-id": facilityId } });
      const expected = ((await read.json() as { shift: { expectedCashCents: number } }).shift.expectedCashCents / 100).toLocaleString("en-KE");
      await shift.getByRole("button", { name: "Close my shift and count the drawer" }).click();
      await shift.getByText("What should be there shows then.").waitFor();
      expect("the figures the count is checked against", await shift.getByText(/^(Cash taken|Should be in the drawer)$/).count(), 0);
      await typeInFull("the cash counted", shift.getByLabel("Cash counted in the drawer, in shillings"), `          ${expected}`);
      await shift.getByRole("button", { name: "Close my shift", exact: true }).click();
      await shift.getByRole("status").filter({ hasText: "Your shift is closed" }).filter({ hasText: `KES ${expected} was expected.` }).filter({ hasText: "The drawer is right." }).waitFor();
      await typeInFull("the float", shift.getByLabel("Cash in the drawer now, in shillings"), "          2,000");
      await shift.getByRole("button", { name: "Open my shift" }).click();
      await shift.getByText(/^\d\d:\d\d, float KES 2,000$/).waitFor();
      expect("the closed shift's message, once the next is open", await shift.getByText("Your shift is closed").count(), 0);
    });

    await step("the waiver is withdrawn, and the visit cancelled, or settled once paid into, so no list keeps a made-up patient", async () => {
      const asCashier = { "x-facility-id": facilityId, "origin": APP_URL };
      if (waiverId) {
        const withdrawn = await context.request.post(`${API_URL}/adjustments/${waiverId}/withdraw`, { headers: asCashier });
        expect("withdrawing the waiver", withdrawn.status(), 200);
      }
      // A paid visit keeps its payments, which only finance reverses: what a failed run left owing is paid off instead.
      if (visitId && paid) {
        const owing = await dueOnVisit();
        if (owing) {
          const settled = await context.request.post(`${API_URL}/payments`, { headers: asCashier, data: { patientId, method: "bank", reference: `FT FLOWS ${RUN} CLEAN`, amountCents: owing.dueCents, encounterId: visitId } });
          expect(`settling the ${owing.dueCents / 100} shillings a failed run left owing on visit ${visitId}`, settled.status(), 201);
        }
        return;
      }
      if (!visitId)
        return;
      for (const item of testItems) {
        const cancelled = await clerk.post(`${API_URL}/order-items/${item}/cancel`, { headers: asClerk, data: { reason: "Entered by pnpm flows" } });
        expect("cancelling the test", cancelled.status(), 200);
      }
      const cancelled = await clerk.post(`${API_URL}/encounters/${visitId}/cancel`, { headers: asClerk, data: { reason: "Opened by pnpm flows" } });
      expect("cancelling the visit", cancelled.status(), 200);
    }, { always: true });

    await clerk.dispose();
    await context.close();
  },
};

const approvalsFlow: Flow = {
  name: "approvals",
  about: "finance sees what waits, by type: approves a refund through a lost answer under one key, a payment's reversal, which reverses it, and a waiver, which comes off the bill, and rejects another with its reason kept while a third is looked at; approves stock written off and put back, which moves the shelf, and new prices, once what they change is read, and rejects others; looks back 31 days; the administrator looks first at a locked record opened and reviews it with a note",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    // The front desk, the cashier and the doctor, at other computers: a made-up patient's test is billed and two waivers
    // asked for on it; a second pays twice, and the cashier asks for one back and the other reversed; a third's locked
    // record is opened by the doctor.
    const clerk = await request.newContext();
    const cashier = await request.newContext();
    const familyName = `FlowsW${RUN}`;
    const name = `Imani ${familyName}`;
    const payer = `Baraka ${familyName}`;
    const opened = `Zawadi ${familyName}`;
    let facilityId = "";
    let visitId = "";
    let patientId = "";
    let invoiceId = "";
    let testItems: string[] = [];
    let cashierName = "";
    let refundId = "";
    let reversalId = "";
    let reversedPaymentId = "";
    let lockedId = "";
    let lockedVisitId = "";
    const waivers: { id: string; amountCents: number; reason: string }[] = [];
    let keeper: APIRequestContext | null = null;
    let admin: APIRequestContext | null = null;
    let storeId = "";
    let batchId = "";
    let itemName = "";
    /** What the shelf held of the batch before the flow, for the end to put back. */
    let held = 0;
    let priced: { id: string; name: string; cashPriceCents: number; baseUnit: string | null; packSize: number | null }[] = [];
    const priceRequests: string[] = [];
    const NOTE = `Flows: approvals ${RUN}`;
    const as = () => ({ "x-facility-id": facilityId, "origin": APP_URL });
    const ok = async (what: string, sent: Promise<APIResponse>, status = 200) => {
      const answered = await sent;
      expect(what, answered.status(), status);
      return answered.json();
    };
    // What the API's list of money due says is due on the made-up visit: the list comes oldest first, 200 at a time.
    const dueOnVisit = async () => {
      for (let offset = 0; ;) {
        const answered = await cashier.get(`${API_URL}/cashier/due?offset=${offset}`, { headers: { "x-facility-id": facilityId } });
        expect("reading the list of money due", answered.status(), 200);
        const { visits } = await answered.json() as { visits: { encounterId: string; dueCents: number }[] };
        const visit = visits.find(due => due.encounterId === visitId);
        if (visit || visits.length < 200)
          return visit?.dueCents;
        offset += visits.length;
      }
    };
    // One of the made-up visit's waivers, as the API keeps it now.
    const waiverNow = async (id: string) => {
      const answered = await cashier.get(`${API_URL}/adjustments?encounterId=${visitId}`, { headers: { "x-facility-id": facilityId } });
      expect("reading the visit's waivers", answered.status(), 200);
      const { adjustments } = await answered.json() as { adjustments: { id: string; status: string; rejectionReason: string | null; rejectionNote: string | null }[] };
      return adjustments.find(adjustment => adjustment.id === id);
    };
    const list = () => page.getByRole("region", { name: "Waiting for you" });
    const row = (who: string, amount?: string) => list().getByRole("button").filter({ hasText: who }).filter({ hasText: amount ?? "" });
    const fact = (label: string) => page.locator("dt", { hasText: label }).first().locator("xpath=following-sibling::dd").innerText();
    const register = async (givenName: string) => (await ok(`registering ${givenName}`, clerk.post(`${API_URL}/patients`, { headers: as(), data: { givenName, familyName, sex: "female", dateOfBirth: "1988-06-02", noPhoneReason: "no_phone", noIdReason: "not_carried" } }), 201) as { id: string }).id;

    await step("the front desk sends a made-up patient to the lab, and the cashier bills the test and asks for two waivers on it", async () => {
      await apiSignIn(clerk, seeded("frontdesk"), SEED_PASSWORD);
      const { facilities } = await (await clerk.get(`${API_URL}/me/facilities`)).json() as { facilities: { id: string; name: string }[] };
      facilityId = facilities.find(facility => facility.name === "Sample Hospital")?.id ?? "";
      patientId = await register("Imani");
      visitId = (await ok("opening the visit", clerk.post(`${API_URL}/encounters`, { headers: as(), data: { patientId, kind: "opd", queueAt: null } }), 201) as { id: string }).id;
      const { tests } = await (await clerk.get(`${API_URL}/lab-tests`, { headers: { "x-facility-id": facilityId } })).json() as { tests: { id: string; name: string }[] };
      const entered = await ok("entering the test", clerk.post(`${API_URL}/encounters/${visitId}/walk-in-orders`, { headers: as(), data: { selfRequested: true, labTestIds: [tests.find(test => test.name === "Malaria rapid test")?.id] } }), 201) as { items: { id: string }[] };
      testItems = entered.items.map(item => item.id);
      await apiSignIn(cashier, seeded("cashier"), SEED_PASSWORD);
      invoiceId = (await ok("billing the test", cashier.post(`${API_URL}/encounters/${visitId}/bill-now`, { headers: as() }), 201) as { id: string }).id;
      for (const [amountCents, reason] of [[10_000, "Flows: to approve"], [5_000, "Flows: to reject"]] as const) {
        const waiver = await ok("asking for a waiver", cashier.post(`${API_URL}/invoices/${invoiceId}/adjustments`, { headers: as(), data: { kind: "waiver", amountCents, reason } }), 201) as { id: string; requestedByName: string };
        waivers.push({ id: waiver.id, amountCents, reason });
        cashierName = waiver.requestedByName;
      }
    });

    await step("a second made-up patient pays twice, and the cashier asks for one back and the other reversed", async () => {
      const payerId = await register("Baraka");
      const pay = async (amountCents: number, reference: string) => (await ok("taking a payment", cashier.post(`${API_URL}/payments`, { headers: as(), data: { patientId: payerId, method: "bank", reference, amountCents } }), 201) as { id: string }).id;
      const kept = await pay(30_000, `FT FLOWS ${RUN} KEPT`);
      refundId = (await ok("asking for a refund", cashier.post(`${API_URL}/payments/${kept}/refunds`, { headers: as(), data: { reason: "Flows: paid twice" } }), 201) as { id: string }).id;
      reversedPaymentId = await pay(20_000, `FT FLOWS ${RUN} TWICE`);
      reversalId = (await ok("asking for a reversal", cashier.post(`${API_URL}/payments/${reversedPaymentId}/reversals`, { headers: as(), data: { reason: "recorded_twice" } }), 201) as { id: string }).id;
    });

    await step("a third made-up patient's record is locked, and the doctor opens it", async () => {
      lockedId = await register("Zawadi");
      lockedVisitId = (await ok("opening the visit", clerk.post(`${API_URL}/encounters`, { headers: as(), data: { patientId: lockedId, kind: "opd", queueAt: null } }), 201) as { id: string }).id;
      const admin = await elsewhereAs("admin");
      await ok("locking the record of a known person", admin.put(`${API_URL}/patients/${lockedId}/record-lock`, { headers: as(), data: { recordLock: "known_person", reason: "Flows: a known person" } }));
      const doctor = await elsewhereAs("doctor");
      await ok("opening the locked record", doctor.post(`${API_URL}/patients/${lockedId}/break-glass`, { headers: as(), data: { reason: "Flows: an old result to check" } }), 201);
      await doctor.dispose();
      await admin.dispose();
    });

    await step("finance lands on Approvals, named in the header, with what waits by type, the longest waiting first, and no private records", async () => {
      await authRoom(1);
      await signInAs(page, seeded("finance"), SEED_PASSWORD);
      await page.waitForURL("**/approvals");
      await page.locator("header").getByText("Approvals", { exact: true }).waitFor();
      await row(name).first().waitFor();
      // Each row: what it is, for whom, on what, who asked and when, and how much; the times and numbers as they come.
      const texts = (await list().getByRole("button").filter({ hasText: familyName }).allInnerTexts())
        .map(text => text.replace(/\s+/g, " ").replace(/(INV|RCT)-\S+/, "$1").replace(/\d\d:\d\d/, "HH:MM"));
      expect("this flow's requests, the longest waiting first", texts, [
        `Waiver ${name} INV · asked by ${cashierName}, HH:MM KES 100`,
        `Waiver ${name} INV · asked by ${cashierName}, HH:MM KES 50`,
        `Refund ${payer} RCT · asked by ${cashierName}, HH:MM KES 300`,
        `Reverse a payment ${payer} RCT · asked by ${cashierName}, HH:MM KES 200`,
      ]);
      const filters = await page.getByRole("group", { name: "Show" }).getByRole("button").allInnerTexts();
      // Only the types with something waiting are offered, of those finance decides: other runs may leave credit notes and the like.
      const offered = filters.map(text => text.replace(/\s*\d+$/, ""));
      const financeDecides = ["All", "Waivers", "Credit notes", "Write-offs", "Undoing", "Refunds", "Reversals", "Prices", "Stock"];
      expect("the filters, of the types waiting that finance decides", [offered.every(name => financeDecides.includes(name)), ["All", "Waivers", "Refunds", "Reversals"].every(name => offered.includes(name))], [true, true]);
      expect("no filter offered for a type with nothing waiting", filters.filter(text => /\s0$/.test(text.trim())), []);
    });

    await step("the refund, filtered to, shows who asked, why and the payment, and is approved through a lost answer under one key", async () => {
      await page.getByRole("button", { name: /^Refunds \d+$/ }).click();
      expect("only refunds listed", (await list().getByRole("list").first().getByRole("button").allInnerTexts()).every(text => text.startsWith("Refund")), true);
      await row(payer).click();
      expect("the address", new URL(page.url()).search, `?request=${refundId}`);
      await heading(page).filter({ hasText: "Refund of KES 300" }).waitFor();
      expect("what it shows", [await fact("Asked by"), await fact("Why"), await fact("The payment")].map(text => text.replace(/\d\d:\d\d/, "HH:MM").replace(/RCT-\S+/, "RCT")), [`${cashierName}, at HH:MM`, "Flows: paid twice", "RCT"]);
      const keys: string[] = [];
      let lost = false;
      const approveCall = `${API_URL}/refunds/${refundId}/approve`;
      await page.route(approveCall, async (route) => {
        keys.push(route.request().headers()["idempotency-key"] ?? "");
        if (lost)
          return route.continue();
        lost = true;
        // Approved, but the answer never reaches the page.
        await route.fetch();
        await route.abort("connectionreset");
      });
      await page.getByRole("button", { name: "Approve the refund" }).click();
      await alert(page, "No answer: the connection dropped").waitFor();
      expect("no Reject while the answer is awaited", await page.getByRole("button", { name: "Reject, with a reason" }).count(), 0);
      const second = page.waitForResponse(response => response.url() === approveCall);
      await page.getByRole("button", { name: "Try again: save the decision" }).click();
      expect("the answer, replayed", (await second).headers()["idempotent-replayed"], "true");
      expect("one key, sent twice", keys.length === 2 && keys[0] === keys[1], true);
      await page.getByRole("status").filter({ hasText: "Refund: approved" }).waitFor();
      await page.unroute(approveCall);
      const { refunds } = await ok("reading the refunds to pay", cashier.get(`${API_URL}/refunds?toPay=true`, { headers: as() })) as { refunds: { id: string }[] };
      expect("the refund, waiting for the cashier to pay it", refunds.some(refund => refund.id === refundId), true);
      await list().getByRole("button").filter({ hasText: payer }).filter({ hasText: /Approved\s*by .+, \d\d:\d\d/ }).waitFor();
    });

    await step("the payment's reversal says why, and approving it reverses the payment", async () => {
      await page.getByRole("button", { name: /^Reversals \d+$/ }).click();
      await row(payer, "KES 200").click();
      await heading(page).filter({ hasText: "Reverse a payment of KES 200" }).waitFor();
      expect("why", await fact("Why"), "Recorded twice");
      await page.getByRole("button", { name: "Reverse the payment" }).click();
      await page.getByRole("status").filter({ hasText: "Reverse a payment: approved" }).waitFor();
      const payment = await ok("reading the payment", cashier.get(`${API_URL}/payments/${reversedPaymentId}`, { headers: as() })) as { reversedAt: string | null };
      expect("the payment, reversed", payment.reversedAt !== null, true);
    });

    await step("a waiver approved comes off the bill", async () => {
      await page.getByRole("button", { name: /^Waivers \d+$/ }).click();
      await row(name, "KES 100").click();
      expect("what it shows", [await fact("On the bill"), await fact("Why")].map(text => text.replace(/INV-\S+/, "INV")), ["INV", "Flows: to approve"]);
      await page.getByRole("button", { name: "Approve the waiver" }).click();
      await page.getByRole("status").filter({ hasText: "Waiver: approved" }).waitFor();
      expect("what the API says is due, the waiver approved", await dueOnVisit(), 20_000);
      await page.getByRole("button", { name: /^Next: / }).waitFor();
    });

    await step("the other is rejected, its reason kept while another request is looked at, and the bill stays due in full", async () => {
      await row(name, "KES 50").click();
      expect("the address", new URL(page.url()).search, `?request=${waivers[1].id}`);
      const why = (said: string) => page.locator("dt", { hasText: "Why" }).locator("xpath=following-sibling::dd").filter({ hasText: said });
      await why("Flows: to reject").waitFor();
      const rejectsSent: string[] = [];
      const counting = (sent: PageRequest) => {
        if (sent.method() === "POST" && new URL(sent.url()).pathname === `/adjustments/${waivers[1].id}/reject`)
          rejectsSent.push(sent.url());
      };
      page.on("request", counting);
      // Rejected without a reason, the screen asks for one and sends nothing; Other needs words typed.
      await page.getByRole("button", { name: "Reject, with a reason" }).click();
      await page.getByText("Choose why you reject it.").waitFor();
      await page.getByRole("button", { name: "Other", exact: true }).click();
      await page.getByRole("button", { name: "Reject, with a reason" }).click();
      await page.getByText("Say why, for Other.").waitFor();
      expect("rejections sent, by the presses that lacked a reason", rejectsSent.length, 0);
      await page.getByRole("button", { name: "Talk to me first" }).click();
      const note = page.getByLabel("Anything to add (needed for Other)");
      await note.fill("Flows: come and see me");
      // Turned to the refund decided and back before it is sent, what was chosen and typed is kept.
      await page.evaluate(id => window.history.replaceState(null, "", `?request=${id}`), refundId);
      await why("Flows: paid twice").waitFor();
      await row(name, "KES 50").click();
      await why("Flows: to reject").waitFor();
      expect("why, as chosen and typed", [await page.getByRole("button", { name: "Talk to me first" }).getAttribute("aria-pressed"), await note.inputValue()], ["true", "Flows: come and see me"]);
      await page.getByRole("button", { name: "Reject, with a reason" }).click();
      await page.getByRole("status").filter({ hasText: "Waiver: rejected" }).waitFor();
      expect("what the API says is due, the waiver rejected", await dueOnVisit(), 20_000);
      page.off("request", counting);
      expect("rejections sent, in all", rejectsSent.length, 1);
      const rejected = await waiverNow(waivers[1].id);
      expect("why the API keeps it rejected", [rejected?.rejectionReason, rejected?.rejectionNote], ["talk_first", "Flows: come and see me"]);
      // Chosen again from what was decided, it says who rejected it and why.
      await page.evaluate(() => window.history.replaceState(null, "", window.location.pathname));
      await row(name, "KES 50").filter({ hasText: /Rejected/ }).click();
      expect("why it was rejected", await fact("Rejected because"), "Talk to me first: Flows: come and see me");
    });

    const onShelf = async () => ((await ok("reading the shelf", keeper!.get(`${API_URL}/stores/${storeId}/stock`, { headers: as() }))) as { items: { batches: { batchId: string; onHand: number }[] }[] }).items.flatMap(one => one.batches).find(one => one.batchId === batchId)?.onHand ?? 0;
    const askStock = async (kind: "damaged" | "found", quantity: number) => (await ok("asking for a stock change", keeper!.post(`${API_URL}/stock-adjustments`, { headers: as(), data: { storeId, kind, reason: NOTE, lines: [{ batchId, quantity }] } }), 201)) as { id: string; valueCents: number; requestedByName: string };
    const askPrices = async (reason: string, lines: { billableItemId: string; unitPriceCents: number }[]) => {
      const effectiveFrom = await page.evaluate(() => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Nairobi" }).format(new Date(Date.now() + 86_400_000)));
      const { id } = await ok("asking for new prices", admin!.post(`${API_URL}/price-changes`, { headers: as(), data: { effectiveFrom, reason, lines } }), 201) as { id: string };
      priceRequests.push(id);
      return id;
    };
    const kes = (cents: number) => `KES ${(cents / 100).toLocaleString("en-GB", { maximumFractionDigits: 2, minimumFractionDigits: cents % 100 === 0 ? 0 : 2 })}`;
    const cells = async () => (await page.getByRole("region", { name: "The request" }).locator("tbody tr").all().then(rows => Promise.all(rows.map(async one => one.locator("td:visible").allInnerTexts())))).map(texts => texts.map(text => text.replace(/\s+/g, " ")));

    await step("the administrator asks for new prices", async () => {
      admin = await elsewhereAs("admin");
      const { items } = await ok("reading the price list", admin.get(`${API_URL}/billable-items`, { headers: as() })) as { items: { id: string; name: string; isActive: boolean; cashPriceCents: number | null; baseUnit: string | null; packSize: number | null }[] };
      priced = items.filter(one => one.isActive && one.cashPriceCents !== null).slice(0, 2) as typeof priced;
      await askPrices(`${NOTE} dearer`, priced.map(one => ({ billableItemId: one.id, unitPriceCents: one.cashPriceCents + 10_000 })));
    });

    await step("stock written off, filtered to, is approved once its batch is shown, and the shelf changes; put back, it is as it was", async () => {
      keeper = await elsewhereAs("stores");
      const { stores } = await ok("reading the stores", keeper.get(`${API_URL}/stores`, { headers: as() })) as { stores: { id: string; kind: string; isActive: boolean }[] };
      storeId = stores.find(one => one.kind === "pharmacy" && one.isActive)!.id;
      const { items } = await ok("reading the shelf", keeper.get(`${API_URL}/stores/${storeId}/stock`, { headers: as() })) as { items: { name: string; batches: { batchId: string; onHand: number }[] }[] };
      const item = items.find(one => one.name.startsWith("Paracetamol 500"))!;
      itemName = item.name;
      batchId = item.batches[0].batchId;
      held = item.batches[0].onHand;
      const off = await askStock("damaged", -2);
      await page.reload();
      await page.getByRole("button", { name: /^Stock \d+$/ }).click();
      expect("only stock listed", (await list().getByRole("list").first().getByRole("button").allInnerTexts()).every(text => text.startsWith("Stock")), true);
      const asked = list().getByRole("list").first().getByRole("button").filter({ hasText: NOTE });
      await asked.filter({ hasText: "Stock written off" }).click();
      expect("the address", new URL(page.url()).search, `?request=${off.id}`);
      await heading(page).filter({ hasText: `Stock written off: ${kes(Math.abs(off.valueCents))}` }).waitFor();
      await page.getByRole("cell", { name: "2 tablets off" }).waitFor();
      expect("the batch it moves", (await cells()).map(row => row[0].startsWith(itemName)), [true]);
      expect("what it shows", [(await fact("Asked by")).replace(/\d\d:\d\d/, "HH:MM"), await fact("Why")], [`${off.requestedByName}, at HH:MM`, `Damaged: ${NOTE}`]);
      expect("on the shelf while it waits", await onShelf(), held);
      await page.getByRole("button", { name: "Approve the stock change" }).click();
      await page.getByRole("status").filter({ hasText: "Stock written off: approved" }).waitFor();
      expect("on the shelf once approved", await onShelf(), held - 2);
      await askStock("found", 2);
      await page.reload();
      await asked.filter({ hasText: "Stock put back" }).click();
      await page.getByRole("cell", { name: "2 tablets back on" }).waitFor();
      await page.getByRole("button", { name: "Approve the stock change" }).click();
      await page.getByRole("status").filter({ hasText: "Stock put back: approved" }).waitFor();
      expect("on the shelf, as before", await onShelf(), held);
    });

    await step("new prices are not approved while what they change cannot be read, nor once their day has passed; each shows beside today's, and is rejected", async () => {
      const id = priceRequests[0];
      const call = (url: URL) => url.href.startsWith(`${API_URL}/price-changes`);
      await page.route(call, route => route.abort("connectionreset"));
      await page.evaluate(asked => window.history.replaceState(null, "", `?request=${asked}`), id);
      await page.reload();
      const failed = page.getByRole("alert").filter({ hasText: "What it changes could not be read" });
      await failed.waitFor();
      const approve = page.getByRole("button", { name: "Approve the new prices" });
      expect("Approve held while they are not read", await approve.isDisabled(), true);
      await page.unroute(call);
      // Asked for a day which has passed since, as this browser is told: the API takes no such request.
      await page.route(call, async (route) => {
        const answered = await route.fetch();
        const body = await answered.json() as { changes: { effectiveFrom: string }[] };
        for (const change of body.changes)
          change.effectiveFrom = "2025-11-30";
        await route.fulfill({ response: answered, json: body });
      });
      await failed.getByRole("button", { name: "Try again" }).click();
      await page.getByText("Its day has passed").waitFor();
      expect("from when", await fact("Charged from"), "30 November 2025");
      await page.unroute(call);
      // Among the latest it is not listed, as behind 100 newer: it is found among those waiting.
      await page.route(call, async (route) => {
        const asked = route.request();
        if (asked.method() !== "GET" || new URL(asked.url()).searchParams.has("status"))
          return route.fallback();
        await route.fulfill({ response: await route.fetch(), json: { changes: [] } });
      });
      await page.reload();
      await page.getByRole("columnheader", { name: "Now" }).waitFor();
      await page.getByRole("cell", { name: kes(priced[0].cashPriceCents), exact: true }).first().waitFor();
      expect("a day still to come", await page.getByText("Its day has passed").count(), 0);
      expect("each price, now and new", (await cells()).sort(), priced.map(one => [
        // A stocked item's pack is under its name, and its new price says what it is for one of.
        one.packSize === null ? one.name : `${one.name} Pack of ${one.packSize.toLocaleString("en-GB")}`,
        kes(one.cashPriceCents),
        `${kes(one.cashPriceCents + 10_000)}${one.baseUnit === null ? "" : ` per ${one.baseUnit}`}`,
      ]).sort());
      await page.unroute(call);
      await page.getByRole("button", { name: "Wrong amount or item" }).click();
      await page.getByRole("button", { name: "Reject, with a reason" }).click();
      await page.getByRole("status").filter({ hasText: "New prices: rejected" }).waitFor();
      const { changes } = await ok("reading the price changes", admin!.get(`${API_URL}/price-changes`, { headers: as() })) as { changes: { id: string; status: string; rejectionReason: string | null }[] };
      expect("rejected, with why", changes.filter(one => one.id === id).map(one => [one.status, one.rejectionReason]), [["rejected", "wrong_amount_or_item"]]);
    });

    await step("new prices approved are charged from their day", async () => {
      // Asked for at today's price, so the price list stays as it was.
      const id = await askPrices(`${NOTE} yearly review`, [{ billableItemId: priced[0].id, unitPriceCents: priced[0].cashPriceCents }]);
      await page.reload();
      await list().getByRole("list").first().getByRole("button").filter({ hasText: "Cash prices" }).filter({ hasText: `${NOTE} yearly review` }).click();
      expect("the address", new URL(page.url()).search, `?request=${id}`);
      await page.getByRole("button", { name: "Approve the new prices" }).click();
      await page.getByRole("status").filter({ hasText: "New prices: approved" }).waitFor();
      expect("today's price beside it, once decided", await page.getByRole("columnheader", { name: "Now" }).count(), 0);
      const { changes } = await ok("reading the price changes", admin!.get(`${API_URL}/price-changes`, { headers: as() })) as { changes: { id: string; status: string }[] };
      expect("approved", changes.find(one => one.id === id)?.status, "approved");
    });

    await step("finance looks back 31 days", async () => {
      await row(name, "KES 50").click();
      await page.getByRole("button", { name: "Show the last 31 days" }).click();
      await list().getByRole("heading", { name: /^Decided, the last 31 days/ }).waitFor();
      expect("the way to look further back, gone", await page.getByRole("button", { name: "Show the last 31 days" }).count(), 0);
    });

    await step("on a phone, a request chosen whose lists cannot be read says so, with Try again", async () => {
      const chosen = new URL(page.url()).search;
      expect("a request chosen", chosen.startsWith("?request="), true);
      const listCall = (url: URL) => url.href.startsWith(`${API_URL}/approvals`);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.route(listCall, route => route.abort("connectionreset"));
      await page.reload();
      const failed = page.getByRole("region", { name: "The request" }).getByRole("alert").filter({ hasText: "What waits for you could not be read" });
      await failed.waitFor();
      await page.unroute(listCall);
      await failed.getByRole("button", { name: "Try again" }).click();
      await heading(page).filter({ hasText: "KES 50" }).waitFor();
      await page.setViewportSize({ width: 1366, height: 768 });
    });

    await step("the administrator sees the locked record opened first, and reviews it with a note", async () => {
      const { context: second } = await freshContext(browser);
      const admin = await second.newPage();
      try {
        await authRoom(1);
        await signInAs(admin, seeded("admin"), SEED_PASSWORD);
        await admin.waitForURL("**/approvals");
        const mine = admin.getByRole("region", { name: "Waiting for you" }).getByRole("button").filter({ hasText: opened });
        // Locked only once the openings are read too: until then it is listed as a private record opened.
        await mine.filter({ hasText: "Locked record opened" }).waitFor();
        const first = admin.getByRole("region", { name: "Waiting for you" }).getByRole("list").first().getByRole("button").first();
        expect("the first row, a locked record opened", (await first.innerText()).replace(/\s+/g, " ").replace(/\d\d:\d\d/, "HH:MM").startsWith("Locked record opened"), true);
        expect("this flow's opening, Look now", (await mine.innerText()).replace(/\s+/g, " ").replace(/\d\d:\d\d/, "HH:MM").replace(/by .+, HH:MM/, "by DOCTOR, HH:MM"), `Locked record opened ${opened} by DOCTOR, HH:MM Look now`);
        await mine.click();
        await admin.getByText("A locked record", { exact: true }).waitFor();
        expect("why it was opened", await admin.locator("dt", { hasText: "Why" }).locator("xpath=following-sibling::dd").innerText(), "Flows: an old result to check");
        await admin.getByLabel("A note on this opening (optional)").fill("Flows: asked the doctor");
        await admin.getByRole("button", { name: "Mark it reviewed" }).click();
        await admin.getByRole("status").filter({ hasText: "Reviewed" }).waitFor();
        const api = await elsewhereAs("admin");
        const { breakGlass } = await ok("reading the openings", api.get(`${API_URL}/break-glass`, { headers: as() })) as { breakGlass: { patient: { id: string }; review: { note: string | null } | null }[] };
        await api.dispose();
        expect("the review, with its note", breakGlass.filter(grant => grant.patient.id === lockedId).map(grant => grant.review?.note), ["Flows: asked the doctor"]);
      }
      finally {
        await second.close();
      }
    });

    await step("what is left is withdrawn, undone or paid, the record unlocked and the visits closed, so no list keeps a made-up patient", async () => {
      if (!facilityId)
        return;
      if (visitId && !invoiceId) {
        // Never billed, as when the cashier could not sign in: the front desk cancels the test and the visit.
        for (const item of testItems)
          await ok("cancelling the test", clerk.post(`${API_URL}/order-items/${item}/cancel`, { headers: as(), data: { reason: "Entered by pnpm flows" } }));
        await ok("cancelling the visit", clerk.post(`${API_URL}/encounters/${visitId}/cancel`, { headers: as(), data: { reason: "Opened by pnpm flows" } }));
      }
      else if (visitId) {
        for (const waiver of waivers) {
          const withdrawn = await cashier.post(`${API_URL}/adjustments/${waiver.id}/withdraw`, { headers: as() });
          // Decided already: nothing to withdraw.
          expect("withdrawing a waiver still waiting", [200, 409].includes(withdrawn.status()), true);
        }
        const owing = await dueOnVisit();
        if (owing)
          await ok(`settling the ${owing / 100} shillings the visit owes`, cashier.post(`${API_URL}/payments`, { headers: as(), data: { patientId, method: "bank", reference: `FT FLOWS ${RUN} WAIVERS`, amountCents: owing, encounterId: visitId } }), 201);
      }
      const finance = await elsewhereAs("finance");
      if (refundId) {
        // Still waiting: the cashier withdraws it. Approved and not paid out: finance undoes it, so no cashier is asked to pay it.
        const withdrawn = await cashier.post(`${API_URL}/refunds/${refundId}/withdraw`, { headers: as() });
        if (withdrawn.status() !== 200)
          await ok("undoing the refund", finance.post(`${API_URL}/refunds/${refundId}/reverse`, { headers: as(), data: { reason: "Flows: done with" } }));
      }
      if (reversalId) {
        const withdrawn = await cashier.post(`${API_URL}/payment-reversals/${reversalId}/withdraw`, { headers: as() });
        expect("withdrawing a reversal still waiting", [200, 409].includes(withdrawn.status()), true);
      }
      for (const id of priceRequests)
        expect("withdrawing new prices still waiting", [200, 409].includes((await admin!.post(`${API_URL}/price-changes/${id}/withdraw`, { headers: as() })).status()), true);
      if (keeper && storeId) {
        const { adjustments } = await ok("reading the stock requests", keeper.get(`${API_URL}/stock-adjustments?status=pending`, { headers: as() })) as { adjustments: { id: string; reason: string | null }[] };
        for (const one of adjustments.filter(each => each.reason === NOTE))
          await ok("withdrawing a stock request still waiting", keeper.post(`${API_URL}/stock-adjustments/${one.id}/withdraw`, { headers: as() }));
        // By the shelf itself: a step may have failed after its approval went through.
        const short = held - await onShelf();
        if (batchId !== "" && short > 0) {
          const back = await askStock("found", short);
          await ok("putting back what was taken off", finance.post(`${API_URL}/stock-adjustments/${back.id}/approve`, { headers: as() }));
        }
      }
      await admin?.dispose();
      await keeper?.dispose();
      await finance.dispose();
      if (lockedId) {
        const admin = await elsewhereAs("admin");
        const { breakGlass } = await (await admin.get(`${API_URL}/break-glass?unreviewed=true`, { headers: as() })).json() as { breakGlass: { id: string; patient: { id: string } }[] };
        for (const grant of breakGlass.filter(one => one.patient.id === lockedId))
          await ok("reviewing the opening", admin.post(`${API_URL}/break-glass/${grant.id}/review`, { headers: as(), data: {} }));
        await ok("unlocking the record", admin.put(`${API_URL}/patients/${lockedId}/record-lock`, { headers: as(), data: { recordLock: null, reason: "Flows: done with" } }));
        await admin.dispose();
      }
      if (lockedVisitId)
        await ok("closing the visit", clerk.post(`${API_URL}/encounters/${lockedVisitId}/close`, { headers: as() }));
    }, { always: true });

    await clerk.dispose();
    await cashier.dispose();
    await context.close();
  },
};

const moneyFlow: Flow = {
  name: "money",
  about: "the cashier finds a payment and asks for it to be reversed through a lost answer under one key, withdraws the request, and asks to give money back; finance, on the Money desk, finds payments by name and day, reverses one, asks for a credit note on a charge, cancels one not billed yet, and takes a payment off a bill; once the refund is approved, the cashier starts its M-Pesa payout, finance releases it, the cashier starts it again and pays it, its slip prints, and finance prints it again from the payment",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    // The front desk and the cashier, at other computers: a made-up patient's test is billed and paid with KES 300 over,
    // a second test is entered and not billed, and a second payment is taken by mistake.
    const familyName = `FlowsM${RUN}`;
    const name = `Neema ${familyName}`;
    const referenceOne = `FT FLOWS ${RUN} ONE`;
    const referenceTwo = `FT FLOWS ${RUN} TWO`;
    let clerk: APIRequestContext | null = null;
    let cashier: APIRequestContext | null = null;
    let facilityId = "";
    let patientId = "";
    let invoiceId = "";
    let invoiceNumber = "";
    let visitId = "";
    let billCents = 0;
    let paidId = "";
    let mistakeId = "";
    let reversalId = "";
    let refundId = "";
    let creditId = "";
    let unbilledId = "";
    // Finance, at another computer, from the Money desk on: one sign-in for every step.
    let financeContext: BrowserContext | null = null;
    let finance: Page | null = null;
    const as = () => ({ "x-facility-id": facilityId, "origin": APP_URL });
    const ok = async (what: string, sent: Promise<APIResponse>, status = 200) => {
      const answered = await sent;
      expect(what, answered.status(), status);
      return answered.json();
    };
    const paymentNow = async (id: string) => ok("reading the payment", cashier!.get(`${API_URL}/payments/${id}`, { headers: as() })) as Promise<{ documentId: string; reversedAt: string | null; reversalRequestId: string | null; unallocatedCents: number; allocations: { id: string; reversedAt: string | null }[] }>;
    const find = async (typed: string, on = "") => {
      await page.getByLabel("Receipt number, M-Pesa code, or the patient's number or name").fill(typed);
      await page.getByLabel("Paid on").fill(on);
      await page.getByRole("button", { name: "Find", exact: true }).click();
    };
    const found = (text: string) => page.getByRole("list").getByRole("button").filter({ hasText: text });
    const kes = (cents: number) => `KES ${(cents / 100).toLocaleString("en-KE")}`;

    await step("a made-up patient's test is billed and paid with KES 300 over, a second is entered and not billed, and a second payment is taken by mistake", async () => {
      clerk = await elsewhereAs("frontdesk");
      const { facilities } = await (await clerk.get(`${API_URL}/me/facilities`)).json() as { facilities: { id: string; name: string }[] };
      facilityId = facilities.find(facility => facility.name === "Sample Hospital")?.id ?? "";
      patientId = (await ok("registering Neema", clerk.post(`${API_URL}/patients`, { headers: as(), data: { givenName: "Neema", familyName, sex: "female", dateOfBirth: "1990-03-14", noPhoneReason: "no_phone", noIdReason: "not_carried" } }), 201) as { id: string }).id;
      visitId = (await ok("opening the visit", clerk.post(`${API_URL}/encounters`, { headers: as(), data: { patientId, kind: "opd", queueAt: null } }), 201) as { id: string }).id;
      const { tests } = await (await clerk.get(`${API_URL}/lab-tests`, { headers: { "x-facility-id": facilityId } })).json() as { tests: { id: string; name: string }[] };
      await ok("entering the test", clerk.post(`${API_URL}/encounters/${visitId}/walk-in-orders`, { headers: as(), data: { selfRequested: true, labTestIds: [tests.find(test => test.name === "Malaria rapid test")?.id] } }), 201);
      cashier = await elsewhereAs("cashier");
      const bill = await ok("billing the test", cashier.post(`${API_URL}/encounters/${visitId}/bill-now`, { headers: as() }), 201) as { id: string; totalCents: number };
      invoiceId = bill.id;
      billCents = bill.totalCents;
      invoiceNumber = ((await ok("reading the bill", cashier.get(`${API_URL}/invoices/${invoiceId}`, { headers: as() }))) as { number: string }).number;
      paidId = (await ok("taking the payment", cashier.post(`${API_URL}/payments`, { headers: as(), data: { patientId, method: "bank", reference: referenceOne, amountCents: billCents + 30_000, invoiceId } }), 201) as { id: string }).id;
      await ok("entering a second test", clerk.post(`${API_URL}/encounters/${visitId}/walk-in-orders`, { headers: as(), data: { selfRequested: true, labTestIds: [tests.find(test => test.name !== "Malaria rapid test")?.id] } }), 201);
      const { charges } = await ok("reading the visit's charges", cashier.get(`${API_URL}/encounters/${visitId}/charges`, { headers: as() })) as { charges: { id: string; invoiceId: string | null; amountCents: number }[] };
      const unbilled = charges.filter(charge => charge.invoiceId === null);
      unbilledId = unbilled[0]?.id ?? "";
      expect("one charge not billed yet, with something charged", [unbilled.length, (unbilled[0]?.amountCents ?? 0) > 0], [1, true]);
      mistakeId = (await ok("taking a payment by mistake", cashier.post(`${API_URL}/payments`, { headers: as(), data: { patientId, method: "bank", reference: referenceTwo, amountCents: 20_000 } }), 201) as { id: string }).id;
      expect("what is left on the first payment", (await paymentNow(paidId)).unallocatedCents, 30_000);
    });

    await step("the cashier finds the mistake by its reference, may only ask, and is told what is missing", async () => {
      await authRoom(1);
      await signInAs(page, seeded("cashier"), SEED_PASSWORD);
      await page.waitForURL("**/cashier");
      await page.getByRole("button", { name: "Find a payment" }).click();
      await heading(page).filter({ hasText: "Find a payment" }).waitFor();
      await find(" f ");
      await page.getByText("Type at least two letters or numbers.").waitFor();
      await find(referenceTwo.toLowerCase());
      await found(referenceTwo).click();
      await heading(page).filter({ hasText: "KES 200" }).waitFor();
      expect("the address, an id only", new URL(page.url()).search, `?payment=${mistakeId}`);
      const choices = await page.getByRole("group", { name: "What is wrong?" }).getByRole("button").allInnerTexts();
      expect("what the cashier may do", choices, ["Recorded by mistake", "Give money back"]);
      await page.getByRole("button", { name: "Recorded by mistake", exact: true }).click();
      await page.getByRole("button", { name: "Ask to reverse the payment of KES 200" }).click();
      await page.getByText("Choose why.").waitFor();
    });

    await step("the cashier prints its receipt again from the payment found, told once, at once, when the connection is gone", async () => {
      await context.setOffline(true);
      const [none] = await Promise.all([context.waitForEvent("page"), page.getByRole("button", { name: /^Print RCT-/ }).click()]);
      await alert(page, "The payment could not be read again").waitFor();
      if (!none.isClosed())
        await none.waitForEvent("close");
      expect("alerts on the payment", await page.getByRole("region", { name: "The payment" }).getByRole("alert").count(), 1);
      await context.setOffline(false);
      const [receipt, read] = await Promise.all([
        context.waitForEvent("page"),
        page.waitForResponse(response => response.request().method() === "GET" && response.url().endsWith("/pdf")),
        page.getByRole("button", { name: /^Print RCT-/ }).click(),
      ]);
      expect("the document read", [read.status(), read.url()], [200, `${API_URL}/documents/${(await paymentNow(mistakeId)).documentId}/pdf`]);
      await receipt.waitForURL(/^blob:/);
      await receipt.close();
    });

    await step("the cashier asks for it to be reversed, through a lost answer under one key", async () => {
      await page.getByRole("button", { name: "Recorded twice", exact: true }).click();
      const keys: string[] = [];
      let lost = false;
      const askCall = `${API_URL}/payments/${mistakeId}/reversals`;
      await page.route(askCall, async (route) => {
        keys.push(route.request().headers()["idempotency-key"] ?? "");
        if (lost)
          return route.continue();
        lost = true;
        // Asked for, but the answer never reaches the page. Its id is kept, for the request to be withdrawn whatever happens next.
        reversalId = (await (await route.fetch()).json() as { id: string }).id;
        await route.abort("connectionreset");
      });
      await page.getByRole("button", { name: "Ask to reverse the payment of KES 200" }).click();
      await alert(page, "No answer: the connection dropped").waitFor();
      expect("what was sent, held", await page.getByRole("button", { name: "Give money back", exact: true }).isDisabled(), true);
      const second = page.waitForResponse(response => response.url() === askCall);
      await page.getByRole("button", { name: "Try again: send it" }).click();
      expect("the answer, replayed", (await second).headers()["idempotent-replayed"], "true");
      expect("one key, sent twice", keys.length === 2 && keys[0] === keys[1], true);
      await page.getByRole("status").filter({ hasText: "Asked to reverse the payment." }).waitFor();
      await page.unroute(askCall);
      expect("one request, waiting", (await paymentNow(mistakeId)).reversalRequestId, reversalId);
      expect("the form, left empty, so the same is not asked twice", await page.getByRole("button", { name: /^Ask to reverse/ }).count(), 0);
      await page.getByText("A request to reverse it is waiting for approval.").waitFor();
    });

    await step("the request shows under Your requests, and the cashier withdraws it", async () => {
      const mine = page.getByRole("region", { name: "Your requests" }).getByRole("listitem").filter({ hasText: name }).filter({ hasText: "Reverse a payment" });
      await mine.waitFor();
      await mine.getByRole("button", { name: `Withdraw: Reverse a payment, ${name}` }).click();
      await mine.waitFor({ state: "detached" });
      const { reversals } = await ok("reading the requests", cashier!.get(`${API_URL}/payment-reversals`, { headers: as() })) as { reversals: { id: string; status: string }[] };
      expect("the request, withdrawn", reversals.find(reversal => reversal.id === reversalId)?.status, "withdrawn");
    });

    await step("the cashier asks to give back what is left on the other payment, all of it until told otherwise", async () => {
      await page.getByRole("button", { name: "Find a payment" }).click();
      await find(referenceOne);
      await found(referenceOne).click();
      await heading(page).filter({ hasText: kes(billCents + 30_000) }).waitFor();
      await page.getByRole("button", { name: "Give money back", exact: true }).click();
      expect("the amount, all that is left", await page.getByLabel("Amount to give back, in shillings").inputValue(), "300");
      await page.getByRole("textbox", { name: "Why" }).fill("Flows: paid too much");
      await page.getByRole("button", { name: "Ask to give back KES 300" }).click();
      await page.getByRole("status").filter({ hasText: "Asked to give the money back." }).waitFor();
      const { refunds } = await ok("reading the refunds", cashier!.get(`${API_URL}/refunds?status=pending`, { headers: as() })) as { refunds: { id: string; paymentId: string; amountCents: number; reason: string }[] };
      const refund = refunds.find(one => one.paymentId === paidId);
      refundId = refund?.id ?? "";
      expect("the refund asked for", [refund?.amountCents, refund?.reason], [30_000, "Flows: paid too much"]);
      await page.getByRole("region", { name: "Your requests" }).getByRole("listitem").filter({ hasText: name }).filter({ hasText: "Give money back" }).waitFor();
    });

    await step("finance has Approvals and Money; on Money, a name is found only with the day it was paid", async () => {
      financeContext = (await freshContext(browser)).context;
      finance = await financeContext.newPage();
      await authRoom(1);
      await signInAs(finance, seeded("finance"), SEED_PASSWORD);
      await finance.waitForURL("**/approvals");
      await finance.locator("header").getByRole("link", { name: "Money" }).click();
      await finance.waitForURL("**/money");
      await heading(finance).filter({ hasText: "No payment chosen" }).waitFor();
      const label = "Receipt number, M-Pesa code, or the patient's number or name";
      await finance.getByLabel(label).fill(name);
      await finance.getByRole("button", { name: "Find", exact: true }).click();
      await finance.getByText("No payment matches.").waitFor();
      await finance.getByLabel("Paid on").fill(await finance.evaluate(() => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Nairobi" }).format(new Date())));
      await finance.getByRole("button", { name: "Find", exact: true }).click();
      const rows = finance.getByRole("list").getByRole("button").filter({ hasText: name });
      await rows.nth(1).waitFor();
      expect("both payments, the newest first", (await rows.allInnerTexts()).map(text => text.includes(referenceTwo)), [true, false]);

      // The mistake is reversed outright, while the cashier has it open.
      await page.goto(`${APP_URL}/cashier?payment=${mistakeId}`);
      const again = page.getByRole("button", { name: /^Print RCT-/ });
      await again.waitFor();
      await rows.filter({ hasText: referenceTwo }).click();
      await heading(finance).filter({ hasText: "KES 200" }).waitFor();
      let papers = 0;
      const countPapers = (request: { url: () => string }) => { papers += request.url().endsWith("/pdf") ? 1 : 0; };
      financeContext.on("request", countPapers);
      context.on("request", countPapers);
      // Finance presses its receipt too, on a slow connection: the payment is read before the reversal, and answered after it.
      const paymentRead = `${API_URL}/payments/${mistakeId}`;
      let answerLate = () => {};
      const answeredLate = new Promise<void>(resolve => (answerLate = resolve));
      let readBefore = () => {};
      const before = new Promise<void>(resolve => (readBefore = resolve));
      await finance.route(paymentRead, async (route) => {
        const answer = await route.fetch();
        readBefore();
        await answeredLate;
        await route.fulfill({ response: answer });
      }, { times: 1 });
      const [slow] = await Promise.all([financeContext.waitForEvent("page"), finance.getByRole("button", { name: /^Print RCT-/ }).click()]);
      await before;
      await finance.getByRole("button", { name: "Recorded by mistake", exact: true }).click();
      await finance.getByRole("button", { name: "Wrong patient", exact: true }).click();
      await finance.getByLabel("Anything to add (needed for Other)").fill("Flows: another patient's");
      await finance.getByRole("button", { name: "Reverse the payment of KES 200" }).click();
      await finance.getByRole("status").filter({ hasText: "The payment is reversed." }).waitFor();
      await finance.getByText(/^Reversed /).waitFor();
      const late = finance.waitForResponse(paymentRead);
      answerLate();
      await (await late).finished();
      if (!slow.isClosed())
        await slow.waitForEvent("close");
      await finance.getByText(/^Reversed /).waitFor();
      expect("no way to put it right again", await finance.getByRole("group", { name: "What is wrong?" }).count(), 0);
      expect("its receipt, no longer offered", await finance.getByRole("button", { name: /^Print RCT-/ }).count(), 0);
      expect("the payment, reversed", (await paymentNow(mistakeId)).reversedAt !== null, true);
      // The cashier's screen does not know yet: the press says so, and no receipt marked VOID opens.
      const [tab] = await Promise.all([context.waitForEvent("page"), again.click()]);
      await page.getByText(/^Reversed /).waitFor();
      if (!tab.isClosed())
        await tab.waitForEvent("close");
      context.off("request", countPapers);
      financeContext.off("request", countPapers);
      expect("receipts opened, and still offered", [papers, await again.count()], [0, 0]);

      // A charge on the other's bill is credited, whole.
      await rows.filter({ hasText: referenceOne }).click();
      await heading(finance).filter({ hasText: kes(billCents + 30_000) }).waitFor();
      expect("what was asked to be given back", await finance.locator("dt", { hasText: "Given back" }).locator("xpath=following-sibling::dd").innerText(), "KES 300, waiting for approval");
      await finance.getByRole("button", { name: "A charge was wrong", exact: true }).click();
      await finance.getByRole("button", { name: /^Malaria rapid test/ }).click();
      await finance.getByRole("textbox", { name: "Why" }).fill("Flows: not done");
      await finance.getByRole("button", { name: `Ask for a credit note of ${kes(billCents)}` }).click();
      await finance.getByRole("status").filter({ hasText: "The credit note is asked for." }).waitFor();
      const { adjustments } = await ok("reading the bill's adjustments", cashier!.get(`${API_URL}/adjustments?encounterId=${visitId}`, { headers: as() })) as { adjustments: { id: string; kind: string; status: string; amountCents: number; reason: string }[] };
      const credit = adjustments.find(adjustment => adjustment.kind === "credit_note");
      creditId = credit?.id ?? "";
      expect("the credit note", [credit?.status, credit?.amountCents, credit?.reason.endsWith(": Flows: not done")], ["pending", billCents, true]);

      // The charge not billed yet is cancelled, at once.
      await finance.getByRole("button", { name: "A charge was wrong", exact: true }).click();
      await finance.getByRole("button", { name: /, not billed yet, KES / }).click();
      await finance.getByRole("textbox", { name: "Why" }).fill("Flows: not wanted");
      await finance.getByRole("button", { name: /^Cancel the charge of KES / }).click();
      await finance.getByRole("status").filter({ hasText: "The charge is cancelled." }).waitFor();
      const { charges } = await ok("reading the visit's charges", cashier!.get(`${API_URL}/encounters/${visitId}/charges`, { headers: as() })) as { charges: { id: string; cancelledAt: string | null }[] };
      expect("the charge, cancelled", charges.find(charge => charge.id === unbilledId)?.cancelledAt !== null, true);
      unbilledId = "";

      // The payment is taken off its bill, and stays as credit.
      await finance.getByRole("button", { name: "Against the wrong bill", exact: true }).click();
      await finance.getByRole("button", { name: new RegExp(`^${invoiceNumber}`) }).click();
      await finance.getByRole("textbox", { name: "Why" }).fill("Flows: for another visit");
      await finance.getByRole("button", { name: `Take it off ${invoiceNumber}` }).click();
      await finance.getByRole("status").filter({ hasText: "Taken off the bill." }).waitFor();
      const after = await paymentNow(paidId);
      expect("the payment, on no bill now", [after.allocations.every(allocation => allocation.reversedAt !== null), after.unallocatedCents], [true, billCents + 30_000]);
    });

    let refundApproved = false;
    const refundNow = async () => ((await ok("reading the refunds", cashier!.get(`${API_URL}/refunds`, { headers: as() }))) as { refunds: { id: string; payoutStartedAt: string | null; paidAt: string | null }[] }).refunds.find(refund => refund.id === refundId);
    const toPay = page.getByRole("region", { name: /^To pay out/ });
    const row = toPay.getByRole("button").filter({ hasText: name });
    await step("once approved, the cashier starts every payout first, cash too, chooses M-Pesa and starts it before any code is asked, and the list says who is paying it out", async () => {
      const approver = await elsewhereAs("finance");
      await ok("approving the refund", approver.post(`${API_URL}/refunds/${refundId}/approve`, { headers: as() }));
      refundApproved = true;
      await approver.dispose();
      await page.goto(`${APP_URL}/cashier`);
      await row.click();
      await heading(page).filter({ hasText: "To pay back KES 300" }).waitFor();
      expect("the address, an id only", new URL(page.url()).search, `?refund=${refundId}`);
      await page.getByRole("button", { name: "Start paying out KES 300" }).click();
      await page.getByText("Choose how it is given back.").waitFor();
      await page.getByRole("button", { name: "Cash", exact: true }).click();
      await page.getByRole("button", { name: "Start paying out KES 300" }).waitFor();
      expect("no way to pay cash before it is started", await page.getByRole("button", { name: "Pay KES 300 and print the slip" }).count(), 0);
      await page.getByRole("button", { name: "M-Pesa", exact: true }).click();
      expect("no code until it is started", await page.getByLabel("M-Pesa code").count(), 0);
      await page.getByRole("button", { name: "Start paying out KES 300" }).click();
      await page.getByText(/^You started paying this out at /).waitFor();
      await page.getByLabel("M-Pesa code").waitFor();
      await page.getByRole("button", { name: "Pay KES 300 and print the slip" }).waitFor();
      await row.filter({ hasText: "You are paying it out, since " }).waitFor();
      expect("the payout, started", (await refundNow())?.payoutStartedAt !== null, true);
    });

    await step("finance sees who is paying it out, and releases it from the Money desk, saying why", async () => {
      await finance!.goto(`${APP_URL}/money?payment=${paidId}`);
      await heading(finance!).filter({ hasText: kes(billCents + 30_000) }).waitFor();
      const givenBack = await finance!.locator("dt", { hasText: "Given back" }).locator("xpath=following-sibling::dd").innerText();
      expect("who is paying it out", /^KES 300, being paid out by .+ since \d\d:\d\d$/.test(givenBack), true);
      await finance!.getByRole("button", { name: "Release a payout", exact: true }).click();
      await finance!.getByRole("button", { name: "Release the payout of KES 300" }).click();
      await finance!.getByText("Say why, in a few words.").waitFor();
      await finance!.getByRole("textbox", { name: "Why" }).fill("Flows: the phone was off");
      await finance!.getByRole("button", { name: "Release the payout of KES 300" }).click();
      await finance!.getByRole("status").filter({ hasText: "The payout is released." }).waitFor();
      expect("the payout, released", (await refundNow())?.payoutStartedAt, null);
    });

    await step("the cashier starts it again, types the code, pays it, and the slip prints at once", async () => {
      await page.reload();
      await heading(page).filter({ hasText: "To pay back KES 300" }).waitFor();
      await row.filter({ hasText: /^.*Approved by / }).waitFor();
      await page.getByRole("button", { name: "M-Pesa", exact: true }).click();
      await page.getByRole("button", { name: "Start paying out KES 300" }).click();
      const pay = page.getByRole("button", { name: "Pay KES 300 and print the slip" });
      await pay.click();
      await page.getByText("Type the reference.", { exact: true }).waitFor();
      await page.getByLabel("M-Pesa code").fill(`FLOWS${RUN}`.toUpperCase());
      const [slip] = await Promise.all([context.waitForEvent("page"), pay.click()]);
      await page.getByRole("status").filter({ hasText: /^Paid back: KES 300, RFD-/ }).waitFor();
      await slip.waitForURL(/^blob:/);
      await slip.close();
      await row.waitFor({ state: "detached" });
      await page.getByRole("button", { name: "Print the slip again" }).waitFor();
    });

    await step("finance prints the refund's slip again from the payment", async () => {
      await finance!.reload();
      await heading(finance!).filter({ hasText: kes(billCents + 30_000) }).waitFor();
      const print = finance!.getByRole("button", { name: /^Print RFD-/ });
      const [slip] = await Promise.all([financeContext!.waitForEvent("page"), print.click()]);
      await slip.waitForURL(/^blob:/);
      await slip.close();
    });

    await step("what is left is withdrawn and the bill paid again, so no list keeps a made-up patient", async () => {
      await financeContext?.close();
      if (!cashier || !facilityId)
        return;
      if (unbilledId || creditId || refundApproved) {
        const finance = await elsewhereAs("finance");
        // A cashier does not cancel a charge: finance does.
        if (unbilledId)
          await ok("cancelling the charge not billed", finance.post(`${API_URL}/charges/${unbilledId}/cancel`, { headers: as(), data: { reason: "Flows: cleaning up" } }));
        // Only whoever asked withdraws it: finance.
        if (creditId)
          await ok("withdrawing the credit note", finance.post(`${API_URL}/adjustments/${creditId}/withdraw`, { headers: as() }));
        // A refund approved is reversed, paid out or not, by someone other than who paid it: a slip printed is voided.
        // A payout started, and not finished, is released first.
        const refund = refundApproved ? await refundNow() : undefined;
        if (refund?.payoutStartedAt && !refund.paidAt)
          await ok("releasing the payout", finance.post(`${API_URL}/refunds/${refundId}/release-payout`, { headers: as(), data: { reason: "Flows: cleaning up" } }));
        if (refundApproved)
          await ok("reversing the refund approved", finance.post(`${API_URL}/refunds/${refundId}/reverse`, { headers: as(), data: { reason: "Flows: cleaning up" } }));
        await finance.dispose();
      }
      if (refundId && !refundApproved) {
        const withdrawn = await cashier.post(`${API_URL}/refunds/${refundId}/withdraw`, { headers: as() });
        expect("withdrawing the refund still waiting", [200, 409].includes(withdrawn.status()), true);
      }
      if (reversalId) {
        const withdrawn = await cashier.post(`${API_URL}/payment-reversals/${reversalId}/withdraw`, { headers: as() });
        expect("withdrawing a reversal still waiting", [200, 409].includes(withdrawn.status()), true);
      }
      if (paidId && invoiceId) {
        const payment = await paymentNow(paidId);
        if (payment.allocations.every(allocation => allocation.reversedAt !== null))
          await ok("paying the bill again from the credit", cashier.post(`${API_URL}/payments/${paidId}/allocations`, { headers: as(), data: { invoiceId } }), 201);
      }
    }, { always: true });

    await context.close();
  },
};

const bankPaymentsFlow: Flow = {
  name: "bank-payments",
  about: "a bank code pays once, until finance allows it once more; finance marks bank payments found or not found on the statement, through a lost answer under one key, and opens one that never came to reverse it; and, the flow answering in the API's place, records phone prompts Brixa could not record as they came",
  async run(browser, step) {
    const familyName = `FlowsB${RUN}`;
    const name = `Neema ${familyName}`;
    const shared = `FT FLOWS ${RUN} SHARED`;
    const missing = `FT FLOWS ${RUN} MISSING`;
    const cashier = await elsewhereAs("cashier");
    const financeApi = await elsewhereAs("finance");
    const context = await browser.newContext({ storageState: await financeApi.storageState() });
    const page = await context.newPage();
    let facilityId = "";
    let patientId = "";
    let sharedReceipt = "";
    let secondReceipt = "";
    let missingReceipt = "";
    let missingId = "";
    const taken: string[] = [];
    const as = () => ({ "x-facility-id": facilityId, "origin": APP_URL });
    // Any payment taken is kept to be reversed, one that should have been refused too.
    const take = async (reference: string, amountCents: number) => {
      const answered = await cashier.post(`${API_URL}/payments`, { headers: as(), data: { patientId, method: "bank", reference, amountCents } });
      if (answered.status() === 201)
        taken.push((await answered.json() as { id: string }).id);
      return answered;
    };
    const taking = async (reference: string, amountCents: number) => {
      const answered = await take(reference, amountCents);
      expect("taking a bank payment", answered.status(), 201);
      return await answered.json() as { id: string; receiptNumber: string };
    };
    const row = (receipt: string) => page.getByRole("listitem").filter({ hasText: receipt });
    const tab = (called: RegExp) => page.getByRole("group", { name: "Show" }).getByRole("button", { name: called });

    await step("two bank payments are taken, and one's code is refused for another, its receipt named", async () => {
      const { facilities } = await (await cashier.get(`${API_URL}/me/facilities`)).json() as { facilities: { id: string; name: string }[] };
      facilityId = facilities.find(facility => facility.name === "Sample Hospital")?.id ?? "";
      const clerk = await elsewhereAs("frontdesk");
      const registered = await clerk.post(`${API_URL}/patients`, { headers: as(), data: { givenName: "Neema", familyName, sex: "female", dateOfBirth: "1990-03-14", noPhoneReason: "no_phone", noIdReason: "not_carried" } });
      expect("registering Neema", registered.status(), 201);
      patientId = (await registered.json() as { id: string }).id;
      await clerk.dispose();
      sharedReceipt = (await taking(shared, 50_000)).receiptNumber;
      const second = await taking(missing, 20_000);
      [missingId, missingReceipt] = [second.id, second.receiptNumber];
      const refused = await take(shared.toLowerCase().replaceAll(" ", ""), 10_000);
      const refusal = await refused.json() as { code: string; message: string };
      expect("the code, used already", [refused.status(), refusal.code, refusal.message.includes(sharedReceipt)], [409, "reference_used", true]);
    });

    await step("finance opens Bank payments on the Money desk, and marks one not found, through a lost answer under one key", async () => {
      await page.goto(`${APP_URL}/money`);
      const desk = page.getByRole("region", { name: "To check", exact: true });
      await desk.getByText(/^\d+ to check/).waitFor();
      await desk.getByRole("button", { name: "Open the bank payments" }).click();
      await heading(page).filter({ hasText: "Bank payments" }).waitFor();
      expect("the address, with no patient in it", new URL(page.url()).search, "?bank=waiting");
      await row(missingReceipt).filter({ hasText: `KES 200 · Code ${missing}` }).filter({ hasText: name }).waitFor();
      const keys: string[] = [];
      const call = `${API_URL}/payments/${missingId}/bank-checks`;
      await page.route(call, async (route) => {
        keys.push(route.request().headers()["idempotency-key"] ?? "");
        if (keys.length > 1)
          return route.continue();
        // Marked by nobody yet: the request is lost on its way.
        await route.abort("connectionreset");
      });
      await page.getByRole("button", { name: `Mark ${missingReceipt} not found` }).click();
      await row(missingReceipt).getByText("No answer: the connection dropped").waitFor();
      expect("the only way on, to send it again", await page.getByRole("button", { name: `Mark ${missingReceipt} found`, exact: true }).count(), 0);
      await row(missingReceipt).getByRole("button", { name: "Try again: mark it" }).click();
      await page.getByRole("status").filter({ hasText: `${missingReceipt} is marked not found.` }).waitFor();
      expect("one key, sent twice", keys.length === 2 && keys[0] !== "" && keys[0] === keys[1], true);
      await page.unroute(call);
      await row(missingReceipt).waitFor({ state: "detached" });
    });

    await step("one not found is opened from its list, says who looked, goes back to the list, and leaves it once reversed", async () => {
      await tab(/^Not found/).click();
      await row(missingReceipt).getByText(/^Marked not found by /).waitFor();
      await page.getByRole("button", { name: `Open the payment ${missingReceipt}` }).click();
      await heading(page).filter({ hasText: "KES 200" }).waitFor();
      await page.getByText(/^Not found by /).waitFor();
      await page.getByRole("button", { name: "Back to the bank payments" }).click();
      await page.getByRole("button", { name: `Open the payment ${missingReceipt}` }).click();
      await page.getByRole("button", { name: "Recorded by mistake", exact: true }).click();
      await page.getByRole("button", { name: "Other", exact: true }).click();
      await page.getByLabel("Anything to add (needed for Other)").fill("Flows: never came");
      await page.getByRole("button", { name: "Reverse the payment of KES 200" }).click();
      await page.getByRole("status").filter({ hasText: "The payment is reversed." }).waitFor();
      await page.getByRole("button", { name: "Back to the bank payments" }).click();
      await heading(page).filter({ hasText: "Bank payments" }).waitFor();
      await row(missingReceipt).waitFor({ state: "detached" });
    });

    await step("finance allows the shared code once more, saying why, and the cashier takes one more payment with it, not two", async () => {
      await tab(/^To check/).click();
      await page.getByRole("button", { name: `Open the payment ${sharedReceipt}` }).click();
      await page.getByText("Not checked yet").waitFor();
      await page.getByRole("button", { name: "One transfer paid for two", exact: true }).click();
      await page.getByRole("button", { name: "Allow the code once more" }).click();
      await page.getByText("Say why, in a few words.").waitFor();
      await page.getByRole("textbox", { name: "Why" }).fill("Flows: paid for two children");
      await page.getByRole("button", { name: "Allow the code once more" }).click();
      await page.getByRole("status").filter({ hasText: "The code can be used once more." }).waitFor();
      await page.getByText(/^Allowed once more by /).waitFor();
      expect("allowed already, so not offered again", await page.getByRole("button", { name: "One transfer paid for two", exact: true }).count(), 0);
      secondReceipt = (await taking(shared, 10_000)).receiptNumber;
      expect("a third payment with it", (await take(shared, 10_000)).status(), 409);
    });

    await step("both payments say they share a code; one marked found, its answer lost, is sent again from the list of those found, and can then be marked not found", async () => {
      await page.getByRole("button", { name: "Back to the bank payments" }).click();
      await row(sharedReceipt).filter({ hasText: `The same code is on ${secondReceipt}` }).first().waitFor();
      const call = `${API_URL}/payments/${taken[0]}/bank-checks`;
      const lost = Promise.withResolvers<void>();
      await page.route(call, async (route) => {
        // Marked, and the answer lost on its way back.
        await route.fetch();
        await route.abort("connectionreset");
        lost.resolve();
      }, { times: 1 });
      const notFound = page.getByRole("button", { name: `Mark ${sharedReceipt} not found` });
      await page.getByRole("button", { name: `Mark ${sharedReceipt} found`, exact: true }).click();
      await within("the mark, sent and its answer lost", lost.promise);
      await tab(/^Found$/).click();
      await page.getByText(/^Marked found by /).first().waitFor();
      await page.getByRole("button", { name: "Try again: mark it" }).click();
      await page.getByRole("status").filter({ hasText: `${sharedReceipt} is marked found.` }).waitFor();
      await notFound.waitFor();
      // Answered once finance has gone on to another list: nothing there is said or moved.
      const answer = Promise.withResolvers<void>();
      await page.route(call, async (route) => {
        await answer.promise;
        await route.continue();
      }, { times: 1 });
      await notFound.click();
      await tab(/^To check/).click();
      await page.getByRole("button", { name: `Mark ${secondReceipt} found`, exact: true }).waitFor();
      const reread = page.waitForResponse(sent => sent.url().includes("/bank-payments?show=waiting"));
      const answered = page.waitForResponse(sent => sent.url() === call && sent.request().method() === "POST");
      answer.resolve();
      expect("marked not found", (await answered).status(), 201);
      await reread;
      expect("the keyboard, where it was", await page.evaluate(() => document.activeElement?.getAttribute("aria-pressed")), "true");
      expect("nothing said of the other list", await page.getByText(`${sharedReceipt} is marked not found.`).count(), 0);
      // Marked, and answered once finance has followed it to its new list: nothing is said or moved there either.
      await tab(/^Not found/).click();
      const saved = Promise.withResolvers<void>();
      const answerThere = Promise.withResolvers<void>();
      await page.route(call, async (route) => {
        const response = await route.fetch();
        saved.resolve();
        await answerThere.promise;
        await route.fulfill({ response });
      }, { times: 1 });
      await page.getByRole("button", { name: `Mark ${sharedReceipt} found`, exact: true }).click();
      await within("the mark, saved and its answer held", saved.promise);
      await tab(/^Found$/).click();
      await page.getByRole("button", { name: "Marking…" }).waitFor();
      answerThere.resolve();
      await notFound.waitFor();
      expect("the keyboard, where it was", await page.evaluate(() => document.activeElement?.getAttribute("aria-pressed")), "true");
      expect("nothing said of the mark made elsewhere", await page.getByText(`${sharedReceipt} is marked found.`).count(), 0);
    });

    await step("with no phone prompt left unrecorded, the desk says nothing of them; one recorded, its answer lost, stays to be sent again, and what one came to while another list was open is said once back", async () => {
      expect("nothing of phone prompts", await page.getByText("Phone prompts not recorded").count(), 0);
      const cors = { "access-control-allow-origin": APP_URL, "access-control-allow-credentials": "true" };
      let callbacks = [
        { id: "00000000-0000-4000-8000-0000000000a1", receivedAt: new Date().toISOString(), paid: true, receiptNumber: "FLOWSPROMPT1", amountCents: 50_000 },
        { id: "00000000-0000-4000-8000-0000000000a2", receivedAt: new Date().toISOString(), paid: true, receiptNumber: "FLOWSPROMPT2", amountCents: 70_000 },
      ];
      const [first, second] = callbacks;
      const keys: string[] = [];
      const read = Promise.withResolvers<void>();
      const answer = Promise.withResolvers<void>();
      await page.route(target => target.pathname.startsWith("/mpesa/unrecorded-callbacks"), async (route) => {
        const call = route.request();
        if (call.method() === "OPTIONS")
          return route.fallback();
        if (call.method() === "GET") {
          await read.promise;
          return route.fulfill({ status: 200, headers: cors, json: { callbacks } });
        }
        if (call.url().includes(second.id)) {
          await answer.promise;
          callbacks = callbacks.filter(one => one.id !== second.id);
          return route.fulfill({ status: 200, headers: cors, json: { outcome: "queued" } });
        }
        keys.push(call.headers()["idempotency-key"] ?? "");
        callbacks = callbacks.filter(one => one.id !== first.id);
        // Recorded, and the answer lost on its way back; sent again, the first answer.
        if (keys.length === 1)
          return route.abort("connectionreset");
        return route.fulfill({ status: 200, headers: cors, json: { outcome: "paid" } });
      });
      await page.goto(`${APP_URL}/money?prompts=1`);
      const desk = page.getByRole("region", { name: "To check", exact: true });
      await desk.getByText("Reading the phone prompts…").waitFor();
      expect("nothing said to be recorded before it is read", await page.getByText("Every phone prompt is recorded.").count(), 0);
      read.resolve();
      await desk.getByText("2 to record").waitFor();
      const open = page.getByRole("button", { name: "Open the phone prompts not recorded" });
      await page.getByRole("button", { name: "Record KES 500 paid, M-Pesa code FLOWSPROMPT1" }).click();
      const again = page.getByRole("button", { name: "Try again: record it" });
      await again.waitFor();
      await page.getByRole("button", { name: "Record KES 700 paid, M-Pesa code FLOWSPROMPT2" }).click();
      await page.getByRole("button", { name: "Recording…" }).waitFor();
      await page.getByRole("button", { name: "Open the bank payments" }).click();
      await heading(page).filter({ hasText: "Bank payments" }).waitFor();
      answer.resolve();
      await page.getByText("Open to see what the last one came to").waitFor();
      await open.click();
      await page.getByRole("status").filter({ hasText: "Recorded, but not matched to a patient." }).waitFor();
      await again.click();
      await page.getByRole("status").filter({ hasText: "Recorded on the patient's bill, with its receipt." }).waitFor();
      expect("one key, sent twice", keys.length === 2 && keys[0] !== "" && keys[0] === keys[1], true);
      // Both seen: the way back to them goes with them.
      await page.getByRole("button", { name: "Open the bank payments" }).click();
      await open.waitFor({ state: "detached" });
    });

    await step("the payments left are reversed, so no list keeps a made-up patient", async () => {
      await context.close();
      // Each is tried, whatever came of the one before.
      const left: string[] = [];
      for (const id of taken) {
        const status = await financeApi.post(`${API_URL}/payments/${id}/reverse`, { headers: as(), data: { reason: "Flows: cleaning up" } }).then(reversed => reversed.status(), () => null);
        if (status !== 200 && status !== 409)
          left.push(`${id}: ${status ?? "no answer"}`);
      }
      await cashier.dispose();
      await financeApi.dispose();
      expect("payments left standing", left.join(", "), "");
    }, { always: true });
  },
};

const triageFlow: Flow = {
  name: "triage",
  about: "the nurse calls in a made-up patient, is asked for what is missing, has a reading no patient could have refused at its field, also when the refusal comes after leaving for a second patient, and saves the triage through a lost answer, sending them to a clinic",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    // The front desk, at another computer: it starts a made-up patient's visit, which joins triage.
    const clerk = await request.newContext();
    const familyName = `Flows${RUN}`;
    const name = `Jabali ${familyName}`;
    const second = `Tumaini ${familyName}`;
    let facilityId = "";
    let visitId = "";
    let secondVisitId = "";
    const as = () => ({ "x-facility-id": facilityId, "origin": APP_URL });
    const clinic = "General OPD";
    const triagePosts: string[] = [];
    page.on("request", (sent) => {
      if (sent.method() === "POST" && /^\/queue-entries\/[\w-]+\/triage$/.test(new URL(sent.url()).pathname))
        triagePosts.push(sent.headers()["idempotency-key"] ?? "");
    });

    await step("the front desk starts a made-up patient's visit, and they join triage", async () => {
      await apiSignIn(clerk, seeded("frontdesk"), SEED_PASSWORD);
      const { facilities } = await (await clerk.get(`${API_URL}/me/facilities`)).json() as { facilities: { id: string; name: string }[] };
      facilityId = facilities.find(facility => facility.name === "Sample Hospital")?.id ?? "";
      // Two: the second is called in later, for the nurse to leave the first while their triage is sent.
      for (const [givenName, sex] of [["Jabali", "male"], ["Tumaini", "female"]] as const) {
        const registered = await clerk.post(`${API_URL}/patients`, { headers: as(), data: { givenName, familyName, sex, dateOfBirth: "1990-03-14", noPhoneReason: "no_phone", noIdReason: "not_carried" } });
        expect("registering the patient", registered.status(), 201);
        const opened = await clerk.post(`${API_URL}/encounters`, { headers: as(), data: { patientId: (await registered.json() as { id: string }).id, kind: "opd" } });
        expect("opening the visit", opened.status(), 201);
        const { id } = await opened.json() as { id: string };
        if (givenName === "Jabali")
          visitId = id;
        else
          secondVisitId = id;
      }
    });

    await step("the nurse lands on triage, named in the header, with the patient waiting, their sex, age and wait", async () => {
      await authRoom(1);
      await signInAs(page, seeded("triage"), SEED_PASSWORD);
      await page.waitForURL("**/triage");
      await page.locator("header").getByText("Triage", { exact: true }).waitFor();
      const row = page.getByRole("region", { name: "Waiting for triage" }).getByRole("listitem").filter({ hasText: name });
      await row.getByText(/^Male · \d+ years · waiting (under a minute|\d+ min)$/).waitFor();
    });

    await step("calling the patient in puts them with the nurse, with the form for their triage", async () => {
      await page.getByRole("button", { name: `Call in ${name}` }).click();
      await heading(page).filter({ hasText: name }).waitFor();
      expect("the address names the queue entry", /^\?entry=[\w-]+$/.test(new URL(page.url()).search), true);
      expect("the patient, with the nurse", await page.getByRole("button", { name: new RegExp(`^${name}`) }).getAttribute("aria-pressed"), "true");
      await page.getByRole("group", { name: /^Allergies/ }).getByText("not asked before").waitFor();
    });

    await step("on an upright tablet the queue is behind Waiting: it opens over the form with the keyboard at Close, and Escape puts it away, the keyboard back at Waiting; choosing the patient already open puts it away too, the keyboard at their form", async () => {
      await page.setViewportSize({ width: 768, height: 1024 });
      const queue = page.getByRole("region", { name: "Waiting for triage" });
      const waiting = page.getByRole("button", { name: /^Waiting/ });
      await queue.waitFor({ state: "hidden" });
      expect("the queue, put away", await waiting.getAttribute("aria-expanded"), "false");
      await page.getByText("With you now:").filter({ hasText: name }).waitFor();
      await waiting.click();
      await queue.waitFor();
      expect("the keyboard, at Close", await focused(page.getByRole("button", { name: "Close", exact: true })), true);
      await page.keyboard.press("Escape");
      await queue.waitFor({ state: "hidden" });
      expect("the keyboard, back at Waiting", await focused(waiting), true);
      await waiting.click();
      await page.getByRole("button", { name: "Close", exact: true }).click();
      await queue.waitFor({ state: "hidden" });
      await waiting.click();
      await queue.getByRole("button", { name: new RegExp(`^${name}`) }).click();
      await queue.waitFor({ state: "hidden" });
      expect("the keyboard, at the patient's heading", await focused(heading(page).filter({ hasText: name })), true);
      await page.setViewportSize({ width: 1366, height: 768 });
      await queue.waitFor();
      expect("no Waiting button at a desk's size", await waiting.isVisible(), false);
    });

    await step("saving with nothing filled in asks for the complaint, how soon and where to, each at its field, and sends nothing", async () => {
      await page.getByRole("button", { name: "Save and send", exact: true }).click();
      for (const problem of ["Say what brings the patient in, in a few words.", "Choose how soon the patient must be seen.", "Choose where the patient goes next."])
        await page.getByText(problem, { exact: true }).waitFor();
      expect("triages sent", triagePosts.length, 0);
      const soon = page.getByRole("group", { name: "How soon", exact: false }).getByRole("button");
      const next = page.getByRole("group", { name: /^Send / }).getByRole("button");
      expect("buttons for how soon, and for where next", [await soon.count() > 1, await next.count() > 0], [true, true]);
      expect("read out with each of them", [...new Set(await Promise.all((await soon.all()).map(readOut))), ...new Set(await Promise.all((await next.all()).map(readOut)))], ["Choose how soon the patient must be seen.", "Choose where the patient goes next."]);
      expect("the keyboard, at the first problem's field", await focused(page.getByLabel(`What brings ${name} in today`)), true);
    });

    await step("a weight typed in thousands is asked for again at its field, never read as a decimal or cut short to one, and sends nothing", async () => {
      for (const typed of ["1,000", "100,000", "    100,000"]) {
        await typeInFull("the weight", page.getByLabel("Weight, kg"), typed);
        await page.getByRole("button", { name: "Save and send", exact: true }).click();
        await page.getByText("Type it without a comma, and with a point for decimals, such as 10.9.", { exact: true }).waitFor();
      }
      expect("triages sent", triagePosts.length, 0);
      await page.getByLabel("Weight, kg").fill("");
    });

    await step("a temperature no patient could have is refused at its field, and what was typed is kept", async () => {
      await page.getByLabel(`What brings ${name} in today`).fill("Flows: fever for two days");
      await page.getByLabel("Temperature, °C").fill("384");
      await page.getByLabel("Pulse, per minute").fill("96");
      await page.getByRole("button", { name: "Urgent, next" }).click();
      await page.getByRole("button", { name: new RegExp(`^${clinic}`) }).click();
      await page.getByRole("button", { name: `Save and send to ${clinic}` }).click();
      await page.getByRole("alert").filter({ hasText: /^Not saved/ }).waitFor();
      await page.getByText("No reading could be this: check it for a typing slip.").waitFor();
      expect("what was typed, kept", [await page.getByLabel(`What brings ${name} in today`).inputValue(), await page.getByLabel("Pulse, per minute").inputValue()], ["Flows: fever for two days", "96"]);
    });

    await step("what is typed is kept while the nurse opens the password page and comes back", async () => {
      await page.locator("header").getByRole("link", { name: /: change your password$/ }).click();
      await page.getByRole("link", { name: "Go back without changing it" }).click();
      await heading(page).filter({ hasText: name }).waitFor();
      expect("the complaint and the pulse, as typed", [await page.getByLabel(`What brings ${name} in today`).inputValue(), await page.getByLabel("Pulse, per minute").inputValue()], ["Flows: fever for two days", "96"]);
    });

    await step("a refusal shows at its field when the nurse left for another patient while it was sent, whether it came before or after they came back", async () => {
      await page.getByRole("button", { name: `Call in ${second}` }).click();
      await heading(page).filter({ hasText: second }).waitFor();
      const triageCall = (url: URL) => /^\/queue-entries\/[\w-]+\/triage$/.test(url.pathname);
      const temperature = page.getByLabel("Temperature, °C");
      const problem = page.getByText("No reading could be this: check it for a typing slip.");
      const choose = async (who: string) => {
        await page.getByRole("button", { name: new RegExp(`^${who}`) }).click();
        await heading(page).filter({ hasText: who }).waitFor();
      };
      for (const cameBack of ["after", "before"] as const) {
        await choose(name);
        let release = () => {};
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        await page.route(triageCall, async (route) => {
          await held;
          await route.continue();
        });
        await page.getByRole("button", { name: `Save and send to ${clinic}` }).click();
        await page.getByRole("button", { name: "Saving…" }).waitFor();
        await choose(second);
        const answered = page.waitForResponse(response => triageCall(new URL(response.url())) && response.request().method() === "POST");
        if (cameBack === "after") {
          await choose(name);
          release();
          await answered;
        }
        else {
          release();
          await answered;
          await choose(name);
        }
        await page.unroute(triageCall);
        await page.getByRole("alert").filter({ hasText: /^Not saved/ }).waitFor();
        await problem.waitFor();
        expect(`the keyboard, at the refused reading (came back ${cameBack} the answer)`, await focused(temperature), true);
      }
    });

    await step("the triage saved through a lost answer is recorded once, under one key, and the patient is in the clinic's queue", async () => {
      await page.getByLabel("Temperature, °C").fill("38.4");
      await page.getByRole("button", { name: "None known" }).click();
      const sentBefore = triagePosts.length;
      let answerLost = false;
      const triageCall = (url: URL) => /^\/queue-entries\/[\w-]+\/triage$/.test(url.pathname);
      await page.route(triageCall, async (route) => {
        if (answerLost)
          return route.continue();
        answerLost = true;
        // Saved, but the answer never reaches the page.
        const answered = await route.fetch();
        if (!answered.ok())
          return route.fulfill({ response: answered });
        await route.abort("connectionreset");
      });
      await page.getByRole("button", { name: `Save and send to ${clinic}` }).click();
      await page.getByRole("alert").filter({ hasText: "No answer: the connection dropped" }).waitFor();
      expect("the form, held as sent", await page.getByLabel("Temperature, °C").isDisabled(), true);
      const [replayed] = await Promise.all([
        page.waitForResponse(response => triageCall(new URL(response.url())) && response.request().method() === "POST"),
        page.getByRole("button", { name: `Try again: save and send to ${clinic}` }).click(),
      ]);
      await page.unroute(triageCall);
      expect("the triage's answer, replayed", replayed.headers()["idempotent-replayed"], "true");
      const keys = triagePosts.slice(sentBefore);
      expect("one key, sent twice", [keys.length, keys[0] === keys[1]], [2, true]);
      await page.getByRole("status").filter({ hasText: `${name} is in the ${clinic} queue, as urgent.` }).waitFor();
      const visit = await (await clerk.get(`${API_URL}/encounters/${visitId}`, { headers: { "x-facility-id": facilityId } })).json() as { queue: { servicePointName: string; status: string } | null };
      expect("where the API says the patient waits", [visit.queue?.servicePointName, visit.queue?.status], [clinic, "waiting"]);
    });

    await step("the clinic's fee is cancelled, the patient taken out of the queue and the visit closed, so no list keeps a made-up patient", async () => {
      if (!visitId)
        return;
      // The clinic's consultation fee, charged when triage sent the patient there: cancelled by finance, who keep the charges.
      const finance = await request.newContext();
      await apiSignIn(finance, seeded("finance"), SEED_PASSWORD);
      const { charges } = await (await finance.get(`${API_URL}/encounters/${visitId}/charges`, { headers: { "x-facility-id": facilityId } })).json() as { charges: { id: string; cancelledAt: string | null }[] };
      for (const charge of charges.filter(standing => standing.cancelledAt === null)) {
        const cancelled = await finance.post(`${API_URL}/charges/${charge.id}/cancel`, { headers: as(), data: { reason: "Charged by pnpm flows" } });
        expect("cancelling the clinic's fee", cancelled.status(), 200);
      }
      await finance.dispose();
      for (const id of [visitId, secondVisitId].filter(Boolean)) {
        const visit = await (await clerk.get(`${API_URL}/encounters/${id}`, { headers: { "x-facility-id": facilityId } })).json() as { queue: { entryId: string; servicePointName: string; status: string } | null };
        // Still with the nurse, as the second patient is, or the first if a step failed: triage ends with no clinic named, which joins no queue.
        if (visit.queue?.status === "serving") {
          const ended = await context.request.post(`${API_URL}/queue-entries/${visit.queue.entryId}/triage`, { headers: as(), data: { priority: "routine" } });
          expect("ending the triage", ended.status(), 200);
        }
        else if (visit.queue) {
          const removed = await clerk.post(`${API_URL}/queue-entries/${visit.queue.entryId}/remove`, { headers: as(), data: { outcome: "cancelled" } });
          expect("taking the patient out of the queue", removed.status(), 200);
        }
        const closed = await clerk.post(`${API_URL}/encounters/${id}/close`, { headers: as() });
        expect("closing the visit", closed.status(), 200);
      }
    }, { always: true });

    await clerk.dispose();
    await context.close();
  },
};

const consultationFlow: Flow = {
  name: "consultation",
  about: "the doctor chooses their clinic, sees what triage found, has the note saved as a draft as it is typed, records and confirms a diagnosis, keeps a lost main change's Try again when its diagnosis is ruled out elsewhere, orders a test through a lost answer and sends the patient to the lab, then records a dressing through a lost answer, prescribes for a second patient, books their review, refused once for a day the front desk booked, and sends them to the pharmacy",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    // The front desk and triage, at other computers: they start two made-up patients' visits and send both to the clinic.
    const clerk = await request.newContext();
    const nurse = await request.newContext();
    const familyName = `Flows${RUN}`;
    const first = `Halima ${familyName}`;
    const second = `Kito ${familyName}`;
    const clinic = "General OPD";
    let clinicId = "";
    let facilityId = "";
    const visits: string[] = [];
    const patients: string[] = [];
    // Nairobi's today, and days counted from it, said as the screens say them.
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Nairobi" }).format(new Date());
    const ahead = (days: number) => {
      const [y, m, d] = today.split("-").map(Number);
      return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
    };
    const said = (date: string) => {
      const at = new Date(`${date}T00:00:00Z`);
      const words = `${at.toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "long" })} ${at.toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "long" })}`;
      return date.slice(0, 4) === today.slice(0, 4) ? words : `${words} ${date.slice(0, 4)}`;
    };
    const as = () => ({ "x-facility-id": facilityId, "origin": APP_URL });
    // The doctor's own reads and writes go with the page's session.
    const consultationOf = async (visitId: string) => (await context.request.get(`${API_URL}/encounters/${visitId}/consultation`, { headers: as() })).json() as Promise<{
      notes: { status: string; history: string | null; examination: string | null; plan: string | null }[];
      diagnoses: { id: string; title: string; certainty: string; rank: string; endedAt: string | null }[];
      orders: { id: string; prescription: { number: string; voided: boolean } | null; items: { id: string; kind: string; name: string; status: string }[] }[];
    }>;
    // Whether the browser holds the doctor's session yet: before it does, clean-up has no orders to cancel.
    let doctorIn = false;
    const orderKeys: string[] = [];
    const doneKeys: string[] = [];
    page.on("request", (sent) => {
      if (sent.method() !== "POST")
        return;
      const path = new URL(sent.url()).pathname;
      if (/^\/encounters\/[\w-]+\/orders$/.test(path))
        orderKeys.push(sent.headers()["idempotency-key"] ?? "");
      if (/^\/order-items\/[\w-]+\/done$/.test(path))
        doneKeys.push(sent.headers()["idempotency-key"] ?? "");
    });

    await step("the front desk starts two made-up patients' visits, and triage sends both to the clinic", async () => {
      await apiSignIn(clerk, seeded("frontdesk"), SEED_PASSWORD);
      const { facilities } = await (await clerk.get(`${API_URL}/me/facilities`)).json() as { facilities: { id: string; name: string }[] };
      facilityId = facilities.find(facility => facility.name === "Sample Hospital")?.id ?? "";
      for (const [givenName, sex] of [["Halima", "female"], ["Kito", "male"]] as const) {
        const registered = await clerk.post(`${API_URL}/patients`, { headers: as(), data: { givenName, familyName, sex, dateOfBirth: "1991-07-02", noPhoneReason: "no_phone", noIdReason: "not_carried" } });
        expect("registering the patient", registered.status(), 201);
        patients.push((await registered.json() as { id: string }).id);
        const opened = await clerk.post(`${API_URL}/encounters`, { headers: as(), data: { patientId: patients.at(-1), kind: "opd" } });
        expect("opening the visit", opened.status(), 201);
        visits.push((await opened.json() as { id: string }).id);
      }
      await apiSignIn(nurse, seeded("triage"), SEED_PASSWORD);
      const { servicePoints } = await (await nurse.get(`${API_URL}/service-points`, { headers: as() })).json() as { servicePoints: { id: string; name: string; kind: string }[] };
      const triagePoint = servicePoints.find(point => point.kind === "triage")?.id ?? "";
      clinicId = servicePoints.find(point => point.name === clinic)?.id ?? "";
      const { entries } = await (await nurse.get(`${API_URL}/service-points/${triagePoint}/queue`, { headers: as() })).json() as { entries: { entryId: string; encounterId: string }[] };
      for (const [index, visitId] of visits.entries()) {
        const entryId = entries.find(entry => entry.encounterId === visitId)?.entryId ?? "";
        expect("calling the patient in at triage", (await nurse.post(`${API_URL}/queue-entries/${entryId}/serve`, { headers: as() })).status(), 200);
        const triaged = await nurse.post(`${API_URL}/queue-entries/${entryId}/triage`, {
          headers: as(),
          data: {
            complaint: "Flows: fever and headache for three days",
            readings: [{ code: "temperature", value: 38.4 }, { code: "pulse", value: 104 }],
            allergies: [{ noKnownAllergies: true }],
            priority: index === 0 ? "urgent" : "routine",
            nextServicePointId: clinicId,
          },
        });
        expect("the triage", triaged.status(), 200);
      }
    });

    await step("the doctor chooses their clinic once, and this browser keeps it", async () => {
      await authRoom(1);
      await signInAs(page, seeded("doctor"), SEED_PASSWORD);
      doctorIn = true;
      await page.waitForURL("**/consultation**");
      await page.getByRole("heading", { name: "Which clinic are you working in?" }).waitFor();
      await page.getByRole("button", { name: new RegExp(`^${clinic}`) }).click();
      const queue = page.getByRole("region", { name: `Waiting for ${clinic}` });
      await queue.waitFor();
      await page.goto(`${APP_URL}/consultation`);
      await queue.waitFor();
      expect("the clinic asked for again", await page.getByRole("heading", { name: "Which clinic are you working in?" }).count(), 0);
    });

    await step("the patients triage sent are waiting, the urgent one marked so by word", async () => {
      const row = page.getByRole("region", { name: `Waiting for ${clinic}` }).getByRole("listitem").filter({ hasText: first });
      await row.getByText("Urgent", { exact: true }).waitFor();
    });

    await step("calling the patient in shows what triage found, and starts the note from the complaint, saving nothing yet", async () => {
      await page.getByRole("button", { name: `Call in ${first}` }).click();
      await heading(page).filter({ hasText: first }).waitFor();
      await page.getByText("38.4 °C", { exact: true }).waitFor();
      expect("the note, from the complaint", await page.getByLabel(`What brings ${first} in`).inputValue(), "Flows: fever and headache for three days");
      expect("notes saved", (await consultationOf(visits[0]!)).notes.length, 0);
    });

    await step("the note is saved as a draft as it is typed, and when the doctor turns to another patient before the typing paused; an allergy half typed is kept, and saved or dropped before the patient goes; words typed just before the patient is marked as gone are saved first, nothing changing or taken back meanwhile, the press shown again after another patient, and the mark refused", async () => {
      await page.getByLabel("History", { exact: true }).fill("Flows: travelled two weeks ago");
      await page.getByText(/^Draft, saved at \d\d:\d\d/).waitFor();
      const { notes } = await consultationOf(visits[0]!);
      expect("the draft, as saved", notes.map(note => [note.status, note.history]), [["draft", "Flows: travelled two weeks ago"]]);
      await page.getByRole("button", { name: "Record an allergy" }).click();
      await page.getByLabel("What the patient is allergic to").fill("Flows: penicillin");
      await page.getByLabel("Examination", { exact: true }).fill("Flows: febrile, chest clear");
      await page.getByRole("region", { name: `Waiting for ${clinic}` }).getByRole("button", { name: `Call in ${second}` }).click();
      await heading(page).filter({ hasText: second }).waitFor();
      let examination: string | null = null;
      for (let tries = 0; tries < 20 && examination === null; tries++) {
        examination = (await consultationOf(visits[0]!)).notes[0]?.examination ?? null;
        if (examination === null)
          await page.waitForTimeout(250);
      }
      expect("the words typed before turning away, saved", examination, "Flows: febrile, chest clear");
      await page.getByRole("region", { name: `Waiting for ${clinic}` }).getByRole("button", { name: new RegExp(`^${first}`) }).click();
      await heading(page).filter({ hasText: first }).waitFor();
      expect("the allergy half typed, kept", await page.getByLabel("What the patient is allergic to").inputValue(), "Flows: penicillin");
      await page.getByRole("button", { name: `Sign the note and finish with ${first}` }).click();
      await page.getByRole("alert").filter({ hasText: `Save this allergy before ${first} is sent on, or choose Do not record one.` }).waitFor();
      expect("the keyboard, at the allergy's save button", await focused(page.getByRole("button", { name: "Save the allergy" })), true);
      expect("the note, not signed while an allergy is unsaved", (await consultationOf(visits[0]!)).notes.map(note => note.status), ["draft"]);
      await page.getByRole("button", { name: "Do not record one" }).click();
      // Typed just before the mark, before the save after a pause: saved first. The API then finds the patient seen and
      // refuses the mark, so nothing typed is lost to a closed visit.
      const sent: string[] = [];
      const listen = (made: PageRequest) => {
        const { pathname } = new URL(made.url());
        if (made.method() === "PUT" && /^\/notes\/[\w-]+$/.test(pathname))
          sent.push("note");
        if (made.method() === "POST" && pathname === `/encounters/${visits[0]}/left-unseen`)
          sent.push("mark");
      };
      page.on("request", listen);
      // The note's save is held: while it is under way, the press is too, and nothing can be changed or taken back.
      let giveSave = () => {};
      const saveHeld = new Promise<void>(resolve => (giveSave = resolve));
      let saving = () => {};
      const saveSent = new Promise<void>(resolve => (saving = resolve));
      const noteCall = (url: URL) => /^\/notes\/[\w-]+$/.test(url.pathname);
      await page.route(noteCall, async (route) => {
        if (route.request().method() !== "PUT")
          return route.fallback();
        saving();
        const answer = await route.fetch();
        await saveHeld;
        await route.fulfill({ response: answer });
      });
      const plan = page.getByLabel("Plan", { exact: true });
      await plan.fill("Flows: review with the results");
      await page.getByRole("button", { name: "Patient has gone" }).click();
      await page.getByRole("button", { name: `Mark ${first} as left without being seen` }).click();
      await within("the note's save", saveSent);
      const marking = page.getByRole("button", { name: "Marking…", exact: true });
      await marking.waitFor();
      expect("while the note saves: the press, the way back and the plan", [await marking.isDisabled(), await page.getByRole("button", { name: `${first} is here` }).count(), await plan.isDisabled()], [true, 0, true]);
      // Turned to another patient and back meanwhile: the asking is kept with the patient, its press going on.
      const queue = page.getByRole("region", { name: `Waiting for ${clinic}` });
      await queue.getByRole("button", { name: new RegExp(`^${second}`) }).click();
      await heading(page).filter({ hasText: second }).waitFor();
      await queue.getByRole("button", { name: new RegExp(`^${first}`) }).click();
      await heading(page).filter({ hasText: first }).waitFor();
      expect("the press, shown again", [await marking.count(), await page.getByRole("button", { name: "Patient has gone" }).count()], [1, 0]);
      giveSave();
      await alert(page, "Not marked").filter({ hasText: "Something was recorded for the patient since they were called in" }).waitFor();
      await page.unroute(noteCall);
      page.off("request", listen);
      expect("the note saved, then the mark sent", sent, ["note", "mark"]);
      expect("the words typed, saved", (await consultationOf(visits[0]!)).notes.map(note => note.plan), ["Flows: review with the results"]);
      await page.getByRole("button", { name: `${first} is here` }).click();
    });

    await step("a diagnosis found by name is recorded as not confirmed yet, then confirmed", async () => {
      const malaria = page.getByRole("list", { name: "Diagnoses found" }).getByRole("button", { name: "Malaria due to Plasmodium falciparum, unspecified" });
      await page.getByLabel("Diagnosis", { exact: true }).fill("malaria");
      await malaria.waitFor();
      // While a search waits for typing to pause, what an earlier one found is not offered.
      await page.getByLabel("Diagnosis", { exact: true }).fill("pneumonia");
      expect("an earlier search's diagnosis, offered", await malaria.count(), 0);
      await page.getByLabel("Diagnosis", { exact: true }).fill("malaria");
      await malaria.click();
      await page.getByText("Main diagnosis · not confirmed yet").waitFor();
      await page.getByRole("button", { name: "Confirm Malaria due to Plasmodium falciparum, unspecified" }).click();
      await page.getByText("Main diagnosis · confirmed").waitFor();
      const { diagnoses } = await consultationOf(visits[0]!);
      expect("the diagnosis, as recorded", diagnoses.map(diagnosis => [diagnosis.title, diagnosis.certainty]), [["Malaria due to Plasmodium falciparum, unspecified", "confirmed"]]);
    });

    await step("a main change with no answer keeps its Try again when another clinician rules that diagnosis out meanwhile, and its answer leaves the ruling out as it is", async () => {
      await page.getByLabel("Diagnosis", { exact: true }).fill("pneumonia escherichia");
      await page.getByRole("list", { name: "Diagnoses found" }).getByRole("button", { name: "Pneumonia due to Escherichia coli", exact: true }).click();
      await page.getByText("Also · not confirmed yet").waitFor();
      let answerLost = false;
      const principalCall = (url: URL) => /^\/diagnoses\/[\w-]+\/principal$/.test(url.pathname);
      await page.route(principalCall, async (route) => {
        if (route.request().method() !== "POST" || answerLost)
          return route.continue();
        answerLost = true;
        // Made the main one, but the answer never reaches the page.
        const answered = await route.fetch();
        if (!answered.ok())
          return route.fulfill({ response: answered });
        await route.abort("connectionreset");
      });
      await page.getByRole("button", { name: "Make it the main one" }).click();
      await page.getByRole("button", { name: "Try again", exact: true }).waitFor();
      expect("its ruling out, held while the change waits", await page.getByRole("button", { name: "Rule out Pneumonia due to Escherichia coli" }).isDisabled(), true);
      // Another clinician on the visit rules it out, and the doctor turns away and back, so the visit is read again.
      const pneumonia = (await consultationOf(visits[0]!)).diagnoses.find(diagnosis => diagnosis.title === "Pneumonia due to Escherichia coli")!;
      const ruledOut = await context.request.post(`${API_URL}/diagnoses/${pneumonia.id}/end`, { headers: as(), data: { reason: "ruled_out" } });
      expect("ruling it out elsewhere", ruledOut.status(), 200);
      await page.getByRole("region", { name: `Waiting for ${clinic}` }).getByRole("button", { name: new RegExp(`^${second}`) }).click();
      await heading(page).filter({ hasText: second }).waitFor();
      await page.getByRole("region", { name: `Waiting for ${clinic}` }).getByRole("button", { name: new RegExp(`^${first}`) }).click();
      await heading(page).filter({ hasText: first }).waitFor();
      await page.getByText("Ruled out: Pneumonia due to Escherichia coli").waitFor();
      const [replayed] = await Promise.all([
        page.waitForResponse(response => principalCall(new URL(response.url())) && response.request().method() === "POST"),
        page.getByRole("button", { name: "Try again", exact: true }).click(),
      ]);
      await page.unroute(principalCall);
      expect("the change's answer, replayed", replayed.headers()["idempotent-replayed"], "true");
      // The API made pneumonia the main one before it was ruled out, so malaria is shown as it stands: no longer the main one.
      await page.getByText("Also · confirmed").waitFor();
      expect("the ruling out, still shown", await page.getByText("Ruled out: Pneumonia due to Escherichia coli").count(), 1);
      await page.getByRole("button", { name: "Make it the main one" }).click();
      await page.getByText("Main diagnosis · confirmed").waitFor();
      const { diagnoses } = await consultationOf(visits[0]!);
      expect("the diagnoses, as recorded", diagnoses.map(diagnosis => [diagnosis.title, diagnosis.rank, diagnosis.endedAt === null]), [
        ["Malaria due to Plasmodium falciparum, unspecified", "principal", true],
        ["Pneumonia due to Escherichia coli", "principal", false],
      ]);
    });

    await step("a test found by name shows its price, and ordering it through a lost answer orders it once and sends the patient to the lab", async () => {
      await page.getByLabel("Tests and procedures", { exact: true }).fill("malaria");
      await page.getByRole("list", { name: "Tests and procedures found" }).getByRole("button", { name: /^Malaria rapid test/ }).click();
      await page.getByRole("button", { name: "Remove Malaria rapid test" }).waitFor();
      let answerLost = false;
      const ordersCall = (url: URL) => /^\/encounters\/[\w-]+\/orders$/.test(url.pathname);
      await page.route(ordersCall, async (route) => {
        if (route.request().method() !== "POST" || answerLost)
          return route.continue();
        answerLost = true;
        // Ordered, but the answer never reaches the page.
        const answered = await route.fetch();
        if (!answered.ok())
          return route.fulfill({ response: answered });
        await route.abort("connectionreset");
      });
      await page.getByRole("button", { name: `Order 1 test and send ${first} to the lab` }).click();
      await page.getByRole("alert").filter({ hasText: "No answer: the connection dropped" }).waitFor();
      await page.getByRole("button", { name: `Try again: order 1 test and send ${first} to the lab` }).click();
      await page.getByRole("status").filter({ hasText: `${first} is on the way to the lab, and comes back to you with the results.` }).waitFor();
      await page.unroute(ordersCall);
      expect("one key, sent twice", [orderKeys.length, orderKeys[0] !== "" && orderKeys[0] === orderKeys[1]], [2, true]);
      const { orders, notes } = await consultationOf(visits[0]!);
      expect("the tests ordered", orders.flatMap(order => order.items.map(item => [item.name, item.status])), [["Malaria rapid test", "ordered"]]);
      expect("the note, left unsigned for the results", notes.map(note => note.status), ["draft"]);
    });

    await step("a procedure is found with the tests, a prescription and a review ask for what is missing at each field, then the procedure is recorded as done through a lost answer, the medicine prescribed, the review refused for a day the front desk booked, then booked for another, the note signed, and the patient sent to the pharmacy", async () => {
      await page.getByRole("region", { name: `Waiting for ${clinic}` }).getByRole("button", { name: new RegExp(`^${second}`) }).click();
      await heading(page).filter({ hasText: second }).waitFor();
      await page.getByLabel("Tests and procedures", { exact: true }).fill("dressing");
      await page.getByRole("list", { name: "Tests and procedures found" }).getByRole("button", { name: /^Wound dressing · procedure/ }).click();
      await page.getByRole("button", { name: "Remove Wound dressing" }).waitFor();
      await page.getByText("The procedure is recorded as done, by you, and goes on the bill.").waitFor();
      await page.getByRole("button", { name: "Write a prescription" }).click();
      // The whole search goes to the API, which matches the strength and the form too.
      const searched: string[] = [];
      const listen = (sent: PageRequest) => void (new URL(sent.url()).pathname === "/drugs" && searched.push(new URL(sent.url()).searchParams.get("q") ?? ""));
      page.on("request", listen);
      const paracetamol = page.getByRole("list", { name: "Medicines found" }).getByRole("button", { name: "Paracetamol 500 mg, tablet", exact: true });
      await page.getByLabel("Find a medicine").fill("paracetamol 500 tablet");
      await paracetamol.waitFor();
      // While a search waits for typing to pause, what an earlier one found is not offered.
      await page.getByLabel("Find a medicine").fill("amoxicillin");
      expect("an earlier search's medicine, offered", await paracetamol.count(), 0);
      await page.getByLabel("Find a medicine").fill("paracetamol 500 tablet");
      await paracetamol.click();
      page.off("request", listen);
      expect("medicine searches sent", searched.filter(q => q !== "amoxicillin"), ["paracetamol 500 tablet"]);
      const send = page.getByRole("button", { name: `Sign the note, prescribe and send ${second} to the pharmacy` });
      // Empty, as it starts: it books no review. Ten years is too far ahead, and is asked again with the medicine.
      const reviewDays = page.getByLabel("Review in", { exact: true });
      const reviewDate = page.getByLabel("or on", { exact: true });
      expect("the review, as it starts", [await reviewDays.inputValue(), await reviewDate.inputValue()], ["", ""]);
      await page.getByText(`at ${clinic}`, { exact: true }).waitFor();
      await reviewDays.fill("3650");
      await send.click();
      for (const problem of ["Give the dose as a number, such as 1 or 2.5.", "Choose how often.", "Type the days as a whole number, from 1 to 365."])
        await page.getByText(problem, { exact: true }).waitFor();
      // As the cashier's desk writes a thousand: never prescribed as 1.
      for (const typed of ["1,000", "    1,000"]) {
        await typeInFull("the dose", page.getByLabel("Tablets each time"), typed);
        await send.click();
        await page.getByText("Type it without a comma, and with a point for decimals, such as 10.9.", { exact: true }).waitFor();
      }
      await page.getByLabel("How often").selectOption("tds");
      await typeInFull("the days", page.getByLabel("For days"), "3650");
      await send.click();
      await page.getByText("Give the days, from 1 to 365.", { exact: true }).waitFor();
      await page.getByLabel("Tablets each time").fill("2");
      await page.getByLabel("For days").fill("3");
      // The front desk books the patient at this clinic in a week, as the doctor types the review for then.
      const fromDesk = await clerk.post(`${API_URL}/appointments`, { headers: as(), data: { patientId: patients[1], servicePointId: clinicId, date: ahead(7) } });
      expect("the front desk's booking", fromDesk.status(), 201);
      await reviewDays.fill("7");
      await page.getByText(`${said(ahead(7))}, at ${clinic}`, { exact: true }).waitFor();
      expect("the date field, showing the same day", await reviewDate.inputValue(), ahead(7));
      let answerLost = false;
      const doneCall = (url: URL) => /^\/order-items\/[\w-]+\/done$/.test(url.pathname);
      await page.route(doneCall, async (route) => {
        if (route.request().method() !== "POST" || answerLost)
          return route.continue();
        answerLost = true;
        // Recorded as done, but the answer never reaches the page.
        const answered = await route.fetch();
        if (!answered.ok())
          return route.fulfill({ response: answered });
        await route.abort("connectionreset");
      });
      await send.click();
      await page.getByRole("alert").filter({ hasText: "No answer: the connection dropped" }).waitFor();
      // The review is not sent yet: it can still be put right, a day passed at midnight among others, as what was sent cannot.
      expect("while the procedure's answer is awaited: the review's two fields, and the medicine's dose", [await reviewDays.isDisabled(), await reviewDate.isDisabled(), await page.getByLabel("Tablets each time").isDisabled()], [false, false, true]);
      await page.getByRole("button", { name: `Try again: sign the note, prescribe and send ${second} to the pharmacy` }).click();
      // Booked before the note is signed: refused, the press stops with what it did, and the note still open.
      await page.getByRole("alert").filter({ hasText: `${second} was not sent on` }).filter({ hasText: "The patient is already booked at this clinic that day" }).filter({ hasText: /The prescription is written: RX-/ }).waitFor();
      await page.unroute(doneCall);
      expect("the note, after the refused booking", (await consultationOf(visits[1]!)).notes.map(note => note.status), ["draft"]);
      await reviewDate.fill(ahead(8));
      await page.getByText(`${said(ahead(8))}, at ${clinic}`, { exact: true }).waitFor();
      expect("the days field, showing the same day", await reviewDays.inputValue(), "8");
      await page.getByText("The review is booked too.").waitFor();
      await page.getByRole("button", { name: `Sign the note and send ${second} to the pharmacy` }).click();
      await page.getByRole("status").filter({ hasText: `${second} is on the way to the pharmacy.` }).filter({ hasText: /Prescription RX-/ }).filter({ hasText: `Review booked for ${said(ahead(8))}, at ${clinic}.` }).waitFor();
      expect("one key for the procedure, sent twice", [doneKeys.length, doneKeys[0] !== "" && doneKeys[0] === doneKeys[1]], [2, true]);
      const { notes, orders } = await consultationOf(visits[1]!);
      expect("the note, signed", notes.map(note => note.status), ["signed"]);
      expect("the procedure, recorded as done once", orders.filter(order => !order.prescription).flatMap(order => order.items.map(item => [item.name, item.status])), [["Wound dressing", "done"]]);
      expect("the prescription", orders.filter(order => order.prescription).flatMap(order => order.items.map(item => item.name)).length, 1);
      const { appointments } = await (await clerk.get(`${API_URL}/patients/${patients[1]}/appointments`, { headers: as() })).json() as { appointments: { date: string; status: string; servicePoint: { name: string }; bookedBy: { name: string }; bookedDuring: string | null }[] };
      const deskBooker = appointments.find(booked => booked.date === ahead(7))?.bookedBy.name;
      expect("the review, booked once at the clinic during the visit, by the doctor", appointments.filter(booked => booked.date === ahead(8)).map(booked => [booked.status, booked.servicePoint.name, booked.bookedDuring, booked.bookedBy.name !== deskBooker]), [["booked", clinic, visits[1], true]]);
    });

    await step("the bookings are cancelled, so no list keeps a made-up patient", async () => {
      for (const patientId of patients) {
        const { appointments } = await (await clerk.get(`${API_URL}/patients/${patientId}/appointments`, { headers: as() })).json() as { appointments: { id: string; status: string }[] };
        for (const booked of appointments.filter(listed => listed.status === "booked")) {
          const cancelled = await clerk.post(`${API_URL}/appointments/${booked.id}/cancel`, { headers: as(), data: { reason: "Booked by pnpm flows" } });
          expect("cancelling a booking", cancelled.status(), 200);
        }
      }
    }, { always: true });

    await step("the tests and prescriptions are cancelled, the fees cancelled and the visits closed, so no list keeps a made-up patient", async () => {
      const finance = await request.newContext();
      await apiSignIn(finance, seeded("finance"), SEED_PASSWORD);
      for (const visitId of visits) {
        const { orders } = doctorIn ? await consultationOf(visitId) : { orders: [] };
        for (const order of orders) {
          if (order.prescription) {
            if (!order.prescription.voided) {
              const cancelled = await context.request.post(`${API_URL}/prescriptions/${order.id}/cancel`, { headers: as(), data: { reason: "Written by pnpm flows" } });
              expect("cancelling the prescription", cancelled.status(), 200);
            }
            continue;
          }
          // A procedure recorded as done stays done: finance cancels its charge below.
          for (const item of order.items.filter(item => item.status === "ordered")) {
            const cancelled = await context.request.post(`${API_URL}/order-items/${item.id}/cancel`, { headers: as(), data: { reason: "Ordered by pnpm flows" } });
            expect(`cancelling ${item.name}`, cancelled.status(), 200);
          }
        }
        // The clinic's consultation fee, charged when triage sent the patient there, and a procedure's: cancelled by finance, who keep the charges.
        const { charges } = await (await finance.get(`${API_URL}/encounters/${visitId}/charges`, { headers: { "x-facility-id": facilityId } })).json() as { charges: { id: string; cancelledAt: string | null }[] };
        for (const charge of charges.filter(standing => standing.cancelledAt === null)) {
          const cancelled = await finance.post(`${API_URL}/charges/${charge.id}/cancel`, { headers: as(), data: { reason: "Charged by pnpm flows" } });
          expect("cancelling a charge", cancelled.status(), 200);
        }
        const visit = await (await clerk.get(`${API_URL}/encounters/${visitId}`, { headers: { "x-facility-id": facilityId } })).json() as { status: string; queue: { entryId: string; status: string; servicePointName: string } | null };
        // With the doctor, or still with the nurse if a step failed at triage: triage then ends with no clinic named.
        let left: APIResponse | null = null;
        if (visit.queue?.status === "serving" && visit.queue.servicePointName === clinic)
          left = await context.request.post(`${API_URL}/queue-entries/${visit.queue.entryId}/finish`, { headers: as(), data: {} });
        else if (visit.queue?.status === "serving")
          left = await nurse.post(`${API_URL}/queue-entries/${visit.queue.entryId}/triage`, { headers: as(), data: { priority: "routine" } });
        else if (visit.queue)
          left = await clerk.post(`${API_URL}/queue-entries/${visit.queue.entryId}/remove`, { headers: as(), data: { outcome: "cancelled" } });
        if (left)
          expect("taking the patient out of the queue", left.status(), 200);
        if (visit.status === "open") {
          const closed = await clerk.post(`${API_URL}/encounters/${visitId}/close`, { headers: as() });
          expect("closing the visit", closed.status(), 200);
        }
      }
      await finance.dispose();
    }, { always: true });

    await clerk.dispose();
    await nurse.dispose();
    await context.close();
  },
};

const labFlow: Flow = {
  name: "lab",
  about: "the lab collects a made-up patient's blood and gives it a lab number, releases one test alone through a lost answer while the other stays in the lab, stops a critical haemoglobin until who was told is recorded, prints the result slip, saves a second patient's results for a second person, and the lab supervisor verifies both patients' results",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    // The lab's computer is 40 minutes slow: what is recorded goes by the API's time.
    await context.addInitScript((slow: number) => {
      const Real = Date;
      window.Date = new Proxy(Real, {
        construct: (target, given) => Reflect.construct(target, given.length > 0 ? given : [Real.now() - slow]),
        get: (target, key) => (key === "now" ? () => Real.now() - slow : Reflect.get(target, key)),
      });
    }, 40 * 60_000);
    const page = await context.newPage();
    // The front desk, triage and the doctor, at other computers: they send made-up patients to the lab with tests.
    const clerk = await request.newContext();
    const nurse = await request.newContext();
    const doctor = await request.newContext();
    const familyName = `Flows${RUN}`;
    const first = `Wanjiru ${familyName}`;
    const second = `Jelani ${familyName}`;
    const third = `Zuberi ${familyName}`;
    const fourth = `Nuru ${familyName}`;
    const fifth = `Sefu ${familyName}`;
    const clinic = "General OPD";
    let facilityId = "";
    const visits: string[] = [];
    const as = () => ({ "x-facility-id": facilityId, "origin": APP_URL });
    // What the clinicians see of a visit's results: read by the lab's own session, once its member is signed in.
    let labIn = false;
    // The doctor orders the tests, so has any that are left to cancel.
    let doctorIn = false;
    const resultsOf = async (visitId: string) => (await context.request.get(`${API_URL}/encounters/${visitId}/lab-results`, { headers: as() })).json() as Promise<{
      results: { name: string; status: string; releaseReason: string | null; releasedAt: string | null; told: { name: string; how: string; at: string } | null; values: { code: string; flag: string | null }[] }[];
      reports: { orderId: string; documentId: string }[];
    }>;
    // The second patient's malaria test, cancelled while the lab has it open to collect.
    let toCancel = "";
    const releaseKeys: string[] = [];
    const enterKeys: string[] = [];
    // The worklist is read every half minute: what its next read shows, however long that takes to come.
    const nextRead = { timeout: 45_000 };
    /** Whether words end in a time within a minute of now: the API's, which the lab's slow computer is 40 minutes from. */
    const aboutNow = (words: string) => [-60_000, 0, 60_000].map(off => new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Nairobi", hour: "2-digit", minute: "2-digit" }).format(Date.now() + off)).some(time => new RegExp(`at ${time}(?:\\.|$)`, "im").test(words));
    // What the page reads to print a slip: the order's report, never the visit's results.
    const slipReads: string[] = [];
    page.on("request", (sent) => {
      const path = new URL(sent.url()).pathname;
      if (sent.method() === "GET" && /^\/orders\/[\w-]+\/lab-report$|^\/encounters\/[\w-]+\/lab-results$/.test(path))
        slipReads.push(path.startsWith("/orders/") ? "the order's report" : "the visit's results");
      if (sent.method() !== "POST")
        return;
      if (/^\/lab-results\/[\w-]+\/release$/.test(path))
        releaseKeys.push(sent.headers()["idempotency-key"] ?? "");
      if (/^\/specimens\/[\w-]+\/results$/.test(path))
        enterKeys.push(sent.headers()["idempotency-key"] ?? "");
    });
    const work = page.getByRole("region", { name: "The lab's work" });
    const collectButton = page.getByRole("button", { name: "Collect the blood and give it a lab number" });

    await step("the front desk starts the made-up patients' visits, triage sends them to the clinic, and the doctor orders their tests", async () => {
      await apiSignIn(clerk, seeded("frontdesk"), SEED_PASSWORD);
      const { facilities } = await (await clerk.get(`${API_URL}/me/facilities`)).json() as { facilities: { id: string; name: string }[] };
      facilityId = facilities.find(facility => facility.name === "Sample Hospital")?.id ?? "";
      for (const givenName of ["Wanjiru", "Jelani", "Zuberi", "Nuru", "Sefu"]) {
        const registered = await clerk.post(`${API_URL}/patients`, { headers: as(), data: { givenName, familyName, sex: "female", dateOfBirth: "1990-04-12", noPhoneReason: "no_phone", noIdReason: "not_carried" } });
        expect("registering the patient", registered.status(), 201);
        const opened = await clerk.post(`${API_URL}/encounters`, { headers: as(), data: { patientId: (await registered.json() as { id: string }).id, kind: "opd" } });
        expect("opening the visit", opened.status(), 201);
        visits.push((await opened.json() as { id: string }).id);
      }
      await apiSignIn(nurse, seeded("triage"), SEED_PASSWORD);
      const { servicePoints } = await (await nurse.get(`${API_URL}/service-points`, { headers: as() })).json() as { servicePoints: { id: string; name: string; kind: string }[] };
      const triagePoint = servicePoints.find(point => point.kind === "triage")?.id ?? "";
      const clinicId = servicePoints.find(point => point.name === clinic)?.id ?? "";
      const queued = async (who: APIRequestContext, pointId: string, visitId: string) => {
        const { entries } = await (await who.get(`${API_URL}/service-points/${pointId}/queue`, { headers: as() })).json() as { entries: { entryId: string; encounterId: string }[] };
        return entries.find(entry => entry.encounterId === visitId)?.entryId ?? "";
      };
      for (const visitId of visits) {
        const entryId = await queued(nurse, triagePoint, visitId);
        expect("calling the patient in at triage", (await nurse.post(`${API_URL}/queue-entries/${entryId}/serve`, { headers: as() })).status(), 200);
        const triaged = await nurse.post(`${API_URL}/queue-entries/${entryId}/triage`, { headers: as(), data: { complaint: "Flows: fever for two days", allergies: [{ noKnownAllergies: true }], priority: "routine", nextServicePointId: clinicId } });
        expect("the triage", triaged.status(), 200);
      }
      await apiSignIn(doctor, seeded("doctor"), SEED_PASSWORD);
      doctorIn = true;
      const { tests } = await (await doctor.get(`${API_URL}/lab-tests`, { headers: as() })).json() as { tests: { id: string; name: string }[] };
      const testId = (name: string) => tests.find(test => test.name === name)?.id ?? "";
      for (const [index, visitId] of visits.entries()) {
        const entryId = await queued(doctor, clinicId, visitId);
        expect("calling the patient in at the clinic", (await doctor.post(`${API_URL}/queue-entries/${entryId}/serve`, { headers: as() })).status(), 200);
        const items = [{ labTestId: testId("Malaria rapid test") }, ...(index !== 2 ? [{ labTestId: testId("Full blood count") }] : [])];
        const ordered = await doctor.post(`${API_URL}/encounters/${visitId}/orders`, { headers: as(), data: { urgency: index === 0 ? "urgent" : "routine", items } });
        expect("ordering the tests", ordered.status(), 201);
        if (index === 1)
          toCancel = (await ordered.json() as { items: { id: string; name: string }[] }).items.find(item => item.name === "Malaria rapid test")?.id ?? "";
        expect("sending the patient to the lab", (await doctor.post(`${API_URL}/queue-entries/${entryId}/finish`, { headers: as(), data: {} })).status(), 200);
      }
    });

    await step("the lab lands on the lab's desk, named in the header, with nobody chosen", async () => {
      await authRoom(1);
      await signInAs(page, seeded("lab"), SEED_PASSWORD);
      labIn = true;
      await page.waitForURL("**/lab");
      await page.locator("header").getByText("Laboratory", { exact: true }).waitFor();
      await heading(page).filter({ hasText: "Nobody chosen" }).waitFor();
    });

    await step("the patients the doctor sent are to collect, the urgent one marked so by word, both not paid yet", async () => {
      const row = work.getByRole("listitem").filter({ hasText: first });
      await row.getByText("Urgent", { exact: true }).waitFor();
      await row.getByText("Not paid yet", { exact: true }).waitFor();
      await row.getByText("blood · Full blood count, Malaria rapid test").waitFor();
    });

    await step("Collect opens the patient with the tests and who asked; collecting gives the lab number, large, to write on the tube", async () => {
      await page.getByRole("button", { name: `Collect from ${first}` }).click();
      await heading(page).filter({ hasText: first }).waitFor();
      expect("the keyboard, at who was opened", await focused(heading(page)), true);
      await page.getByText("Blood for Full blood count, Malaria rapid test").waitFor();
      await page.getByText("Asked for by Daniel Kamau").waitFor();
      await page.getByText(`Carry on: the cashier collects before ${first} leaves.`).waitFor();
      await collectButton.click();
      const collected = page.getByRole("status").filter({ hasText: /^Collected: L-\d{8}-\d{3}\. Write it on the tube\.$/ });
      await collected.waitFor();
      expect("the keyboard, at who was collected from", await focused(heading(page)), true);
      const number = (await collected.innerText()).match(/L-\d{8}-\d{3}/)?.[0] ?? "";
      await page.getByText(number, { exact: true }).first().waitFor();
      await page.getByText("Lab number, to write on the tube").waitFor();
      await page.getByText(/^Blood, collected by you at \d\d:\d\d\. Asked for by Daniel Kamau\.$/).waitFor();
      await work.getByRole("listitem").filter({ hasText: first }).filter({ hasText: number }).waitFor();
    });

    await step("each number shows its unit and the usual range for the patient; a press with nothing typed, no reason or a value not a number asks for it at its field, and sends nothing", async () => {
      await page.getByText("g/dL · usual 12 to 16").waitFor();
      await page.getByRole("button", { name: "Release both results to the doctor" }).click();
      await page.getByRole("alert").filter({ hasText: "Type a result first. A test left blank stays in the lab." }).waitFor();
      await page.getByRole("button", { name: "Positive", exact: true }).click();
      await page.getByText("Full blood count: stays in the lab until its result is in.").waitFor();
      await page.getByRole("button", { name: "Release the result to the doctor" }).click();
      await page.getByText("Say why you release them yourself, or save them for a second person to check.").waitFor();
      await page.getByLabel("Haemoglobin").fill("10");
      await page.getByLabel("White cells").fill("abc");
      await page.getByRole("button", { name: "Release both results to the doctor" }).click();
      await page.getByText("Type a number.", { exact: true }).waitFor();
      await page.getByText("Type the platelets.", { exact: true }).waitFor();
      expect("the field taken to", await focused(page.getByLabel("White cells")), true);
      // As the cashier's desk writes a thousand: never taken for 1. Typed key by key after spaces, which a length limit
      // would count, cutting it short to another number.
      await page.getByLabel("White cells").press("ControlOrMeta+a");
      await page.getByLabel("White cells").pressSequentially(`${" ".repeat(16)}1,000`);
      expect("the white cells, in full", await page.getByLabel("White cells").inputValue(), `${" ".repeat(16)}1,000`);
      await page.getByRole("button", { name: "Release both results to the doctor" }).click();
      await page.getByText("Type it without a comma, and with a point for decimals, such as 10.9.", { exact: true }).waitFor();
      await page.getByLabel("Haemoglobin").fill("");
      await page.getByLabel("White cells").fill("");
      expect("results sent", [enterKeys.length, releaseKeys.length], [0, 0]);
    });

    await step("the malaria test is entered and released alone, each through a lost answer under one key, though the worklist shows it entered meanwhile; the blood count stays in the lab", async () => {
      await page.getByRole("button", { name: "Alone on duty" }).click();
      // Entered, then released, but the first answer to each never reaches the page.
      const lost = new Set<string>();
      const enterCall = (url: URL) => /^\/specimens\/[\w-]+\/results$/.test(url.pathname);
      const releaseCall = (url: URL) => /^\/lab-results\/[\w-]+\/release$/.test(url.pathname);
      const loseFirst = (kind: string) => async (route: Route) => {
        if (route.request().method() !== "POST" || lost.has(kind))
          return route.continue();
        lost.add(kind);
        const answered = await route.fetch();
        if (!answered.ok())
          return route.fulfill({ response: answered });
        await route.abort("connectionreset");
      };
      await page.route(enterCall, loseFirst("enter"));
      await page.route(releaseCall, loseFirst("release"));
      await page.getByRole("button", { name: "Release the result to the doctor" }).click();
      await page.getByRole("alert").filter({ hasText: "No answer: the connection dropped" }).waitFor();
      // The worklist, read again meanwhile, has the malaria test entered: Try again still sends the entry it waits for.
      await page.getByRole("button", { name: `Release the results for ${first}` }).waitFor(nextRead);
      // What was sent stays as sent, and only Try again goes on.
      const positive = page.getByRole("button", { name: "Positive", exact: true });
      expect("the answer sent, held as sent", [await positive.getAttribute("aria-pressed"), await positive.isDisabled()], ["true", true]);
      expect("Save, while only Try again goes on", await page.getByRole("button", { name: "Save for a second person to check" }).isDisabled(), true);
      await page.getByRole("button", { name: "Try again: release the results" }).click();
      for (let tries = 0; releaseKeys.length < 1 && tries < 100; tries++)
        await page.waitForTimeout(100);
      await page.getByRole("button", { name: "Try again: release the results" }).click();
      await page.getByRole("status").filter({ hasText: "Released to the doctor: Malaria rapid test." }).filter({ hasText: "not verified yet: Alone on duty." }).waitFor();
      await page.unroute(enterCall);
      await page.unroute(releaseCall);
      expect("one key each, sent twice", [enterKeys.length, enterKeys[0] !== "" && enterKeys[0] === enterKeys[1], releaseKeys.length, releaseKeys[0] !== "" && releaseKeys[0] === releaseKeys[1]], [2, true, 2, true]);
      const { results, reports } = await resultsOf(visits[0]!);
      expect("what reaches the doctor", results.map(result => [result.name, result.status, result.releaseReason]), [["Malaria rapid test", "released", "Alone on duty"]]);
      expect("the result slip, before the blood count is back", reports.length, 0);
      await page.getByLabel("Haemoglobin").waitFor();
    });

    await step("a critical haemoglobin is saved and stops the release until who was told, how and when is recorded; the reason is asked again", async () => {
      // The row of the work that is open has no button, so the lists are asked about rows.
      const inLab = work.getByRole("list", { name: /^In the lab/ }).getByRole("listitem").filter({ hasText: first });
      await inLab.waitFor();
      await page.getByLabel("Haemoglobin").fill("6,1");
      await page.getByLabel("White cells").fill("5.2");
      await page.getByLabel("Platelets").fill("210");
      await page.getByRole("button", { name: "Release the result to the doctor" }).click();
      await page.getByText("Say why you release them yourself, or save them for a second person to check.").waitFor();
      await page.getByRole("button", { name: "Alone on duty" }).click();
      await page.getByRole("button", { name: "Release the result to the doctor" }).click();
      await page.getByText("A critical value", { exact: true }).waitFor();
      // The critical value is shown where who was told is asked, for the call.
      await page.getByText("A critical value", { exact: true }).locator("xpath=ancestor::*[@data-slot='alert'][1]").getByText("Critical: low", { exact: true }).waitFor();
      const record = page.getByRole("button", { name: "Record who was told and release" });
      await record.waitFor();
      // The screen asked, from the API's flag: no release was sent to be refused.
      expect("releases sent before who was told", releaseKeys.length, 2);
      // The list has dropped the specimen, and the malaria test was released from here: but this desk has not finished with it.
      await inLab.waitFor({ state: "detached" });
      expect("the slip, with a critical value still to release", await page.getByRole("button", { name: "Print the result slip" }).count(), 0);
      await record.click();
      for (const problem of ["Say who you told.", "Say how you told them.", "Say when you told them."])
        await page.getByText(problem, { exact: true }).waitFor();
      // Each is read out with the controls it is about, and the first takes the keyboard.
      const controls = [page.getByLabel("Who", { exact: true }), page.getByRole("button", { name: "In person" }), page.getByRole("button", { name: "By phone" }), page.getByRole("button", { name: "Just now" }), page.getByLabel("or at")];
      expect("read out with each control", await Promise.all(controls.map(readOut)), ["Say who you told.", "Say how you told them.", "Say how you told them.", "Say when you told them.", "Say when you told them."]);
      expect("the time, marked as to put right", await controls[4]!.getAttribute("aria-invalid"), "true");
      const taken = (control: Locator) => control.and(page.locator(":focus")).waitFor();
      await taken(controls[0]!);
      await controls[0]!.fill("Dr Daniel Kamau");
      await record.click();
      await taken(controls[1]!);
      await controls[1]!.click();
      await record.click();
      // The time before Just now, though it comes after it: a key pressed again must not choose for the person.
      await taken(controls[4]!);
      expect("released before who was told", (await resultsOf(visits[0]!)).results.length, 1);
      await page.getByLabel("Who", { exact: true }).fill("Dr Daniel Kamau");
      await page.getByRole("button", { name: "By phone" }).click();
      await page.getByRole("button", { name: "Just now" }).click();
      const calledAt = Date.now();
      expect("the moment shown, by the API's time", aboutNow(await page.getByRole("button", { name: /^Just now, at / }).innerText()), true);
      // The release is held back until the lab has turned to the next patient.
      const releaseCall = (url: URL) => /^\/lab-results\/[\w-]+\/release$/.test(url.pathname);
      let goOn = () => {};
      const turned = new Promise<void>((resolve) => {
        goOn = resolve;
      });
      await page.route(releaseCall, async (route) => {
        await turned;
        await route.continue();
      });
      try {
        await record.click();
        await page.getByRole("button", { name: `Collect from ${second}` }).click();
        await heading(page).filter({ hasText: second }).waitFor();
        // Long enough to tell the moment it was pressed from the moment it arrives.
        await page.waitForTimeout(4_000);
      }
      finally {
        goOn();
      }
      // Released meanwhile and gone from the lab's list, it is opened again from the work finished here.
      await work.getByRole("listitem").filter({ hasText: first }).filter({ hasText: /Full blood count · released at \d\d:\d\d/ }).waitFor();
      await page.unroute(releaseCall);
      await page.getByRole("button", { name: `Open the finished work for ${first}` }).click();
      await heading(page).filter({ hasText: first }).waitFor();
      await page.getByRole("status").filter({ hasText: "Released to the doctor: Full blood count." }).waitFor();
      const count = (await resultsOf(visits[0]!)).results.find(result => result.name === "Full blood count");
      const [toldAt, releasedAt] = [Date.parse(count?.told?.at ?? ""), Date.parse(count?.releasedAt ?? "")];
      if (!(Math.abs(toldAt - calledAt) < 2_000 && releasedAt - toldAt > 2_500))
        throw new Error(`the call is recorded ${(toldAt - calledAt) / 1_000} s from when Just now was pressed, and the release ${(releasedAt - toldAt) / 1_000} s after it`);
      expect("who was told, and the flag", [count?.told?.name, count?.told?.how, count?.values.find(value => value.code === "HB")?.flag], ["Dr Daniel Kamau", "phone", "critical_low"]);
    });

    await step("with every test back, the result slip prints for the patient to carry back, from the work finished here", async () => {
      await page.getByText(`Give it to ${first} to carry back.`).waitFor();
      const [slip] = await Promise.all([context.waitForEvent("page"), page.getByRole("button", { name: "Print the result slip" }).click()]);
      await slip.waitForURL(/^blob:/);
      await slip.close();
      expect("the result slip", (await resultsOf(visits[0]!)).reports.length, 1);
    });

    await step("refused while the lab is with another patient, the list says it was not done, and why when it is opened, once; refused with the lab looking, only the panel says why, once", async () => {
      await page.getByRole("button", { name: `Collect from ${second}` }).click();
      await heading(page).filter({ hasText: second }).waitFor();
      const collectCall = (url: URL) => /^\/orders\/[\w-]+\/specimens$/.test(url.pathname);
      let go = () => {};
      const released = new Promise<void>((resolve) => {
        go = resolve;
      });
      const refusal = { message: "Each test must be a lab test on this order, of this specimen type, not yet collected or cancelled", code: "not_collectable" };
      await page.route(collectCall, async (route) => {
        if (route.request().method() !== "POST")
          return route.continue();
        await released;
        await route.fulfill({ status: 409, headers: { "access-control-allow-origin": APP_URL, "access-control-allow-credentials": "true" }, json: refusal });
      });
      await collectButton.click();
      await page.getByRole("button", { name: `Open the finished work for ${first}` }).click();
      await heading(page).filter({ hasText: first }).waitFor();
      const answered = page.waitForResponse(response => response.request().method() === "POST" && collectCall(new URL(response.url())));
      go();
      await answered;
      // Nothing was collected, and nobody saw it: the list says so until it is opened.
      await work.getByRole("heading", { name: "Not done 1" }).waitFor();
      await page.unroute(collectCall);
      // Another patient's collection, refused with the lab looking, changes what the list keeps within reach: why the first was not done is still kept.
      await page.getByRole("button", { name: `Collect from ${third}` }).click();
      await heading(page).filter({ hasText: third }).waitFor();
      await page.route(collectCall, route => (route.request().method() === "POST"
        ? route.fulfill({ status: 409, headers: { "access-control-allow-origin": APP_URL, "access-control-allow-credentials": "true" }, json: refusal })
        : route.continue()));
      await collectButton.click();
      await page.getByRole("alert").filter({ hasText: `Not collected from ${third}` }).waitFor();
      await page.unroute(collectCall);
      expect("what was not done, in the list", await work.getByRole("heading", { name: "Not done 1" }).count(), 1);
      await page.getByRole("button", { name: `Open what was not done for ${second}` }).click();
      await heading(page).filter({ hasText: second }).waitFor();
      expect("the keyboard, at who was opened", await focused(heading(page)), true);
      const said = page.getByRole("alert").filter({ hasText: `Not collected from ${second}` }).filter({ hasText: refusal.message });
      await said.waitFor();
      await work.getByRole("heading", { name: /^Not done/ }).waitFor({ state: "detached" });
      // Seen, it is not said again when the lab leaves and comes back.
      const leaveAndComeBack = async () => {
        await page.getByRole("button", { name: `Open the finished work for ${first}` }).click();
        await heading(page).filter({ hasText: first }).waitFor();
        await page.getByRole("button", { name: `Collect from ${second}` }).click();
        await page.getByText("Blood for Full blood count, Malaria rapid test").waitFor();
      };
      await leaveAndComeBack();
      expect("what was seen, said again", await said.count(), 0);
      // Refused with the lab looking: the panel says why, and the list does not.
      await page.route(collectCall, route => (route.request().method() === "POST"
        ? route.fulfill({ status: 409, headers: { "access-control-allow-origin": APP_URL, "access-control-allow-credentials": "true" }, json: refusal })
        : route.continue()));
      await collectButton.click();
      await said.waitFor();
      await page.unroute(collectCall);
      expect("what was seen, in the list", await work.getByRole("heading", { name: /^Not done/ }).count(), 0);
      await leaveAndComeBack();
      expect("what was seen with the lab looking, said again", await said.count(), 0);
      await page.getByRole("button", { name: `Open the finished work for ${first}` }).click();
      await heading(page).filter({ hasText: first }).waitFor();
    });

    await step("a collection with no answer keeps the tests it was sent with, though one shown at first was cancelled and the worklist has dropped the rest, and is come back to from another patient", async () => {
      await page.getByRole("button", { name: `Collect from ${second}` }).click();
      await page.getByText("Blood for Full blood count, Malaria rapid test").waitFor();
      const cancelled = await context.request.post(`${API_URL}/order-items/${toCancel}/cancel`, { headers: as(), data: { reason: "Ordered by pnpm flows" } });
      expect("cancelling the malaria test", cancelled.status(), 200);
      const sent = page.getByText("Blood for Full blood count", { exact: true });
      await sent.waitFor(nextRead);
      const toCollect = work.getByRole("list", { name: /^To collect/ }).getByRole("listitem").filter({ hasText: second });
      await toCollect.waitFor();
      const collectCall = (url: URL) => /^\/orders\/[\w-]+\/specimens$/.test(url.pathname);
      let answerLost = false;
      await page.route(collectCall, async (route) => {
        if (route.request().method() !== "POST" || answerLost)
          return route.continue();
        answerLost = true;
        const answered = await route.fetch();
        if (!answered.ok())
          return route.fulfill({ response: answered });
        await route.abort("connectionreset");
      });
      await collectButton.click();
      await page.getByRole("alert").filter({ hasText: "No answer: the connection dropped" }).waitFor();
      await work.getByRole("listitem").filter({ hasText: second }).filter({ hasText: /^.*L-\d{8}-\d{3} · blood · Full blood count/ }).waitFor(nextRead);
      expect("still to collect", await toCollect.count(), 0);
      expect("the tests shown, as sent", await sent.count(), 1);
      await page.getByRole("button", { name: `Open the finished work for ${first}` }).click();
      await heading(page).filter({ hasText: first }).waitFor();
      await page.getByRole("button", { name: `Open the work with no answer yet for ${second}` }).click();
      await heading(page).filter({ hasText: second }).waitFor();
      expect("the tests shown, come back to", await sent.count(), 1);
      expect("the keyboard, at Try again", await focused(page.getByRole("button", { name: "Try again: collect" })), true);
      await page.getByRole("button", { name: "Try again: collect" }).click();
      await page.getByRole("status").filter({ hasText: /^Collected: L-/ }).waitFor();
      await page.unroute(collectCall);
    });

    await step("a second patient's only test is saved for a second person through a lost answer: gone from the lab's list, it is come back to from another patient, tried again under one key, and listed to verify as saved by you", async () => {
      await page.getByLabel("Haemoglobin").fill("13.4");
      await page.getByLabel("White cells").fill("6.1");
      await page.getByLabel("Platelets").fill("250");
      const enteredBefore = enterKeys.length;
      const enterCall = (url: URL) => /^\/specimens\/[\w-]+\/results$/.test(url.pathname);
      let answerLost = false;
      await page.route(enterCall, async (route) => {
        if (route.request().method() !== "POST" || answerLost)
          return route.continue();
        answerLost = true;
        // Entered, but the answer never reaches the page.
        const answered = await route.fetch();
        if (!answered.ok())
          return route.fulfill({ response: answered });
        await route.abort("connectionreset");
      });
      await page.getByRole("button", { name: "Save for a second person to check" }).click();
      await page.getByRole("alert").filter({ hasText: "No answer: the connection dropped" }).waitFor();
      // Every test on the specimen has its result now, so the lab's list drops it: Try again stays, here and after another patient.
      const reach = page.getByRole("button", { name: `Open the work with no answer yet for ${second}` });
      const tryAgain = page.getByRole("button", { name: "Try again: save the results" });
      await work.getByRole("heading", { name: "No answer yet 1" }).waitFor();
      await tryAgain.waitFor();
      await page.getByRole("button", { name: `Open the finished work for ${first}` }).click();
      await heading(page).filter({ hasText: first }).waitFor();
      await reach.click();
      await heading(page).filter({ hasText: second }).waitFor();
      expect("the number sent, held as sent", [await page.getByLabel("Haemoglobin").inputValue(), await page.getByLabel("Haemoglobin").isDisabled()], ["13.4", true]);
      await tryAgain.click();
      await page.getByRole("status").filter({ hasText: "Saved for a second person to check: Full blood count." }).waitFor();
      await page.unroute(enterCall);
      expect("one key, sent twice", [enterKeys.length - enteredBefore, enterKeys.at(-1) !== "" && enterKeys.at(-1) === enterKeys.at(-2)], [2, true]);
      expect("work with no answer yet", await work.getByRole("heading", { name: /^No answer yet/ }).count(), 0);
      await work.getByRole("listitem").filter({ hasText: second }).filter({ hasText: "saved by you, for a second person" }).waitFor();
      await page.getByRole("button", { name: `Release the results for ${second}` }).waitFor();
      expect("what reaches the doctor", (await resultsOf(visits[1]!)).results, []);
    });

    await step("with one test released and the other saved for a second person, or left for another desk, the slip is still there to ask for, and says when there is none yet", async () => {
      const collect = async (name: string) => {
        await page.getByRole("button", { name: `Collect from ${name}` }).click();
        await heading(page).filter({ hasText: name }).waitFor();
        await collectButton.click();
        await page.getByRole("status").filter({ hasText: /^Collected: L-/ }).waitFor();
      };
      const releaseMalaria = async () => {
        await page.getByRole("button", { name: "Negative", exact: true }).click();
        await page.getByRole("button", { name: "Alone on duty" }).click();
        await page.getByRole("button", { name: "Release the result to the doctor" }).click();
        await page.getByRole("status").filter({ hasText: "Released to the doctor: Malaria rapid test." }).waitFor();
      };
      const print = page.getByRole("button", { name: "Print the result slip" });
      await collect(fifth);
      await releaseMalaria();
      await page.getByLabel("Haemoglobin").waitFor();
      expect("the slip, with a test still to result here", await print.count(), 0);
      // Two results released in one press, the second refused: the press says the first went out, and the rest is saved.
      await collect(fourth);
      await page.getByLabel("Haemoglobin").fill("13.1");
      await page.getByLabel("White cells").fill("6.4");
      await page.getByLabel("Platelets").fill("240");
      await page.getByRole("button", { name: "Negative", exact: true }).click();
      await page.getByRole("button", { name: "Alone on duty" }).click();
      const releaseCall = (url: URL) => /^\/lab-results\/[\w-]+\/release$/.test(url.pathname);
      let releases = 0;
      await page.route(releaseCall, async (route) => {
        if (route.request().method() === "POST" && ++releases === 2)
          return route.fulfill({ status: 500, headers: { "access-control-allow-origin": APP_URL, "access-control-allow-credentials": "true" }, json: { message: "Made up by pnpm flows", requestId: "flows-500" } });
        return route.continue();
      });
      await page.getByRole("button", { name: "Release both results to the doctor" }).click();
      // The reference to give to support ends its line: what follows is a line of its own.
      const alert = page.getByRole("alert").filter({ hasText: "Malaria rapid test was not released" });
      await alert.getByText(/flows-500$/).waitFor();
      await alert.getByText("One result is saved, not released yet.", { exact: true }).waitFor();
      await page.getByRole("status").filter({ hasText: "Released to the doctor: Full blood count." }).filter({ hasText: "not verified yet: Alone on duty." }).waitFor();
      await page.unroute(releaseCall);
      await page.getByRole("button", { name: "Save for a second person to check" }).click();
      const saved = page.getByRole("status").filter({ hasText: "Saved for a second person to check: Malaria rapid test." });
      await saved.waitFor();
      expect("when it was saved, by the API's time", aboutNow(await saved.innerText()), true);
      await page.getByText(`The result slip prints once the rest of the tests asked for ${fourth} are back.`).waitFor();
      const opened: string[] = [];
      const listen = (sent: PageRequest) => void opened.push(new URL(sent.url()).pathname);
      page.on("request", listen);
      const [tab] = await Promise.all([context.waitForEvent("page"), print.click()]);
      const none = page.getByRole("status").filter({ hasText: /^No result slip found at \d\d:\d\d\.$/ });
      await none.waitFor();
      expect("when nothing was found, by the API's time", aboutNow(await none.innerText()), true);
      page.off("request", listen);
      expect("documents opened", opened.filter(path => path.startsWith("/documents/")), []);
      if (!tab.isClosed())
        await tab.waitForEvent("close");
      // Another desk results the fifth patient's last test, and releases it.
      const { inLab } = await (await context.request.get(`${API_URL}/lab/worklist`, { headers: as() })).json() as { inLab: { id: string; encounterId: string; tests: { orderItemId: string; result: unknown; analytes: { id: string; required: boolean; range: { low: number } | null }[] }[] }[] };
      const specimen = inLab.find(one => one.encounterId === visits[4]);
      const left = specimen?.tests.find(test => !test.result);
      const entered = await context.request.post(`${API_URL}/specimens/${specimen?.id}/results`, { headers: as(), data: { orderItemId: left?.orderItemId, values: left?.analytes.filter(analyte => analyte.required).map(analyte => ({ analyteId: analyte.id, value: analyte.range?.low ?? 1 })) } });
      expect("another desk's result", entered.status(), 201);
      const released = await context.request.post(`${API_URL}/lab-results/${(await entered.json() as { id: string }).id}/release`, { headers: as(), data: { reason: "Alone on duty" } });
      expect("another desk's release", released.status(), 200);
    });

    await step("a release refused while the lab is back on the same patient's results, whose last press was refused nothing, is listed as not done, and says why when opened, once", async () => {
      // The fourth patient's malaria result, saved for a second person, is released from the list; the answer is held until the lab is back on their results.
      await page.getByRole("button", { name: `Release the results for ${fourth}` }).click();
      await heading(page).filter({ hasText: fourth }).waitFor();
      await page.getByRole("button", { name: "Alone on duty" }).click();
      const releaseCall = (url: URL) => /^\/lab-results\/[\w-]+\/release$/.test(url.pathname);
      let go = () => {};
      const held = new Promise<void>((resolve) => {
        go = resolve;
      });
      const refusal = { message: "Made up by pnpm flows: this result cannot be released now", code: "flows_refused" };
      await page.route(releaseCall, async (route) => {
        if (route.request().method() !== "POST")
          return route.continue();
        await held;
        await route.fulfill({ status: 409, headers: { "access-control-allow-origin": APP_URL, "access-control-allow-credentials": "true" }, json: refusal });
      });
      try {
        await page.getByRole("button", { name: "Release the result to the doctor" }).click();
        await page.getByRole("button", { name: `Open the finished work for ${fourth}` }).click();
        await page.getByRole("status").filter({ hasText: "Saved for a second person to check: Malaria rapid test." }).waitFor();
        const answered = page.waitForResponse(response => response.request().method() === "POST" && releaseCall(new URL(response.url())));
        go();
        await answered;
      }
      finally {
        go();
      }
      await page.unroute(releaseCall);
      // The results share the release, but say nothing of it: the list keeps it as not done, and the release says why.
      const said = page.getByRole("alert").filter({ hasText: refusal.message });
      await work.getByRole("heading", { name: "Not done 1" }).waitFor();
      expect("said with the results", await said.count(), 0);
      await page.getByRole("button", { name: `Open what was not done for ${fourth}` }).click();
      await heading(page).filter({ hasText: fourth }).waitFor();
      await said.filter({ hasText: "Malaria rapid test was not released" }).waitFor();
      await work.getByRole("heading", { name: /^Not done/ }).waitFor({ state: "detached" });
      // Said, it is not said again when the lab leaves and comes back.
      await page.getByRole("button", { name: `Open the finished work for ${first}` }).click();
      await heading(page).filter({ hasText: first }).waitFor();
      await page.getByRole("button", { name: `Release the results for ${fourth}` }).click();
      await page.getByRole("button", { name: "Release the result to the doctor" }).waitFor();
      expect("what was said, said again", await said.count(), 0);
    });

    let slipBefore: string | undefined;
    await step("the lab supervisor verifies the results another saved, which then reach the doctor, and those released alone earlier, with no second question about the critical value", async () => {
      // The technician releases a third patient's only test, and leaves that panel open, as it was, meanwhile.
      await page.getByRole("button", { name: `Collect from ${third}` }).click();
      await heading(page).filter({ hasText: third }).waitFor();
      await collectButton.click();
      await page.getByRole("status").filter({ hasText: /^Collected: L-/ }).waitFor();
      await page.getByRole("button", { name: "Negative", exact: true }).click();
      await page.getByRole("button", { name: "Alone on duty" }).click();
      await page.getByRole("button", { name: "Release the result to the doctor" }).click();
      await page.getByRole("button", { name: "Print the result slip" }).waitFor();
      slipBefore = (await resultsOf(visits[2]!)).reports[0]?.documentId;
      const { context: second2 } = await freshContext(browser);
      const supervisor = await second2.newPage();
      await authRoom(1);
      await signInAs(supervisor, seeded("labsupervisor"), SEED_PASSWORD);
      await supervisor.waitForURL("**/lab");
      const row = supervisor.getByRole("region", { name: "The lab's work" }).getByRole("listitem").filter({ hasText: second });
      await row.getByText(/entered by Peter Njoroge/).waitFor();
      await supervisor.getByRole("button", { name: `Check the results for ${second}` }).click();
      await heading(supervisor).filter({ hasText: second }).waitFor();
      await supervisor.getByText(/^Entered by Peter Njoroge at \d\d:\d\d\.$/).waitFor();
      await supervisor.getByRole("button", { name: "Verified, send to the doctor" }).click();
      await supervisor.getByRole("status").filter({ hasText: "Verified: Full blood count." }).waitFor();
      await supervisor.getByRole("button", { name: "Print the result slip" }).waitFor();
      expect("what reaches the doctor", (await resultsOf(visits[1]!)).results.map(result => [result.name, result.status]), [["Full blood count", "verified"]]);
      // Released alone earlier, with who was told of the critical value recorded then: verified with no more asked.
      await supervisor.getByRole("button", { name: `Check the results for ${first}` }).click();
      await heading(supervisor).filter({ hasText: first }).waitFor();
      await supervisor.getByText(/^Told Dr Daniel Kamau, by phone, at \d\d:\d\d\.$/).waitFor();
      expect("who was told, asked again", await supervisor.getByText("A critical value", { exact: true }).count(), 0);
      await supervisor.getByRole("button", { name: "Verified", exact: true }).click();
      await supervisor.getByRole("status").filter({ hasText: "Verified: Malaria rapid test, Full blood count." }).waitFor();
      await supervisor.getByRole("button", { name: `Check the results for ${third}` }).click();
      await heading(supervisor).filter({ hasText: third }).waitFor();
      await supervisor.getByRole("button", { name: "Verified", exact: true }).click();
      await supervisor.getByRole("status").filter({ hasText: "Verified: Malaria rapid test." }).waitFor();
      // One released, the other saved for a second person; and both released, the last at another desk.
      for (const [name, button] of [[fourth, "Verified, send to the doctor"], [fifth, "Verified"]] as const) {
        await supervisor.getByRole("button", { name: `Check the results for ${name}` }).click();
        await heading(supervisor).filter({ hasText: name }).waitFor();
        await supervisor.getByRole("button", { name: button, exact: true }).click();
        await supervisor.getByRole("status").filter({ hasText: /^Verified: .*Full blood count/ }).waitFor();
      }
      await second2.close();
      expect("what reaches the doctor", (await resultsOf(visits[0]!)).results.map(result => [result.name, result.status]).sort(), [["Full blood count", "verified"], ["Malaria rapid test", "verified"]]);
    });

    await step("the slip printed from the panel left open while the supervisor verified is the one issued since, not the one verifying made void", async () => {
      const current = (await resultsOf(visits[2]!)).reports[0]?.documentId;
      expect("the slip, issued again", [current !== undefined, current !== slipBefore], [true, true]);
      expect("the panel, left as it was", await heading(page).innerText(), third);
      const pdf = page.waitForRequest(sent => /^\/documents\/[\w-]+\/pdf$/.test(new URL(sent.url()).pathname));
      const [slip] = await Promise.all([context.waitForEvent("page"), page.getByRole("button", { name: "Print the result slip" }).click()]);
      expect("the slip printed", new URL((await pdf).url()).pathname, `/documents/${current}/pdf`);
      await slip.waitForURL(/^blob:/);
      await slip.close();
    });

    await step("work finished here before the order's last result prints the slip when it is opened again, whoever finished the order, and asks for nothing another desk has resulted", async () => {
      for (const [name, visit] of [[fourth, visits[3]!], [fifth, visits[4]!]] as const) {
        // The row names what went out from here, though what was done last was to save the rest.
        await work.getByRole("listitem").filter({ hasText: name }).filter({ hasText: name === fourth ? /Full blood count · released at \d\d:\d\d/ : /Malaria rapid test · released at \d\d:\d\d/ }).waitFor(nextRead);
        await page.getByRole("button", { name: `Open the finished work for ${name}` }).click();
        await heading(page).filter({ hasText: name }).waitFor();
        // Dropped from the list, so every test has its result: both were verified since, as its next read says.
        await page.getByText("Verified, and with the doctor", { exact: true }).nth(1).waitFor(nextRead);
        expect("a test's form, or a release", [await page.getByLabel("Haemoglobin").count(), await page.getByRole("region", { name: "The patient" }).getByRole("button", { name: /^Release/ }).count()], [0, 0]);
        const current = (await resultsOf(visit)).reports[0]?.documentId;
        const pdf = page.waitForRequest(sent => /^\/documents\/[\w-]+\/pdf$/.test(new URL(sent.url()).pathname));
        const [slip] = await Promise.all([context.waitForEvent("page"), page.getByRole("button", { name: "Print the result slip" }).click()]);
        expect("the slip printed", new URL((await pdf).url()).pathname, `/documents/${current}/pdf`);
        await slip.waitForURL(/^blob:/);
        await slip.close();
        await page.getByText(`Give it to ${name} to carry back.`).waitFor();
      }
    });

    await step("every slip was looked up by its order, and no visit's results were read to print one", async () => {
      expect("what was read", [slipReads.length > 3, [...new Set(slipReads)]], [true, ["the order's report"]]);
    });

    // What a failed step left, each part by those who can clear it, so one that cannot sign in stops no other.
    await step("no test is left to collect: the doctor who ordered it cancels it", async () => {
      for (const visitId of doctorIn ? visits : []) {
        const { orders } = await (await doctor.get(`${API_URL}/encounters/${visitId}/orders`, { headers: as() })).json() as { orders: { items: { id: string; status: string }[] }[] };
        for (const item of orders.flatMap(order => order.items).filter(item => item.status === "ordered")) {
          const cancelled = await doctor.post(`${API_URL}/order-items/${item.id}/cancel`, { headers: as(), data: { reason: "Ordered by pnpm flows" } });
          expect("cancelling a test", cancelled.status(), 200);
        }
      }
    }, { always: true });

    await step("no test is left half done at the lab: each is given a result, and the supervisor verifies them", async () => {
      interface LabRow { encounterId: string }
      const atLab = async (who: APIRequestContext) => (await who.get(`${API_URL}/lab/worklist`, { headers: as() })).json() as Promise<{
        inLab: (LabRow & { id: string; tests: { orderItemId: string; result: unknown; analytes: { id: string; required: boolean; choices: string[] | null; range: { low: number | null } | null }[] }[] })[];
        toVerify: (LabRow & { id: string; hasCritical: boolean; told: unknown })[];
      }>;
      const ours = (row: LabRow) => visits.includes(row.encounterId);
      const left = labIn ? await atLab(context.request) : { inLab: [], toVerify: [] };
      for (const specimen of left.inLab.filter(ours)) {
        for (const test of specimen.tests.filter(test => !test.result)) {
          const values = test.analytes.filter(analyte => analyte.required).map(analyte => ({ analyteId: analyte.id, value: analyte.choices?.[0] ?? analyte.range?.low ?? 1 }));
          expect("entering a result left out", (await context.request.post(`${API_URL}/specimens/${specimen.id}/results`, { headers: as(), data: { orderItemId: test.orderItemId, values } })).status(), 201);
        }
      }
      if (left.inLab.some(ours) || left.toVerify.some(ours)) {
        const supervisor = await request.newContext();
        await apiSignIn(supervisor, seeded("labsupervisor"), SEED_PASSWORD);
        for (const result of (await atLab(supervisor)).toVerify.filter(ours)) {
          const told = result.hasCritical && !result.told ? { told: { name: "Made up, by pnpm flows", how: "phone" } } : {};
          expect("verifying a result left out", (await supervisor.post(`${API_URL}/lab-results/${result.id}/verify`, { headers: as(), data: told })).status(), 200);
        }
        await supervisor.dispose();
      }
    }, { always: true });

    await step("no result is left unread: the doctor who asked for it marks it", async () => {
      for (const result of doctorIn ? (await unreadOf(doctor, as())).filter(one => visits.includes(one.encounterId)) : []) {
        const marked = await doctor.post(`${API_URL}/lab-results/${result.resultId}/reviewed`, { headers: as() });
        expect("marking a result read", marked.status(), 201);
      }
    }, { always: true });

    await step("the tests' charges and the fees are cancelled", async () => {
      const finance = await request.newContext();
      await apiSignIn(finance, seeded("finance"), SEED_PASSWORD);
      for (const visitId of visits) {
        const { charges } = await (await finance.get(`${API_URL}/encounters/${visitId}/charges`, { headers: { "x-facility-id": facilityId } })).json() as { charges: { id: string; cancelledAt: string | null }[] };
        for (const charge of charges.filter(standing => standing.cancelledAt === null)) {
          const cancelled = await finance.post(`${API_URL}/charges/${charge.id}/cancel`, { headers: as(), data: { reason: "Charged by pnpm flows" } });
          expect("cancelling a charge", cancelled.status(), 200);
        }
      }
      await finance.dispose();
    }, { always: true });

    await step("the patients back at the clinic are taken out of its queue, and the visits closed, so no list keeps a made-up patient", async () => {
      for (const visitId of visits) {
        const visit = await (await clerk.get(`${API_URL}/encounters/${visitId}`, { headers: { "x-facility-id": facilityId } })).json() as { status: string; queue: { entryId: string; status: string; servicePointName: string } | null };
        // With the doctor, or still with the nurse if a step failed at triage: triage then ends with no clinic named.
        let gone: APIResponse | null = null;
        if (visit.queue?.status === "serving" && visit.queue.servicePointName === clinic)
          gone = await doctor.post(`${API_URL}/queue-entries/${visit.queue.entryId}/finish`, { headers: as(), data: { comeBackWithResults: false } });
        else if (visit.queue?.status === "serving")
          gone = await nurse.post(`${API_URL}/queue-entries/${visit.queue.entryId}/triage`, { headers: as(), data: { priority: "routine" } });
        else if (visit.queue)
          gone = await clerk.post(`${API_URL}/queue-entries/${visit.queue.entryId}/remove`, { headers: as(), data: { outcome: "cancelled" } });
        if (gone)
          expect("taking the patient out of the queue", gone.status(), 200);
        if (visit.status === "open") {
          const closed = await clerk.post(`${API_URL}/encounters/${visitId}/close`, { headers: as() });
          expect("closing the visit", closed.status(), 200);
        }
      }
    }, { always: true });

    await clerk.dispose();
    await nurse.dispose();
    await doctor.dispose();
    await context.close();
  },
};

const rejectFlow: Flow = {
  name: "reject",
  about: "the lab rejects a made-up patient's blood through a lost answer and takes it again, its new number large; a second's waits under To take again until the lab comes back to it; a specimen another desk gave a result is refused rejection, and offers it no more",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    // The front desk, at another computer: made-up patients come with tests asked for themselves.
    const clerk = await request.newContext();
    const familyName = `Flows${RUN}`;
    const first = `Pendo ${familyName}`;
    const second = `Tatu ${familyName}`;
    let facilityId = "";
    const visits: string[] = [];
    const items: string[] = [];
    const as = () => ({ "x-facility-id": facilityId, "origin": APP_URL });
    let labIn = false;
    const rejectKeys: string[] = [];
    page.on("request", (sent) => {
      if (sent.method() === "POST" && /^\/specimens\/[\w-]+\/reject$/.test(new URL(sent.url()).pathname))
        rejectKeys.push(sent.headers()["idempotency-key"] ?? "");
    });
    const work = page.getByRole("region", { name: "The lab's work" });
    const collectButton = page.getByRole("button", { name: "Collect the blood and give it a lab number" });
    const nextRead = { timeout: 45_000 };
    interface Listed { id: string; encounterId: string; accessionNumber: string; status: string; rejectionReason: string | null; rejectionNote: string | null; recollectionOf: string | null; tests: { orderItemId: string; name: string; result: unknown; analytes: { id: string; required: boolean; choices: string[] | null; range: { low: number | null } | null }[] }[] }
    const worklist = async (who: APIRequestContext) => (await who.get(`${API_URL}/lab/worklist`, { headers: { "x-facility-id": facilityId } })).json() as Promise<{ toRecollect: Listed[]; inLab: Listed[]; toVerify: { id: string; encounterId: string; hasCritical: boolean; told: unknown }[] }>;
    // The number a collection gave, from what the panel says.
    const collected = async () => {
      const said = page.getByRole("status").filter({ hasText: /^Collected: L-\d{8}-\d{3}\. Write it on the tube\.$/ });
      await said.waitFor();
      return (await said.innerText()).match(/L-\d{8}-\d{3}/)?.[0] ?? "";
    };
    let firstNumber = "";
    let firstId = "";
    let againNumber = "";

    await step("the front desk registers two made-up patients, one with a phone number, and enters the tests they asked for themselves", async () => {
      await apiSignIn(clerk, seeded("frontdesk"), SEED_PASSWORD);
      const { facilities } = await (await clerk.get(`${API_URL}/me/facilities`)).json() as { facilities: { id: string; name: string }[] };
      facilityId = facilities.find(facility => facility.name === "Sample Hospital")?.id ?? "";
      const { tests } = await (await clerk.get(`${API_URL}/lab-tests`, { headers: { "x-facility-id": facilityId } })).json() as { tests: { id: string; name: string }[] };
      const testId = (name: string) => tests.find(test => test.name === name)?.id ?? "";
      for (const [givenName, reached, asked] of [["Pendo", { phone: "+254700100200" }, ["Full blood count", "Malaria rapid test"]], ["Tatu", { noPhoneReason: "no_phone" }, ["Malaria rapid test"]]] as const) {
        const registered = await clerk.post(`${API_URL}/patients`, { headers: as(), data: { givenName, familyName, sex: "female", dateOfBirth: "1993-08-21", noIdReason: "not_carried", ...reached } });
        expect("registering the patient", registered.status(), 201);
        const opened = await clerk.post(`${API_URL}/encounters`, { headers: as(), data: { patientId: (await registered.json() as { id: string }).id, kind: "opd", queueAt: null } });
        expect("opening the visit", opened.status(), 201);
        const visitId = (await opened.json() as { id: string }).id;
        visits.push(visitId);
        const entered = await clerk.post(`${API_URL}/encounters/${visitId}/walk-in-orders`, { headers: as(), data: { selfRequested: true, labTestIds: asked.map(testId) } });
        expect("entering the tests", entered.status(), 201);
        items.push(...(await entered.json() as { items: { id: string }[] }).items.map(item => item.id));
      }
    });

    await step("blood collected with nothing resulted yet offers to reject it, beside the results", async () => {
      await authRoom(1);
      await signInAs(page, seeded("lab"), SEED_PASSWORD);
      labIn = true;
      await page.waitForURL("**/lab");
      await page.getByRole("button", { name: `Collect from ${first}` }).click();
      await heading(page).filter({ hasText: first }).waitFor();
      await collectButton.click();
      firstNumber = await collected();
      await page.getByText("Clotted, not enough, or in the wrong container?").waitFor();
      await page.getByRole("button", { name: "Reject the specimen" }).click();
      await heading(page).filter({ hasText: first }).waitFor();
      expect("the keyboard, at who was opened", await focused(heading(page)), true);
    });

    await step("rejecting shows the number and the tests, says who must give the sample again and how to reach them, and asks what is wrong, sending nothing until it is said", async () => {
      await page.getByText(firstNumber, { exact: true }).waitFor();
      await page.getByText(/^Blood, collected by you at \d\d:\d\d\. Asked for by the patient\.$/).waitFor();
      await page.getByText("Blood for Full blood count, Malaria rapid test").waitFor();
      const note = page.getByRole("note");
      // The number is read with the patient's record, once the panel opens.
      await note.getByText("If they have left, phone 0700 100 200.").waitFor();
      expect("who must give it again, and how to reach them", (await note.innerText()).split("\n").filter(Boolean), [
        `${first} must give the sample again.`,
        "If they have left, phone 0700 100 200.",
        "Cannot reach them? Ask a nurse or the front desk to try.",
      ]);
      const reject = page.getByRole("button", { name: `Reject ${firstNumber}` });
      await reject.click();
      await page.getByText("Choose what is wrong with it.").waitFor();
      await page.getByRole("button", { name: "Something else" }).click();
      await reject.click();
      await page.getByText("Say what is wrong, for Something else.").waitFor();
      expect("the keyboard, at what must be said", await focused(page.getByLabel("Anything to add (needed for Something else)")), true);
      expect("rejections sent", rejectKeys.length, 0);
    });

    await step("rejected as clotted through a lost answer under one key, the reason held as sent though the worklist lists it rejected meanwhile; then its number is not used again", async () => {
      await page.getByRole("button", { name: "Clotted" }).click();
      await page.getByLabel("Anything to add (needed for Something else)").fill("Flows: clotted in the tube");
      const rejectCall = (url: URL) => /^\/specimens\/[\w-]+\/reject$/.test(url.pathname);
      let lost = false;
      await page.route(rejectCall, async (route) => {
        if (route.request().method() !== "POST" || lost)
          return route.continue();
        lost = true;
        const answered = await route.fetch();
        if (!answered.ok())
          return route.fulfill({ response: answered });
        await route.abort("connectionreset");
      });
      await page.getByRole("button", { name: `Reject ${firstNumber}` }).click();
      await page.getByRole("alert").filter({ hasText: "No answer: the connection dropped" }).waitFor();
      // The worklist, read again, lists it to take again: Try again still sends the rejection it waits for.
      await work.getByRole("listitem").filter({ hasText: `${firstNumber} · blood · Clotted: Flows: clotted in the tube` }).waitFor(nextRead);
      const clotted = page.getByRole("button", { name: "Clotted" });
      expect("the reason sent, held as sent", [await clotted.getAttribute("aria-pressed"), await clotted.isDisabled()], ["true", true]);
      expect("going back, while only Try again goes on", await page.getByRole("button", { name: "Back to the results" }).count(), 0);
      await page.getByRole("button", { name: "Try again: reject" }).click();
      await page.getByRole("status").filter({ hasText: `Rejected: ${firstNumber}. Its number is not used again.` }).waitFor();
      await page.unroute(rejectCall);
      expect("one key, sent twice", [rejectKeys.length, rejectKeys[0] !== "" && rejectKeys[0] === rejectKeys[1]], [2, true]);
      await page.getByText(/^Rejected today at \d\d:\d\d: Clotted: Flows: clotted in the tube$/).waitFor();
      // Under How this works, folded away.
      await page.getByText(`The number ${firstNumber} is never used again.`, { exact: false }).waitFor({ state: "attached" });
      const kept = (await worklist(context.request)).toRecollect.find(specimen => specimen.accessionNumber === firstNumber);
      expect("why the API keeps it rejected", [kept?.rejectionReason, kept?.rejectionNote], ["clotted", "Flows: clotted in the tube"]);
      firstId = kept?.id ?? "";
    });

    await step("taking it again gives the day's next number, large, to write on the tube, for the same tests, and it is no longer to take again", async () => {
      await page.getByRole("button", { name: "Take it again now" }).click();
      againNumber = await collected();
      expect("a new number", againNumber !== firstNumber && againNumber !== "", true);
      await page.getByText("Lab number, to write on the tube").waitFor();
      await page.getByText(againNumber, { exact: true }).first().waitFor();
      await page.getByLabel("Haemoglobin").waitFor();
      await work.getByRole("listitem").filter({ hasText: firstNumber }).waitFor({ state: "detached", ...nextRead });
      const again = (await worklist(context.request)).inLab.find(specimen => specimen.accessionNumber === againNumber);
      expect("the same tests, on the new specimen, taken again for the one rejected", [firstId !== "" && again?.recollectionOf === firstId, again?.tests.map(test => test.name).sort()], [true, ["Full blood count", "Malaria rapid test"]]);
    });

    await step("a second patient's blood, rejected as haemolysed, waits under To take again with why, and is taken again from there", async () => {
      await page.getByRole("button", { name: `Collect from ${second}` }).click();
      await heading(page).filter({ hasText: second }).waitFor();
      await collectButton.click();
      const number = await collected();
      await page.getByRole("button", { name: "Reject the specimen" }).click();
      await page.getByRole("note").filter({ hasText: "If they have left: no phone number is recorded for them." }).waitFor();
      await page.getByRole("button", { name: "Haemolysed" }).click();
      // The lab turns to its results while the rejection is sent: answered, it shows the specimen rejected.
      const rejectCall = (url: URL) => /^\/specimens\/[\w-]+\/reject$/.test(url.pathname);
      let release!: () => void;
      const held = new Promise<void>(resolve => (release = resolve));
      await page.route(rejectCall, async (route) => {
        if (route.request().method() === "POST")
          await held;
        return route.continue();
      });
      // Whatever comes of the step, the rejection held is let go and answered before anything looks at the specimen again.
      const answered = page.waitForResponse(response => rejectCall(new URL(response.url())) && response.request().method() === "POST", { timeout: 30_000 }).catch(() => null);
      const rejectIt = page.getByRole("button", { name: "Reject the specimen" });
      try {
        await page.getByRole("button", { name: `Reject ${number}` }).click();
        await page.getByRole("button", { name: `Result for ${second}` }).click();
        await rejectIt.waitFor();
      }
      finally {
        release();
        await answered;
      }
      await page.getByRole("status").filter({ hasText: `Rejected: ${number}.` }).waitFor();
      await page.unroute(rejectCall);
      expect("its results, once it is rejected", await rejectIt.count(), 0);
      // Not here yet: the lab turns to other work, and the sample waits.
      await page.getByRole("button", { name: `Result for ${first}` }).click();
      await heading(page).filter({ hasText: first }).waitFor();
      const waiting = work.getByRole("listitem").filter({ hasText: second });
      await waiting.filter({ hasText: `${number} · blood · Haemolysed` }).waitFor();
      await work.getByRole("heading", { name: /^To take again \d+$/ }).waitFor();
      await page.getByRole("button", { name: `Take the sample again from ${second}` }).click();
      await heading(page).filter({ hasText: second }).waitFor();
      await page.getByText(/^Rejected today at \d\d:\d\d: Haemolysed$/).waitFor();
      expect("what is wrong, asked again", await page.getByText("What is wrong with it?").count(), 0);
      await page.getByRole("button", { name: "Take it again now" }).click();
      const again = await collected();
      expect("a new number", again !== number, true);
      await waiting.filter({ hasText: number }).waitFor({ state: "detached", ...nextRead });
    });

    await step("rejected while the lab is with another patient, and opened again from In the lab before the worklist is read again: once it is, it shows rejected, with Take again", async () => {
      const rejectCall = (url: URL) => /^\/specimens\/[\w-]+\/reject$/.test(url.pathname);
      const worklistCall = (url: URL) => url.pathname === "/lab/worklist";
      let answerReject!: () => void;
      const rejectHeld = new Promise<void>(resolve => (answerReject = resolve));
      let answerList!: () => void;
      const listHeld = new Promise<void>(resolve => (answerList = resolve));
      let listAsked!: () => void;
      const listRead = new Promise<void>(resolve => (listAsked = resolve));
      await page.route(rejectCall, async (route) => {
        if (route.request().method() === "POST")
          await rejectHeld;
        return route.continue();
      });
      try {
        await page.getByRole("button", { name: "Reject the specimen" }).click();
        await page.getByRole("button", { name: "Haemolysed" }).click();
        await page.getByRole("button", { name: /^Reject L-\d{8}-\d{3}$/ }).click();
        await page.getByRole("button", { name: `Result for ${first}` }).click();
        await heading(page).filter({ hasText: first }).waitFor();
        // Answered while the lab is with the first patient: the worklist is read again, slowly.
        await page.route(worklistCall, async (route) => {
          listAsked();
          await listHeld;
          return route.continue();
        });
        answerReject();
        await within("the worklist read again once the rejection was answered", listRead);
        await page.getByRole("button", { name: `Result for ${second}` }).click();
        await heading(page).filter({ hasText: second }).waitFor();
        expect("its results, before the worklist is read again", await page.getByRole("button", { name: "Reject the specimen" }).count(), 1);
        // Opened by the worklist, not by the lab: the patient's record, which is recorded as read, waits to be asked for.
        const recordReads: string[] = [];
        const readRecord = (request: PageRequest) => {
          if (request.method() === "GET" && /^\/patients\/[\w-]+$/.test(new URL(request.url()).pathname))
            recordReads.push(request.url());
        };
        page.on("request", readRecord);
        answerList();
        await page.getByRole("button", { name: "Take it again now" }).waitFor();
        expect("its results, once the worklist has it rejected", await page.getByRole("button", { name: "Reject the specimen" }).count(), 0);
        const show = page.getByRole("button", { name: "Show their phone number" });
        expect("the phone number offered, and the record not read", [await show.count(), recordReads.length], [1, 0]);
        page.off("request", readRecord);
        await show.click();
        await page.getByRole("note").filter({ hasText: "If they have left: no phone number is recorded for them." }).waitFor();
      }
      finally {
        answerReject();
        answerList();
        await page.unroute(rejectCall);
        await page.unroute(worklistCall);
      }
      await page.getByRole("button", { name: "Take it again now" }).click();
      await collected();
    });

    await step("rejected and taken again at once, before the worklist is read again, through a lost answer: its work, opened again from No answer yet, offers Try again under one key", async () => {
      // The worklist is not read again meanwhile: the desk still lists the specimen in the lab.
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const worklistCall = (url: URL) => url.pathname === "/lab/worklist";
      await page.route(worklistCall, async (route) => {
        await held;
        await route.continue();
      });
      const recollectCall = (url: URL) => /^\/specimens\/[\w-]+\/recollect$/.test(url.pathname);
      const retakeKeys: string[] = [];
      let lost = false;
      await page.route(recollectCall, async (route) => {
        if (route.request().method() !== "POST")
          return route.continue();
        retakeKeys.push(route.request().headers()["idempotency-key"] ?? "");
        if (lost)
          return route.continue();
        lost = true;
        const answered = await route.fetch();
        if (!answered.ok())
          return route.fulfill({ response: answered });
        await route.abort("connectionreset");
      });
      let rejectedNumber = "";
      try {
        await page.getByRole("button", { name: "Reject the specimen" }).click();
        await page.getByRole("button", { name: "Haemolysed" }).click();
        await page.getByRole("button", { name: /^Reject L-\d{8}-\d{3}$/ }).click();
        const rejectedSaid = page.getByRole("status").filter({ hasText: /^Rejected: L-\d{8}-\d{3}\./ });
        await rejectedSaid.waitFor();
        rejectedNumber = (await rejectedSaid.innerText()).match(/L-\d{8}-\d{3}/)?.[0] ?? "";
        await page.getByRole("button", { name: "Take it again now" }).click();
        await page.getByRole("alert").filter({ hasText: "No answer: the connection dropped" }).waitFor();
      }
      finally {
        release();
        await page.unroute(worklistCall);
      }
      // Taken again, so no longer to take again: the work waits under No answer yet. The lab turns to other work and back.
      await page.getByRole("button", { name: `Result for ${first}` }).click();
      await heading(page).filter({ hasText: first }).waitFor();
      await page.getByRole("button", { name: `Open the work with no answer yet for ${second}` }).click(nextRead);
      await heading(page).filter({ hasText: second }).waitFor();
      await page.getByRole("button", { name: "Try again: take it again" }).click();
      const again = await collected();
      await page.unroute(recollectCall);
      expect("one key, sent twice, and a new number, not the rejected one's", [retakeKeys.length, retakeKeys[0] !== "" && retakeKeys[0] === retakeKeys[1], rejectedNumber !== "" && again !== rejectedNumber], [2, true, true]);
    });

    await step("a specimen another desk gave a result meanwhile is refused rejection, in the API's words; back at its results, it offers rejection no more", async () => {
      await page.getByRole("button", { name: `Result for ${first}` }).click();
      await heading(page).filter({ hasText: first }).waitFor();
      await page.getByRole("button", { name: "Reject the specimen" }).click();
      await page.getByRole("button", { name: "Clotted" }).click();
      // Another lab member enters the malaria result while this one decides.
      const again = (await worklist(context.request)).inLab.find(specimen => specimen.accessionNumber === againNumber);
      const malaria = again?.tests.find(test => test.name === "Malaria rapid test");
      const values = malaria?.analytes.filter(analyte => analyte.required).map(analyte => ({ analyteId: analyte.id, value: analyte.choices?.[0] ?? 1 }));
      expect("a result entered elsewhere", (await context.request.post(`${API_URL}/specimens/${again?.id}/results`, { headers: as(), data: { orderItemId: malaria?.orderItemId, values } })).status(), 201);
      await page.getByRole("button", { name: `Reject ${againNumber}` }).click();
      await page.getByRole("alert").filter({ hasText: `The specimen from ${first} was not rejected` }).filter({ hasText: "This specimen has results; correct them rather than rejecting it" }).waitFor();
      await page.getByRole("button", { name: "Back to the results" }).click();
      await page.getByLabel("Haemoglobin").waitFor();
      await page.getByRole("button", { name: "Reject the specimen" }).waitFor({ state: "detached", ...nextRead });
    });

    await step("no test is left to collect, to take again or half done at the lab: each is cancelled, taken again or given a result, and the supervisor verifies them", async () => {
      for (const item of items) {
        const cancelled = await clerk.post(`${API_URL}/order-items/${item}/cancel`, { headers: as(), data: { reason: "Entered by pnpm flows" } });
        // Collected already: its result is given below.
        expect("cancelling a test not collected", [200, 409].includes(cancelled.status()), true);
      }
      if (!labIn)
        return;
      const ours = (row: { encounterId: string }) => visits.includes(row.encounterId);
      for (const specimen of (await worklist(context.request)).toRecollect.filter(ours))
        expect("taking a sample again", (await context.request.post(`${API_URL}/specimens/${specimen.id}/recollect`, { headers: as() })).status(), 201);
      for (const specimen of (await worklist(context.request)).inLab.filter(ours)) {
        for (const test of specimen.tests.filter(test => !test.result)) {
          const values = test.analytes.filter(analyte => analyte.required).map(analyte => ({ analyteId: analyte.id, value: analyte.choices?.[0] ?? analyte.range?.low ?? 1 }));
          expect("entering a result left out", (await context.request.post(`${API_URL}/specimens/${specimen.id}/results`, { headers: as(), data: { orderItemId: test.orderItemId, values } })).status(), 201);
        }
      }
      const supervisor = await request.newContext();
      await apiSignIn(supervisor, seeded("labsupervisor"), SEED_PASSWORD);
      for (const result of (await worklist(supervisor)).toVerify.filter(ours)) {
        const told = result.hasCritical && !result.told ? { told: { name: "Made up, by pnpm flows", how: "phone" } } : {};
        expect("verifying a result left out", (await supervisor.post(`${API_URL}/lab-results/${result.id}/verify`, { headers: as(), data: told })).status(), 200);
      }
      await supervisor.dispose();
    }, { always: true });

    await step("the tests' charges are cancelled, and the visits closed, so no list keeps a made-up patient", async () => {
      const finance = await request.newContext();
      await apiSignIn(finance, seeded("finance"), SEED_PASSWORD);
      for (const visitId of visits) {
        const { charges } = await (await finance.get(`${API_URL}/encounters/${visitId}/charges`, { headers: { "x-facility-id": facilityId } })).json() as { charges: { id: string; cancelledAt: string | null }[] };
        for (const charge of charges.filter(standing => standing.cancelledAt === null)) {
          const cancelled = await finance.post(`${API_URL}/charges/${charge.id}/cancel`, { headers: as(), data: { reason: "Charged by pnpm flows" } });
          expect("cancelling a charge", cancelled.status(), 200);
        }
        const closed = await clerk.post(`${API_URL}/encounters/${visitId}/close`, { headers: as() });
        expect("closing the visit", closed.status(), 200);
      }
      await finance.dispose();
    }, { always: true });

    await clerk.dispose();
    await context.close();
  },
};

/** Ends a triage the nurse called a patient in for and never finished: with no clinic named, it joins no queue. */
const correctionFlow: Flow = {
  name: "correction",
  about: "the lab finds a made-up patient's finished blood count by its lab number and corrects it, why asked first, released alone through a lost answer under one key, the doctor told to expect it; a second's saved malaria test, found by the patient number, is corrected and saved for a second person, marked Corrected under To verify",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    const clerk = await request.newContext();
    const nurse = await request.newContext();
    const doctor = await request.newContext();
    const familyName = `Flows${RUN}`;
    const counted = `Wema ${familyName}`;
    const asked = `Imara ${familyName}`;
    const clinic = "General OPD";
    let facilityId = "";
    let labIn = false;
    let doctorIn = false;
    const visits: string[] = [];
    const as = () => ({ "x-facility-id": facilityId, "origin": APP_URL });
    const ok = async (what: string, sent: Promise<APIResponse>, status = 200) => {
      const answered = await sent;
      expect(what, answered.status(), status);
      return answered.json();
    };
    const lab = context.request;
    interface Opened { id: string; accessionNumber: string; patient: { opNumber: string }; requestedBy: { name: string } | null; results: { id: string; status: string; correctionReason: string | null; values: { code: string; value: number | string }[] }[] }
    const opened = async (id: string) => (await lab.get(`${API_URL}/specimens/${id}`, { headers: { "x-facility-id": facilityId } })).json() as Promise<Opened>;
    // The specimens, as the API gave them.
    let countId = "";
    let countResult = "";
    let malariaId = "";
    // Each correction the page sends, by its key.
    const keys: string[] = [];
    page.on("request", (sent) => {
      if (sent.method() === "POST" && /^\/specimens\/[\w-]+\/results$/.test(new URL(sent.url()).pathname))
        keys.push(sent.headers()["idempotency-key"] ?? "");
    });
    const work = page.getByRole("region", { name: "The lab's work" });
    const find = page.getByLabel("Find a finished result");
    const found = work.getByRole("list", { name: /^Found/ }).getByRole("listitem");
    const correctAndRelease = page.getByRole("button", { name: "Correct and release to the doctor" });
    const correctCount = page.getByRole("button", { name: "Correct Full blood count" });
    const correctMalaria = page.getByRole("button", { name: "Correct Malaria rapid test" });
    const nextRead = { timeout: 45_000 };

    await step("a made-up patient's blood count and malaria test, ordered by the doctor, are released alone; a second's malaria test, asked for by the patient, is saved for a second person", async () => {
      await apiSignIn(clerk, seeded("frontdesk"), SEED_PASSWORD);
      const { facilities } = await (await clerk.get(`${API_URL}/me/facilities`)).json() as { facilities: { id: string; name: string }[] };
      facilityId = facilities.find(facility => facility.name === "Sample Hospital")?.id ?? "";
      await apiSignIn(nurse, seeded("triage"), SEED_PASSWORD);
      await apiSignIn(doctor, seeded("doctor"), SEED_PASSWORD);
      doctorIn = true;
      const { servicePoints } = await (await nurse.get(`${API_URL}/service-points`, { headers: as() })).json() as { servicePoints: { id: string; name: string; kind: string }[] };
      const clinicId = servicePoints.find(point => point.name === clinic)?.id ?? "";
      const triagePoint = servicePoints.find(point => point.kind === "triage")?.id ?? "";
      const queued = async (who: APIRequestContext, point: string, visit: string) => {
        const { entries } = await (await who.get(`${API_URL}/service-points/${point}/queue`, { headers: as() })).json() as { entries: { entryId: string; encounterId: string }[] };
        return entries.find(entry => entry.encounterId === visit)?.entryId ?? "";
      };
      const { tests } = await (await doctor.get(`${API_URL}/lab-tests`, { headers: as() })).json() as { tests: { id: string; name: string; analytes: { id: string; code: string }[] }[] };
      const test = (name: string) => tests.find(one => one.name === name)!;
      const registered = async (givenName: string) => {
        const patient = await ok("registering the patient", clerk.post(`${API_URL}/patients`, { headers: as(), data: { givenName, familyName, sex: "female", dateOfBirth: "1990-05-09", noIdReason: "not_carried", noPhoneReason: "no_phone" } }), 201) as { id: string };
        const visit = (await ok("opening the visit", clerk.post(`${API_URL}/encounters`, { headers: as(), data: { patientId: patient.id, kind: "opd" } }), 201) as { id: string }).id;
        visits.push(visit);
        return { patient, visit };
      };

      const first = await registered("Wema");
      const atTriage = await queued(nurse, triagePoint, first.visit);
      await ok("calling the patient in at triage", nurse.post(`${API_URL}/queue-entries/${atTriage}/serve`, { headers: as() }));
      await ok("the triage", nurse.post(`${API_URL}/queue-entries/${atTriage}/triage`, { headers: as(), data: { complaint: "Flows: tired and dizzy", allergies: [{ noKnownAllergies: true }], priority: "routine", nextServicePointId: clinicId } }));
      const atClinic = await queued(doctor, clinicId, first.visit);
      await ok("calling the patient in at the clinic", doctor.post(`${API_URL}/queue-entries/${atClinic}/serve`, { headers: as() }));
      const count = test("Full blood count");
      const malaria = test("Malaria rapid test");
      const order = await ok("ordering the count and a malaria test", doctor.post(`${API_URL}/encounters/${first.visit}/orders`, { headers: as(), data: { items: [{ labTestId: count.id }, { labTestId: malaria.id }] } }), 201) as { id: string; items: { id: string; labTestId: string }[] };
      await ok("sending the patient home", doctor.post(`${API_URL}/queue-entries/${atClinic}/finish`, { headers: as(), data: { comeBackWithResults: false } }));

      const second = await registered("Imara");
      const entered = await ok("entering the test asked for", clerk.post(`${API_URL}/encounters/${second.visit}/walk-in-orders`, { headers: as(), data: { selfRequested: true, labTestIds: [malaria.id] } }), 201) as { id: string; items: { id: string }[] };

      await authRoom(1);
      await signInAs(page, seeded("lab"), SEED_PASSWORD);
      labIn = true;
      await page.waitForURL("**/lab");
      countId = (await ok("taking the blood for the count", lab.post(`${API_URL}/orders/${order.id}/specimens`, { headers: as(), data: { specimenType: "blood" } }), 201) as { id: string }).id;
      const values = count.analytes.filter(one => ["HB", "WBC", "PLT"].includes(one.code)).map(one => ({ analyteId: one.id, value: { HB: 10.9, WBC: 6.4, PLT: 240 }[one.code as "HB" | "WBC" | "PLT"] }));
      countResult = (await ok("entering the count", lab.post(`${API_URL}/specimens/${countId}/results`, { headers: as(), data: { orderItemId: order.items.find(item => item.labTestId === count.id)!.id, values } }), 201) as { id: string }).id;
      await ok("releasing it alone", lab.post(`${API_URL}/lab-results/${countResult}/release`, { headers: as(), data: { reason: "Alone on duty" } }));
      const itsMalaria = (await ok("entering its malaria test", lab.post(`${API_URL}/specimens/${countId}/results`, { headers: as(), data: { orderItemId: order.items.find(item => item.labTestId === malaria.id)!.id, values: [{ analyteId: malaria.analytes[0]!.id, value: "Negative" }] } }), 201) as { id: string }).id;
      await ok("releasing that alone", lab.post(`${API_URL}/lab-results/${itsMalaria}/release`, { headers: as(), data: { reason: "Alone on duty" } }));
      malariaId = (await ok("taking the blood for malaria", lab.post(`${API_URL}/orders/${entered.id}/specimens`, { headers: as(), data: { specimenType: "blood" } }), 201) as { id: string }).id;
      await ok("saving the malaria result", lab.post(`${API_URL}/specimens/${malariaId}/results`, { headers: as(), data: { orderItemId: entered.items[0]!.id, values: [{ analyteId: malaria.analytes[0]!.id, value: "Negative" }] } }), 201);
    });

    await step("found by its lab number, the count says where it stands, when it was taken, and whose it is", async () => {
      const { accessionNumber } = await opened(countId);
      await find.fill(accessionNumber);
      const row = found.filter({ hasText: counted });
      await row.getByText(new RegExp(`^${accessionNumber} · blood · today, \\d\\d:\\d\\d$`)).waitFor();
      await row.getByText(/^Female · \d+ years$/).waitFor();
      await row.getByText("Sent to the doctor", { exact: true }).waitFor();
    });

    await step("opened, its two tests wait to be chosen; the count chosen shows each value as sent, to type over, and that the doctor has it; pressed with nothing changed and no reason, it asks for both and sends nothing", async () => {
      const { accessionNumber, requestedBy } = await opened(countId);
      await page.getByRole("button", { name: `Open ${accessionNumber} for ${counted}` }).click();
      await heading(page).filter({ hasText: counted }).waitFor();
      expect("the keyboard, at who was opened", await focused(heading(page)), true);
      await correctMalaria.waitFor();
      expect("a value to type before a test is chosen", await page.getByLabel("Haemoglobin, corrected").count(), 0);
      await correctCount.click();
      await page.getByRole("note").filter({ hasText: "The doctor has this result." }).waitFor();
      const haemoglobin = page.getByRole("row", { name: /Haemoglobin/ });
      await haemoglobin.getByText("10.9 g/dL", { exact: true }).waitFor();
      expect("the corrected value, as sent to start from", await page.getByLabel("Haemoglobin, corrected").inputValue(), "10.9");
      await page.getByText(`Tell ${requestedBy?.name} now if it changes what Wema needs.`, { exact: true }).waitFor();
      await correctAndRelease.click();
      for (const asked of ["Nothing is changed yet: correct a value first.", "Say why it is corrected."])
        await page.getByText(asked, { exact: true }).waitFor();
      expect("corrections sent", keys.length, 0);
    });

    await step("corrected with why and released alone through a lost answer under one key: held as sent, then the doctor's is the corrected one, with why, and the slip is offered again", async () => {
      await page.getByLabel("Haemoglobin, corrected").fill("8.4");
      await page.getByRole("button", { name: "Typed wrong" }).click();
      await page.getByRole("button", { name: "Alone on duty" }).click();
      const resultsCall = (url: URL) => /^\/specimens\/[\w-]+\/results$/.test(url.pathname);
      let lost = false;
      await page.route(resultsCall, async (route) => {
        if (route.request().method() !== "POST" || lost)
          return route.continue();
        lost = true;
        const answered = await route.fetch();
        if (!answered.ok())
          return route.fulfill({ response: answered });
        await route.abort("connectionreset");
      });
      try {
        await correctAndRelease.click();
        await page.getByRole("alert").filter({ hasText: "No answer: the connection dropped" }).waitFor();
        expect("the value sent, held as sent", [await page.getByLabel("Haemoglobin, corrected").inputValue(), await page.getByLabel("Haemoglobin, corrected").isDisabled()], ["8.4", true]);
        await page.getByRole("button", { name: "Try again: correct and release" }).click();
        await page.getByText("Released to the doctor: Full blood count.", { exact: true }).waitFor();
      }
      finally {
        await page.unroute(resultsCall);
      }
      expect("one key, sent twice", [keys.length, keys[0] !== "" && keys[0] === keys[1]], [2, true]);
      await page.getByRole("button", { name: "Print the result slip" }).waitFor();
      const current = (await opened(countId)).results.find(result => result.values.some(value => value.code === "HB"));
      expect("the result the doctor has, a new one, and why", [current?.id !== countResult, current?.status, current?.correctionReason, current?.values.find(value => value.code === "HB")?.value], [true, "released", "Typed wrong", 8.4]);
    });

    await step("the count chosen again, after the malaria test, starts from the corrected values, not those it was opened with", async () => {
      await correctMalaria.click();
      await correctCount.click();
      await page.getByRole("row", { name: /Haemoglobin/ }).getByText("8.4 g/dL", { exact: true }).waitFor();
      expect("the corrected value, to start from", await page.getByLabel("Haemoglobin, corrected").inputValue(), "8.4");
    });

    await step("corrected to a critical value, it waits for who was told with no other test to choose; released, a read of the specimen that fails says so and holds the tests until it is read", async () => {
      await page.getByLabel("Haemoglobin, corrected").fill("6.5");
      await page.getByRole("button", { name: "Read wrong" }).click();
      await page.getByRole("button", { name: "Alone on duty" }).click();
      await correctAndRelease.click();
      const record = page.getByRole("button", { name: "Record who was told and release" });
      // Who was told is typed once the specimen is read again, as the count waits for its release.
      await page.getByLabel("Who", { exact: true }).fill("Dr Daniel Kamau");
      await page.getByRole("button", { name: "By phone" }).click();
      await page.getByRole("button", { name: "Just now" }).click();
      expect("another test to choose while the count waits for its release", await correctMalaria.count(), 0);
      const specimenRead = (url: URL) => url.pathname === `/specimens/${countId}`;
      let failed = false;
      await page.route(specimenRead, async (route) => {
        if (route.request().method() !== "GET" || failed)
          return route.continue();
        failed = true;
        await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Made up by pnpm flows", requestId: "flows" }) });
      });
      try {
        await record.click();
        await page.getByText("Released to the doctor: Full blood count.", { exact: true }).waitFor();
        const problem = page.getByRole("alert").filter({ hasText: /^The specimen could not be read again/ });
        await problem.waitFor();
        expect("a test to choose while the specimen is not read", await correctMalaria.count(), 0);
        await problem.getByRole("button", { name: "Try again" }).click();
        await problem.waitFor({ state: "detached" });
        await correctMalaria.waitFor();
      }
      finally {
        await page.unroute(specimenRead);
      }
      const current = (await opened(countId)).results.find(result => result.values.some(value => value.code === "HB"));
      expect("the count the doctor has, and why", [current?.status, current?.correctionReason, current?.values.find(value => value.code === "HB")?.value], ["released", "Read wrong", 6.5]);
    });

    await step("found by the patient number, the malaria test saved and not sent is corrected and saved for a second person, and To verify marks it Corrected, with why", async () => {
      const { accessionNumber, patient } = await opened(malariaId);
      await find.fill(patient.opNumber);
      const row = found.filter({ hasText: asked });
      await row.getByText("Saved, not sent", { exact: true }).waitFor(nextRead);
      await page.getByRole("button", { name: `Open ${accessionNumber} for ${asked}` }).click();
      await heading(page).filter({ hasText: asked }).waitFor();
      expect("the doctor has it", await page.getByText("The doctor has this result.").count(), 0);
      await page.getByText("Tell Imara now if it changes what they need.", { exact: true }).waitFor();
      await page.getByRole("group", { name: /, corrected$/ }).getByRole("button", { name: "Positive" }).click();
      await page.getByRole("button", { name: "Repeated the test" }).click();
      await page.getByLabel("Anything to add (needed for Other)").fill("Flows: second run");
      await page.getByRole("button", { name: "Save for a second person to check" }).click();
      await page.getByText("Saved for a second person to check: Malaria rapid test.", { exact: true }).waitFor();
      const toVerify = work.getByRole("listitem").filter({ hasText: asked }).filter({ hasText: accessionNumber }).filter({ has: page.getByRole("button", { name: `Release the results for ${asked}` }) });
      await toVerify.getByText("Corrected", { exact: true }).waitFor(nextRead);
      await page.getByRole("button", { name: `Release the results for ${asked}` }).click();
      await page.getByText("Corrected: Repeated the test: Flows: second run", { exact: true }).waitFor();
    });

    await step("the results are verified and marked read, the fees and charges cancelled, and the visits closed, so no list keeps a made-up patient", async () => {
      if (labIn) {
        const supervisor = await request.newContext();
        await apiSignIn(supervisor, seeded("labsupervisor"), SEED_PASSWORD);
        const { toVerify } = await (await supervisor.get(`${API_URL}/lab/worklist`, { headers: { "x-facility-id": facilityId } })).json() as { toVerify: { id: string; encounterId: string; hasCritical: boolean; told: unknown }[] };
        for (const result of toVerify.filter(one => visits.includes(one.encounterId)))
          await ok("verifying a result", supervisor.post(`${API_URL}/lab-results/${result.id}/verify`, { headers: as(), data: result.hasCritical && !result.told ? { told: { name: "Made up, by pnpm flows", how: "phone" } } : {} }));
        await supervisor.dispose();
      }
      if (doctorIn) {
        for (const one of (await unreadOf(doctor, as())).filter(one => visits.includes(one.encounterId)))
          await ok("marking a result read", doctor.post(`${API_URL}/lab-results/${one.resultId}/reviewed`, { headers: as(), data: { action: "no_action_needed" } }), 201);
      }
      const finance = await request.newContext();
      await apiSignIn(finance, seeded("finance"), SEED_PASSWORD);
      for (const visitId of visits) {
        const { charges } = await (await finance.get(`${API_URL}/encounters/${visitId}/charges`, { headers: { "x-facility-id": facilityId } })).json() as { charges: { id: string; cancelledAt: string | null }[] };
        for (const charge of charges.filter(standing => standing.cancelledAt === null))
          await ok("cancelling a charge", finance.post(`${API_URL}/charges/${charge.id}/cancel`, { headers: as(), data: { reason: "Charged by pnpm flows" } }));
        const visit = await (await clerk.get(`${API_URL}/encounters/${visitId}`, { headers: { "x-facility-id": facilityId } })).json() as { status: string; queue: { entryId: string; status: string; servicePointName: string } | null };
        // Only a patient waiting is taken out of the queue: one called in is finished with where they are.
        if (visit.queue?.status === "serving")
          await ok("finishing with the patient", visit.queue.servicePointName === clinic
            ? doctor.post(`${API_URL}/queue-entries/${visit.queue.entryId}/finish`, { headers: as(), data: { comeBackWithResults: false } })
            : nurse.post(`${API_URL}/queue-entries/${visit.queue.entryId}/triage`, { headers: as(), data: { priority: "routine" } }));
        else if (visit.queue)
          await ok("taking the patient out of the queue", clerk.post(`${API_URL}/queue-entries/${visit.queue.entryId}/remove`, { headers: as(), data: { outcome: "cancelled" } }));
        if (visit.status === "open")
          await ok("closing the visit", clerk.post(`${API_URL}/encounters/${visitId}/close`, { headers: as() }));
      }
      await finance.dispose();
    }, { always: true });

    for (const one of [clerk, nurse, doctor])
      await one.dispose();
    await context.close();
  },
};

async function endTriage(entryId: string, headers: Record<string, string>): Promise<void> {
  const nurse = await elsewhereAs("triage");
  const ended = await nurse.post(`${API_URL}/queue-entries/${entryId}/triage`, { headers, data: { priority: "routine" } });
  await nurse.dispose();
  expect("ending the triage", ended.status(), 200);
}

/** The results a doctor has not marked read, every page of them. */
async function unreadOf(doctor: APIRequestContext, headers: Record<string, string>): Promise<{ resultId: string; encounterId: string }[]> {
  const unread: { resultId: string; encounterId: string }[] = [];
  for (let offset = 0; ; offset += 100) {
    const { results, restricted } = await (await doctor.get(`${API_URL}/results-to-review?scope=mine&offset=${offset}`, { headers })).json() as { results: { resultId: string; encounterId: string }[]; restricted: number };
    unread.push(...results);
    // The API pages the rows before it takes out those the doctor may not see: a page is the last once both together are fewer.
    if (results.length + restricted < 100)
      return unread;
  }
}

const resultsFlow: Flow = {
  name: "results",
  about: "the doctor reads a patient's results, critical first, opens an earlier visit, prescribes through a lost answer with each result marked read first, is stopped by a result the lab corrects meanwhile, sends a patient seen early to wait for the rest, keeps one whose last result comes out meanwhile, and finishes with one who need not come back",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    const clerk = await request.newContext();
    const nurse = await request.newContext();
    const lab = await request.newContext();
    const familyName = `Flows${RUN}`;
    const first = `Makena ${familyName}`;
    const second = `Otieno ${familyName}`;
    const third = `Wafula ${familyName}`;
    const fourth = `Achieng ${familyName}`;
    const fifth = `Naliaka ${familyName}`;
    const clinic = "General OPD";
    let facilityId = "";
    let clinicId = "";
    let doctorIn = false;
    let labIn = false;
    // Each patient's visit with the tests; the first patient's earlier one, with a diagnosis and a note, is closed already.
    const visits: string[] = [];
    const patients: string[] = [];
    let earlier = "";
    const as = () => ({ "x-facility-id": facilityId, "origin": APP_URL });
    const ok = async (what: string, sent: Promise<APIResponse>, status = 200) => {
      const answered = await sent;
      expect(what, answered.status(), status);
      return answered.json();
    };
    const doctor = context.request;
    interface Item { id: string; name: string; kind: string; status: string }
    interface Consulted { notes: { status: string }[]; results: { id: string; name: string }[]; orders: { id: string; prescription: { voided: boolean } | null; items: Item[] }[] }
    const consultationOf = async (visitId: string) => (await doctor.get(`${API_URL}/encounters/${visitId}/consultation`, { headers: as() })).json() as Promise<Consulted>;
    const toReview = () => unreadOf(doctor, as());
    const queue = page.getByRole("region", { name: `Waiting for ${clinic}` });
    const results = page.getByRole("region", { name: "Results", exact: true });
    // What the page sends, in order, and what it reads: each reading of a record is audited.
    const sent: { path: string; key: string }[] = [];
    const reads: string[] = [];
    page.on("request", (made) => {
      const path = new URL(made.url()).pathname;
      if (made.method() === "POST" && new URL(made.url()).origin === new URL(API_URL).origin)
        sent.push({ path: path.replace(/[0-9a-f-]{36}/, "{id}"), key: made.headers()["idempotency-key"] ?? "" });
      if (made.method() === "GET" && /\/consultation$|^\/encounters$/.test(path))
        reads.push(path.replace(/[0-9a-f-]{36}/, "{id}"));
    });
    /** Results one test on the patient's specimen, and releases it: the patient comes back once every one is out. */
    const resulted = async (specimen: string, item: string, values: { analyteId: string; value: number | string }[], critical: boolean, correctionReason?: string) => {
      const { id } = await ok("entering a result", lab.post(`${API_URL}/specimens/${specimen}/results`, { headers: as(), data: { orderItemId: item, values, ...(correctionReason ? { correctionReason } : {}) } }), 201) as { id: string };
      await ok("releasing it", lab.post(`${API_URL}/lab-results/${id}/release`, { headers: as(), data: { reason: "Alone on duty", ...(critical ? { told: { name: "Dr Daniel Kamau", how: "phone" } } : {}) } }));
    };
    const count = (analytes: { id: string; code: string }[], hb: number) => analytes.filter(one => ["HB", "WBC", "PLT"].includes(one.code)).map(one => ({ analyteId: one.id, value: { HB: hb, WBC: 6.4, PLT: 240 }[one.code as "HB" | "WBC" | "PLT"] }));
    let analytes: { count: { id: string; code: string }[]; malaria: string } = { count: [], malaria: "" };
    const taken: { specimen: string; malaria: string; count: string }[] = [];

    await step("the front desk and triage send made-up patients to the clinic, one of whom has been here before", async () => {
      await apiSignIn(clerk, seeded("frontdesk"), SEED_PASSWORD);
      const { facilities } = await (await clerk.get(`${API_URL}/me/facilities`)).json() as { facilities: { id: string; name: string }[] };
      facilityId = facilities.find(facility => facility.name === "Sample Hospital")?.id ?? "";
      await apiSignIn(nurse, seeded("triage"), SEED_PASSWORD);
      const { servicePoints } = await (await nurse.get(`${API_URL}/service-points`, { headers: as() })).json() as { servicePoints: { id: string; name: string; kind: string }[] };
      clinicId = servicePoints.find(point => point.name === clinic)?.id ?? "";
      const triagePoint = servicePoints.find(point => point.kind === "triage")?.id ?? "";
      const triage = async (visitId: string) => {
        const { entries } = await (await nurse.get(`${API_URL}/service-points/${triagePoint}/queue`, { headers: as() })).json() as { entries: { entryId: string; encounterId: string }[] };
        const entryId = entries.find(entry => entry.encounterId === visitId)?.entryId ?? "";
        await ok("calling the patient in at triage", nurse.post(`${API_URL}/queue-entries/${entryId}/serve`, { headers: as() }));
        await ok("the triage", nurse.post(`${API_URL}/queue-entries/${entryId}/triage`, { headers: as(), data: { complaint: "Flows: fever for two days", allergies: [{ noKnownAllergies: true }], priority: "routine", nextServicePointId: clinicId } }));
      };
      await authRoom(1);
      await signInAs(page, seeded("doctor"), SEED_PASSWORD);
      doctorIn = true;
      await page.waitForURL("**/consultation**");
      await page.getByRole("button", { name: new RegExp(`^${clinic}`) }).click();
      await queue.waitFor();
      const { tests } = await (await doctor.get(`${API_URL}/lab-tests`, { headers: as() })).json() as { tests: { id: string; name: string; analytes: { id: string; code: string }[] }[] };
      const test = (name: string) => tests.find(one => one.name === name)!;
      analytes = { count: test("Full blood count").analytes, malaria: test("Malaria rapid test").analytes[0]!.id };
      for (const [index, givenName] of ["Makena", "Otieno", "Wafula", "Achieng", "Naliaka"].entries()) {
        const patient = (await ok("registering the patient", clerk.post(`${API_URL}/patients`, { headers: as(), data: { givenName, familyName, sex: "female", dateOfBirth: "1990-04-12", noPhoneReason: "no_phone", noIdReason: "not_carried" } }), 201) as { id: string }).id;
        patients.push(patient);
        if (index === 0) {
          // The earlier visit, seen and closed.
          earlier = (await ok("opening the earlier visit", clerk.post(`${API_URL}/encounters`, { headers: as(), data: { patientId: patient, kind: "opd" } }), 201) as { id: string }).id;
          visits.push(earlier);
          await triage(earlier);
          const { entries } = await (await doctor.get(`${API_URL}/service-points/${clinicId}/queue`, { headers: as() })).json() as { entries: { entryId: string; encounterId: string }[] };
          const entryId = entries.find(entry => entry.encounterId === earlier)?.entryId ?? "";
          await ok("calling the patient in", doctor.post(`${API_URL}/queue-entries/${entryId}/serve`, { headers: as() }));
          const note = await ok("the earlier note", doctor.post(`${API_URL}/encounters/${earlier}/notes`, { headers: as(), data: { kind: "consultation", plan: "Flows: rest and fluids" } }), 201) as { id: string };
          await ok("signing it", doctor.post(`${API_URL}/notes/${note.id}/sign`, { headers: as() }));
          await ok("finishing with the patient", doctor.post(`${API_URL}/queue-entries/${entryId}/finish`, { headers: as(), data: {} }));
          await ok("closing the earlier visit", clerk.post(`${API_URL}/encounters/${earlier}/close`, { headers: as() }));
        }
        const visit = (await ok("opening the visit", clerk.post(`${API_URL}/encounters`, { headers: as(), data: { patientId: patient, kind: "opd" } }), 201) as { id: string }).id;
        visits.push(visit);
        await triage(visit);
        const { entries } = await (await doctor.get(`${API_URL}/service-points/${clinicId}/queue`, { headers: as() })).json() as { entries: { entryId: string; encounterId: string }[] };
        const entryId = entries.find(entry => entry.encounterId === visit)?.entryId ?? "";
        await ok("calling the patient in at the clinic", doctor.post(`${API_URL}/queue-entries/${entryId}/serve`, { headers: as() }));
        await ok("the note begun", doctor.post(`${API_URL}/encounters/${visit}/notes`, { headers: as(), data: { kind: "consultation", plan: "Flows: malaria test and blood count" } }), 201);
        const order = await ok("ordering the tests", doctor.post(`${API_URL}/encounters/${visit}/orders`, { headers: as(), data: { items: [{ labTestId: test("Malaria rapid test").id }, { labTestId: test("Full blood count").id }] } }), 201) as { id: string; items: Item[] };
        await ok("sending the patient to the lab", doctor.post(`${API_URL}/queue-entries/${entryId}/finish`, { headers: as(), data: {} }));
        taken.push({ specimen: order.id, malaria: order.items.find(item => item.name === "Malaria rapid test")!.id, count: order.items.find(item => item.name === "Full blood count")!.id });
      }
    });
    const today = () => visits.filter(visit => visit !== earlier);

    await step("the lab results them, one critical, and the patients whose every result is out are back in the doctor's queue, marked so", async () => {
      await apiSignIn(lab, seeded("lab"), SEED_PASSWORD);
      labIn = true;
      for (const [index, of] of taken.entries()) {
        of.specimen = (await ok("taking the blood", lab.post(`${API_URL}/orders/${of.specimen}/specimens`, { headers: as(), data: { specimenType: "blood" } }), 201) as { id: string }).id;
        // The third and fourth patients' counts are still with the lab, and all the fifth's.
        if (index < 4)
          await resulted(of.specimen, of.malaria, [{ analyteId: analytes.malaria, value: index === 0 ? "Positive" : "Negative" }], false);
        if (index < 2)
          await resulted(of.specimen, of.count, count(analytes.count, index === 0 ? 6.1 : 13.2), index === 0);
      }
      for (const name of [first, second])
        await queue.getByRole("listitem").filter({ hasText: name }).getByText("back with results").waitFor({ timeout: 45_000 });
      expect("the one with a result to come, in the queue", await queue.getByRole("listitem").filter({ hasText: third }).count(), 0);
    });

    await step("called in, the results come first, the critical one before the rest, each with who entered it and why it went out alone; the prescription is open and the note folded", async () => {
      await page.getByRole("button", { name: `Call in ${first}` }).click();
      await heading(page).filter({ hasText: first }).waitFor();
      await results.waitFor();
      const cards = results.getByRole("listitem");
      expect("the results, critical first", await cards.evaluateAll(all => all.map(one => one.firstElementChild?.textContent)), ["Full blood count", "Malaria rapid test"]);
      await cards.first().getByText("Critical: low", { exact: true }).waitFor();
      await cards.first().getByText("6.1 g/dL", { exact: true }).waitFor();
      await cards.first().getByText(/^Told Dr Daniel Kamau, by phone, at \d\d:\d\d\.$/).waitFor();
      await cards.nth(1).getByText(/^Entered and released by Peter Njoroge at \d\d:\d\d, not verified yet: Alone on duty\.$/).waitFor();
      await page.getByLabel("Find a medicine").waitFor();
      const plan = page.getByLabel("Plan", { exact: true });
      expect("the note, folded", await plan.isVisible(), false);
      await page.getByText("Your note", { exact: true }).first().click();
      expect("the note, as it was begun", await plan.inputValue(), "Flows: malaria test and blood count");
      const tops = await Promise.all([results, page.getByLabel("Diagnosis", { exact: true }), page.getByLabel("Find a medicine"), plan].map(async part => (await part.boundingBox())!.y));
      expect("results, diagnosis, prescription, note, from the top", tops.every((top, at) => at === 0 || top > tops[at - 1]!), true);
      for (const name of ["Full blood count", "Malaria rapid test"])
        await page.getByRole("list", { name: "Tests and procedures on this visit" }).getByRole("listitem").filter({ hasText: name }).getByText(/^Result back/).waitFor();
    });

    await step("the results are read again only when asked, in one audited read; offline, it says it could not, and they stay", async () => {
      const before = reads.length;
      await results.getByRole("button", { name: "Check for results" }).click();
      await results.getByRole("status").filter({ hasText: /^Read again at \d\d:\d\d$/ }).waitFor();
      expect("reads", reads.slice(before), ["/encounters/{id}/consultation"]);
      // Offline, it says it could not, and what is on the screen stays: nothing waits for the connection unsaid.
      await context.setOffline(true);
      await results.getByRole("button", { name: "Check for results" }).click();
      await results.getByRole("alert").filter({ hasText: "The results could not be read again" }).waitFor();
      expect("the results, still shown", await results.getByRole("listitem").count(), 2);
      expect("the main button, not held", await page.getByRole("button", { name: /^Sign the note/ }).isEnabled(), true);
      await context.setOffline(false);
      await results.getByRole("button", { name: "Check for results" }).click();
      await results.getByRole("status").filter({ hasText: /^Read again at/ }).waitFor();
    });

    await step("what the doctor records while the results are being read again stays, though they were read before it", async () => {
      const readCall = (url: URL) => /^\/encounters\/[\w-]+\/consultation$/.test(url.pathname);
      let wasRead!: () => void;
      let come!: () => void;
      const readMade = new Promise<void>((resolve) => {
        wasRead = resolve;
      });
      const held = new Promise<void>((resolve) => {
        come = resolve;
      });
      await page.route(readCall, async (route) => {
        if (route.request().method() !== "GET")
          return route.continue();
        const response = await route.fetch().finally(wasRead);
        await held;
        await route.fulfill({ response });
      });
      // Bounded, so a check that reads nothing fails here, and the clean-up runs.
      await Promise.all([
        page.waitForRequest(made => made.method() === "GET" && readCall(new URL(made.url())), { timeout: 15_000 }),
        results.getByRole("button", { name: "Check for results" }).click(),
      ]);
      await readMade;
      await page.getByLabel("Diagnosis", { exact: true }).fill("malaria");
      await page.getByRole("list", { name: "Diagnoses found" }).getByRole("button", { name: "Malaria due to Plasmodium falciparum, unspecified" }).click();
      const recorded = page.getByText("Main diagnosis · not confirmed yet");
      await recorded.waitFor();
      come();
      await results.getByRole("status").filter({ hasText: /^Read again at/ }).waitFor();
      expect("the diagnosis, as the answer comes", await recorded.count(), 1);
      await page.unroute(readCall);
    });

    await step("an earlier visit opens to read only, from a list read when asked, and today's is as it was behind it", async () => {
      await page.getByLabel("Plan", { exact: true }).fill("Flows: treat for malaria");
      await page.getByText(/^Draft, saved at/).waitFor();
      // Offline, it says it could not, with a way to ask again: nothing waits for the connection unsaid.
      await context.setOffline(true);
      await page.getByRole("button", { name: "Earlier visits" }).click();
      await page.getByRole("heading", { name: "Earlier visits" }).waitFor();
      await page.getByRole("alert").filter({ hasText: "The record could not be read: No connection." }).waitFor();
      await context.setOffline(false);
      const before = reads.length;
      await page.getByRole("button", { name: "Try again" }).click();
      const visit = page.getByRole("button", { name: /^Open the visit: .+ · outpatient/ });
      await visit.waitFor();
      expect("the visits listed, and today's button, meanwhile", [await visit.count(), await page.getByRole("button", { name: /Sign the note/ }).isVisible()], [1, false]);
      expect("records opened before one is chosen", reads.slice(before), ["/encounters"]);
      await visit.click();
      await page.getByText("Plan: Flows: rest and fluids").waitFor();
      expect("records opened", reads.slice(before), ["/encounters", "/encounters/{id}/consultation"]);
      await page.getByRole("button", { name: "All earlier visits" }).click();
      await visit.waitFor();
      // Opened again offline, what was read before shows, and that it could not be read again.
      await page.getByRole("button", { name: "Back to today's visit" }).click();
      await context.setOffline(true);
      await page.getByRole("button", { name: "Earlier visits" }).click();
      const stale = page.getByRole("alert").filter({ hasText: "No connection. Check the network and try again. What is below was read before." });
      await stale.waitFor();
      await visit.click();
      await page.getByText("Plan: Flows: rest and fluids").waitFor();
      await stale.waitFor();
      await context.setOffline(false);
      await page.getByRole("button", { name: "Try again" }).click();
      await stale.waitFor({ state: "detached" });
      await page.getByText("Plan: Flows: rest and fluids").waitFor();
      await page.getByRole("button", { name: "Back to today's visit" }).click();
      expect("the note, as typed before", await page.getByLabel("Plan", { exact: true }).inputValue(), "Flows: treat for malaria");
    });

    await step("the main button marks each result read, one through a lost answer, before anything is prescribed; then the note is signed and the patient sent to the pharmacy", async () => {
      expect("results to review, before", (await toReview()).filter(one => one.encounterId === today()[0]).length, 2);
      await page.getByLabel("Find a medicine").fill("paracetamol 500 tablet");
      await page.getByRole("list", { name: "Medicines found" }).getByRole("button", { name: "Paracetamol 500 mg, tablet", exact: true }).click();
      await page.getByLabel("Tablets each time").fill("2");
      await page.getByLabel("How often").selectOption("tds");
      await page.getByLabel("For days").fill("3");
      await page.getByText("This also marks the results above as read by you.").waitFor();
      const readCall = (url: URL) => /^\/lab-results\/[\w-]+\/reviewed$/.test(url.pathname);
      let answerLost = false;
      await page.route(readCall, async (route) => {
        if (route.request().method() !== "POST" || answerLost)
          return route.continue();
        answerLost = true;
        const answered = await route.fetch();
        if (!answered.ok())
          return route.fulfill({ response: answered });
        await route.abort("connectionreset");
      });
      const before = sent.length;
      await page.getByRole("button", { name: `Sign the note, prescribe and send ${first} to the pharmacy` }).click();
      await page.getByRole("alert").filter({ hasText: "No answer: the connection dropped" }).waitFor();
      expect("the prescription, with a reading not answered", (await consultationOf(today()[0]!)).orders.filter(order => order.prescription).length, 0);
      await page.getByRole("button", { name: `Try again: sign the note, prescribe and send ${first} to the pharmacy` }).click();
      await page.getByRole("status").filter({ hasText: `${first} is on the way to the pharmacy.` }).waitFor();
      await page.unroute(readCall);
      const made = sent.slice(before);
      // The one with no answer is sent again under its key, then both are asked about afresh, then the rest.
      expect("what was sent, in order", made.map(one => one.path), ["/lab-results/{id}/reviewed", "/lab-results/{id}/reviewed", "/lab-results/{id}/reviewed", "/lab-results/{id}/reviewed", "/encounters/{id}/prescriptions", "/notes/{id}/sign", "/queue-entries/{id}/finish"]);
      expect("the lost one's key, sent again", made[0]!.key !== "" && made[0]!.key === made[1]!.key && new Set(made.map(one => one.key)).size === made.length - 1, true);
      expect("results to review, after", (await toReview()).filter(one => one.encounterId === today()[0]).length, 0);
      expect("the note", (await consultationOf(today()[0]!)).notes.map(note => note.status), ["signed"]);
    });

    await step("a result the lab corrects after the doctor opened it stops the button before anything is prescribed, is read again and says so, whatever was refused before, and the next press goes on; one taken back as the patient is sent on brings them back, and the Done says so", async () => {
      await queue.getByRole("button", { name: `Call in ${second}` }).click();
      await heading(page).filter({ hasText: second }).waitFor();
      await results.getByText("13.2 g/dL", { exact: true }).waitFor();
      await page.getByLabel("Find a medicine").fill("paracetamol 500 tablet");
      await page.getByRole("list", { name: "Medicines found" }).getByRole("button", { name: "Paracetamol 500 mg, tablet", exact: true }).click();
      await page.getByLabel("Tablets each time").fill("1");
      await page.getByLabel("How often").selectOption("tds");
      await page.getByLabel("For days").fill("3");
      const send = page.getByRole("button", { name: `Sign the note, prescribe and send ${second} to the pharmacy` });
      // The prescription is refused, and stays so on the screen: what stops the next press is said beside it, not hidden by it.
      const prescribeCall = (url: URL) => /^\/encounters\/[\w-]+\/prescriptions$/.test(url.pathname);
      const cors = { "access-control-allow-origin": new URL(page.url()).origin, "access-control-allow-credentials": "true" };
      await page.route(prescribeCall, route => (route.request().method() === "POST" ? route.fulfill({ status: 409, headers: cors, json: { message: "Flows: refused, as made up", code: "flows_refused" } }) : route.continue()));
      await send.click();
      const refused = page.getByRole("alert").filter({ hasText: "Flows: refused, as made up" });
      await refused.waitFor();
      await page.unroute(prescribeCall);
      await resulted(taken[1]!.specimen, taken[1]!.count, count(analytes.count, 8.4), false, "Flows: read from the wrong tube");
      await send.click();
      await page.getByRole("alert").filter({ hasText: "The results changed" }).filter({ hasText: "The lab corrected a result after you opened it." }).waitFor();
      expect("the refusal, beside it", await refused.count(), 1);
      await results.getByText("8.4 g/dL", { exact: true }).waitFor();
      await results.getByText("Corrected by the lab: Flows: read from the wrong tube.").waitFor();
      const meanwhile = await consultationOf(today()[1]!);
      expect("prescribed and signed on the withdrawn value", [meanwhile.orders.filter(order => order.prescription).length, meanwhile.notes.map(note => note.status)], [0, ["draft"]]);
      expect("the medicine, as typed", await page.getByLabel("Tablets each time").inputValue(), "1");
      // The lab takes the malaria test back once everything but the finish is done.
      const finishCall = (url: URL) => /^\/queue-entries\/[\w-]+\/finish$/.test(url.pathname);
      let correction = "";
      await page.route(finishCall, async (route) => {
        if (route.request().method() === "POST" && !correction)
          correction = (await ok("correcting a result", lab.post(`${API_URL}/specimens/${taken[1]!.specimen}/results`, { headers: as(), data: { orderItemId: taken[1]!.malaria, values: [{ analyteId: analytes.malaria, value: "Positive" }], correctionReason: "Flows: read too soon" } }), 201) as { id: string }).id;
        await route.continue();
      });
      await send.click();
      await page.getByRole("status").filter({ hasText: `${second} is on the way to the pharmacy.` }).filter({ hasText: `${second} comes back to you once it is out. Ask the patient to wait.` }).waitFor();
      await page.unroute(finishCall);
      expect("results to review", (await toReview()).filter(one => one.encounterId === today()[1]).length, 0);
      await ok("releasing it", lab.post(`${API_URL}/lab-results/${correction}/release`, { headers: as(), data: { reason: "Alone on duty" } }));
      await queue.getByRole("listitem").filter({ hasText: second }).getByText("back with results").waitFor({ timeout: 45_000 });
    });

    await step("a patient seen before every result is out is sent to wait, the note a draft, unless the doctor says there is no need to come back", async () => {
      await ok("sending for the patient early", clerk.post(`${API_URL}/encounters/${today()[2]}/queue`, { headers: as(), data: { servicePointId: clinicId } }), 201);
      await queue.getByRole("button", { name: `Call in ${third}` }).click({ timeout: 45_000 });
      await heading(page).filter({ hasText: third }).waitFor();
      await results.getByText("Still to come: Full blood count.").waitFor();
      await page.getByRole("list", { name: "Tests and procedures on this visit" }).getByRole("listitem").filter({ hasText: "Full blood count" }).getByText("With the lab: no result yet").waitFor();
      const wait = page.getByRole("button", { name: `Send ${third} to wait for the results` });
      await wait.waitFor();
      const noNeed = page.getByLabel(`${third} need not come back for the results still to come`);
      expect("no need to come back, at first", await noNeed.isChecked(), false);
      await noNeed.check();
      await page.getByRole("button", { name: `Sign the note and finish with ${third}` }).waitFor();
      await noNeed.uncheck();
      await wait.click();
      await page.getByRole("status").filter({ hasText: `${third} waits for the rest of the results, and comes back to you with them.` }).waitFor();
      const { notes } = await consultationOf(today()[2]!);
      expect("the note, a draft still", notes.map(note => note.status), ["draft"]);
      expect("results to review, the one read", (await toReview()).filter(one => one.encounterId === today()[2]).length, 0);
      // The last result brings the patient back by itself.
      await resulted(taken[2]!.specimen, taken[2]!.count, count(analytes.count, 13.9), false);
      await queue.getByRole("listitem").filter({ hasText: third }).getByText("back with results").waitFor({ timeout: 45_000 });
    });

    await step("a patient whose last result comes out while the doctor has them is not sent to wait for it, though it comes out once that had no answer: it is read and said, and they are sent on", async () => {
      await ok("sending for the patient early", clerk.post(`${API_URL}/encounters/${today()[3]}/queue`, { headers: as(), data: { servicePointId: clinicId } }), 201);
      await queue.getByRole("button", { name: `Call in ${fourth}` }).click({ timeout: 45_000 });
      await heading(page).filter({ hasText: fourth }).waitFor();
      await results.getByText("Still to come: Full blood count.").waitFor();
      // Sending them to wait never reaches the API, so it has no answer. The last result comes out, and the doctor turns to
      // another patient and back, so the visit is read again: the button still sends them to wait, and signs nothing.
      const finishCall = (url: URL) => /^\/queue-entries\/[\w-]+\/finish$/.test(url.pathname);
      await page.route(finishCall, route => (route.request().method() === "POST" ? route.abort("connectionreset") : route.continue()));
      await page.getByRole("button", { name: `Send ${fourth} to wait for the results` }).click();
      await page.getByRole("alert").filter({ hasText: "No answer: the connection dropped" }).waitFor();
      // Try again only sends them on: a review typed now would not be booked.
      expect("while sending them on awaits its answer: the review's two fields", [await page.getByLabel("Review in", { exact: true }).isDisabled(), await page.getByLabel("or on", { exact: true }).isDisabled()], [true, true]);
      await page.unroute(finishCall);
      await resulted(taken[3]!.specimen, taken[3]!.count, count(analytes.count, 13.1), false);
      await queue.getByRole("button", { name: `Call in ${second}` }).click({ timeout: 45_000 });
      await heading(page).filter({ hasText: second }).waitFor();
      await queue.getByRole("button", { name: new RegExp(`^${fourth}`) }).click();
      await heading(page).filter({ hasText: fourth }).waitFor();
      await results.getByText("13.1 g/dL", { exact: true }).waitFor();
      await page.getByRole("button", { name: `Try again: send ${fourth} to wait for the results` }).click();
      await page.getByRole("alert").filter({ hasText: "No result is still to come: the last came out, or its test was cancelled" }).waitFor();
      await results.getByText("13.1 g/dL", { exact: true }).waitFor();
      const { entries } = await (await doctor.get(`${API_URL}/service-points/${clinicId}/queue`, { headers: as() })).json() as { entries: { encounterId: string; status: string }[] };
      expect("the patient, with the doctor still", entries.filter(entry => entry.encounterId === today()[3]).map(entry => entry.status), ["serving"]);
      expect("the note, meanwhile", (await consultationOf(today()[3]!)).notes.map(note => note.status), ["draft"]);
      await page.getByRole("button", { name: `Sign the note and finish with ${fourth}` }).click();
      await page.getByRole("status").filter({ hasText: `Finished with ${fourth}.` }).waitFor();
      expect("the note", (await consultationOf(today()[3]!)).notes.map(note => note.status), ["signed"]);
      expect("results to review", (await toReview()).filter(one => one.encounterId === today()[3]).length, 0);
    });

    await step("the first result coming out moves the results to the top, and what is typed in the search boxes stays", async () => {
      await ok("sending for the patient early", clerk.post(`${API_URL}/encounters/${today()[4]}/queue`, { headers: as(), data: { servicePointId: clinicId } }), 201);
      await queue.getByRole("button", { name: `Call in ${fifth}` }).click({ timeout: 45_000 });
      await heading(page).filter({ hasText: fifth }).waitFor();
      await results.getByText(/^Still to come: /).waitFor();
      const folded = page.locator("summary").filter({ hasText: /^Your note$/ });
      expect("the note folded, with no result out", await folded.count(), 0);
      await page.getByRole("button", { name: "Write a prescription" }).click();
      const typed = { "Diagnosis": "ga", "Tests and procedures": "zz", "Find a medicine": "zz" };
      for (const [label, text] of Object.entries(typed))
        await page.getByLabel(label, { exact: true }).fill(text);
      await resulted(taken[4]!.specimen, taken[4]!.malaria, [{ analyteId: analytes.malaria, value: "Negative" }], false);
      await results.getByRole("button", { name: "Check for results" }).click();
      await folded.waitFor();
      const kept: Record<string, string> = {};
      for (const label of Object.keys(typed))
        kept[label] = await page.getByLabel(label, { exact: true }).inputValue();
      expect("what is typed in each", kept, typed);
    });

    await step("a patient who need not come back is finished with, the note signed, and stays away when the last result comes out, which waits to be reviewed", async () => {
      await page.getByText("Your note", { exact: true }).first().click();
      await page.getByLabel("Plan", { exact: true }).fill("Flows: rest, and fluids");
      await page.getByText(/^Draft, saved at/).waitFor();
      await page.getByLabel(`${fifth} need not come back for the results still to come`).check();
      // The signature goes through and its answer is lost. Turning to another patient and back reads the visit again, with
      // the note signed: the words typed are that note's, and no other is made of them, by the screen or by the press.
      const signCall = (url: URL) => /^\/notes\/[\w-]+\/sign$/.test(url.pathname);
      await page.route(signCall, async (route) => {
        if (route.request().method() !== "POST")
          return route.continue();
        await route.fetch();
        await route.abort("connectionreset");
      });
      await page.getByRole("button", { name: `Sign the note and finish with ${fifth}` }).click();
      await page.getByRole("alert").filter({ hasText: "No answer: the connection dropped" }).waitFor();
      await page.unroute(signCall);
      await queue.getByRole("button", { name: new RegExp(`^${second}`) }).click();
      await heading(page).filter({ hasText: second }).waitFor();
      await queue.getByRole("button", { name: new RegExp(`^${fifth}`) }).click();
      await heading(page).filter({ hasText: fifth }).waitFor();
      // Longer than the typing's pause before a save.
      await page.waitForTimeout(3_000);
      expect("the notes, shown again", (await consultationOf(today()[4]!)).notes.map(note => note.status), ["signed"]);
      await page.getByRole("button", { name: `Try again: sign the note and finish with ${fifth}` }).click();
      await page.getByRole("status").filter({ hasText: `Finished with ${fifth}.` }).waitFor();
      expect("the note", (await consultationOf(today()[4]!)).notes.map(note => note.status), ["signed"]);
      await resulted(taken[4]!.specimen, taken[4]!.count, count(analytes.count, 12.8), false);
      const { queue: entry } = await (await clerk.get(`${API_URL}/encounters/${today()[4]}`, { headers: as() })).json() as { queue: unknown };
      expect("the patient, in a queue", entry, null);
      expect("results to review, the one not on the screen", (await toReview()).filter(one => one.encounterId === today()[4]).length, 1);
    });

    // What is left, each part by those who can clear it, so one that cannot sign in stops no other.
    await step("no test is left to collect, and no prescription to fill: the doctor who made them cancels them", async () => {
      for (const visitId of doctorIn ? visits : []) {
        for (const order of (await consultationOf(visitId)).orders) {
          if (order.prescription && !order.prescription.voided)
            await ok("cancelling the prescription", doctor.post(`${API_URL}/prescriptions/${order.id}/cancel`, { headers: as(), data: { reason: "Written by pnpm flows" } }));
          for (const item of order.prescription ? [] : order.items.filter(item => item.status === "ordered"))
            await ok("cancelling a test", doctor.post(`${API_URL}/order-items/${item.id}/cancel`, { headers: as(), data: { reason: "Ordered by pnpm flows" } }));
        }
      }
    }, { always: true });

    await step("no result is left unverified, and no specimen half done: the lab and its supervisor finish them", async () => {
      interface LabRow { encounterId: string }
      const atLab = async (who: APIRequestContext) => (await who.get(`${API_URL}/lab/worklist`, { headers: as() })).json() as Promise<{
        inLab: (LabRow & { id: string; tests: { orderItemId: string; result: unknown; analytes: { id: string; required: boolean; choices: string[] | null; range: { low: number | null } | null }[] }[] })[];
        toVerify: (LabRow & { id: string; hasCritical: boolean; told: unknown })[];
      }>;
      if (!labIn)
        return;
      for (const specimen of (await atLab(lab)).inLab.filter(row => visits.includes(row.encounterId))) {
        for (const test of specimen.tests.filter(test => !test.result))
          await ok("entering a result left out", lab.post(`${API_URL}/specimens/${specimen.id}/results`, { headers: as(), data: { orderItemId: test.orderItemId, values: test.analytes.filter(one => one.required).map(one => ({ analyteId: one.id, value: one.choices?.[0] ?? one.range?.low ?? 1 })) } }), 201);
      }
      if ((await atLab(lab)).toVerify.some(row => visits.includes(row.encounterId))) {
        const supervisor = await request.newContext();
        await apiSignIn(supervisor, seeded("labsupervisor"), SEED_PASSWORD);
        for (const result of (await atLab(supervisor)).toVerify.filter(row => visits.includes(row.encounterId)))
          await ok("verifying a result", supervisor.post(`${API_URL}/lab-results/${result.id}/verify`, { headers: as(), data: result.hasCritical && !result.told ? { told: { name: "Made up, by pnpm flows", how: "phone" } } : {} }));
        await supervisor.dispose();
      }
    }, { always: true });

    await step("the results are marked read, so no doctor's list keeps a made-up patient", async () => {
      for (const visitId of doctorIn ? visits : []) {
        for (const result of (await consultationOf(visitId)).results)
          await doctor.post(`${API_URL}/lab-results/${result.id}/reviewed`, { headers: as() });
      }
      if (doctorIn)
        expect("results to review", (await toReview()).filter(one => visits.includes(one.encounterId)).length, 0);
    }, { always: true });

    await step("the charges and the fees are cancelled", async () => {
      const finance = await request.newContext();
      await apiSignIn(finance, seeded("finance"), SEED_PASSWORD);
      for (const visitId of visits) {
        const { charges } = await (await finance.get(`${API_URL}/encounters/${visitId}/charges`, { headers: { "x-facility-id": facilityId } })).json() as { charges: { id: string; cancelledAt: string | null }[] };
        for (const charge of charges.filter(standing => standing.cancelledAt === null))
          await ok("cancelling a charge", finance.post(`${API_URL}/charges/${charge.id}/cancel`, { headers: as(), data: { reason: "Charged by pnpm flows" } }));
      }
      await finance.dispose();
    }, { always: true });

    await step("the patients are taken out of the queues, and the visits closed, so no list keeps a made-up patient", async () => {
      for (const visitId of visits) {
        const visit = await (await clerk.get(`${API_URL}/encounters/${visitId}`, { headers: { "x-facility-id": facilityId } })).json() as { status: string; queue: { entryId: string; status: string; servicePointName: string } | null };
        if (visit.queue?.status === "serving")
          await ok("finishing with the patient", visit.queue.servicePointName === clinic
            ? doctor.post(`${API_URL}/queue-entries/${visit.queue.entryId}/finish`, { headers: as(), data: { comeBackWithResults: false } })
            : nurse.post(`${API_URL}/queue-entries/${visit.queue.entryId}/triage`, { headers: as(), data: { priority: "routine" } }));
        else if (visit.queue)
          await ok("taking the patient out of the queue", clerk.post(`${API_URL}/queue-entries/${visit.queue.entryId}/remove`, { headers: as(), data: { outcome: "cancelled" } }));
        if (visit.status === "open")
          await ok("closing the visit", clerk.post(`${API_URL}/encounters/${visitId}/close`, { headers: as() }));
      }
    }, { always: true });

    for (const one of [clerk, nurse, lab])
      await one.dispose();
    await context.close();
  },
};

const reviewFlow: Flow = {
  name: "results-to-review",
  about: "a doctor finds results to review from the header, everyone's first; reads a made-up patient's result that is not normal with the visit and a phone to call, is asked what was done, calls them back, books them in at a clinic by the same press, and marks it read through a lost answer under one key; marks a normal one read with nothing said, refused as marked read elsewhere first while another is looked at; and is told when someone marked one read first",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    const clerk = await request.newContext();
    const nurse = await request.newContext();
    const lab = await request.newContext();
    const familyName = `Flows${RUN}`;
    const low = `Akinyi ${familyName}`;
    const normal = `Mwangi ${familyName}`;
    const here = `Chebet ${familyName}`;
    const clinic = "General OPD";
    let facilityId = "";
    let doctorIn = false;
    let labIn = false;
    // The three visits, in the order above: the first two closed once the results are out, the third left open.
    const visits: string[] = [];
    const patients: string[] = [];
    // The call-back booked for the first, cancelled at the end.
    let bookingId = "";
    const orders: { order: string; item: string; analytes: { id: string; code: string }[] }[] = [];
    const as = () => ({ "x-facility-id": facilityId, "origin": APP_URL });
    const ok = async (what: string, sent: Promise<APIResponse>, status = 200) => {
      const answered = await sent;
      expect(what, answered.status(), status);
      return answered.json();
    };
    const doctor = context.request;
    const toReview = () => unreadOf(doctor, as());
    const list = page.getByRole("region", { name: "Results to review" });
    const row = (name: string) => list.getByRole("listitem").filter({ hasText: name });
    const markRead = page.getByRole("button", { name: "I have read this result" });
    // Each marking read the page sends, and each record it reads: a reading is audited.
    const keys: string[] = [];
    const reads: string[] = [];
    page.on("request", (made) => {
      const url = new URL(made.url());
      if (url.origin !== new URL(API_URL).origin)
        return;
      if (made.method() === "POST" && /^\/lab-results\/[\w-]+\/reviewed$/.test(url.pathname))
        keys.push(made.headers()["idempotency-key"] ?? "");
      if (made.method() === "GET" && /^\/(encounters\/[\w-]+\/consultation|patients\/[\w-]+)$/.test(url.pathname))
        reads.push(url.pathname.replace(/[0-9a-f-]{36}/, "{id}"));
    });

    await step("the front desk and triage send three made-up patients to the doctor, who orders a test for each and sends them home without coming back for it", async () => {
      await apiSignIn(clerk, seeded("frontdesk"), SEED_PASSWORD);
      const { facilities } = await (await clerk.get(`${API_URL}/me/facilities`)).json() as { facilities: { id: string; name: string }[] };
      facilityId = facilities.find(facility => facility.name === "Sample Hospital")?.id ?? "";
      await apiSignIn(nurse, seeded("triage"), SEED_PASSWORD);
      const { servicePoints } = await (await nurse.get(`${API_URL}/service-points`, { headers: as() })).json() as { servicePoints: { id: string; name: string; kind: string }[] };
      const clinicId = servicePoints.find(point => point.name === clinic)?.id ?? "";
      const triagePoint = servicePoints.find(point => point.kind === "triage")?.id ?? "";
      const queued = async (who: APIRequestContext, point: string, visit: string) => {
        const { entries } = await (await who.get(`${API_URL}/service-points/${point}/queue`, { headers: as() })).json() as { entries: { entryId: string; encounterId: string }[] };
        return entries.find(entry => entry.encounterId === visit)?.entryId ?? "";
      };
      await authRoom(1);
      await signInAs(page, seeded("doctor"), SEED_PASSWORD);
      doctorIn = true;
      await page.waitForURL("**/consultation**");
      const { tests } = await (await doctor.get(`${API_URL}/lab-tests`, { headers: as() })).json() as { tests: { id: string; name: string; analytes: { id: string; code: string }[] }[] };
      for (const [givenName, sex, reached, testName] of [
        ["Akinyi", "female", { phone: "+254700100300" }, "Full blood count"],
        ["Mwangi", "male", { noPhoneReason: "no_phone" }, "Malaria rapid test"],
        ["Chebet", "female", { noPhoneReason: "no_phone" }, "Malaria rapid test"],
      ] as const) {
        const patient = (await ok("registering the patient", clerk.post(`${API_URL}/patients`, { headers: as(), data: { givenName, familyName, sex, dateOfBirth: "1988-02-14", noIdReason: "not_carried", ...reached } }), 201) as { id: string }).id;
        const visit = (await ok("opening the visit", clerk.post(`${API_URL}/encounters`, { headers: as(), data: { patientId: patient, kind: "opd" } }), 201) as { id: string }).id;
        visits.push(visit);
        patients.push(patient);
        const atTriage = await queued(nurse, triagePoint, visit);
        await ok("calling the patient in at triage", nurse.post(`${API_URL}/queue-entries/${atTriage}/serve`, { headers: as() }));
        await ok("the triage", nurse.post(`${API_URL}/queue-entries/${atTriage}/triage`, { headers: as(), data: { complaint: "Flows: tired and dizzy", allergies: [{ noKnownAllergies: true }], priority: "routine", nextServicePointId: clinicId } }));
        const atClinic = await queued(doctor, clinicId, visit);
        await ok("calling the patient in at the clinic", doctor.post(`${API_URL}/queue-entries/${atClinic}/serve`, { headers: as() }));
        const test = tests.find(one => one.name === testName)!;
        const order = await ok("ordering the test", doctor.post(`${API_URL}/encounters/${visit}/orders`, { headers: as(), data: { items: [{ labTestId: test.id }] } }), 201) as { id: string; items: { id: string }[] };
        orders.push({ order: order.id, item: order.items[0]!.id, analytes: test.analytes });
        await ok("sending the patient home", doctor.post(`${API_URL}/queue-entries/${atClinic}/finish`, { headers: as(), data: { comeBackWithResults: false } }));
      }
    });

    await step("the lab sends the results out, two of them not normal; the first two visits are closed, and the third stays open", async () => {
      await apiSignIn(lab, seeded("lab"), SEED_PASSWORD);
      labIn = true;
      for (const [index, { order, item, analytes }] of orders.entries()) {
        const specimen = (await ok("taking the blood", lab.post(`${API_URL}/orders/${order}/specimens`, { headers: as(), data: { specimenType: "blood" } }), 201) as { id: string }).id;
        // A low haemoglobin, not critical; then a negative malaria test, and a positive one.
        const values = index === 0
          ? analytes.filter(one => ["HB", "WBC", "PLT"].includes(one.code)).map(one => ({ analyteId: one.id, value: { HB: 9.5, WBC: 6.4, PLT: 240 }[one.code as "HB" | "WBC" | "PLT"] }))
          : [{ analyteId: analytes[0]!.id, value: index === 1 ? "Negative" : "Positive" }];
        const { id } = await ok("entering the result", lab.post(`${API_URL}/specimens/${specimen}/results`, { headers: as(), data: { orderItemId: item, values } }), 201) as { id: string };
        await ok("releasing it", lab.post(`${API_URL}/lab-results/${id}/release`, { headers: as(), data: { reason: "Alone on duty" } }));
      }
      for (const visit of visits.slice(0, 2))
        await ok("closing the visit", clerk.post(`${API_URL}/encounters/${visit}/close`, { headers: as() }));
    });

    await step("the doctor finds Results to review in the header, everyone's first, each result said by word, and no record read to list them", async () => {
      await page.getByRole("navigation", { name: "Your desks" }).getByRole("link", { name: "Results to review" }).click();
      await page.waitForURL("**/results-to-review");
      await heading(page).filter({ hasText: "Nobody chosen" }).waitFor();
      await row(low).waitFor();
      expect("everyone's, shown first", await page.getByRole("button", { name: /^Everyone's \d+$/ }).getAttribute("aria-pressed"), "true");
      for (const [name, said] of [[low, ["Not normal", "Gone home"]], [normal, ["Gone home"]], [here, ["Not normal", "Still here"]]] as const) {
        for (const badge of said)
          await row(name).getByText(badge, { exact: true }).waitFor();
      }
      expect("a normal result, marked not normal", await row(normal).getByText("Not normal", { exact: true }).count(), 0);
      await row(low).getByText(/^Full blood count · \d\d:\d\d$/).waitFor();
      expect("records read to list them", reads, []);
    });

    await step("opening one reads the visit and the patient's record, once each: the values, the visit closed, why they came, a phone to call, and what must be said", async () => {
      await page.getByRole("button", { name: `Open Full blood count for ${low}` }).click();
      await heading(page).filter({ hasText: low }).waitFor();
      await page.getByText("9.5 g/dL", { exact: true }).waitFor();
      for (const fact of ["Today, outpatient, closed", "Flows: tired and dizzy", "None given", "0700 100 300"])
        await page.getByText(fact, { exact: true }).waitFor();
      await page.getByText(/ · Female · \d+ years$/).waitFor();
      expect("the keyboard, still at whom it shows", await focused(heading(page)), true);
      expect("records read", [...reads].sort(), ["/encounters/{id}/consultation", "/patients/{id}"]);
      await page.getByText("What was done (needed: this result is not normal, and the patient has gone home)", { exact: true }).waitFor();
    });

    await step("marking it read asks what was done, then words for Something else, and sends nothing", async () => {
      await markRead.click();
      await page.getByText("Say what was done: this result is not normal, and the patient has gone home.").waitFor();
      await page.getByRole("button", { name: "Something else" }).click();
      await markRead.click();
      await page.getByText("Say what was done, for Something else.").waitFor();
      expect("the keyboard, at what must be said", await focused(page.getByLabel("Anything to add (needed for Something else)")), true);
      expect("markings sent", keys.length, 0);
    });

    await step("called back, booked in three days by the same press, the booking first, through a lost answer to the marking under one key: held as sent, still listed under No answer yet while another, with nothing said, is refused as marked read elsewhere first and listed under Not marked read until it is looked at; then marked read once, booked once, and off everyone's list", async () => {
      await page.getByRole("button", { name: "Called back to the clinic" }).click();
      await page.getByLabel("Anything to add (needed for Something else)").fill("Flows: asked to come in");
      // Nothing booked with the days left empty.
      await markRead.waitFor();
      await page.getByLabel("Review in", { exact: true }).fill("3");
      const bookAndMark = page.getByRole("button", { name: /^Book (?:.+ )?and mark it read$/ });
      if (await page.getByRole("group", { name: "Which clinic" }).getByRole("button", { name: clinic, pressed: true }).count() === 0) {
        await bookAndMark.click();
        await page.getByText("Choose the clinic.", { exact: true }).waitFor();
        expect("marked read with no clinic chosen", keys.length, 0);
        await page.getByRole("group", { name: "Which clinic" }).getByRole("button", { name: clinic }).click();
      }
      const reviewCall = (url: URL) => /^\/lab-results\/[\w-]+\/reviewed$/.test(url.pathname);
      let lost = false;
      let hold: { arrived: () => void; until: Promise<void> } | null = null;
      await page.route(reviewCall, async (route) => {
        if (route.request().method() !== "POST")
          return route.continue();
        if (lost) {
          if (hold) {
            hold.arrived();
            await hold.until;
          }
          return route.continue();
        }
        lost = true;
        const answered = await route.fetch();
        if (!answered.ok())
          return route.fulfill({ response: answered });
        await route.abort("connectionreset");
      });
      await bookAndMark.click();
      await page.getByRole("alert").filter({ hasText: "No answer: the connection dropped" }).waitFor();
      const called = page.getByRole("button", { name: "Called back to the clinic" });
      expect("what was done, held as sent", [await called.getAttribute("aria-pressed"), await called.isDisabled()], ["true", true]);
      await page.getByText(new RegExp(`^Booked for .+, at ${clinic}\\.$`)).waitFor();
      // A normal result of a patient gone home is marked read with nothing said, while the doctor turns back to the first. Its
      // answer is slow: marked read at another computer meanwhile, it is refused, with nobody looking.
      await page.getByRole("button", { name: `Open Malaria rapid test for ${normal}` }).click();
      await heading(page).filter({ hasText: normal }).waitFor();
      await page.getByText("What was done, if anything", { exact: true }).waitFor();
      let arrived!: () => void;
      const arriving = new Promise<void>(resolve => (arrived = resolve));
      let release!: () => void;
      hold = { arrived, until: new Promise<void>(resolve => (release = resolve)) };
      try {
        await markRead.click();
        await within("marking the normal result read", arriving);
        hold = null;
        const { resultId: normalId } = (await toReview()).find(one => one.encounterId === visits[1])!;
        await ok("marking it read at another computer", doctor.post(`${API_URL}/lab-results/${normalId}/reviewed`, { headers: as(), data: {} }), 201);
        await page.getByRole("button", { name: `Open Full blood count for ${low}` }).first().click();
        await heading(page).filter({ hasText: low }).waitFor();
      }
      finally {
        hold = null;
        release();
      }
      const notMarked = page.getByRole("list", { name: "Not marked read" });
      await notMarked.getByRole("button", { name: `Open Malaria rapid test for ${normal}` }).click();
      await heading(page).filter({ hasText: normal }).waitFor();
      await page.getByRole("alert").filter({ hasText: "Not marked read" }).filter({ hasText: "This result has been reviewed already" }).waitFor();
      await page.getByRole("list", { name: "No answer yet" }).getByRole("button", { name: `Open Full blood count for ${low}` }).click();
      await heading(page).filter({ hasText: low }).waitFor();
      await row(normal).waitFor({ state: "detached" });
      expect("what was done, still held as sent", [await called.getAttribute("aria-pressed"), await called.isDisabled()], ["true", true]);
      await page.getByRole("button", { name: "Try again: mark it read" }).click();
      await page.getByRole("status").filter({ hasText: "Marked read: Full blood count. It is off everyone's list." }).filter({ hasText: `, at ${clinic}.` }).waitFor();
      await page.unroute(reviewCall);
      // Booked by the doctor, though the patient was never asked about texts.
      const { appointments } = await ok("reading the patient's appointments", clerk.get(`${API_URL}/patients/${patients[0]}/appointments`, { headers: as() })) as { appointments: { id: string; date: string; status: string; servicePoint: { name: string } }[] };
      const booked = appointments.filter(one => one.status === "booked");
      bookingId = booked[0]?.id ?? "";
      expect("booked once, in three days, at the clinic", booked.map(one => [one.date, one.servicePoint.name]), [[new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Nairobi" }).format(new Date(Date.now() + 3 * 86_400_000)), clinic]]);
      expect("one key, sent twice, and one for the other", [keys.length, keys[0] !== "" && keys[0] === keys[2], keys[1] !== keys[0]], [3, true, true]);
      await row(low).waitFor({ state: "detached" });
      expect("on the doctor's own list", (await toReview()).some(one => one.encounterId === visits[0]), false);
    });

    await step("Yours lists the tests the doctor ordered, counted; one not normal listed as still here is not marked read before its visit is read, nor while a read again fails with one from before the result known, needs what was done said once the visit's read says it closed, and marked read elsewhere first, it is refused, said, leaves the list, and offers nothing more to press", async () => {
      await page.getByRole("button", { name: "Yours", exact: true }).click();
      await row(here).getByText("Still here", { exact: true }).waitFor();
      const mine = await toReview();
      expect("the count, on the shown list", await page.getByRole("button", { name: `Yours ${mine.length}` }).getAttribute("aria-pressed"), "true");
      // The visit is read first without the result, as before it came out. Opened again, its read fails, as does the read's
      // one retry, with that one known. Read again, it has closed since the list was read: its answer plays that.
      let visitRead: "before" | "failing" | "closed" = "before";
      const visitCall = (url: URL) => /^\/encounters\/[\w-]+\/consultation$/.test(url.pathname);
      await page.route(visitCall, async (route) => {
        if (visitRead === "failing")
          return route.abort("connectionreset");
        const answered = await route.fetch();
        const read = await answered.json() as { encounter: object };
        return route.fulfill({ response: answered, json: visitRead === "before" ? { ...read, results: [] } : { ...read, encounter: { ...read.encounter, status: "closed" } } });
      });
      const openHere = page.getByRole("button", { name: `Open Malaria rapid test for ${here}` });
      await openHere.click();
      await heading(page).filter({ hasText: here }).waitFor();
      const notShown = page.getByText("This result is not shown to you here.", { exact: true });
      await notShown.waitFor();
      expect("marking it read, unseen", await markRead.isDisabled(), true);
      visitRead = "failing";
      const desks = page.getByRole("navigation", { name: "Your desks" });
      await desks.getByRole("link", { name: "Consultation" }).click();
      await page.waitForURL("**/consultation**");
      await desks.getByRole("link", { name: "Results to review" }).click();
      await page.waitForURL("**/results-to-review");
      await openHere.click();
      await heading(page).filter({ hasText: here }).waitFor();
      const unread = page.getByRole("alert").filter({ hasText: "The visit could not be read" });
      await unread.waitFor();
      expect("with the earlier read known: said not shown, and marking it read", [await notShown.count(), await markRead.isDisabled()], [0, true]);
      visitRead = "closed";
      await unread.getByRole("button", { name: "Try again" }).click();
      await page.getByText("What was done (needed: this result is not normal, and the patient has gone home)", { exact: true }).waitFor();
      await page.unroute(visitCall);
      await page.getByRole("region", { name: "The patient" }).getByText("Gone home", { exact: true }).waitFor();
      const sent = keys.length;
      await markRead.click();
      await page.getByText("Say what was done: this result is not normal, and the patient has gone home.", { exact: true }).waitFor();
      expect("marked read with nothing said", keys.length, sent);
      await page.getByRole("button", { name: "No action needed" }).click();
      const { resultId } = mine.find(one => one.encounterId === visits[2])!;
      await ok("marking it read at another computer", doctor.post(`${API_URL}/lab-results/${resultId}/reviewed`, { headers: as(), data: {} }), 201);
      await markRead.click();
      await page.getByRole("alert").filter({ hasText: "Not marked read" }).filter({ hasText: "This result has been reviewed already" }).waitFor();
      await row(here).waitFor({ state: "detached" });
      expect("anything left to press", await markRead.count(), 0);
    });

    // What is left, each part by those who can clear it, so one that cannot sign in stops no other.
    await step("no call-back is left booked: the front desk cancels it", async () => {
      if (bookingId)
        await ok("cancelling the call-back", clerk.post(`${API_URL}/appointments/${bookingId}/cancel`, { headers: as(), data: { reason: "Booked by pnpm flows" } }));
    }, { always: true });

    await step("no test is left to collect: the doctor who ordered them cancels them", async () => {
      for (const { item } of doctorIn ? orders : []) {
        const cancelled = await doctor.post(`${API_URL}/order-items/${item}/cancel`, { headers: as(), data: { reason: "Ordered by pnpm flows" } });
        // Refused once the blood is taken.
        expect("cancelling a test", [200, 409].includes(cancelled.status()), true);
      }
    }, { always: true });

    await step("no result is left unverified, and no specimen half done: the lab and its supervisor finish them", async () => {
      interface LabRow { encounterId: string }
      const atLab = async (who: APIRequestContext) => (await who.get(`${API_URL}/lab/worklist`, { headers: as() })).json() as Promise<{
        inLab: (LabRow & { id: string; tests: { orderItemId: string; result: unknown; analytes: { id: string; required: boolean; choices: string[] | null; range: { low: number | null } | null }[] }[] })[];
        toVerify: (LabRow & { id: string; hasCritical: boolean; told: unknown })[];
      }>;
      if (!labIn)
        return;
      for (const specimen of (await atLab(lab)).inLab.filter(one => visits.includes(one.encounterId))) {
        for (const test of specimen.tests.filter(test => !test.result))
          await ok("entering a result left out", lab.post(`${API_URL}/specimens/${specimen.id}/results`, { headers: as(), data: { orderItemId: test.orderItemId, values: test.analytes.filter(one => one.required).map(one => ({ analyteId: one.id, value: one.choices?.[0] ?? one.range?.low ?? 1 })) } }), 201);
      }
      if ((await atLab(lab)).toVerify.some(one => visits.includes(one.encounterId))) {
        const supervisor = await request.newContext();
        await apiSignIn(supervisor, seeded("labsupervisor"), SEED_PASSWORD);
        for (const result of (await atLab(supervisor)).toVerify.filter(one => visits.includes(one.encounterId)))
          await ok("verifying a result", supervisor.post(`${API_URL}/lab-results/${result.id}/verify`, { headers: as(), data: result.hasCritical && !result.told ? { told: { name: "Made up, by pnpm flows", how: "phone" } } : {} }));
        await supervisor.dispose();
      }
    }, { always: true });

    await step("the results are marked read, so no doctor's list keeps a made-up patient", async () => {
      if (!doctorIn)
        return;
      for (const one of (await toReview()).filter(one => visits.includes(one.encounterId)))
        await ok("marking a result read", doctor.post(`${API_URL}/lab-results/${one.resultId}/reviewed`, { headers: as(), data: { action: "no_action_needed" } }), 201);
      expect("results to review", (await toReview()).filter(one => visits.includes(one.encounterId)).length, 0);
    }, { always: true });

    await step("the charges and the fees are cancelled", async () => {
      const finance = await request.newContext();
      await apiSignIn(finance, seeded("finance"), SEED_PASSWORD);
      for (const visitId of visits) {
        const { charges } = await (await finance.get(`${API_URL}/encounters/${visitId}/charges`, { headers: { "x-facility-id": facilityId } })).json() as { charges: { id: string; cancelledAt: string | null }[] };
        for (const charge of charges.filter(standing => standing.cancelledAt === null))
          await ok("cancelling a charge", finance.post(`${API_URL}/charges/${charge.id}/cancel`, { headers: as(), data: { reason: "Charged by pnpm flows" } }));
      }
      await finance.dispose();
    }, { always: true });

    await step("the patients are taken out of the queues, and the visits closed, so no list keeps a made-up patient", async () => {
      for (const visitId of visits) {
        const visit = await (await clerk.get(`${API_URL}/encounters/${visitId}`, { headers: { "x-facility-id": facilityId } })).json() as { status: string; queue: { entryId: string; status: string; servicePointName: string } | null };
        if (visit.queue?.status === "serving")
          await ok("finishing with the patient", visit.queue.servicePointName === clinic
            ? doctor.post(`${API_URL}/queue-entries/${visit.queue.entryId}/finish`, { headers: as(), data: { comeBackWithResults: false } })
            : nurse.post(`${API_URL}/queue-entries/${visit.queue.entryId}/triage`, { headers: as(), data: { priority: "routine" } }));
        else if (visit.queue)
          await ok("taking the patient out of the queue", clerk.post(`${API_URL}/queue-entries/${visit.queue.entryId}/remove`, { headers: as(), data: { outcome: "cancelled" } }));
        if (visit.status === "open")
          await ok("closing the visit", clerk.post(`${API_URL}/encounters/${visitId}/close`, { headers: as() }));
      }
    }, { always: true });

    for (const one of [clerk, nurse, lab])
      await one.dispose();
    await context.close();
  },
};

const cancelFlow: Flow = {
  name: "cancel",
  about: "the doctor cancels a made-up patient's test not yet taken through a lost answer under one key, with why; a test the lab has taken says to ask the lab; a prescription is cancelled, and one cancelled elsewhere first is refused, said, and read again, though the doctor turned to another patient meanwhile",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    const familyName = `Flows${RUN}`;
    const name = `Subira ${familyName}`;
    // Another patient with the doctor, to turn to and back.
    const second = `Chiku ${familyName}`;
    const clinic = "General OPD";
    let facilityId = "";
    let visitId = "";
    let secondVisitId = "";
    let doctorIn = false;
    // The two prescriptions' numbers: the first is cancelled from another computer first, the second here.
    const numbers: string[] = [];
    const prescriptionIds: string[] = [];
    const as = () => ({ "x-facility-id": facilityId, "origin": APP_URL });
    const ok = async (what: string, sent: Promise<APIResponse>, status = 200) => {
      const answered = await sent;
      expect(what, answered.status(), status);
      return answered.json();
    };
    const clerk = await elsewhereAs("frontdesk");
    const doctor = context.request;
    interface Item { id: string; name: string; kind: string; status: string; cancellationReason: string | null }
    const ordersOf = async () => (await (await doctor.get(`${API_URL}/encounters/${visitId}/consultation`, { headers: as() })).json() as { orders: { id: string; prescription: { number: string; voided: boolean } | null; items: Item[] }[] }).orders;
    const tests = page.getByRole("list", { name: "Tests and procedures on this visit" });
    const testRow = (test: string) => tests.getByRole("listitem").filter({ hasText: test });
    const keys: string[] = [];
    page.on("request", (made) => {
      if (made.method() === "POST" && /^\/(order-items|prescriptions)\/[\w-]+\/cancel$/.test(new URL(made.url()).pathname))
        keys.push(made.headers()["idempotency-key"] ?? "");
    });
    const focusedText = () => page.evaluate(() => `${document.activeElement?.tagName} ${document.activeElement?.textContent ?? ""}`);

    await step("a made-up patient comes from triage with a blood count the lab has taken, a malaria test not yet taken, and two prescriptions; the doctor calls them in, another patient with them already", async () => {
      const { facilities } = await (await clerk.get(`${API_URL}/me/facilities`)).json() as { facilities: { id: string; name: string }[] };
      facilityId = facilities.find(facility => facility.name === "Sample Hospital")?.id ?? "";
      const nurse = await elsewhereAs("triage");
      const lab = await elsewhereAs("lab");
      const { servicePoints } = await (await nurse.get(`${API_URL}/service-points`, { headers: as() })).json() as { servicePoints: { id: string; name: string; kind: string }[] };
      const triagePoint = servicePoints.find(point => point.kind === "triage")?.id ?? "";
      const clinicId = servicePoints.find(point => point.name === clinic)?.id ?? "";
      const patient = (await ok("registering the patient", clerk.post(`${API_URL}/patients`, { headers: as(), data: { givenName: "Subira", familyName, sex: "female", dateOfBirth: "1994-05-30", noPhoneReason: "no_phone", noIdReason: "not_carried" } }), 201) as { id: string }).id;
      visitId = (await ok("opening the visit", clerk.post(`${API_URL}/encounters`, { headers: as(), data: { patientId: patient, kind: "opd" } }), 201) as { id: string }).id;
      const { entries } = await (await nurse.get(`${API_URL}/service-points/${triagePoint}/queue`, { headers: as() })).json() as { entries: { entryId: string; encounterId: string }[] };
      const entryId = entries.find(entry => entry.encounterId === visitId)?.entryId ?? "";
      await ok("calling the patient in at triage", nurse.post(`${API_URL}/queue-entries/${entryId}/serve`, { headers: as() }));
      await ok("the triage", nurse.post(`${API_URL}/queue-entries/${entryId}/triage`, { headers: as(), data: { complaint: "Flows: fever and aches", allergies: [{ noKnownAllergies: true }], priority: "routine", nextServicePointId: clinicId } }));
      const secondPatient = (await ok("registering the other patient", clerk.post(`${API_URL}/patients`, { headers: as(), data: { givenName: "Chiku", familyName, sex: "female", dateOfBirth: "1988-02-11", noPhoneReason: "no_phone", noIdReason: "not_carried" } }), 201) as { id: string }).id;
      secondVisitId = (await ok("opening the other visit", clerk.post(`${API_URL}/encounters`, { headers: as(), data: { patientId: secondPatient, kind: "opd" } }), 201) as { id: string }).id;
      const atTriage = await (await nurse.get(`${API_URL}/service-points/${triagePoint}/queue`, { headers: as() })).json() as { entries: { entryId: string; encounterId: string }[] };
      const secondEntry = atTriage.entries.find(entry => entry.encounterId === secondVisitId)?.entryId ?? "";
      await ok("calling the other patient in at triage", nurse.post(`${API_URL}/queue-entries/${secondEntry}/serve`, { headers: as() }));
      await ok("the other patient's triage", nurse.post(`${API_URL}/queue-entries/${secondEntry}/triage`, { headers: as(), data: { complaint: "Flows: a cough", allergies: [{ noKnownAllergies: true }], priority: "routine", nextServicePointId: clinicId } }));
      await nurse.dispose();
      await authRoom(1);
      await signInAs(page, seeded("doctor"), SEED_PASSWORD);
      doctorIn = true;
      await page.waitForURL("**/consultation**");
      const atClinic = await (await doctor.get(`${API_URL}/service-points/${clinicId}/queue`, { headers: as() })).json() as { entries: { entryId: string; encounterId: string }[] };
      const withDoctor = atClinic.entries.find(entry => entry.encounterId === secondVisitId)?.entryId ?? "";
      await ok("calling the other patient in at the clinic", doctor.post(`${API_URL}/queue-entries/${withDoctor}/serve`, { headers: as() }));
      const { tests: offered } = await (await doctor.get(`${API_URL}/lab-tests`, { headers: as() })).json() as { tests: { id: string; name: string }[] };
      const testId = (test: string) => offered.find(one => one.name === test)?.id ?? "";
      const count = await ok("ordering a blood count", doctor.post(`${API_URL}/encounters/${visitId}/orders`, { headers: as(), data: { items: [{ labTestId: testId("Full blood count") }] } }), 201) as { id: string };
      await ok("ordering a malaria test", doctor.post(`${API_URL}/encounters/${visitId}/orders`, { headers: as(), data: { items: [{ labTestId: testId("Malaria rapid test") }] } }), 201);
      await ok("taking the blood for the count", lab.post(`${API_URL}/orders/${count.id}/specimens`, { headers: as(), data: { specimenType: "blood" } }), 201);
      await lab.dispose();
      const { drugs } = await (await doctor.get(`${API_URL}/drugs?q=paracetamol`, { headers: as() })).json() as { drugs: { code: string }[] };
      const paracetamol = drugs.find(one => /"500 mg"/.test(JSON.stringify(one)))?.code ?? "";
      for (const days of [3, 5]) {
        const written = await ok("prescribing", doctor.post(`${API_URL}/encounters/${visitId}/prescriptions`, { headers: as(), data: { items: [{ drugCode: paracetamol, doseAmount: "2", frequency: "tds", durationDays: days }] } }), 201) as { id: string; prescription: { number: string } };
        prescriptionIds.push(written.id);
        numbers.push(written.prescription.number);
      }
      await page.getByRole("button", { name: new RegExp(`^${clinic}`) }).click();
      await page.getByRole("button", { name: `Call in ${name}` }).click();
      await heading(page).filter({ hasText: name }).waitFor();
    });

    await step("the test the lab has taken says to ask the lab, with nothing to cancel; the test not taken and each prescription offer to cancel", async () => {
      await testRow("Full blood count").getByText("Taken: ask the lab", { exact: true }).waitFor();
      expect("a cancel, on the test taken", await testRow("Full blood count").getByRole("button").count(), 0);
      await page.getByRole("button", { name: "Cancel Malaria rapid test" }).waitFor();
      for (const number of numbers)
        await page.getByRole("button", { name: `Cancel the prescription ${number}` }).waitFor();
    });

    await step("cancelling asks why, then words for Something else, and Keep it closes it with nothing sent, the keyboard back on the main button", async () => {
      await page.getByRole("button", { name: "Cancel Malaria rapid test" }).click();
      const asked = page.getByRole("heading", { name: "Cancel Malaria rapid test?" });
      await asked.waitFor();
      expect("the keyboard, at what is asked", await focused(asked), true);
      await page.getByText(`It leaves the lab's list. If ${name} holds a paper for it, take it back or cross it out.`, { exact: true }).waitFor();
      await page.getByRole("button", { name: "Cancel the test", exact: true }).click();
      await page.getByText("Say why it is cancelled.", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Something else" }).click();
      await page.getByRole("button", { name: "Cancel the test", exact: true }).click();
      await page.getByText("Say why, for Something else.", { exact: true }).waitFor();
      expect("the keyboard, at what must be said", await focused(page.getByLabel("Anything to add (needed for Something else)")), true);
      await page.getByRole("button", { name: "Keep it" }).click();
      await asked.waitFor({ state: "detached" });
      expect("the keyboard, back on the main button", /^BUTTON (?!Cancel|Keep)/.test(await focusedText()), true);
      expect("cancels sent", keys.length, 0);
    });

    await step("the test cancelled through a lost answer under one key: held as sent, then shown cancelled, with its reason kept", async () => {
      await page.getByRole("button", { name: "Cancel Malaria rapid test" }).click();
      const declined = page.getByRole("button", { name: "Patient declined or cannot pay" });
      expect("why, asked afresh", await declined.getAttribute("aria-pressed"), "false");
      await declined.click();
      await page.getByLabel("Anything to add (needed for Something else)").fill("Flows: will come back on payday");
      const cancelCall = (url: URL) => /^\/order-items\/[\w-]+\/cancel$/.test(url.pathname);
      let lost = false;
      await page.route(cancelCall, async (route) => {
        if (route.request().method() !== "POST" || lost)
          return route.continue();
        lost = true;
        const answered = await route.fetch();
        if (!answered.ok())
          return route.fulfill({ response: answered });
        await route.abort("connectionreset");
      });
      await page.getByRole("button", { name: "Cancel the test", exact: true }).click();
      await page.getByRole("alert").filter({ hasText: "No answer: the connection dropped" }).waitFor();
      expect("why, held as sent", [await declined.getAttribute("aria-pressed"), await declined.isDisabled()], ["true", true]);
      expect("Keep it, while only Try again goes on", await page.getByRole("button", { name: "Keep it" }).count(), 0);
      expect("another cancel opened meanwhile", await page.getByRole("button", { name: `Cancel the prescription ${numbers[0]}` }).isDisabled(), true);
      await page.getByRole("button", { name: "Try again: cancel the test" }).click();
      await page.getByRole("status").filter({ hasText: "Cancelled: Malaria rapid test. It is off the lab's list." }).waitFor();
      await page.unroute(cancelCall);
      expect("one key, sent twice", [keys.length, keys[0] !== "" && keys[0] === keys[1]], [2, true]);
      await testRow("Malaria rapid test").getByText(/^Cancelled/).waitFor();
      expect("a cancel, on the test cancelled", await testRow("Malaria rapid test").getByRole("button").count(), 0);
      const malaria = (await ordersOf()).flatMap(order => order.items).find(item => item.name === "Malaria rapid test");
      expect("the test, as the API keeps it", [malaria?.status, malaria?.cancellationReason], ["cancelled", "Patient declined or cannot pay: Flows: will come back on payday"]);
    });

    await step("one cancelled at another computer first is refused, said, and the cancel stays, the visit read again through a slow read and a failed one, no other cancel opened meanwhile, until it is read and shows it cancelled; then another is cancelled with why, and shows it, Earlier visits shut while it is asked", async () => {
      await ok("cancelling the first at another computer", doctor.post(`${API_URL}/prescriptions/${prescriptionIds[0]}/cancel`, { headers: as(), data: { reason: "Flows: cancelled elsewhere" } }));
      await page.getByRole("button", { name: `Cancel the prescription ${numbers[0]}` }).click();
      await page.getByRole("button", { name: "Duplicate" }).click();
      await page.getByRole("button", { name: "Cancel the prescription", exact: true }).click();
      await page.getByRole("alert").filter({ hasText: "Not cancelled" }).filter({ hasText: "Nothing on this prescription is left to cancel" }).waitFor();
      // Nothing is left to press but reading the visit again, which shows it cancelled.
      const readAgain = page.getByRole("button", { name: "Read the visit again" });
      const other = page.getByRole("button", { name: `Cancel the prescription ${numbers[1]}` });
      expect("the keyboard, what is left to press, and another cancel", [await focused(readAgain), await page.getByRole("button", { name: "Cancel the prescription", exact: true }).count(), await other.isDisabled()], [true, 0, true]);
      // Turned to another patient and back, the refusal gone with the screen: still only reading the visit again goes on.
      await page.getByRole("button", { name: new RegExp(`^${second}`) }).click();
      await heading(page).filter({ hasText: second }).waitFor();
      await page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
      await heading(page).filter({ hasText: name }).waitFor();
      await readAgain.waitFor();
      expect("back from another patient: Keep it, and another cancel", [await page.getByRole("button", { name: "Keep it" }).count(), await other.isDisabled()], [0, true]);
      // The read is slow, then fails, as does its one retry: the cancel stays, and nothing sends the patient on, until it is read.
      const asked = page.getByRole("heading", { name: `Cancel ${numbers[0]}?` });
      const readCall = (url: URL) => /^\/encounters\/[\w-]+\/consultation$/.test(url.pathname);
      let answer!: () => void;
      const slow = new Promise<void>(resolve => (answer = resolve));
      let reads: "slow" | "failing" | "through" = "slow";
      await page.route(readCall, async (route) => {
        if (reads === "slow")
          await slow;
        return reads === "through" ? route.continue() : route.abort("connectionreset");
      });
      await readAgain.click();
      const reading = page.getByRole("button", { name: "Reading the visit…" });
      await reading.waitFor();
      expect("while it is read: pressed again, the cancel, and another cancel", [await reading.isDisabled(), await asked.count(), await other.isDisabled()], [true, 1, true]);
      reads = "failing";
      answer();
      const unread = page.getByRole("alert").filter({ hasText: "The visit could not be read" });
      await unread.waitFor();
      expect("the read failed: the cancel, the keyboard on reading again, and another cancel", [await asked.count(), await focused(readAgain), await other.isDisabled()], [1, true, true]);
      reads = "through";
      await readAgain.click();
      await asked.waitFor({ state: "detached" });
      await page.unroute(readCall);
      await page.getByRole("button", { name: `Cancel the prescription ${numbers[0]}` }).waitFor({ state: "detached" });

      await other.click();
      await page.getByRole("heading", { name: `Cancel ${numbers[1]}?` }).waitFor();
      expect("Earlier visits, while a cancel is asked", await page.getByRole("button", { name: "Earlier visits" }).isDisabled(), true);
      await page.getByText(`If ${name} holds the paper, take it back or cross it out: a pharmacy that checks it sees it withdrawn. Write a new one before you send the patient on.`, { exact: true }).waitFor();
      await page.getByRole("button", { name: "Out of stock or switched" }).click();
      await page.getByRole("button", { name: "Cancel the prescription", exact: true }).click();
      await page.getByRole("status").filter({ hasText: `Cancelled: ${numbers[1]}. Its paper shows it withdrawn.` }).waitFor();
      expect("the cancel, on the prescription cancelled", await other.count(), 0);
      const withdrawn = (await ordersOf()).find(order => order.id === prescriptionIds[1]);
      expect("the prescription, as the API keeps it", [withdrawn?.prescription?.voided, withdrawn?.items[0]?.cancellationReason], [true, "Out of stock or switched"]);
    });

    // What is left, each part by those who can clear it, so one that cannot sign in stops no other.
    await step("no test is left to collect and no prescription to fill: the doctor cancels them", async () => {
      for (const order of doctorIn ? await ordersOf() : []) {
        if (order.prescription && !order.prescription.voided)
          await ok("cancelling a prescription", doctor.post(`${API_URL}/prescriptions/${order.id}/cancel`, { headers: as(), data: { reason: "Written by pnpm flows" } }));
        for (const item of order.prescription ? [] : order.items.filter(one => one.status === "ordered"))
          await ok("cancelling a test", doctor.post(`${API_URL}/order-items/${item.id}/cancel`, { headers: as(), data: { reason: "Ordered by pnpm flows" } }));
      }
    }, { always: true });

    await step("the blood taken is given a result, which the lab's supervisor verifies and the doctor marks read", async () => {
      if (!visitId)
        return;
      const lab = await elsewhereAs("lab");
      const supervisor = await elsewhereAs("labsupervisor");
      interface Listed { id: string; encounterId: string; tests: { orderItemId: string; result: unknown; analytes: { id: string; required: boolean; choices: string[] | null; range: { low: number | null } | null }[] }[] }
      const worklist = async (who: APIRequestContext) => (await who.get(`${API_URL}/lab/worklist`, { headers: as() })).json() as Promise<{ inLab: Listed[]; toVerify: { id: string; encounterId: string }[] }>;
      for (const specimen of (await worklist(lab)).inLab.filter(one => one.encounterId === visitId)) {
        for (const test of specimen.tests.filter(one => !one.result))
          await ok("entering a result", lab.post(`${API_URL}/specimens/${specimen.id}/results`, { headers: as(), data: { orderItemId: test.orderItemId, values: test.analytes.filter(one => one.required).map(one => ({ analyteId: one.id, value: one.choices?.[0] ?? one.range?.low ?? 1 })) } }), 201);
      }
      for (const result of (await worklist(supervisor)).toVerify.filter(one => one.encounterId === visitId))
        await ok("verifying a result", supervisor.post(`${API_URL}/lab-results/${result.id}/verify`, { headers: as(), data: {} }));
      if (doctorIn) {
        for (const unread of (await unreadOf(doctor, as())).filter(one => one.encounterId === visitId))
          await ok("marking it read", doctor.post(`${API_URL}/lab-results/${unread.resultId}/reviewed`, { headers: as(), data: { action: "no_action_needed" } }), 201);
      }
      await lab.dispose();
      await supervisor.dispose();
    }, { always: true });

    await step("the charges and the fees are cancelled, the patients are finished with, and the visits closed", async () => {
      const finance = await elsewhereAs("finance");
      for (const each of [visitId, secondVisitId].filter(Boolean)) {
        const { charges } = await (await finance.get(`${API_URL}/encounters/${each}/charges`, { headers: as() })).json() as { charges: { id: string; cancelledAt: string | null }[] };
        for (const charge of charges.filter(standing => standing.cancelledAt === null))
          await ok("cancelling a charge", finance.post(`${API_URL}/charges/${charge.id}/cancel`, { headers: as(), data: { reason: "Charged by pnpm flows" } }));
        const visit = await (await clerk.get(`${API_URL}/encounters/${each}`, { headers: as() })).json() as { status: string; queue: { entryId: string; status: string } | null };
        if (visit.queue?.status === "serving" && doctorIn)
          await ok("finishing with the patient", doctor.post(`${API_URL}/queue-entries/${visit.queue.entryId}/finish`, { headers: as(), data: { comeBackWithResults: false } }));
        // Called in at triage, and the triage failed: it ends with no clinic named, which joins no queue. Only a waiting patient is taken out.
        else if (visit.queue?.status === "serving")
          await endTriage(visit.queue.entryId, as());
        else if (visit.queue)
          await ok("taking the patient out of the queue", clerk.post(`${API_URL}/queue-entries/${visit.queue.entryId}/remove`, { headers: as(), data: { outcome: "cancelled" } }));
        if (visit.status === "open")
          await ok("closing the visit", clerk.post(`${API_URL}/encounters/${each}/close`, { headers: as() }));
      }
      await finance.dispose();
    }, { always: true });

    await clerk.dispose();
    await context.close();
  },
};

const glassFlow: Flow = {
  name: "break-glass",
  about: "the doctor sees a locked patient's records only as private, by count and day, today's and an earlier visit's; opening them asks why, then words for Other, and Do not open them sends nothing; opened through a lost answer under one key, they show, with until when, and the reason is kept for the review; the earlier visit read before is read again, not opened again; reloaded, the page learns the opening again; a later read saying it is gone ends it, though no screen shows that read; once it lapses, what it showed goes, whether the doctor had left the screen or stayed on it",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    const familyName = `Flows${RUN}`;
    const name = `Faraji ${familyName}`;
    const clinic = "General OPD";
    const complaint = "Flows: chest pain since the morning";
    const earlierComplaint = "Flows: a cough for a week";
    let facilityId = "";
    let patientId = "";
    let earlierId = "";
    let visitId = "";
    let doctorIn = false;
    const as = () => ({ "x-facility-id": facilityId, "origin": APP_URL });
    const ok = async (what: string, sent: Promise<APIResponse>, status = 200) => {
      const answered = await sent;
      expect(what, answered.status(), status);
      return answered.json();
    };
    const clerk = await elsewhereAs("frontdesk");
    const admin = await elsewhereAs("admin");
    const doctor = context.request;
    interface Granted { id: string; patient: { id: string }; reason: string; expiresAt: string; encounterId: string | null; patientLocked: boolean; review: unknown }
    const grantsOf = async () => ((await (await admin.get(`${API_URL}/break-glass`, { headers: as() })).json()) as { breakGlass: Granted[] }).breakGlass.filter(grant => grant.patient.id === patientId);
    const keys: string[] = [];
    page.on("request", (made) => {
      if (made.method() === "POST" && /^\/patients\/[\w-]+\/break-glass$/.test(new URL(made.url()).pathname))
        keys.push(made.headers()["idempotency-key"] ?? "");
    });
    const focusedText = () => page.evaluate(() => `${document.activeElement?.tagName} ${document.activeElement?.textContent ?? ""}`);
    const box = page.getByRole("heading", { name: /^\d+ records? (?:is|are) private$/ });
    const press = page.getByRole("button", { name: "Open the private records for this visit" });
    const readCall = (url: URL) => /^\/encounters\/[\w-]+\/consultation$/.test(url.pathname);
    // The opening's answer says it lapses this soon, though the API keeps it for longer: the last step sees what it showed go.
    const LAPSE_IN_MS = 30_000;
    let lapsesAt = "";

    await step("a made-up patient whose whole record is locked comes from triage; the doctor sees what is private by its count and day, and not the triage", async () => {
      const { facilities } = await (await clerk.get(`${API_URL}/me/facilities`)).json() as { facilities: { id: string; name: string }[] };
      facilityId = facilities.find(facility => facility.name === "Sample Hospital")?.id ?? "";
      const nurse = await elsewhereAs("triage");
      const { servicePoints } = await (await nurse.get(`${API_URL}/service-points`, { headers: as() })).json() as { servicePoints: { id: string; name: string; kind: string }[] };
      const triagePoint = servicePoints.find(point => point.kind === "triage")?.id ?? "";
      const clinicId = servicePoints.find(point => point.name === clinic)?.id ?? "";
      patientId = (await ok("registering the patient", clerk.post(`${API_URL}/patients`, { headers: as(), data: { givenName: "Faraji", familyName, sex: "male", dateOfBirth: "1981-02-11", noPhoneReason: "no_phone", noIdReason: "not_carried" } }), 201) as { id: string }).id;
      const triage = async (visit: string, data: object) => {
        const { entries } = await (await nurse.get(`${API_URL}/service-points/${triagePoint}/queue`, { headers: as() })).json() as { entries: { entryId: string; encounterId: string }[] };
        const entryId = entries.find(entry => entry.encounterId === visit)?.entryId ?? "";
        await ok("calling the patient in at triage", nurse.post(`${API_URL}/queue-entries/${entryId}/serve`, { headers: as() }));
        await ok("the triage", nurse.post(`${API_URL}/queue-entries/${entryId}/triage`, { headers: as(), data: { allergies: [{ noKnownAllergies: true }], priority: "routine", ...data } }));
      };
      // An earlier visit, ended at triage with no clinic named, and closed.
      earlierId = (await ok("opening an earlier visit", clerk.post(`${API_URL}/encounters`, { headers: as(), data: { patientId, kind: "opd" } }), 201) as { id: string }).id;
      await triage(earlierId, { complaint: earlierComplaint });
      await ok("closing the earlier visit", clerk.post(`${API_URL}/encounters/${earlierId}/close`, { headers: as() }));
      visitId = (await ok("opening the visit", clerk.post(`${API_URL}/encounters`, { headers: as(), data: { patientId, kind: "opd" } }), 201) as { id: string }).id;
      await triage(visitId, { complaint, nextServicePointId: clinicId });
      await nurse.dispose();
      await ok("locking the record of a known person", admin.put(`${API_URL}/patients/${patientId}/record-lock`, { headers: as(), data: { recordLock: "known_person", reason: "Flows: a known person" } }));
      await authRoom(1);
      await signInAs(page, seeded("doctor"), SEED_PASSWORD);
      doctorIn = true;
      await page.waitForURL("**/consultation**");
      await page.getByRole("button", { name: new RegExp(`^${clinic}`) }).click();
      await page.getByRole("button", { name: `Call in ${name}` }).click();
      await heading(page).filter({ hasText: name }).waitFor();
      await box.waitFor();
      await page.getByText("Today. Only staff given access see them.", { exact: true }).waitFor();
      expect("the complaint, shown", await page.getByText(complaint).count(), 0);
    });

    await step("the earlier visit shows only what is private too, by its count and day, with a way to open them", async () => {
      await page.getByRole("button", { name: "Earlier visits" }).click();
      await page.getByRole("button", { name: /^Open the visit: / }).click();
      await box.waitFor();
      await page.getByRole("button", { name: "Open them" }).waitFor();
      expect("the earlier complaint, shown", await page.getByText(earlierComplaint).count(), 0);
      await page.getByRole("button", { name: "Back to today's visit" }).click();
      await page.getByRole("button", { name: "Earlier visits" }).waitFor();
    });

    await step("opening them asks why, then words for Other, and Do not open them shuts it with nothing sent, the keyboard back on the main button", async () => {
      await page.getByRole("button", { name: "Open them" }).click();
      await press.waitFor();
      expect("the keyboard, at what is asked", await focused(box), true);
      await page.getByRole("note").filter({ hasText: `Open them only if you need them to treat ${name} now.` }).waitFor();
      await press.click();
      await page.getByText("Say why you need them now.", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Other", exact: true }).click();
      await press.click();
      await page.getByText("Say why, for Other.", { exact: true }).waitFor();
      expect("the keyboard, at what must be said", await focused(page.getByLabel("Anything to add (needed for Other)")), true);
      await page.getByRole("button", { name: "Do not open them" }).click();
      await press.waitFor({ state: "detached" });
      await page.getByRole("button", { name: "Open them" }).waitFor();
      expect("the keyboard, back on the main button", /^BUTTON (?!Open|Do not)/.test(await focusedText()), true);
      expect("openings sent", keys.length, 0);
    });

    await step("opened through a lost answer under one key: held as sent, then the triage shows, with until when, and the reason is kept for the review", async () => {
      await page.getByRole("button", { name: "Open them" }).click();
      const unconscious = page.getByRole("button", { name: "Unconscious or cannot say" });
      expect("why, asked afresh", await unconscious.getAttribute("aria-pressed"), "false");
      await unconscious.click();
      await page.getByLabel("Anything to add (needed for Other)").fill("Flows: found collapsed, on what medicines?");
      const glassCall = (url: URL) => /^\/patients\/[\w-]+\/break-glass$/.test(url.pathname);
      let lost = false;
      await page.route(glassCall, async (route) => {
        if (route.request().method() !== "POST")
          return route.continue();
        const answered = await route.fetch();
        if (!answered.ok())
          return route.fulfill({ response: answered });
        if (!lost) {
          lost = true;
          return route.abort("connectionreset");
        }
        lapsesAt = new Date(Date.now() + LAPSE_IN_MS).toISOString();
        return route.fulfill({ response: answered, json: { ...await answered.json() as object, expiresAt: lapsesAt } });
      });
      await press.click();
      await page.getByRole("alert").filter({ hasText: "No answer: the connection dropped" }).waitFor();
      expect("why, held as sent", [await unconscious.getAttribute("aria-pressed"), await unconscious.isDisabled()], ["true", true]);
      expect("Do not open them, while only Try again goes on", await page.getByRole("button", { name: "Do not open them" }).count(), 0);
      // The visit, read again once they are opened, fails, as does the read's one retry: it is said, and read again without opening them again.
      let readFailing = true;
      await page.route(readCall, async route => (readFailing ? route.abort("connectionreset") : route.continue()));
      // Until when is the retry's answer's, so the screen is waited on only once that answer is in.
      const retried = page.waitForResponse(answer => glassCall(new URL(answer.url())) && answer.request().method() === "POST");
      await page.getByRole("button", { name: "Try again: open the private records" }).click();
      await retried;
      const [grant] = await grantsOf();
      const until = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Nairobi", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(lapsesAt));
      await page.getByRole("status").filter({ hasText: `Private records open to you until ${until}, or until this visit closes. Each one you read is recorded.` }).waitFor();
      await page.unroute(glassCall);
      expect("one key, sent twice", [keys.length, keys[0] !== "" && keys[0] === keys[1]], [2, true]);
      const notRead = page.getByRole("alert").filter({ hasText: "Opened for you, but not read yet" });
      await notRead.waitFor();
      readFailing = false;
      expect("opening them again, while they are open", await page.getByRole("button", { name: "Open them" }).count(), 0);
      expect("the keyboard, back on the main button", /^BUTTON (?!Open|Do not|Try again: open|Read them)/.test(await focusedText()), true);
      await notRead.getByRole("button", { name: "Read them again" }).click();
      await page.getByText(complaint).first().waitFor();
      await page.unroute(readCall);
      await notRead.waitFor({ state: "detached" });
      await box.waitFor({ state: "detached" });
      expect("the keyboard, back on the main button once they are read", /^BUTTON (?!Open|Do not|Try again: open|Read them)/.test(await focusedText()), true);
      expect("the opening, as the API keeps it", [(await grantsOf()).length, grant?.reason, grant?.encounterId, grant?.patientLocked], [1, "Unconscious or cannot say: Flows: found collapsed, on what medicines?", visitId, true]);
    });

    const earlierCall = (url: URL) => url.pathname === `/encounters/${earlierId}/consultation`;

    await step("the earlier visit, read before they were opened and not read again for a dropped connection, offers to read it again, not to open them again; read again, it shows them", async () => {
      await page.route(earlierCall, route => route.abort("connectionreset"));
      await page.getByRole("button", { name: "Earlier visits" }).click();
      await page.getByRole("button", { name: /^Open the visit: / }).click();
      await page.getByRole("alert").filter({ hasText: "What is below was read before." }).waitFor();
      const readEarlier = page.getByRole("button", { name: "Read them again" });
      expect("opening them again, from what was read before", [await page.getByRole("button", { name: "Open them" }).count(), await readEarlier.isEnabled()], [0, true]);
      await page.unroute(earlierCall);
      await readEarlier.click();
      await page.getByText(earlierComplaint).waitFor();
      expect("openings sent", keys.length, 2);
      await page.getByRole("button", { name: "Back to today's visit" }).click();
      await page.getByText(complaint).first().waitFor();
    });

    await step("reloaded while they are open, the page learns the opening again from the visit's read: they show, with until when", async () => {
      // Each read gives the opening's end as its answer did, though the API keeps it for longer.
      await page.route(readCall, async (route) => {
        const answered = await route.fetch();
        const read = await answered.json() as { breakGlass: { expiresAt: string } | null };
        return route.fulfill({ response: answered, json: read.breakGlass ? { ...read, breakGlass: { ...read.breakGlass, expiresAt: lapsesAt } } : read });
      });
      await page.reload();
      await heading(page).filter({ hasText: name }).waitFor();
      await page.getByText(complaint).first().waitFor();
      const until = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Nairobi", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(lapsesAt));
      await page.getByRole("status").filter({ hasText: `Private records open to you until ${until}, or until this visit closes. Each one you read is recorded.` }).waitFor();
    });

    await step("a read of the earlier visit that answers once the doctor is back, saying they are no longer open to the doctor, ends the opening though no screen shows it: today's visit is read again", async () => {
      // Its answer is held, and then says what the API says once an opening has ended: the reader has none.
      let answerEarlier!: () => void;
      const earlierHeld = new Promise<void>(resolve => (answerEarlier = resolve));
      await page.route(earlierCall, async (route) => {
        await earlierHeld;
        const answered = await route.fetch();
        return route.fulfill({ response: answered, json: { ...await answered.json() as object, breakGlass: null } });
      });
      await page.getByRole("button", { name: "Earlier visits" }).click();
      const earlierSent = page.waitForRequest(made => earlierCall(new URL(made.url())));
      await page.getByRole("button", { name: /^Open the visit: / }).click();
      await earlierSent;
      await page.getByRole("button", { name: "Back to today's visit" }).click();
      await page.getByText(complaint).first().waitFor();
      const todayRead = page.waitForResponse(answer => new URL(answer.url()).pathname === `/encounters/${visitId}/consultation`, { timeout: 10_000 });
      answerEarlier();
      await todayRead;
      // The API's opening stands, so the read again shows the triage, and when it ends.
      await page.getByText(complaint).first().waitFor();
      await page.getByRole("status").filter({ hasText: /^Private records open to you until/ }).waitFor();
      await page.unroute(earlierCall);
    });

    await step("once the opening lapses, what it showed goes, though the doctor had left for another screen: back with the patient, nothing opened shows before the visit is read again", async () => {
      expect("time left before it lapses, to leave the screen first", new Date(lapsesAt).getTime() - Date.now() > 2_000, true);
      const desks = page.getByRole("navigation", { name: "Your desks" });
      await desks.getByRole("link", { name: "Results to review" }).click();
      await page.waitForURL("**/results-to-review");
      await page.waitForTimeout(Math.max(0, new Date(lapsesAt).getTime() + 3_000 - Date.now()));
      let answer!: () => void;
      const held = new Promise<void>(resolve => (answer = resolve));
      await page.route(readCall, async (route) => {
        await held;
        await route.continue();
      });
      await desks.getByRole("link", { name: "Consultation" }).click();
      await heading(page).filter({ hasText: name }).waitFor();
      await page.getByText("Opening the record…", { exact: true }).waitFor();
      expect("what the opening showed, before the visit is read again", [await page.getByText(complaint).count(), await page.getByText(/^Private records open to you/).count()], [0, 0]);
      answer();
      // The API's opening stands for longer than its answer said, so the read again still shows the triage.
      await page.getByText(complaint).first().waitFor();
      await page.unroute(readCall);
    });

    await step("once an opening lapses with the consultation open and nothing pressed, what it showed goes, and the visit is read again", async () => {
      // Reloaded, the page learns the opening again from the visit's read, which says it lapses soon.
      const soon = new Date(Date.now() + 15_000).toISOString();
      await page.route(readCall, async (route) => {
        const answered = await route.fetch();
        const read = await answered.json() as { breakGlass: { expiresAt: string } | null };
        return route.fulfill({ response: answered, json: read.breakGlass ? { ...read, breakGlass: { ...read.breakGlass, expiresAt: soon } } : read });
      });
      await page.reload();
      await heading(page).filter({ hasText: name }).waitFor();
      await page.getByText(complaint).first().waitFor();
      // What is read once it lapses is held, to see the screen meanwhile, then answered as the API answers it.
      let answer!: () => void;
      const held = new Promise<void>(resolve => (answer = resolve));
      await page.unroute(readCall);
      await page.route(readCall, async (route) => {
        await held;
        await route.continue();
      });
      await page.getByText("Opening the record…", { exact: true }).waitFor({ timeout: new Date(soon).getTime() - Date.now() + 10_000 });
      expect("what the opening showed, once it lapsed", [await page.getByText(complaint).count(), await page.getByText(/^Private records open to you/).count()], [0, 0]);
      answer();
      await page.getByText(complaint).first().waitFor();
      await page.unroute(readCall);
    });

    // What is left, each part by those who can clear it, so one that cannot sign in stops no other.
    await step("the administrator reviews the opening and unlocks the record", async () => {
      if (!patientId)
        return;
      for (const grant of (await grantsOf()).filter(one => one.review === null))
        await ok("reviewing the opening", admin.post(`${API_URL}/break-glass/${grant.id}/review`, { headers: as(), data: {} }));
      await ok("unlocking the record", admin.put(`${API_URL}/patients/${patientId}/record-lock`, { headers: as(), data: { recordLock: null, reason: "Flows: done with" } }));
      await admin.dispose();
    }, { always: true });

    await step("the fees are cancelled, the patient is finished with, and the visits closed", async () => {
      const visits = [earlierId, visitId].filter(Boolean);
      if (visits.length === 0)
        return;
      const finance = await elsewhereAs("finance");
      for (const id of visits) {
        const { charges } = await (await finance.get(`${API_URL}/encounters/${id}/charges`, { headers: as() })).json() as { charges: { id: string; cancelledAt: string | null }[] };
        for (const charge of charges.filter(standing => standing.cancelledAt === null))
          await ok("cancelling a charge", finance.post(`${API_URL}/charges/${charge.id}/cancel`, { headers: as(), data: { reason: "Charged by pnpm flows" } }));
      }
      await finance.dispose();
      for (const id of visits) {
        const visit = await (await clerk.get(`${API_URL}/encounters/${id}`, { headers: as() })).json() as { status: string; queue: { entryId: string; status: string } | null };
        if (visit.queue?.status === "serving" && doctorIn && id === visitId)
          await ok("finishing with the patient", doctor.post(`${API_URL}/queue-entries/${visit.queue.entryId}/finish`, { headers: as(), data: { comeBackWithResults: false } }));
        // Called in at triage, and the triage failed: it ends with no clinic named, which joins no queue. Only a waiting patient is taken out.
        else if (visit.queue?.status === "serving")
          await endTriage(visit.queue.entryId, as());
        else if (visit.queue)
          await ok("taking the patient out of the queue", clerk.post(`${API_URL}/queue-entries/${visit.queue.entryId}/remove`, { headers: as(), data: { outcome: "cancelled" } }));
        if (visit.status === "open")
          await ok("closing the visit", clerk.post(`${API_URL}/encounters/${id}/close`, { headers: as() }));
      }
      await clerk.dispose();
    }, { always: true });
  },
};

const pharmacyFlow: Flow = {
  name: "pharmacy",
  about: "the pharmacist opens a made-up patient's prescription, chooses what to give it from, hears the price, prepares part of it through a lost answer and hands it over not paid, marks the rest not supplied, hands a controlled drug over before a witness, cancels another's preparation, is refused what the shelf or another desk does not allow, and a technician is told what a pharmacist prepares",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    // The front desk, triage and the doctor, at other computers: they send made-up patients to the pharmacy.
    let clerk!: APIRequestContext;
    let nurse!: APIRequestContext;
    let doctor!: APIRequestContext;
    const familyName = `Flows${RUN}`;
    const [first, second, third, fourth, fifth] = ["Rehema", "Salim", "Tabitha", "Njoki", "Zuhura"].map(name => `${name} ${familyName}`) as [string, string, string, string, string];
    const clinic = "General OPD";
    const visits: string[] = [];
    const orders: string[] = [];
    let facilityId = "";
    let doctorIn = false;
    let pharmacistIn = false;
    const as = () => ({ "x-facility-id": facilityId, "origin": APP_URL });
    async function ok(what: string, sent: Promise<APIResponse>, status = 200): Promise<APIResponse> {
      const answered = await sent;
      expect(`${what}${answered.status() === status ? "" : `: ${await answered.text()}`}`, answered.status(), status);
      return answered;
    }

    // What the page sends and opens.
    const sentTo = (pattern: RegExp) => {
      const keys: string[] = [];
      page.on("request", (sent) => {
        if (sent.method() === "POST" && pattern.test(new URL(sent.url()).pathname))
          keys.push(sent.headers()["idempotency-key"] ?? "");
      });
      return keys;
    };
    const prepareKeys = sentTo(/^\/dispenses$/);
    const priced = sentTo(/^\/dispenses\/quote$/);
    const handOverKeys = sentTo(/^\/dispenses\/[\w-]+\/hand-over$/);
    const cancelKeys = sentTo(/^\/dispenses\/[\w-]+\/cancel$/);
    const notSuppliedKeys = sentTo(/^\/order-items\/[\w-]+\/not-supplied$/);
    const opened: string[] = [];
    page.on("request", (sent) => {
      const found = /^\/pharmacy\/prescriptions\/([\w-]+)$/.exec(new URL(sent.url()).pathname);
      if (found)
        opened.push(found[1]!);
    });
    const oneKeyTwice = (keys: string[]) => [keys.length, keys[0] !== "" && keys[0] === keys[1]];

    /** The writes sent on from here: one still under way when a step fails may yet be done, so the clean-up waits for it. */
    const underWay: Promise<unknown>[] = [];

    /** Loses the answer to the next write to `pattern`, which the API does: gives the function that ends it. */
    async function loseAnswer(pattern: RegExp): Promise<() => Promise<void>> {
      const call = (url: URL) => pattern.test(url.pathname);
      let lost = false;
      await page.route(call, async (route) => {
        if (route.request().method() !== "POST" || lost)
          return route.continue();
        lost = true;
        const fetched = route.fetch();
        underWay.push(fetched);
        const answered = await fetched;
        if (!answered.ok())
          return route.fulfill({ response: answered });
        await route.abort("connectionreset");
      });
      return () => page.unroute(call);
    }

    /** Holds the next write to `pattern` before it is sent, until the function it gives is called. */
    async function hold(pattern: RegExp): Promise<() => Promise<void>> {
      const call = (url: URL) => pattern.test(url.pathname);
      let go = () => {};
      const released = new Promise<void>((resolve) => {
        go = resolve;
      });
      await page.route(call, async (route) => {
        if (route.request().method() === "POST")
          await released;
        await route.continue().catch(() => {});
      });
      return async () => {
        const answered = page.waitForResponse(response => response.request().method() === "POST" && pattern.test(new URL(response.url()).pathname));
        go();
        await answered;
        await page.unroute(call);
        // What the page does with the answer, it does at once.
        await page.waitForTimeout(500);
      };
    }

    /** Refuses writes to `pattern` as the API would, with nothing done, until the function it gives is called. */
    async function refuse(pattern: RegExp, refusal: { code: string; message: string; line?: number }, until: Promise<void> = Promise.resolve()): Promise<() => Promise<void>> {
      const call = (url: URL) => pattern.test(url.pathname);
      await page.route(call, async (route) => {
        if (route.request().method() !== "POST")
          return route.continue();
        await until;
        await route.fulfill({ status: 409, headers: { "access-control-allow-origin": APP_URL, "access-control-allow-credentials": "true" }, json: refusal });
      });
      return () => page.unroute(call);
    }
    const emptied = { message: "Line 1: The store does not hold that much of it in date", code: "not_enough_stock", line: 1 };

    interface Medicine { orderItemId: string; description: string; prepared: boolean; products: { stockItemId: string; code: string; name: string; onHand: number }[] }
    const prescriptionOf = async (index: number) => (await (await ok("reading the prescription", context.request.get(`${API_URL}/pharmacy/prescriptions/${orders[index]}`, { headers: as() }))).json() as { medicines: Medicine[] }).medicines;
    interface Prepared { id: string; orderId: string; status: string; lines: { id: string; name: string; quantity: number; batches: { batchNumber: string; quantity: number }[] }[] }
    const preparedNow = async (index: number) => (await (await context.request.get(`${API_URL}/pharmacy/worklist`, { headers: as() })).json() as { prepared: Prepared[] }).prepared.filter(dispense => dispense.orderId === orders[index]);
    /** What was handed over from here, for the clean-up to take back. */
    const handedOver: { id: string; quantity: number }[] = [];
    const work = page.getByRole("region", { name: "The pharmacy's work" });
    const panel = page.getByRole("region", { name: "The patient" });
    const section = (medicine: RegExp) => panel.getByRole("region", { name: medicine });
    const done = (text: string) => panel.getByRole("status").filter({ hasText: text });
    const noAnswer = () => page.getByRole("alert").filter({ hasText: "No answer: the connection dropped" }).waitFor();
    const open = async (name: string) => {
      await page.getByRole("button", { name: `Open the prescription for ${name}` }).first().click();
      await heading(page).filter({ hasText: name }).waitFor();
    };
    /** Goes to the Stock desk and back: the pharmacy's desk opens again with nothing chosen. */
    const toStockAndBack = async () => {
      await page.locator("header").getByRole("link", { name: "Stock" }).click();
      await page.waitForURL(url => url.pathname === "/stock");
      await page.locator("header").getByRole("link", { name: "Pharmacy" }).click();
      await page.waitForURL(url => url.pathname === "/pharmacy");
      await work.waitFor();
    };
    /** Opens the patient whose prescription nothing is done with here, read and shown: what is read after is not its. */
    const openFourth = async () => {
      await open(fourth);
      await section(/^Morphine/).waitFor();
    };
    /** The panel lists the batches the API took each medicine from, and how many from each. */
    const showsBatches = async (dispense: Prepared) => {
      for (const batch of dispense.lines.flatMap(line => line.batches))
        await panel.getByText(new RegExp(`^${batch.batchNumber} · expires .+: ${batch.quantity} tablets?$`)).waitFor();
    };
    const AL = /^Artemether/;
    const PCM = /^Paracetamol 500 mg/;

    await step("the front desk and triage send made-up patients to the clinic, and the doctor prescribes for them", async () => {
      clerk = await elsewhereAs("frontdesk");
      const { facilities } = await (await clerk.get(`${API_URL}/me/facilities`)).json() as { facilities: { id: string; name: string }[] };
      facilityId = facilities.find(facility => facility.name === "Sample Hospital")?.id ?? "";
      nurse = await elsewhereAs("triage");
      doctor = await elsewhereAs("doctor");
      doctorIn = true;
      const { servicePoints } = await (await nurse.get(`${API_URL}/service-points`, { headers: as() })).json() as { servicePoints: { id: string; name: string; kind: string }[] };
      const triagePoint = servicePoints.find(point => point.kind === "triage")?.id ?? "";
      const clinicId = servicePoints.find(point => point.name === clinic)?.id ?? "";
      const entryOf = async (who: APIRequestContext, point: string, visitId: string) => (await (await who.get(`${API_URL}/service-points/${point}/queue`, { headers: as() })).json() as { entries: { entryId: string; encounterId: string }[] }).entries.find(entry => entry.encounterId === visitId)?.entryId ?? "";
      const drug = async (q: string, wanted: RegExp) => {
        const { drugs } = await (await doctor.get(`${API_URL}/drugs?q=${encodeURIComponent(q)}`, { headers: as() })).json() as { drugs: { code: string }[] };
        const found = drugs.find(one => wanted.test(JSON.stringify(one)))?.code;
        if (!found)
          throw new Error(`the drug catalogue has no ${q}: seed the development database again`);
        return found;
      };
      const coartem = await drug("artemether", /20 mg\/120 mg/);
      const paracetamol = await drug("paracetamol", /"500 mg"/);
      const suspension = await drug("paracetamol", /suspension/i);
      const morphine = await drug("morphine", /Morphine/);
      const prescribed = [
        [{ drugCode: coartem, doseAmount: "4", frequency: "bd", durationDays: 3, instructions: "Take with food or milk." }, { drugCode: paracetamol, doseAmount: "2", frequency: "tds", durationDays: 3 }],
        [{ drugCode: paracetamol, doseAmount: "2", frequency: "tds", durationDays: 3 }],
        [{ drugCode: coartem, doseAmount: "4", frequency: "bd", durationDays: 30 }],
        [{ drugCode: morphine, doseAmount: "1", frequency: "od", durationDays: 2 }, { drugCode: suspension, doseAmount: "5", frequency: "tds", durationDays: 5 }],
        [{ drugCode: coartem, doseAmount: "4", frequency: "bd", durationDays: 3 }, { drugCode: paracetamol, doseAmount: "2", frequency: "tds", durationDays: 3 }],
      ];
      for (const [index, givenName] of ["Rehema", "Salim", "Tabitha", "Njoki", "Zuhura"].entries()) {
        const registered = await ok("registering the patient", clerk.post(`${API_URL}/patients`, { headers: as(), data: { givenName, familyName, sex: index === 1 ? "male" : "female", dateOfBirth: "1991-07-02", noPhoneReason: "no_phone", noIdReason: "not_carried" } }), 201);
        const visit = await ok("opening the visit", clerk.post(`${API_URL}/encounters`, { headers: as(), data: { patientId: (await registered.json() as { id: string }).id, kind: "opd" } }), 201);
        const visitId = (await visit.json() as { id: string }).id;
        visits.push(visitId);
        const atTriage = await entryOf(nurse, triagePoint, visitId);
        await ok("calling the patient in at triage", nurse.post(`${API_URL}/queue-entries/${atTriage}/serve`, { headers: as() }));
        await ok("the triage", nurse.post(`${API_URL}/queue-entries/${atTriage}/triage`, { headers: as(), data: { complaint: "Flows: fever for two days", readings: [{ code: "temperature", value: 38.4 }, { code: "weight", value: 62 }], allergies: index === 0 ? [{ category: "drug", allergen: "Penicillin", severity: "severe" }] : [{ noKnownAllergies: true }], priority: "routine", nextServicePointId: clinicId } }));
        const atClinic = await entryOf(doctor, clinicId, visitId);
        await ok("calling the patient in at the clinic", doctor.post(`${API_URL}/queue-entries/${atClinic}/serve`, { headers: as() }));
        const order = await ok("prescribing", doctor.post(`${API_URL}/encounters/${visitId}/prescriptions`, { headers: as(), data: { items: prescribed[index] } }), 201);
        orders.push((await order.json() as { id: string }).id);
        await ok("finishing with the patient", doctor.post(`${API_URL}/queue-entries/${atClinic}/finish`, { headers: as(), data: {} }));
      }
    });

    await step("the pharmacist lands on the pharmacy's desk, named in the header, with nobody chosen; the prescriptions are to prepare, and none is read before it is opened, even on hover", async () => {
      await authRoom(1);
      await signInAs(page, seeded("pharmacy"), SEED_PASSWORD);
      pharmacistIn = true;
      await page.waitForURL("**/pharmacy");
      await page.locator("header").getByText("Pharmacy", { exact: true }).waitFor();
      await heading(page).filter({ hasText: "Nobody chosen" }).waitFor();
      const row = work.getByRole("listitem").filter({ hasText: first });
      await row.filter({ hasText: /RX-\S+ · 2 medicines · waiting/ }).waitFor();
      await work.getByRole("listitem").filter({ hasText: fourth }).getByText("1 out of stock", { exact: true }).waitFor();
      await row.getByRole("button").hover();
      expect("prescriptions read", opened, []);
    });

    await step("opening one shows the patient's weight and allergies and how each medicine is taken; the only product is chosen, one with none left cannot be, and a medicine with none chosen is asked about, never left out", async () => {
      await open(first);
      expect("the keyboard, at who was opened", await focused(heading(page)), true);
      await panel.getByText(/Female · \d+ years · 62 kg$/).waitFor();
      await panel.getByText("Penicillin (severe)", { exact: true }).waitFor();
      await section(AL).getByText("4 tablets, twice a day, for 3 days. Give 24 tablets. Take with food or milk.").waitFor();
      await section(PCM).getByText("2 tablets, three times a day, for 3 days. Give 18 tablets.").waitFor();
      expect("the only product, chosen", await section(PCM).getByRole("button", { name: /^Paracetamol 500 mg tablets/ }).getAttribute("aria-pressed"), "true");
      expect("one with none left", await section(AL).getByRole("button", { name: /dispersible.*None on the shelf/ }).isDisabled(), true);
      await panel.getByRole("button", { name: "Prepare", exact: true }).click();
      const asked = section(AL).getByText("Choose what to give it from, or Not now.", { exact: true });
      await asked.waitFor();
      expect("the keyboard, at the first product", await focused(section(AL).getByRole("button", { name: /on the shelf/ }).first()), true);
      expect("prescriptions read", opened, [orders[0]]);
      expect("preparations sent", prepareKeys, []);
    });

    await step("a quantity is a whole number that can still be given; anything else is asked for again at its field, and sends nothing", async () => {
      await section(AL).getByRole("button", { name: /^Lumartem/ }).click();
      const quantity = section(AL).getByLabel("Tablets to give");
      expect("what is owed", await quantity.inputValue(), "24");
      for (const [typed, problem] of [["1,000", "Give it as a whole number, such as 24."], ["2.5", "Give it as a whole number, such as 24."], ["0", "Give it as a whole number, such as 24."], ["25", "No more than 24 tablets can still be given."], ["240", "No more than 24 tablets can still be given."], ["         240", "No more than 24 tablets can still be given."]] as const) {
        await typeInFull("the quantity", quantity, typed);
        await section(AL).getByText(problem, { exact: true }).waitFor();
        await panel.getByRole("button", { name: "Prepare", exact: true }).click();
        expect("the problem, read out with the field", await readOut(quantity), problem);
        expect("the price, of nothing", await panel.getByText("Price for all of them").count(), 0);
      }
      expect("preparations sent", prepareKeys, []);
    });

    await step("the price is the API's, of exactly what is on the form, and the button waits for it; one that cannot be asked says so", async () => {
      const quoteCall = (url: URL) => url.pathname === "/dispenses/quote";
      await page.route(quoteCall, route => route.abort("connectionfailed"));
      await typeInFull("the quantity", section(AL).getByLabel("Tablets to give"), "10");
      await page.getByRole("alert").filter({ hasText: "The price could not be asked: No connection." }).waitFor();
      expect("the button, with no price", await panel.getByRole("button", { name: "Prepare 2 medicines" }).isDisabled(), true);
      await page.unroute(quoteCall);
      await page.getByRole("button", { name: "Try again", exact: true }).click();
      await section(AL).getByText("Price for 10 tablets", { exact: true }).waitFor();
      await section(AL).getByText("KES 200", { exact: true }).waitFor();
      await section(PCM).getByText("KES 45", { exact: true }).waitFor();
      await panel.getByText("KES 245", { exact: true }).waitFor();
      // Left for now, it is neither priced nor prepared; chosen again, it is, as it was typed.
      await typeInFull("the quantity", section(PCM).getByLabel("Tablets to give"), "12");
      await section(PCM).getByRole("button", { name: "Not now" }).click();
      await panel.getByRole("button", { name: "Prepare 1 medicine" }).waitFor();
      await panel.getByText("KES 45", { exact: true }).waitFor({ state: "detached" });
      await section(PCM).getByRole("button", { name: /^Paracetamol 500 mg tablets/ }).click();
      expect("the quantity, as typed", await section(PCM).getByLabel("Tablets to give").inputValue(), "12");
      await typeInFull("the quantity", section(PCM).getByLabel("Tablets to give"), "18");
      await panel.getByText("KES 245", { exact: true }).waitFor();
    });

    await step("what is chosen and typed stays when the pharmacist turns to another patient and comes back", async () => {
      await open(second);
      await open(first);
      expect("the product", await section(AL).getByRole("button", { name: /^Lumartem/ }).getAttribute("aria-pressed"), "true");
      expect("the quantity", await section(AL).getByLabel("Tablets to give").inputValue(), "10");
    });

    await step("what is chosen and typed stays when the pharmacist goes to another desk and comes back", async () => {
      await toStockAndBack();
      await open(first);
      expect("the product", await section(AL).getByRole("button", { name: /^Lumartem/ }).getAttribute("aria-pressed"), "true");
      expect("the quantity", await section(AL).getByLabel("Tablets to give").inputValue(), "10");
    });

    await step("preparing through a lost answer holds what was sent; gone from the list, it is come back to from another patient, and Try again prepares it once, under one key", async () => {
      const found = await loseAnswer(/^\/dispenses$/);
      await panel.getByRole("button", { name: "Prepare 2 medicines" }).click();
      await noAnswer();
      const asSent = async () => {
        await panel.getByRole("heading", { name: "Sent to be prepared" }).waitFor();
        await panel.getByText("10 tablets of Lumartem 20/120 mg tablets", { exact: true }).waitFor();
        await panel.getByText("18 tablets of Paracetamol 500 mg tablets", { exact: true }).waitFor();
        expect("a form to change", await panel.getByLabel("Tablets to give").count(), 0);
      };
      await asSent();
      await work.getByRole("heading", { name: "No answer yet 1" }).waitFor();
      // Another desk opened meanwhile, and this one again: what was sent is still within reach.
      await toStockAndBack();
      await work.getByRole("heading", { name: "No answer yet 1" }).waitFor();
      await open(second);
      await page.getByRole("button", { name: `Open the work with no answer yet for ${first}` }).click();
      await heading(page).filter({ hasText: first }).waitFor();
      await asSent();
      expect("the keyboard, at Try again", await focused(panel.getByRole("button", { name: "Try again: prepare" })), true);
      await panel.getByRole("button", { name: "Try again: prepare" }).click();
      await done("Prepared").filter({ hasText: `${first} pays the cashier, then comes back for it.` }).waitFor();
      await found();
      expect("one key, sent twice", oneKeyTwice(prepareKeys), [2, true]);
      const prepared = await preparedNow(0);
      expect("prepared once", prepared.map(dispense => dispense.lines.map(line => [line.name, line.quantity]).sort()), [[["Lumartem 20/120 mg tablets", 10], ["Paracetamol 500 mg tablets", 18]]]);
      await section(AL).getByText("KES 200", { exact: true }).waitFor();
      await showsBatches(prepared[0]!);
      await work.getByRole("listitem").filter({ hasText: first }).getByText("Not paid yet", { exact: true }).waitFor();
    });

    await step("handed over from the list: not paid is said and stops nothing, how each is taken is there to tell the patient, and what is left stays on the list", async () => {
      // Opened afresh, so nothing is known of the prescription yet, and its read is slow.
      await page.reload();
      const readCall = (url: URL) => /^\/pharmacy\/prescriptions\//.test(url.pathname);
      let read = () => {};
      const answered = new Promise<void>((resolve) => {
        read = resolve;
      });
      await page.route(readCall, async (route) => {
        await answered;
        await route.continue().catch(() => {});
      });
      await page.getByRole("button", { name: `Hand over to ${first}`, exact: true }).click();
      expect("the keyboard, at who was opened", await focused(heading(page)), true);
      await panel.getByText(`Send ${first} to the cashier first. You can still hand it over.`).waitFor();
      const reading = panel.getByRole("status").filter({ hasText: "Reading how each is taken, and the allergies…" });
      await reading.waitFor();
      await panel.getByText("10 tablets of Lumartem 20/120 mg tablets", { exact: true }).waitFor();
      read();
      await reading.waitFor({ state: "detached" });
      await page.unroute(readCall);
      await section(AL).getByText("4 tablets, twice a day, for 3 days. Take with food or milk.", { exact: true }).waitFor();
      const found = await loseAnswer(/^\/dispenses\/[\w-]+\/hand-over$/);
      const [prepared] = await preparedNow(0);
      handedOver.push(...prepared!.lines);
      await panel.getByRole("button", { name: `Hand over to ${first}` }).click();
      await noAnswer();
      await panel.getByRole("button", { name: "Try again: hand over" }).click();
      await done(`Handed over to ${first}`).filter({ hasText: "10 tablets of Lumartem 20/120 mg tablets" }).filter({ hasText: "18 tablets of Paracetamol 500 mg tablets" }).filter({ hasText: "The rest stays on the list: Artemether" }).waitFor();
      expect("one key, sent twice", oneKeyTwice(handOverKeys), [2, true]);
      await found();
      await work.getByRole("listitem").filter({ hasText: first }).filter({ hasText: "1 medicine" }).waitFor();
    });

    await step("the rest, opened again, counts what was given; marked not supplied through a lost answer, it ends once, and nothing is left", async () => {
      await open(first);
      await section(AL).getByText("Give 14 tablets: 10 of 24 are given already.").waitFor();
      const cannot = section(AL).getByRole("button", { name: /^We cannot supply the rest/ });
      await cannot.click();
      expect("the keyboard, at the first reason", await focused(section(AL).getByRole("button", { name: "Out of stock" })), true);
      await section(AL).getByRole("button", { name: "Do not mark it" }).click();
      expect("the keyboard, back where it was", await focused(cannot), true);
      await cannot.click();
      expect("what is prepared, while saying why not", await panel.getByLabel("Tablets to give").count(), 0);
      await section(AL).getByRole("button", { name: "Mark the rest not supplied" }).click();
      await section(AL).getByText("Choose why.", { exact: true }).waitFor();
      await section(AL).getByRole("button", { name: "The patient buys it elsewhere" }).click();
      const found = await loseAnswer(/^\/order-items\/[\w-]+\/not-supplied$/);
      await section(AL).getByRole("button", { name: "Mark the rest not supplied" }).click();
      await noAnswer();
      await panel.getByText(/^Artemether.* · The patient buys it elsewhere$/).waitFor();
      await open(second);
      await page.getByRole("button", { name: `Open the work with no answer yet for ${first}` }).click();
      await panel.getByText(/^Artemether.* · The patient buys it elsewhere$/).waitFor();
      await panel.getByRole("button", { name: "Try again: mark it not supplied" }).click();
      await done("Marked not supplied: Artemether").waitFor();
      await found();
      await panel.getByRole("heading", { name: "Nothing is left to prepare here" }).waitFor();
      expect("one key, sent twice", oneKeyTwice(notSuppliedKeys), [2, true]);
      await work.getByRole("listitem").filter({ hasText: first }).waitFor({ state: "detached" });
    });

    await step("a preparation cancelled through a lost answer, with a reason, puts the stock back; opened again, a medicine is not supplied for a reason that is typed", async () => {
      await open(second);
      const before = (await prescriptionOf(1))[0]!.products.map(product => product.onHand);
      const prepare = panel.getByRole("button", { name: "Prepare 18 tablets" });
      await page.waitForFunction(button => !(button as HTMLButtonElement).disabled, await prepare.elementHandle());
      const at = await prepare.boundingBox();
      const pricedBefore = priced.length;
      await prepare.click();
      await done("Prepared").waitFor();
      await page.waitForTimeout(500);
      expect("prices asked of what is already prepared", priced.length - pricedBefore, 0);
      // Pressed once more, as someone in a hurry does: what was prepared is not handed over, nor left for another patient.
      const handedOverBefore = handOverKeys.length;
      await page.mouse.click(at!.x + at!.width / 2, at!.y + at!.height / 2);
      await done("Prepared").waitFor();
      await heading(page).filter({ hasText: second }).waitFor();
      expect("handed over by a second press", handOverKeys.length - handedOverBefore, 0);
      expect("the shelf, with them set aside", (await prescriptionOf(1))[0]!.products.map(product => product.onHand), before.map(onHand => onHand - 18));
      await panel.getByRole("button", { name: "Cancel this preparation" }).click();
      expect("the keyboard, at the reason", await focused(panel.getByLabel("Why it is cancelled")), true);
      await panel.getByRole("button", { name: "Cancel it and put it back on the shelf" }).click();
      const sayWhy = panel.getByText("Say why, in 3 to 200 characters.", { exact: true });
      await sayWhy.waitFor();
      // Closed and opened again, it is asked afresh, with nothing yet to put right.
      await panel.getByRole("button", { name: "Keep it prepared" }).click();
      await panel.getByRole("button", { name: "Cancel this preparation" }).click();
      await panel.getByLabel("Why it is cancelled").waitFor();
      expect("what to put right, before anything is pressed", await sayWhy.count(), 0);
      await panel.getByLabel("Why it is cancelled").fill("Did not come back to pay");
      const found = await loseAnswer(/^\/dispenses\/[\w-]+\/cancel$/);
      await panel.getByRole("button", { name: "Cancel it and put it back on the shelf" }).click();
      await noAnswer();
      await panel.getByRole("heading", { name: "Sent to be cancelled: Did not come back to pay" }).waitFor();
      await panel.getByRole("button", { name: "Try again: cancel it" }).click();
      await done(`Cancelled: what was prepared for ${second}`).waitFor();
      await found();
      expect("one key, sent twice", oneKeyTwice(cancelKeys), [2, true]);
      expect("the shelf, with them back", (await prescriptionOf(1))[0]!.products.map(product => product.onHand), before);
      await panel.getByRole("button", { name: "Open the prescription again" }).click();
      await section(PCM).getByRole("button", { name: /^We cannot supply this/ }).click();
      await section(PCM).getByRole("button", { name: "Another reason" }).click();
      await section(PCM).getByRole("button", { name: "Mark it not supplied" }).click();
      const note = section(PCM).getByLabel("What the reason is");
      await section(PCM).getByText("Say why, in 3 to 200 characters.", { exact: true }).waitFor();
      expect("the keyboard, at the reason", await focused(note), true);
      await note.fill("Given at the ward");
      // The prescription cannot be read again: what was marked is not offered again all the same.
      const readCall = (url: URL) => /^\/pharmacy\/prescriptions\//.test(url.pathname);
      await page.route(readCall, route => route.abort("connectionfailed"));
      await section(PCM).getByRole("button", { name: "Mark it not supplied" }).click();
      await done("Marked not supplied: Paracetamol").waitFor();
      const readFailed = page.getByRole("alert").filter({ hasText: "The prescription could not be read again" });
      await readFailed.waitFor();
      await panel.getByRole("heading", { name: "Nothing is left to prepare here" }).waitFor();
      expect("a way to mark it again", await panel.getByRole("button", { name: /^We cannot supply/ }).count(), 0);
      await page.unroute(readCall);
      await panel.getByRole("button", { name: "Try again", exact: true }).click();
      await readFailed.waitFor({ state: "detached" });
      await panel.getByRole("heading", { name: "Nothing is left to prepare here" }).waitFor();
    });

    await step("a refusal the pharmacist has gone on from does not come back when another medicine is marked", async () => {
      await open(fifth);
      await section(AL).getByRole("button", { name: /^Lumartem/ }).click();
      await typeInFull("the quantity", section(AL).getByLabel("Tablets to give"), "2");
      await section(AL).getByText("KES 40", { exact: true }).waitFor();
      const prepareRefused = page.getByRole("alert").filter({ hasText: /Nothing was prepared: .* was refused/ });
      const allow = await refuse(/^\/dispenses$/, emptied);
      await panel.getByRole("button", { name: "Prepare 2 medicines" }).click();
      await prepareRefused.waitFor();
      await allow();
      await section(PCM).getByRole("button", { name: /^We cannot supply this/ }).click();
      await prepareRefused.waitFor({ state: "detached" });
      await section(PCM).getByRole("button", { name: "Out of stock" }).click();
      const allowMark = await refuse(/^\/order-items\/[\w-]+\/not-supplied$/, { message: "That medicine is already prepared and waiting to be handed over", code: "already_prepared" });
      await section(PCM).getByRole("button", { name: "Mark it not supplied" }).click();
      await page.getByRole("alert").filter({ hasText: /Paracetamol.* was not marked/ }).waitFor();
      expect("the refusal gone on from", await prepareRefused.count(), 0);
      await allowMark();
      await section(PCM).getByRole("button", { name: "Do not mark it" }).click();
      await page.reload();
    });

    await step("what was chosen and typed for a medicine left for later stays once the rest is prepared, and the way to it is where it was", async () => {
      await open(fifth);
      await typeInFull("the quantity", section(PCM).getByLabel("Tablets to give"), "6");
      await section(PCM).getByRole("button", { name: "Not now" }).click();
      await section(AL).getByRole("button", { name: /^Lumartem/ }).click();
      await typeInFull("the quantity", section(AL).getByLabel("Tablets to give"), "2");
      await section(AL).getByText("KES 40", { exact: true }).waitFor();
      await panel.getByRole("button", { name: "Prepare 1 medicine" }).click();
      await done("Prepared").waitFor();
      await open(fifth);
      await section(AL).getByText("Prepared, and waiting to be handed over.", { exact: true }).waitFor();
      expect("the product", await section(PCM).getByRole("button", { name: /^Paracetamol 500 mg tablets/ }).getAttribute("aria-pressed"), "true");
      expect("the quantity, as typed", await section(PCM).getByLabel("Tablets to give").inputValue(), "6");
      await panel.getByRole("button", { name: "Prepare 1 medicine" }).waitFor();
    });

    await step("what is handed over or cancelled is off the list at once, though the list cannot be read again", async () => {
      const listCall = (url: URL) => url.pathname === "/pharmacy/worklist";
      const unread = page.getByRole("alert").filter({ hasText: "The pharmacy's work could not be read" });
      const handOver = page.getByRole("button", { name: `Hand over to ${fifth}`, exact: true });
      await handOver.click();
      handedOver.push(...(await preparedNow(4))[0]!.lines);
      await page.route(listCall, route => route.abort("connectionfailed"));
      await panel.getByRole("button", { name: `Hand over to ${fifth}` }).click();
      await done(`Handed over to ${fifth}`).waitFor();
      await unread.waitFor();
      expect("a way to hand it over again", await handOver.count(), 0);
      await work.getByRole("listitem").filter({ hasText: fifth }).filter({ hasText: "2 medicines" }).waitFor();
      await page.unroute(listCall);
      await work.getByRole("button", { name: "Try again", exact: true }).click();
      await unread.waitFor({ state: "detached" });

      // The rest of it, prepared and cancelled.
      await open(fifth);
      await section(AL).getByRole("button", { name: "Not now" }).click();
      await section(PCM).getByText("KES 15", { exact: true }).waitFor();
      await panel.getByRole("button", { name: "Prepare 1 medicine" }).click();
      await done("Prepared").waitFor();
      await open(fourth);
      await handOver.click();
      await panel.getByRole("button", { name: "Cancel this preparation" }).click();
      await panel.getByLabel("Why it is cancelled").fill("Prepared by pnpm flows");
      await page.route(listCall, route => route.abort("connectionfailed"));
      await panel.getByRole("button", { name: "Cancel it and put it back on the shelf" }).click();
      await done(`Cancelled: what was prepared for ${fifth}`).waitFor();
      await unread.waitFor();
      expect("a way to hand over what was cancelled", await handOver.count(), 0);
      await work.getByRole("listitem").filter({ hasText: fifth }).filter({ hasText: "2 medicines" }).waitFor();
      await page.unroute(listCall);
      await work.getByRole("button", { name: "Try again", exact: true }).click();
      await unread.waitFor({ state: "detached" });
    });

    await step("answered after the pharmacist left and came back, the prescription stays on the screen while it is read again", async () => {
      await open(fifth);
      await section(PCM).getByRole("button", { name: /^We cannot supply this/ }).click();
      await section(PCM).getByRole("button", { name: "The patient does not want it" }).click();
      const release = await hold(/^\/order-items\/[\w-]+\/not-supplied$/);
      await section(PCM).getByRole("button", { name: "Mark it not supplied" }).click();
      await openFourth();
      await open(fifth);
      await panel.getByRole("heading", { name: "Sent to be marked not supplied" }).waitFor();
      await page.waitForTimeout(500);
      // From here on, reads are slow: what was read is still there to show.
      const readCall = (url: URL) => /^\/pharmacy\/prescriptions\//.test(url.pathname);
      let read = () => {};
      const slow = new Promise<void>((resolve) => {
        read = resolve;
      });
      await page.route(readCall, async (route) => {
        await slow;
        await route.continue().catch(() => {});
      });
      const before = opened.length;
      await release();
      await done("Marked not supplied: Paracetamol").waitFor();
      await section(AL).waitFor();
      expect("the prescription, while it is read again", [await section(AL).count(), await section(PCM).count(), await panel.getByText("Opening the prescription…").count()], [1, 0, 0]);
      expect("read again", opened.length - before, 1);
      const again = page.waitForResponse(response => readCall(new URL(response.url())) && response.request().method() === "GET");
      read();
      await again;
      await page.unroute(readCall);

      // Answered while the pharmacist is with another patient, it is said when they come back, and once.
      await section(AL).getByRole("button", { name: /^We cannot supply the rest/ }).click();
      await section(AL).getByRole("button", { name: "Out of stock" }).click();
      const releaseLast = await hold(/^\/order-items\/[\w-]+\/not-supplied$/);
      await section(AL).getByRole("button", { name: "Mark the rest not supplied" }).click();
      await openFourth();
      await page.route((url: URL) => url.pathname === "/pharmacy/worklist", route => route.abort("connectionfailed"));
      await releaseLast();
      await open(fifth);
      await done("Marked not supplied: Artemether").waitFor();
      await panel.getByRole("heading", { name: "Nothing is left to prepare here" }).waitFor();
      await openFourth();
      await open(fifth);
      await panel.getByRole("heading", { name: "Nothing is left to prepare here" }).waitFor();
      expect("what was said, said again", await done("Marked not supplied").count(), 0);
      await page.unrouteAll();
    });

    await step("more than the shelf holds is refused in the API's own words, naming the medicine, before anything is pressed", async () => {
      await open(third);
      const [medicine] = await prescriptionOf(2);
      const lumartem = medicine!.products.find(product => product.code === "AL-LUM")!;
      await section(AL).getByRole("button", { name: /^Lumartem/ }).click();
      const quantity = section(AL).getByLabel("Tablets to give");
      expect("what is owed, no more than the shelf holds", await quantity.inputValue(), String(lumartem.onHand));
      await typeInFull("the quantity", quantity, String(lumartem.onHand + 1));
      await page.getByRole("alert").filter({ hasText: /Artemether.* cannot be prepared like this/ }).filter({ hasText: "The store does not hold that much of it in date" }).waitFor();
      expect("no line number, which nobody sees", await page.getByText(/Line 1/).count(), 0);
      expect("the button", await panel.getByRole("button", { name: /^Prepare/ }).isDisabled(), true);
      await typeInFull("the quantity", quantity, "6");
      await section(AL).getByText("KES 120", { exact: true }).waitFor();
    });

    await step("answered after the pharmacist turned to another patient, a preparation is ready to hand over, what is shown stays, and nobody's prescription is read", async () => {
      const release = await hold(/^\/dispenses$/);
      await panel.getByRole("button", { name: "Prepare 6 tablets" }).click();
      await openFourth();
      const read = opened.length;
      // The list cannot be read again: what was prepared is ready to hand over all the same.
      const listCall = (url: URL) => url.pathname === "/pharmacy/worklist";
      await page.route(listCall, route => route.abort("connectionfailed"));
      await release();
      const handOver = work.getByRole("button", { name: `Hand over to ${third}`, exact: true });
      await handOver.waitFor();
      await page.getByRole("alert").filter({ hasText: "The pharmacy's work could not be read" }).waitFor();
      expect("who is shown", await heading(page).textContent(), fourth);
      expect("prescriptions read since", opened.length - read, 0);
      expect("a way to prepare it again", await work.getByRole("button", { name: `Open the prescription for ${third}` }).count(), 0);
      await handOver.click();
      await showsBatches((await preparedNow(2))[0]!);
      await page.unroute(listCall);
      for (const dispense of await preparedNow(2))
        await ok("cancelling it at another desk", context.request.post(`${API_URL}/dispenses/${dispense.id}/cancel`, { headers: as(), data: { reason: "Prepared by pnpm flows" } }));
      // Prepared, it is begun again from nothing.
      await page.reload();
      await open(third);
      await section(AL).getByRole("button", { name: /^Lumartem/ }).click();
      await typeInFull("the quantity", section(AL).getByLabel("Tablets to give"), "6");
      await section(AL).getByText("KES 120", { exact: true }).waitFor();
    });

    await step("refused while the pharmacist is with another patient, nothing is read, the list says it was not done, and why when it is opened, once", async () => {
      let go = () => {};
      const released = new Promise<void>((resolve) => {
        go = resolve;
      });
      const allow = await refuse(/^\/dispenses$/, emptied, released);
      await panel.getByRole("button", { name: "Prepare 6 tablets" }).click();
      await openFourth();
      const read = opened.length;
      const answered = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === "/dispenses");
      go();
      await answered;
      // Nothing was prepared, and nobody saw it: the list says so until it is opened.
      await work.getByRole("heading", { name: "Not done 1" }).waitFor();
      await allow();
      expect("prescriptions read since", opened.length - read, 0);
      await page.getByRole("button", { name: `Open what was not done for ${third}` }).click();
      await heading(page).filter({ hasText: third }).waitFor();
      const refused = page.getByRole("alert").filter({ hasText: /Nothing was prepared: Artemether.* was refused/ }).filter({ hasText: "The store does not hold that much of it in date" });
      await refused.waitFor();
      await work.getByRole("heading", { name: /^Not done/ }).waitFor({ state: "detached" });
      // Seen, it is not said again when the pharmacist leaves and comes back.
      await openFourth();
      await open(third);
      await section(AL).waitFor();
      expect("what was seen, said again", await refused.count(), 0);
      // Refused with the pharmacist looking, it is not in the list, and goes once something is changed.
      const allowAgain = await refuse(/^\/dispenses$/, emptied);
      await section(AL).getByText("KES 120", { exact: true }).waitFor();
      await panel.getByRole("button", { name: "Prepare 6 tablets" }).click();
      await refused.waitFor();
      await allowAgain();
      expect("what was seen, in the list", await work.getByRole("heading", { name: /^Not done/ }).count(), 0);
      await typeInFull("the quantity", section(AL).getByLabel("Tablets to give"), "5");
      await refused.waitFor({ state: "detached" });
      await typeInFull("the quantity", section(AL).getByLabel("Tablets to give"), "6");
      await section(AL).getByText("KES 120", { exact: true }).waitFor();
    });

    await step("one prepared at another desk meanwhile is refused, naming the medicine, and shows where it is; handed over there, the panel says it no longer waits", async () => {
      const before = prepareKeys.length;
      const [medicine] = await prescriptionOf(2);
      const lumartem = medicine!.products.find(product => product.code === "AL-LUM")!;
      const elsewhere = await ok("preparing at another desk", context.request.post(`${API_URL}/dispenses`, { headers: as(), data: { orderId: orders[2], lines: [{ orderItemId: medicine!.orderItemId, stockItemId: lumartem.stockItemId, quantity: 2 }] } }), 201);
      const dispense = await elsewhere.json() as Prepared;
      await panel.getByRole("button", { name: "Prepare 6 tablets" }).click();
      await page.getByRole("alert").filter({ hasText: /Nothing was prepared: Artemether.* was refused/ }).filter({ hasText: "That medicine is already prepared and waiting to be handed over" }).waitFor();
      await section(AL).getByText("Prepared, and waiting to be handed over.", { exact: true }).waitFor();
      expect("sent once", prepareKeys.length - before, 1);
      await page.getByRole("button", { name: `Hand over to ${third}`, exact: true }).click();
      await showsBatches(dispense);
      handedOver.push(...dispense.lines);
      await ok("handing over at another desk", context.request.post(`${API_URL}/dispenses/${dispense.id}/hand-over`, { headers: as() }));
      // The list is read again as the pharmacist opens another and comes back, or within half a minute.
      await panel.getByRole("button", { name: `Hand over to ${third}` }).click();
      await panel.getByRole("heading", { name: "No longer waiting to be handed over" }).waitFor();
      await page.getByRole("alert").filter({ hasText: `Not handed over to ${third}` }).filter({ hasText: "This dispense has been handed over or cancelled" }).waitFor();
      expect("a button that hands over", await panel.getByRole("button", { name: /^Hand over/ }).count(), 0);
    });

    await step("a product counted in another unit asks how many and whether that finishes the medicine, from the batch chosen; a long list of products scrolls on its own", async () => {
      // As the API would answer for a pharmacy that stocks the suspension by the bottle, in two batches, among nine products.
      const readCall = (url: URL) => /^\/pharmacy\/prescriptions\//.test(url.pathname);
      const quoteCall = (url: URL) => url.pathname === "/dispenses/quote";
      const bottles = Array.from({ length: 9 }, (_, at) => ({
        stockItemId: `00000000-0000-4000-8000-00000000000${at}`,
        code: `BOTTLE-${at}`,
        name: `Paracetamol suspension ${at}, 100 mL`,
        baseUnit: "bottle",
        unitPriceCents: 15_000,
        onHand: 12,
        batches: ["EARLY-1", "LATE-2"].map((batchNumber, batch) => ({ batchId: `00000000-0000-4000-8000-0000000000${batch}${at}`, batchNumber, expiresOn: `202${7 + batch}-03-31`, onHand: 6 })),
      }));
      await page.route(readCall, async (route) => {
        const response = await route.fetch();
        const body = await response.json() as { medicines: { description: string; products: unknown[] }[] };
        for (const medicine of body.medicines.filter(medicine => /suspension/i.test(medicine.description)))
          medicine.products = bottles;
        await route.fulfill({ response, json: body });
      });
      const quoted: unknown[] = [];
      await page.route(quoteCall, async (route) => {
        if (route.request().method() !== "POST")
          return route.continue();
        const { lines } = route.request().postDataJSON() as { lines: { orderItemId: string }[] };
        quoted.push(lines);
        await route.fulfill({ response: await route.fetch(), status: 200, json: { lines: lines.map(line => ({ ...line, quantity: 1, baseUnit: "bottle", amountCents: 15_000, unitPriceCents: 15_000, completes: false, code: "BOTTLE", name: "Bottle" })), totalCents: 15_000 } });
      });
      await open(fourth);
      // Only the suspension is worked on here.
      await section(/^Morphine/).getByRole("button", { name: "Not now", exact: true }).click();
      const bottle = section(/^Paracetamol 120 mg/);
      expect("the products, scrolling on their own", await bottle.getByRole("button", { name: /^Paracetamol suspension 0/ }).evaluate(button => button.parentElement!.scrollHeight > button.parentElement!.clientHeight), true);
      await bottle.getByRole("button", { name: /^Paracetamol suspension 8/ }).click();
      const quantity = bottle.getByLabel("Bottles to give");
      expect("how many, not worked out", await quantity.inputValue(), "");
      await panel.getByRole("button", { name: "Prepare", exact: true }).click();
      await bottle.getByText("Give it as a whole number, such as 24.", { exact: true }).waitFor();
      await bottle.getByText("Say whether this finishes the medicine.", { exact: true }).waitFor();
      expect("the keyboard, at the quantity", await focused(quantity), true);
      const spans = bottle.getByText("It holds 6: the rest comes from the next to expire.", { exact: true });
      await quantity.fill("8");
      await spans.waitFor();
      await quantity.fill("1");
      await spans.waitFor({ state: "detached" });
      await bottle.getByRole("button", { name: "No, the rest is given later" }).click();
      await bottle.getByText("EARLY-1 · expires 31 March 2027", { exact: true }).waitFor();
      await bottle.getByRole("button", { name: "Use another batch" }).click();
      await bottle.getByRole("button", { name: /^LATE-2 · expires 31 March 2028 · 6 on the shelf/ }).click();
      await bottle.getByRole("button", { name: "Keep this batch" }).click();
      await bottle.getByText("Batch, the one you chose", { exact: true }).waitFor();
      await bottle.getByText("KES 150", { exact: true }).waitFor();
      await panel.getByRole("button", { name: "Prepare 1 medicine" }).waitFor();
      const [medicine] = (await prescriptionOf(3)).filter(medicine => /suspension/i.test(medicine.description));
      expect("what is priced last", quoted.at(-1), [{ orderItemId: medicine!.orderItemId, stockItemId: bottles[8]!.stockItemId, batches: [{ batchId: bottles[8]!.batches[1]!.batchId, quantity: 1 }], complete: false }]);
      // The batch chosen is gone by the time the prescription is read again: nothing is priced or prepared from another.
      const pricedBefore = quoted.length;
      bottles[8]!.batches = bottles[8]!.batches.slice(0, 1);
      await open(third);
      await section(AL).waitFor();
      await open(fourth);
      await bottle.getByText("That batch is no longer on the shelf. Choose again.", { exact: true }).waitFor();
      await panel.getByRole("button", { name: "Prepare", exact: true }).click();
      const expiring = bottle.getByRole("button", { name: "The ones that expire first" });
      expect("the keyboard, at the batches", await focused(expiring), true);
      await page.waitForTimeout(800);
      expect("priced from a batch not chosen", quoted.length - pricedBefore, 0);
      await expiring.click();
      expect("the keyboard, at the quantity, as the batches are gone", await focused(quantity), true);
      await panel.getByRole("button", { name: "Prepare 1 medicine" }).waitFor();
      await bottle.getByText("KES 150", { exact: true }).waitFor();
      await page.unroute(readCall);
      await page.unroute(quoteCall);
    });

    await step("a medicine nobody stocks says so; with a technician signed in, a controlled one says a pharmacist prepares it, before anything is started", async () => {
      await page.reload();
      await open(fourth);
      await section(/^Paracetamol 120 mg/).getByText("We do not stock this.", { exact: true }).waitFor();
      expect("the only product, chosen", await section(/^Morphine/).getByRole("button", { name: /^Morphine 10 mg\/mL injection/ }).getAttribute("aria-pressed"), "true");
      const { context: techContext } = await freshContext(browser);
      try {
        const tech = await techContext.newPage();
        await authRoom(1);
        await signInAs(tech, seeded("pharmtech"), SEED_PASSWORD);
        await tech.waitForURL("**/pharmacy");
        await tech.getByRole("button", { name: `Open the prescription for ${fourth}` }).click();
        const morphine = tech.getByRole("region", { name: /^Morphine/ });
        await morphine.getByText("1 mL into a muscle, once a day, for 2 days. Give 2 mL.").waitFor();
        await morphine.getByText("A pharmacist prepares this.", { exact: true }).waitFor();
        await tech.getByRole("region", { name: /^Paracetamol 120 mg/ }).getByText("We do not stock this.", { exact: true }).waitFor();
      }
      finally {
        await techContext.close();
      }
    });

    await step("a controlled drug's witness is asked for once handing over is pressed, not before; it is not handed over until they are chosen, and the register names them", async () => {
      await panel.getByRole("button", { name: /^Prepare/ }).click();
      await done("Prepared").waitFor();
      const [prepared] = await preparedNow(3);
      expect("prepared", prepared!.lines.map(line => [line.name, line.quantity]), [["Morphine 10 mg/mL injection", 2]]);
      const before = handOverKeys.length;
      const witness = panel.getByLabel("Witnessed by");
      expect("a witness asked for before handing over is pressed", await witness.count(), 0);
      await panel.getByRole("button", { name: `Hand over to ${fourth} now` }).click();
      await witness.locator("option", { hasText: "Dennis Mutiso" }).waitFor({ state: "attached" });
      expect("the keyboard, at the witness", await focused(witness), true);
      expect("a problem said before anything was missed", await panel.getByText("Choose who saw it handed over.").count(), 0);
      const press = panel.getByRole("button", { name: `Hand over to ${fourth}`, exact: true });
      await press.click();
      await panel.getByText("Choose who saw it handed over.").waitFor();
      expect("the keyboard, back at the witness", await focused(witness), true);
      expect("hand-overs sent", handOverKeys.length - before, 0);
      expect("the pharmacist, among the witnesses", await witness.locator("option", { hasText: "Faith Atieno" }).count(), 0);
      await witness.selectOption({ label: "Dennis Mutiso" });
      handedOver.push(...prepared!.lines);
      await press.click();
      await done(`Handed over to ${fourth}`).waitFor();
      const drugs = (await (await ok("reading the controlled drugs", context.request.get(`${API_URL}/controlled-drugs`, { headers: as() }))).json() as { drugs: { code: string; genericName: string; stores: { storeId: string }[] }[] }).drugs;
      const morphine = drugs.find(one => one.genericName === "Morphine")!;
      const { lines } = await (await ok("reading the register", context.request.get(`${API_URL}/controlled-register?drugCode=${encodeURIComponent(morphine.code)}&storeId=${morphine.stores[0]!.storeId}`, { headers: as() }))).json() as { lines: { quantityOut: number; patient: { name: string } | null; witness: string | null }[] };
      const line = lines.filter(one => one.patient?.name.includes(familyName)).at(-1);
      expect("the register's line", [line?.quantityOut, line?.witness], [2, "Dennis Mutiso"]);
    });

    /** Does each, whatever another met, and then fails with all that went wrong. */
    async function each<One>(all: Iterable<One>, clear: (one: One) => Promise<unknown>): Promise<void> {
      const failed: string[] = [];
      for (const one of all)
        await clear(one).catch((error: unknown) => failed.push(error instanceof Error ? error.message : String(error)));
      if (failed.length > 0)
        throw new Error(failed.join("; "));
    }

    // What is left, each part by those who can clear it, so one that cannot sign in, or one that fails, stops no other.
    await step("what is still prepared is cancelled", async () => {
      await Promise.allSettled(underWay);
      await each(pharmacistIn ? orders.keys() : [], async (index) => {
        await each(await preparedNow(index), dispense =>
          ok("cancelling what is prepared", context.request.post(`${API_URL}/dispenses/${dispense.id}/cancel`, { headers: as(), data: { reason: "Prepared by pnpm flows" } })));
      });
    }, { always: true });

    await step("what was handed over is taken back, so the shelf is as it was", async () => {
      await each(handedOver, async (line) => {
        const back = await context.request.post(`${API_URL}/dispense-lines/${line.id}/returns`, { headers: as(), data: { quantity: line.quantity, reason: "Given by pnpm flows", fitForResale: true } });
        const said = await back.text();
        // Not handed over after all, as a step failed first: it was cancelled.
        if (back.status() !== 409 || !said.includes("not_handed_over"))
          expect(`taking back what was handed over: ${said}`, back.status(), 201);
      });
    }, { always: true });

    await step("no prescription is left to fill: the doctor who wrote them cancels those nothing of is finished", async () => {
      await each(doctorIn ? visits : [], async (visitId) => {
        const { orders } = await (await ok("reading the visit", doctor.get(`${API_URL}/encounters/${visitId}/consultation`, { headers: as() }))).json() as { orders: { id: string; prescription: { voided: boolean } | null; items: { status: string }[] }[] };
        await each(orders.filter(order => order.prescription && !order.prescription.voided && order.items.every(item => item.status === "ordered")), order =>
          ok("cancelling the prescription", doctor.post(`${API_URL}/prescriptions/${order.id}/cancel`, { headers: as(), data: { reason: "Written by pnpm flows" } })));
      });
    }, { always: true });

    await step("the pharmacist marks what is left of the others not supplied", async () => {
      await each(pharmacistIn ? orders : [], async (orderId) => {
        const read = await context.request.get(`${API_URL}/pharmacy/prescriptions/${orderId}`, { headers: as() });
        // Nothing is left of it.
        if (read.status() === 404)
          return;
        expect(`reading the prescription${read.ok() ? "" : `: ${await read.text()}`}`, read.status(), 200);
        await each((await read.json() as { medicines: Medicine[] }).medicines, medicine =>
          ok("marking the rest not supplied", context.request.post(`${API_URL}/order-items/${medicine.orderItemId}/not-supplied`, { headers: as(), data: { reason: "other", note: "Written by pnpm flows" } }), 204));
      });
    }, { always: true });

    await step("the fees are cancelled", async () => {
      const finance = await elsewhereAs("finance");
      await each(visits, async (visitId) => {
        const { charges } = await (await ok("reading the charges", finance.get(`${API_URL}/encounters/${visitId}/charges`, { headers: as() }))).json() as { charges: { id: string; cancelledAt: string | null }[] };
        await each(charges.filter(standing => standing.cancelledAt === null), charge =>
          ok("cancelling a charge", finance.post(`${API_URL}/charges/${charge.id}/cancel`, { headers: as(), data: { reason: "Charged by pnpm flows" } })));
      });
      await finance.dispose();
    }, { always: true });

    await step("the patients are taken out of the queues, and the visits closed, so no list keeps a made-up patient", async () => {
      await each(visits, async (visitId) => {
        const visit = await (await ok("reading the visit", clerk.get(`${API_URL}/encounters/${visitId}`, { headers: as() }))).json() as { status: string; queue: { entryId: string; status: string; servicePointName: string } | null };
        if (visit.queue?.status === "serving")
          await ok("finishing with the patient", visit.queue.servicePointName === clinic
            ? doctor.post(`${API_URL}/queue-entries/${visit.queue.entryId}/finish`, { headers: as(), data: { comeBackWithResults: false } })
            : nurse.post(`${API_URL}/queue-entries/${visit.queue.entryId}/triage`, { headers: as(), data: { priority: "routine" } }));
        else if (visit.queue)
          await ok("taking the patient out of the queue", clerk.post(`${API_URL}/queue-entries/${visit.queue.entryId}/remove`, { headers: as(), data: { outcome: "cancelled" } }));
        if (visit.status === "open")
          await ok("closing the visit", clerk.post(`${API_URL}/encounters/${visitId}/close`, { headers: as() }));
      });
    }, { always: true });

    // One that could not sign in was never made.
    for (const one of [clerk, nurse, doctor] as (APIRequestContext | undefined)[])
      await one?.dispose();
    await context.close();
  },
};

const leftFlow: Flow = {
  name: "left",
  about: "the clerk sees when a waiting patient came and where they wait, marks one who left through a lost answer, held as sent while another is chosen, takes one out of a queue joined by mistake while the visits are read again, sends them to a clinic's queue from their open visit through a lost answer, and is refused when another desk queued them first, cancels a visit opened by mistake with why, keeps a reason typed while another patient is open, puts right why a patient has no ID with one press, and is refused for a patient called in meanwhile; at closing the visits still open are grouped, and those never called in are closed in one press through a lost answer, each under a key of its own and each given its own time to answer, saying the one called in meanwhile; triage and the doctor mark a patient called in who had gone, after one more call, refused once something was recorded; and a visit cancelled while the clerk is on another patient is said Done on coming back, the next visit's form opening afresh",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    const familyName = `FlowsL${RUN}`;
    const named = (given: string) => `${given} ${familyName}`;
    const search = page.getByRole("searchbox", { name: "Find a patient" });
    const link = page.getByRole("button", { name: "Left, or here by mistake" });
    const clinic = "General OPD";
    let facilityId = "";
    // Each made-up patient's visit, by their given name.
    const visitIds = new Map<string, string>();
    const as = () => ({ "x-facility-id": facilityId, "origin": APP_URL });
    // The clerk's own session, once signed in at the front desk; the nurse's, at another computer.
    const clerk = context.request;
    let nurse: APIRequestContext | undefined;
    let nurseContext: BrowserContext | undefined;
    let doctorContext: BrowserContext | undefined;
    const ok = async (what: string, sent: Promise<APIResponse>, status = 200) => {
      const answered = await sent;
      expect(what, answered.status(), status);
      return answered.json();
    };
    interface Kept { status: string; closedHow: string | null; cancelReason: string | null; queue: { entryId: string; servicePointId: string; servicePointName: string; status: string } | null }
    const visitOf = async (given: string) => await ok(`reading ${given}'s visit`, clerk.get(`${API_URL}/encounters/${visitIds.get(given)}`, { headers: as() })) as Kept;
    const callIn = async (given: string) => {
      const entryId = (await visitOf(given)).queue?.entryId ?? "";
      await ok(`calling ${given} in`, (nurse as APIRequestContext).post(`${API_URL}/queue-entries/${entryId}/serve`, { headers: as() }));
    };
    // Every mark of a patient as having left, from any of the pages, with its key.
    const marks: { encounterId: string; key: string }[] = [];
    const markCall = (url: URL) => /^\/encounters\/[\w-]+\/left-unseen$/.test(url.pathname);
    const noteMark = (made: PageRequest) => {
      const url = new URL(made.url());
      if (made.method() === "POST" && markCall(url))
        marks.push({ encounterId: url.pathname.split("/")[2], key: made.headers()["idempotency-key"] ?? "" });
    };
    page.on("request", noteMark);
    const keysOf = (given: string) => marks.filter(mark => mark.encounterId === visitIds.get(given)).map(mark => mark.key);
    /** The next mark of this patient from `on` is made, but its answer never reaches the page. */
    const loseMark = async (on: Page, given: string) => {
      const call = (url: URL) => url.pathname === `/encounters/${visitIds.get(given)}/left-unseen`;
      let lost = false;
      await on.route(call, async (route) => {
        if (lost || route.request().method() !== "POST")
          return route.continue();
        lost = true;
        const answered = await route.fetch();
        if (!answered.ok())
          return route.fulfill({ response: answered });
        await route.abort("connectionreset");
      });
      return call;
    };
    /** Whether the API answered this patient's mark, sent again by `press`, with its first answer. */
    const replayed = async (on: Page, given: string, press: Locator) => {
      const [answered] = await Promise.all([
        on.waitForResponse(response => new URL(response.url()).pathname === `/encounters/${visitIds.get(given)}/left-unseen` && response.request().method() === "POST"),
        press.click(),
      ]);
      return answered.headers()["idempotent-replayed"];
    };
    const choose = async (given: string) => {
      await search.fill(familyName);
      await page.getByRole("button", { name: new RegExp(`^${named(given)}`) }).click();
      await heading(page).filter({ hasText: named(given) }).waitFor();
    };
    /** What the visit's facts say under `term`. */
    const fact = (term: string) => page.locator("dl > div").filter({ has: page.getByText(term, { exact: true }) }).locator("dd").innerText();

    await step("made-up patients' visits are started: eight wait for triage, and one, triaged, for the doctor", async () => {
      await authRoom(1);
      await signInAs(page, seeded("frontdesk"), SEED_PASSWORD);
      await atFrontDesk(page);
      const { facilities } = await ok("the clerk's facilities", clerk.get(`${API_URL}/me/facilities`)) as { facilities: { id: string; name: string }[] };
      facilityId = facilities.find(facility => facility.name === "Sample Hospital")?.id ?? "";
      nurse = await elsewhereAs("triage");
      const { servicePoints } = await ok("the service points", nurse.get(`${API_URL}/service-points`, { headers: as() })) as { servicePoints: { id: string; name: string }[] };
      const clinicId = servicePoints.find(point => point.name === clinic)?.id ?? "";
      for (const [given, sex] of [["Kamau", "male"], ["Wairimu", "female"], ["Odhiambo", "male"], ["Mutiso", "male"], ["Nafula", "female"], ["Wekesa", "male"], ["Kipchoge", "male"], ["Zuri", "female"], ["Atieno", "female"]] as const) {
        const { id } = await ok(`registering ${given}`, clerk.post(`${API_URL}/patients`, { headers: as(), data: { givenName: given, familyName, sex, dateOfBirth: "1988-06-21", noPhoneReason: "no_phone", noIdReason: "not_carried" } }), 201) as { id: string };
        visitIds.set(given, (await ok(`opening ${given}'s visit`, clerk.post(`${API_URL}/encounters`, { headers: as(), data: { patientId: id, kind: "opd" } }), 201) as { id: string }).id);
      }
      await callIn("Atieno");
      const entryId = (await visitOf("Atieno")).queue?.entryId ?? "";
      await ok("Atieno's triage", nurse.post(`${API_URL}/queue-entries/${entryId}/triage`, { headers: as(), data: { allergies: [{ noKnownAllergies: true }], priority: "routine", complaint: "Flows: a headache since yesterday", nextServicePointId: clinicId } }));
    });

    await step("a waiting patient's visit says when they came and where they wait, offers three things that may have happened, and asks to look for them first", async () => {
      await choose("Kamau");
      await link.click();
      expect("when Kamau came", /^Today at \d\d:\d\d, outpatient visit$/.test(await fact("Came")), true);
      expect("where Kamau is", await fact("Where"), "Waiting for Triage");
      const choices = page.getByRole("group", { name: "What happened?" }).getByRole("button");
      expect("what may have happened", await choices.allInnerTexts(), ["Left without being seen", "Queued by mistake", "Visit opened by mistake"]);
      expect("the first, chosen", await choices.first().getAttribute("aria-pressed"), "true");
      await page.getByText(`Look for ${named("Kamau")} first.`, { exact: true }).waitFor();
    });

    await step("marked as having left through a lost answer: held as sent while another patient is chosen, then Try again under the same key closes the visit", async () => {
      const press = `Take ${named("Kamau")} out of the queue and close the visit`;
      const call = await loseMark(page, "Kamau");
      await page.getByRole("button", { name: press }).click();
      await alert(page, "No answer: the connection dropped").waitFor();
      const again = page.getByRole("button", { name: `Try again: take ${named("Kamau")} out of the queue and close the visit` });
      expect("the keyboard, at Try again", await focused(again), true);
      await choose("Wairimu");
      await choose("Kamau");
      const left = page.getByRole("group", { name: "What happened?" }).getByRole("button", { name: "Left without being seen" });
      expect("what happened, held as sent", [await left.getAttribute("aria-pressed"), await left.isDisabled()], ["true", true]);
      expect("Leave the visit as it is, while only Try again goes on", await page.getByRole("button", { name: "Leave the visit as it is" }).count(), 0);
      expect("the answer, replayed", await replayed(page, "Kamau", again), "true");
      await page.unroute(call);
      const keys = keysOf("Kamau");
      expect("one key, sent twice", [keys.length, keys[0] === keys[1]], [2, true]);
      await page.getByRole("status").filter({ hasText: `${named("Kamau")} left without being seen.` }).filter({ hasText: "The visit is closed, and stays on the record." }).waitFor();
      await page.getByRole("button", { name: "Find the next patient" }).waitFor();
      // The answer given again is not kept as the visits: they are read again, and the link goes once they are.
      await link.waitFor({ state: "detached" });
      const visit = await visitOf("Kamau");
      expect("the visit, as the API keeps it", [visit.status, visit.closedHow, visit.queue], ["closed", "left_unseen", null]);
    });

    await step("one queued by mistake is taken out of the Triage queue while the visits are read again, and the visit stays open in no queue, where only a visit opened by mistake is offered", async () => {
      // Read before: the visits show at once while they are read again, and that read brings them as they were.
      const held = await holdRead(page, url => url.pathname === "/encounters" && url.searchParams.has("patientId"));
      await choose("Wairimu");
      await link.click();
      await page.getByRole("button", { name: "Queued by mistake" }).click();
      // The read held has the visit as it was, queued.
      await held.answered();
      await page.getByRole("button", { name: `Take ${named("Wairimu")} out of the Triage queue` }).click();
      await page.getByRole("status").filter({ hasText: `${named("Wairimu")} is out of the Triage queue. The visit stays open.` }).waitFor();
      await held.give();
      const visit = await visitOf("Wairimu");
      expect("the visit, as the API keeps it", [visit.status, visit.queue], ["open", null]);
      await link.click();
      expect("where Wairimu is", await fact("Where"), "In no queue");
      await page.getByText(`${named("Wairimu")} is in no queue, so there is no queue to take them out of.`, { exact: false }).waitFor();
      expect("what may have happened", await page.getByRole("group", { name: "What happened?" }).getByRole("button").allInnerTexts(), ["Visit opened by mistake"]);
      // A reason typed for the one choice offered, never pressed itself, is kept while another patient is open.
      const other = page.getByRole("button", { name: "Other", exact: true });
      const note = page.getByLabel("Anything to add", { exact: true });
      await other.click();
      await note.fill("Flows: kept while away");
      await choose("Kamau");
      await choose("Wairimu");
      await link.click();
      expect("the reason, as the clerk left it", [await other.getAttribute("aria-pressed"), await note.inputValue()], ["true", "Flows: kept while away"]);
      await page.getByRole("button", { name: "Leave the visit as it is" }).click();
      await link.waitFor();
    });

    await step("one in no queue is sent to a clinic from the open visit, somewhere chosen first, through a lost answer and once only; Send to a queue goes while they wait, and is refused when another desk queued them first", async () => {
      const send = page.getByRole("button", { name: "Send to a queue", exact: true });
      const where = page.getByRole("group", { name: "Where should they go?" });
      const call = (url: URL) => url.pathname === `/encounters/${visitIds.get("Wairimu")}/queue`;
      await page.getByText(`${named("Wairimu")} has a visit open already, in no queue.`, { exact: true }).waitFor();
      await send.click();
      await page.getByText(`If ${named("Wairimu")} is waiting for test results, do not send them.`, { exact: true }).waitFor();
      await page.getByRole("button", { name: `Send ${named("Wairimu")} to a queue` }).click();
      await page.getByRole("alert").filter({ hasText: "Choose where they should go." }).waitFor();
      await where.getByRole("button", { name: new RegExp(`^${clinic} \\(\\d+ waiting\\)$`) }).click();

      // Sent, but its answer never comes.
      const keys: string[] = [];
      await page.route(call, async (route) => {
        if (route.request().method() !== "POST")
          return route.continue();
        keys.push(route.request().headers()["idempotency-key"] ?? "");
        const answered = await route.fetch();
        return keys.length === 1 ? route.abort("connectionreset") : route.fulfill({ response: answered });
      });
      await page.getByRole("button", { name: `Send ${named("Wairimu")} to ${clinic}` }).click();
      await alert(page, "No answer: the connection dropped").waitFor();
      await page.getByRole("button", { name: `Try again: send ${named("Wairimu")} to ${clinic}` }).click();
      await page.getByRole("status").filter({ hasText: `${named("Wairimu")} is sent to the ${clinic} queue.` }).waitFor();
      await page.unroute(call);
      expect("one key, sent twice", [keys.length, keys[0] !== "" && keys[0] === keys[1]], [2, true]);
      const sent = (await visitOf("Wairimu")).queue;
      expect("the queue, as the API keeps it", [sent?.servicePointName, sent?.status], [clinic, "waiting"]);
      await page.getByText(`${named("Wairimu")} has a visit open already.`, { exact: true }).waitFor();
      expect("Send to a queue, while they wait", await send.count(), 0);

      // Out again, which offers the queue again; another desk is quicker this time.
      await link.click();
      await page.getByRole("button", { name: "Queued by mistake" }).click();
      await page.getByRole("button", { name: `Take ${named("Wairimu")} out of the ${clinic} queue` }).click();
      await send.click();
      await where.getByRole("button", { name: /^Triage/ }).click();
      await ok("another desk sending Wairimu to the clinic", clerk.post(`${API_URL}/encounters/${visitIds.get("Wairimu")}/queue`, { headers: as(), data: { servicePointId: sent?.servicePointId } }), 201);
      await page.getByRole("button", { name: `Send ${named("Wairimu")} to Triage` }).click();
      await alert(page, "The patient is already in a queue").waitFor();
      await page.getByText(`${named("Wairimu")} is in a queue now: waiting for ${clinic}.`, { exact: true }).waitFor();
      const toRecord = page.getByRole("button", { name: `Back to ${named("Wairimu")}'s record` });
      expect("the keyboard, at the button left", await focused(toRecord), true);
      await toRecord.click();
      await link.click();
      await page.getByRole("button", { name: "Queued by mistake" }).click();
      await page.getByRole("button", { name: `Take ${named("Wairimu")} out of the ${clinic} queue` }).click();
      await page.getByRole("status").filter({ hasText: `${named("Wairimu")} is out of the ${clinic} queue. The visit stays open.` }).waitFor();
    });

    await step("a patient with no ID says why at Correct the details: the reason is put right with one press, and never taken off", async () => {
      await choose("Mutiso");
      await page.getByRole("button", { name: "Correct the details" }).click();
      const why = page.getByRole("group", { name: "Why there is none" });
      const notCarried = why.getByRole("button", { name: "Not carrying it today" });
      const noneHeld = why.getByRole("button", { name: "Has none, such as a young child" });
      expect("the reason, as on the record", await notCarried.getAttribute("aria-pressed"), "true");
      await notCarried.click();
      expect("the reason, pressed again", [await notCarried.getAttribute("aria-pressed"), await page.getByText(/^Changed: /).count()], ["true", 0]);
      await noneHeld.click();
      await page.getByText("Changed: why there is no ID.", { exact: true }).waitFor();
      expect("the reasons", [await notCarried.getAttribute("aria-pressed"), await noneHeld.getAttribute("aria-pressed")], ["false", "true"]);
      await page.getByRole("button", { name: "Leave as it was" }).click();
      await page.getByRole("button", { name: "Correct the details" }).waitFor();
    });

    await step("a visit opened by mistake asks why, then words for Other, each at its field, and is cancelled with the reason kept", async () => {
      await choose("Odhiambo");
      await link.click();
      await page.getByRole("button", { name: "Visit opened by mistake" }).click();
      const cancel = page.getByRole("button", { name: `Cancel ${named("Odhiambo")}'s visit` });
      await cancel.click();
      await page.getByText("Choose why the visit was opened by mistake.", { exact: true }).waitFor();
      expect("the keyboard, at the first reason", await focused(page.getByRole("button", { name: "Opened for the wrong patient" })), true);
      await page.getByRole("button", { name: "Other", exact: true }).click();
      const note = page.getByLabel("Anything to add", { exact: true });
      await note.fill("ab");
      await cancel.click();
      await page.getByText("Say why, in a few words.", { exact: true }).waitFor();
      expect("the keyboard, at the line", await focused(note), true);
      await page.getByRole("button", { name: "Opened for the wrong patient" }).click();
      await note.fill("");
      // Put in at once, the answer is then read again: a read of the visits made while it was awaited may know more.
      let answered = false;
      let readAgain = () => {};
      const read = new Promise<void>(resolve => (readAgain = resolve));
      const onAnswer = (answer: PageResponse) => {
        if (answer.request().method() === "POST" && new URL(answer.url()).pathname === `/encounters/${visitIds.get("Odhiambo")}/cancel`)
          answered = true;
      };
      const onRead = (made: PageRequest) => {
        if (answered && made.method() === "GET" && new URL(made.url()).pathname === "/encounters")
          readAgain();
      };
      page.on("response", onAnswer);
      page.on("request", onRead);
      try {
        await cancel.click();
        await page.getByRole("status").filter({ hasText: `${named("Odhiambo")}'s visit is cancelled.` }).waitFor();
        await within("the visits, read again after the answer", read, 5_000);
      }
      finally {
        page.off("response", onAnswer);
        page.off("request", onRead);
      }
      const visit = await visitOf("Odhiambo");
      expect("the visit, as the API keeps it", [visit.status, visit.cancelReason, visit.queue], ["cancelled", "Opened for the wrong patient", null]);
    });

    await step("one called in at triage while the clerk's form is open is refused: being seen, they are the clinician's", async () => {
      await choose("Mutiso");
      await link.click();
      const press = page.getByRole("button", { name: `Take ${named("Mutiso")} out of the queue and close the visit` });
      await press.waitFor();
      await callIn("Mutiso");
      await press.click();
      await alert(page, "The patient is being seen; the clinician finishes with them first").waitFor();
      expect("the keyboard, at the main button", await focused(press), true);
      expect("the visit, as the API keeps it", (await visitOf("Mutiso")).status, "open");
      await page.getByRole("button", { name: "Leave the visit as it is" }).click();
    });

    const list = page.getByRole("region", { name: "Still open at closing" });
    const row = (group: RegExp, given: string) => list.getByRole("list", { name: group }).getByRole("listitem").filter({ hasText: named(given) });

    await step("at closing, the visits still open are grouped, never called in, work not finished, nothing left, each saying where it stands", async () => {
      await page.getByRole("button", { name: "Visits still open" }).click();
      expect("the address", new URL(page.url()).search, "?closing");
      for (const given of ["Nafula", "Wekesa", "Kipchoge", "Zuri"])
        await row(/^Never called in \d+$/, given).getByText(/^Waiting for Triage since \d\d:\d\d$/).waitFor();
      await row(/^Never called in \d+$/, "Atieno").getByText(/^Waiting for General OPD since \d\d:\d\d$/).waitFor();
      const mutiso = row(/^Work not finished \d+$/, "Mutiso");
      await mutiso.getByText(/^With Triage since \d\d:\d\d$/).waitFor();
      await mutiso.getByText("Not finished", { exact: true }).waitFor();
      await row(/^Nothing left to do \d+$/, "Wairimu").getByText(/^Came at \d\d:\d\d · closes by itself at \d\d:\d\d tomorrow$/).waitFor();
      expect("the visits closed or cancelled, listed", await list.getByText(new RegExp(`^(Kamau|Odhiambo) ${familyName}$`)).count(), 0);
    });

    await step("those ticked are closed in one press through a lost answer, each under a key of its own from the press's and given its own time to answer; one called in meanwhile is said, not closed, nor sent again, and those unticked stay so", async () => {
      const box = page.getByRole("group", { name: "Nobody called these patients in. Tick those who have gone." });
      // Each never called in is ticked: all but Nafula and Wekesa are unticked, as another's, or a later step's.
      for (const tick of await box.getByRole("checkbox").all()) {
        const label = await tick.evaluate(element => element.closest("label")?.textContent ?? "");
        if (!label.startsWith(`${named("Nafula")},`) && !label.startsWith(`${named("Wekesa")},`))
          await tick.uncheck();
      }
      const press = page.getByRole("button", { name: "Close 2 visits: left without being seen" });
      await press.waitFor();
      // Called in after the list was read: refused, first, before the answer lost.
      await callIn("Nafula");
      const call = await loseMark(page, "Wekesa");
      // A slow connection: each answer takes 16 s, longer together than one write waits, but not each.
      const slow = (url: URL) => markCall(url);
      await page.route(slow, async (route) => {
        await new Promise(resolve => setTimeout(resolve, 16_000));
        await route.fallback();
      });
      // Wekesa's mark is lost on its way back, not given up by the page waiting too long.
      const failed: string[] = [];
      const noteFailed = (made: PageRequest) => {
        if (made.method() === "POST" && new URL(made.url()).pathname === `/encounters/${visitIds.get("Wekesa")}/left-unseen`)
          failed.push(made.failure()?.errorText ?? "");
      };
      page.on("requestfailed", noteFailed);
      await press.click();
      await alert(page, "No answer: the connection dropped").waitFor({ timeout: 45_000 });
      page.off("requestfailed", noteFailed);
      await page.unroute(slow);
      expect("Wekesa's mark, how it failed", failed, ["net::ERR_CONNECTION_RESET"]);
      expect("the ticks, held as sent", await box.getByRole("checkbox").first().isDisabled(), true);
      const [answered] = await Promise.all([
        page.waitForResponse(response => new URL(response.url()).pathname === `/encounters/${visitIds.get("Wekesa")}/left-unseen` && response.request().method() === "POST"),
        page.getByRole("button", { name: "Try again: close 2 visits" }).click(),
      ]);
      expect("the answer, replayed", answered.headers()["idempotent-replayed"], "true");
      await page.unroute(call);
      const done = page.getByRole("status").filter({ hasText: "1 visit closed: left without being seen." });
      await done.getByText(`${named("Nafula")}: not closed. The patient is being seen; the clinician finishes with them first`).waitFor();
      const nafula = keysOf("Nafula");
      const wekesa = keysOf("Wekesa");
      const pressKey = (key: string, given: string) => key.endsWith(`.${visitIds.get(given)}`) ? key.slice(0, key.lastIndexOf(".")) : `not of ${given}: ${key}`;
      expect("Nafula's key, sent once: its answer is kept through Try again", nafula.length, 1);
      expect("Wekesa's key, sent twice", [wekesa.length, wekesa[0] === wekesa[1]], [2, true]);
      expect("the press's key, under each", [...new Set([...nafula.map(key => pressKey(key, "Nafula")), ...wekesa.map(key => pressKey(key, "Wekesa"))])].length, 1);
      const closed = await visitOf("Wekesa");
      expect("Wekesa's visit, as the API keeps it", [closed.status, closed.closedHow], ["closed", "left_unseen"]);
      expect("Nafula's visit, as the API keeps it", (await visitOf("Nafula")).status, "open");
      await row(/^Never called in \d+$/, "Wekesa").waitFor({ state: "detached" });
      expect("those ticked, after those unticked stayed so", (await Promise.all((await box.getByRole("checkbox").all()).map(tick => tick.isChecked()))).filter(Boolean).length, 0);
      await page.getByRole("button", { name: "Back to the front desk" }).click();
      await search.waitFor();
      expect("the address", new URL(page.url()).search, "");
    });

    let nursePage: Page | undefined;
    await step("triage: a patient called in who has not come is called once more before the mark, and Is here goes back to them", async () => {
      nurseContext = (await freshContext(browser)).context;
      nursePage = await nurseContext.newPage();
      nursePage.on("request", noteMark);
      await authRoom(1);
      await signInAs(nursePage, seeded("triage"), SEED_PASSWORD);
      await nursePage.waitForURL("**/triage");
      await nursePage.getByRole("button", { name: `Call in ${named("Kipchoge")}` }).click();
      await heading(nursePage).filter({ hasText: named("Kipchoge") }).waitFor();
      await nursePage.getByRole("button", { name: "Patient has gone" }).click();
      await nursePage.getByText(`Call ${named("Kipchoge")} once more first,`, { exact: true }).waitFor();
      expect("the keyboard, at the mark", await focused(nursePage.getByRole("button", { name: `Mark ${named("Kipchoge")} as left without being seen` })), true);
      await nursePage.getByRole("button", { name: `${named("Kipchoge")} is here` }).click();
      const save = nursePage.getByRole("button", { name: "Save and send", exact: true });
      await save.waitFor();
      expect("the keyboard, back on the main button", await focused(save), true);
      expect("marks sent", keysOf("Kipchoge").length, 0);
    });

    await step("triage: once a reading is recorded for the patient since the call, the mark is refused, as they were seen", async () => {
      const on = nursePage as Page;
      await ok("a temperature for Kipchoge, from another computer", (nurse as APIRequestContext).post(`${API_URL}/encounters/${visitIds.get("Kipchoge")}/observations`, { headers: as(), data: { readings: [{ code: "temperature", value: 37 }] } }), 201);
      await on.getByRole("button", { name: "Patient has gone" }).click();
      await on.getByRole("button", { name: `Mark ${named("Kipchoge")} as left without being seen` }).click();
      await alert(on, "Not marked").filter({ hasText: "Something was recorded for the patient since they were called in, so they were seen" }).waitFor();
      expect("the visit, as the API keeps it", (await visitOf("Kipchoge")).status, "open");
    });

    await step("triage: a patient who had gone is marked through a lost answer, then Try again under the same key closes the visit", async () => {
      const on = nursePage as Page;
      await on.getByRole("button", { name: `Call in ${named("Zuri")}` }).click();
      await heading(on).filter({ hasText: named("Zuri") }).waitFor();
      await on.getByRole("button", { name: "Patient has gone" }).click();
      const call = await loseMark(on, "Zuri");
      await on.getByRole("button", { name: `Mark ${named("Zuri")} as left without being seen` }).click();
      await alert(on, "No answer: the connection dropped").waitFor();
      expect("Is here, while only Try again goes on", await on.getByRole("button", { name: `${named("Zuri")} is here` }).count(), 0);
      // What is typed meanwhile would be lost with the visit: the form is held until the mark is answered.
      expect("the complaint, held", await on.getByLabel(`What brings ${named("Zuri")} in today`).isDisabled(), true);
      expect("the answer, replayed", await replayed(on, "Zuri", on.getByRole("button", { name: `Try again: mark ${named("Zuri")} as left` })), "true");
      await on.unroute(call);
      const keys = keysOf("Zuri");
      expect("one key, sent twice", [keys.length, keys[0] === keys[1]], [2, true]);
      await on.getByRole("status").filter({ hasText: `${named("Zuri")} left without being seen.` }).filter({ hasText: "The visit is closed, and stays on the record." }).waitFor();
      const visit = await visitOf("Zuri");
      expect("the visit, as the API keeps it", [visit.status, visit.closedHow], ["closed", "left_unseen"]);
    });

    await step("the doctor marks a patient called in who had gone, an allergy typed saved or dropped first, and the note as it started from the complaint not saved; the clinic's fee is cancelled, and the visit closed", async () => {
      doctorContext = (await freshContext(browser)).context;
      const on = await doctorContext.newPage();
      on.on("request", noteMark);
      await authRoom(1);
      await signInAs(on, seeded("doctor"), SEED_PASSWORD);
      await on.waitForURL("**/consultation**");
      await on.getByRole("button", { name: new RegExp(`^${clinic}`) }).click();
      await on.getByRole("button", { name: `Call in ${named("Atieno")}` }).click();
      await heading(on).filter({ hasText: named("Atieno") }).waitFor();
      const recordAllergy = on.getByRole("button", { name: "Record an allergy" });
      await recordAllergy.click();
      await on.getByLabel("What the patient is allergic to").fill("Flows: penicillin");
      await on.getByRole("button", { name: "Patient has gone" }).click();
      const mark = on.getByRole("button", { name: `Mark ${named("Atieno")} as left without being seen` });
      await mark.click();
      await on.getByText(`Save this allergy before ${named("Atieno")} is marked as gone, or choose Do not record one.`, { exact: true }).waitFor();
      expect("marks sent, with an allergy typed", keysOf("Atieno").length, 0);
      await on.getByRole("button", { name: "Do not record one" }).click();
      const call = await loseMark(on, "Atieno");
      await mark.click();
      await alert(on, "No answer: the connection dropped").waitFor();
      // What is changed meanwhile could land on a closed visit: it waits for the mark's answer.
      expect("an allergy to record, and the diagnosis, held", [await recordAllergy.isDisabled(), await on.getByLabel("Diagnosis", { exact: true }).isDisabled()], [true, true]);
      expect("the answer, replayed", await replayed(on, "Atieno", on.getByRole("button", { name: `Try again: mark ${named("Atieno")} as left` })), "true");
      await on.unroute(call);
      await on.getByRole("status").filter({ hasText: `${named("Atieno")} left without being seen.` }).filter({ hasText: "The visit is closed, and stays on the record." }).waitFor();
      // Closed only once nothing is owed: the clinic's fee, charged at triage, went with the mark.
      const visit = await visitOf("Atieno");
      expect("the visit, as the API keeps it", [visit.status, visit.closedHow], ["closed", "left_unseen"]);
      const { notes } = await ok("Atieno's consultation", doctorContext.request.get(`${API_URL}/encounters/${visitIds.get("Atieno")}/consultation`, { headers: as() })) as { notes: { status: string; history: string | null }[] };
      // Only the complaint, as triage wrote it: not the doctor's words, so nothing was saved, and nothing stood in the mark's way.
      expect("no note saved", notes.length, 0);
    });

    await step("a visit opened by mistake, cancelled while the clerk is on another patient, is said Done on coming back, and the next visit's form opens afresh", async () => {
      const { patientId } = await ok("Odhiambo's visit", clerk.get(`${API_URL}/encounters/${visitIds.get("Odhiambo")}`, { headers: as() })) as { patientId: string };
      const reopen = async () => visitIds.set("Odhiambo", (await ok("opening Odhiambo's visit again", clerk.post(`${API_URL}/encounters`, { headers: as(), data: { patientId, kind: "opd" } }), 201) as { id: string }).id);
      await reopen();
      await choose("Odhiambo");
      await link.click();
      await page.getByRole("button", { name: "Visit opened by mistake" }).click();
      await page.getByRole("button", { name: "Opened for the wrong patient" }).click();
      // The answer is held back until the clerk is on another patient, then let through while they are away.
      const cancelCall = `${API_URL}/encounters/${visitIds.get("Odhiambo")}/cancel`;
      let release = () => {};
      const held = new Promise<void>(resolve => (release = resolve));
      await page.route(cancelCall, async (route) => {
        const answered = await route.fetch();
        await held;
        await route.fulfill({ response: answered });
      });
      const answered = page.waitForResponse(response => response.url() === cancelCall);
      try {
        await page.getByRole("button", { name: `Cancel ${named("Odhiambo")}'s visit` }).click();
        await choose("Mutiso");
      }
      finally {
        release();
      }
      await answered;
      await page.unroute(cancelCall);
      await choose("Odhiambo");
      await page.getByRole("status").filter({ hasText: `${named("Odhiambo")}'s visit is cancelled.` }).waitFor();
      expect("the visit, as the API keeps it", (await visitOf("Odhiambo")).status, "cancelled");
      // Opened once more, and read again: its form is a new one.
      await reopen();
      await choose("Mutiso");
      await choose("Odhiambo");
      await link.click();
      const choices = page.getByRole("group", { name: "What happened?" }).getByRole("button");
      expect("the first, chosen, as for any visit", [await choices.first().getAttribute("aria-pressed"), await page.getByRole("button", { name: "Opened for the wrong patient" }).count()], ["true", 0]);
      await page.getByRole("button", { name: "Leave the visit as it is" }).click();
    });

    await step("a visit started here and cancelled is no longer said to be in its queue once the clerk has corrected the details and come back", async () => {
      await ok("cancelling Odhiambo's visit", clerk.post(`${API_URL}/encounters/${visitIds.get("Odhiambo")}/cancel`, { headers: as(), data: { reason: "Opened for the wrong patient" } }));
      await choose("Mutiso");
      await choose("Odhiambo");
      const [started] = await Promise.all([
        page.waitForResponse(response => response.url() === `${API_URL}/encounters` && response.request().method() === "POST"),
        page.getByRole("button", { name: "Start today's visit" }).click(),
      ]);
      visitIds.set("Odhiambo", (await started.json() as { id: string }).id);
      const inQueue = page.getByRole("status").filter({ hasText: `${named("Odhiambo")} is in the Triage queue.` });
      await inQueue.waitFor();
      await link.click();
      await page.getByRole("button", { name: "Visit opened by mistake" }).click();
      await page.getByRole("button", { name: "Opened for the wrong patient" }).click();
      await page.getByRole("button", { name: `Cancel ${named("Odhiambo")}'s visit` }).click();
      await page.getByRole("status").filter({ hasText: `${named("Odhiambo")}'s visit is cancelled.` }).waitFor();
      await page.getByRole("button", { name: "Correct the details" }).click();
      await page.getByRole("button", { name: "Leave as it was" }).click();
      await page.getByRole("button", { name: "Correct the details" }).waitFor();
      expect("said to be in the Triage queue", await inQueue.count(), 0);
      expect("the visit, as the API keeps it", (await visitOf("Odhiambo")).status, "cancelled");
    });

    await step("every visit still open is marked, or its triage ended, and closed, so no list keeps a made-up patient", async () => {
      if (!facilityId)
        return;
      const still: string[] = [];
      for (const given of visitIds.keys()) {
        const id = visitIds.get(given);
        let visit = await visitOf(given);
        if (visit.status !== "open")
          continue;
        // The nurse may mark a patient called in; the clinic's fee goes with the mark.
        if (visit.queue && nurse)
          await nurse.post(`${API_URL}/encounters/${id}/left-unseen`, { headers: as() });
        visit = await visitOf(given);
        // Seen at triage: it ends with no clinic named, which joins no queue.
        if (visit.status === "open" && visit.queue?.status === "serving")
          await endTriage(visit.queue.entryId, as());
        if ((await visitOf(given)).status === "open")
          await clerk.post(`${API_URL}/encounters/${id}/close`, { headers: as() });
        if ((await visitOf(given)).status === "open")
          still.push(given);
      }
      expect("visits left open", still, []);
    }, { always: true });

    await nurse?.dispose();
    await nurseContext?.close();
    await doctorContext?.close();
    await context.close();
  },
};

const appointmentsFlow: Flow = {
  name: "appointments",
  about: "the clerk opens a made-up patient's appointments, read only then, and finds the review the doctor booked; is asked at once for everything booking needs; saves the answer about texts as it is pressed through a lost answer; corrects the phone from the appointments through a lost answer, left for another patient, and comes back to them as left; books through a lost answer under one key; is refused a move onto a day already booked at that clinic, and moves it to another; cancels with why through a lost answer, the appointment staying on the list; and books a patient with no phone for today, whom Booked for today then lists",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    const familyName = `FlowsA${RUN}`;
    const named = (given: string) => `${given} ${familyName}`;
    const search = page.getByRole("searchbox", { name: "Find a patient" });
    const clerk = context.request;
    let doctor: APIRequestContext | undefined;
    let facilityId = "";
    const as = () => ({ "x-facility-id": facilityId, "origin": APP_URL });
    const ok = async (what: string, sent: Promise<APIResponse>, status = 200) => {
      const answered = await sent;
      expect(what, answered.status(), status);
      return answered.json();
    };
    const patientIds = new Map<string, string>();
    let visitId = "";
    let doctorName = "";
    // Nairobi's today, and days counted from it, said as the screens say them.
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Nairobi" }).format(new Date());
    const ahead = (days: number) => {
      const [y, m, d] = today.split("-").map(Number);
      return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
    };
    const said = (date: string) => {
      const at = new Date(`${date}T00:00:00Z`);
      const words = `${at.toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "long" })} ${at.toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "long" })}`;
      return date.slice(0, 4) === today.slice(0, 4) ? words : `${words} ${date.slice(0, 4)}`;
    };
    const phone = `0700${String(Date.now()).slice(-6)}`;
    const printed = (dialled: string) => `${dialled.slice(0, 4)} ${dialled.slice(4, 7)} ${dialled.slice(7)}`;
    const newPhone = `0701${String(Date.now()).slice(-6)}`;
    interface Listed { id: string; date: string; status: string; servicePoint: { name: string }; bookedBy: { name: string } }
    const listOf = async (given: string) => (await ok(`${given}'s appointments`, clerk.get(`${API_URL}/patients/${patientIds.get(given)}/appointments`, { headers: as() })) as { appointments: Listed[] }).appointments;
    // Every write the page sends, by method and path, with its key.
    const writes: { method: string; path: string; key: string }[] = [];
    let listReads = 0;
    page.on("request", (made) => {
      const url = new URL(made.url());
      if (!url.href.startsWith(API_URL))
        return;
      if (made.method() === "GET" && /^\/patients\/[\w-]+\/appointments$/.test(url.pathname))
        listReads++;
      if (made.method() !== "GET")
        writes.push({ method: made.method(), path: url.pathname, key: made.headers()["idempotency-key"] ?? "" });
    });
    const keysOf = (method: string, path: string) => writes.filter(write => write.method === method && write.path === path).map(write => write.key);
    /** The next `method` to `path` is made, but its answer never reaches the page. */
    const loseNext = async (method: string, path: string) => {
      const call = (url: URL) => url.pathname === path;
      let lost = false;
      await page.route(call, async (route) => {
        if (lost || route.request().method() !== method)
          return route.continue();
        lost = true;
        const answered = await route.fetch();
        if (!answered.ok())
          return route.fulfill({ response: answered });
        await route.abort("connectionreset");
      });
      return async () => page.unroute(call);
    };
    /** Whether the API answered the `method` to `path`, sent again by `press`, with its first answer. */
    const replayed = async (method: string, path: string, press: Locator) => {
      const [answered] = await Promise.all([
        page.waitForResponse(response => new URL(response.url()).pathname === path && response.request().method() === method),
        press.click(),
      ]);
      return answered.headers()["idempotent-replayed"];
    };
    const choose = async (given: string) => {
      await search.fill(familyName);
      await page.getByRole("button", { name: new RegExp(`^${named(given)}`) }).click();
      await heading(page).filter({ hasText: named(given) }).waitFor();
    };
    const appointments = page.getByRole("button", { name: "Appointments", exact: true });
    const row = (date: string) => page.getByRole("region", { name: /'s appointments$/ }).getByRole("listitem").filter({ has: page.getByText(said(date), { exact: true }) });
    const pressed = (name: string) => page.getByRole("button", { name, exact: true }).getAttribute("aria-pressed");
    const noAnswer = page.getByText("No answer: the connection dropped");

    await step("made-up patients are registered, one with a phone, one with none, and the doctor books a review for the first during their visit", async () => {
      await authRoom(1);
      await signInAs(page, seeded("frontdesk"), SEED_PASSWORD);
      await atFrontDesk(page);
      const { facilities } = await ok("the clerk's facilities", clerk.get(`${API_URL}/me/facilities`)) as { facilities: { id: string; name: string }[] };
      facilityId = facilities.find(facility => facility.name === "Sample Hospital")?.id ?? "";
      const { servicePoints } = await ok("the service points", clerk.get(`${API_URL}/service-points`, { headers: as() })) as { servicePoints: { id: string; name: string }[] };
      const general = servicePoints.find(point => point.name === "General OPD")?.id ?? "";
      for (const [given, sex, contact] of [["Baraka", "male", { phone }], ["Imani", "female", { noPhoneReason: "no_phone" }]] as const) {
        const { id } = await ok(`registering ${given}`, clerk.post(`${API_URL}/patients`, { headers: as(), data: { givenName: given, familyName, sex, dateOfBirth: "1990-04-12", noIdReason: "not_carried", ...contact } }), 201) as { id: string };
        patientIds.set(given, id);
      }
      visitId = (await ok("opening Baraka's visit", clerk.post(`${API_URL}/encounters`, { headers: as(), data: { patientId: patientIds.get("Baraka"), kind: "opd" } }), 201) as { id: string }).id;
      doctor = await elsewhereAs("doctor");
      await ok("the doctor's review", doctor.post(`${API_URL}/appointments`, { headers: as(), data: { patientId: patientIds.get("Baraka"), servicePointId: general, date: ahead(3) } }), 201);
      doctorName = (await listOf("Baraka"))[0]?.bookedBy.name ?? "";
    });

    await step("Appointments opens from the record and reads the list only then: the review the doctor booked, with who booked it, to move or cancel", async () => {
      await choose("Baraka");
      expect("the list, read before it was asked for", listReads, 0);
      await appointments.click();
      const review = row(ahead(3));
      await review.waitFor();
      expect("the list, read once it was asked for", listReads, 1);
      await review.getByText(`General OPD · review, booked by ${doctorName}`, { exact: true }).waitFor();
      await review.getByText("Booked", { exact: true }).waitFor();
      await review.getByRole("button", { name: "Move or cancel" }).waitFor();
    });

    await step("booking asks at once for the clinic, the day, the phone checked and the answer about texts, and sends nothing", async () => {
      await page.getByRole("button", { name: "Book the appointment" }).click();
      for (const problem of ["Choose the clinic.", "Choose the day.", "Check the phone number with the patient first.", "Ask whether the patient wants reminder texts first."])
        await page.getByText(problem, { exact: true }).waitFor();
      expect("bookings sent", keysOf("POST", "/appointments").length, 0);
      const first = page.getByRole("group", { name: "Which clinic" }).getByRole("button").first();
      expect("the keyboard, at the first clinic", await first.evaluate(element => element === document.activeElement), true);
    });

    await step("the answer about texts is saved as it is pressed, through a lost answer: Try again sends the one key, and the problem goes", async () => {
      const path = `/patients/${patientIds.get("Baraka")}/sms-reminders`;
      const found = await loseNext("PUT", path);
      await page.getByRole("button", { name: "Yes, send texts", exact: true }).click();
      await noAnswer.waitFor();
      expect("No texts, while the answer is awaited", await page.getByRole("button", { name: "No texts", exact: true }).isDisabled(), true);
      await found();
      expect("the answer given again", await replayed("PUT", path, page.getByRole("button", { name: "Try again: yes, send texts" })), "true");
      await page.getByText("Saved: yes to reminder texts.", { exact: true }).waitFor();
      const keys = keysOf("PUT", path);
      expect("one key, sent twice", [keys.length, new Set(keys).size], [2, 1]);
      // The answer given again is not put in the record, which is read again instead.
      await page.getByRole("button", { name: "Yes, send texts", exact: true, pressed: true }).waitFor();
      expect("the problem about texts", await page.getByText("Ask whether the patient wants reminder texts first.").count(), 0);
      const record = await ok("Baraka's record", clerk.get(`${API_URL}/patients/${patientIds.get("Baraka")}`, { headers: as() })) as { smsReminders: boolean | null };
      expect("the answer, as the API keeps it", record.smsReminders, true);
    });

    await step("No, change it opens Correct the details; the phone corrected through a lost answer and left for another patient, Try again on coming back saves it, and the appointments open again as they were left, asking for the new number to be checked", async () => {
      await page.getByRole("button", { name: "General OPD", exact: true }).click();
      await page.getByRole("button", { name: "In a week", exact: true }).click();
      await page.getByText(said(ahead(7)), { exact: true }).waitFor();
      await page.getByRole("button", { name: "Yes, it is right" }).click();
      expect("the number, checked", await pressed("Yes, it is right"), "true");
      await page.getByRole("button", { name: "No, change it" }).click();
      const field = page.getByLabel("Phone", { exact: true });
      expect("the phone, in the form", await field.inputValue(), printed(phone));
      await field.fill(newPhone);
      const path = `/patients/${patientIds.get("Baraka")}`;
      const found = await loseNext("PATCH", path);
      await page.getByRole("button", { name: "Save the changes" }).click();
      await noAnswer.waitFor();
      await choose("Imani");
      await choose("Baraka");
      await found();
      expect("the answer given again", await replayed("PATCH", path, page.getByRole("button", { name: "Try again: save the changes" })), "true");
      await page.getByText("Saved: the phone number.", { exact: true }).waitFor();
      await page.getByRole("group", { name: `Is ${printed(newPhone)} the right number for Baraka?` }).waitFor();
      expect("the new number, not checked yet", await pressed("Yes, it is right"), "false");
      expect("General OPD, as left", await pressed("General OPD"), "true");
      expect("In a week, as left", await pressed("In a week"), "true");
    });

    await step("booked through a lost answer under one key: held as sent, Try again books once, and the record says Done", async () => {
      await page.getByRole("button", { name: "Yes, it is right" }).click();
      const found = await loseNext("POST", "/appointments");
      const press = `Book ${said(ahead(7))}, General OPD`;
      await page.getByRole("button", { name: press, exact: true }).click();
      await noAnswer.waitFor();
      expect("Back to the record, while the answer is awaited", await page.getByRole("button", { name: "Back to the record" }).count(), 0);
      expect("the clinics, held as sent", await page.getByRole("button", { name: "Dental clinic", exact: true }).isDisabled(), true);
      await found();
      expect("the answer given again", await replayed("POST", "/appointments", page.getByRole("button", { name: `Try again: ${press.charAt(0).toLowerCase()}${press.slice(1)}` })), "true");
      await page.getByText(`Booked at General OPD for ${said(ahead(7))}.`, { exact: true }).waitFor();
      await page.getByText("A reminder text goes at 17:00 the day before, once the SMS service is on.", { exact: true }).waitFor();
      const keys = keysOf("POST", "/appointments");
      expect("one key, sent twice", [keys.length, new Set(keys).size], [2, 1]);
      const booked = (await listOf("Baraka")).filter(listed => listed.date === ahead(7) && listed.status === "booked");
      expect("bookings for that day, as the API keeps them", booked.map(listed => listed.servicePoint.name), ["General OPD"]);
    });

    await step("the review moved onto a day the patient is booked at that clinic is refused, and said; moved to another day, the record says so, and a clinic picked for a new booking stays picked", async () => {
      await appointments.click();
      await page.getByRole("button", { name: "Dental clinic", exact: true }).click();
      await row(ahead(3)).getByRole("button", { name: "Move or cancel" }).click();
      expect("Move it, chosen first", await pressed("Move it"), "true");
      await page.getByRole("button", { name: "In a week", exact: true }).click();
      await page.getByRole("button", { name: `Move it to ${said(ahead(7))}`, exact: true }).click();
      await page.getByText("The patient is already booked at this clinic that day", { exact: true }).waitFor();
      await page.getByRole("button", { name: "In 2 weeks", exact: true }).click();
      await page.getByRole("button", { name: `Move it to ${said(ahead(14))}`, exact: true }).click();
      await page.getByText(`Moved: General OPD, now on ${said(ahead(14))}.`, { exact: true }).waitFor();
      const days = (await listOf("Baraka")).filter(listed => listed.status === "booked").map(listed => listed.date).sort();
      expect("the days booked, as the API keeps them", days, [ahead(7), ahead(14)]);
    });

    await step("cancelling asks why first; cancelled through a lost answer, it stays on the list marked Cancelled, with nothing to move", async () => {
      await appointments.click();
      await row(ahead(7)).waitFor();
      expect("the clinic picked for a new booking, after the move", await pressed("Dental clinic"), "true");
      await row(ahead(7)).getByRole("button", { name: "Move or cancel" }).click();
      await page.getByRole("button", { name: "Cancel it", exact: true }).click();
      const press = page.getByRole("button", { name: "Cancel the appointment", exact: true });
      await press.click();
      await page.getByText("Choose why it is cancelled.", { exact: true }).waitFor();
      const id = (await listOf("Baraka")).find(listed => listed.date === ahead(7))?.id ?? "";
      const path = `/appointments/${id}/cancel`;
      expect("cancellations sent", keysOf("POST", path).length, 0);
      await page.getByRole("button", { name: "The patient asked", exact: true }).click();
      const found = await loseNext("POST", path);
      await press.click();
      await noAnswer.waitFor();
      await found();
      expect("the answer given again", await replayed("POST", path, page.getByRole("button", { name: "Try again: cancel the appointment" })), "true");
      await page.getByText(`Cancelled: General OPD on ${said(ahead(7))}.`, { exact: true }).waitFor();
      await appointments.click();
      const cancelled = row(ahead(7));
      await cancelled.getByText("Cancelled", { exact: true }).waitFor();
      expect("Move or cancel, on the one cancelled", await cancelled.getByRole("button").count(), 0);
    });

    await step("a patient with no phone is asked nothing about a phone or texts, is offered to add one, and is booked for today at another clinic, which Booked for today then lists", async () => {
      await page.getByRole("button", { name: "Back to the record" }).click();
      await choose("Imani");
      await appointments.click();
      await page.getByText(`Imani has no appointments.`, { exact: true }).waitFor();
      await page.getByText("Imani has no phone on file, so no reminder texts.", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Add a phone number" }).waitFor();
      expect("the question about texts", await page.getByRole("group", { name: "Does Imani want reminder texts?" }).count(), 0);
      await page.getByRole("button", { name: "Dental clinic", exact: true }).click();
      await page.getByRole("button", { name: "Another day", exact: true }).click();
      await page.getByLabel("Day", { exact: true }).fill(today);
      await page.getByRole("button", { name: `Book ${said(today)}, Dental clinic`, exact: true }).click();
      await page.getByText(`Booked at Dental clinic for ${said(today)}.`, { exact: true }).waitFor();
      expect("a reminder text, said", await page.getByText("A reminder text goes at 17:00 the day before, once the SMS service is on.").count(), 0);
      const bookedToday = page.getByRole("region", { name: "Booked for today" }).getByRole("listitem").filter({ hasText: named("Imani") });
      await bookedToday.getByText("No time set · Dental clinic", { exact: true }).waitFor();
    });

    await step("every appointment still booked is cancelled, so no list keeps a made-up patient", async () => {
      if (!facilityId)
        return;
      for (const given of patientIds.keys()) {
        for (const listed of await listOf(given)) {
          if (listed.status === "booked")
            await ok(`cancelling ${given}'s appointment`, clerk.post(`${API_URL}/appointments/${listed.id}/cancel`, { headers: as(), data: { reason: "Flows: clean up" } }));
        }
      }
    }, { always: true });

    await step("Baraka's visit is cancelled, so no list keeps a made-up patient", async () => {
      if (facilityId && visitId)
        await ok("cancelling Baraka's visit", clerk.post(`${API_URL}/encounters/${visitId}/cancel`, { headers: as(), data: { reason: "Flows: opened by mistake" } }));
    }, { always: true });

    await doctor?.dispose();
    await context.close();
  },
};

const storesFlow: Flow = {
  name: "stores",
  about: "the storekeeper finds an item, sets the level it is reordered at, receives a delivery someone else checked, once through a lost answer, is refused an expired batch, and reverses a line typed wrong; the technician reads the level, and does not set it",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    const supplier = `Flows Supplies ${RUN}`;
    const batch = `FL-${RUN}`;
    let keeper: APIRequestContext | null = null;
    let facilityId = "";
    let storeId = "";
    let onHand = 0;
    let level = 0;
    let itemId = "";
    interface Held { stockItemId: string; code: string; name: string; onHand: number; reorderLevel: number | null }
    const as = () => ({ "x-facility-id": facilityId, "origin": APP_URL });
    const read = async (path: string) => {
      const answered = await keeper!.get(`${API_URL}${path}`, { headers: as() });
      expect(`reading ${path.split("?")[0]}`, answered.status(), 200);
      return answered.json();
    };
    const heldNow = async () => ((await read(`/stores/${storeId}/stock`)).items as Held[]).find(item => item.stockItemId === itemId)!;
    const item = () => page.getByRole("region", { name: "The item" });
    const delivery = () => page.getByRole("region", { name: "The delivery" });
    const receive = () => delivery().getByRole("button", { name: /^Receive 1 line into/ });
    const openItem = async () => {
      await page.getByLabel("Find an item").fill("paracetamol 500");
      await page.getByRole("region", { name: "Needs attention" }).getByRole("button", { name: /^Open Paracetamol 500/ }).click();
      await item().getByRole("heading", { level: 1 }).filter({ hasText: "Paracetamol 500" }).waitFor();
    };
    const fillLine = async (expires: string) => {
      const choice = delivery().getByLabel("Item", { exact: true });
      await choice.selectOption(itemId);
      await delivery().getByLabel("Batch", { exact: true }).fill(batch);
      await delivery().getByLabel("Expires", { exact: true }).fill(expires);
      await delivery().getByLabel("How many").fill("30");
      await delivery().getByLabel("Counted in").selectOption("loose");
      await delivery().getByLabel("Total cost (KES)").fill("1,500.50");
      await delivery().getByText("For 30 tablets", { exact: true }).waitFor();
    };
    const inDays = (days: number) => new Date(Date.now() + 3 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);

    await step("the storekeeper lands on the stock, and finds an item by its name, with what is on the shelf", async () => {
      await authRoom(1);
      await signInAs(page, seeded("stores"), SEED_PASSWORD);
      await page.waitForURL("**/stock");
      sessions.set(seeded("stores"), await context.storageState());
      keeper = await elsewhereAs("stores");
      facilityId = ((await (await keeper.get(`${API_URL}/me/facilities`)).json()).facilities as { id: string; name: string }[]).find(one => one.name === "Sample Hospital")!.id;
      storeId = ((await read("/stores")).stores as { id: string; kind: string; isActive: boolean }[]).find(one => one.kind === "pharmacy" && one.isActive)!.id;
      const found = ((await read(`/stores/${storeId}/stock`)).items as Held[]).find(one => one.name.startsWith("Paracetamol 500"))!;
      itemId = found.stockItemId;
      onHand = found.onHand;
      level = found.reorderLevel ?? 0;
      await openItem();
      await item().getByText(`${onHand.toLocaleString("en-US")} tablets on the shelf`).waitFor();
    });

    await step("a reorder level that is not a whole number is asked again, and one above the shelf puts the item in Running low", async () => {
      const field = item().getByLabel("Reorder when fewer than");
      await field.fill("2.5");
      await item().getByRole("button", { name: "Save the level" }).click();
      expect("what the field says", (await readOut(field)).includes("Type a whole number: 0 for never."), true);
      await field.fill(String(onHand + 1));
      await item().getByRole("button", { name: "Save the level" }).click();
      await item().getByText("Saved.").waitFor();
      expect("the level kept", (await heldNow()).reorderLevel, onHand + 1);
      await page.getByLabel("Find an item").fill("");
      await page.getByRole("list", { name: /^Running low/ }).getByText("Paracetamol 500").waitFor();
    });

    await step("set back, it leaves Running low by itself", async () => {
      await item().getByLabel("Reorder when fewer than").fill(String(level));
      await item().getByRole("button", { name: "Save the level" }).click();
      await item().getByText("Saved.").waitFor();
      await page.getByRole("region", { name: "Needs attention" }).getByText(`reorder at ${(onHand + 1).toLocaleString("en-US")}`).waitFor({ state: "detached" });
    });

    await step("a delivery with nothing typed is not sent, and the keyboard goes to the first field to fill", async () => {
      await item().getByRole("link", { name: "Receive a delivery" }).click();
      await page.waitForURL("**/deliveries");
      let sent = 0;
      const count = (made: PageRequest) => {
        if (made.method() === "POST" && made.url().endsWith("/goods-received"))
          sent += 1;
      };
      page.on("request", count);
      await receive().click();
      await delivery().getByText("Say who it came from.").waitFor();
      expect("the keyboard at the supplier", await focused(delivery().getByLabel("Supplier")), true);
      page.off("request", count);
      expect("deliveries sent", sent, 0);
    });

    await step("an expired batch is refused on its line, in words, and what was typed stays", async () => {
      await delivery().getByLabel("Supplier").fill(supplier);
      await delivery().getByLabel("Checked by").selectOption({ label: "Faith Atieno" });
      expect("the storekeeper among who may check", await delivery().getByLabel("Checked by").getByRole("option", { name: "Moses Kiprotich" }).count(), 0);
      await fillLine(inDays(-1));
      await receive().click();
      await alert(page, "Line 1: This batch has expired").waitFor();
      expect("the supplier still typed", await delivery().getByLabel("Supplier").inputValue(), supplier);
      expect("on the shelf", (await heldNow()).onHand, onHand);
      // Taken off the delivery, the line's refusal goes with it.
      await delivery().getByRole("button", { name: "Add an item" }).click();
      await delivery().getByRole("button", { name: "Take line 1 off" }).click();
      expect("refusals of a line no longer there", await alert(page, "This batch has expired").count(), 0);
      await fillLine(inDays(-1));
    });

    await step("a delivery half typed is as it was left after another desk was opened", async () => {
      const header = page.locator("header");
      await header.getByRole("link", { name: "Stock" }).click();
      await page.waitForURL("**/stock");
      await header.getByRole("link", { name: "Deliveries" }).click();
      await page.waitForURL("**/deliveries");
      expect("the supplier, the batch and its cost", [await delivery().getByLabel("Supplier").inputValue(), await delivery().getByLabel("Batch", { exact: true }).inputValue(), await delivery().getByLabel("Total cost (KES)").inputValue()], [supplier, batch, "1,500.50"]);
    });

    await step("a batch with 60 days left is told before it is received; a lost answer is tried again under one key, and it is received once", async () => {
      await delivery().getByLabel("Expires", { exact: true }).fill(inDays(60));
      await delivery().getByText("expires in 60 days.").waitFor();
      const keys: (string | undefined)[] = [];
      await page.route("**/goods-received", async (route) => {
        if (route.request().method() !== "POST") {
          await route.fallback();
          return;
        }
        keys.push(route.request().headers()["idempotency-key"]);
        const answered = await route.fetch();
        if (keys.length === 1)
          await route.abort("connectionreset");
        else
          await route.fulfill({ response: answered });
      });
      await receive().click();
      await alert(page, "No answer: the connection dropped").waitFor();
      expect("the supplier held", await delivery().getByLabel("Supplier").isDisabled(), true);
      await delivery().getByRole("button", { name: "Try again" }).click();
      await delivery().getByText(/^Received: GRN-/).waitFor();
      await page.unroute("**/goods-received");
      expect("sent twice under one key", [keys.length, new Set(keys).size, keys[0] !== undefined], [2, 1, true]);
      await delivery().getByText(new RegExp(`${batch} expires on `)).waitFor();
      expect("on the shelf, once", (await heldNow()).onHand, onHand + 30);
    });

    await step("the note names who received and who checked it, and a line typed wrong is reversed with why", async () => {
      await delivery().getByRole("button", { name: "Open the note" }).click();
      await delivery().getByText(supplier).waitFor();
      await delivery().getByText("Moses Kiprotich").waitFor();
      await delivery().getByText("Faith Atieno").waitFor();
      await delivery().getByRole("cell", { name: "KES 1,500.50" }).waitFor();
      await delivery().getByRole("button", { name: /^Reverse line 1, Paracetamol/ }).click();
      await delivery().getByRole("button", { name: "Reverse the line" }).click();
      await delivery().getByText("Say what was typed wrong, in a few words.").waitFor();
      await delivery().getByLabel("Why").fill("Flows: the quantity was typed wrong");
      // The note not read again after it: said, as the line does not show the reversal yet.
      await page.route("**/goods-received/*", route => route.abort("connectionreset"));
      await delivery().getByRole("button", { name: "Reverse the line" }).click();
      await delivery().getByText("Line 1 reversed").waitFor();
      await alert(page, "The delivery could not be read:").waitFor();
      await delivery().getByText("Moses Kiprotich").waitFor();
      await page.unroute("**/goods-received/*");
      await delivery().getByRole("button", { name: "Try again" }).click();
      await delivery().getByText("Reversed: Flows: the quantity was typed wrong").waitFor();
      expect("on the shelf, as before", (await heldNow()).onHand, onHand);
    });

    await step("another delivery starts empty", async () => {
      await page.getByRole("button", { name: "New delivery" }).click();
      expect("the supplier", await delivery().getByLabel("Supplier").inputValue(), "");
      expect("the lines", await delivery().getByRole("group", { name: /^Line \d/ }).count(), 1);
      // The one received is not kept: another desk opened, and back, it is still empty.
      await page.locator("header").getByRole("link", { name: "Stock" }).click();
      await page.waitForURL("**/stock");
      await page.locator("header").getByRole("link", { name: "Deliveries" }).click();
      await page.waitForURL("**/deliveries");
      expect("the supplier, back from another desk", await delivery().getByLabel("Supplier").inputValue(), "");
    });

    await step("the pharmacy technician reads the level, and has no field to change it", async () => {
      const { context: other } = await freshContext(browser);
      try {
        const tech = await other.newPage();
        await authRoom(1);
        await signInAs(tech, seeded("pharmtech"), SEED_PASSWORD);
        await tech.waitForURL("**/pharmacy");
        await tech.locator("header").getByRole("link", { name: "Stock" }).click();
        await tech.getByLabel("Find an item").fill("paracetamol 500");
        await tech.getByRole("button", { name: /^Open Paracetamol 500/ }).click();
        await tech.getByRole("region", { name: "The item" }).getByText("Reorder when fewer than").waitFor();
        expect("buttons to save the level", await tech.getByRole("button", { name: "Save the level" }).count(), 0);
        await tech.getByRole("link", { name: "Receive a delivery" }).waitFor();
      }
      finally {
        await other.close();
      }
    });

    await step("what the flow set is put back", async () => {
      if (keeper && itemId !== "")
        expect("the level put back", (await keeper.put(`${API_URL}/stores/${storeId}/reorder-levels`, { headers: as(), data: { levels: [{ stockItemId: itemId, level }] } })).status(), 200);
      await keeper?.dispose();
      await context.close();
    }, { always: true });
  },
};

const countsFlow: Flow = {
  name: "counts",
  about: "the storekeeper counts one item blind, each box kept as it is left, once through a lost answer; the difference waits for approval, is rejected, and the item is counted again as expected; a batch not on the sheet is added, a count is cancelled with why, and a controlled drug is counted by a pharmacist, before a witness",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    let keeper: APIRequestContext | null = null;
    let finance: APIRequestContext | null = null;
    let facilityId = "";
    let storeId = "";
    let adjustmentId = "";
    interface Held { stockItemId: string; code: string; name: string; onHand: number; batches: { batchId: string; batchNumber: string | null; onHand: number }[] }
    interface Sheet { id: string; number: string; status: string; adjustmentId: string | null; lines: { batchId: string; counted: number | null; difference: number | null }[] }
    let item: Held;
    let other: Held;
    let batches: Held["batches"] = [];
    const as = () => ({ "x-facility-id": facilityId, "origin": APP_URL });
    const read = async (path: string) => {
      const answered = await keeper!.get(`${API_URL}${path}`, { headers: as() });
      expect(`reading ${path.split("?")[0]}`, answered.status(), 200);
      return answered.json();
    };
    const latest = async (): Promise<Sheet> => read(`/stock-takes/${((await read(`/stock-takes?storeId=${storeId}`)).takes as { id: string }[])[0].id}`);
    const heldNow = async (stockItemId: string) => ((await read(`/stores/${storeId}/stock`)).items as Held[]).find(one => one.stockItemId === stockItemId)!;
    /** One count is open at a time, and none starts while a correction waits: what this run or one stopped part way left. */
    const clear = async () => {
      for (const take of (await read(`/stock-takes?storeId=${storeId}&status=counting`)).takes as { id: string }[])
        await keeper!.post(`${API_URL}/stock-takes/${take.id}/cancel`, { headers: as(), data: { reason: "Flows: left open" } });
      const waiting = ((await read(`/stock-adjustments?storeId=${storeId}`)).adjustments as { id: string; status: string }[]).filter(one => one.status === "pending");
      if (waiting.length === 0)
        return;
      finance ??= await elsewhereAs("finance");
      const counted = ((await read(`/stock-takes?storeId=${storeId}`)).takes as { adjustmentId: string | null }[]).map(one => one.adjustmentId);
      for (const one of waiting.filter(each => counted.includes(each.id)))
        await finance.post(`${API_URL}/stock-adjustments/${one.id}/reject`, { headers: as(), data: { reason: "talk_first" } });
    };
    const count = () => page.getByRole("region", { name: "The count" });
    const list = () => page.getByRole("region", { name: "Counts" });
    const boxOf = (batch: string | null) => count().getByRole("textbox", { name: new RegExp(`${batch === null ? "no batch number" : `batch ${batch}`}, counted$`) });
    const finish = () => count().getByRole("button", { name: "Finish the count" });
    /** Waits until `holds`, or fails naming what was waited for. */
    const until = async (what: string, holds: () => Promise<boolean>) => {
      const end = Date.now() + 15_000;
      while (!await holds()) {
        if (Date.now() > end)
          throw new Error(`waited 15 s for ${what}`);
        await page.waitForTimeout(150);
      }
    };
    const saved = async (index: number, quantity: number) => {
      await until(`batch ${index + 1} kept as ${quantity}`, async () => (await latest()).lines.find(line => line.batchId === batches[index].batchId)?.counted === quantity);
    };
    const tick = async (names: string[]) => {
      await list().getByRole("button", { name: "A shelf or some items" }).click();
      for (const name of names)
        await count().getByRole("checkbox", { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")} \\(`) }).check();
      await count().getByRole("button", { name: /^Start the count of/ }).click();
      await count().getByRole("heading", { level: 1, name: /^STK-/ }).waitFor();
    };
    const cancelIt = async (why: string) => {
      await count().getByRole("button", { name: "Stop and cancel it" }).click();
      await count().getByLabel("Why").fill(why);
      await count().getByRole("button", { name: "Cancel the count" }).click();
      await count().getByText("This count was cancelled").waitFor();
    };

    await step("the storekeeper starts a count of one item from its stock, and is not told what is expected", async () => {
      await authRoom(1);
      await signInAs(page, seeded("stores"), SEED_PASSWORD);
      await page.waitForURL("**/stock");
      sessions.set(seeded("stores"), await context.storageState());
      keeper = await elsewhereAs("stores");
      facilityId = ((await (await keeper.get(`${API_URL}/me/facilities`)).json()).facilities as { id: string; name: string }[]).find(one => one.name === "Sample Hospital")!.id;
      storeId = ((await read("/stores")).stores as { id: string; kind: string; isActive: boolean }[]).find(one => one.kind === "pharmacy" && one.isActive)!.id;
      await clear();
      const stock = (await read(`/stores/${storeId}/stock`)).items as Held[];
      item = stock.find(one => one.name.startsWith("Paracetamol 500"))!;
      other = stock.find(one => one.stockItemId !== item.stockItemId && one.batches.length > 0)!;
      batches = item.batches;
      await page.getByLabel("Find an item").fill("paracetamol 500");
      await page.getByRole("button", { name: /^Open Paracetamol 500/ }).click();
      await page.getByRole("button", { name: "Count this item" }).click();
      await page.waitForURL("**/counts");
      await count().getByRole("heading", { level: 1, name: /^STK-/ }).waitFor();
      expect("boxes on the sheet", await count().getByRole("textbox").count(), batches.length);
      const said = (await count().innerText()).replaceAll(",", "");
      for (const batch of batches)
        expect(`the ${batch.onHand} expected of ${batch.batchNumber} is not on the sheet`, new RegExp(`(^|\\D)${batch.onHand}(\\D|$)`, "m").test(said.replaceAll(batch.batchNumber ?? "\0", "")), false);
      expect("what the API gives", (await latest()).lines.every(line => line.difference === null), true);
    });

    await step("finished with nothing counted, it says so and takes the keyboard to the first line", async () => {
      await finish().click();
      await count().getByRole("alert").filter({ hasText: "not counted yet" }).waitFor();
      expect("the keyboard at the first box", await focused(boxOf(batches[0].batchNumber)), true);
      expect("still counting", (await latest()).status, "counting");
    });

    await step("a count that is not a whole number is not sent, and says what to type", async () => {
      let sent = 0;
      const watch = (made: PageRequest) => {
        if (made.method() === "PUT" && made.url().endsWith("/counts"))
          sent += 1;
      };
      page.on("request", watch);
      const box = boxOf(batches[0].batchNumber);
      await box.fill("2.5");
      await page.getByLabel("Find an item or batch").focus();
      await count().getByText("Type a whole number: 0 for none.").first().waitFor();
      expect("what the box says", (await readOut(box)).includes("Type a whole number: 0 for none."), true);
      page.off("request", watch);
      expect("counts sent", sent, 0);
    });

    await step("a box is kept as it is left; a lost answer is tried again under one key", async () => {
      const keys: (string | undefined)[] = [];
      let done = 0;
      await page.route("**/stock-takes/*/counts", async (route) => {
        if (route.request().method() !== "PUT") {
          await route.fallback();
          return;
        }
        keys.push(route.request().headers()["idempotency-key"]);
        const answered = await route.fetch();
        if (keys.length === 1)
          await route.abort("connectionreset");
        else
          await route.fulfill({ response: answered });
        done += 1;
      });
      const box = boxOf(batches[0].batchNumber);
      await box.fill(String(batches[0].onHand - 2));
      await box.press("Enter");
      await alert(page, "No answer: the connection dropped").waitFor();
      expect("the box held", await box.isEditable(), false);
      await count().getByRole("button", { name: "Try again" }).click();
      await alert(page, "No answer: the connection dropped").waitFor({ state: "detached" });
      await until("the second answer", async () => done === 2);
      await page.unroute("**/stock-takes/*/counts");
      expect("sent twice under one key", [keys.length, new Set(keys).size, keys[0] !== undefined], [2, 1, true]);
      await saved(0, batches[0].onHand - 2);
      for (const [index, batch] of batches.entries()) {
        if (index === 0)
          continue;
        await boxOf(batch.batchNumber).fill(String(batch.onHand));
        await boxOf(batch.batchNumber).press("Enter");
        await saved(index, batch.onHand);
      }
      await count().getByText("Every line is counted.").waitFor();
    });

    await step("finished, it shows what differs, which waits for approval, and nothing on the shelf moves", async () => {
      // Typed again and finished without leaving the box by hand: it is kept first.
      await boxOf(batches[0].batchNumber).fill(String(batches[0].onHand - 3));
      await finish().click();
      await count().getByText("Finished: the differences wait for approval").waitFor();
      await count().getByRole("cell", { name: "3 fewer" }).waitFor();
      const sheet = await latest();
      adjustmentId = sheet.adjustmentId!;
      expect("the difference", sheet.lines.find(line => line.batchId === batches[0].batchId)!.difference, -3);
      expect("on the shelf", (await heldNow(item.stockItemId)).onHand, item.onHand);
      await list().getByText("Waiting for approval").first().waitFor();
    });

    await step("another count does not start while it waits, and says why", async () => {
      await list().getByRole("button", { name: "The whole pharmacy" }).click();
      await alert(page, "waits for its correction").waitFor();
      expect("the newest count", (await latest()).adjustmentId, adjustmentId);
    });

    await step("rejected, it says who and why, and its items are counted again, all as expected", async () => {
      finance ??= await elsewhereAs("finance");
      expect("the rejection", (await finance.post(`${API_URL}/stock-adjustments/${adjustmentId}/reject`, { headers: as(), data: { reason: "talk_first" } })).status(), 200);
      await page.reload();
      await list().getByRole("button", { name: /^Open STK-/ }).first().click();
      await count().getByText("The differences were not approved").waitFor();
      await count().getByText("Talk to me first").waitFor();
      await count().getByRole("button", { name: "Count these items again" }).click();
      await finish().waitFor();
      for (const [index, batch] of batches.entries()) {
        await boxOf(batch.batchNumber).fill(String(batch.onHand));
        await boxOf(batch.batchNumber).press("Enter");
        await saved(index, batch.onHand);
      }
      await finish().click();
      await count().getByText("Finished: all as expected").waitFor();
      expect("a correction asked for", (await latest()).adjustmentId, null);
    });

    await step("a batch that is not on the sheet is added with its count, and not one already there; the count is cancelled with why", async () => {
      await tick([item.name]);
      await count().getByRole("button", { name: "A batch on the shelf that is not here" }).click();
      await count().getByLabel("Item", { exact: true }).selectOption(item.stockItemId);
      const choice = count().getByLabel("Batch", { exact: true });
      await until("its batches read", async () => (await count().getByText("Every batch of it received here is on the sheet").count()) > 0 || await choice.isEnabled());
      for (const batch of batches)
        expect(`${batch.batchNumber}, on the sheet, is offered`, await choice.locator(`option[value="${batch.batchId}"]`).count(), 0);
      await count().getByLabel("Item", { exact: true }).selectOption(other.stockItemId);
      await choice.locator(`option[value="${other.batches[0].batchId}"]`).waitFor({ state: "attached" });
      await count().getByRole("button", { name: "Add it to the sheet" }).click();
      await count().getByText("Choose the batch.").waitFor();
      await choice.selectOption(other.batches[0].batchId);
      await count().getByLabel(/^How many/).fill("7");
      // Every other line counted: finished now, the count would go without the batch still being added.
      for (const [index, batch] of batches.entries()) {
        await boxOf(batch.batchNumber).fill(String(batch.onHand));
        await boxOf(batch.batchNumber).press("Enter");
        await saved(index, batch.onHand);
      }
      await finish().click();
      await count().getByRole("alert").filter({ hasText: "is not on the sheet yet" }).waitFor();
      expect("the count, with a batch still being added", (await latest()).status, "counting");
      await count().getByRole("button", { name: "Add it to the sheet" }).click();
      await until("the batch on the sheet", async () => (await boxOf(other.batches[0].batchNumber).inputValue()) === "7");
      expect("kept", (await latest()).lines.find(line => line.batchId === other.batches[0].batchId)?.counted, 7);
      // Finishing waits for a save under way: what was typed in another box meanwhile would be left out of it.
      let drop = () => {};
      const dropped = new Promise<void>((resolve) => {
        drop = resolve;
      });
      await page.route("**/stock-takes/*/counts", async (route) => {
        await dropped;
        await route.abort("connectionreset");
      });
      await boxOf(batches[0].batchNumber).fill(String(batches[0].onHand + 1));
      await finish().click();
      await page.waitForTimeout(300);
      const heldMeanwhile = !await boxOf(other.batches[0].batchNumber).isEditable();
      // Left for another count and come back to, it waits still: a batch added meanwhile would be left out of it too.
      const finishingOne = await count().getByRole("heading", { level: 1 }).innerText();
      const opens = list().getByRole("button", { name: /^Open STK-/ });
      await opens.nth(1).click();
      await count().getByRole("heading", { level: 1, name: finishingOne }).waitFor({ state: "detached" });
      await opens.first().click();
      await count().getByRole("heading", { level: 1, name: finishingOne }).waitFor();
      const heldShownAgain = [!await boxOf(other.batches[0].batchNumber).isEditable(), await count().getByRole("button", { name: "A batch on the shelf that is not here" }).isDisabled()];
      drop();
      await alert(page, "No answer: the connection dropped").waitFor();
      expect("another box, while finishing waits for a save", heldMeanwhile, true);
      expect("the same box and adding a batch, left and come back to", heldShownAgain, [true, true]);
      expect("another box, once finishing stopped", await boxOf(other.batches[0].batchNumber).isEditable(), true);
      await page.unroute("**/stock-takes/*/counts");
      await count().getByRole("button", { name: "Try again" }).click();
      await saved(0, batches[0].onHand + 1);
      await count().getByRole("button", { name: "Stop and cancel it" }).click();
      await count().getByRole("button", { name: "Cancel the count" }).click();
      await count().getByText("Say why, in a few words.").waitFor();
      await count().getByRole("button", { name: "Keep counting" }).click();
      await cancelIt("Flows: counted another day");
      expect("on the shelf", (await heldNow(other.stockItemId)).onHand, other.onHand);
    });

    await step("what was typed waits on its sheet while another count is looked at: behind a save that got no answer, and after a refused one", async () => {
      await tick([item.name, other.name]);
      const first = boxOf(batches[0].batchNumber);
      const second = boxOf(other.batches[0].batchNumber);
      const opens = list().getByRole("button", { name: /^Open STK-/ });
      const number = await count().getByRole("heading", { level: 1 }).innerText();
      const goAway = async () => {
        await opens.nth(1).click();
        await count().getByRole("heading", { level: 1, name: number }).waitFor({ state: "detached" });
      };
      const comeBack = async () => {
        await opens.first().click();
        await count().getByRole("heading", { level: 1, name: number }).waitFor();
      };
      let drop = () => {};
      const dropped = new Promise<void>((resolve) => {
        drop = resolve;
      });
      await page.route("**/stock-takes/*/counts", async (route) => {
        await dropped;
        await route.abort("connectionreset");
      });
      await first.fill("11");
      await first.press("Enter");
      await second.fill("12");
      await page.getByLabel("Find an item or batch").focus();
      await goAway();
      const failed = page.waitForEvent("requestfailed", made => made.url().endsWith("/counts"));
      drop();
      await failed;
      await comeBack();
      await alert(page, "No answer: the connection dropped").waitFor();
      expect("the count sent, and the one behind it", [await first.inputValue(), await second.inputValue()], ["11", "12"]);
      await page.unroute("**/stock-takes/*/counts");
      await count().getByRole("button", { name: "Try again" }).click();
      const keptAs = async (batchId: string, quantity: number) => (await latest()).lines.find(line => line.batchId === batchId)?.counted === quantity;
      await until("both kept", async () => await keptAs(batches[0].batchId, 11) && await keptAs(other.batches[0].batchId, 12));
      // Refused, said, and left: kept when the sheet is opened again, not shown as though it were.
      await page.route("**/stock-takes/*/counts", route => route.fulfill({ status: 409, headers: { "access-control-allow-origin": APP_URL, "access-control-allow-credentials": "true" }, json: { message: "Flows: refused once", code: "flows_refused" } }));
      await second.fill("13");
      await page.getByLabel("Find an item or batch").focus();
      await alert(page, "Flows: refused once").waitFor();
      await page.unroute("**/stock-takes/*/counts");
      await goAway();
      await comeBack();
      await until("the refused count kept", async () => keptAs(other.batches[0].batchId, 13));
      expect("in its box", await second.inputValue(), "13");
      await cancelIt("Flows: only looked at");
    });

    await step("cancelled by someone else meanwhile, the sheet says so and the next count can be started", async () => {
      await tick([item.name]);
      const box = boxOf(batches[0].batchNumber);
      await box.waitFor();
      expect("cancelled elsewhere", (await keeper!.post(`${API_URL}/stock-takes/${(await latest()).id}/cancel`, { headers: as(), data: { reason: "Flows: cancelled elsewhere" } })).status(), 200);
      await box.fill("5");
      await box.press("Enter");
      await count().getByText("This count was cancelled").waitFor();
      await list().getByRole("button", { name: "A shelf or some items" }).waitFor({ timeout: 10_000 });
    });

    await step("the whole pharmacy is one press, and a sheet with a controlled drug is not a storekeeper's to finish", async () => {
      await list().getByRole("button", { name: "The whole pharmacy" }).click();
      await count().getByText("so a pharmacist finishes the count, before a witness").waitFor();
      expect("buttons to finish it", await finish().count(), 0);
      const lines = (await latest()).lines.length;
      await list().getByText(`0 of ${lines} counted`).waitFor();
      await count().getByLabel("Find an item or batch").fill("paracetamol 500");
      expect("lines found", await count().getByRole("textbox").count(), batches.length);
      await cancelIt("Flows: opened by mistake");
    });

    await step("a pharmacist finishes a count of a controlled drug, once its witness is chosen", async () => {
      const morphine = ((await read(`/stores/${storeId}/stock`)).items as Held[]).find(one => one.name.startsWith("Morphine"))!;
      const { context: desk } = await freshContext(browser);
      try {
        const theirs = await desk.newPage();
        await authRoom(1);
        await signInAs(theirs, seeded("pharmacy"), SEED_PASSWORD);
        await theirs.waitForURL("**/pharmacy");
        await theirs.goto(`${APP_URL}/counts`);
        const sheet = theirs.getByRole("region", { name: "The count" });
        await theirs.getByRole("button", { name: "A shelf or some items" }).click();
        await sheet.getByRole("checkbox", { name: /^Morphine/ }).check();
        await sheet.getByRole("button", { name: /^Start the count of/ }).click();
        for (const batch of morphine.batches)
          await sheet.getByRole("textbox", { name: new RegExp(`batch ${batch.batchNumber}, counted$`) }).fill(String(batch.onHand));
        await sheet.getByRole("button", { name: "Finish the count" }).click();
        await sheet.getByText("Choose who saw it counted.").waitFor();
        const witness = sheet.getByLabel("Witnessed by");
        expect("the keyboard, at the witness", await focused(witness), true);
        expect("still counting", (await latest()).status, "counting");
        await witness.selectOption({ label: "Dennis Mutiso" });
        const sent = theirs.waitForRequest(made => made.method() === "POST" && made.url().endsWith("/submit"));
        await sheet.getByRole("button", { name: "Finish the count" }).click();
        expect("the witness sent", typeof ((await sent).postDataJSON() as { witnessId?: string }).witnessId, "string");
        await sheet.getByText("Finished: all as expected").waitFor();
      }
      finally {
        await desk.close();
      }
    });

    await step("no count is left open, and no correction waiting", async () => {
      if (keeper && storeId !== "")
        await clear();
      await finance?.dispose();
      await keeper?.dispose();
      await context.close();
    }, { always: true });
  },
};

const writeOffsFlow: Flow = {
  name: "write-offs",
  about: "the storekeeper asks to write off damaged stock, once through a lost answer, and withdraws it; asked for again and approved, the shelf changes and the disposal form prints; what is found is put back; one rejected says why; an expired batch is offered whole but for what is asked for; and a controlled drug is a pharmacist's to ask for, before a witness",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    let keeper: APIRequestContext | null = null;
    let finance: APIRequestContext | null = null;
    let pharmacist: APIRequestContext | null = null;
    let facilityId = "";
    let storeId = "";
    interface Held { stockItemId: string; name: string; onHand: number; batches: { batchId: string; batchNumber: string | null; expiresOn: string | null; expired: boolean; onHand: number }[] }
    interface Asked { id: string; kind: string; status: string; reason: string | null; requestedBy: string; decidedByName: string | null; disposalFormId: string | null; witnessName: string | null; lines: { batchId: string; quantity: number }[] }
    let item: Held;
    let morphine: Held;
    /** What the flow took off the shelf and has not put back, for the end. */
    let owed = 0;
    const NOTE = `Flows: ${RUN}`;
    const as = () => ({ "x-facility-id": facilityId, "origin": APP_URL });
    const read = async (path: string) => {
      const answered = await keeper!.get(`${API_URL}${path}`, { headers: as() });
      expect(`reading ${path.split("?")[0]}`, answered.status(), 200);
      return answered.json();
    };
    const stockNow = async (): Promise<Held[]> => (await read(`/stores/${storeId}/stock`)).items;
    const heldNow = async () => (await stockNow()).find(one => one.stockItemId === item.stockItemId)!.batches.find(one => one.batchId === item.batches[0].batchId)?.onHand ?? 0;
    /** This run's requests, the newest first. */
    const ours = async (): Promise<Asked[]> => ((await read(`/stock-adjustments?storeId=${storeId}`)).adjustments as Asked[]).filter(one => one.reason?.startsWith(NOTE));
    const decide = async (id: string, how: "approve" | "reject") => {
      finance ??= await elsewhereAs("finance");
      expect(`finance: ${how}`, (await finance.post(`${API_URL}/stock-adjustments/${id}/${how}`, { headers: as(), ...(how === "reject" && { data: { reason: "talk_first" } }) })).status(), 200);
    };
    const request = (on = page) => on.getByRole("region", { name: "The request" });
    const list = (on = page) => on.getByRole("region", { name: "Write-offs" });
    const kind = (name: string, on = page) => request(on).getByRole("button", { name, exact: true });
    const note = (on = page) => request(on).getByLabel("Anything to add (needed for Other)");
    const fill = async (stockItemId: string, batchId: string, quantity: string, on = page) => {
      await request(on).getByLabel("Item", { exact: true }).selectOption(stockItemId);
      const batch = request(on).getByLabel("Batch", { exact: true });
      await batch.locator(`option[value="${batchId}"]`).waitFor({ state: "attached" });
      await batch.selectOption(batchId);
      await request(on).getByLabel(/^How many/).fill(quantity);
    };
    const askFor = async (what: string, button: RegExp, why: string) => {
      await list().getByRole("button", { name: "New write-off" }).click();
      await kind(what).click();
      await fill(item.stockItemId, item.batches[0].batchId, "2");
      await note().fill(`${NOTE} ${why}`);
      await request().getByRole("button", { name: button }).click();
      await request().getByText("Asked: waiting for approval").waitFor();
      return (await ours())[0];
    };
    const reopen = async (what: string) => {
      await page.reload();
      await list().getByRole("list", { name: /^Decided/ }).getByRole("button", { name: new RegExp(`^Open ${what}`) }).first().click();
    };

    await step("the storekeeper opens Write-offs, which lists by itself what has expired on the shelf", async () => {
      await authRoom(1);
      await signInAs(page, seeded("stores"), SEED_PASSWORD);
      await page.waitForURL("**/stock");
      sessions.set(seeded("stores"), await context.storageState());
      keeper = await elsewhereAs("stores");
      facilityId = ((await (await keeper.get(`${API_URL}/me/facilities`)).json()).facilities as { id: string; name: string }[]).find(one => one.name === "Sample Hospital")!.id;
      storeId = ((await read("/stores")).stores as { id: string; kind: string; isActive: boolean }[]).find(one => one.kind === "pharmacy" && one.isActive)!.id;
      const stock = await stockNow();
      item = stock.find(one => one.name.startsWith("Paracetamol 500"))!;
      morphine = stock.find(one => one.name.startsWith("Morphine"))!;
      await page.locator("header").getByRole("link", { name: "Write-offs" }).click();
      await page.waitForURL("**/write-offs");
      expect("Expired, chosen first", await kind("Expired").getAttribute("aria-pressed"), "true");
      const expired = stock.flatMap(one => one.batches).filter(batch => batch.expired && batch.onHand > 0).length;
      if (expired === 0)
        await request().getByText("No batch on the shelf is past its date.").waitFor();
      expect("boxes to type in", await request().getByRole("textbox", { name: /, take off$/ }).count(), expired);
    });

    await step("a request with nothing chosen is not sent, and a controlled drug is not the storekeeper's to ask for", async () => {
      let sent = 0;
      const watch = (made: PageRequest) => {
        if (made.method() === "POST" && made.url().endsWith("/stock-adjustments"))
          sent += 1;
      };
      page.on("request", watch);
      await kind("Damaged").click();
      const ask = request().getByRole("button", { name: "Ask to write off this batch" });
      await ask.click();
      const choice = request().getByLabel("Item", { exact: true });
      expect("what the item says", (await readOut(choice)).includes("Choose the item."), true);
      expect("the keyboard at the item", await focused(choice), true);
      await fill(morphine.stockItemId, morphine.batches[0].batchId, "1");
      await ask.click();
      expect("what the item says of morphine", (await readOut(choice)).includes("a pharmacist asks for it"), true);
      await fill(item.stockItemId, item.batches[0].batchId, "2.5");
      await ask.click();
      expect("what the quantity says", (await readOut(request().getByLabel(/^How many/))).includes("Type a whole number, above 0."), true);
      page.off("request", watch);
      expect("requests sent", sent, 0);
    });

    await step("a lost answer is tried again under one key, and it is asked for once; nothing on the shelf moves", async () => {
      await request().getByLabel(/^How many/).fill("2");
      await note().fill(`${NOTE} dropped`);
      // Another desk opened, and back: it is as it was left.
      await page.locator("header").getByRole("link", { name: "Stock" }).click();
      await page.waitForURL("**/stock");
      await page.locator("header").getByRole("link", { name: "Write-offs" }).click();
      await page.waitForURL("**/write-offs");
      expect("what was typed, back from another desk", [await request().getByLabel(/^How many/).inputValue(), await note().inputValue()], ["2", `${NOTE} dropped`]);
      const keys: (string | undefined)[] = [];
      await page.route("**/stock-adjustments", async (route) => {
        if (route.request().method() !== "POST") {
          await route.fallback();
          return;
        }
        keys.push(route.request().headers()["idempotency-key"]);
        const answered = await route.fetch();
        if (keys.length === 1)
          await route.abort("connectionreset");
        else
          await route.fulfill({ response: answered });
      });
      await request().getByRole("button", { name: "Ask to write off this batch" }).click();
      await alert(page, "No answer: the connection dropped").waitFor();
      expect("the quantity held", await request().getByLabel(/^How many/).isDisabled(), true);
      await request().getByRole("button", { name: "Try again" }).click();
      await request().getByText("Asked: waiting for approval").waitFor();
      await page.unroute("**/stock-adjustments");
      expect("sent twice under one key", [keys.length, new Set(keys).size, keys[0] !== undefined], [2, 1, true]);
      expect("asked for, once", (await ours()).map(one => [one.kind, one.status, one.lines[0].quantity]), [["damaged", "pending", -2]]);
      expect("on the shelf", await heldNow(), item.batches[0].onHand);
      await list().getByRole("list", { name: /^Waiting for approval/ }).getByText("asked by you").first().waitFor();
    });

    await step("an expired batch is offered whole but for what is asked for already; one left out is not sent, and the API's refusal is said on its row", async () => {
      // The seed has no expired batch, and none can be received: this browser is told two are. The API knows they are not.
      await page.route("**/stores/*/stock", async (route) => {
        const answered = await route.fetch();
        const body = await answered.json() as { items: Held[] };
        for (const one of body.items.filter(each => [item.stockItemId, morphine.stockItemId].includes(each.stockItemId)))
          Object.assign(one.batches[0], { expired: true, expiresOn: "2026-11-30" });
        await route.fulfill({ response: answered, json: body });
      });
      await page.reload();
      const batch = item.batches[0];
      const box = request().getByRole("textbox", { name: new RegExp(`batch ${batch.batchNumber}, take off$`) });
      await box.waitFor();
      expect("offered", await box.inputValue(), String(batch.onHand - 2));
      await request().getByText("2 tablets asked for already").waitFor();
      await request().getByText("A controlled drug: a pharmacist asks for it.").waitFor();
      expect("boxes to type in", await request().getByRole("textbox", { name: /, take off$/ }).count(), 1);
      await box.fill("");
      await request().getByRole("button", { name: "Ask to write off", exact: true }).click();
      expect("what the box says", (await readOut(box)).includes("Type how many to take off, of at least one batch."), true);
      expect("the keyboard at the box", await focused(box), true);
      await box.fill("3");
      await request().getByRole("button", { name: "Ask to write off this batch" }).click();
      await alert(page, "That batch has not expired").waitFor();
      expect("what the box says once refused", (await readOut(box)).includes("That batch has not expired"), true);
      expect("still typed", await box.inputValue(), "3");
      expect("requests", (await ours()).length, 1);
      await page.unroute("**/stores/*/stock");
      // Not answered, and nothing expired is left by the next read, as when finance approved it meanwhile: it is still tried again.
      await page.route("**/stock-adjustments", route => (route.request().method() === "POST" ? route.abort("connectionreset") : route.fallback()));
      await request().getByRole("button", { name: "Ask to write off this batch" }).click();
      await alert(page, "No answer: the connection dropped").waitFor();
      await request().getByText("No batch on the shelf is past its date.").waitFor();
      expect("Try again, with nothing expired left", await request().getByRole("button", { name: "Try again" }).count(), 1);
      await page.unroute("**/stock-adjustments");
    });

    await step("whoever asked withdraws it while it waits", async () => {
      await page.reload();
      await list().getByRole("list", { name: /^Waiting for approval/ }).getByRole("button", { name: /^Open Damaged, asked by you/ }).first().click();
      await request().getByText(`${NOTE} dropped`).waitFor();
      await request().getByRole("button", { name: "Withdraw it" }).click();
      await request().getByText("Nothing on the shelf changed.").waitFor();
      expect("the keyboard at the heading", await focused(request().getByRole("heading", { level: 1 })), true);
      expect("withdrawn", (await ours())[0].status, "withdrawn");
      expect("buttons to withdraw it", await request().getByRole("button", { name: "Withdraw it" }).count(), 0);
    });

    await step("approved by finance, the shelf holds 2 fewer, and its disposal form prints", async () => {
      const made = await askFor("Damaged", /^Ask to write off this batch$/, "broken");
      expect("a form before it is approved", await request().getByRole("button", { name: "Print the disposal form" }).count(), 0);
      await decide(made.id, "approve");
      owed = 2;
      await reopen("Damaged");
      const approved = (await ours()).find(one => one.id === made.id)!;
      await request().getByText(approved.decidedByName!).waitFor();
      await request().getByRole("cell", { name: "2 tablets off" }).waitFor();
      const pdf = context.waitForEvent("response", answered => new URL(answered.url()).pathname === `/documents/${approved.disposalFormId}/pdf`);
      await request().getByRole("button", { name: "Print the disposal form" }).click();
      expect("the form", (await within("the form's PDF", pdf)).status(), 200);
      expect("on the shelf", await heldNow(), item.batches[0].onHand - 2);
    });

    await step("what is found goes back onto its batch, with no form to print", async () => {
      const made = await askFor("Found", /^Ask to put this batch back$/, "behind the shelf");
      expect("put back", made.lines[0].quantity, 2);
      await decide(made.id, "approve");
      owed = 0;
      await reopen("Found");
      await request().getByRole("cell", { name: "2 tablets back on" }).waitFor();
      expect("forms to print", await request().getByRole("button", { name: "Print the disposal form" }).count(), 0);
      expect("on the shelf, as before", await heldNow(), item.batches[0].onHand);
    });

    await step("Other needs its words, and goes the way its line says; rejected, it says who and why", async () => {
      await list().getByRole("button", { name: "New write-off" }).click();
      await kind("Other").click();
      await fill(item.stockItemId, item.batches[0].batchId, "1");
      await request().getByLabel("Which way").selectOption({ label: "Put back on the shelf" });
      const ask = request().getByRole("button", { name: "Ask to correct this batch" });
      await ask.click();
      expect("what the note says", (await readOut(note())).includes("Say what happened, in a few words."), true);
      await note().fill(`${NOTE} returned by a ward`);
      await ask.click();
      await request().getByText("Asked: waiting for approval").waitFor();
      const made = (await ours())[0];
      expect("what is asked", [made.kind, made.lines[0].quantity], ["other", 1]);
      await decide(made.id, "reject");
      await reopen("Other");
      await request().getByText("Talk to me first.").waitFor();
      expect("on the shelf", await heldNow(), item.batches[0].onHand);
    });

    await step("a pharmacist asks for a controlled drug, once its witness is chosen", async () => {
      const { context: desk } = await freshContext(browser);
      try {
        const theirs = await desk.newPage();
        await authRoom(1);
        await signInAs(theirs, seeded("pharmacy"), SEED_PASSWORD);
        await theirs.waitForURL("**/pharmacy");
        sessions.set(seeded("pharmacy"), await desk.storageState());
        pharmacist = await elsewhereAs("pharmacy");
        await theirs.locator("header").getByRole("link", { name: "Write-offs" }).click();
        await kind("Lost", theirs).click();
        await fill(morphine.stockItemId, morphine.batches[0].batchId, "1", theirs);
        await note(theirs).fill(`${NOTE} not in the cupboard`);
        const ask = request(theirs).getByRole("button", { name: "Ask to write off this batch" });
        await ask.click();
        const witness = request(theirs).getByLabel("Witnessed by");
        expect("what the witness says", (await readOut(witness)).includes("Choose who saw it."), true);
        expect("the keyboard at the witness", await focused(witness), true);
        await witness.selectOption({ label: "Dennis Mutiso" });
        await ask.click();
        await request(theirs).getByText("Asked: waiting for approval").waitFor();
        await request(theirs).getByText("Dennis Mutiso").waitFor();
        expect("the witness kept", (await ours())[0].witnessName, "Dennis Mutiso");
        await request(theirs).getByRole("button", { name: "Withdraw it" }).click();
        await request(theirs).getByText("Nothing on the shelf changed.").waitFor();
      }
      finally {
        await desk.close();
      }
    });

    await step("no request of this run is left waiting, and the shelf is as it was", async () => {
      if (keeper && storeId !== "") {
        for (const one of (await ours()).filter(each => each.status === "pending")) {
          await keeper.post(`${API_URL}/stock-adjustments/${one.id}/withdraw`, { headers: as() });
          await pharmacist?.post(`${API_URL}/stock-adjustments/${one.id}/withdraw`, { headers: as() });
        }
        if (owed > 0) {
          const back = await keeper.post(`${API_URL}/stock-adjustments`, { headers: as(), data: { storeId, kind: "found", reason: `${NOTE} put back`, lines: [{ batchId: item.batches[0].batchId, quantity: owed }] } });
          await decide(((await back.json()) as { id: string }).id, "approve");
        }
        expect("left waiting", (await ours()).filter(one => one.status === "pending").length, 0);
      }
      await finance?.dispose();
      await pharmacist?.dispose();
      await keeper?.dispose();
      await context.close();
    }, { always: true });
  },
};

const controlledFlow: Flow = {
  name: "controlled-drugs",
  about: "the pharmacist opens morphine's register, read only then, for the days asked for; reads it again once more was entered; prints it as the paper register is laid out, read again first; counts what is in the cupboard from it; is refused one controlled already, and adds a medicine to the controlled list through a lost answer; the administrator reads the register, and neither counts nor adds",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    let pharmacist: APIRequestContext | null = null;
    let facilityId = "";
    let storeId = "";
    interface Listed { code: string; genericName: string; strength: string; form: string; addedByName: string | null; stores: { storeId: string; balance: number }[] }
    interface Entry { quantityIn: number; quantityOut: number; balance: number; patient: { name: string } | null; witness: string | null }
    let morphine: Listed;
    let balance = 0;
    const as = () => ({ "x-facility-id": facilityId, "origin": APP_URL });
    const read = async (path: string) => {
      const answered = await pharmacist!.get(`${API_URL}${path}`, { headers: as() });
      expect(`reading ${path.split("?")[0]}`, answered.status(), 200);
      return answered.json();
    };
    const listed = async () => (await read("/controlled-drugs")).drugs as Listed[];
    const nameOf = (drug: Pick<Listed, "genericName" | "strength" | "form">) => `${drug.genericName} ${drug.strength}, ${drug.form.toLowerCase()}`;
    const today = new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
    const entriesFrom = async (from: string, to: string) => (await read(`/controlled-register?drugCode=${encodeURIComponent(morphine.code)}&storeId=${storeId}&from=${from}&to=${to}`)) as { balanceBefore: number; lines: Entry[] };
    const list = (on = page) => on.getByRole("region", { name: "Controlled drugs", exact: true });
    const panel = (on = page) => on.getByRole("region", { name: "The register", exact: true });
    const sheet = page.locator(".print-sheet");
    const reads: string[] = [];
    page.on("request", (made) => {
      if (made.method() === "GET" && new URL(made.url()).pathname === "/controlled-register")
        reads.push(made.url());
    });
    /** One count is open at a time: what this run or one stopped part way left. */
    const clear = async () => {
      for (const take of (await read(`/stock-takes?storeId=${storeId}&status=counting`)).takes as { id: string }[])
        await pharmacist!.post(`${API_URL}/stock-takes/${take.id}/cancel`, { headers: as(), data: { reason: "Flows: left open" } });
    };

    await step("the pharmacist sees what is controlled here, and no register is read until one is opened", async () => {
      await authRoom(1);
      await signInAs(page, seeded("pharmacy"), SEED_PASSWORD);
      await page.waitForURL("**/pharmacy");
      sessions.set(seeded("pharmacy"), await context.storageState());
      pharmacist = await elsewhereAs("pharmacy");
      facilityId = ((await (await pharmacist.get(`${API_URL}/me/facilities`)).json()).facilities as { id: string; name: string }[]).find(one => one.name === "Sample Hospital")!.id;
      storeId = ((await read("/stores")).stores as { id: string; kind: string; isActive: boolean }[]).find(one => one.kind === "pharmacy" && one.isActive)!.id;
      await clear();
      morphine = (await listed()).find(one => one.genericName === "Morphine")!;
      balance = morphine.stores.find(one => one.storeId === storeId)!.balance;
      await page.getByRole("link", { name: "Controlled drugs" }).click();
      await list().getByRole("listitem").filter({ hasText: "Morphine" }).filter({ hasText: `${balance} ` }).waitFor();
      await panel().getByText("No register open").waitFor();
      expect("registers read", reads.length, 0);
    });

    await step("opened, it shows this month's entries after what was brought forward, ending on the balance now", async () => {
      await list().getByRole("button", { name: `Open ${nameOf(morphine)}` }).click();
      const { balanceBefore, lines } = await entriesFrom(`${today.slice(0, 8)}01`, today);
      const rows = panel().getByRole("row");
      await rows.nth(1).getByText("Brought forward").waitFor();
      expect("the keyboard, at the register's head", await focused(panel().getByRole("heading", { level: 1 })), true);
      expect("rows: the head, what was brought forward, and each entry", await rows.count(), lines.length + 2);
      expect("brought forward", await rows.nth(1).getByRole("cell").last().innerText(), String(balanceBefore));
      expect("the balance at the end", await rows.last().getByRole("cell").last().innerText(), String(balance));
      await panel().getByText(`Balance ${balance} `).waitFor();
      const seen = lines.find(one => one.witness !== null);
      if (seen)
        await panel().getByText(`witness ${seen.witness}`).first().waitFor();
    });

    await step("opened after the balance moved at another desk, it is read with the balance as it is now", async () => {
      const call = (url: URL) => url.pathname === "/controlled-drugs" && url.origin === API_URL;
      // The list as it was read before one went out at another desk.
      await page.route(call, async (route) => {
        const answered = await route.fetch();
        const body = await answered.json() as { drugs: Listed[] };
        for (const store of body.drugs.find(one => one.code === morphine.code)!.stores)
          store.balance += 1;
        await route.fulfill({ response: answered, json: body });
      });
      await page.reload();
      await list().getByRole("listitem").filter({ hasText: "Morphine" }).filter({ hasText: `${balance + 1} ` }).waitFor();
      await page.unrouteAll({ behavior: "wait" });
      await list().getByRole("button", { name: `Open ${nameOf(morphine)}` }).click();
      await panel().getByText(`Balance ${balance} `).waitFor({ timeout: 10_000 });
      await panel().getByRole("row").nth(1).getByText("Brought forward").waitFor();
      expect("more said to be entered since", await panel().getByText("More was entered since this was read.").count(), 0);
    });

    await step("days out of order are not read, and say so at the field; days with nothing entered say that", async () => {
      const before = reads.length;
      const last = panel().getByLabel("To", { exact: true });
      await last.fill("2026-01-01");
      await panel().getByRole("button", { name: "Show these days" }).click();
      await panel().getByText("Choose a day on or after the first.").waitFor();
      expect("the keyboard, at the last day", await focused(last), true);
      expect("registers read", reads.length - before, 0);
      await panel().getByLabel("From", { exact: true }).fill("2026-01-01");
      await panel().getByRole("button", { name: "Show these days" }).click();
      await panel().getByText("Nothing was entered on these days.").waitFor();
      expect("registers read", reads.length - before, 1);
    });

    await step("once more was entered than it shows, it says so, and is read again", async () => {
      await panel().getByLabel("From", { exact: true }).fill(`${today.slice(0, 8)}01`);
      await panel().getByLabel("To", { exact: true }).fill(today);
      const before = reads.length;
      const { lines } = await entriesFrom(`${today.slice(0, 8)}01`, today);
      const came = page.waitForResponse(one => one.request().method() === "GET" && new URL(one.url()).pathname === "/controlled-register");
      await panel().getByRole("button", { name: "Show these days" }).click();
      await (await came).finished();
      await panel().getByText("Reading the register").waitFor({ state: "detached" });
      await page.waitForTimeout(300);
      expect("registers read, for days shown a moment ago", reads.length - before, 1);
      // Early in a month nothing may be entered yet, and it says so.
      expect("said to have nothing entered", await panel().getByText("Nothing was entered on these days.").count(), lines.length === 0 ? 1 : 0);
      // The list told of one more than the register shows, as when a delivery is typed at another desk.
      await page.route(url => url.pathname === "/controlled-drugs" && url.origin === API_URL, async (route) => {
        const answered = await route.fetch();
        const body = await answered.json() as { drugs: Listed[] };
        for (const store of body.drugs.find(one => one.code === morphine.code)!.stores)
          store.balance += 1;
        await route.fulfill({ response: answered, json: body });
      });
      await panel().getByRole("button", { name: "Show these days" }).click();
      await panel().getByText("More was entered since this was read.").waitFor();
      await page.unrouteAll({ behavior: "wait" });
      await panel().getByRole("button", { name: "Read it again" }).click();
      await panel().getByText("More was entered since this was read.").waitFor({ state: "detached" });
    });

    await step("printed, it is read again first, and only the register is on the paper, each entry with its witness", async () => {
      await page.evaluate(() => {
        const seen = globalThis as unknown as { printed: number; print: () => void };
        seen.printed = 0;
        seen.print = () => {
          seen.printed += 1;
        };
      });
      const before = reads.length;
      await panel().getByRole("button", { name: "Print the register" }).click();
      await sheet.waitFor({ state: "attached" });
      expect("times printed", await page.evaluate(() => (globalThis as unknown as { printed: number }).printed), 1);
      expect("read again first", reads.length - before, 1);
      expect("on the screen", await sheet.isVisible(), false);
      const { lines } = await entriesFrom(`${today.slice(0, 8)}01`, today);
      await page.emulateMedia({ media: "print" });
      try {
        expect("on the paper", await sheet.isVisible(), true);
        expect("the desk, on the paper", await page.locator("main").isVisible(), false);
        // The sheet's head and the columns', what was brought forward, each entry, the balance at the end, and where it is signed.
        expect("rows on the paper", await sheet.locator("tr").count(), lines.length + 5);
        const witnessed = lines.filter(one => one.witness !== null);
        expect("witnesses on the paper", (await sheet.locator("tr > td:nth-child(9)").allInnerTexts()).filter(said => said !== "").length, witnessed.length);
      }
      finally {
        await page.emulateMedia({ media: null });
      }
    });

    await step("left while the register is read to be printed, nothing is printed", async () => {
      let answer = () => {};
      const answered = new Promise<void>((resolve) => {
        answer = resolve;
      });
      const call = (url: URL) => url.pathname === "/controlled-register" && url.origin === API_URL;
      await page.route(call, async (route) => {
        await answered;
        await route.continue();
      });
      const came = page.waitForResponse(one => call(new URL(one.url())));
      await panel().getByRole("button", { name: "Print the register" }).click();
      await list().getByRole("button", { name: "Add a controlled item" }).click();
      await page.getByRole("region", { name: "Add a controlled item" }).waitFor();
      answer();
      await (await came).finished();
      await page.waitForTimeout(500);
      expect("times printed, with the one before", await page.evaluate(() => (globalThis as unknown as { printed: number }).printed), 1);
      await page.unroute(call);
    });

    await step("stock that cannot be read says so where the count would start, and is read again", async () => {
      const call = (url: URL) => url.href === `${API_URL}/stores/${storeId}/stock`;
      await page.route(call, route => route.abort("connectionreset"));
      await page.reload();
      await list().getByRole("button", { name: `Open ${nameOf(morphine)}` }).click();
      const failed = panel().getByRole("alert").filter({ hasText: "The stock could not be read" });
      await failed.waitFor();
      await page.unroute(call);
      await failed.getByRole("button", { name: "Try again" }).click();
      await panel().getByRole("button", { name: "Count the morphine now, with a witness" }).waitFor();
      expect("the failure, once read", await failed.count(), 0);
    });

    await step("a press starts the count of what is in the cupboard, and nothing else", async () => {
      await panel().getByRole("button", { name: "Count the morphine now, with a witness" }).click();
      await page.waitForURL("**/counts");
      await page.getByRole("region", { name: "The count" }).getByRole("heading", { level: 1, name: /^STK-/ }).waitFor();
      const [take] = (await read(`/stock-takes?storeId=${storeId}&status=counting`)).takes as { id: string }[];
      const { lines } = await read(`/stock-takes/${take.id}`) as { lines: { name: string }[] };
      expect("what is counted", [...new Set(lines.map(line => line.name.split(" ")[0]))], ["Morphine"]);
      await clear();
    });

    await step("left for another desk while the count starts, that desk stays, and the count is started", async () => {
      let answer = () => {};
      const answered = new Promise<void>((resolve) => {
        answer = resolve;
      });
      const call = (url: URL) => url.pathname === "/stock-takes" && url.origin === API_URL;
      await page.goto(`${APP_URL}/controlled-drugs`);
      await list().getByRole("button", { name: `Open ${nameOf(morphine)}` }).click();
      await page.route(call, async (route) => {
        if (route.request().method() === "POST")
          await answered;
        await route.fallback();
      });
      const came = page.waitForResponse(one => call(new URL(one.url())) && one.request().method() === "POST");
      await panel().getByRole("button", { name: "Count the morphine now, with a witness" }).click();
      await page.getByRole("link", { name: "Stock", exact: true }).click();
      await page.waitForURL("**/stock");
      answer();
      await (await came).finished();
      await page.waitForTimeout(1_000);
      expect("the desk shown", new URL(page.url()).pathname, "/stock");
      expect("counts started", ((await read(`/stock-takes?storeId=${storeId}&status=counting`)).takes as unknown[]).length, 1);
      await page.unroute(call);
      await clear();
    });

    await step("one controlled already is not offered; one that became so meanwhile is refused, and says so", async () => {
      await page.goto(`${APP_URL}/controlled-drugs`);
      await list().getByRole("button", { name: "Add a controlled item" }).click();
      const form = page.getByRole("region", { name: "Add a controlled item" });
      const find = form.getByLabel("Which medicine?");
      const press = form.getByRole("button", { name: "Add it to the controlled list" });
      await press.click();
      await form.getByText("Find the medicine and choose it.").waitFor();
      expect("the keyboard, at the search", await focused(find), true);
      await find.fill("morphine");
      await form.getByRole("listitem").filter({ hasText: nameOf(morphine) }).filter({ hasText: "Controlled already" }).waitFor();
      expect("morphine, to press", await form.getByRole("button", { name: nameOf(morphine), exact: true }).count(), 0);
      // The browser is told it is not controlled, as a search made before someone else added it would say.
      await page.route(url => url.pathname === "/drugs", async (route) => {
        const answered = await route.fetch();
        const { drugs } = await answered.json() as { drugs: object[] };
        await route.fulfill({ response: answered, json: { drugs: drugs.map(drug => ({ ...drug, controlled: false })) } });
      });
      await find.fill("morphine 10");
      await form.getByRole("button", { name: nameOf(morphine), exact: true }).click();
      await press.click();
      await alert(page, "That drug is already controlled here").waitFor();
      await page.unrouteAll({ behavior: "wait" });
    });

    await step("a medicine is added for good through a lost answer, under one key", async () => {
      // The browser is told it was added, and lists it from then on: added for true, it could never be taken off again.
      const adding = ((await read("/drugs?q=ceftriaxone")).drugs as Listed[])[0];
      const added = { code: adding.code, genericName: adding.genericName, strength: adding.strength, form: adding.form, schedule: null, addedAt: new Date().toISOString(), addedByName: "Faith Atieno", stores: [] };
      const name = nameOf(adding);
      await page.goto(`${APP_URL}/controlled-drugs`);
      await list().getByRole("button", { name: "Add a controlled item" }).click();
      const form = page.getByRole("region", { name: "Add a controlled item" });
      const find = form.getByLabel("Which medicine?");
      const press = form.getByRole("button", { name: "Add it to the controlled list" });
      await find.fill(`${adding.genericName} ${adding.strength}`);
      await form.getByRole("button", { name, exact: true }).first().click();
      await form.getByText("It stays on the list for good").waitFor();
      const sent: string[] = [];
      const keys: (string | undefined)[] = [];
      await page.route(url => url.pathname === "/controlled-drugs" && url.origin === API_URL, async (route) => {
        const made = route.request();
        if (made.method() === "GET") {
          const answered = await route.fetch();
          const { drugs } = await answered.json() as { drugs: unknown[] };
          await route.fulfill({ response: answered, json: { drugs: keys.length > 1 ? [...drugs, added] : drugs } });
          return;
        }
        if (made.method() !== "POST") {
          await route.fallback();
          return;
        }
        keys.push(made.headers()["idempotency-key"]);
        sent.push((made.postDataJSON() as { drugCode: string }).drugCode);
        if (keys.length === 1)
          await route.abort("connectionreset");
        else
          await route.fulfill({ status: 201, json: added, headers: { "access-control-allow-origin": APP_URL, "access-control-allow-credentials": "true" } });
      });
      await press.click();
      await alert(page, "No answer: the connection dropped").waitFor();
      expect("another chosen meanwhile", await form.getByRole("button", { name: "Choose another" }).isEnabled(), false);
      await form.getByRole("button", { name: "Try again" }).click();
      await panel().getByRole("heading", { level: 1, name }).waitFor();
      expect("the medicine sent", sent, [adding.code, adding.code]);
      expect("sent twice under one key", [keys.length, new Set(keys).size, keys[0] !== undefined], [2, 1, true]);
      await panel().getByText("Added here by Faith Atieno").waitFor();
      // Not stocked: there is nothing to count.
      expect("a count offered", await panel().getByRole("button", { name: /^Count the/ }).count(), 0);
      await page.unrouteAll({ behavior: "wait" });

      // Another medicine opened while one is being added: its register stays, and the other's is not read.
      let answer = () => {};
      const answered = new Promise<void>((resolve) => {
        answer = resolve;
      });
      await page.goto(`${APP_URL}/controlled-drugs`);
      await list().getByRole("button", { name: "Add a controlled item" }).click();
      await find.fill(`${adding.genericName} ${adding.strength}`);
      await form.getByRole("button", { name, exact: true }).first().click();
      const call = (url: URL) => url.pathname === "/controlled-drugs" && url.origin === API_URL;
      await page.route(call, async (route) => {
        if (route.request().method() !== "POST") {
          await route.fallback();
          return;
        }
        await answered;
        await route.fulfill({ status: 201, json: added, headers: { "access-control-allow-origin": APP_URL, "access-control-allow-credentials": "true" } });
      });
      const came = page.waitForResponse(one => call(new URL(one.url())) && one.request().method() === "POST");
      await press.click();
      await list().getByRole("button", { name: `Open ${nameOf(morphine)}` }).click();
      await panel().getByRole("heading", { level: 1, name: nameOf(morphine) }).waitFor();
      const before = reads.length;
      answer();
      await (await came).finished();
      await page.waitForTimeout(1_000);
      expect("the register shown", await panel().getByRole("heading", { level: 1, name: nameOf(morphine) }).count(), 1);
      expect("another register read", reads.slice(before).filter(one => one.includes(encodeURIComponent(adding.code))).length, 0);
      await page.unrouteAll({ behavior: "wait" });
    });

    await step("the administrator reads and prints the register, and neither counts nor adds", async () => {
      const { context: desk } = await freshContext(browser);
      try {
        const theirs = await desk.newPage();
        await authRoom(1);
        await signInAs(theirs, seeded("admin"), SEED_PASSWORD);
        await theirs.waitForURL("**/approvals");
        await theirs.getByRole("link", { name: "Controlled drugs" }).click();
        await list(theirs).getByRole("button", { name: `Open ${nameOf(morphine)}` }).click();
        await panel(theirs).getByText("Brought forward").waitFor();
        await panel(theirs).getByRole("button", { name: "Print the register" }).waitFor();
        expect("a count offered", await panel(theirs).getByRole("button", { name: /^Count the/ }).count(), 0);
        expect("adding offered", await list(theirs).getByRole("button", { name: "Add a controlled item" }).count(), 0);
      }
      finally {
        await desk.close();
      }
    });

    await step("no count is left open", async () => {
      if (pharmacist && storeId !== "")
        await clear();
      await pharmacist?.dispose();
      await context.close();
    }, { always: true });
  },
};

const loadSheetsFlow: Flow = {
  name: "load-sheets",
  about: "the administrator loads an item list: told what to put right in it, then, the same file corrected and chosen again, asked for the day its prices start, and loaded through a lost answer under one key; then a store's opening stock, checked, loaded once through a lost answer, what has expired said, and never offered again; then the patient list, once per seed, checked and loaded through a lost answer, and after that refused; the sheets are opened from Staff too, and nobody else is given them",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    let admin: APIRequestContext | null = null;
    let finance: APIRequestContext | null = null;
    let keeper: APIRequestContext | null = null;
    let facilityId = "";
    let storeId = "";
    interface Item { id: string; code: string; name: string; baseUnit: string; packSize: number; isActive: boolean; drug: { code: string; controlled: boolean } | null }
    interface Held { batches: { batchId: string; batchNumber: string | null; onHand: number }[] }
    let paracetamol: Item;
    let morphine: Item;
    const CODE = `FLOWS-${RUN.toUpperCase()}`;
    const STORE = `Flows store ${RUN}`;
    const as = () => ({ "x-facility-id": facilityId, "origin": APP_URL });
    const read = async (path: string) => {
      const answered = await admin!.get(`${API_URL}${path}`, { headers: as() });
      expect(`reading ${path.split("?")[0]}`, answered.status(), 200);
      return answered.json();
    };
    const itemsNow = async () => (await read("/stock-items")).items as Item[];
    const ourItem = async () => (await itemsNow()).find(one => one.code === CODE);
    const dayIn = (days: number) => new Date(Date.now() + 3 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
    const panel = (name: string) => page.getByRole("region", { name, exact: true });
    const items = panel("Load the item list");
    const opening = panel("Load the opening stock");
    const steps = panel("Before go-live");
    const patients = panel("Load the patient list");
    const choose = (on: Locator, name: string, rows: string[]) => on.locator("input[type=file]").setInputFiles({ name, mimeType: "text/csv", buffer: Buffer.from(`${rows.join("\r\n")}\r\n`) });
    /** The next load is done by the API and its answer lost; the keys sent, for one to be sent twice. */
    const loseAnswer = async (path: string): Promise<{ keys: (string | undefined)[]; stop: () => Promise<void> }> => {
      const keys: (string | undefined)[] = [];
      const call = (url: URL) => url.href === `${API_URL}${path}`;
      await page.route(call, async (route) => {
        if (route.request().method() !== "POST")
          return route.fallback();
        keys.push(route.request().headers()["idempotency-key"]);
        if (keys.length > 1)
          return route.continue();
        await route.fetch();
        await route.abort("connectionreset");
      });
      return { keys, stop: () => page.unroute(call) };
    };
    const ITEMS = "code,name,category,drug_code,base_unit,pack_size,unit_price";
    const OPENING = "code,batch_number,expires_on,quantity,unit_cost";

    await step("the administrator opens the sheets from Stock, where deliveries have come in already: the opening stock is not offered", async () => {
      await authRoom(1);
      await signInAs(page, seeded("admin"), SEED_PASSWORD);
      await page.waitForURL("**/approvals");
      sessions.set(seeded("admin"), await context.storageState());
      admin = await elsewhereAs("admin");
      facilityId = ((await (await admin.get(`${API_URL}/me/facilities`)).json()).facilities as { id: string; name: string }[]).find(one => one.name === "Sample Hospital")!.id;
      const all = await itemsNow();
      paracetamol = all.find(one => one.name.startsWith("Paracetamol 500"))!;
      morphine = all.find(one => one.drug?.controlled && one.isActive)!;
      await page.getByRole("link", { name: "Stock", exact: true }).click();
      await page.getByRole("link", { name: "Load the sheets" }).click();
      await page.waitForURL("**/load");
      await steps.getByText("Stock has already come in here").waitFor();
      expect("the opening stock offered", await steps.getByRole("button", { name: "Load the opening stock" }).count(), 0);
      await items.waitFor();
    });

    await step("pressed with no sheet, or with a workbook, it says so at the file", async () => {
      await items.getByRole("button", { name: "Load the sheet", exact: true }).click();
      await items.getByText("Choose the sheet first.").waitFor();
      expect("the keyboard, at the file", await focused(items.locator("input[type=file]")), true);
      await items.locator("input[type=file]").setInputFiles({ name: "items.xlsx", mimeType: "application/vnd.ms-excel", buffer: Buffer.from("PK") });
      await items.getByText("This is not a CSV file.").waitFor();
    });

    await step("a sheet with rows to put right shows them first, with the drug list's codes, and is not loaded", async () => {
      const loads: string[] = [];
      const noted = (made: PageRequest) => {
        if (made.method() === "POST" && made.url() === `${API_URL}/stock-items/import`)
          loads.push(made.url());
      };
      page.on("request", noted);
      await choose(items, "items.csv", [ITEMS, `${CODE},Flows gauze,consumable,,roll,12,2.50`, `${CODE}-B,Amoxicillin 250 mg,drug,,capsule,100,5`]);
      await alert(page, "1 row to put right").waitFor();
      const first = items.getByRole("row").nth(1);
      await first.getByText("drug_code: needed for a drug").waitFor();
      await first.getByText(/ is Amoxicillin/i).first().waitFor();
      await items.getByRole("button", { name: "Load 2 rows into the item list" }).click();
      await page.waitForTimeout(300);
      expect("loads sent", loads.length, 0);
      page.off("request", noted);
    });

    await step("while another sheet is read, the one before is no longer there to load", async () => {
      await page.evaluate(() => {
        const seen = globalThis as unknown as { letRead: () => void };
        const read = Blob.prototype.arrayBuffer;
        const held = new Promise<void>((resolve) => {
          seen.letRead = resolve;
        });
        Blob.prototype.arrayBuffer = async function () {
          await held;
          return read.call(this);
        };
      });
      await choose(items, "another.csv", [ITEMS, `${CODE},Flows gauze,consumable,,roll,12,2.50`]);
      await page.waitForTimeout(300);
      const before = await items.getByRole("row").count();
      await page.evaluate(() => (globalThis as unknown as { letRead: () => void }).letRead());
      await items.getByText("another.csv").waitFor();
      expect("rows of the sheet before", before, 0);
    });

    await step("the same file, corrected and chosen again, is ready; the day its prices start is asked for, and it loads once through a lost answer", async () => {
      await choose(items, "items.csv", [ITEMS, `${CODE},Flows gauze,consumable,,roll,12,2.50`, `${paracetamol.code},${paracetamol.name},drug,${paracetamol.drug!.code},${paracetamol.baseUnit},${paracetamol.packSize},`]);
      await items.getByText("All 2 rows are ready to load").waitFor();
      await items.getByRole("row").nth(1).getByText("KES 2.50").waitFor();
      await items.getByRole("row").nth(2).getByText("On the list already").waitFor();
      const press = items.getByRole("button", { name: "Load 2 rows into the item list" });
      await press.click();
      await items.getByText("Choose today, or a day after it.").waitFor();
      const day = items.getByLabel("The day its prices start");
      expect("the keyboard, at the day", await focused(day), true);
      await day.fill(dayIn(7));
      await items.getByText("All 2 rows are ready to load").waitFor();
      const { keys, stop } = await loseAnswer("/stock-items/import");
      await press.click();
      await alert(page, "No answer: the connection dropped").waitFor();
      expect("the file and the day, held", [await items.locator("input[type=file]").isEnabled(), await day.isEnabled()], [false, false]);
      await items.getByRole("button", { name: "Try again" }).click();
      await items.getByText("The item list is loaded").waitFor();
      await stop();
      expect("sent twice under one key", [keys.length, new Set(keys).size, keys[0] !== undefined], [2, 1, true]);
      await items.getByText("Its prices wait in Approvals").waitFor();
      expect("the item, as loaded", [(await ourItem())?.name, (await ourItem())?.packSize], ["Flows gauze", 12]);
      const changes = ((await read("/price-changes?status=pending")).changes as { effectiveFrom: string; lines: { code: string; unitPriceCents: number }[] }[]).filter(one => one.lines.some(line => line.code === CODE));
      expect("one price asked for, from that day", changes.map(one => [one.effectiveFrom, one.lines.map(line => [line.code, line.unitPriceCents])]), [[dayIn(7), [[CODE, 250]]]]);
    });

    await step("a store with nothing in it is offered its opening stock first, checked row by row", async () => {
      const made = await admin!.post(`${API_URL}/stores`, { headers: as(), data: { name: STORE, kind: "other" } });
      expect("the store made", made.status(), 201);
      const store = await made.json() as { id: string };
      storeId = store.id;
      // This browser is told that the made-up store is the only one here, as the pharmacy's has stock.
      await page.route(url => url.href === `${API_URL}/stores`, async route => route.request().method() === "GET" ? route.fulfill({ response: await route.fetch(), json: { stores: [store] } }) : route.fallback());
      await page.reload();
      await opening.getByText(`Into ${STORE}`).waitFor();
      await choose(opening, "opening.csv", [OPENING, `${paracetamol.code},FLOWS-1,${dayIn(400)},1000,0.45`, `${morphine.code},FLOWS-2,${dayIn(400)},20,150`, `${CODE}-NO,FLOWS-3,${dayIn(400)},5,1`]);
      await alert(page, "1 row to put right").waitFor();
      await opening.getByRole("row").nth(1).getByText("import the item list first").waitFor();
      await opening.getByRole("row").filter({ hasText: morphine.code }).getByText("Controlled: opens its register").waitFor();
      await opening.getByRole("row").filter({ hasText: "FLOWS-1" }).getByText("KES 450").waitFor();
    });

    await step("put right, it loads once through a lost answer, says what has expired, and is not offered again", async () => {
      await choose(opening, "opening.csv", [OPENING, `${paracetamol.code},FLOWS-1,${dayIn(400)},1000,0.45`, `${paracetamol.code},FLOWS-2,${dayIn(30)},10,0.45`, `${paracetamol.code},FLOWS-3,${dayIn(-1)},4,0.50`]);
      await opening.getByText("All 3 rows are ready to load").waitFor();
      await opening.getByRole("row").filter({ hasText: "FLOWS-2" }).getByText("Expires in 30 days").waitFor();
      await opening.getByRole("row").filter({ hasText: "FLOWS-3" }).getByText(/^Expired on .*: to write off$/).waitFor();
      const { keys, stop } = await loseAnswer(`/stores/${storeId}/opening-stock`);
      await opening.getByRole("button", { name: `Load 3 rows into ${STORE}` }).click();
      await alert(page, "No answer: the connection dropped").waitFor();
      await opening.getByRole("button", { name: "Try again" }).click();
      await opening.getByText("The opening stock is loaded").waitFor();
      await stop();
      expect("sent twice under one key", [keys.length, new Set(keys).size, keys[0] !== undefined], [2, 1, true]);
      await opening.getByText("1 batch has expired").waitFor();
      const held = ((await read(`/stores/${storeId}/stock`)).items as Held[]).flatMap(one => one.batches).map(batch => [batch.batchNumber, batch.onHand]).sort();
      expect("the shelf, loaded once", held, [["FLOWS-1", 1000], ["FLOWS-2", 10], ["FLOWS-3", 4]]);
      await steps.getByText(/^3 batches, /).waitFor();
      await page.reload();
      await steps.getByText("Loaded", { exact: true }).waitFor();
      expect("the opening stock offered", await steps.getByRole("button", { name: "Load the opening stock" }).count(), 0);
      await items.waitFor();
    });

    const TAG = RUN.replace(/\d/g, digit => "abcdefghij"[Number(digit)]);
    const PATIENTS = "name,sex,age,seen_on,phone,op_number,residence";
    const loadedOnce = "The patient list is loaded once, and it has been";
    let patientsLoaded = false;
    await step("the patient list is opened from Staff, the third sheet; once per seed, its rows to put right are shown first, and it is not loaded", async () => {
      const checked = await admin!.post(`${API_URL}/patients/import/preview`, { headers: as(), data: { csv: `${PATIENTS}\r\nAchieng Flowsp${TAG},F,34,2024-03-31,,,\r\n` } });
      patientsLoaded = checked.status() === 409;
      if (!patientsLoaded)
        expect("checking the patient list", checked.status(), 200);
      await page.locator("header").getByRole("link", { name: "Staff", exact: true }).click();
      await page.getByRole("link", { name: "Load the sheets" }).click();
      await page.waitForURL("**/load");
      await steps.getByRole("button", { name: "Load the patient list" }).click();
      await patients.waitFor();
      if (patientsLoaded)
        return;
      const loads: string[] = [];
      const noted = (made: PageRequest) => {
        if (made.method() === "POST" && made.url() === `${API_URL}/patients/import`)
          loads.push(made.url());
      };
      page.on("request", noted);
      await choose(patients, "patients.csv", [PATIENTS, `Achieng Flowsp${TAG},F,34,2024-03-31,0712 345 678,FLP/${TAG}/1,Nyeri`, `Otieno Flowsp${TAG},M,many,2024-03-31,,,`]);
      await alert(page, "1 row to put right").waitFor();
      await patients.getByRole("row").nth(1).getByText("age: whole years, 0 to 120").waitFor();
      await patients.getByRole("button", { name: "Load 2 patients" }).click();
      await page.waitForTimeout(300);
      expect("loads sent", loads.length, 0);
      page.off("request", noted);
    });

    await step("put right, it says who may be the same person and who is given a number, and loads once through a lost answer; then it is refused", async () => {
      if (!patientsLoaded) {
        await choose(patients, "patients.csv", [PATIENTS, `Achieng Flowsp${TAG},F,34,2024-03-31,0712 345 678,FLP/${TAG}/1,Nyeri`, `Otieno Flowsp${TAG},M,50,2024-03-31,,,`, `Achieng Flowsp${TAG},F,35,2024-03-31,,,Nyeri`]);
        await patients.getByText("All 3 rows are ready to load").waitFor();
        await patients.getByRole("row").filter({ hasText: `FLP/${TAG.toUpperCase()}/1` }).getByText("Female").waitFor();
        await patients.getByRole("row").nth(3).getByText("may be the same person as row 2").waitFor();
        await patients.getByRole("row").nth(2).getByText("Given the next number").waitFor();
        const { keys, stop } = await loseAnswer("/patients/import");
        await patients.getByRole("button", { name: "Load 3 patients" }).click();
        await alert(page, "No answer: the connection dropped").waitFor();
        expect("the file, held", await patients.locator("input[type=file]").isEnabled(), false);
        await patients.getByRole("button", { name: "Try again" }).click();
        await patients.getByText("The patient list is loaded").waitFor();
        await stop();
        expect("sent twice under one key", [keys.length, new Set(keys).size, keys[0] !== undefined], [2, 1, true]);
        expect("patients loaded", await patients.getByRole("definition").first().textContent(), "3");
        await page.reload();
        await steps.getByRole("button", { name: "Load the patient list" }).click();
      }
      await choose(patients, "patients.csv", [PATIENTS, `Achieng Flowsp${TAG},F,34,2024-03-31,,,`]);
      await patients.getByText(loadedOnce).waitFor();
    });

    await step("with no pharmacy store set up, the patient list is still offered, and only the opening stock waits for one", async () => {
      // The list of stores says there are none: the patient list needs no store.
      const storesCall = (url: URL) => url.pathname === "/stores";
      await page.route(storesCall, async (route) => {
        if (route.request().method() !== "GET")
          return route.fallback();
        const answered = await route.fetch();
        await route.fulfill({ response: answered, json: { stores: [] } });
      });
      try {
        await page.reload();
        await steps.getByText("No pharmacy store is set up here yet").waitFor();
        expect("the opening stock offered", await steps.getByRole("button", { name: "Load the opening stock" }).count(), 0);
        await steps.getByRole("button", { name: "Load the patient list" }).click();
        await choose(patients, "patients.csv", [PATIENTS, `Achieng Flowsp${TAG},F,34,2024-03-31,,,`]);
        await patients.getByText(loadedOnce).waitFor();
      }
      finally {
        await page.unroute(storesCall);
      }
    });

    await step("the storekeeper is not offered the sheets, nor given them at their address", async () => {
      const { context: desk } = await freshContext(browser);
      try {
        const theirs = await desk.newPage();
        await authRoom(1);
        await signInAs(theirs, seeded("stores"), SEED_PASSWORD);
        await theirs.waitForURL("**/stock");
        sessions.set(seeded("stores"), await desk.storageState());
        await theirs.getByLabel("Find an item").waitFor();
        expect("the sheets offered", await theirs.getByRole("link", { name: "Load the sheets" }).count(), 0);
        await theirs.goto(`${APP_URL}/load`);
        await theirs.getByRole("heading", { name: "The administrator loads the sheets" }).waitFor();
        expect("a file asked for", await theirs.locator("input[type=file]").count(), 0);
      }
      finally {
        await desk.close();
      }
    });

    await step("the price asked for is withdrawn, the made-up store emptied and retired, and the made-up item retired", async () => {
      if (admin && facilityId !== "") {
        // One stopped part way left its own too.
        const prices = ((await read("/price-changes?status=pending")).changes as { id: string; lines: { code: string }[] }[]).filter(one => one.lines.some(line => line.code.startsWith("FLOWS-")));
        for (const { id } of prices)
          expect("withdrawing the price", (await admin.post(`${API_URL}/price-changes/${id}/withdraw`, { headers: as() })).status(), 200);
        const stores = ((await read("/stores")).stores as { id: string; name: string; isActive: boolean }[]).filter(one => one.isActive && one.name.startsWith("Flows store "));
        for (const { id } of stores) {
          const lines = ((await read(`/stores/${id}/stock`)).items as Held[]).flatMap(one => one.batches).filter(batch => batch.onHand > 0).map(batch => ({ batchId: batch.batchId, quantity: -batch.onHand }));
          if (lines.length > 0) {
            keeper ??= await elsewhereAs("stores");
            const asked = await keeper.post(`${API_URL}/stock-adjustments`, { headers: as(), data: { storeId: id, kind: "other", reason: `Flows: ${RUN} emptied`, lines } });
            expect("emptying the store", asked.status(), 201);
            finance ??= await elsewhereAs("finance");
            expect("finance: approve", (await finance.post(`${API_URL}/stock-adjustments/${((await asked.json()) as { id: string }).id}/approve`, { headers: as() })).status(), 200);
          }
          expect("retiring the store", (await admin.patch(`${API_URL}/stores/${id}`, { headers: as(), data: { isActive: false } })).status(), 200);
        }
        for (const made of (await itemsNow()).filter(one => one.isActive && one.code.startsWith("FLOWS-")))
          expect("retiring the item", (await admin.patch(`${API_URL}/stock-items/${made.id}`, { headers: as(), data: { isActive: false } })).status(), 200);
      }
      await finance?.dispose();
      await keeper?.dispose();
      await admin?.dispose();
      await context.close();
    }, { always: true });
  },
};

const staffFlow: Flow = {
  name: "staff",
  about: "the administrator invites someone as a doctor, told what is missing first and through a lost answer under one key; withdraws it and invites them again as a records clerk; once they have joined, adds the nurse's role with a licence and a private record in one press, through a lost answer, then changes the licence alone; names them stand-in for the finance manager and ends it; keeps them, then ends their access; is not offered ending their own; finance is not given the desk",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    let admin: APIRequestContext | null = null;
    let facilityId = "";
    let memberId = "";
    interface Member { id: string; email: string; roles: string[]; sensitiveCategories: string[]; licence: { profession: string; number: string; expiresOn: string } | null }
    interface Invitation { id: string; email: string; state: string; roles: string[]; licence: { number: string } | null }
    interface StandIn { id: string; membershipId: string; forRole: string; startsOn: string; endsOn: string; state: string }
    const NAME = `Flows Staff ${RUN.toUpperCase()}`;
    const EMAIL = madeUp("staff");
    const as = () => ({ "x-facility-id": facilityId, "origin": APP_URL });
    const read = async (path: string) => {
      const answered = await admin!.get(`${API_URL}${path}`, { headers: as() });
      expect(`reading ${path}`, answered.status(), 200);
      return answered.json();
    };
    const members = async () => (await read("/staff/members")).members as Member[];
    const ours = async () => (await members()).find(one => one.email === EMAIL);
    const invitations = async () => ((await read("/staff/invitations")).invitations as Invitation[]).filter(one => one.email === EMAIL);
    const standIns = async () => ((await read("/stand-ins")).standIns as StandIn[]).filter(one => one.membershipId === memberId);
    const dayIn = (days: number) => new Date(Date.now() + 3 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
    const region = (name: string) => page.getByRole("region", { name, exact: true });
    const list = (title: string) => page.getByRole("list", { name: new RegExp(`^${title} \\d+$`) });
    const form = region("Invite someone new");
    const panel = region(NAME);
    /** The next write to an address `call` matches is done by the API and its answer lost; the keys of every such write. */
    const loseAnswer = async (call: (url: URL) => boolean, method: string): Promise<{ keys: (string | undefined)[]; stop: () => Promise<void> }> => {
      const keys: (string | undefined)[] = [];
      let lost = false;
      await page.route(call, async (route) => {
        if (route.request().method() !== method)
          return route.fallback();
        keys.push(route.request().headers()["idempotency-key"]);
        if (lost)
          return route.continue();
        lost = true;
        await route.fetch();
        await route.abort("connectionreset");
      });
      return { keys, stop: () => page.unroute(call) };
    };

    await step("the administrator opens Staff from Approvals, and finds people by name or email", async () => {
      await authRoom(1);
      await signInAs(page, seeded("admin"), SEED_PASSWORD);
      await page.waitForURL("**/approvals");
      sessions.set(seeded("admin"), await context.storageState());
      admin = await elsewhereAs("admin");
      facilityId = ((await (await admin.get(`${API_URL}/me/facilities`)).json()).facilities as { id: string; name: string }[]).find(one => one.name === "Sample Hospital")!.id;
      await page.locator("header").getByRole("link", { name: "Staff", exact: true }).click();
      await page.waitForURL("**/staff");
      await region("Nobody open").waitFor();
      const find = page.getByLabel("Find someone");
      await find.fill("cashier@sample");
      expect("found by email", await list("Everyone").getByRole("listitem").count(), 1);
      await find.fill("nobody by this name");
      await page.getByText("Nobody here by that name or email.").waitFor();
      await find.fill("");
    });

    await step("an invitation sent empty says what is missing, a doctor's asks for the licence, and it is sent once through a lost answer", async () => {
      await page.getByRole("button", { name: "Invite someone new" }).click();
      const press = form.getByRole("button", { name: "Send the invitation" });
      await press.click();
      await form.getByText("Type their name.").waitFor();
      expect("the keyboard, at the name", await focused(form.getByLabel("Full name")), true);
      await form.getByLabel("Full name").fill(NAME);
      await form.getByLabel("Email").fill(EMAIL);
      await press.click();
      await form.getByText("Choose at least one role.").waitFor();
      expect("the keyboard, at the roles", await focused(form.locator("fieldset", { hasText: "Choose at least one role." })), true);
      await form.getByRole("button", { name: "Doctor", exact: true }).click();
      expect("the profession asked", await form.getByRole("group", { name: "The licence is held as" }).count(), 0);
      await press.click();
      await form.getByText("Type the licence number.").waitFor();
      await form.getByLabel("Licence, KMPDC").fill(`FLOWS-${RUN.toUpperCase()}-1`);
      await form.getByLabel("Last valid day").fill(dayIn(400));
      const { keys, stop } = await loseAnswer(url => url.href === `${API_URL}/staff/invitations`, "POST");
      await press.click();
      await alert(page, "No answer: the connection dropped").waitFor();
      expect("the name, held", await form.getByLabel("Full name").isEnabled(), false);
      await form.getByRole("button", { name: "Try again" }).click();
      await panel.getByRole("button", { name: "Withdraw invitation" }).waitFor();
      await stop();
      expect("sent twice under one key", [keys.length, new Set(keys).size, keys[0] !== undefined], [2, 1, true]);
      await list("Invited").getByRole("listitem").filter({ hasText: NAME }).getByText("Not accepted yet").waitFor();
      expect("invited once, as a doctor with the licence", (await invitations()).map(one => [one.state, one.roles, one.licence?.number]), [["pending", ["doctor"], `FLOWS-${RUN.toUpperCase()}-1`]]);
    });

    let sentAgain = 0;
    await step("withdrawn, the form opens again filled in, and they are invited again as a records clerk", async () => {
      await panel.getByRole("button", { name: "Withdraw invitation" }).click();
      await form.getByText("The invitation is withdrawn.").waitFor();
      expect("the name, filled in", await form.getByLabel("Full name").inputValue(), NAME);
      await form.getByRole("button", { name: "Doctor", exact: true }).click();
      await form.getByRole("button", { name: "Records clerk", exact: true }).click();
      expect("a licence asked", await form.getByLabel("Last valid day").count(), 0);
      sentAgain = Date.now();
      await form.getByRole("button", { name: "Send the invitation" }).click();
      await panel.getByRole("button", { name: "Withdraw invitation" }).waitFor();
      expect("one withdrawn, one waiting", (await invitations()).map(one => [one.state, one.roles]).sort(), [["pending", ["records_clerk"]], ["revoked", ["doctor"]]]);
    });

    await step("once they have joined, they are in Everyone and no longer invited", async () => {
      const token = new URL(await emailedLink(EMAIL, "/accept-invitation", sentAgain)).searchParams.get("token");
      const accepted = await admin!.post(`${API_URL}/invitations/accept`, { data: { token, password: "chosen-password-1" }, headers: { origin: APP_URL } });
      if (accepted.status() === 429)
        rateLimited = accepted.headers()["retry-after"] ?? null;
      expect("accepting the invitation", accepted.status(), 200);
      memberId = (await ours())!.id;
      await page.reload();
      await page.getByLabel("Find someone").fill(EMAIL);
      await list("Everyone").getByRole("button", { name: `Open ${NAME}` }).click();
      await panel.getByRole("heading", { level: 1, name: NAME }).waitFor();
      expect("still invited", await page.getByRole("button", { name: `Open ${NAME}` }).count(), 0);
    });

    await step("nothing changed is said so; a second profession is asked for only when the roles span two", async () => {
      await panel.getByRole("button", { name: "Save the changes" }).click();
      await panel.getByText("Nothing has changed yet.").waitFor();
      await panel.getByRole("button", { name: "Nurse", exact: true }).click();
      await panel.getByLabel("Licence, NCK").waitFor();
      await panel.getByRole("button", { name: "Doctor", exact: true }).click();
      await panel.getByRole("group", { name: "The licence is held as" }).waitFor();
      await panel.getByRole("button", { name: "Doctor", exact: true }).click();
      expect("the profession asked", await panel.getByRole("group", { name: "The licence is held as" }).count(), 0);
    });

    await step("the nurse's role, its licence and a private record are saved by one press, through a lost answer part way", async () => {
      const press = panel.getByRole("button", { name: `Save ${NAME}'s roles` });
      await press.click();
      await panel.getByText("Type the licence number.").waitFor();
      await panel.getByLabel("Licence, NCK").fill(`FLOWS-${RUN.toUpperCase()}-2`);
      await panel.getByLabel("Last valid day").fill(dayIn(300));
      await panel.getByRole("button", { name: "HIV, STIs and TB" }).click();
      // The roles' answer comes back; the private records' is lost the first time.
      const keys: (string | undefined)[] = [];
      let lost = false;
      const call = (url: URL) => url.href === `${API_URL}/staff/members/${memberId}/roles` || url.href === `${API_URL}/staff/members/${memberId}/sensitive-access`;
      await page.route(call, async (route) => {
        keys.push(route.request().headers()["idempotency-key"]);
        if (lost || !route.request().url().endsWith("/sensitive-access"))
          return route.continue();
        lost = true;
        await route.fetch();
        await route.abort("connectionreset");
      });
      await panel.getByRole("button", { name: "Save the changes" }).click();
      await alert(page, "No answer: the connection dropped").waitFor();
      await panel.getByRole("button", { name: "Try again" }).click();
      await panel.getByText(`${NAME}'s changes are saved.`).waitFor();
      await page.unroute(call);
      const [roles, privately] = [keys.filter(key => key?.endsWith(".roles")), keys.filter(key => key?.endsWith(".private"))];
      expect("each part sent twice under its own key", [keys.length, roles.length, new Set(roles).size, privately.length, new Set(privately).size], [4, 2, 1, 2, 1]);
      const now = (await ours())!;
      expect("the record", [now.roles.toSorted(), now.licence?.profession, now.licence?.number, now.licence?.expiresOn, now.sensitiveCategories], [["nurse", "records_clerk"], "nurse", `FLOWS-${RUN.toUpperCase()}-2`, dayIn(300), ["hiv"]]);
    });

    await step("a licence renewed alone is saved alone", async () => {
      await panel.getByLabel("Licence, NCK").fill(`FLOWS-${RUN.toUpperCase()}-3`);
      await panel.getByRole("button", { name: `Save ${NAME}'s licence` }).click();
      await panel.getByText(`${NAME}'s changes are saved.`).waitFor();
      expect("the licence", (await ours())!.licence?.number, `FLOWS-${RUN.toUpperCase()}-3`);
    });

    await step("named stand-in for the finance manager, they are listed as standing in, and ended it is gone", async () => {
      await page.getByRole("button", { name: "Name a stand-in" }).click();
      const naming = region("Name a stand-in");
      const press = naming.getByRole("button", { name: "Name the stand-in" });
      await press.click();
      await naming.getByText("Choose who stands in.").waitFor();
      await naming.getByRole("button", { name: "The finance manager" }).click();
      await naming.getByLabel("Who stands in").selectOption({ label: NAME });
      await naming.getByLabel("First day").fill(dayIn(0));
      await naming.getByLabel("Last day").fill(dayIn(2));
      await press.click();
      await panel.getByRole("button", { name: "End it now" }).waitFor();
      await list("Standing in").getByRole("listitem").filter({ hasText: NAME }).getByText(/^Decides as the finance manager, /).waitFor();
      expect("the stand-in", (await standIns()).map(one => [one.forRole, one.startsOn, one.endsOn, one.state]), [["finance_manager", dayIn(0), dayIn(2), "current"]]);
      await panel.getByRole("button", { name: "End it now" }).click();
      await panel.getByText("This stand-in has ended.").waitFor();
      expect("listed as standing in", await list("Standing in").getByRole("listitem").filter({ hasText: NAME }).count(), 0);
      expect("the stand-in", (await standIns()).map(one => one.state), ["ended"]);
    });

    await step("ending their access is asked once more, kept, then ended; they are gone from Everyone", async () => {
      await page.getByLabel("Find someone").fill(EMAIL);
      await list("Everyone").getByRole("button", { name: `Open ${NAME}` }).click();
      await panel.getByRole("button", { name: "End access", exact: true }).click();
      await panel.getByText(`End ${NAME}'s access?`).waitFor();
      await panel.getByRole("button", { name: "Keep", exact: true }).click();
      await panel.getByRole("button", { name: "End access", exact: true }).click();
      await panel.getByRole("button", { name: "End access now" }).click();
      await region(`${NAME}'s access has ended`).waitFor();
      await page.getByText("Nobody here by that name or email.").waitFor();
      expect("still a member", await ours(), undefined);
    });

    await step("on their own record the administrator is not offered ending their access", async () => {
      await page.getByLabel("Find someone").fill(seeded("admin"));
      await list("Everyone").getByRole("button", { name: /^Open / }).click();
      await page.getByText(`${seeded("admin")} · You`).waitFor();
      expect("ending offered", await page.getByRole("button", { name: "End access", exact: true }).count(), 0);
    });

    await step("finance is not offered Staff, nor shown the staff at its address", async () => {
      const { context: desk } = await freshContext(browser);
      try {
        const theirs = await desk.newPage();
        await authRoom(1);
        await signInAs(theirs, seeded("finance"), SEED_PASSWORD);
        await theirs.waitForURL("**/approvals");
        sessions.set(seeded("finance"), await desk.storageState());
        await theirs.locator("header").getByRole("link", { name: "Approvals" }).waitFor();
        expect("Staff offered", await theirs.locator("header").getByRole("link", { name: "Staff", exact: true }).count(), 0);
        await theirs.goto(`${APP_URL}/staff`);
        await theirs.getByText(/^The staff could not be read: /).waitFor();
        expect("an invitation offered", await theirs.getByRole("button", { name: "Invite someone new" }).count(), 0);
      }
      finally {
        await desk.close();
      }
    });

    await step("what the flow left is put away: its invitations withdrawn, its stand-ins ended, its member's access ended", async () => {
      if (admin && facilityId !== "") {
        for (const { id } of (await invitations()).filter(one => one.state === "pending"))
          expect("withdrawing the invitation", (await admin.post(`${API_URL}/staff/invitations/${id}/revoke`, { headers: as() })).status(), 200);
        const member = await ours();
        if (member) {
          memberId = member.id;
          for (const { id } of (await standIns()).filter(one => one.state !== "ended"))
            expect("ending the stand-in", (await admin.post(`${API_URL}/stand-ins/${id}/end`, { headers: as() })).status(), 200);
          expect("ending their access", (await admin.post(`${API_URL}/staff/members/${member.id}/end-access`, { headers: as() })).status(), 200);
        }
      }
      await admin?.dispose();
      await context.close();
    }, { always: true });
  },
};

const pricesFlow: Flow = {
  name: "prices",
  about: "finance opens Prices, chooses an item from the list beside today's price and is told what is missing; asks for its new price through a lost answer under one key; sees it waiting and said beside the item, withdraws it and asks again with it; the administrator rejects it, and finance reads why and puts its price back in New prices; adds a new item, told what is missing first, with what bills print, then has it print its own name; asks for its price from tomorrow, which the administrator approves, and reads it beside the item from the price list; the item stays, and every request left waiting is withdrawn; and the administrator adds a medicine without a sheet, through a lost answer",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    let finance: APIRequestContext | null = null;
    let admin: APIRequestContext | null = null;
    let facilityId = "";
    let item = { id: "", name: "", code: "", cashPriceCents: 0 };
    let asked = 0;
    interface Change { id: string; status: string; reason: string; effectiveFrom: string; rejectionReason: string | null; lines: { billableItemId: string; unitPriceCents: number }[] }
    interface Item { id: string; name: string; code: string; category: string; isActive: boolean; cashPriceCents: number | null; printedName: string | null }
    const NOTE = `Flows ${RUN}`;
    const CODE = `FLOWS-P-${RUN.toUpperCase()}`;
    const ITEM = `Flows dressing ${RUN}`;
    const as = () => ({ "x-facility-id": facilityId, "origin": APP_URL });
    const read = async (path: string) => {
      const answered = await finance!.get(`${API_URL}${path}`, { headers: as() });
      expect(`reading ${path}`, answered.status(), 200);
      return answered.json();
    };
    const ours = async () => ((await read("/price-changes")).changes as Change[]).filter(one => one.reason.includes(NOTE));
    const itemsNow = async () => (await read("/billable-items")).items as Item[];
    const kes = (cents: number) => `KES ${Math.trunc(cents / 100).toLocaleString("en-GB")}${cents % 100 === 0 ? "" : `.${String(cents % 100).padStart(2, "0")}`}`;
    const tomorrow = new Date(Date.now() + 3 * 3_600_000 + 86_400_000).toISOString().slice(0, 10);
    const region = (name: string) => page.getByRole("region", { name, exact: true });
    const list = (title: string) => page.getByRole("list", { name: new RegExp(`^${title} \\d+$`) });
    const form = region("New prices");
    const opened = region("The request");
    const priceOf = () => form.getByLabel(`${item.name}, new price in shillings`);
    const askOne = form.getByRole("button", { name: "Ask for approval of 1 price" });
    /** The next write to an address `call` matches is done by the API and its answer lost; the keys of every such write. */
    const loseAnswer = async (call: (url: URL) => boolean, method: string): Promise<{ keys: (string | undefined)[]; stop: () => Promise<void> }> => {
      const keys: (string | undefined)[] = [];
      let lost = false;
      await page.route(call, async (route) => {
        if (route.request().method() !== method)
          return route.fallback();
        keys.push(route.request().headers()["idempotency-key"]);
        if (lost)
          return route.continue();
        lost = true;
        await route.fetch();
        await route.abort("connectionreset");
      });
      return { keys, stop: () => page.unroute(call) };
    };

    await step("finance opens Prices from Approvals, finds an item by its code, and chooses it: today's price beside the new one to type", async () => {
      await authRoom(1);
      await signInAs(page, seeded("finance"), SEED_PASSWORD);
      await page.waitForURL("**/approvals");
      sessions.set(seeded("finance"), await context.storageState());
      finance = await elsewhereAs("finance");
      facilityId = ((await (await finance.get(`${API_URL}/me/facilities`)).json()).facilities as { id: string; name: string }[]).find(one => one.name === "Sample Hospital")!.id;
      const found = (await itemsNow()).find(one => one.isActive && (one.cashPriceCents ?? 0) > 0 && !one.code.startsWith("FLOWS-"));
      item = { id: found!.id, name: found!.name, code: found!.code, cashPriceCents: found!.cashPriceCents! };
      await page.locator("header").getByRole("link", { name: "Prices", exact: true }).click();
      await page.waitForURL("**/prices");
      await page.getByLabel("Find an item").fill(item.code.toLowerCase());
      const row = page.getByRole("list", { name: "The price list" }).getByRole("button").filter({ hasText: item.name }).first();
      await row.click();
      expect("the item, chosen", await row.getAttribute("aria-pressed"), "true");
      const line = form.getByRole("row").filter({ hasText: item.name });
      expect("today's price, beside it", (await line.getByRole("cell").nth(1).textContent())?.trim(), kes(item.cashPriceCents));
      expect("the day, tomorrow", await form.getByLabel("From", { exact: true }).inputValue(), tomorrow);
    });

    await step("asked for with nothing typed, it says what is missing; Other asks for words; asked for through a lost answer, it is asked once, under one key", async () => {
      await askOne.click();
      await form.getByText("Type the price in shillings, such as 900 or 2.50.").waitFor();
      await form.getByText("Choose why the prices change.").waitFor();
      asked = item.cashPriceCents + 10_000;
      await priceOf().fill(String(asked / 100));
      await form.getByRole("button", { name: "Other", exact: true }).click();
      await askOne.click();
      await form.getByText("Say why, in a few words.").waitFor();
      await form.getByLabel("Anything to add (needed for Other)").fill(NOTE);
      const { keys, stop } = await loseAnswer(url => url.href === `${API_URL}/price-changes`, "POST");
      await askOne.click();
      await alert(page, "No answer: the connection dropped").waitFor();
      expect("the price, held", await priceOf().isEnabled(), false);
      await form.getByRole("button", { name: "Try again" }).click();
      await opened.getByText("Asked: waiting for approval").waitFor();
      await stop();
      expect("sent twice under one key", [keys.length, new Set(keys).size, keys[0] !== undefined], [2, 1, true]);
      expect("asked once, from tomorrow, at the price typed", (await ours()).map(one => [one.status, one.effectiveFrom, one.reason, one.lines.map(line => [line.billableItemId, line.unitPriceCents])]), [["pending", tomorrow, NOTE, [[item.id, asked]]]]);
    });

    await step("it waits under Waiting for approval, and the item chosen again says so; withdrawn, it says Withdrawn, and is asked again with its price", async () => {
      const waiting = list("Waiting for approval").getByRole("listitem").filter({ hasText: "Asked by you" });
      expect("waiting, the one open", await waiting.getAttribute("aria-current"), "true");
      await page.getByRole("list", { name: "The price list" }).getByRole("button").filter({ hasText: item.name }).first().click();
      await form.getByText(`Asked for already: ${kes(asked)} from tomorrow, waiting for approval`).waitFor().catch(() => {
        throw new Error("the price asked for already: not said beside the item");
      });
      await form.getByRole("button", { name: `Take ${item.name} off the new prices` }).click();
      await form.getByText("Choose items from the price list on the left").waitFor();
      await waiting.getByRole("button", { name: "Open 1 item, from tomorrow" }).click();
      await opened.getByRole("button", { name: "Withdraw it" }).click();
      await opened.getByText("No price changed.").waitFor();
      await list("Decided lately").getByRole("listitem").filter({ hasText: "Withdrawn" }).first().waitFor();
      expect("withdrawn", (await ours()).map(one => one.status), ["withdrawn"]);
      await opened.getByRole("button", { name: "Ask again with these prices" }).click();
      expect("its price, back", await priceOf().inputValue(), String(asked / 100));
      await form.getByRole("button", { name: "Supplier's price" }).click();
      await form.getByLabel("Anything to add (needed for Other)").fill(NOTE);
      await askOne.click();
      await opened.getByText("Asked: waiting for approval").waitFor();
      expect("asked again, for the supplier", (await ours()).filter(one => one.status === "pending").map(one => one.reason), [`Supplier's price: ${NOTE}`]);
    });

    await step("the administrator rejects it with why; finance reads it under Decided lately, and puts its price back in New prices", async () => {
      admin = await elsewhereAs("admin");
      const { id } = (await ours()).find(one => one.status === "pending")!;
      expect("rejecting it", (await admin.post(`${API_URL}/price-changes/${id}/reject`, { headers: as(), data: { reason: "wrong_amount_or_item", note: "Flows: too dear" } })).status(), 200);
      await page.reload();
      const rejected = list("Decided lately").getByRole("listitem").filter({ hasText: "Not approved" }).first();
      await rejected.getByRole("button", { name: "Open 1 item, from tomorrow" }).click();
      await opened.getByText("Wrong amount or item: Flows: too dear. No price changed.").waitFor();
      expect("today's price, beside it once decided", await opened.getByRole("columnheader", { name: "Now" }).count(), 0);
      await opened.getByRole("button", { name: "Ask again with these prices" }).click();
      expect("its price, back", await priceOf().inputValue(), String(asked / 100));
      await form.getByRole("button", { name: "Start again" }).click();
      await form.getByText("Choose items from the price list on the left").waitFor();
    });

    await step("a new item added empty says what is missing; added with what bills print, it goes into New prices with no price, and then prints its own name", async () => {
      await form.getByRole("button", { name: "A new item, not on the list" }).click();
      const adding = form.locator("fieldset", { hasText: "A new item" });
      await adding.getByRole("button", { name: "Add the item" }).click();
      await adding.getByText("Type its name, in 2 to 120 characters.").waitFor();
      await adding.getByText("Choose what it is.").waitFor();
      await adding.getByLabel("Name", { exact: true }).fill(ITEM);
      await adding.getByLabel("Code", { exact: true }).fill(CODE.toLowerCase());
      await adding.getByRole("group", { name: "What it is" }).getByRole("button", { name: "Procedure" }).click();
      await adding.getByLabel("What bills print (if not its name)").fill("Flows dressing");
      await adding.getByRole("button", { name: "Add the item" }).click();
      const line = form.getByRole("row").filter({ hasText: ITEM });
      await line.getByText("Bills print “Flows dressing”").waitFor();
      expect("today's price, none", (await line.getByRole("cell").nth(1).textContent())?.trim(), "No price");
      const made = (await itemsNow()).filter(one => one.code === CODE);
      expect("added once, as typed, with no price", made.map(one => [one.name, one.category, one.printedName, one.cashPriceCents]), [[ITEM, "procedure", "Flows dressing", null]]);
      await line.getByRole("button", { name: `What bills print for ${ITEM}` }).click();
      await line.getByRole("button", { name: "Print its own name" }).click();
      await line.getByText("Saved: bills from now on print it.").waitFor();
      expect("what bills print, said", await line.getByText(/^Bills print “/).count(), 0);
      expect("its own name, printed", (await itemsNow()).filter(one => one.code === CODE).map(one => one.printedName), [null]);
    });

    await step("the new item's price, asked from tomorrow and approved by the administrator, is said beside it from the price list, not from the request", async () => {
      await form.getByLabel(`${ITEM}, new price in shillings`).fill("50");
      await form.getByRole("button", { name: "Supplier's price" }).click();
      await form.getByLabel("Anything to add (needed for Other)").fill(NOTE);
      await askOne.click();
      await opened.getByText("Asked: waiting for approval").waitFor();
      const made = (await itemsNow()).find(one => one.code === CODE)!;
      const { id } = (await ours()).find(one => one.status === "pending" && one.lines.some(line => line.billableItemId === made.id))!;
      expect("approving it", (await admin!.post(`${API_URL}/price-changes/${id}/approve`, { headers: as() })).status(), 200);
      // The request alone would no longer say it: the desk reads the price list without the requests.
      await page.route(`${API_URL}/price-changes`, route => (route.request().method() === "GET" ? route.fulfill({ json: { changes: [] } }) : route.fallback()));
      await page.reload();
      await page.getByLabel("Find an item").fill(CODE.toLowerCase());
      await page.getByRole("list", { name: "The price list" }).getByRole("button").filter({ hasText: ITEM }).first().click();
      await form.getByText("Approved already: KES 50 from tomorrow").waitFor().catch(() => {
        throw new Error("the price approved from tomorrow: not said beside the item");
      });
      await page.unroute(`${API_URL}/price-changes`);
      await form.getByRole("button", { name: "Start again" }).click();
    });

    await step("the administrator, not finance, adds a medicine without a sheet: one form is open at a time, empty it says what is missing, and through a lost answer it is added once, with its stock record, into New prices with no price", async () => {
      expect("a new medicine, offered to finance", await form.getByRole("button", { name: "A new medicine, not on the list" }).count(), 0);
      const MEDICINE = `Flowsdol ${RUN}, "Extra" (Paracetamol)`;
      const MEDICINE_CODE = `FLOWS-M-${RUN.toUpperCase()}`;
      const theirs = await browser.newContext({ viewport: { width: 1366, height: 768 }, storageState: await admin!.storageState() });
      try {
        theirs.setDefaultTimeout(15_000);
        const desk = await theirs.newPage();
        const prices = desk.getByRole("region", { name: "New prices", exact: true });
        const adding = prices.getByRole("group", { name: "A new medicine" });
        const openMedicine = prices.getByRole("button", { name: "A new medicine, not on the list" });
        // Until the price list is read, a code already on it could not be said to be taken: nothing is added.
        const list = (url: URL) => url.pathname === "/billable-items";
        let release = () => {};
        const held = new Promise<void>(resolve => (release = resolve));
        await desk.route(list, async (route) => {
          await held;
          await route.continue();
        });
        try {
          await desk.goto(`${APP_URL}/prices`);
          await openMedicine.click();
          expect("Add, while the price list is read", await adding.getByRole("button", { name: "Add the medicine" }).isDisabled(), true);
        }
        finally {
          release();
        }
        await adding.locator("button:enabled", { hasText: "Add the medicine" }).waitFor();
        await desk.unroute(list);
        await adding.getByRole("button", { name: "Cancel" }).click();
        const openItem = prices.getByRole("button", { name: "A new item, not on the list" });
        const itemForm = prices.getByRole("group", { name: "A new item" });
        await openMedicine.click();
        await adding.waitFor();
        await openItem.click();
        await itemForm.waitFor();
        expect("the medicine's form, once the item's is opened", await adding.count(), 0);
        await openMedicine.click();
        await adding.waitFor();
        expect("the item's form, once the medicine's is opened", await itemForm.count(), 0);
        await adding.getByRole("button", { name: "Cancel" }).click();
        await adding.waitFor({ state: "detached" });
        await openMedicine.click();
        const add = adding.getByRole("button", { name: "Add the medicine" });
        await add.click();
        await adding.getByText("Find the medicine and choose it.").waitFor();
        await adding.getByText("Type a whole number, 1 or more.").waitFor();
        await adding.getByLabel("Which medicine is it?").fill("paracetamol 500");
        const drug = adding.getByRole("list", { name: "Medicines found" }).getByRole("button").first();
        await drug.click();
        await adding.getByRole("button", { name: "Choose another" }).waitFor();
        const unit = await adding.getByLabel("Counted in").inputValue();
        expect("counted as it is prescribed, unless typed over", unit.length > 0, true);
        await adding.getByLabel("Name on the shelf and on bills").fill(MEDICINE);
        await adding.getByLabel("Your code for it").fill(CODE);
        await adding.getByLabel("How many in a pack").fill("100");
        await add.click();
        await adding.getByText(`That code is ${ITEM}'s. Type another.`).waitFor();
        await adding.getByLabel("Your code for it").fill(MEDICINE_CODE.toLowerCase());
        const keys: (string | undefined)[] = [];
        await desk.route(`${API_URL}/stock-items/import`, async (route) => {
          if (route.request().method() !== "POST")
            return route.fallback();
          keys.push(route.request().headers()["idempotency-key"]);
          if (keys.length > 1)
            return route.continue();
          await route.fetch();
          await route.abort("connectionreset");
        });
        await add.click();
        await adding.getByText("No answer: the connection dropped").waitFor();
        // Answered now, but the price list cannot be read to say which item it is: it still waits, and nothing is refused.
        let unread = 0;
        await desk.route(`${API_URL}/billable-items`, async (route) => {
          if (route.request().method() !== "GET" || unread++ > 0)
            return route.fallback();
          await route.fulfill({ status: 500, headers: { "access-control-allow-origin": APP_URL, "access-control-allow-credentials": "true" }, json: { message: "Flows: made up", requestId: "flows" } });
        });
        await adding.getByRole("button", { name: "Try again: add the medicine" }).click();
        await desk.waitForTimeout(700);
        await adding.getByText("No answer: the connection dropped").waitFor();
        expect("the price list, not read once", unread > 0, true);
        expect("while its answer is awaited, Cancel and the item's form", [await adding.getByRole("button", { name: "Cancel" }).count(), await openItem.isEnabled()], [0, false]);
        await adding.getByRole("button", { name: "Try again: add the medicine" }).click();
        const line = prices.getByRole("row").filter({ hasText: MEDICINE });
        await line.waitFor();
        expect("sent three times under one key", [keys.length, new Set(keys).size, keys[0] !== undefined], [3, 1, true]);
        expect("today's price, none", (await line.getByRole("cell").nth(1).textContent())?.trim(), "No price");
        expect("its form, put away", await adding.count(), 0);
        // Its price is for one of what it is counted in, said where it is typed and where it is approved.
        await line.getByText("Pack of 100", { exact: true }).waitFor();
        await line.getByText(`per ${unit}`, { exact: true }).waitFor();
        await prices.getByLabel(`${MEDICINE}, new price in shillings per ${unit}`, { exact: true }).fill("2.50");
        await prices.getByRole("button", { name: "Supplier's price" }).click();
        await prices.getByLabel("Anything to add (needed for Other)").fill(NOTE);
        await prices.getByRole("button", { name: "Ask for approval of 1 price" }).click();
        const asked = desk.getByRole("region", { name: "The request", exact: true });
        const askedLine = asked.getByRole("row").filter({ hasText: MEDICINE });
        await askedLine.getByText("Pack of 100", { exact: true }).waitFor();
        expect("the price asked for", (await askedLine.getByRole("cell").last().textContent())?.trim(), `KES 2.50 per ${unit}`);
        await asked.getByRole("button", { name: "Withdraw" }).click();
        await asked.getByText("Withdrawn", { exact: false }).first().waitFor();
        const stocked = ((await read("/stock-items")).items as { code: string; name: string; category: string; baseUnit: string; packSize: number; drug: { genericName: string } | null }[]).filter(one => one.code === MEDICINE_CODE);
        expect("kept in stock once, as typed", stocked.map(one => [one.name, one.category, one.baseUnit, one.packSize, one.drug?.genericName.toLowerCase().includes("paracetamol")]), [[MEDICINE, "drug", unit, 100, true]]);
      }
      finally {
        await theirs.close();
      }
    });

    await step("what the flow asked for and left waiting is withdrawn; the item and the medicine added stay", async () => {
      if (finance && facilityId !== "") {
        // Only whoever asked may withdraw: finance's own, and the medicine's price, the administrator's.
        for (const { id } of (await ours()).filter(one => one.status === "pending")) {
          const withdraw = async (who: APIRequestContext) => (await who.post(`${API_URL}/price-changes/${id}/withdraw`, { headers: as() })).status();
          const byFinance = await withdraw(finance);
          expect("withdrawing the request", byFinance === 200 || admin === null ? byFinance : await withdraw(admin), 200);
        }
      }
      await admin?.dispose();
      await finance?.dispose();
      await context.close();
    }, { always: true });
  },
};

const reportsFlow: Flow = {
  name: "reports",
  about: "finance opens Reports and sees today's takings as the API worked them out; each day chosen is read once, days typed only once shown, and too many are refused unread; the takings are saved as a file and printed, alone on the paper, and leave the screen by themselves once the sign-in has ended",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    const today = new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
    const dayBefore = (date: string, days = 1) => new Date(Date.parse(date) - days * 86_400_000).toISOString().slice(0, 10);
    const said = (date: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" }).format(new Date(date));
    const kes = (cents: number) => `${cents < 0 ? "-" : ""}KES ${Math.trunc(Math.abs(cents) / 100).toLocaleString("en-GB")}${cents % 100 === 0 ? "" : `.${String(Math.abs(cents % 100)).padStart(2, "0")}`}`;
    const report = () => page.getByRole("region", { name: "Takings", exact: true });
    const sheet = page.locator(".print-sheet");
    const reads: { from: string | null; to: string | null }[] = [];
    page.on("request", (made) => {
      const url = new URL(made.url());
      if (made.method() === "GET" && url.pathname === "/reports/takings")
        reads.push({ from: url.searchParams.get("from"), to: url.searchParams.get("to") });
    });
    /** The takings the API answered the screen's next read with. */
    const answer = () => page.waitForResponse(got => got.request().method() === "GET" && new URL(got.url()).pathname === "/reports/takings")
      .then(async (got) => {
        expect("reading the takings", got.status(), 200);
        return got.json() as Promise<{ netCents: number }>;
      });
    /** What each In all row shows, in its last cell. */
    const inAllShown = async () => Promise.all((await report().getByRole("row", { name: /^In all/ }).all()).map(async row => (await row.getByRole("cell").last().innerText()).trim()));
    /** Waits for the read under way to be answered. */
    const shown = () => report().getByText("Working out the takings…").waitFor({ state: "detached" });

    await step("finance opens Reports from the header, and today's takings are read once, and show what the API worked out", async () => {
      await authRoom(1);
      await signInAs(page, seeded("finance"), SEED_PASSWORD);
      await page.waitForURL("**/approvals");
      sessions.set(seeded("finance"), await context.storageState());
      const answered = answer();
      await page.locator("header").getByRole("link", { name: "Reports", exact: true }).click();
      await page.waitForURL("**/reports");
      await report().getByText(`Today, ${said(today)}`, { exact: true }).waitFor();
      await shown();
      await report().getByRole("row", { name: /^In all/ }).first().waitFor();
      expect("reads", reads, [{ from: today, to: today }]);
      const { netCents } = await answered;
      expect("in all, in both tables", await inAllShown(), [kes(netCents), kes(netCents)]);
      await report().getByRole("rowheader", { name: "To check before it is placed" }).waitFor();
    });

    await step("yesterday is read once when pressed, and shows what the API worked out, and today again when pressed again", async () => {
      reads.length = 0;
      const answered = answer();
      await report().getByRole("button", { name: "Yesterday", exact: true }).click();
      await report().getByText(`Yesterday, ${said(dayBefore(today))}`, { exact: true }).waitFor();
      const { netCents } = await answered;
      await shown();
      expect("yesterday in all, in both tables", await inAllShown(), [kes(netCents), kes(netCents)]);
      await report().getByRole("button", { name: "Today", exact: true }).click();
      await shown();
      await report().getByRole("button", { name: "Today", exact: true }).click();
      await shown();
      await report().getByText(`Today, ${said(today)}`, { exact: true }).waitFor();
      expect("reads", reads, [{ from: dayBefore(today), to: dayBefore(today) }, { from: today, to: today }, { from: today, to: today }]);
    });

    await step("other days are read only once shown, and more than a month is refused without a read", async () => {
      reads.length = 0;
      await report().getByRole("button", { name: "Other days", exact: true }).click();
      const first = report().getByLabel("First day");
      await first.fill(dayBefore(today, 40));
      await report().getByLabel("Last day").fill(today);
      await report().getByRole("button", { name: "Show these days" }).click();
      await report().getByText("Choose at most 31 days: a month.").waitFor();
      expect("reads", reads, []);
      const from = `${today.slice(0, 8)}01`;
      await first.fill(from);
      await report().getByRole("button", { name: "Show these days" }).click();
      await shown();
      expect("reads", reads, [{ from, to: today }]);
    });

    await step("saved as a file, the takings are named for their days and hold what is shown", async () => {
      const answered = answer();
      await report().getByRole("button", { name: "Today", exact: true }).click();
      const { netCents } = await answered;
      await shown();
      const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Save as a file" }).click()]);
      expect("the file's name", download.suggestedFilename(), `takings-${today}.csv`);
      const file = await readFile(await download.path(), "utf8");
      expect("in all, in the file", ["By way of paying", "By service"].map(part => file.includes(`${part},In all,,${(netCents / 100).toFixed(2)}`)), [true, true]);
    });

    await step("printed, the takings are alone on the paper, under the facility's name", async () => {
      await page.evaluate(() => {
        const seen = globalThis as unknown as { printed: number; print: () => void };
        seen.printed = 0;
        seen.print = () => {
          seen.printed += 1;
        };
      });
      await page.getByRole("button", { name: "Print", exact: true }).click();
      await sheet.waitFor({ state: "attached" });
      expect("times printed", await page.evaluate(() => (globalThis as unknown as { printed: number }).printed), 1);
      expect("on the screen", await sheet.isVisible(), false);
      await page.emulateMedia({ media: "print" });
      try {
        expect("on the paper", await sheet.isVisible(), true);
        expect("the desk, on the paper", await page.locator("main").isVisible(), false);
        await sheet.getByText("Takings, Sample Hospital", { exact: true }).waitFor();
        await sheet.getByText(`Today, ${said(today)}`, { exact: true }).waitFor();
      }
      finally {
        await page.emulateMedia({ media: null });
      }
    });

    await step("left open and touched by nobody, the takings leave the screen within five minutes of the sign-in ending", async () => {
      await page.clock.install();
      await page.reload();
      await shown();
      await report().getByRole("row", { name: /^In all/ }).first().waitFor();
      // As a browser does by itself, 12 hours after the sign-in.
      await context.clearCookies();
      await page.clock.fastForward("05:00");
      await page.waitForURL(url => url.pathname === "/sign-in" && url.searchParams.get("next") === "/reports");
    });

    await step("the browsers are closed", async () => {
      await context.close();
    }, { always: true });
  },
};

const samePersonFlow: Flow = {
  name: "same-person",
  about: "the administrator opens the records registered twice from Staff, finds a made-up mark, showing the more if asked, and opens it without opening either record; is told why is missing, then undoes it with why, and the list no longer has it",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    let admin: APIRequestContext | null = null;
    let facilityId = "";
    let markedId = "";
    const familyName = `FlowsS${RUN}`;
    const name = `Pendo Neema ${familyName}`;
    const as = () => ({ "x-facility-id": facilityId, "origin": APP_URL });
    /** Whether the made-up record is listed as marked, by the API, every page. */
    const stillMarked = async () => {
      for (let offset = 0; ; offset += 50) {
        const answered = await admin!.get(`${API_URL}/patients/same-person?offset=${offset}`, { headers: as() });
        expect("reading the marks", answered.status(), 200);
        const { marks } = await answered.json() as { marks: { patient: { id: string } }[] };
        if (marks.some(one => one.patient.id === markedId))
          return true;
        if (marks.length < 50)
          return false;
      }
    };
    const opensRecord = (url: URL) => url.href.startsWith(API_URL) && /^\/patients\/[0-9a-f-]{36}$/.test(url.pathname);
    const recordsOpened: string[] = [];
    page.on("request", (sent) => {
      if (sent.method() === "GET" && opensRecord(new URL(sent.url())))
        recordsOpened.push(sent.url());
    });

    await step("a made-up patient is registered twice, and the later record marked as the same person, at another computer", async () => {
      admin = await elsewhereAs("admin");
      facilityId = ((await (await admin.get(`${API_URL}/me/facilities`)).json()).facilities as { id: string; name: string }[]).find(one => one.name === "Sample Hospital")!.id;
      // The second time with a middle name, and past the warning that the patient looks registered already.
      const register = async (middleNames?: string) => {
        const registered = await admin!.post(`${API_URL}/patients`, { headers: as(), data: { givenName: "Pendo", middleNames, familyName, sex: "female", dateOfBirth: "1984-07-12", noPhoneReason: "no_phone", noIdReason: "not_carried", confirmNotDuplicate: middleNames !== undefined } });
        expect("registering the patient", registered.status(), 201);
        return (await registered.json() as { id: string }).id;
      };
      const keptId = await register();
      markedId = await register("Neema");
      expect("marking the later record", (await admin.post(`${API_URL}/patients/${markedId}/same-person`, { headers: as(), data: { otherPatientId: keptId } })).status(), 200);
    });

    await step("the administrator opens the list from Staff, finds the mark, showing the next 50 while it is not there, and opens it beside the record kept, opening neither", async () => {
      await authRoom(1);
      await signInAs(page, seeded("admin"), SEED_PASSWORD);
      await page.waitForURL("**/approvals");
      sessions.set(seeded("admin"), await context.storageState());
      await page.locator("header").getByRole("link", { name: "Staff", exact: true }).click();
      await page.waitForURL("**/staff");
      await page.getByRole("link", { name: "Records registered twice" }).click();
      await page.waitForURL("**/same-person");
      await page.getByRole("region", { name: "No record chosen" }).waitFor();
      const row = page.getByRole("listitem").filter({ hasText: name });
      const more = page.getByRole("button", { name: "Show the next 50" });
      await Promise.race([row.waitFor(), page.getByText("No record is marked as registered twice.").waitFor(), more.waitFor()]);
      while (await row.count() === 0) {
        expect("the next 50, offered", await more.count(), 1);
        await more.click();
        await Promise.race([row.waitFor(), more.waitFor()]);
      }
      await row.getByRole("button", { name: `Open ${name}` }).click();
      const panel = page.getByRole("region", { name, exact: true });
      await panel.getByText("Marked as the same person", { exact: true }).waitFor();
      await panel.getByText("Kept", { exact: true }).waitFor();
      expect("records opened", recordsOpened, []);
    });

    await step("undone with no reason it says why is needed; with one, it is a record of its own again, and the list no longer has it", async () => {
      const panel = page.getByRole("region", { name, exact: true });
      await panel.getByRole("button", { name: "Not the same person: undo" }).click();
      await panel.getByRole("button", { name: "Undo the mark" }).click();
      await panel.getByText("Say why, in 3 to 500 characters.").waitFor();
      expect("still marked", await stillMarked(), true);
      await panel.getByLabel("Why they are not the same person").fill("Flows: two people, one name");
      await panel.getByRole("button", { name: "Undo the mark" }).click();
      await panel.getByRole("status").filter({ hasText: "is a record of its own again" }).waitFor();
      await panel.getByText("A record of its own again", { exact: true }).waitFor();
      expect("marked, by the API", await stillMarked(), false);
      await page.getByRole("listitem").filter({ hasText: name }).waitFor({ state: "detached" }).catch(() => {
        throw new Error("the mark undone: still listed");
      });
      expect("records opened", recordsOpened, []);
    });

    await step("a mark the flow left is undone", async () => {
      if (admin && markedId !== "" && await stillMarked())
        expect("undoing the mark", (await admin.post(`${API_URL}/patients/${markedId}/same-person/undo`, { headers: as(), data: { reason: "Flows: put back as it was" } })).status(), 200);
      await admin?.dispose();
      await context.close();
    }, { always: true });
  },
};

const leftShiftFlow: Flow = {
  name: "left-shift",
  about: "a made-up cashier opens a shift and their access is ended with it open; finance, on the Money desk, finds it under Shifts left open, is told the count is missing, and closes it with the drawer counted through a lost answer under one key; the shift says how the drawer came out and who closed it, and leaves the list",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    let admin: APIRequestContext | null = null;
    let finance: APIRequestContext | null = null;
    let facilityId = "";
    let memberId = "";
    let shiftId = "";
    interface Shift { id: string; cashierId: string; closedAt: string | null; declaredCashCents: number | null; closedBy: string | null; closedByName: string | null }
    const as = () => ({ "x-facility-id": facilityId, "origin": APP_URL });
    // The administrator reads until finance has signed in, in the browser: one sign-in each a run.
    const reader = () => (finance ?? admin)!;
    const leftOpen = async () => {
      const answered = await reader().get(`${API_URL}/cashier-shifts?leftOpen=true`, { headers: as() });
      expect("reading the shifts left open", answered.status(), 200);
      return (await answered.json()).shifts as Shift[];
    };
    const shiftNow = async () => {
      const answered = await reader().get(`${API_URL}/cashier-shifts/${shiftId}`, { headers: as() });
      expect("reading the shift", answered.status(), 200);
      return answered.json() as Promise<Shift>;
    };

    await step("a made-up cashier opens a shift with KES 1,500 in the drawer, and their access is ended with it open", async () => {
      const who = await newcomer("left-shift");
      admin = await elsewhereAs("admin");
      facilityId = ((await (await admin.get(`${API_URL}/me/facilities`)).json()).facilities as { id: string; name: string }[]).find(one => one.name === "Sample Hospital")!.id;
      const members = (await (await admin.get(`${API_URL}/staff/members`, { headers: as() })).json()).members as { id: string; email: string }[];
      memberId = members.find(one => one.email === who.email)!.id;
      expect("making them a cashier", (await admin.put(`${API_URL}/staff/members/${memberId}/roles`, { headers: as(), data: { roles: ["cashier"] } })).status(), 200);
      const cashier = await request.newContext();
      try {
        await apiSignIn(cashier, who.email, who.password, who.secret);
        const opened = await cashier.post(`${API_URL}/cashier-shifts`, { headers: { ...as(), "idempotency-key": `flows-${RUN}-left-shift` }, data: { openingFloatCents: 150_000 } });
        expect("opening the shift", opened.status(), 201);
        shiftId = ((await opened.json()) as Shift).id;
      }
      finally {
        await cashier.dispose();
      }
      const ended = await admin.post(`${API_URL}/staff/members/${memberId}/end-access`, { headers: as() });
      expect("ending their access, the shift said open", [ended.status(), ((await ended.json()) as { openShift: boolean }).openShift], [200, true]);
      expect("the shift, left open", (await leftOpen()).some(one => one.id === shiftId), true);
    });

    await step("finance finds it on the Money desk under Shifts left open, with what should be in the drawer; Close with nothing typed says the count is missing", async () => {
      await authRoom(1);
      await signInAs(page, seeded("finance"), SEED_PASSWORD);
      await page.waitForURL("**/approvals");
      sessions.set(seeded("finance"), await context.storageState());
      finance = await elsewhereAs("finance");
      await page.locator("header").getByRole("link", { name: "Money" }).click();
      await page.waitForURL("**/money");
      const listed = page.getByRole("region", { name: "Shifts left open" }).getByRole("listitem").filter({ hasText: "Flows Newcomer's shift" });
      await listed.first().waitFor();
      expect("one shift of the made-up cashier", await listed.count(), 1);
      await listed.getByText("KES 1,500 should be in the drawer").waitFor();
      await listed.getByRole("button", { name: "Count and close Flows Newcomer's shift" }).click();
      expect("the shift, in the address", new URL(page.url()).searchParams.get("shift"), shiftId);
      await heading(page).filter({ hasText: "Flows Newcomer's shift" }).waitFor();
      await page.getByText("Should be in the drawer", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Close the shift" }).click();
      await page.getByText("Give the cash counted in whole shillings").waitFor();
      expect("still open", (await shiftNow()).closedAt, null);
    });

    await step("counted at KES 1,400 and closed through a lost answer, it is closed once, under one key: KES 100 short, closed by finance, and gone from the list", async () => {
      await page.getByLabel("Cash counted in the drawer, in shillings").fill("1400");
      const keys: (string | undefined)[] = [];
      let lost = false;
      const call = `${API_URL}/cashier-shifts/${shiftId}/close`;
      await page.route(call, async (route) => {
        keys.push(route.request().headers()["idempotency-key"]);
        if (lost)
          return route.continue();
        lost = true;
        await route.fetch();
        await route.abort("connectionreset");
      });
      await page.getByRole("button", { name: "Close the shift" }).click();
      await alert(page, "No answer: the connection dropped").waitFor();
      expect("the count, held", await page.getByLabel("Cash counted in the drawer, in shillings").isEnabled(), false);
      await page.getByRole("button", { name: "Try again: close the shift" }).click();
      const closed = page.getByRole("status").filter({ hasText: "The shift is closed" });
      await closed.waitFor();
      await page.unroute(call);
      expect("sent twice under one key", [keys.length, new Set(keys).size, keys[0] !== undefined], [2, 1, true]);
      const shift = await shiftNow();
      expect("closed at the count, by someone other than its cashier", [shift.declaredCashCents, shift.closedBy !== null && shift.closedBy !== shift.cashierId], [140_000, true]);
      const said = await closed.innerText();
      if (!said.includes("Counted KES 1,400; KES 1,500 was expected. KES 100 short.") || !said.includes(`Closed by ${shift.closedByName},`))
        throw new Error(`the closed shift reads ${JSON.stringify(said)}`);
      expect("gone from the list", (await leftOpen()).some(one => one.id === shiftId), false);
      await page.getByRole("region", { name: "Shifts left open" }).getByText("Flows Newcomer's shift").waitFor({ state: "detached" });
    });

    // Access is ended first: until then the API refuses anyone but the cashier the close.
    await step("what the flow left is put away: the made-up cashier's access ended and the shift closed", async () => {
      try {
        if (admin && facilityId !== "" && memberId !== "") {
          const members = (await (await admin.get(`${API_URL}/staff/members`, { headers: as() })).json()).members as { id: string }[];
          if (members.some(one => one.id === memberId))
            expect("ending their access", (await admin.post(`${API_URL}/staff/members/${memberId}/end-access`, { headers: as() })).status(), 200);
        }
        // A shift opened whose answer was lost is found by its cashier.
        if (facilityId !== "" && shiftId === "" && memberId !== "")
          shiftId = (await leftOpen()).find(one => one.cashierId === memberId)?.id ?? "";
        if (facilityId !== "" && shiftId !== "" && (await shiftNow()).closedAt === null)
          expect("closing the shift", (await reader().post(`${API_URL}/cashier-shifts/${shiftId}/close`, { headers: { ...as(), "idempotency-key": `flows-${RUN}-left-close` }, data: { declaredCashCents: 150_000 } })).status(), 200);
      }
      finally {
        await finance?.dispose();
        await admin?.dispose();
        await context.close();
      }
    }, { always: true });
  },
};

const setupFlow: Flow = {
  name: "setup",
  about: "the administrator opens Setup and the hospital's details: told nothing has changed, refused a phone number the API does not recognise, then saves a new one alone through a lost answer under one key; chooses a logo, told when a file is no picture, sees it on a sample receipt and saves it through a lost answer, and the header shows it; a whole page is refused as a letterhead, and a strip saved; both are taken off; adds a clinic, told what is missing first and offered no second triage point, through a lost answer; gives it a fee and makes it the emergency area, which the other clinics then name; stops using it, which takes the mark off, and uses it again; the triage point warns it is the only one; the pharmacy store, holding stock, is refused when stopped",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    let admin: APIRequestContext | null = null;
    let facilityId = "";
    let before = { phone: null as string | null, address: null as string | null, logoId: null as string | null, letterheadId: null as string | null };
    interface Point { id: string; name: string; kind: string; consultationItemId: string | null; emergencyArea: boolean; isActive: boolean }
    interface Item { id: string; name: string; category: string; isActive: boolean }
    const CLINIC = `Flows clinic ${RUN}`;
    const as = () => ({ "x-facility-id": facilityId, "origin": APP_URL });
    const read = async (path: string) => {
      const answered = await admin!.get(`${API_URL}${path}`, { headers: as() });
      expect(`reading ${path}`, answered.status(), 200);
      return answered.json();
    };
    const points = async () => (await read("/service-points")).servicePoints as Point[];
    const ours = async () => (await points()).filter(one => one.name === CLINIC);
    const region = (name: string) => page.getByRole("region", { name, exact: true });
    const list = (title: string) => page.getByRole("list", { name: new RegExp(`^${title} \\d+$`) });
    const panel = region(CLINIC);
    /** The next write to an address `call` matches is done by the API and its answer lost; the keys and bodies of every such write. */
    const loseAnswer = async (call: (url: URL) => boolean, method: string): Promise<{ keys: (string | undefined)[]; bodies: unknown[]; stop: () => Promise<void> }> => {
      const keys: (string | undefined)[] = [];
      const bodies: unknown[] = [];
      let lost = false;
      await page.route(call, async (route) => {
        if (route.request().method() !== method)
          return route.fallback();
        keys.push(route.request().headers()["idempotency-key"]);
        bodies.push(route.request().postDataJSON());
        if (lost)
          return route.continue();
        lost = true;
        await route.fetch();
        await route.abort("connectionreset");
      });
      return { keys, bodies, stop: () => page.unroute(call) };
    };

    await step("the administrator opens Setup from Approvals: the hospital, its triage point and clinics, and its pharmacy store, with nothing to set up", async () => {
      await authRoom(1);
      await signInAs(page, seeded("admin"), SEED_PASSWORD);
      await page.waitForURL("**/approvals");
      sessions.set(seeded("admin"), await context.storageState());
      admin = await elsewhereAs("admin");
      facilityId = ((await (await admin.get(`${API_URL}/me/facilities`)).json()).facilities as { id: string; name: string }[]).find(one => one.name === "Sample Hospital")!.id;
      before = await read("/facility");
      await page.locator("header").getByRole("link", { name: "Setup", exact: true }).click();
      await page.waitForURL("**/setup");
      await region("Nothing open").waitFor();
      await list("Triage and clinics").getByRole("listitem").filter({ hasText: "General OPD" }).waitFor();
      await list("Stores").getByRole("listitem").filter({ hasText: "Pharmacy" }).waitFor();
      expect("nothing said to be missing", await page.getByText(/^No (triage point|clinic|pharmacy store) /).count(), 0);
      expect("no second pharmacy store offered", await page.getByRole("button", { name: "Set up the pharmacy store" }).count(), 0);
      expect("only a clinic offered", await page.getByRole("button", { name: "Add a clinic", exact: true }).count(), 1);
    });

    await step("the hospital's details: nothing changed says so; a phone the API does not recognise is refused; a new one is saved alone through a lost answer under one key", async () => {
      await page.getByRole("button", { name: "Open Sample Hospital" }).click();
      const hospital = region("Sample Hospital");
      await hospital.getByText("Set when the hospital was added").waitFor();
      const save = hospital.getByRole("button", { name: "Save the hospital's details" });
      await save.click();
      await hospital.getByText("Nothing has changed.").waitFor();
      const phone = hospital.getByLabel("Phone number");
      await phone.fill("12");
      await save.click();
      await alert(page, "That is not a phone number the system recognises").waitFor();
      await phone.fill("0712 000 999");
      const { keys, bodies, stop } = await loseAnswer(url => url.href === `${API_URL}/facility`, "PATCH");
      await save.click();
      await alert(page, "No answer: the connection dropped").waitFor();
      expect("the phone, held", await phone.isEnabled(), false);
      await hospital.getByRole("button", { name: "Try again" }).click();
      await hospital.getByText("The hospital's details are saved.").waitFor();
      await stop();
      expect("sent twice under one key, the phone alone", [keys.length, new Set(keys).size, keys[0] !== undefined, bodies[0]], [2, 1, true, { phone: "0712 000 999" }]);
      const now = await read("/facility");
      expect("the phone saved, the address as it was", [now.phone, now.address], ["+254712000999", before.address]);
      expect("the phone, as dialled", await phone.inputValue(), "0712 000 999");
    });

    /** A made-up picture, `width` by `height`, as a file chosen from the computer. */
    const drawn = async (name: string, width: number, height: number) => {
      const url = await page.evaluate(([w, h]) => {
        const canvas = Object.assign(document.createElement("canvas"), { width: w, height: h });
        const context = canvas.getContext("2d")!;
        context.fillStyle = "#0f766e";
        context.fillRect(0, 0, w, h);
        context.fillStyle = "#ffffff";
        context.font = `${Math.round(h / 3)}px sans-serif`;
        context.fillText("FLOWS", w / 20, h / 1.6);
        return canvas.toDataURL("image/png");
      }, [width, height]);
      return { name, mimeType: "image/png", buffer: Buffer.from(url.split(",")[1], "base64") };
    };
    const headerLogo = page.locator("header span > img");

    await step("the logo: none chosen, and a file that is no picture, each said; one chosen is seen on a sample receipt, saved through a lost answer under one key, and shown beside the hospital's name", async () => {
      await page.getByRole("button", { name: "Open Logo", exact: true }).click();
      const logo = region("Logo");
      const save = logo.getByRole("button", { name: "Save the logo" });
      await save.click();
      await logo.getByText("Choose a picture first.").waitFor();
      await logo.locator("input[type=file]").setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: Buffer.from("not a picture") });
      await logo.getByText("That file could not be opened as a picture.").waitFor();
      await logo.locator("input[type=file]").setInputFiles(await drawn("flows-logo.png", 1200, 900));
      await logo.getByRole("heading", { name: "Not saved yet: flows-logo.png" }).waitFor();
      expect("the problem, once a picture is chosen", await logo.locator("[data-problem]").count(), 0);
      const popup = context.waitForEvent("page");
      await logo.getByRole("button", { name: "See it on a sample receipt" }).click();
      const sample = await popup;
      await sample.waitForURL(/^blob:/);
      await sample.close();
      // Another picture is chosen while this one's sample is on its way, which then fails.
      const samples = `${API_URL}/facility/images/logo/sample`;
      let fail = () => {};
      const failing = new Promise<void>(resolve => (fail = resolve));
      await page.route(samples, async (route) => {
        await failing;
        await route.abort("connectionreset");
      });
      const late = context.waitForEvent("page");
      await logo.getByRole("button", { name: "See it on a sample receipt" }).click();
      const lateTab = await late;
      await logo.locator("input[type=file]").setInputFiles(await drawn("flows-other.png", 600, 600));
      await logo.getByRole("heading", { name: "Not saved yet: flows-other.png" }).waitFor();
      const failed = page.waitForEvent("requestfailed", request => request.url() === samples);
      fail();
      await failed;
      // Its tab, opened for the sample, is closed by the app.
      if (!lateTab.isClosed())
        await lateTab.waitForEvent("close", { timeout: 5_000 });
      expect("the first picture's failed sample, not said beside the other", await logo.getByRole("alert").count(), 0);
      await page.unroute(samples);
      await logo.locator("input[type=file]").setInputFiles(await drawn("flows-logo.png", 1200, 900));
      await logo.getByRole("heading", { name: "Not saved yet: flows-logo.png" }).waitFor();
      expect("nothing saved by the sample", (await read("/facility")).logoId, before.logoId);
      const { keys, bodies, stop } = await loseAnswer(url => url.href === `${API_URL}/facility/images/logo`, "PUT");
      await save.click();
      await alert(page, "No answer: the connection dropped").waitFor();
      expect("another picture, not to be chosen meanwhile", await logo.locator("input[type=file]").isEnabled(), false);
      await logo.getByRole("button", { name: "Try again" }).click();
      await logo.getByText("The logo is saved.").waitFor();
      await stop();
      expect("the file field, once saved", await logo.locator("input[type=file]").inputValue(), "");
      expect("sent twice under one key, the same picture", [keys.length, new Set(keys).size, keys[0] !== undefined, new Set(bodies.map(body => JSON.stringify(body))).size], [2, 1, true, 1]);
      await logo.getByRole("img", { name: "The logo of Sample Hospital" }).waitFor();
      await headerLogo.waitFor();
      // Drawn 1200 by 900: sent, kept and shown at 400 by 300.
      expect("the logo in the header, in its own shape", await headerLogo.evaluate((image: HTMLImageElement) => [image.naturalWidth, image.naturalHeight]), [400, 300]);
      await page.getByRole("listitem").filter({ hasText: "Logo" }).getByText("In use").waitFor();
    });

    await step("the letterhead: a whole page is refused in the API's words, which go once another is chosen; a strip is saved; taken off, both rows say none, and the header shows the name alone", async () => {
      await page.getByRole("button", { name: "Open Letterhead" }).click();
      const letterhead = region("Letterhead");
      const save = letterhead.getByRole("button", { name: "Save the letterhead" });
      await letterhead.locator("input[type=file]").setInputFiles(await drawn("page.png", 1240, 1754));
      await letterhead.getByRole("heading", { name: "Not saved yet: page.png" }).waitFor();
      await save.click();
      await alert(page, "A letterhead is a wide strip").waitFor();
      await letterhead.locator("input[type=file]").setInputFiles(await drawn("strip.png", 2000, 300));
      await letterhead.getByRole("heading", { name: "Not saved yet: strip.png" }).waitFor();
      expect("the refusal of the page before it", await letterhead.getByRole("alert").count(), 0);
      // Its answer is lost, and the logo is changed before it is sent again: the first answer, given again, names the old logo.
      const { keys, stop } = await loseAnswer(url => url.href === `${API_URL}/facility/images/letterhead`, "PUT");
      await save.click();
      await alert(page, "No answer: the connection dropped").waitFor();
      await page.getByRole("button", { name: "Open Logo", exact: true }).click();
      await region("Logo").locator("input[type=file]").setInputFiles(await drawn("flows-second.png", 500, 500));
      await region("Logo").getByRole("button", { name: "Save the logo" }).click();
      await region("Logo").getByText("The logo is saved.").waitFor();
      await page.getByRole("button", { name: "Open Letterhead" }).click();
      await letterhead.getByRole("button", { name: "Try again" }).click();
      await letterhead.getByText("The letterhead is saved.").waitFor();
      await stop();
      expect("sent twice under one key", [keys.length, new Set(keys).size], [2, 1]);
      await letterhead.getByRole("img", { name: "The letterhead of Sample Hospital" }).waitFor();
      // Drawn square, unlike the one before it.
      expect("the logo changed meanwhile, still in the header", await headerLogo.evaluate((image: HTMLImageElement) => [image.naturalWidth, image.naturalHeight]), [400, 400]);
      await letterhead.getByRole("button", { name: "Take the letterhead off" }).click();
      await letterhead.getByText("The letterhead is taken off.").waitFor();
      await page.getByRole("button", { name: "Open Logo", exact: true }).click();
      await region("Logo").getByRole("button", { name: "Take the logo off" }).click();
      await region("Logo").getByText("The logo is taken off.").waitFor();
      await headerLogo.waitFor({ state: "detached" });
      const now = await read("/facility");
      expect("neither in use", [now.logoId, now.letterheadId], [null, null]);
    });

    await step("a clinic added empty says what is missing; added through a lost answer under one key, it is added once and opened", async () => {
      await page.getByRole("button", { name: "Add a clinic", exact: true }).click();
      const form = region("A new triage point or clinic");
      expect("no triage point offered", await form.getByRole("button", { name: "Triage", exact: true }).count(), 0);
      await form.getByRole("button", { name: "Add it" }).click();
      await form.getByText("Type its name on one line, up to 80 characters.").waitFor();
      await form.getByLabel("Name", { exact: true }).fill(CLINIC);
      const { keys, stop } = await loseAnswer(url => url.href === `${API_URL}/service-points`, "POST");
      await form.getByRole("button", { name: `Add ${CLINIC}` }).click();
      await alert(page, "No answer: the connection dropped").waitFor();
      await form.getByRole("button", { name: "Try again" }).click();
      await panel.getByText("0 waiting").waitFor();
      await panel.getByText(`${CLINIC} is added, and patients can be sent to it now.`).waitFor();
      await stop();
      expect("sent twice under one key", [keys.length, new Set(keys).size], [2, 1]);
      expect("added once, a clinic in use", (await ours()).map(one => [one.kind, one.isActive, one.consultationItemId, one.emergencyArea]), [["consultation", true, null, false]]);
    });

    await step("given a fee and made the emergency area in one press, the list says so, and General OPD names it and cannot be marked", async () => {
      const fee = ((await read("/billable-items")).items as Item[]).filter(one => one.category === "consultation" && one.isActive).sort((a, b) => a.name.localeCompare(b.name))[0];
      await panel.getByRole("group", { name: "Consultation fee" }).getByRole("button", { name: new RegExp(`^${fee.name} · `) }).click();
      await panel.getByRole("group", { name: "Emergency area" }).getByRole("button", { name: "Yes" }).click();
      await panel.getByRole("button", { name: `Save ${CLINIC}` }).click();
      await panel.getByText(`${CLINIC} is saved.`).waitFor();
      expect("no longer said to be just added", await panel.getByText(`${CLINIC} is added`).count(), 0);
      expect("the fee and the mark, saved", (await ours()).map(one => [one.consultationItemId, one.emergencyArea]), [[fee.id, true]]);
      const row = list("Triage and clinics").getByRole("listitem").filter({ hasText: CLINIC });
      await row.getByText("Emergency area").waitFor();
      await row.getByText(fee.name).waitFor();
      await page.getByRole("button", { name: "Open General OPD" }).click();
      const general = region("General OPD");
      await general.getByText(`${CLINIC} is the emergency area. Take the mark off ${CLINIC} first.`).waitFor();
      expect("General OPD, not to be marked", await general.getByRole("group", { name: "Emergency area" }).getByRole("button", { name: "Yes" }).isEnabled(), false);
      await general.getByRole("button", { name: `Open ${CLINIC}` }).click();
    });

    await step("stopped while it is the emergency area, it says the mark goes too: it waits under Not in use unmarked, General OPD may be marked, and it is used again unmarked", async () => {
      await panel.getByText(`${CLINIC} is the emergency area. Stopping its use takes the mark off too, so another clinic can be marked.`).waitFor();
      await panel.getByRole("button", { name: `Stop using ${CLINIC}` }).click();
      await panel.getByText(`${CLINIC} is no longer in use.`).waitFor();
      await list("Not in use").getByRole("listitem").filter({ hasText: CLINIC }).waitFor();
      expect("retired, unmarked", (await ours()).map(one => [one.isActive, one.emergencyArea]), [[false, false]]);
      await page.getByRole("button", { name: "Open General OPD" }).click();
      expect("General OPD, free to be marked", await region("General OPD").getByRole("group", { name: "Emergency area" }).getByRole("button", { name: "Yes" }).isEnabled(), true);
      await page.getByRole("button", { name: `Open ${CLINIC}` }).click();
      await panel.getByRole("button", { name: `Use ${CLINIC} again` }).click();
      await panel.getByText(`${CLINIC} is in use again.`).waitFor();
      expect("in use again, unmarked", (await ours()).map(one => [one.isActive, one.emergencyArea]), [[true, false]]);
    });

    await step("the triage point warns it is the only one; the pharmacy store, holding stock, is refused when stopped, in the API's words", async () => {
      await page.getByRole("button", { name: "Open Triage" }).click();
      await region("Triage").getByText("Triage is the only triage point in use: until another is, new visits join no queue.").waitFor();
      await page.getByRole("button", { name: "Open Pharmacy" }).click();
      const store = region("Pharmacy");
      await store.getByRole("button", { name: "Stop using Pharmacy" }).click();
      await alert(page, "This store still holds stock").waitFor();
      expect("the pharmacy, still in use", ((await read("/stores")).stores as { name: string; isActive: boolean }[]).filter(one => one.name === "Pharmacy").map(one => one.isActive), [true]);
    });

    await step("the hospital's phone, address and pictures are put back, and the clinic added is unmarked and stops being used; it stays until a re-seed", async () => {
      if (admin && facilityId !== "") {
        const now = await read("/facility");
        if (now.phone !== before.phone || now.address !== before.address)
          expect("putting the details back", (await admin.patch(`${API_URL}/facility`, { headers: as(), data: { phone: before.phone, address: before.address } })).status(), 200);
        for (const [kind, was, is] of [["logo", before.logoId, now.logoId], ["letterhead", before.letterheadId, now.letterheadId]] as const) {
          if (was === is)
            continue;
          const file = was && (await (await admin.get(`${API_URL}/facility/images/${was}`, { headers: as() })).body()).toString("base64");
          expect(`putting the ${kind} back`, (await admin.put(`${API_URL}/facility/images/${kind}`, { headers: as(), data: { file } })).status(), 200);
        }
        for (const one of (await ours()).filter(point => point.isActive || point.emergencyArea))
          expect("retiring the clinic", (await admin.patch(`${API_URL}/service-points/${one.id}`, { headers: as(), data: { isActive: false, emergencyArea: false } })).status(), 200);
      }
      await admin?.dispose();
      await context.close();
    }, { always: true });
  },
};

const labTestsFlow: Flow = {
  name: "lab-tests",
  about: "the lab supervisor sets up a lab item as a test: told what is missing and which ranges meet, what was typed kept while another test is open, set up once through a lost answer; changes a result's range and limit by one press through a lost answer; stops a result and uses it again, the only one in use never offered; marks the test private; stops the test and uses it again",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    let admin: APIRequestContext | null = null;
    let facilityId = "";
    interface Shown { id: string; code: string; name: string; resultType: string; unit: string | null; choices: string[] | null; abnormalChoices: string[] | null; criticalLow: number | null; criticalHigh: number | null; isActive: boolean; ranges: { high: number | null }[] }
    interface Test { id: string; name: string; specimenType: string; isActive: boolean; sensitiveCategory: string | null; analytes: Shown[] }
    const NAME = `Flows test ${RUN}`;
    const as = () => ({ "x-facility-id": facilityId, "origin": APP_URL });
    const ours = async () => (((await (await admin!.get(`${API_URL}/lab-tests`, { headers: as() })).json()).tests) as Test[]).filter(one => one.name === NAME);
    const region = (name: string) => page.getByRole("region", { name, exact: true });
    const list = (title: string) => page.getByRole("list", { name: new RegExp(`^${title} \\d+$`) });
    const panel = region(NAME);
    /** The first write to an address `call` matches is done by the API and its answer lost; the method, key and body of every such write. */
    const loseAnswer = async (call: (url: URL) => boolean, method: string) => {
      const sent: { method: string; key: string | undefined; body: unknown }[] = [];
      let lost = false;
      await page.route(call, async (route) => {
        const request = route.request();
        if (request.method() === "GET" || request.method() === "OPTIONS")
          return route.fallback();
        sent.push({ method: request.method(), key: request.headers()["idempotency-key"], body: request.postDataJSON() });
        if (lost || request.method() !== method)
          return route.continue();
        lost = true;
        await route.fetch();
        await route.abort("connectionreset");
      });
      return { sent, stop: () => page.unroute(call) };
    };

    await step("a lab item on the price list that is no test yet waits under Not set up yet for the lab supervisor, with no price", async () => {
      admin = await elsewhereAs("admin");
      facilityId = ((await (await admin.get(`${API_URL}/me/facilities`)).json()).facilities as { id: string; name: string }[]).find(one => one.name === "Sample Hospital")!.id;
      expect("the item, added", (await admin.post(`${API_URL}/billable-items`, { headers: as(), data: { code: `FLT-${RUN}`.toUpperCase(), name: NAME, category: "lab" } })).status(), 201);
      await authRoom(1);
      await signInAs(page, seeded("labsupervisor"), SEED_PASSWORD);
      await page.waitForURL("**/lab");
      await page.locator("header").getByRole("link", { name: "Lab tests", exact: true }).click();
      await page.waitForURL("**/lab-tests");
      await region("No test open").waitFor();
      await list("Not set up yet").getByRole("listitem").filter({ hasText: NAME }).getByText("No price yet").waitFor();
      await list("In use").getByRole("listitem").filter({ hasText: "Full blood count" }).getByText("Blood · 3 results").waitFor();
    });

    await step("empty, it says what is missing; two ranges for the same patients are refused by name, and nothing is sent", async () => {
      await page.getByRole("button", { name: `Set up ${NAME}` }).click();
      const press = panel.getByRole("button", { name: `Set up ${NAME}` });
      await press.click();
      await panel.getByText("Choose what is taken from the patient.").waitFor();
      await panel.getByText("Choose how it is given.").waitFor();
      await panel.getByRole("button", { name: "Blood", exact: true }).click();
      expect("what was put right, no longer said", await panel.getByText("Choose what is taken from the patient.").count(), 0);
      expect("named as the test", await panel.getByLabel("What it measures").inputValue(), NAME);
      await panel.getByLabel("What it measures").fill("Flows level");
      await panel.getByRole("button", { name: "A number" }).click();
      await panel.getByLabel("Unit", { exact: true }).fill("g/dL");
      const range = (place: number) => panel.getByRole("group", { name: `Range ${place}`, exact: true });
      await range(1).getByRole("button", { name: "Female", exact: true }).click();
      await range(1).getByLabel("From age", { exact: true }).fill("12");
      await range(1).getByLabel("Lowest usual").fill("12");
      await range(1).getByLabel("Highest usual").fill("16");
      await panel.getByRole("button", { name: "Add a range" }).click();
      await range(2).getByLabel("Lowest usual").fill("1,000");
      await press.click();
      await range(2).getByText("Type it without a comma").waitFor();
      await range(2).getByLabel("Lowest usual").fill("11");
      await press.click();
      await range(2).getByText("This covers some of the same patients as range 1.").waitFor();
      await range(2).getByLabel("Under age", { exact: true }).fill("12");
      expect("what was put right, no longer said", await range(2).getByText("This covers some of the same patients").count(), 0);
      await panel.getByLabel("Critical below").fill("7");
      expect("not set up", (await ours()).length, 0);
    });

    await step("another result is added and moved first; what was typed is kept while another test is open; through a lost answer under one key, it is set up once, in that order", async () => {
      await panel.getByRole("button", { name: "Add another result" }).click();
      const second = panel.getByRole("group", { name: "Result 2", exact: true });
      await second.getByLabel("What it measures").fill("Flows film");
      await second.getByRole("button", { name: "One of a list" }).click();
      await second.getByLabel("Answer 1", { exact: true }).fill("Not seen");
      await second.getByLabel("Answer 2", { exact: true }).fill("Seen");
      await second.getByLabel("Mark answer 2 as not normal").check();
      await panel.getByRole("button", { name: "Move result 2 up" }).click();
      await page.getByRole("button", { name: "Open Full blood count" }).click();
      await region("Full blood count").getByText("Critical below 7 g/dL").waitFor();
      await page.getByRole("button", { name: `Set up ${NAME}` }).click();
      expect("the first result, as typed", await panel.getByRole("group", { name: "Result 1", exact: true }).getByLabel("What it measures").inputValue(), "Flows film");
      const { sent, stop } = await loseAnswer(url => url.href === `${API_URL}/lab-tests`, "POST");
      await panel.getByRole("button", { name: `Set up ${NAME}` }).click();
      await alert(page, "No answer: the connection dropped").waitFor();
      await panel.getByRole("button", { name: "Try again" }).click();
      await panel.getByText(`${NAME} is set up. It has no price yet, so doctors cannot order it: ask for one on Prices.`).waitFor();
      await stop();
      expect("sent twice under one key", [sent.length, new Set(sent.map(one => one.key)).size, sent[0].key !== undefined], [2, 1, true]);
      expect("set up once, as typed", (await ours()).map(one => [one.specimenType, one.isActive, one.sensitiveCategory, one.analytes.map(({ code, choices, abnormalChoices, criticalLow, ranges }) => ({ code, choices, abnormalChoices, criticalLow, ranges }))]), [["blood", true, null, [
        { code: "FLOWS-FILM", choices: ["Not seen", "Seen"], abnormalChoices: ["Seen"], criticalLow: null, ranges: [] },
        { code: "FLOWS-LEVEL", choices: null, abnormalChoices: null, criticalLow: 7, ranges: [{ sex: "any", ageFromDays: 0, ageToDays: 4383, low: 11, high: null }, { sex: "female", ageFromDays: 4383, ageToDays: null, low: 12, high: 16 }] },
      ]]]);
      await panel.getByText("Female, 12 years and over: 12 to 16 g/dL").waitFor();
      await panel.getByText("Not normal: Seen").waitFor();
      await list("In use").getByRole("listitem").filter({ hasText: NAME }).waitFor();
    });

    await step("a result changed: nothing changed says so; a range and a limit saved by one press, the limit's answer lost, each under its own key", async () => {
      await panel.getByRole("button", { name: "Change Flows level" }).click();
      const editor = region("Flows level");
      const save = editor.getByRole("button", { name: "Save Flows level" });
      await save.click();
      await editor.getByText("Nothing has changed.").waitFor();
      await editor.getByRole("group", { name: "Range 1", exact: true }).getByLabel("Highest usual").fill("14.5");
      await editor.getByLabel("Critical below").fill("6.5");
      const { sent, stop } = await loseAnswer(url => url.pathname.startsWith("/lab-analytes/"), "PATCH");
      await save.click();
      await alert(page, "No answer: the connection dropped").waitFor();
      expect("no way back while it is awaited", await editor.getByRole("button", { name: `Back to ${NAME}` }).count(), 0);
      await editor.getByRole("button", { name: "Try again" }).click();
      await panel.getByText("Flows level is saved.").waitFor();
      await stop();
      expect("the ranges, then the limit alone, both sent again under their keys", [sent.map(one => one.method), new Set(sent.map(one => one.key)).size, sent[1].body], [["PUT", "PATCH", "PUT", "PATCH"], 2, { criticalLow: 6.5 }]);
      const level = (await ours())[0].analytes[1];
      expect("both saved", [level.criticalLow, level.ranges], [6.5, [{ sex: "any", ageFromDays: 0, ageToDays: 4383, low: 11, high: 14.5 }, { sex: "female", ageFromDays: 4383, ageToDays: null, low: 12, high: 16 }]]);
      await panel.getByText("Critical below 6.5 g/dL").waitFor();
    });

    await step("ranges saved before the rest was refused are not taken for the old ones: typed back as they were, they are saved as shown", async () => {
      await panel.getByRole("button", { name: "Change Flows level" }).click();
      const editor = region("Flows level");
      const highest = editor.getByRole("group", { name: "Range 1", exact: true }).getByLabel("Highest usual");
      await highest.fill("15.5");
      await editor.getByLabel("Critical below").fill("6");
      const patch = (url: URL) => url.pathname.startsWith("/lab-analytes/") && !url.pathname.endsWith("/ranges");
      await page.route(patch, route => (route.request().method() === "PATCH"
        ? route.fulfill({ status: 409, headers: { "access-control-allow-origin": APP_URL, "access-control-allow-credentials": "true" }, json: { message: "Flows: refused, as made up", code: "flows_refused" } })
        : route.fallback()));
      const save = editor.getByRole("button", { name: "Save Flows level" });
      await save.click();
      await alert(page, "Flows: refused, as made up").waitFor();
      await page.unroute(patch);
      expect("the ranges, saved though the rest was refused", (await ours())[0].analytes[1].ranges[0].high, 15.5);
      await highest.fill("14.5");
      await editor.getByLabel("Critical below").fill("6.5");
      await save.click();
      await panel.getByText("Flows level is saved.").waitFor();
      const level = (await ours())[0].analytes[1];
      expect("saved as shown", [level.criticalLow, level.ranges[0].high], [6.5, 14.5]);
    });

    await step("a limit saved while another test was open is not taken for the old one: typed back as it was, it is saved", async () => {
      const calls = (url: URL) => url.pathname.startsWith("/lab-analytes/");
      let release = () => {};
      const held = new Promise<void>(resolve => (release = resolve));
      await page.route(calls, async (route) => {
        if (route.request().method() !== "PATCH")
          return route.fallback();
        const answered = await route.fetch();
        await held;
        await route.fulfill({ response: answered });
      });
      const editor = region("Flows level");
      const limit = editor.getByLabel("Critical below");
      try {
        await panel.getByRole("button", { name: "Change Flows level" }).click();
        await limit.fill("6");
        await editor.getByRole("button", { name: "Save Flows level" }).click();
        await page.getByRole("button", { name: "Open Full blood count" }).click();
        await region("Full blood count").waitFor();
      }
      finally {
        release();
      }
      await page.waitForResponse(response => calls(new URL(response.url())) && response.request().method() === "PATCH");
      await page.unroute(calls);
      await page.waitForTimeout(300);
      await list("In use").getByRole("button", { name: `Open ${NAME}` }).click();
      await panel.getByText("Critical below 6 g/dL").waitFor();
      await panel.getByRole("button", { name: "Change Flows level" }).click();
      expect("the limit, as saved", await limit.inputValue(), "6");
      await limit.fill("6.5");
      await editor.getByRole("button", { name: "Save Flows level" }).click();
      await panel.getByText("Flows level is saved.").waitFor();
      expect("the limit, back as it was", (await ours())[0].analytes[1].criticalLow, 6.5);
    });

    await step("a limit saved through a lost answer, the tests not read again meanwhile, is shown as saved once it says so: typed back as it was, it is saved", async () => {
      const reads = (url: URL) => url.href === `${API_URL}/lab-tests`;
      let read: "dropped" | "slow" | "at once" = "dropped";
      // Left in place: a read still slowed when it was taken away would be answered twice.
      await page.route(reads, async (route) => {
        if (route.request().method() !== "GET" || read === "at once")
          return route.fallback();
        if (read === "dropped")
          return route.abort("connectionreset");
        await new Promise(resolve => setTimeout(resolve, 1_000));
        await route.fallback();
      });
      const { sent, stop } = await loseAnswer(url => url.pathname.startsWith("/lab-analytes/"), "PATCH");
      const editor = region("Flows level");
      const limit = editor.getByLabel("Critical below");
      await panel.getByRole("button", { name: "Change Flows level" }).click();
      await limit.fill("6");
      await editor.getByRole("button", { name: "Save Flows level" }).click();
      await alert(page, "No answer: the connection dropped").waitFor();
      read = "slow";
      await editor.getByRole("button", { name: "Try again" }).click();
      await panel.getByText("Flows level is saved.").waitFor();
      expect("the limit shown, as soon as it is said to be saved", await panel.getByText("Critical below 6 g/dL").count(), 1);
      expect("one key", [sent.length, new Set(sent.map(one => one.key)).size], [2, 1]);
      await stop();
      read = "at once";
      await panel.getByRole("button", { name: "Change Flows level" }).click();
      await limit.fill("6.5");
      await editor.getByRole("button", { name: "Save Flows level" }).click();
      await panel.getByText("Flows level is saved.").waitFor();
      expect("the limit, back as it was", (await ours())[0].analytes[1].criticalLow, 6.5);
    });

    await step("what is typed in a result and not saved is kept while the result is stopped and used again, and dropped by Back", async () => {
      const film = region("Flows film");
      const measures = film.getByLabel("What it measures");
      const open = () => panel.getByRole("button", { name: "Change Flows film" }).click();
      const back = film.getByRole("button", { name: `Back to ${NAME}` });
      await open();
      await measures.fill("Flows film, thick");
      await film.getByRole("button", { name: "Stop using Flows film" }).click();
      await panel.getByText("Flows film is no longer in use.").waitFor();
      await open();
      await back.click();
      await open();
      await film.getByRole("button", { name: "Use Flows film again" }).click();
      await panel.getByText("Flows film is in use again.").waitFor();
      await open();
      expect("the name, as typed", await measures.inputValue(), "Flows film, thick");
      await back.click();
      await open();
      expect("the name, once left with Back", await measures.inputValue(), "Flows film");
      await back.click();
    });

    await step("a result stopped waits under Results not in use; the one left is not offered to be stopped; the first is used again", async () => {
      await panel.getByRole("button", { name: "Change Flows film" }).click();
      await region("Flows film").getByRole("button", { name: "Stop using Flows film" }).click();
      await panel.getByText("Flows film is no longer in use.").waitFor();
      await panel.getByRole("list", { name: "Results not in use" }).getByText("Flows film").waitFor();
      await panel.getByRole("button", { name: "Change Flows level" }).click();
      await region("Flows level").getByText("This is the test's only result in use.").waitFor();
      expect("not offered", await region("Flows level").getByRole("button", { name: "Stop using Flows level" }).count(), 0);
      await region("Flows level").getByRole("button", { name: `Back to ${NAME}` }).click();
      await panel.getByRole("button", { name: "Change Flows film" }).click();
      await region("Flows film").getByRole("button", { name: "Use Flows film again" }).click();
      await panel.getByText("Flows film is in use again.").waitFor();
      expect("both in use", (await ours())[0].analytes.map(one => one.isActive), [true, true]);
    });

    await step("a result stopped through a lost answer, and used again by someone else before it is tried again, is said to be in use, as it is", async () => {
      const { stop } = await loseAnswer(url => url.pathname.startsWith("/lab-analytes/"), "PATCH");
      await panel.getByRole("button", { name: "Change Flows film" }).click();
      await region("Flows film").getByRole("button", { name: "Stop using Flows film" }).click();
      await alert(page, "No answer: the connection dropped").waitFor();
      const film = (await ours())[0].analytes[0];
      expect("stopped, though no answer came", film.isActive, false);
      expect("another uses it again", (await admin!.patch(`${API_URL}/lab-analytes/${film.id}`, { headers: as(), data: { isActive: true } })).status(), 200);
      await region("Flows film").getByRole("button", { name: "Try again" }).click();
      await panel.getByText("Flows film is in use again.").waitFor();
      await stop();
      expect("in use still", (await ours())[0].analytes[0].isActive, true);
    });

    await step("a result added empty says what is missing; in words, it goes last", async () => {
      await panel.getByRole("button", { name: "Add a result" }).click();
      const add = region("Add a result");
      await add.getByRole("button", { name: "Add the result" }).click();
      await add.getByText("Type what it measures.").waitFor();
      await add.getByLabel("What it measures").fill("Flows note");
      await add.getByRole("button", { name: "In words" }).click();
      await add.getByRole("button", { name: "Add the result" }).click();
      await panel.getByText("Flows note is saved.").waitFor();
      expect("last", (await ours())[0].analytes.map(one => one.code), ["FLOWS-FILM", "FLOWS-LEVEL", "FLOWS-NOTE"]);
    });

    await step("marked private, the list says so; taking the mark off warns first; stopped, doctors cannot order it, and it is used again", async () => {
      const hiv = panel.getByRole("button", { name: "HIV, STIs and TB" });
      const notSaved = panel.getByText(`What you chose is not saved yet. Press Save ${NAME}.`);
      await hiv.click();
      await notSaved.waitFor();
      // Kept, and said to be unsaved, though one of its results and then another test are opened first.
      await panel.getByRole("button", { name: "Change Flows level" }).click();
      await region("Flows level").getByRole("button", { name: `Back to ${NAME}` }).click();
      await notSaved.waitFor();
      await page.getByRole("button", { name: "Open Full blood count" }).click();
      await region("Full blood count").waitFor();
      await list("In use").getByRole("button", { name: `Open ${NAME}` }).click();
      await notSaved.waitFor();
      expect("the mark, still chosen", await hiv.getAttribute("aria-pressed"), "true");
      await panel.getByRole("button", { name: `Save ${NAME}` }).click();
      await panel.getByText(`${NAME} is saved.`).waitFor();
      expect("said to be unsaved", await notSaved.count(), 0);
      await list("In use").getByRole("listitem").filter({ hasText: NAME }).getByText("Private: HIV, STIs and TB").waitFor();
      expect("the mark alone, saved", (await ours()).map(one => [one.sensitiveCategory, one.specimenType]), [["hiv", "blood"]]);
      await panel.getByRole("button", { name: "Not private" }).click();
      await panel.getByText("Taking the mark off shows this test's past orders and results").waitFor();
      await panel.getByRole("button", { name: "HIV, STIs and TB" }).click();
      await panel.getByRole("button", { name: `Stop using ${NAME}` }).click();
      await panel.getByText(`${NAME} is no longer in use. Doctors cannot order it.`).waitFor();
      await list("Not in use").getByRole("listitem").filter({ hasText: NAME }).waitFor();
      expect("retired", (await ours()).map(one => one.isActive), [false]);
      await panel.getByRole("button", { name: `Use ${NAME} again` }).click();
      await panel.getByText(`${NAME} is in use again.`).waitFor();
      expect("in use", (await ours()).map(one => one.isActive), [true]);
    });

    await step("a change waiting for its answer keeps its Try again when someone else stops the test meanwhile", async () => {
      const { stop } = await loseAnswer(url => /^\/lab-tests\/[\w-]+$/.test(url.pathname), "PATCH");
      await panel.getByRole("button", { name: "Not private" }).click();
      await panel.getByRole("button", { name: `Save ${NAME}` }).click();
      await alert(page, "No answer: the connection dropped").waitFor();
      await stop();
      const [{ id }] = await ours();
      expect("another stops the test", (await admin!.patch(`${API_URL}/lab-tests/${id}`, { headers: as(), data: { isActive: false } })).status(), 200);
      // The desk, opened again, reads the tests afresh.
      await page.locator("header").getByRole("link", { name: "Laboratory", exact: true }).click();
      await page.waitForURL("**/lab");
      await page.locator("header").getByRole("link", { name: "Lab tests", exact: true }).click();
      await list("Not in use").getByRole("button", { name: `Open ${NAME}` }).click();
      await panel.getByRole("button", { name: "Try again" }).click();
      await panel.getByRole("button", { name: `Use ${NAME} again` }).click();
      await panel.getByText(`${NAME} is in use again.`).waitFor();
      expect("the mark taken off, and in use", (await ours()).map(one => [one.sensitiveCategory, one.isActive]), [[null, true]]);
    });

    await step("a nurse is refused by the API, and the test made stops being used; it stays until a re-seed", async () => {
      if (admin && facilityId !== "") {
        const nurse = await elsewhereAs("triage");
        for (const one of await ours()) {
          expect("a nurse, refused", (await nurse.patch(`${API_URL}/lab-tests/${one.id}`, { headers: as(), data: { isActive: false } })).status(), 403);
          expect("retiring the test", (await admin.patch(`${API_URL}/lab-tests/${one.id}`, { headers: as(), data: { isActive: false } })).status(), 200);
        }
        await nurse.dispose();
      }
      await admin?.dispose();
      await context.close();
    }, { always: true });
  },
};

const hospitalsFlow: Flow = {
  name: "hospitals",
  about: "Brixa support adds a hospital and its first administrator is invited, again to a corrected email; corrects its name and code through a lost answer; resets the two-step sign-in of someone who lost their phone, who then sets it up again; nobody else is let in",
  async run(browser, step) {
    const { context } = await freshContext(browser);
    const page = await context.newPage();
    const NAME = `Flows Hospital ${RUN}`;
    const CODE = `FLOWS-${RUN}`.toUpperCase();
    const EMAIL = madeUp("hospital-admin");
    const form = page.getByRole("region", { name: "Add a hospital" });
    const list = page.getByRole("region", { name: "Hospitals on Brixa" });
    const add = form.getByRole("button", { name: "Add the hospital and invite its administrator" });
    const field = (label: string) => form.getByLabel(label, { exact: true });

    await step("someone who works at a hospital is told the page is not theirs, and the API refuses them", async () => {
      const admin = await elsewhereAs("admin");
      const theirs = await browser.newContext({ storageState: await admin.storageState() });
      try {
        expect("the list, asked for by an administrator", (await admin.get(`${API_URL}/superadmin/facilities`)).status(), 403);
        const other = await theirs.newPage();
        await other.goto(`${APP_URL}/hospitals`);
        await other.getByRole("heading", { name: "This page is for Brixa support" }).waitFor();
        await other.getByRole("link", { name: "Go to your desk" }).waitFor();
      }
      finally {
        await theirs.close();
        await admin.dispose();
      }
    });

    await step("Brixa support, who work at no hospital, sign in and land on Hospitals", async () => {
      await authRoom(1);
      await signInAs(page, "superadmin@brixa.test", SEED_PASSWORD);
      await page.waitForURL("**/hospitals");
      await list.getByText("KMHFR DEV-00001 · Level 4").waitFor();
      await list.getByRole("listitem").filter({ hasText: "Sample Hospital, East" }).getByText("Suspended: closed to staff").waitFor();
    });

    await step("an empty form says what is missing, and takes the keyboard to the first; nothing is sent", async () => {
      await add.click();
      await form.getByText("Type the hospital's name.").waitFor();
      await form.getByText("Choose the hospital's level.").waitFor();
      expect("the keyboard, at the name", await focused(field("Hospital's name")), true);
    });

    await step("numbers that could be mixed up are refused, and the first number is shown as it will be given", async () => {
      await field("Hospital's name").fill(NAME);
      await field("KMHFR code").fill(CODE.toLowerCase());
      await form.getByRole("button", { name: "Level 4" }).click();
      await field("Full name").fill("Flows Administrator");
      await field("Email").fill(EMAIL);
      await field("Next outpatient number").fill("4821");
      await form.getByText("The first one given is OP4821.").waitFor();
      await field("Inpatient numbers begin with").fill("OP1");
      await add.click();
      await form.getByText("two patients could be given the same number").waitFor();
      await field("Inpatient numbers begin with").fill("IP");
    });

    const since = Date.now();
    await step("its answer lost, it says so and holds the form; tried again, its code corrected meanwhile, it finds the hospital added once", async () => {
      const calls = (url: URL) => url.pathname === "/superadmin/facilities";
      const statuses: number[] = [];
      await page.route(calls, async (route) => {
        if (route.request().method() !== "POST")
          return route.fallback();
        const answer = await route.fetch();
        statuses.push(answer.status());
        return statuses.length === 1 ? route.abort() : route.fulfill({ response: answer });
      });
      // This computer slept, and its clock is five minutes fast: the hospital must not be taken for one added before the press.
      await page.evaluate(() => {
        const RealDate = Date;
        window.Date = class extends RealDate {
          constructor(...given: unknown[]) {
            super(...(given.length === 0 ? [RealDate.now() + 300_000] : given) as [number]);
          }

          static now() {
            return RealDate.now() + 300_000;
          }
        } as DateConstructor;
      });
      await add.click();
      await alert(page, "No answer: the connection dropped").waitFor();
      expect("the name, held as sent", await field("Hospital's name").isDisabled(), true);
      const added = async () => ((await (await context.request.get(`${API_URL}/superadmin/facilities`)).json()).facilities as { id: string; name: string }[]).filter(one => one.name === NAME);
      const [{ id }] = await added();
      const correct = async (kmhfrCode: string) => expect(`the code, corrected to ${kmhfrCode}`, (await context.request.patch(`${API_URL}/superadmin/facilities/${id}`, { headers: { origin: APP_URL }, data: { kmhfrCode } })).status(), 200);
      await correct(`${CODE}-X`);
      await form.getByRole("button", { name: "Try again" }).click();
      await page.getByRole("heading", { name: `${NAME} is on Brixa` }).waitFor();
      await page.unroute(calls);
      expect("sent once, and found", statuses, [201]);
      expect("on Brixa", (await added()).length, 1);
      await correct(CODE);
      await page.getByText(`An invitation is on its way to Flows Administrator at ${EMAIL}.`).waitFor();
      expect("in the list", await list.getByRole("listitem").filter({ hasText: NAME }).count(), 1);
    });

    await step("its administrator is emailed an invitation", async () => {
      await emailedLink(EMAIL, "/accept-invitation", since);
    });

    await step("until somebody joins, the invitation is sent again to a corrected email, through a lost answer, and what the other form holds stays", async () => {
      await page.getByRole("button", { name: "Add another hospital" }).click();
      expect("the name, empty again", await field("Hospital's name").inputValue(), "");
      await field("Hospital's name").fill("Half typed");
      expect("not offered where somebody has joined", await list.getByRole("button", { name: "Send the invitation again for Sample Hospital", exact: true }).count(), 0);
      const row = list.getByRole("listitem").filter({ hasText: NAME });
      await row.getByText("Waiting for Flows Administrator to join").waitFor();
      await row.getByRole("button", { name: `Send the invitation again for ${NAME}` }).click();
      const again = page.getByRole("region", { name: "Send the invitation again" });
      expect("the email, as it was sent", await again.getByLabel("Email", { exact: true }).inputValue(), EMAIL);
      await again.getByLabel("Email", { exact: true }).fill("not an email");
      await again.getByRole("button", { name: "Send the invitation" }).click();
      await again.getByText("Type an email address, like name@example.com.").waitFor();
      const corrected = madeUp("hospital-admin-corrected");
      await again.getByLabel("Email", { exact: true }).fill(corrected);
      const calls = (url: URL) => url.pathname.endsWith("/admin-invitation");
      const statuses: number[] = [];
      await page.route(calls, async (route) => {
        if (route.request().method() !== "POST")
          return route.fallback();
        const answer = await route.fetch();
        statuses.push(answer.status());
        return statuses.length === 1 ? route.abort() : route.fulfill({ response: answer });
      });
      await again.getByRole("button", { name: "Send the invitation" }).click();
      await alert(page, "No answer: the connection dropped").waitFor();
      // The list cannot be read again: opened anew, the form must still have the address that was sent to.
      const listRead = (url: URL) => url.pathname === "/superadmin/facilities";
      await page.route(listRead, route => (route.request().method() === "GET" ? route.abort() : route.fallback()));
      await again.getByRole("button", { name: "Try again" }).click();
      await page.getByRole("heading", { name: "The invitation is sent again" }).waitFor();
      await page.unroute(calls);
      expect("sent, and sent again", statuses, [201, 201]);
      await row.getByText(corrected).waitFor();
      await emailedLink(corrected, "/accept-invitation", since);
      await page.getByRole("button", { name: "Close" }).click();
      await row.getByRole("button", { name: `Send the invitation again for ${NAME}` }).click();
      expect("the email, as it was corrected", await again.getByLabel("Email", { exact: true }).inputValue(), corrected);
      await page.unroute(listRead);
      await again.getByRole("button", { name: "Cancel" }).click();
      expect("the other form, as it was left", await field("Hospital's name").inputValue(), "Half typed");
    });

    await step("another with the same code is refused in words, and what was typed stays", async () => {
      await field("Hospital's name").fill(`${NAME} again`);
      await field("KMHFR code").fill(CODE);
      await form.getByRole("button", { name: "Level 4" }).click();
      await field("Full name").fill("Flows Administrator");
      await field("Email").fill(EMAIL);
      await add.click();
      await alert(page, "A hospital with this KMHFR code is on Brixa already").waitFor();
      expect("the name typed", await field("Hospital's name").inputValue(), `${NAME} again`);
    });

    await step("its details are corrected: nothing changed says so, a code already on Brixa is refused, and only what was changed is sent, through a lost answer", async () => {
      const row = list.getByRole("listitem").filter({ hasText: NAME });
      await row.getByRole("button", { name: `Correct the details of ${NAME}` }).click();
      const correct = page.getByRole("region", { name: "Correct the hospital's details" });
      const save = correct.getByRole("button", { name: "Save the correction" });
      const typed = (label: string) => correct.getByLabel(label, { exact: true });
      expect("the code, as it is", await typed("KMHFR code").inputValue(), CODE);
      await save.click();
      await correct.getByText("Nothing has changed.").waitFor();
      await typed("KMHFR code").fill("DEV-00001");
      await save.click();
      await alert(page, "A hospital with this KMHFR code is on Brixa already").waitFor();
      await typed("KMHFR code").fill(`${CODE}-B`);
      await typed("Hospital's name").fill(`${NAME} Mission`);
      const calls = (url: URL) => /^\/superadmin\/facilities\/[^/]+$/.test(url.pathname);
      const bodies: unknown[] = [];
      await page.route(calls, async (route) => {
        if (route.request().method() !== "PATCH")
          return route.fallback();
        bodies.push(route.request().postDataJSON());
        const answer = await route.fetch();
        return bodies.length === 1 ? route.abort() : route.fulfill({ response: answer });
      });
      await save.click();
      await alert(page, "No answer: the connection dropped").waitFor();
      expect("the name, held as sent", await typed("Hospital's name").isDisabled(), true);
      await correct.getByRole("button", { name: "Try again" }).click();
      await page.getByRole("heading", { name: "The hospital's details are corrected" }).waitFor();
      await page.unroute(calls);
      const sent = { name: `${NAME} Mission`, kmhfrCode: `${CODE}-B` };
      expect("only what was changed, sent twice alike", bodies, [sent, sent]);
      await list.getByRole("listitem").filter({ hasText: `${NAME} Mission` }).getByText(`KMHFR ${CODE}-B · Level 4`).waitFor();
      await page.getByRole("button", { name: "Close" }).click();
    });

    await step("a correction refused while its form was closed is put right without undoing what someone else corrected meanwhile, and what is typed is kept while another form is open", async () => {
      const row = list.getByRole("listitem").filter({ hasText: `${NAME} Mission` });
      const open = row.getByRole("button", { name: `Correct the details of ${NAME} Mission` });
      const correct = page.getByRole("region", { name: "Correct the hospital's details" });
      const save = correct.getByRole("button", { name: "Save the correction" });
      const typed = (label: string) => correct.getByLabel(label, { exact: true });
      const calls = (url: URL) => /^\/superadmin\/facilities\/[^/]+$/.test(url.pathname);
      let address = "";
      let readAgain: Promise<unknown> = Promise.resolve();
      let release = () => {};
      const held = new Promise<void>(resolve => (release = resolve));
      await page.route(calls, async (route) => {
        if (route.request().method() !== "PATCH")
          return route.fallback();
        address = route.request().url();
        const answered = await route.fetch();
        await held;
        await route.fulfill({ response: answered });
      });
      try {
        await open.click();
        await typed("KMHFR code").fill("DEV-00001");
        await save.click();
        await page.getByRole("button", { name: "Reset someone's two-step sign-in" }).click();
        await correct.waitFor({ state: "detached" });
        for (let tries = 0; address === "" && tries < 50; tries++)
          await page.waitForTimeout(100);
        expect("another of the support staff corrects the county", (await context.request.patch(address, { headers: { origin: APP_URL }, data: { county: "Kiambu" } })).status(), 200);
        // The refusal, once it comes, has the list read again, with the county in it.
        readAgain = page.waitForResponse(response => response.request().method() === "GET" && new URL(response.url()).pathname === "/superadmin/facilities");
      }
      finally {
        release();
      }
      await readAgain;
      await page.waitForTimeout(300);
      await page.unroute(calls);
      await open.click();
      expect("the code as typed, over the county as it is now", [await typed("KMHFR code").inputValue(), await typed("County, if known").inputValue()], ["DEV-00001", "Kiambu"]);
      await typed("KMHFR code").fill(`${CODE}-C`);
      // Another form opened first: what was typed waits here.
      await page.getByRole("button", { name: "Reset someone's two-step sign-in" }).click();
      await correct.waitFor({ state: "detached" });
      await open.click();
      expect("the code, as it was left", await typed("KMHFR code").inputValue(), `${CODE}-C`);
      const sent = page.waitForRequest(request => request.method() === "PATCH" && calls(new URL(request.url())));
      await save.click();
      expect("the code alone, sent", (await sent).postDataJSON(), { kmhfrCode: `${CODE}-C` });
      await page.getByRole("heading", { name: "The hospital's details are corrected" }).waitFor();
      await page.getByRole("button", { name: "Close" }).click();
      // Left with Cancel, it is not kept.
      await open.click();
      await typed("KMHFR code").fill("LEFT");
      await correct.getByRole("button", { name: "Cancel" }).click();
      await open.click();
      expect("the code, as it is", await typed("KMHFR code").inputValue(), `${CODE}-C`);
      await correct.getByRole("button", { name: "Cancel" }).click();
    });

    await step("a hospital half typed is kept while another page is open, and one added meanwhile is said on coming back", async () => {
      const ownName = page.locator("header").getByRole("link", { name: /: change your password$/ });
      const back = page.getByRole("link", { name: "Go back without changing it" });
      await field("Hospital's name").fill(`${NAME} Two`);
      await field("KMHFR code").fill(`${CODE}-2`);
      await ownName.click();
      await back.click();
      expect("the name and code, as typed", [await field("Hospital's name").inputValue(), await field("KMHFR code").inputValue()], [`${NAME} Two`, `${CODE}-2`]);
      // Answered in the API's place, so no second hospital is made.
      const calls = (url: URL) => url.pathname === "/superadmin/facilities";
      let release = () => {};
      const held = new Promise<void>(resolve => (release = resolve));
      await page.route(calls, async (route) => {
        if (route.request().method() !== "POST")
          return route.fallback();
        await held;
        await route.fulfill({ status: 201, headers: { "access-control-allow-origin": APP_URL, "access-control-allow-credentials": "true" }, json: { id: "00000000-0000-4000-8000-000000000000", name: `${NAME} Two` } });
      });
      try {
        await add.click();
        await ownName.click();
        await back.waitFor();
      }
      finally {
        release();
      }
      await page.waitForResponse(response => calls(new URL(response.url())) && response.request().method() === "POST");
      await page.waitForTimeout(300);
      await page.unroute(calls);
      await back.click();
      await page.getByRole("heading", { name: `${NAME} Two is on Brixa` }).waitFor();
      await page.getByText(`An invitation is on its way to Flows Administrator at ${EMAIL}.`).waitFor();
      await page.getByRole("button", { name: "Add another hospital" }).click();
      expect("the name, empty again", await field("Hospital's name").inputValue(), "");
    });

    await step("someone who lost their phone and backup codes: how they were checked is asked for, an email nobody has is said, and once reset they are told by email and set up two-step sign-in again", async () => {
      const who = await newcomer("lost-phone");
      const resetSince = Date.now();
      await page.getByRole("button", { name: "Reset someone's two-step sign-in" }).click();
      const reset = page.getByRole("region", { name: "Reset someone's two-step sign-in" });
      const send = reset.getByRole("button", { name: "Reset their two-step sign-in" });
      await send.click();
      await reset.getByText("Type an email address, like name@example.com.").waitFor();
      await reset.getByText("Say how you checked, in a sentence.").waitFor();
      await reset.getByLabel("Their email").fill(madeUp("nobody"));
      await reset.getByLabel("How you checked who they are").fill("Flows: called the hospital's own number.\nSpoke to them.");
      await send.click();
      await alert(page, "No account uses this email.").waitFor();
      await reset.getByLabel("Their email").fill(who.email);
      await send.click();
      await page.getByRole("heading", { name: "Their two-step sign-in is reset" }).waitFor();
      await page.getByText(`${who.email} is signed out everywhere, and is told by email.`).waitFor();
      await inEmail(who.email, resetSince, "word of the reset", mail => (mail.subject === "Your Brixa HMIS two-step sign-in was reset" ? mail.subject : undefined));
      // Reset once more, its answer coming while another form is open: said on coming back, not asked for again.
      await page.getByRole("button", { name: "Close" }).click();
      await page.getByRole("button", { name: "Reset someone's two-step sign-in" }).click();
      await reset.getByLabel("Their email").fill(who.email);
      await reset.getByLabel("How you checked who they are").fill("Flows: called the hospital's own number.");
      const resets = (url: URL) => url.pathname === "/superadmin/two-factor-resets";
      let answer!: () => void;
      const answering = new Promise<void>(resolve => (answer = resolve));
      await page.route(resets, async (route) => {
        if (route.request().method() !== "POST")
          return route.fallback();
        const response = await route.fetch();
        await answering;
        await route.fulfill({ response });
      });
      await send.click();
      await list.getByRole("button", { name: `Correct the details of ${NAME}` }).click();
      await reset.waitFor({ state: "detached" });
      const ended = page.waitForEvent("requestfinished", request => request.method() === "POST" && resets(new URL(request.url())));
      answer();
      await ended;
      await page.unroute(resets);
      await page.waitForTimeout(300);
      await page.getByRole("button", { name: "Reset someone's two-step sign-in" }).click();
      await page.getByText(`${who.email} is signed out everywhere, and is told by email.`).waitFor();
      const theirs = await browser.newContext();
      try {
        const their = await theirs.newPage();
        await authRoom(1);
        await their.goto(`${APP_URL}/sign-in`);
        await their.getByLabel("Email").fill(who.email);
        await their.getByLabel("Password").fill(who.password);
        await their.getByRole("button", { name: "Sign in" }).click();
        await their.waitForURL("**/set-up-sign-in**");
      }
      finally {
        await theirs.close();
      }
    });

    await context.close();
  },
};

const mpesaFlow: Flow = {
  name: "mpesa",
  about: "the administrator connects M-Pesa on Setup, the flow answering in the API's place so nothing reaches Safaricom: told what is missing, sent through a lost answer under one key; a refused key is said in words; changed, Safaricom refuses the paybill, is asked again, and accepts it; no secret or callback address stays on the screen",
  async run(browser, step) {
    const admin = await elsewhereAs("admin");
    const context = await browser.newContext({ storageState: await admin.storageState() });
    const page = await context.newPage();
    const SECRETS = { consumerKey: "flows-made-up-key", consumerSecret: "flows-made-up-secret", passkey: "flows-made-up-passkey" };
    const panel = page.getByRole("region", { name: "M-Pesa", exact: true });
    const typeAll = async () => {
      await panel.getByLabel("Consumer key").fill(SECRETS.consumerKey);
      await panel.getByLabel("Consumer secret").fill(` ${SECRETS.consumerSecret} `);
      await panel.getByLabel("Passkey").fill(SECRETS.passkey);
    };

    // Saving for real would ask Safaricom, and replace a paybill whose secrets nobody can read back: the flow answers instead.
    const TOKEN = "flows-callback-token";
    const url = `https://api.example.test/webhooks/mpesa/${TOKEN}/`;
    let settings: Record<string, unknown> | null = null;
    let tries = 0;
    const puts: { key: string | undefined; body: unknown }[] = [];
    let asked = 0;
    /** The next save is done and its answer lost; sent again, it is answered as it was the first time. */
    let loseNext = false;
    /** The next save is done, and its answer held until this ends. */
    let holdNext: Promise<void> | null = null;
    const answeredFirst = new Map<string | undefined, unknown>();
    const tried = (error: string | null) => {
      const at = new Date(Date.now() + ++tries).toISOString();
      settings = { ...settings, lastRegistrationError: error, lastRegistrationAt: at, urlsRegisteredAt: error === null ? at : null };
    };
    await page.route(target => target.pathname.startsWith("/mpesa/settings"), async (route) => {
      const call = route.request();
      if (call.method() === "OPTIONS")
        return route.fallback();
      const answer = () => route.fulfill({ status: 200, headers: { "access-control-allow-origin": APP_URL, "access-control-allow-credentials": "true" }, json: { settings } });
      if (call.method() === "PUT") {
        const body = call.postDataJSON() as { shortcode: string };
        const key = call.headers()["idempotency-key"];
        puts.push({ key, body });
        if (answeredFirst.has(key))
          return route.fulfill({ status: 200, headers: { "access-control-allow-origin": APP_URL, "access-control-allow-credentials": "true", "access-control-expose-headers": "Idempotent-Replayed", "idempotent-replayed": "true" }, json: { settings: answeredFirst.get(key) } });
        settings = { lastRegistrationError: null, lastRegistrationAt: null, callbackTokenRotatedAt: null, previousToken: null, ...settings, shortcode: body.shortcode, urlsRegisteredAt: null, callbackUrls: { confirmation: `${url}confirmation`, validation: `${url}validation`, stk: `${url}stk` } };
        if (loseNext) {
          loseNext = false;
          answeredFirst.set(key, settings);
          return route.abort("connectionreset");
        }
        if (holdNext) {
          const [held, first] = [holdNext, settings];
          holdNext = null;
          await held;
          return route.fulfill({ status: 200, headers: { "access-control-allow-origin": APP_URL, "access-control-allow-credentials": "true" }, json: { settings: first } });
        }
        return puts.length === 1 ? route.abort("connectionreset") : answer();
      }
      if (call.method() === "POST")
        asked++;
      return answer();
    });

    await step("the API answers the administrator alone about M-Pesa", async () => {
      const facilityId = ((await (await admin.get(`${API_URL}/me/facilities`)).json()).facilities as { id: string; name: string }[]).find(one => one.name === "Sample Hospital")!.id;
      const answered = await admin.get(`${API_URL}/mpesa/settings`, { headers: { "x-facility-id": facilityId } });
      expect("the administrator", [answered.status(), Object.keys(await answered.json())], [200, ["settings"]]);
      const finance = await elsewhereAs("finance");
      expect("finance", (await finance.get(`${API_URL}/mpesa/settings`, { headers: { "x-facility-id": facilityId } })).status(), 403);
      await finance.dispose();
    });

    await step("Setup says M-Pesa is not connected; an empty form says what is missing, and takes the keyboard to the first", async () => {
      await page.goto(`${APP_URL}/setup`);
      const row = page.getByRole("listitem").filter({ hasText: "Not connected" });
      await row.getByRole("button", { name: "Open M-Pesa" }).click();
      await panel.getByRole("button", { name: "Connect M-Pesa" }).click();
      await panel.getByText("Type the paybill number: 5 to 7 digits.").waitFor();
      expect("the three secrets, asked for", await panel.getByText("Paste the whole value from the Daraja portal").count(), 3);
      expect("the keyboard, at the paybill", await focused(panel.getByLabel("Paybill number")), true);
      expect("nothing sent", puts.length, 0);
    });

    await step("connected through a lost answer under one key, it waits for Safaricom, and the row says so", async () => {
      await panel.getByLabel("Paybill number").fill("600 100");
      await typeAll();
      expect("the secret, hidden as typed", await panel.getByLabel("Consumer secret").getAttribute("type"), "password");
      await panel.getByRole("button", { name: "Connect M-Pesa" }).click();
      await alert(page, "No answer: the connection dropped").waitFor();
      expect("the paybill, held as sent", await panel.getByLabel("Paybill number").isDisabled(), true);
      // Read again meanwhile, as when the tab is come back to after a while: Try again stays, as the save still waits.
      await page.evaluate(() => {
        const now = Date.now;
        Object.assign(window, { putClockBack: () => (Date.now = now) });
        Date.now = () => now() + 60_000;
        document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
      });
      await page.getByText("Paybill 600100 · not accepted by Safaricom yet").waitFor();
      await page.evaluate(() => (window as unknown as { putClockBack: () => void }).putClockBack());
      await panel.getByRole("button", { name: "Try again" }).click();
      await panel.getByText("Waiting for Safaricom to accept the paybill").waitFor();
      expect("one key", [puts.length, new Set(puts.map(one => one.key)).size, puts[0].key !== undefined], [2, 1, true]);
      expect("what was sent, without the spaces pasted", puts[0].body, { shortcode: "600100", ...SECRETS });
      await page.getByText("Paybill 600100 · not accepted by Safaricom yet").waitFor();
    });

    await step("a key Safaricom does not know is said by itself, in words", async () => {
      tried("DarajaError | Daraja token request failed (400)");
      await alert(page, "Safaricom does not recognise the consumer key or the consumer secret.").waitFor();
      expect("asking again, which cannot help", await panel.getByRole("button", { name: "Ask Safaricom again" }).count(), 0);
    });

    await step("changed, all four are asked for again, the secrets empty; the old refusal is not shown as the new one", async () => {
      await panel.getByRole("button", { name: "Change the paybill or its keys" }).click();
      expect("the paybill, as it is", await panel.getByLabel("Paybill number").inputValue(), "600100");
      for (const label of ["Consumer key", "Consumer secret", "Passkey"])
        expect(label, await panel.getByLabel(label).inputValue(), "");
      await typeAll();
      await panel.getByRole("button", { name: "Connect M-Pesa" }).click();
      await panel.getByText("Waiting for Safaricom to accept the paybill").waitFor();
      expect("another key", new Set(puts.map(one => one.key)).size, 2);
    });

    await step("a paybill refused says what to do, and is asked again; accepted, it says so on both sides", async () => {
      tried("DarajaError | Made up by pnpm flows");
      await alert(page, "delete its old registration on the Daraja portal").waitFor();
      await panel.getByRole("button", { name: "Ask Safaricom again" }).click();
      await panel.getByText("Waiting for Safaricom to accept the paybill").waitFor();
      expect("asked once", asked, 1);
      await page.getByRole("button", { name: "Open Triage" }).click();
      await page.getByRole("region", { name: "Triage", exact: true }).waitFor();
      await page.getByRole("button", { name: "Open M-Pesa" }).click();
      await panel.getByText("Waiting for Safaricom to accept the paybill").waitFor();
      expect("the old refusal, once M-Pesa is opened again", await panel.getByRole("alert").count(), 0);
      tried(null);
      await panel.getByRole("status").filter({ hasText: "M-Pesa is connected. Safaricom accepted paybill 600100" }).waitFor();
      await page.getByText("Paybill 600100 · connected").waitFor();
      const shown = await page.content();
      for (const secret of [...Object.values(SECRETS), TOKEN])
        expect(`${secret}, on the page`, shown.includes(secret), false);
    });

    await step("changed through a lost answer, and accepted before it is tried again: it says connected at once, not the older answer's waiting", async () => {
      await panel.getByRole("button", { name: "Change the paybill or its keys" }).click();
      await typeAll();
      loseNext = true;
      await panel.getByRole("button", { name: "Connect M-Pesa" }).click();
      await alert(page, "No answer: the connection dropped").waitFor();
      tried(null);
      await panel.getByRole("button", { name: "Try again" }).click();
      // Sooner than the paybill is next looked at (5 s), which would put an older answer right by itself.
      await panel.getByRole("status").filter({ hasText: "M-Pesa is connected. Safaricom accepted paybill 600100" }).waitFor({ timeout: 3_000 });
      expect("waiting", await panel.getByText("Waiting for Safaricom to accept the paybill").count(), 0);
    });

    await step("changed with its answer slow to come, and accepted before it does: it says connected, not the older answer's waiting", async () => {
      await panel.getByRole("button", { name: "Change the paybill or its keys" }).click();
      await typeAll();
      let release = () => {};
      holdNext = new Promise<void>(resolve => (release = resolve));
      const before = puts.length;
      await panel.getByRole("button", { name: "Connect M-Pesa" }).click();
      for (let tries = 0; puts.length === before && tries < 100; tries++)
        await new Promise(resolve => setTimeout(resolve, 50));
      tried(null);
      release();
      await panel.getByRole("status").filter({ hasText: "M-Pesa is connected. Safaricom accepted paybill 600100" }).waitFor({ timeout: 3_000 });
      expect("waiting", await panel.getByText("Waiting for Safaricom to accept the paybill").count(), 0);
    });

    await context.close();
    await admin.dispose();
  },
};

const verifyFlow: Flow = {
  name: "verify",
  about: "the page a document's QR code opens, the flow answering in the API's place: offline it says it waits, then checks by itself; an earlier answer is never shown for a check that failed; an unknown code is said to be not found",
  async run(browser, step) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    context.setDefaultTimeout(15_000);
    const page = await context.newPage();
    const cors = { "access-control-allow-origin": APP_URL, "access-control-allow-credentials": "true" };
    let answers: "genuine" | "nothing" | "unknown" = "nothing";
    let checks = 0;
    await page.route(url => url.origin === new URL(API_URL).origin && url.pathname.startsWith("/verify/"), async (route) => {
      checks++;
      if (answers === "nothing")
        return route.abort("connectionreset");
      if (answers === "unknown")
        return route.fulfill({ status: 404, headers: cors, json: { message: "Not found" } });
      return route.fulfill({ status: 200, headers: cors, json: { status: "valid", title: "Receipt", number: "FLOWS-1", issuedAt: "2026-12-01T09:00:00.000Z", issuer: { name: "Sample Hospital", kmhfrCode: "DEV-00001" } } });
    });
    const genuine = page.getByText("Genuine", { exact: true });
    const offline = page.getByText("No connection, so this document has not been checked yet.");
    /** Opens another code's page without loading the app again, so what it read before is still in memory. */
    const go = (code: string) => page.evaluate(path => (window as unknown as { next: { router: { push: (path: string) => void } } }).next.router.push(path), `/verify/${code}`);

    await step("the connection gone, it says the document is not checked yet, and checks it by itself once back", async () => {
      await page.clock.install();
      await page.goto(`${APP_URL}/verify/FLOWS-AAAA`);
      await page.waitForFunction(() => "next" in window);
      for (let tries = 0; checks === 0 && tries < 100; tries++)
        await new Promise(resolve => setTimeout(resolve, 100));
      await context.setOffline(true);
      await page.clock.runFor(2_000);
      await offline.waitFor();
      expect("said to be our fault", await page.getByRole("alert").filter({ hasText: "This document has not been checked." }).count(), 0);
      answers = "genuine";
      await context.setOffline(false);
      await page.clock.runFor(2_000);
      await genuine.waitFor();
      expect("said to be offline", await offline.count(), 0);
    });

    await step("a code nobody issued is said to be not found", async () => {
      answers = "unknown";
      await go("FLOWS-BBBB");
      await page.clock.runFor(1_000);
      await alert(page, "Not found").waitFor();
    });

    await step("opened again and the check failing, it says so and offers to try again, never the earlier answer", async () => {
      answers = "nothing";
      await page.clock.runFor(16_000);
      await go("FLOWS-AAAA");
      await page.getByRole("heading", { name: "Document check" }).waitFor();
      for (let tries = 0; tries < 6; tries++) {
        await page.clock.runFor(1_000);
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      await page.getByRole("alert").filter({ hasText: "This document has not been checked." }).waitFor();
      expect("the earlier answer", await genuine.count(), 0);
      answers = "genuine";
      await page.getByRole("button", { name: "Try again" }).click();
      await page.clock.runFor(1_000);
      await genuine.waitFor();
    });

    await step("opened again within seconds, it is checked again, not said to be genuine from before", async () => {
      answers = "unknown";
      await go("FLOWS-BBBB");
      await page.clock.runFor(1_000);
      await alert(page, "Not found").waitFor();
      const before = checks;
      await go("FLOWS-AAAA");
      await page.clock.runFor(1_000);
      for (let tries = 0; checks === before && tries < 50; tries++)
        await new Promise(resolve => setTimeout(resolve, 100));
      expect("checked again", checks > before, true);
      await alert(page, "Not found").waitFor();
      expect("the earlier answer", await genuine.count(), 0);
    });

    await context.close();
  },
};

const FLOWS = [signInFlow, pickerFlow, invitationFlow, twoStepFlow, resetFlow, changePasswordFlow, frontDeskFlow, registerFlow, detailsFlow, appointmentsFlow, triageFlow, consultationFlow, labFlow, rejectFlow, correctionFlow, resultsFlow, reviewFlow, cancelFlow, glassFlow, pharmacyFlow, cashierFlow, approvalsFlow, moneyFlow, bankPaymentsFlow, storesFlow, countsFlow, writeOffsFlow, controlledFlow, loadSheetsFlow, staffFlow, setupFlow, mpesaFlow, labTestsFlow, pricesFlow, reportsFlow, samePersonFlow, leftFlow, leftShiftFlow, hospitalsFlow, verifyFlow];

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

const asked = process.argv.slice(2);
const unknown = asked.filter(name => !FLOWS.some(flow => flow.name === name));
if (unknown.length > 0) {
  console.error(`No flow called ${unknown.join(", ")}. The flows: ${FLOWS.map(flow => flow.name).join(", ")}.`);
  process.exit(2);
}
const chosen = asked.length > 0 ? FLOWS.filter(flow => asked.includes(flow.name)) : FLOWS;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/usr/bin/chromium" });
const failed: string[] = [];

for (const flow of chosen) {
  console.log(`\n${flow.name}: ${flow.about}`);
  let stopped = false;
  const step: Step = async (label, check, options) => {
    if (stopped && !options?.always)
      return;
    const started = Date.now();
    rateLimited = undefined;
    try {
      await check();
      console.log(`  ✓ ${label} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
    }
    catch (error) {
      stopped = true;
      const reason = rateLimited !== undefined ? limitMessage(rateLimited) : error instanceof Error ? error.message.split("\n")[0] : String(error);
      console.log(`  ✗ ${label}\n      ${reason}`);
      failed.push(`${flow.name}: ${label}`);
    }
  };
  try {
    await flow.run(browser, step);
  }
  catch (error) {
    failed.push(`${flow.name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

await browser.close();
console.log(failed.length === 0 ? `\nAll ${chosen.length} flows passed.` : `\n${failed.length} failed:\n${failed.map(line => `  ${line}`).join("\n")}`);
process.exit(failed.length === 0 ? 0 : 1);
