@AGENTS.md

# CLAUDE.md

Project context for AI assistants working in this repository. Read this before writing code.

`brixa-web` is the staff web app for **Brixa HMIS**, a hospital management system for Kenyan Level 4 hospitals. Call the product Brixa HMIS on every screen and document; the repositories keep their names. The API lives in the sibling repository `../api` (`brixa-api`), and **every domain rule lives there**: its `CLAUDE.md`, `SPEC.md`, `SCHEMA.md` and `ROADMAP.md` are the source of truth. This app holds no business rules. The API decides and refuses; a screen shows the work and explains a refusal.

---

## 1. Where the work stands

Decided 2026-11-17 (`../api/ROADMAP.md` §1): the frontend is the next piece of work, and the pilot goes live as an **outpatient** hospital. Inpatient screens wait for the API's P5.

| Step | Work | State |
|---|---|---|
| F1 Foundation | This repository, its stack and CI, the typed API client | Done |
| F2 The journey, sketched | A clickable mockup of one outpatient visit, walked through with the pilot's staff | Done: walked through with the pilot's staff on 2026-11-20. Every screen survives, with changes. See `docs/outpatient-journey.md` and `docs/staff-walkthrough.md` |
| F3 The outpatient screens | Sign-in and the facility picker; then front desk, triage, consultation, lab, pharmacy, cashier; then stores and administration | Begun: sign-in, the facility picker and accepting an invitation (#4), resetting a password (#5), two-step sign-in (#10). The front desk is built, in #17: finding a patient and starting the visit, registering, today's bookings and the waiting counts, and tests from an outside doctor's request. The cashier is built, in #18: money due and each visit's bill, taking payment (M-Pesa paybill or prompt, cash, card or bank, part payments, the receipt), asking for a waiver, the cashier's shift from its float to its count, and money owed shown at the front desk. The in-charge's waivers, the waivers waiting on the bill, and credit used at the cashier are in #19. Triage is built, in #20: the queue with the nurse's own patients and Call in, and the triage form, saved and sent on in one press. Consultation is built, in #22: the clinic chosen once, its queue, the patient from one read, the note saved as a draft as it is typed, diagnoses and tests found by name, the prescription, and one button that orders, prescribes, signs and sends the patient on. Procedures are in #23: found with the tests, and recorded as done by the clinician; the nurse's part comes after go-live. The lab is built, in #24: collecting with the lab number large, results typed beside the usual range for the patient, released alone with a reason or saved for a second person, who was told of a critical value, verifying another's results, and the result slip. Back with results (board 7) is built, in #27: the results first, marked read by the main button, earlier visits on a link, and a patient seen early sent to wait for the rest. The pharmacy is built, in #28: a prescription from one read, each medicine given from a product chosen, the price before anything is prepared, part of it or none, handing over with a word when it is not paid, and cancelling what nobody collected. The lab's and the doctor's follow-ups from the second walkthrough are in #31: rejecting a specimen and taking it again, the results to review, cancelling a test or a prescription, and opening a private record. Correcting a result is in #32: a finished result found by its lab number or the patient's, any day, and corrected one test at a time, with why. The front desk puts things right in #33: correcting a patient's details, marking a record registered twice, where a patient lives and a number given on paper, a patient who left or is here by mistake, the visits still open at closing, and Patient has gone at triage and the clinic. Its second part is in #34: an ID number on file corrected, appointments booked, moved and cancelled, and the doctor's Review in, booked by the one button. The rest of the screens are sketched in one batch, and the staff walked them through on 2026-12-03 and 04: see the second part of `docs/staff-walkthrough.md`. Each desk waits for the API gaps it needs (`docs/outpatient-journey.md`) |
| P6 | Reports, offline support, the timed simplicity test | Later |

**Design before build.** No role's screen is built before its sketch has been walked through with the pilot's staff. Sign-in and the facility picker are the exception: they are plumbing, and they prove the session, the facility header and the typed client end to end.

**The mockup** of the outpatient journey: https://claude.ai/artifact/DK7SUAtHVCMssmwXDLSwxg (the owner's claude.ai account; read it with the Artifact tool, never a web fetch). It is the reference for every outpatient screen, and its board **0, The rules every desk follows** gives the colours, sizes and wording every desk is built from. Where it and the decisions in `docs/outpatient-journey.md` (the walkthrough's and the design review's) differ, the decisions win.

`docs/outpatient-journey.md` maps every sketched screen to the API calls behind it and lists what the sketch asks of the API that it cannot give yet. Settle those in `brixa-api` before building the screen that needs them.

---

## 2. Stack

| Layer | Choice |
|---|---|
| Framework | Next.js 16 (App Router), React 19. **Read `node_modules/next/dist/docs/` before using a Next API**: this version differs from what you remember |
| Server state | TanStack Query, in memory only (section 4) |
| API client | `openapi-fetch`, typed from `src/lib/api/schema.d.ts` |
| Auth | Better Auth's React client, with its two-factor plugin. Invite-only: sign-in and accepting an invitation, no sign-up. Every sign-in asks for a code from an authenticator app after the password |
| Styling | Tailwind 4, shadcn/ui (`radix-nova`, neutral), with each component's variants set once from the mockup's Rules board (44 px targets, its five type sizes). System fonts: nothing to download on a slow connection |
| Tests | Vitest, on plain functions (`src/**/*.test.ts`) |
| PWA | A manifest now. The service worker and offline support come with P6 |

Devices: **desktop and tablet**, not phones, except Approvals, which the owner may use on a phone (2026-12-07). The pilot's desk screens are 1920 × 1080; the mockup draws 1366 × 768 as the smallest. Language: **English**, with every string in `src/strings/en.ts`.

---

## 3. Talking to the API

- The **browser calls the API directly**, with the session cookie. The API answers credentialed CORS for this app's origin only (its `APP_URL`), and Better Auth trusts that origin alone. Nothing is proxied through Next. Online, the app and the API must therefore be on **one site** (`app.<domain>`, `api.<domain>`), or sign-in fails without a message. See `docs/deployment.md`.
- `NEXT_PUBLIC_API_URL` says where the API is (`http://localhost:9999` in development).
- **`src/lib/api/client.ts` is the one way to call it.** `api.GET("/patients/{id}", { params: { path: { id } } })` is typed from `schema.d.ts`, which `pnpm codegen` generates from the API's `/doc`. Never edit `schema.d.ts` by hand, and never restate a response shape: read it off `paths`.
- **Every tenant request names its facility** in `X-Facility-Id`. The client adds it from `src/lib/facility.ts`; a write under a key names the facility its action was made at, so a resend or a later step never goes to another facility the tab has moved to meanwhile. `GET /me/facilities` lists where the person works and their roles there; one membership goes straight in, several show the picker. When the list read again moves the tab to another facility (the one it showed closed to them), the desk starts afresh there, with nothing it read at the other.
- **Every write a screen may repeat carries an `Idempotency-Key`**, so a dropped connection never registers a patient or takes a payment twice. The API answers a repeated key with its first answer and does not do the write again; a refused write keeps nothing. This comes with brixa-api #39: until that is merged, the API ignores the header, and no write is repeat-safe.
  - **One key belongs to one action.** The screen makes it at the first press of the button, and sends the same key with every resend of that action, whether automatic or a second press by the member of staff, until an answer arrives.
  - **While no answer has come** (a dropped connection, a timeout), what was sent stays as sent: the form's fields are held, and the only way on is Try again, with the same key. An edited form under the same key is refused as another request, and a new key could repeat a write that did go through.
  - **Once an answer arrives**, done or refused, the action is over. The next press makes a new key, for example after correcting what was refused.
- **Roles come from the membership**, per facility. A role decides which desk a person lands on. The API still checks every call; hiding a button is a convenience, not a control.
- **What the API answers** (`src/lib/api/refusal.ts` turns a failure into one of these):

| Outcome | Status | Body |
|---|---|---|
| Success | 200 / 201 | The resource, or a named list: `{ encounters: [...] }` |
| Refusal | 409 usually, 403 for a role | `{ message, code }`, plus any fields that refusal carries |
| Not found, or not yours | 404 | `{ message }` |
| A field is not valid | 422 | `{ success: false, error: { issues } }` |
| Our failure | 500 | `{ message, requestId }` |

- Money is integer cents in a field ending `Cents`. Dates are `YYYY-MM-DD`; instants are ISO strings.
- **A moment a record keeps** (when a doctor was told of a critical value) goes by the API's time, which every answer's `Date` says: `apiTime` in `src/lib/api/clock.ts`. A desk computer's clock may be wrong, and nothing would notice.

---

## 4. Conventions

These carry the API's rules to the screen. Do not deviate without discussion.

1. **One screen per job.** Each role lands on its own work queue: who is waiting on the left, the patient in front of you on the right, one primary button that sends them on. Nothing else appears unless asked for (`../api/SPEC.md` §7.9).
2. **The common case is the shortest path.** A returning patient is found and sent to triage in seconds.
3. **Never ask for what the API derives.** Charges, prices, document numbers, quantities, totals and balances come back from the API. The screens never add money up; they print what they are given (`src/lib/money.ts`).
4. **Plain language.** Diagnoses and medicines are searched by name. Codes are shown only to the roles that need them. A refusal's `message` is written for the member of staff and is shown as it is; nothing else from an error is ever shown.
5. **Every word is in `src/strings/en.ts`.** No text inline in a component.
6. **No patient data outside memory.** Nothing the API returned goes into `localStorage`, `sessionStorage`, IndexedDB, a cookie, a URL, a log line, an analytics event or an error report. URLs carry ids only. The query cache is in memory and is never persisted. P6 decides what offline support may hold, and how.
7. **Opening a record is an audited act.** The API records who viewed a patient, a queue or a document. So never prefetch a patient's record, on hover or in the background: fetch what the person asked to see, when they ask.
8. **Sensitive records** (HIV, mental health, GBV) come back as placeholders to those outside the category. Show the placeholder as it is; opening one is break-glass, which asks for a reason.
9. **Business dates are Nairobi's.** "Today" is never the device's zone. Use one module for it, tested, as the API does.
10. **Touch targets are at least 44 px**, text meets 4.5:1, and every control is a real `<button>`, `<a>` or labelled `<input>`. A status is never told by colour alone.
11. **Slow connections are normal.** Show what is already known while a request runs, say plainly when one failed, and never lose what someone typed.
12. **Synthetic data only** in development, in tests and in mockups. Never a real patient, and never the pilot hospital's name.

---

## 5. Commands

```sh
pnpm dev          # http://localhost:3000; the API must be running on 9999
pnpm lint
pnpm typecheck    # route types, then tsc
pnpm test
pnpm build
pnpm codegen      # regenerate src/lib/api/schema.d.ts from the API's /doc
pnpm screens --as doctor /path   # screenshots and an accessibility scan (section 7)
pnpm flows [name…]               # each flow walked in a browser against the running API (section 7)
```

After an API change that touches a route, run `pnpm codegen` and fix what stops compiling.

---

## 6. Working here

The workflow matches `brixa-api`'s: work is grouped into pull requests, each slice's open questions get a recommendation before code, CI is green before the next slice, and the user decides merges.

---

## 7. Seeing a screen

A screen is checked by looking at it, not only by its tests. With the API seeded (`pnpm db:seed` in `brixa-api`, a made-up hospital) and both servers running:

```sh
pnpm screens --as <desk> /route [/another]
```

- **What it does:** it signs in as `<desk>@sample-hospital.test` (`frontdesk`, `triage`, `doctor`, `lab`, `labsupervisor`, `pharmacy`, `pharmtech`, `stores`, `cashier`, `finance`, `admin`), with the code described under "Codes" below, chooses that person's facility, and opens each route at the pilot's desk size (1920×1080), desktop (1366×768) and tablet (1024×768, 768×1024) sizes.
- **What it writes:** full-page screenshots in `screenshots/` (ignored by git), each named for its route's place in the command, the route and the size, and an axe scan in `screenshots/report.json`. It exits 1 when a page answers with an HTTP error (a mistyped route) or has a serious or critical accessibility violation.
- **The browser:** it uses the machine's Chromium (`CHROMIUM_PATH`, else `/usr/bin/chromium`), so nothing is downloaded.

**Before a screen is called done:**
1. Look at each route's `pilot-desk` screenshot. Look at the other sizes once for a new screen, then again only when a change moves its layout or the owner asks: every image read stays in the conversation and is paid for on each later turn. The axe scan covers every size either way. Approvals, which the owner may use on a phone, is also looked at 390 × 844 wide: the script gains that size with the Approvals screen.
2. Compare it with the mockup's screen for that desk, and with what `docs/outpatient-journey.md` decided for it.
3. Fix what differs or reads badly.
4. Show the owner the screenshots beside the mockup.

Screenshots cannot show how a screen feels in use, or on a slow connection: that is the owner's review and the staff walkthrough.

### Walking a flow

`pnpm screens` shows how a screen looks; `pnpm flows` checks how it behaves. With the same two servers running:

```sh
pnpm flows                  # every flow
pnpm flows sign-in picker   # some, by name
```

- **What it does:** each flow walks one journey in a real browser against the API, step by step. Today the flows are `sign-in`, `picker`, `invitation` (which sets up two-step sign-in), `two-step` (backup codes), `reset`, `front-desk`, `register`, `details`, `appointments`, `triage`, `consultation`, `lab`, `reject`, `correction`, `results`, `results-to-review`, `cancel`, `break-glass`, `pharmacy`, `cashier`, `waivers` and `left`. Each step's name says what must hold, for example "a second tab choosing another facility does not move the first tab's requests". A failure names the flow and the step, says what was there, and exits 1.
- **Emails:** in development, the API keeps every email it would have sent in its `.dev-mail/` folder. Flows read invitation and reset links from there (`DEV_MAIL_DIR`, else `../api/.dev-mail`).
- **Data:** flows sign in as seeded staff without changing them. They invite made-up people (`flows-…@sample-hospital.test`), who set up two-step sign-in, whose passwords the `reset` flow changes, and whom a re-seed clears. The `picker` flow registers `Bahati FlowsP…` at Westside and corrects the record's phone; it stays until a re-seed. The `front-desk` and `register` flows register made-up patients (`Amani Flows…`, `Zawadi Flows…`, `Amani Wema Flows…`, `Baraka FlowsR…`, `Unknown Male`, and `Juma FlowsR…` and an `Unknown Female` with PO numbers from the paper series), book two of them for today, mark `Amani Wema` as the same person as `Amani`, which stays until a re-seed, and cancel the tests, visits and bookings they open for them. The `details` flow registers `Asha FlowsC…` and `Asha Mwende FlowsC…`, and opens a visit for the second, which it closes at the end; it corrects the first's middle names, phone, date of birth, where she lives and her next of kin, adds three more (`Grace FlowsC…`, `Peter FlowsC…` and `Mosi FlowsC…`), marks the two records as one person three times and undoes it each time, and adds the second's passport number to the first. It corrects the first's national ID number, then the second's passport to that number and on to an SHA number, adding a second passport, which it corrects to an SHA number too, with why there is no ID. The records stay until a re-seed. The `appointments` flow registers `Baraka FlowsA…`, with a phone, and `Imani FlowsA…`, with none, and opens a visit for the first, during which the seeded doctor books a review; the clerk answers about texts and corrects Baraka's phone, books, moves the review, cancels a booking and books Imani for today at the Dental clinic. At the end every booking still booked is cancelled and Baraka's visit too; the records, and the cancelled bookings, stay until a re-seed. The `cashier` flow sends `Neema Flows…` to the lab and takes the money for the tests. Only finance reverses a payment, so that visit and its payments stay until a re-seed. The flow withdraws the waiver it asks for, and closes the seeded cashier's shift and opens a new one. The `triage` flow triages `Jabali Flows…` and sends the patient to a clinic; finance cancels the clinic's fee, and the visit is taken out of the queue and closed. It also calls in `Tumaini Flows…`, whose triage it ends with no clinic, and closes that visit. The `consultation` flow sends `Halima Flows…` and `Kito Flows…` through triage to General OPD, where the doctor orders a test for the first, whom a mark as having left is refused once the note is saved, and records a wound dressing as done, prescribes and books a review for the second, whom the front desk books a week ahead first; it then cancels the test, the prescription and the second's two bookings, finance cancels the fees and the dressing's charge, and the visits are closed. It also chooses General OPD as the seeded doctor's clinic in that browser. The `lab` flow sends `Wanjiru Flows…`, `Jelani Flows…`, `Zuberi Flows…`, `Nuru Flows…` and `Sefu Flows…` through triage and the doctor to the lab; the lab cancels one of their tests, collects their blood and releases or saves their results, and the seeded lab supervisor verifies them. Results cannot be taken back, so they stay until a re-seed; finance cancels the fees and the tests' charges, the patients back at the clinic are taken out of its queue, and the visits are closed; the doctor marks the results read, so none stays on the list of results to review. The `reject` flow registers `Pendo Flows…` and `Tatu Flows…`, whose tests the front desk enters as asked for by the patients themselves. The lab collects their blood, rejects it and takes it again; what is left is given a result, which the seeded lab supervisor verifies, and the results stay until a re-seed. Finance cancels the tests' charges, and the visits are closed. The `correction` flow sends `Wema Flows…` through triage to the doctor, who orders a blood count and a malaria test, and has the front desk enter a malaria test `Imara Flows…` asked for herself; the lab releases Wema's two results and saves Imara's, then corrects Wema's count twice and Imara's result once. The seeded lab supervisor verifies them, and they stay until a re-seed; the doctor marks them read, finance cancels the fees and the tests' charges, and the visits are closed. The `results` flow sends `Makena Flows…`, `Otieno Flows…`, `Wafula Flows…`, `Achieng Flows…` and `Naliaka Flows…` to the lab and back to the doctor, the first with an earlier visit seen and closed; it corrects one result, prescribes for two of them, records a diagnosis for one, and leaves nothing but that and the results, as the `lab` flow does. The `results-to-review` flow sends `Akinyi Flows…`, `Mwangi Flows…` and `Chebet Flows…` through triage to the doctor, who orders a test for each and sends them home; the lab releases the results, and the first two visits are closed. The doctor marks the results read, the seeded lab supervisor verifies them, and they stay until a re-seed; finance cancels the fees and the tests' charges, and the last visit is closed. The `cancel` flow sends `Subira Flows…` through triage to the doctor with a blood count the lab takes, a malaria test and two prescriptions, and `Chiku Flows…` to the doctor beside her; the doctor cancels the test and the prescriptions, the lab results the blood count, which the seeded lab supervisor verifies, and the result stays until a re-seed; finance cancels the charges and the fees, and the visits are closed. The `break-glass` flow sends `Faraji Flows…` through triage to the doctor, after the seeded administrator locks the record as a known person's; the doctor opens it with a reason, the administrator reviews the opening and unlocks the record, finance cancels the fee, and the visit is closed. The `pharmacy` flow sends `Rehema Flows…`, `Salim Flows…`, `Tabitha Flows…`, `Njoki Flows…` and `Zuhura Flows…` to the pharmacy with prescriptions; the seeded pharmacist prepares, hands over and cancels, and takes back what was handed over, so the shelf is as it was. The doctor cancels the prescriptions nothing of is finished; the pharmacist marks what is left of the others not supplied. Finance cancels the fees, and the visits are closed. It signs in as the seeded technician too. The `waivers` flow bills `Imani Flows…`'s test and asks for two waivers, which the seeded finance manager approves and rejects; it then pays off the visit. The `left` flow registers nine patients of the family `FlowsL…` and starts their visits, triaging `Atieno` to General OPD. The clerk marks `Kamau` as having left, takes `Wairimu` out of the triage queue, cancels `Odhiambo`'s visit as opened by mistake, and at closing marks `Wekesa` as having left; it opens two more visits for `Odhiambo` through the API, cancels the first as opened by mistake and the second through the API, then starts one more, and cancels it as opened by mistake; the seeded nurse marks `Zuri`, and the seeded doctor `Atieno`, whose clinic fee the mark cancels. The visits still open at the end are marked by the nurse, or their triage ended, and closed. The records stay until a re-seed.
- **Codes:** every sign-in asks for a code after the password. Seeded staff share one development authenticator, whose code `scripts/dev-code.mts` works out from the secret in brixa-api's `src/dev/two-factor.ts` (the two must match). To sign in by hand, `pnpm dev:code` in brixa-api prints it. A made-up person's code comes from the setup key their setup page showed.
- **Rate limits:** the development API counts the browser as one address.
  - It allows 10 sign-in and password requests a minute, which a full run exceeds. So a run keeps count, across runs too, and waits for room, printing "waiting N s". Codes have their own, looser limit, and are not counted.
  - It allows 10 sign-ins per account every 15 minutes, which a run does not count. A full run signs in as the front desk clerk about nine times, so screenshots taken as `frontdesk` just before it can use up the rest: the flow then stops and says how long to wait.
  - A run uses half of the 15-minute allowance of invitation answers, so two runs fit in 15 minutes.
  - A flow that still meets a limit stops and says how long to wait. That happens, for example, after signing in by hand in a browser.
- **When:** run it after any change to a flow's screens, and before calling a desk done. Each desk adds its own flow as it is built.
