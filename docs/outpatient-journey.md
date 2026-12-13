# The outpatient journey, sketched

A clickable mockup of one patient's visit, from the front desk to the cashier. It was made on 2026-11-17, walked through with the pilot's staff on 2026-11-20 (`CLAUDE.md` §1, step F2), and given a design review on 2026-11-21. What staff said, desk by desk, is in `docs/staff-walkthrough.md`. This page holds what the walkthrough and the review decided.

**The mockup:** https://claude.ai/artifact/DK7SUAtHVCMssmwXDLSwxg (private to its owner until shared from its Share menu). It was redrawn on 2026-11-20 to show what the walkthrough decided, and again on 2026-11-21 after the design review. Its board **0, The rules every desk follows**, gives the colours, sizes and wording every desk is built from. Where the mockup and this page differ, this page decides.

Every name, number and price in it is made up.

## The one pattern

Every desk has the same screen:

- **left:** who is waiting, with the patient in front of you marked;
- **right:** that patient, and the work this desk does for them;
- **one dark button** that finishes the work and sends the patient on.

A member of staff who has learnt one desk has learnt them all. Tags say what needs attention in words, not colour alone: "Urgent", "Not paid yet", "Low".

**One person, several desks.** At the pilot:
- the front desk is usually also the cashier;
- a triage nurse may also see patients in a clinic;
- whoever the administrator gives front desk rights registers emergencies.

A person lands on their first desk and switches to their others from the header, without signing in again. Their roles come from their membership, which the administrator sets.

## What the walkthrough decided

### Every screen survives

None of the screens is dropped. A waivers list for the in-charge is added. Gap numbers refer to the list further down.

| # | Screen | What changes |
|---|---|---|
| 1, 1b | Sign in, two-step setup | Nothing. Everyone has email they can open at work and a smartphone for the authenticator, so there are no SMS codes. A desktop is shared only with the reliever, and the person leaving signs out |
| 2 | Where are you working | Nothing. Nobody at the pilot works at two facilities, so nobody there sees it |
| 3 | Front desk | Each search result shows the ID number (gap 8). The line "Nothing is paid here" goes. **Emergency** stays: it opens an emergency visit and sends the patient straight to the emergency area's queue. A patient sent by an outside doctor is registered here, and their tests are entered from the request |
| 3b | A new patient | A child's record takes a guardian, with the guardian's ID (gap 9). "Not carrying it today", the unidentified patient and the likely-duplicate warning stay as drawn |
| 4 | Triage | The nurse records today's complaint (gap 10). The fee comes off the clinic buttons (gap 5). The vital signs and the three levels of how soon stay as drawn, with no scoring |
| 5 | Consultation | One read brings the patient (gap 3). The doctor can record an allergy as well as see one. Diagnoses are found by name, with no codes shown. Each test shows its price, and the total goes |
| 6 | Lab | **Release** is an ordinary button, at any time. The person gives the reason each time, with one press for "Alone on duty" or by typing another; it is never filled in for them. A second lab member verifies later when there is one, and nothing waits on it. The lab number shows large, for writing on the tube. A critical result asks who was told, how and when. The lab report prints as the result slip |
| 7 | Back with results | The quantity comes off the doctor's screen (gap 6). The results and a short last-visit summary come from the consultation read. Earlier visits open from a link, one at a time |
| 8 | Pharmacy | The waiting list flags a medicine that is low or out of stock (gap 4). Products, stock and price show once a prescription is opened. The API gives a quote before preparing (gap 11). Giving part, with the rest marked not supplied, works as built |
| 9 | Cashier | M-Pesa comes first among the ways to pay, the paybill before the prompt. The receipt adds the facility's address, the items paid for and the cashier's name (gap 12) |
| 9b | Waivers waiting (new) | The in-charge, holding the role that approves, approves or rejects waivers from a list, the same day |

### The three questions the walkthrough had to answer

- **When patients pay:** both, at each point or once at the end, as the API already allows with no setting.
  - The lab and the pharmacy warn when a patient has not paid, and never block.
  - A cash patient usually pays before the pharmacy hands over. The pharmacy quotes and prepares, the patient pays at the front desk, then the pharmacy hands over.
  - A preparation the patient never comes to pay for is cancelled, which puts the stock back, while it is not on a bill yet.
  - Once it is on a bill, cancelling is refused, and the API says what to do: the finance manager voids the bill first (the owner, 2026-12-01). The pharmacy offers no other path.
- **Consumables billed item by item:** staff asked for both, item by item or not. The owner left this for later (2026-11-20). Until then, a consumable is charged by a manual posting with a reason (`../api/ROADMAP.md` P6).
- **Helping staff who cannot open their email at work:** not needed. Everyone can open their email at work, so reset by email stays the only way.

### Also decided

- **Waivers are approved in the app, without holding the patient** (the owner, 2026-11-20).
  1. The doctor tells the cashier.
  2. The cashier asks for the waiver on the finalised bill, with the reason.
  3. The in-charge approves it from `GET /adjustments?status=pending`, the same day. They must be someone other than the cashier (rule 24).

  Today's practice of approving by phone may still prompt the in-charge. The visit stays open until the waiver is decided. The API needs no change.
- **Procedures stay with the clinician** (the owner, 2026-11-29). A dressing or a suture is done by the clinician in the consultation room, or by a nurse on the clinician's instruction; either way, the clinician records it.
  - The consultation screen finds procedures by name with the tests, each with its price (board 5, "Tests and procedures"). The main button orders them in an order of their own and records each as done by the clinician (`POST /order-items/{id}/done`), and each goes on the bill. No API change.
  - What this costs: the record names the clinician as the one who did it, at the time of their press, even when a nurse does it afterwards; the clinician says so in their plan. A procedure the patient leaves without is recorded as done and billed all the same; only finance can cancel its charge.
  - The nurse's part, a procedure sent to a nurse with an instruction and a nurse's **Procedures** desk to work from, is addressed after go-live (gap 23).
  - Imaging stays out until a desk does it. Consumables used are charged as they are today, until the owner decides how (above).
  - Back with results (board 7), with the earlier visits link, follows the lab desk (below).
- **The lab desk** (the owner, 2026-11-29; built in web #24 with brixa-api #48):
  - **Collect opens the patient; the dark button collects.** Collecting cannot be undone: the tests can no longer be cancelled, their charges stand, and the specimen takes the day's next lab number. So the row's Collect opens the patient, with the tube, the tests, who asked and "Not paid yet", and the dark button collects. The lab number then shows large. Result and Check open their work the same way.
  - **Low and High come from the API, not the screen.** The board marks them as they are typed. The API judges each value against the range for the patient's sex and age at collection, and stores the flag with it, so the screen shows the unit and the usual range for this patient beside each number (gap 24), and the Low, High and Critical badges from the API's answer.
  - **One press saves and releases; a critical value stops it.** The dark button enters each test typed, then releases each with the reason. When the API says a value is critical, the press stops after saving: the critical value is shown, and the panel asks who was told, how (in person or by phone) and when (just now, or a time today), with nothing chosen for the person. The next press records it and releases.
  - **Release what is ready.** The button releases the tests whose values are typed and says how many; a test left blank stays in the lab, and the line under the button names it. The patient goes back to the clinic once their last test is released, as the API already does.
  - **To verify lists only what you can act on.** Results another lab member entered, to Check (verify), and your own saved for a second person when nobody came, to Release yourself, by specimen. Your own released results wait for someone else, and are one count line. Checking opens its own panel, not a card inside another patient's: the right side is one patient.
  - **The result slip.** After a release or a verification, the dark button prints the order's slip once the API has issued it (gap 26), which is when every test on the order is back; until then, a line says it prints once the rest are back, with the same button in outline. The last result may come at another desk, so pressing it looks the slip up and opens it, or says none was found and when. It is there on any finished work something was released from here, whichever desk resulted the rest. The list drops a specimen once every test on it has a result, so one it has dropped shows each test as it now stands: waiting for a second person, released, or verified.
  - **What a press does is one tested module** (`src/lib/lab-press.ts`), apart from the panels. Five rules: a step with no answer is sent again first, before anything is checked or asked, since its form is held; work is finished only once no step waits; who was told covers only the critical results on the form as it was filled in; and a result the API says someone else has dealt with (`not_pending`, never a 404) is dropped, and the press goes on with the rest; and a press says what it did, however it ended, each result with its own time and reason. Its tests try thousands of lost, dropped and refused answers in every order, and check that the work can always be finished and that nothing the API still holds is lost sight of.
  - **A comma before three digits** ("1,000") is asked for again, never read as a decimal: the cashier's desk reads the same typing as a thousand. So is a number with more than 15 digits: the browser rounds it, or takes a tiny one for 0, and would send another number than the one typed.
  - **No answer yet** and **Finished here** (added in review, not sketched; approved by the owner on 2026-11-30, with the slip's states and a press that stopped halfway). Work whose answer is missing stays in the list under No answer yet, though the worklist has dropped it, until its answer comes. The last five pieces of work released or verified here stay under Finished here, so a slip can still be printed. Verifying a result voids the order's slip and issues a new one, so the order's slip is read at every print (gap 27). Gap 26 says whether there is a slip at all.
  - **Not done** (added with the follow-ups, 2026-12-07, as the pharmacy has it). Work refused while the lab was with another patient is listed under Not done until it is opened, and the panel says why when it opens. Work refused with the lab looking is not listed: the panel says why. A refusal that comes after the lab desk was left is said when that patient's work is next opened. Either way it is said once: not again when the lab leaves the patient and comes back, as at the pharmacy.
  - **The keyboard.** A row's button goes once its work is open, so the keyboard goes to the patient's name at the top of the panel, as it does at the pharmacy.
  - **The time of a call** (2026-11-30): "Just now" is the moment it was pressed, shown on the button, by the API's time (gap 28). While that is not known (before the first answer; and once the computer's clock is found put right, or to have slept, until the answer to a request sent since; an answer over 30 seconds on its way never says it), "Just now" shows and sends no time, and the API records the moment the request arrives; a typed time given then waits, as its day cannot be told, until that is known; one given before has its day, and is sent with it. Its day is worked out once, so every result sent with the call, then or at a later press, carries the same one. A typed time is today's; one still to come that was within the last six hours yesterday is yesterday's, for a call made before midnight and recorded after it. The day it is sent with is shown beside it when that is not today ("yesterday", or its date), and while what today is cannot be told. Any other time to come is recorded as now when no more than five minutes ahead, and refused further ahead, so a slip is never taken for yesterday's.
  - **Left out, as rarer paths:** rejecting a specimen and taking it again, receiving one a nurse took (no screen lets a nurse take one yet), correcting a result (the first lab follow-up, after board 7), and the upright-tablet drawer. Until correction is built, a result released with a mistake cannot be put right from the app.
- **Back with results** (the owner, 2026-12-01). The consultation screen for a patient whose results are out, as board 7 draws it, with what building it settled:
  - **The order.** For a patient back with results, or once a first result is shown, the results come first (critical, then outside the usual range, then the rest), then the diagnosis and the prescription, open; the note folds under "Your note". Everyone else's screen is as it was. The first result out while the doctor has the patient open moves the parts so too, and what is typed in their search boxes stays. What the doctor writes while results are being read is not taken off the screen by the answer: they are read again, up to three times (`src/lib/api/kept-changes.ts`).
  - **Each result** shows its values with the usual range and the API's Low, High or Critical, who entered and verified it, or "not verified yet" with the reason it went out, who was told of a critical value, and that it was corrected, with the reason. The slip is printed at the lab, not here.
  - **The main button marks the results on the screen as read by the doctor** (`POST /lab-results/{id}/reviewed`), before it orders or prescribes anything, and the line under it says so. A patient sent on with no answer is sent on again as they were, whatever has come out since, and the button says so. Every press asks about each of them again: one the lab corrected since the screen was read stops the press there, and is read again and shown. One corrected after the press asked about it does not stop it, as one corrected after the patient left would not: it is a result to review, and when the API brings the patient back for it, the Done says so, for the doctor to ask them to wait. A result that came out since the screen was read is not marked: the doctor has not seen it.
  - **Check for results** reads them again when the doctor asks: each reading is audited, so none happens on its own. Offline, it says it could not, and what is shown stays.
  - **Some results not back.** The button says "Send X to wait for the results", and the note stays a draft; the patient comes back by themselves when the last is out. "X need not come back for the results still to come" (unticked) signs the note and sends them on instead. A test taken with no result yet says "With the lab: no result yet", no longer "Done".
  - **Nobody waits for what is already out** (gap 29). The last result may come out while the doctor has the patient open. The finish then refuses to send them to wait, and the press reads the results again and says so. A test picked after "need not come back" was ticked brings the patient back all the same.
  - **What the button does is one tested module** (`src/lib/consult-press.ts`), as at the lab. Its tests try thousands of lost, dropped and refused answers, and results coming and corrected meanwhile, and check that each thing is done once, that nothing is ordered, recorded, prescribed or signed, and nobody sent on, before each result on the screen was asked about and stood (the draft note is saved first), that the doctor is told who comes back as the API has it, and that the patient can always be sent on.
  - **Earlier visits** is a link beside the last visit: the list (the latest 100, and it says so when there are more), then one visit at a time, read only, each opening audited. What is typed on today's visit stays.
  - **Not here:** the results of patients gone home (`GET /results-to-review`). That list, and correcting a result at the lab, were sketched together and shown to the staff on 2026-12-03 and 04 (boards 10 and 11); the list is built in web #31.
- **The pharmacy desk** (the owner, 2026-12-01; built in web #28 with brixa-api #52):
  - **One section per medicine, one dark button.** A prescription opens from one read (gap 37): how each medicine is taken, how many to give, the patient's weight and allergies, and each product it can be given from. The dark button prepares everything chosen in one press, and says so ("Prepare 2 medicines").
  - **Any number of products.** None: "We do not stock this". One that can be given: already chosen. Several: a button each, with what is on the shelf and the price; more than six scroll on their own. One with none left, or no price yet, is last and cannot be chosen; a retired one is not shown. When more than one medicine can be prepared (stocked, priced, and theirs to give), each has **Not now**. A medicine with several products and nothing chosen is asked about, never left out because nobody noticed it. What was chosen and typed for one left for now stays, also once the rest is prepared.
  - **The price comes first.** It is the API's quote, asked as soon as what to give is known and again at each change, and the button waits for it. What the quote refuses (more than the shelf holds), preparing would refuse: it says so, naming the medicine, before anything is pressed. The screen adds nothing up.
  - **How many** is what is owed, no more than is on the shelf, and can be less: the rest stays on the list ("Give 14 tablets: 10 of 24 are given already"). It is a whole number; "1,000" and "2.5" are asked for again. Counted in another unit than the prescription (bottles for mL), the quantity is asked for, and whether it finishes the medicine. The batch is the one that expires first, unless another is chosen. When that batch does not hold all of it, the panel says how many it holds and that the rest comes from the next to expire. A batch chosen that is gone by the next read is asked about again, never replaced by another.
  - **We cannot supply this** is in each medicine's section, with the API's four reasons; another reason is typed. It ends the medicine, or the rest of it, with no charge. A medicine it is being said of is not prepared meanwhile.
  - **A controlled medicine** with a technician signed in says "A pharmacist prepares this" before anything is started.
  - **Just prepared** shows the batches and the charges, and the way on: the next prescription, or handing it over now. Neither is where Prepare was pressed: handing over cannot be undone, and Prepare pressed twice would do it.
  - **Ready to hand over** says Paid or Not paid yet. Handing over says so beside the button and never stops. The panel shows how each medicine is taken, to tell the patient, from the prescription read again as it is opened.
  - **Cancelling a preparation** takes a reason, and puts the stock back. Once it is on a bill, the API's refusal says what to do: the finance manager voids the bill first. No other path is offered.
  - **No answer yet**, as at the lab: work whose answer is missing stays in the list, shown as it was sent, with Try again. What was refused while the pharmacist was with another patient is under **Not done** until it is opened, and says why there. What was prepared, handed over, cancelled or marked not supplied here is where it now belongs, on the list and the prescription, from its answer on, though the read after it fails.
  - **What the panel may do is tested** apart from it (`src/lib/pharmacy-press.ts`, `src/lib/pharmacy.ts`).
  - **Left out:** the card of expiring batches and low items (with the stores screens), choosing between several pharmacies (the pilot has one, 2026-12-03), a printed note of what to buy elsewhere, and medicines brought back.
- **The lab and the doctor, after the second walkthrough** (the owner, 2026-12-10; built in web #31, with brixa-api #58 for the correction):
  - **Rejecting a specimen** (board 10b) takes two presses: the rejection, with a reason from the list (gap 39), then "Take it again now". Taking it again is a new specimen, collected at that moment. Until it is taken, the specimen is listed under To take again. Opening it from there reads the patient's phone number (`GET /patients/{id}`, audited) and says whom else to ask; one the desk turns to by itself, rejected at another computer, shows the number only once asked.
  - **Results to review** (board 11) is a desk of its own for doctors and clinical officers, beside Consultation. Everyone's list comes first, and Yours is counted only on the tab shown. Opening a row reads the visit and the patient, each audited, for the phone. What was done must be said when a result is not normal and the patient has gone home, and a note is needed only with Something else: that is the API's rule, where the walkthrough said every abnormal or critical result (gap 36). Booking the call-back comes with the front desk's next PR.
  - **Cancelling** (board 11b) is on the consultation screen only. A test can be cancelled until the lab takes the sample, and one taken says "Taken: ask the lab". A prescription can be cancelled while any of it is still to be prepared: what is left is cancelled, and what the pharmacy has prepared stays. The reasons are the walkthrough's, one press each, with words for Something else. Cancelled at another computer first, the refusal says so, and the visit is read again to show it.
  - **Opening a private record** (board 11c) is offered wherever the doctor's desk withholds something: today's visit, the last visit, an earlier visit opened. The reason and anything typed go as one line. Once opened, the visit is read again, and the screen says until when they stay open. That time is kept in memory only, and every read of a visit gives the reader's own opening again (`breakGlass`, brixa-api #59). So a reloaded page says it too, and what the opening showed goes when it ends. The list of results to review counts the results it leaves off without naming a patient, so nothing can be opened from there.
  - **Correcting a result** (board 10, built in web #32) starts in the lab's own column: Find a finished result, by the lab number first, or the name with the age, or the patient number, from any day (`GET /lab/specimens?q=`, audited, as typed from two letters). Each row says where the specimen stands, and the patient's sex and age. Opening one reads it with each test's current result in full (`GET /specimens/{id}`, audited). One test is corrected at a time, from its values as sent, with why in one press (Typed wrong, Read wrong, Wrong tube or patient, Repeated the test, or Other with words), kept with the result as one line. Values left as they were are stopped on the screen. Then it is released alone, with the reason, or saved for a second person, as a first result is, and a critical value asks who was told. A correction of what a clinician here asked for returns to the doctor's results to review, marked Corrected; one asked for from outside or by the patient goes on no list here, and the panel says whom to tell. To verify says Corrected and why. Two people correcting one result at once is a known limit: the later wins, and both stay on record, as the API checks no version.
  - **Rejecting a waiver** (board 9b) takes a reason, as the API asks since brixa-api #55 (gap 32).
- **The patient list is loaded before go-live** (gap 51): about 5,000 patients, once, from a spreadsheet. The owner had left the import for later on 2026-11-20, and decided on 2026-12-07 to load it.
- **English** on every screen, and a **desktop** at every desk.
- **eTIMS** is not needed for now. **SHA** comes after go-live.
- **The network drops in blackouts.** Offline support stays in P6. Until then, the screens never lose what someone typed (`CLAUDE.md` §4.11).

### Proposed, not decided

- **Build order:**
  1. the front desk, with the desk switch and the Nairobi date module;
  2. the cashier, since it is the same person, and payments come at any point;
  3. triage;
  4. consultation;
  5. the lab;
  6. back with results;
  7. the pharmacy.

  Each desk waits for its gaps below.
- **Money owed at the front desk:** decided by the owner on 2026-11-23, and built in web #18. When a returning patient owes money on bills already out, the front desk shows how much. For someone who is also the cashier, a link opens the cashier's desk with that patient's bills.
  - It reads `GET /patients/{id}/account`, which the API keeps to those who handle money. A records clerk without the cashier's role sees nothing there yet (gap 17).

## What the design review decided (2026-11-21)

The mockup was redrawn after a design review. Its Rules board holds the details; this is what the build follows.

- **The layout of every desk:**
  - a white header (the facility, the desk, who you are);
  - who is waiting, on the left;
  - the patient on the right: their name and number stay put, the work scrolls, and **one dark main button is pinned at the bottom**, always on screen.
  - Each column scrolls on its own.
- **Screen sizes:**
  - The desks are drawn at 1366 × 768, the smallest desk screen, and 1024 × 768.
  - On an upright tablet (768 × 1024), the queue moves behind a Waiting button (board 4b).
  - The pilot's desk screens are **1920 × 1080** (the owner, 2026-11-21): the same layout, with more room. Windows display scaling can make the page smaller (at 150%, 1280 × 720 less the browser's own bar), and what the pilot's computers use is not known yet.
  - Screenshots therefore add 1920 × 1080 to the sizes in `CLAUDE.md` §7, starting with the first desk.
- **Buttons:**
  - one dark main button a screen, saying what it does and where the patient goes next;
  - a second choice is outlined;
  - Emergency is outlined in dark red.
  - Under the button, one line at most.
- **Status comes in four kinds**, told apart by word, icon and lightness, never by colour alone:
  - **Act now** (dark red): a critical result, an emergency.
  - **Soon** (orange): how soon a patient must be seen, set at triage.
  - **Outside the usual range** (pale amber): a result outside its range, as the API marks it.
  - **For your desk's work** (white, grey outline): money, stock and records. It never stops you, but tell the patient what it means for them. Stock flags carry a box icon and read "1 out of stock" and "1 running low", since "Low" is a lab result's word.
- **Messages:**
  - **Done** stays in the panel until the next patient is called. A message that vanishes after a few seconds gets missed, so no pop-up toasts for results.
  - **Not done** sits beside the main button, shows the API's message as it is, and keeps what was typed.
  - **Check this** asks for a decision first, such as a patient who may be registered already.
- **Type:** five sizes (28, 22, 18, 16 and 14), in the device's own typefaces.
- **Words:**
  - Name the patient, or say "the patient", never "her" or "him": the patient may be intersex, of unknown sex, or not yet identified.
  - Say what happens next in the button.
  - An explanation staff read once goes under **How this works**, closed by default.
- **When things go wrong**, triage is drawn after sending (4c), refused (4d), on a dropped connection (4e) and with nobody waiting (4f). The other desks follow the same patterns.
- **Built with shadcn/ui.** Each component's variants (the main button, the outlined and Emergency buttons, the four badges, the three messages) are set once from the Rules board, at 44 px touch targets and the five type sizes, and every desk uses them.

## Screens and the API behind them

Paths are `brixa-api`'s. Each read that names a patient is audited by the API, so a screen fetches only what it shows. A gap number marks where the walkthrough or the review changed the API. **Every write a screen may repeat carries an `Idempotency-Key`**, one for each action, kept until its answer arrives (gap 15).

| # | Screen | Who | Reads | Writes |
|---|---|---|---|---|
| 1 | Sign in | Everyone | | Better Auth `sign-in/email`, then the code: `two-factor/verify-totp`, or `two-factor/verify-backup-code` |
| 1b | Set up two-step sign-in | Everyone, once, before any desk | | `two-factor/enable` (the password again; the app's QR code and the backup codes), then `two-factor/verify-totp` (the app's first code) |
| 2 | Where are you working | Staff at more than one facility | `GET /me/facilities` | Keeps the facility id for `X-Facility-Id` |
| 3 | Front desk | Records clerk | `GET /patients?q=` (with the ID number, gap 8), `GET /appointments?date=`, `GET /service-points`, `GET /encounters?patientId=`, and for staff who handle money `GET /patients/{id}/account` (what the patient owes) | `POST /encounters` (`opd` joins triage; `emergency` joins the emergency area, gap 13), `POST /appointments/{id}/check-in`, `POST /encounters/{id}/walk-in-orders` (an outside doctor's request) |
| 3b | A new patient | Records clerk | | `POST /patients` (409 with `candidates` for a likely duplicate; again with `confirmNotDuplicate`; a child's guardian, gap 9), then `POST /encounters` |
| 4 | Triage | Nurse | `GET /service-points/{id}/queue` (read every half minute while the desk is shown, so arrivals appear), `GET /service-points`, `GET /patients/{id}/allergies` (once the patient is called in), `GET /me/facilities` for the nurse's own membership (gap 21) | `POST /queue-entries/{id}/serve`, then `POST /queue-entries/{id}/triage`: today's complaint (gap 10), the vital signs, the allergies, how soon and the next clinic, in one call (gap 14) |
| 5 | Consultation | Doctor, clinical officer | `GET /service-points` (the clinics, to choose one once), the clinic's queue `GET /service-points/{id}/queue` (read every half minute), then the consultation read for the patient (gap 3), once they are called in; `GET /icd-codes?q=`, `GET /lab-tests` with `GET /billable-items` (each test's price, and the procedures), `GET /drugs?q=` (gap 22) | `POST /queue-entries/{id}/serve`; the note as a draft while typed, `POST /encounters/{id}/notes` then `PUT /notes/{id}`; `POST /encounters/{id}/diagnoses` as each is picked, then `/diagnoses/{id}/confirm`, `/end` or `/principal`; `POST /patients/{id}/allergies`. The one button runs, in turn and each repeat-safe: `POST /encounters/{id}/orders` (the tests), `POST /encounters/{id}/orders` again for the procedures, then `POST /order-items/{id}/done` for each, `POST /encounters/{id}/prescriptions`, `POST /notes/{id}/sign` (not when the patient goes for tests), `POST /queue-entries/{id}/finish`. A step done shows as done and is not sent again |
| 6 | Lab | Lab technician, supervisor | `GET /lab/worklist` (read every half minute; each test on a specimen with what its result must give and the range for the patient, gap 24; who asked, gap 25) | `POST /orders/{id}/specimens` (the tests shown, by id); the one button runs, in turn and each repeat-safe: `POST /specimens/{id}/results` for each test typed, then `POST /lab-results/{id}/release` with the reason, and `told` for a critical result. A second lab member: `POST /lab-results/{id}/verify`, with `told` when not recorded at release. Each release or verification answers with the order's report once issued (gap 26), and `GET /documents/{id}/pdf` prints it as the result slip (read first, at every print, with `GET /orders/{id}/lab-report`, gap 27) |
| 7 | Back with results | Doctor, clinical officer | The consultation read (gap 3), read again only when asked (Check for results, or a press that found one corrected or none still to come), `GET /drugs?q=`; for Earlier visits, `GET /encounters?patientId=`, then that visit's consultation read | As board 5's one button, with each result on the screen marked read first, at every press: `POST /lab-results/{id}/reviewed`; `POST /encounters/{id}/prescriptions`, `POST /notes/{id}/sign` (not when the patient waits for the rest), `POST /queue-entries/{id}/finish`, asking for the patient to come back (`comeBackWithResults`) when the screen says they do (gap 29). Beside each diagnosis, its own buttons: `POST /diagnoses/{id}/confirm`, `/principal`, `/end` |
| 8 | Pharmacy | Pharmacist, pharmacy technician | `GET /pharmacy/worklist` (read every half minute; with a stock flag, gap 4); on opening a prescription, or what is prepared, `GET /pharmacy/prescriptions/{id}` (gap 37); the price, `POST /dispenses/quote` (gap 11; not audited) | Each repeat-safe: `POST /dispenses` (every medicine chosen, in one), `POST /dispenses/{id}/hand-over`, `POST /dispenses/{id}/cancel`, `POST /order-items/{id}/not-supplied` |
| 9 | Cashier | Cashier | `GET /cashier/due`, `GET /encounters/{id}/charges`, `GET /cashier-shifts/current`, `GET /patients/{id}/account` (bills out and credit, with the bill), `GET /adjustments?encounterId=&status=pending` (waivers still waiting on the visit, gap 20), `GET /mpesa/transactions?status=unmatched`, `GET /mpesa/stk/{id}` (a prompt, until paid or failed), `GET /payments/{id}` (a receipt not given with its payment) | `POST /encounters/{id}/bill-now`, `POST /payments` or `POST /mpesa/stk`, `POST /mpesa/transactions/{id}/assign`, `POST /invoices/{id}/adjustments` (a waiver), `POST /payments/{id}/allocations` (credit used on a bill, gap 19), `POST /cashier-shifts`, `POST /cashier-shifts/{id}/close`, `GET /documents/{id}/pdf` for the receipt (gap 12) |
| 9b | Waivers waiting | The in-charge, as finance manager or facility admin | `GET /adjustments?status=pending`, and `GET /adjustments` for those decided today (each names the patient and the people, gap 20) | `POST /adjustments/{id}/approve`, `POST /adjustments/{id}/reject` |
| 10 | Correct a result | Lab technician, supervisor | `GET /lab/specimens?q=` as typed (any day, audited), and on opening one `GET /specimens/{id}` (audited) | `POST /specimens/{id}/results` with `correctionReason`, one test a press, then `POST /lab-results/{id}/release` with the reason and who was told of a critical value; or saved, for a second person to verify from To verify |
| 10b | Reject a specimen | Lab technician, supervisor | The lab worklist, with its To take again list; the patient's phone, `GET /patients/{id}` | `POST /specimens/{id}/reject` with the reason, then `POST /specimens/{id}/recollect` |
| 11 | Results to review | Doctor, clinical officer | `GET /results-to-review` (every page; Everyone's or Yours), and on opening a row its visit's consultation read and `GET /patients/{id}` | `POST /lab-results/{id}/reviewed`, with what was done (needed when the result is not normal and the visit is closed) and a note (needed with Something else) |
| 11b | Cancel a test or a prescription | Doctor, clinical officer | The consultation read, read again after a refusal that something was cancelled elsewhere | `POST /order-items/{id}/cancel` or `POST /prescriptions/{id}/cancel` (the order's id), with the reason as one line |
| 11c | Open a private record | Doctor, clinical officer | The consultation read, and an earlier visit's, which list what they withhold by date (`restricted`, and `lastVisit.restricted`); read again once opened | `POST /patients/{id}/break-glass` with the reason as one line, answered with when it ends |

## What the sketch asks of the API

Found while drawing each screen against the API, settled by the walkthrough and the design review. Each change is made in `brixa-api` before the screen that needs it is built.

1. ~~**Nobody sends a patient back to the doctor after the lab.**~~ Fixed in brixa-api #24 (decided 2026-11-17). The patient rejoins the clinic's queue once their last result is released or verified, unless the doctor said there was no need (`comeBackWithResults: false` when finishing). Each clinician also has `GET /results-to-review`, with `POST /lab-results/{id}/reviewed`.
2. ~~**A queue row cannot say why the patient is there.**~~ Fixed in brixa-api #24: queue rows carry `returnedWithResults`, and `appointment: { time }` for a checked-in appointment.
3. ~~**The consultation screen needs seven reads for one patient.**~~ Fixed in brixa-api #36: `GET /encounters/{id}/consultation`, settled on 2026-11-20.
   - **What it returns:**
     - name, age and sex;
     - today's vital signs, allergies and complaint;
     - this visit's notes, diagnoses, orders and results;
     - a short summary of the last visit: its date, clinic, diagnoses and medicines.
   - It is audited once.
   - Doctors said earlier visits and old results can wait one more press. They stay behind the reads that exist.
4. ~~**The pharmacy has to look up what can fill each medicine.**~~ Fixed in brixa-api #36, smaller than asked (settled on 2026-11-20). The worklist carries no choices, only a flag for a medicine that is low or out of stock, from the API. Products, stock and price are read once a prescription is opened.
5. ~~**A clinic's fee is not on the service point.**~~ Settled on 2026-11-20, with no change to the API. The nurse never tells the patient the fee, so it comes off the triage screen.
6. ~~**The quantity a prescription will give is worked out by the API, after it is written.**~~ Settled on 2026-11-20, with no change to the API. The doctor writes the drug, dose, frequency and days, and the pharmacy works out the quantity, giving less when stock is short. The doctor's screen no longer shows it.
7. ~~**Nobody can reset a forgotten password.**~~ Fixed in brixa-api #27 (decided 2026-11-17).
   - Better Auth's reset by email is on. The link goes to the staff app's `/reset-password` page and works once, for an hour.
   - A reset ends every session the person had. A sign-in with the old password that is already under way at that instant can still finish: a narrow race inside Better Auth. brixa-api #27 narrows it but cannot close it, and closing it needs a change in Better Auth, to be reported to them privately. The confirmation screen says devices "that were signed in" have been signed out, which is exact.
   - The sign-in screen has its "Forgot your password?" link again, leading to `/forgot-password`.
   - An administrator's way to help staff who cannot open their email at work is not needed (2026-11-20): everyone at the pilot can.

**New from the walkthrough:**

8. ~~**A patient search does not return the ID number.**~~ Fixed in brixa-api #35. Clerks confirm a patient by names and the phone or ID number. Without the number in the results, they would open each record to check, and each opening is audited.
9. ~~**A child's record has no guardian.**~~ Fixed in brixa-api #35. Clerks sometimes record the guardian's ID. A guardian has a name, relationship, phone and ID number. Settled on 2026-11-20: brixa-api #35 adds a patient's contacts, and only the name is required. The relationship, phone and ID are recorded when known, so a child is registered whether or not the guardian's ID is at hand.
10. ~~**Triage has nowhere to record today's complaint.**~~ Fixed in brixa-api #36. The nurse writes it today, and the doctor looks at it first. It is recorded as triage finishes, and the consultation read returns it.
11. ~~**The pharmacy cannot quote a price before preparing.**~~ Fixed in brixa-api #36: `POST /dispenses/quote`. Patients ask the price first, then decide how much to buy. The quote gives each line's price and the total, for the products and quantities chosen, with nothing taken or charged.
12. ~~**The receipt lacks three things staff expect:**~~ Fixed in brixa-api #36. the facility's address (it prints the name, KMHFR code and county), the services or items paid for with their amounts (it prints the bill's number), and the cashier's name.

**New from building and the design review:**

13. ~~**Nothing marks the emergency area.**~~ Fixed in brixa-api #38. The Emergency button sends the patient straight to the emergency area, but service points were only triage or a clinic. The facility admin now marks one clinic as the emergency area, and an emergency visit joins it unless told otherwise; without one, it joins triage.
14. **Triage took three or four calls.** A refusal part-way left part of it saved, so the screen's "Not saved" was not true. brixa-api #39 adds `POST /queue-entries/{id}/triage`, which records all of it or, on any refusal, none of it.
15. **A write sent again after a dropped connection was done twice:** a second registration, a second set of vital signs, a second payment. brixa-api #39 adds the `Idempotency-Key`, and the API answers a repeated key with its first answer. How a screen keeps its key:
    - one key belongs to one action: made at the first press of the button, and sent with every resend of that action, automatic or a second press, until an answer arrives;
    - while no answer has come, what was sent stays as sent: the form's fields are held, and Try again resends it with the same key (board 4e). An edited form under the same key is refused as another request, and a new key could repeat a write that did go through;
    - once an answer arrives, done or refused, the action is over, and the next press makes a new key.
16. **A refusal on a closed visit did not say why.** brixa-api #39 gives every one the same sentence: what happened, when, by whom and what to do. For example: "This visit was cancelled at 09:40 by Joyce Mwangi. Ask the front desk whether to start a new one."
   - The refused-triage board (4d) first showed a visit cancelled at the front desk. That cannot happen while the patient is with the nurse, as the API refuses to cancel a visit whose patient is being seen. Since 2026-11-22 it shows a refusal that can: the chosen clinic's consultation fee has no price yet, in the API's own words, with what was typed kept.

17. ~~**A records clerk alone cannot see what a patient owes.**~~ Settled by the owner on 2026-11-24: everyone at the pilot's front desk also holds the cashier's role, so the front desk's "Owes" shows for all of them. `GET /patients/{id}/account` stays for those who handle money.
18. ~~**A visit paid as it goes could not be paid in one payment.**~~ Fixed in brixa-api #42 (decided by the owner on 2026-11-23). `bill-now` makes a bill at each point. A payment towards the visit settled only its final bill, so money paid towards a visit with an earlier bill part-paid and new charges since waited as a deposit. A payment towards a visit now settles each of its bills that still owes, oldest first, and its receipt lists them all.
19. ~~**A paybill payment that names a patient number lands as credit on the patient's account,** not on the bills of their visit.~~ Fixed in brixa-api #43 (decided by the owner on 2026-11-24). It pays towards the patient's open visit when exactly one owes, settling its bills oldest first, with the rest a deposit on it. With none owing, or more than one, it stays credit, and the cashier uses it on a bill with **Use the credit** (`POST /payments/{id}/allocations`, as much as the credit has and the bill owes).
20. ~~**The waiver list named no patient.**~~ Fixed in brixa-api #44 (2026-11-24). The Waivers board (9b) picks a waiver by who it is for, and says who asked and who decided, but `GET /adjustments` gave only ids. Each row now names the patient, the visit, the bill's total and the people, and `?encounterId=` lists one visit's waivers, so the cashier's bill shows those still waiting. Open: the board's **Reject, with a reason** has no reason in the API, so a rejection is told to the cashier by word for now. A known limit: `GET /adjustments` gives at most 100, newest first, with no paging. The queue and **Decided today** assume a day's waivers fit in that, as they do at a Level 4 hospital where waivers are decided the same day. Paging, and a filter for the day decided, are a brixa-api follow-up if they ever do not.
21. ~~**The triage desk could not tell its own patient.**~~ Fixed in brixa-api #45 (2026-11-24). A queue names who is serving each entry by membership, and the app did not know its own: `GET /me/facilities` now gives each facility's `membershipId`, so **With you now** is the nurse's own patients, and another nurse's are listed as with them.
22. ~~**A medicine cannot be found by its strength or form**~~ (found while building consultation, web #22). Fixed in brixa-api #53 (2026-12-07). `GET /drugs?q=` matched each word against the generic name alone, at most 20, so "paracetamol 500" found nothing, and "paracetamol" gave 20 of the catalogue's 98. Each word now matches the start of a word in the name, the strength or the form, and a code typed in full comes first. The consultation screen sends the whole search, as the diagnosis search does, and shows what comes back.
23. **A nurse has no list of the procedures waiting.** Left for after go-live (the owner, 2026-11-29): until then, the clinician records each procedure as done, whoever does it ("Procedures stay with the clinician", above). The lab and the pharmacy work from their worklists; a procedure ordered for a nurse would have none. The brixa-api fix then: a worklist of the service items ordered and not done, each with the patient, the instruction (the order's `indication`) and who ordered it.

24. ~~**The lab could not tell what a test's result needs, nor the range for the patient.**~~ Fixed in brixa-api #48 (2026-11-29). The worklist gave each test on a specimen its code and name only: the screen could not tell which reference range applies (ranges go by sex and age in days, the worklist gives years), and would miss a number retired since the specimen was taken, which the result still needs. Each test on a specimen now carries the analytes its result may give, in report order, each number with the range it will be judged against for the patient at collection (one rule in the API for both), whether it is required, and the test's current result.
25. ~~**Nothing said who asked for the tests.**~~ Fixed in brixa-api #48. Each worklist row names the clinician, or the outside doctor and their facility; none when the patient asked themselves. It is whom the lab phones about a critical value.
26. ~~**The result slip took another audited read.**~~ Fixed in brixa-api #48. A release or a verification answers with its order's report, once every lab test on the order is resulted or cancelled, so the lab knows there is a slip without reading the visit's results. Printing it reads the order's report again (gap 27): a report is voided and issued again whenever a result on it changes, so the one answered earlier may be void by the time it is printed.
27. ~~**The lab could not look up the slip of a sensitive test.**~~ Fixed in brixa-api #49 (2026-11-30). `GET /encounters/{id}/lab-results` leaves a sensitive order's report out for lab members without that category, though `GET /documents/{id}/pdf` opens it for any of them, as their own work. So once a result on it was verified, the desk that released it knew only the slip that made void. The lab now reads an order's current report by the order (`GET /orders/{id}/lab-report`, lab members, whatever the category), which names no patient and is not audited: opening the slip is. Printing no longer reads the visit's results.
28. ~~**The time of a call went by when the request arrived.**~~ Fixed in brixa-api #49 (decided by the owner on 2026-11-30). A call made while the connection was down was recorded, and printed, late. The desk now sends the moment "Just now" was pressed, by the API's time, which it works out from the `Date` of every answer, so a desk computer whose clock is wrong does not matter; while it does not know that time, it sends none, and the API records when the request arrives. The API takes a time up to 5 minutes ahead as now, and records no call later than the release or verification it allows.
29. ~~**A patient could be sent to wait for a result that was already out.**~~ Fixed in brixa-api #50 (found building board 7, 2026-12-01). Finishing with a patient asks them back only if a test still waits at that moment. When the last result came out while the doctor had the patient open, the finish said nothing and nobody brought them back, with the note a draft and the result unread. Now, told that they come back (`comeBackWithResults: true`) when no test waits, the finish is refused (`nothing_to_come_back_for`), and the doctor keeps the patient. The finish and the release lock the visit first, so neither can slip past the other.

30. ~~**The lab cannot find a finished specimen to correct its result**~~ Fixed in brixa-api #58, and built in web #32 (board 10). (found while sketching the rest, 2026-12-01, as are 31 to 36). A correction is entering the result again (`POST /specimens/{id}/results`, with `correctionReason`); no read finds a specimen once its work is done. Settled in the second walkthrough (2026-12-03 and 04, `docs/staff-walkthrough.md`): by the lab number first, then by the patient (the name with the age, or the patient number), from any day.
31. ~~**Nothing ends someone's access.**~~ Fixed in brixa-api #51 (2026-12-01).
32. **The requests to decide do not say who asked.** Refunds, price changes, write-offs and shifts give no name, and a refund no patient. Settled in the second walkthrough (2026-12-03 and 04, `docs/staff-walkthrough.md`): one Approvals list, filtered by type, each request naming who asked and the patient where there is one. Who approves depends on the type, never one's own, and the list keeps who decided each and when.
33. **Nothing loads the opening stock.** It is received as goods, one delivery at a time. Settled in the second walkthrough (2026-12-03 and 04, `docs/staff-walkthrough.md`): a sheet counted just before go-live (item, batch, expiry, quantity, cost), about 100 to 200 items, loaded once.
34. **There are no reports.** No read adds up a day's or a month's work. Settled in the second walkthrough (2026-12-03 and 04, `docs/staff-walkthrough.md`): the cashier's takings by service and method, with refunds and waivers, on day one; MOH 705A, 705B and 717, the month's revenue and stock, and the day's visits within the first month.
35. **Nothing lists a patient's payments**, or finds one by its receipt. Settled in the second walkthrough (2026-12-03 and 04, `docs/staff-walkthrough.md`): by the receipt number, the M-Pesa code, or the patient with a date or the patient number.
36. **Marking a result read takes no note.** Settled in the second walkthrough (2026-12-03 and 04, `docs/staff-walkthrough.md`): optional for a normal result, required for an abnormal or critical one, on the list of results to review only (patients gone home), not on board 7.
37. ~~**Opening a prescription took several reads, and none said how a medicine is taken.**~~ Fixed in brixa-api #52. `GET /pharmacy/prescriptions/{id}` gives, in one audited read, how each medicine still to give is taken, the allergies, the weight, and each product with its shelf, batches and price.
38. ~~**A prescription's medicines come in no order**~~ (found building the pharmacy). Fixed in brixa-api #53 (2026-12-07). The API read them by id, which is random, so the screen could list them otherwise than the printed prescription does. Each item now keeps its place on its order, and the orders, the pharmacy's list and the prescription read list them in that place. The lab's lists and slip keep their order, by specimen and then by code, as the slip prints them.

**New from the second walkthrough** (2026-12-03 and 04), each for brixa-api:

39. **Rejecting a specimen lacks five reasons:** request mismatch, no request form, lipaemic or icteric, contaminated, not fasting or wrong timing.
40. **A corrected result must say so** on the list of results to review. It returns there already, as a new result to review.
41. **Private records:**
    - STIs and TB join HIV, child abuse joins GBV, substance use joins mental health, and reproductive health is a new category;
    - a staff member's, a relative's or a known person's record is locked as a whole patient;
    - breaking the glass lasts until the visit closes or 4 hours, renewed with a new reason (12 hours today);
    - the clinic in-charge reviews each opening from Approvals, with a summary by person.
42. **A patient registered twice:** marked as the same person as another on day one, and joined within the first month.
43. **A patient called in who has gone** cannot be marked as left: `queue-entries/remove` takes waiting patients only.
44. **Visits open at closing:** a list, those who left closed in one step, and a visit with nothing unfinished closed after 24 hours, marked "auto-closed".
45. **Missed reviews**, with what came of each call (within the first month).
46. **Stores:**
    - a delivery records who checked it;
    - a witness on each controlled issue, count and disposal;
    - the pharmacist adds an item to the controlled list, never removes a scheduled one;
    - a print view of the register per drug;
    - an approved write-off prints the disposal form.
47. **A deputy's approver role** is given from a date until a date, and ends by itself.
48. **"Balance Friday":** a note with a date on what a patient owes (within the first month).
49. **The refund slip** prints the date, the patient, the amount, the reason and a line for the signature.
50. **The price list** is loaded once from a spreadsheet: check that the item import takes prices.
51. **The patient list is loaded once** (decided 2026-12-07; it had been left for later on 2026-11-20). About 5,000 rows: names split by word, sex, the age and the date it was recorded turned into an estimated date of birth, phone, where they live, and the patient number kept as it is, with the counter set above the highest (`SCHEMA.md` §6). It is checked first, then loaded all at once. An imported patient has no ID number, and some no phone, which needs a reason the API does not have.
52. **Numbers given during a blackout:** a PO series the API never issues, accepted once each when a patient registered on paper is entered.
53. **Where a patient lives:** one optional line, which the API does not keep. Patient search returns it with the age, sex and patient number, so two patients with the same name and no phone or ID are told apart. Search also says whether a date of birth is estimated, so the age shows as "about"; today only the full record says so (`dobIsEstimated`).
54. **A cashier cannot ask for a payment to be reversed** (found reviewing these notes, 2026-12-08). Today finance reverses one directly (`POST /payments/{id}/reverse`), and never whoever took it. The walkthrough decided that the cashier asks, with a reason, and the request waits in Approvals (gap 32), where the in-charge, holding the role that approves (gap 47), or finance reverses it.

**Still open:**
- whether a patient who buys the rest of a medicine elsewhere needs a printed note of what is left: none at first (the owner, 2026-12-01);
- ~~whether the pilot has more than one pharmacy~~: one, and no main store (2026-12-03);
- ~~whether a returning patient with a paper file counts as new~~: the patient list is loaded, so everyone on it is a revisit (gap 51, 2026-12-07).

## Left out of the sketch, on purpose

Rows 4 to 7 of the mockup drew most of what follows on 2026-12-01, and the staff walked them through on 2026-12-03 and 04.

- Stores and administration: goods received, transfers, stock takes, adjustments, the controlled-drug register, prices, staff and invitations. Their screens come last (`../api/ROADMAP.md` §1), and they are not part of one patient's visit.
- Appointments beyond checking one in; refunds, credit notes and reversals; returns to the pharmacy; rejected specimens; break-glass on sensitive records. Each is a rarer path off one of these screens.
- M-Pesa in detail: the prompt to the patient's phone and the paybill match are shown as choices only.
- Left for later by the owner (2026-11-20): consumables billed item by item. The patient import was too, until 2026-12-07: it is now loaded before go-live (gap 51).
- Not needed for go-live: SHA, eTIMS, and a second person's sign-off when a shift closes.
