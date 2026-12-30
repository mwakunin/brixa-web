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
| F3 The outpatient screens | Sign-in and the facility picker; then front desk, triage, consultation, lab, pharmacy, cashier; then stores and administration | Begun: sign-in, the facility picker and accepting an invitation (#4), resetting a password (#5), two-step sign-in (#10), and changing one's own password, at `/change-password` from the name in the header. The front desk is built, in #17: finding a patient and starting the visit, registering, today's bookings and the waiting counts, and tests from an outside doctor's request. The cashier is built, in #18: money due and each visit's bill, taking payment (M-Pesa paybill or prompt, cash, card or bank, part payments, the receipt), asking for a waiver, the cashier's shift from its float to its count, and money owed shown at the front desk. The in-charge's waivers, the waivers waiting on the bill, and credit used at the cashier are in #19. Triage is built, in #20: the queue with the nurse's own patients and Call in, and the triage form, saved and sent on in one press. Consultation is built, in #22: the clinic chosen once, its queue, the patient from one read, the note saved as a draft as it is typed, diagnoses and tests found by name, the prescription, and one button that orders, prescribes, signs and sends the patient on. Procedures are in #23: found with the tests, and recorded as done by the clinician; the nurse's part comes after go-live. The lab is built, in #24: collecting with the lab number large, results typed beside the usual range for the patient, released alone with a reason or saved for a second person, who was told of a critical value, verifying another's results, and the result slip. Back with results (board 7) is built, in #27: the results first, marked read by the main button, earlier visits on a link, and a patient seen early sent to wait for the rest. The pharmacy is built, in #28: a prescription from one read, each medicine given from a product chosen, the price before anything is prepared, part of it or none, handing over with a word when it is not paid, and cancelling what nobody collected. The lab's and the doctor's follow-ups from the second walkthrough are in #31: rejecting a specimen and taking it again, the results to review, cancelling a test or a prescription, and opening a private record. Correcting a result is in #32: a finished result found by its lab number or the patient's, any day, and corrected one test at a time, with why. The front desk puts things right in #33: sending a patient whose visit is open in no queue to triage or a clinic (#47), correcting a patient's details, marking a record registered twice, where a patient lives and a number given on paper, a patient who left or is here by mistake, the visits still open at closing, and Patient has gone at triage and the clinic. Its second part is in #34: an ID number on file corrected, appointments booked, moved and cancelled, and the doctor's Review in, booked by the one button. Money is in #35: Approvals, one list of every request by type, where finance and the in-charge decide what others asked, with a reason for a rejection; finding a payment by its receipt, M-Pesa code or the patient's number, or a name with the day; the cashier asking for one to be reversed or for money back, and seeing their own requests; the Money desk reversing a payment, taking one off a bill, giving money back, and asking for a credit note on a charge; and a refund approved, paid out by the cashier, its slip printed at once. Its follow-up is in #36: an M-Pesa or bank payout started before the money is sent, recorded or released only by whoever started it, and shown to everyone as being paid out; finance or the in-charge releasing one with a reason; a charge not billed yet cancelled on the Money desk; and a paid refund's slip printed again from the payment. A payment's receipt prints again from there too, at the cashier and on the Money desk, until the payment is reversed. The pharmacy and the stores are being built together: a witness when a controlled drug is handed over, the Stock desk (what needs attention, an item's batches and its reorder level) and the Deliveries desk (received with who checked it, and a line typed wrong reversed) and the Counts desk (blind, the whole pharmacy or some items, each box kept as it is left, a witness when a controlled drug is counted), and the Write-offs desk (what has expired listed by itself, anything damaged, lost, found or counted wrong asked for by batch, a witness when a controlled drug is taken off, withdrawn while it waits, and the disposal form printed once approved), and stock and new prices decided in Approvals, each batch or price shown before it is approved; and the Controlled drugs desk (each medicine's register for the days asked for, printed as the paper register is laid out, a count of the cupboard started from it, and a medicine added to the controlled list for good); and the sheets the administrator loads before go-live, at `/load`, opened from Stock and Staff (the item list with its prices, which wait in Approvals from the day chosen, then the opening stock, once, and the patient list from the paper register, once: each checked row by row, and loaded whole or not at all). The administration desk has begun with Staff (board 21): everyone here, found by name or email, whose licence needs the administrator, a member's roles, licence and private records saved by one press, ending someone's access, invitations sent, withdrawn and sent again, and stand-ins for the administrator or the finance manager. Prices (board 22) is built for finance and the administrator: the price list found by name or code, new prices asked for from a day, with why, waiting in Approvals, withdrawn or asked again, a procedure or service not on the list added, and what bills print for an item. So is the list of records registered twice, at `/same-person` from Staff, where the administrator undoes a mark made in error. In #40, finance or the administrator counts and closes, on the Money desk, a shift left open by a cashier who has left, and Prices says an item's next approved price from the price list itself. Reports (board 23) begins with the day-one report, the takings, for finance, the administrator and the auditor, whose one desk it is: read in one snapshot, with the paybill's money to check kept apart (brixa-api #66), printed, and saved as a file. Setup, the administrator's, is in #42: it sets up what hospital onboarding leaves out (gap 57): the hospital's phone and address, its triage point and clinics, with a clinic's fee, private mark and emergency area, and the pharmacy store, each stopped and used again; a consultation fee is added on Prices. Before the timed test, #43 puts the patient desks on an upright tablet (board 4b: the list fills the screen while nothing is open, then waits behind a button, opening over the panel), keeps the lab's, the pharmacy's and results to review's work while another desk is open, and says on Setup when more than one triage point is in use. Hospitals, at `/hospitals`, is Brixa support's (`user.role` of `superadmin`, who work at no hospital and are taken there from sign-in): the hospitals on Brixa, adding one with its patient numbers and its first administrator's invitation, sending that invitation again, to a corrected email if need be, until somebody joins, correcting a hospital's name, KMHFR code, level and county, and resetting the two-step sign-in of someone who has lost their phone and their backup codes, with how support checked who they are. Setup also connects the hospital's M-Pesa paybill, and says whether Safaricom has accepted it; and it takes the hospital's logo, shown beside its name on every desk, and its letterhead, printed across the top of what the API prints. Lab tests, at `/lab-tests`, is the lab supervisor's and the administrator's: each lab item on the price list set up as a test doctors can order, with what is taken, its private mark, and the results it gives, a number's usual ranges by sex and age and its critical limits among them; each changed, stopped and used again. The Money desk also has bank payments, each marked found or not found on the bank's statement, a bank code allowed once more when one transfer paid for two, and the phone prompts Brixa could not record as they came, recorded there. The rest of the screens are sketched in one batch, and the staff walked them through on 2026-12-03 and 04: see the second part of `docs/staff-walkthrough.md`. Each desk waits for the API gaps it needs (`docs/outpatient-journey.md`) |
| P6 | Reports, offline support, the timed simplicity test | Later |

**Design before build.** No role's screen is built before its sketch has been walked through with the pilot's staff. Sign-in and the facility picker are the exception: they are plumbing, and they prove the session, the facility header and the typed client end to end. Five more were built from the Rules board without a sketch, by the owner's decision: the patient sheet on `/load` (2026-12-07), the records registered twice at `/same-person` (2026-12-22), Setup (2026-12-23), Hospitals and Lab tests (both 2026-12-28). So were M-Pesa on Setup and, on Hospitals, correcting a hospital's details and the two-step reset (2026-12-28), changing one's own password (2026-12-28), and the Money desk's bank payments and phone prompts (2026-12-29). The rest of `/load` (board 20b) was drawn for the pharmacist and built for the administrator, as the API asks.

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
| Styling | Tailwind 4, shadcn/ui (`radix-nova`, neutral), with each component's variants set once from the mockup's Rules board (44 px targets, its five type sizes). System fonts: nothing to download on a slow connection. The logo is `src/components/brand.tsx`, from `public/logo.svg` and `public/logo-tagline.svg`; the icon is `icon.svg`, the same file in `src/app/` and `public/` |
| Tests | Vitest, on plain functions (`src/**/*.test.ts`) |
| PWA | A manifest now. The service worker and offline support come with P6 |

Devices: **desktop and tablet**, not phones, except Approvals, which the owner may use on a phone (2026-12-07), and the page a printed document's QR code opens (`/verify/<code>`), which anyone holding the paper reads on theirs, without signing in. The pilot's desk screens are 1920 × 1080; the mockup draws 1366 × 768 as the smallest. Language: **English**, with every string in `src/strings/en.ts`.

---

## 3. Talking to the API

- The **browser calls the API directly**, with the session cookie. The API answers credentialed CORS for this app's origin only (its `APP_URL`), and Better Auth trusts that origin alone. Nothing is proxied through Next. Online, the app and the API must therefore be on **one site** (`app.<domain>`, `api.<domain>`), or sign-in fails without a message. See `docs/deployment.md`.
- `NEXT_PUBLIC_API_URL` says where the API is (`http://localhost:9999` in development).
- **`src/lib/api/client.ts` is the one way to call it.** `api.GET("/patients/{id}", { params: { path: { id } } })` is typed from `schema.d.ts`, which `pnpm codegen` generates from the API's `/doc`. Never edit `schema.d.ts` by hand, and never restate a response shape: read it off `paths`.
- **Every tenant request names its facility** in `X-Facility-Id`. The client adds it from `src/lib/facility.ts`; a write under a key names the facility its action was made at, so a resend or a later step never goes to another facility the tab has moved to meanwhile. `GET /me/facilities` lists where the person works and their roles there; one membership goes straight in, several show the picker. When the list read again moves the tab to another facility (the one it showed closed to them), the desk starts afresh there, with nothing it read at the other.
- **Every write a screen may repeat carries an `Idempotency-Key`**, so a dropped connection never registers a patient or takes a payment twice. The API answers a repeated key with its first answer and does not do the write again; a refused write keeps nothing. This comes with brixa-api #39: until that is merged, the API ignores the header, and no write is repeat-safe.
  - **One key belongs to one action.** The screen makes it at the first press of the button, and sends the same key with every resend of that action, whether automatic or a second press by the member of staff, until an answer arrives.
  - **While no answer has come** (a dropped connection, a timeout), what was sent stays as sent: the form's fields are held, and the only way on is Try again, with the same key. An edited form under the same key is refused as another request, and a new key could repeat a write that did go through.
  - **Adding a hospital is the one exception**: the API keeps no key for the superadmin routes. The KMHFR code, which no two hospitals share, stops it being done twice, and a resend first looks in the list for the hospital its first press added, whose code may have been corrected since (`src/lib/hospitals.ts`). Correcting a hospital's details needs none, since sent again it asks for the same values, nor does resetting someone's two-step sign-in: sent again, it at most has them set up their app once more. Sending the first administrator's invitation again needs none either: each one withdraws the one before, so the newest link works.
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

`docs/onboarding.md` walks a hospital's administrator through starting on Brixa, in the words the screens use. A change to Hospitals, Setup, Staff, `/load`, Prices, Approvals or Lab tests changes it too. Its three example sheets must pass the API's checks.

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
1. Look at each route's `pilot-desk` screenshot. Look at the other sizes once for a new screen, then again only when a change moves its layout or the owner asks: every image read stays in the conversation and is paid for on each later turn. The axe scan covers every size either way. Approvals and `/verify/<code>`, which are used on a phone, are also looked at 390 × 844 wide, a size the script adds for their routes.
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

- **What it does:** each flow walks one journey in a real browser against the API, step by step. Today the flows are `sign-in`, `picker`, `invitation` (which sets up two-step sign-in), `two-step` (backup codes), `reset`, `change-password`, `front-desk`, `register`, `details`, `appointments`, `triage`, `consultation`, `lab`, `reject`, `correction`, `results`, `results-to-review`, `cancel`, `break-glass`, `pharmacy`, `cashier`, `approvals`, `money`, `bank-payments`, `stores`, `counts`, `write-offs`, `controlled-drugs`, `load-sheets`, `staff`, `setup`, `mpesa`, `lab-tests`, `prices`, `reports`, `same-person`, `left`, `left-shift`, `hospitals` and `verify`. The `mpesa` and `verify` flows, and `bank-payments` for its phone prompts, answer in the API's place, so they check the screens, not the API (`docs/flows.md`). Each step's name says what must hold, for example "a second tab choosing another facility does not move the first tab's requests". A failure names the flow and the step, says what was there, and exits 1.
- **Emails:** in development, the API keeps every email it would have sent in its `.dev-mail/` folder. Flows read invitation and reset links from there (`DEV_MAIL_DIR`, else `../api/.dev-mail`).
- **Data:** flows sign in as seeded staff without changing them, and leave made-up people and patients (`… Flows…`) behind until a re-seed. What each flow makes, changes and cleans up is in `docs/flows.md`: read it before writing or changing a flow, and change it with the flow.
- **Codes:** every sign-in asks for a code after the password. Seeded staff share one development authenticator, whose code `scripts/dev-code.mts` works out from the secret in brixa-api's `src/dev/two-factor.ts` (the two must match). To sign in by hand, `pnpm dev:code` in brixa-api prints it. A made-up person's code comes from the setup key their setup page showed.
- **Rate limits:** the development API counts the browser as one address.
  - It allows 10 sign-in and password requests a minute, which a full run exceeds. So a run keeps count, across runs too, and waits for room, printing "waiting N s". Codes have their own, looser limit, and are not counted.
  - It allows 10 sign-ins per account every 15 minutes, which a run does not count. A full run signs in as the front desk clerk about nine times, so screenshots taken as `frontdesk` just before it can use up the rest: the flow then stops and says how long to wait.
  - A run uses half of the 15-minute allowance of invitation answers, so two runs fit in 15 minutes.
  - A flow that still meets a limit stops and says how long to wait. That happens, for example, after signing in by hand in a browser.
- **When:** run it after any change to a flow's screens, and before calling a desk done. Each desk adds its own flow as it is built.
