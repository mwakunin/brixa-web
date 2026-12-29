# Staff walkthrough of the outpatient mockup

Step F2 (`CLAUDE.md` §1). The mockup was walked through desk by desk with the pilot's staff, following the walkthrough guide. What follows is what they said, in their words, and what was decided for each screen.

- **Date:** 2026-11-20
- **Who took part:** the front desk (who is also the cashier), triage, a clinician, the lab and the pharmacy

Staff are named by their role only. No staff member, patient or hospital is named here (`CLAUDE.md` §4.12).

There were two sessions. This first one walked boards 1 to 9. The second, on 2026-12-03 and 04, walked boards 10 to 23: see [Second walkthrough](#second-walkthrough-boards-10-to-23) below.

## What this session had to settle

| Question | Asked at | Answer |
|---|---|---|
| Do patients pay at each point, or once at the end? | Front desk, cashier | Both. A patient may pay first, or the lab and the pharmacy go ahead with a warning that the patient has not paid yet, as on the screens |
| Are consumables (gloves, syringes, dressings, cannulas) billed item by item? | Triage, consultation, lab, cashier | "Leave an option for both" (the triage nurse). Left for later by the owner (2026-11-20) |
| Does an administrator need a way to help staff who cannot open their email at work? | Sign in | No. Everyone can open their email at work, and resets are sent by email today |
| Gap 3: does the doctor need everything about the patient at once? | Consultation, back with results | At once: name, age, sex, vital signs, allergies and today's complaint, then the results when they are back. Earlier visits and old results can wait one more press, but a short "last visit" summary helps with chronic patients |
| Gap 4: does the pharmacy need product, stock and price on the waiting list? | Pharmacy | No, only when a prescription is opened. A small "low or out of stock" flag on the list is enough |
| Gap 5: does the nurse tell the patient the clinic's fee? | Triage | No: "the consultation at the doctor will determine cost" |
| Gap 6: does the doctor need the quantity while writing the dose? | Back with results | No. The clinician writes the drug, dose, frequency and days, and the pharmacy works out the quantity |

## Desk by desk

### 1 Sign in, and 2 Where are you working

- **Said:**
  - Everyone has an email address they can open at work.
  - Everyone has a smartphone that can hold an authenticator app.
  - Each person signs in as themselves, with no shared logins. A computer is shared with whoever takes over at the change of shift.
  - A forgotten password is reset today by a link sent to their email.
  - Nobody works at another facility, so nobody switches facilities.
- **Decision:** keep both screens as built.
  - Sign-in and the two-step code stay as they are. SMS codes are not needed.
  - Reset by email is enough. No administrator help is needed for staff who cannot open their email.
  - Nobody at the pilot will see the facility picker, because everyone works at one facility. It stays for staff who work at more than one.
  - A computer is shared at the change of shift, and staff said the person leaving signs out. No sign-out after the computer is left idle is needed for now.

### 3 Front desk, and 3b A new patient

- **Said:**
  - They search by name, ID number or phone number. They are sure it is the right person when two or three names match, and the phone number or the ID number.
  - "The cashier doesn't bill, the bill comes from the clinician."
  - "Front desk acts as cashier most times."
  - Emergencies: there is an emergency area, where a clinician attends to the patient and takes the first records. The front desk collects the patient's details after a while.
  - Almost every patient walks in, but appointments still need to be in the system.
  - Some patients do not carry an ID and cannot remember its number.
  - For a child, the ID is left blank, and sometimes the guardian's ID is recorded.
  - When they are not sure someone has been here before, they search the records, and register the patient afresh if nothing is found.
  - Returning patients have numbers on paper records only. The hospital will start afresh, with no old records brought in.
  - When patients pay: "both work". A patient can pay first, but the lab can also go ahead, with a warning that the patient has not paid yet, as on the screen. The same applies to the pharmacy.
  - Registering an emergency patient: the administrator decides who is given front desk rights to register, but ideally it is done on the front desk screen.
- **Decision:** keep both screens, with these changes:
  - The front desk and the cashier are usually the same person. That person holds both roles and must move between the two desks without signing out. The line "Nothing is paid here: the cashier bills what is done" is wrong for them.
  - Search already matches names, phone and ID number. Each result should show the ID number beside the phone, since that is what clerks check.
  - Emergencies are registered on the front desk screen, by whoever the administrator gives front desk rights, which may be someone in the emergency area. Keep the Emergency button. Someone who cannot say who they are is registered as an unidentified patient, and their details are filled in later.
  - Keep "Booked for today", even though appointments are few.
  - "Not carrying it today" fits patients without their ID. A child's record needs a place for the guardian's ID.
  - The warning that a patient may be registered already fits what clerks do today.
  - The pilot starts afresh, so bringing in patients from the old records is left for later (the owner, 2026-11-20).

### 4 Triage

- **Said:**
  - They take the usual vital signs, the same as on the screen.
  - Emergencies come first; otherwise the nurse judges from the patient's state and condition.
  - Allergies are recorded both at triage and by the doctor.
  - The nurse does not tell the patient the clinic's fee: "the consultation at the doctor will determine cost". The doctor can waive the fee, or make it a free visit.
  - Consumables used on a patient: "leave an option for both", charged item by item or not.
- **Decision:** keep, with these changes:
  - The fee comes off the clinic buttons, which settles gap 5 with no change to the API.
  - The vital signs and the three levels of how soon (emergency, urgent, routine) stay as they are, with no scoring.
  - The consultation screen must let the doctor record an allergy too, not only show one.
  - The doctor looks first at the complaint from triage, so triage records today's complaint in a few words.
  - The doctor waives the fee or makes a visit free. How that is recorded was settled at desk 5 and after the session.

### 5 Consultation

- **Said:**
  - They search for diagnoses by name.
  - The fee is waived there and then when a patient cannot pay. The doctor tells the front desk or the cashier, who waives it with approval.
  - That approval is given by word of mouth today.
  - Yes, they want to see each test's price as they order it.
  - Questions 1 to 3 were answered at desk 7, below.
- **Decision:** keep, with these changes:
  - Diagnoses are found by name, as drawn. Doctors are not shown the codes.
  - Each test shows its price, as drawn. The price comes from the price list (`GET /billable-items`, through the test's `billableItemId`), so no change to the API is needed.
  - Remove the total ("KES 1,100"), because the screens never add up money. Show a total only if the API returns one.
  - Waivers already fit the API, with no change. The doctor tells the cashier. The cashier asks for the waiver on the finished bill, with a reason, and the finance manager or the administrator approves it in the app. What changes for staff is that the approval is recorded instead of given by word of mouth.

### 6 Lab

- **Said:**
  - The lab technologist or technician checks a result, and the lab in-charge reviews it. "But here it is often the same single person who ran the test."
  - "That person runs, verifies and releases the result, so keep an audit trail rather than requiring a second approver."
  - Specimens are labelled mostly by hand, with the patient's name and the lab number.
  - For a critical result, the lab person phones or walks to the clinician or the nurse in charge straight away, and records who was told and when. "A critical flag plus a call log covers this."
  - Results go back mostly on paper, as a result slip or on the request form, carried back by the patient. "The system should be able to let the doctor see."
  - Yes, they get patients sent by an outside doctor, with that doctor's request.
- **Decision:** keep, with these changes, none of which needs the API to change:
  - **One person finishes a result.** Releasing a result alone, with a reason, is allowed at any time, not only at night. The person, the time and the reason are recorded and printed on the report as "released unverified". The result reaches the clinician, and the patient rejoins the clinic's queue, as soon as it is released. The screen makes releasing an ordinary button, not a night-duty exception. The person gives the reason each time, with one press for "Alone on duty" or by typing another. It is never filled in for them, so the report never prints a reason that was not so.
  - **The lab in-charge reviews later.** A second lab member verifies a released result when one is there, which is the in-charge's review. Nothing waits on it. Verifying your own result stays refused, so "verified" always means a second person checked.
  - **Labels:** the lab number is shown large when the specimen is taken, for writing on the tube. No label printing.
  - **Critical results:** as the API already works, a critical result is not released until who was told, how and when is recorded. The mockup does not draw this step yet.
  - **Results on paper and on screen:** once released, the lab prints the numbered lab report as the result slip, and the doctor sees the results on screen.
  - **Patients sent by an outside doctor:** the API already serves them, on a visit that joins no queue, with the outside requester's name and facility. The mockup has no screen for this yet. It belongs on the front desk, where they register and pay, and the lab can do it too.

### 7 Back with results

- **Said:**
  - They look first at the complaint and the vital signs from triage (temperature, blood pressure, weight), then at the lab results if they are back.
  - On the screen at once: name, age, sex, vital signs, allergies and today's complaint. "Earlier visits and old results can wait one more press, but a quick 'last visit' summary helps with chronic patients."
  - Notes: "light headings with a free-text box under each".
  - The patient usually comes back to the same clinician on the same day. "The patient goes back to the queue, or the clinician is called when results are ready."
  - "The clinician writes the drug, dose, frequency and days. The total quantity is worked out by the pharmacy."
  - "The pharmacy dispenses it, based on the clinician's dose and duration and on stock. The pharmacy adjusts it if stock is short."
  - Results released by one person without a second check: "Yes, mostly. In a small lab the person who ran the test is the only one who can check it, so clinicians act on it."
- **Decision:** keep both doctor's screens, with these changes:
  - **Gap 6 is settled with no change to the API.** Remove "To give 24 tablets" from the doctor's screen. The API works out the quantity after the prescription is written, as now, and the pharmacy sees it. The pharmacy may give less when stock is short, and the API already marks the rest not supplied.
  - **Gap 3:** the first view holds name, age, sex, vital signs, allergies and today's complaint, and the results when they are back, beside the doctor's own note, diagnoses and orders. Earlier visits and old results come on one more press. A short "last visit" summary is new.
  - **Today's complaint comes from triage.** The triage screen has no place for it yet (see the triage decision).
  - **Notes** keep the four light headings, each with a free-text box. These are the API's sections (presenting complaint, history, examination, plan).
  - **Results that one person released** are acted on, which confirms the lab's decision.
  - **Back to the same clinician:** the patient rejoins the clinic's queue, as now. Each clinician's list of results to review tells them whose results are back.

### 8 Pharmacy

- **Said:**
  - The pharmacist picks from what is in stock, usually the cheapest or the brand the facility normally buys. They follow any brand the prescriber specified, and for cash payers the patient's preference matters.
  - Stock and price are needed "only when opening a prescription. Showing stock and price beside every medicine on the list is clutter, so a small 'low or out of stock' flag on the list is enough."
  - When stock is short: "we give what is available, record the partial dispense, and tell the patient to buy the balance elsewhere. The system should support a partial dispense with the balance noted."
  - Patients often ask the price first, then decide whether to buy everything or part of it. "So the API should return a total cost estimate before dispensing and not leave the screen to work it out."
  - "For cash patients, they pay first, then receive the drugs. The usual flow is the pharmacy quoting a price, the cashier updating payment, and then dispensing."
- **Decision:** keep, with these changes:
  - **Choosing the product:** opening a prescription lists the products that can fill each medicine, with what is on the shelf and the price of one unit. The pharmacist chooses. A brand the prescriber wants goes in the prescription's instructions, which the API already has and the pharmacy screen shows.
  - **Gap 4 is settled smaller than asked:** the waiting list carries no product choices, only a "low or out of stock" flag. Stock levels are the API's to work out, so the flag needs a small addition to the worklist (brixa-api).
  - **Giving part:** already in the API. The pharmacy gives what there is, and the medicine stays on the list showing what has been given. The rest is then marked not supplied, "buying elsewhere" or "out of stock".
  - **A quote before preparing is new in the API:** the price of each line and the total, for the products and quantities chosen, before any stock is taken or anything is charged. The screen never works it out. Remove "On her bill KES 600" from the mockup until the quote gives it.
  - **Pay first:**
    1. The pharmacy quotes the price.
    2. The patient decides how much to take.
    3. The pharmacy prepares that much, which sets the stock aside and raises its charge.
    4. The patient pays at the cashier, who puts the charge on a bill as they pay.
    5. The pharmacy hands over.
    - A patient who never comes to pay has the preparation cancelled, which puts the stock back and cancels the charge. The API does this only while the preparation is not on a bill yet.
    - Once it is on a bill, cancelling is refused. Today the medicine would have to be handed over and taken back as a return, credited with a credit note (and refunded, if paid). Which path the screens offer is still open.
    - Handing over unpaid stays a warning, not a block, as at the lab.
  - Whether the patient needs a printed note of the balance to buy elsewhere is still open.

### 9 Cashier

- **Said:**
  - Patients pay by M-Pesa, and by SHA once it is active.
  - M-Pesa: "for now paybill, but yes, both will be very helpful" (the paybill and a prompt to the patient's phone).
  - A receipt shows the facility's name and address, a receipt number, the date and time, the patient's name and number, the services or items with their amounts, the total, the payment method and the cashier's name. One receipt per payment, even when a patient pays several times in one visit. "Keep a running balance if they pay in parts."
  - Closing the till: the cashier counts the cash and reconciles it against the system's total for the shift. M-Pesa is matched to the transaction list. A second person (the in-charge or the accountant) often counts or signs off, "but he or she may close alone too".
  - Waivers: "the in-charge or administrator approves, not the finance manager on their own screen". Approval happens in person or by a quick phone call.
  - No KRA eTIMS for now.
- **Decision:** keep, with these changes:
  - **How to pay:** M-Pesa comes first among the choices, paybill before prompt. Both are in the API already, and cash and card stay. SHA waits for the API's SHA work, after go-live.
  - **One receipt per payment, with what is still owed:** already in the API. A payment on a bill prints what was applied and what the bill still owes.
  - **The receipt needs three things it lacks (brixa-api):** the facility's address (it prints the name, KMHFR code and county), the services or items paid for with their amounts (it prints the bill's number), and the cashier's name.
  - **Closing alone:** already in the API. The cashier closes their own shift with the cash counted, and the system works out what should be there and the difference. Both show only once the shift is closed, so the count is the cashier's own and not copied (the owner, 2026-12-29). M-Pesa is not in the drawer, and is matched on the M-Pesa list. A second person's sign-off is not needed for go-live.
  - **Who approves a waiver:** the in-charge, given the role that approves, which is the finance manager or the administrator. How they approve is a decision for the owner: on their own screen, as the API requires now, or recorded by the cashier after a phone call.
  - eTIMS is not needed for now.

### Questions for everyone

- **Said:**
  - Each desk has a desktop. It is shared only with the reliever, one person at a time, never two at once.
  - The network drops during blackouts. Staff asked whether the app will work offline (a PWA).
  - The triage nurse may also see patients in a clinic. The administrator gives the rights.
  - English on the screen is fine.
  - Staff are happy with the screens. Anything else needed will be worked on later.

## What they do today that no screen shows

Nothing was named. Staff were content with the screens and will raise anything missing later.

## Decided after the session (the owner, 2026-11-20)

- **Waivers are approved in the app, without holding the patient.** The cashier asks for the waiver with the reason, and the patient goes on. The in-charge, given the role that approves, approves from a list of waivers waiting, the same day. A phone call may still prompt them. The visit stays open until the waiver is decided.
- **Gap 3: add one read for the consultation**, in brixa-api.
- **Today's complaint is recorded at triage.** The nurse writes it today.

## Second walkthrough: boards 10 to 23

The boards drawn after the first session, for the rarer paths off the desks, money put right, stores and administration (rows 4 to 7 of the mockup), walked through with the staff by the owner, who relayed what they said.

- **Dates:** 2026-12-03 and 2026-12-04, in two sittings
- **Who took part:** every role the guide named: the lab, clinicians, triage, the front desk and cashier, the pharmacist, the in-charge and the administrator
- **Not at hand yet:** the blank MOH 705A, 705B and 717 forms, the price list and a page of the controlled-drug register. What depends on them is settled when they come.
- **Decided:** by the owner on 2026-12-07, taking the recommendation on every open point.

Every board was kept. Board 17, moving stock between stores, is not needed: the pilot has one pharmacy and no main store.

### What this session had to settle

The API gaps the sketch found (`docs/outpatient-journey.md`, gaps 30 to 36):

| Gap | Question | Answer |
|---|---|---|
| 30 | How does the lab find a result to correct? | By the lab number first, which the lab works from. Then by the patient: the name with the age, or the patient number. Most corrections come within the hour or the same day, but a quality check or a review finds some later, so not only today's |
| 32 | Who asked, on each request to decide? | Each request names who asked, and the patient where there is one. One Approvals list, filtered by type, and who approves depends on the type (board 14) |
| 33 | How does the opening stock go in? | Counted onto a sheet just before go-live (item, batch, expiry, quantity, cost) and loaded once. About 100 to 200 items, with their cost known |
| 34 | Which reports come first? | The cashier's takings, on day one. The MOH returns, the month's revenue and the month's stock within the first month (board 23) |
| 35 | How is a payment found? | By the receipt number, which is exact; by the M-Pesa code, which is how mobile payments are traced; or by the patient, with a date or the patient number, since names repeat |
| 36 | Does marking a result read take a note? | Yes: optional for a normal result, required for an abnormal or critical one. Only on the list of results to review, for patients who went home, not on board 7 |

### 10 Correct a result already sent, and 10b Reject a specimen

- **Said:**
  - An error is found when the lab person re-checks an entry, when the clinician queries a result that does not fit the patient, or later, by a quality check, a repeat test or a reviewer. Whoever made or found the error tells the clinician directly.
  - "Allow a solo correction, but require a reason, and keep the original result, the user and the time. Always alert the clinician on every correction. Flag solo corrections for the lab in-charge to review later."
  - Rejection reasons used often: haemolysed, clotted, too little, wrong container, mislabelled or unlabelled. Leaked and too old are real but rarely recorded. Missing: the sample does not match the request, no request form, lipaemic or icteric, contaminated, not fasting or taken at the wrong time.
  - The lab person phones the patient, on the number from registration or the request form. When they cannot reach the patient, the clinician, a nurse or the front desk calls.
  - The lab person draws blood, a nurse sometimes. Patients give urine, stool and sputum.
- **Decision:** keep both, with these changes:
  - **Finding the result (gap 30):** by the lab number, the name with the age, or the patient number, from any day.
  - **Correcting alone** is allowed with a reason, as releasing alone is. The first result stays, with who and when.
  - **The clinician is told of every correction,** by whoever corrected it, directly, as today. There is no alert in the app. A corrected result is already a new one to review in the API, so it returns to the clinician's results to review, which keeps the record; the list must say it was corrected.
  - **Solo corrections are reviewed later** by the lab in-charge, as a second lab member verifies a result released alone.
  - **Five reasons are added** to rejecting a specimen (brixa-api): request mismatch, no request form, lipaemic or icteric, contaminated, not fasting or wrong timing. "Other" already takes a note. Leaked and too old stay, last.
  - **The board shows the patient's phone number**, and says who else to ask when nobody answers.
  - **A sample a nurse drew** is just received. Nothing records who drew it.

### 11 Results to review, 11b Cancel a test or a prescription, 11c Open a private record

- **Said:**
  - Results that come back after the patient went home are read by the ordering clinician, or whoever is on duty: the clinician or clinical officer on shift, or the clinic in-charge. The lab often tells them, and the patient is called back if the result matters.
  - A note when marking read: "optional for normal results, required for abnormal or critical ones".
  - Orders are cancelled for the wrong test, drug or patient, a duplicate, a patient who cannot pay, refuses or leaves, a diagnosis that changed, or a drug out of stock. The clinician usually tells the lab or the pharmacy. The patient often still holds the paper, so it is crossed out, taken back or the patient is told to ignore it.
  - Prescription reasons beyond the four drawn: out of stock or switched, duplicate, wrong patient, cannot afford it ("often the real reason, though people say declined"), diagnosis changed or no longer needed, an interaction or contraindication, other.
  - Test reasons: wrong test, wrong patient, duplicate, patient declined or cannot pay, no longer needed, sample not obtainable.
  - Also kept private in practice: STIs and TB, family planning and reproductive health, post-abortion care, substance use, child abuse, and the records of staff, relatives and known people, "because curiosity is the main leak".
  - Any clinician on duty who is treating the patient opens a private record in an emergency, for the visit or about 2 to 4 hours, renewed with a new reason, and closed with the visit.
  - The clinic in-charge reviews each opening within a working day, sees a summary to spot patterns, and is told at once of anything suspicious: a non-clinical role, a staff member's or a known person's record, or no reason.
- **Decision:** keep all three, with these changes:
  - **Results to review:** everyone's list comes first, since whoever is on duty reads. Marking read takes a note, required for an abnormal or critical result (gap 36).
  - **Cancelling:** the reasons above are the screen's choices, one press each, with text for "other". The API already takes a reason as text, so it needs no change. The screen tells the clinician to take back or cross out the paper.
  - **Private categories (brixa-api):**
    - STIs and TB join HIV;
    - child abuse joins GBV;
    - substance use joins mental health;
    - reproductive health is a new category: family planning, post-abortion care and pregnancy-related care;
    - a staff member's, relative's or known person's record is locked as a whole patient, opened by breaking the glass.
  - **How long it stays open (brixa-api):** until the visit closes or for 4 hours, whichever comes first, renewed with a new reason. It is 12 hours in the API today.
  - **Who reviews:** the clinic in-charge, each opening within a working day, from Approvals, with a summary by person. An opening of a locked staff or known person's record is shown at once.

### 12 Correct a patient's details, 12b Book an appointment, 12c A patient who left

- **Said:**
  - The front desk corrects details, on the patient's word or an ID. Nobody checks.
  - A patient registered twice happens "a bit often when busy". On paper, the older file is kept, the newer one's papers move into it, and its number is crossed out "merged into" the older. The file with more history is kept if the older one is nearly empty.
  - The doctor says "come back in X days" and writes the date on the file. The front desk notes it in a diary.
  - Texts: yes, once Africa's Talking is on. Ask once, record yes or no, and check the phone number, since wrong numbers are common.
  - A missed review goes unnoticed today. Wanted: a daily list of missed reviews, after a few days' grace, chronic and high-risk patients first, with what came of each call (will come, not reachable, moved, died, transferred).
  - A patient who left unseen is found by whoever calls them, at triage or the clinic. Their line is left in the register, and the next day starts a fresh page.
  - Wanted at closing: a list of open visits, the ones who left closed in one step with that reason, unfinished work flagged, and old visits closed by themselves after about 24 hours.
- **Decision:** keep all three, with these changes:
  - **Registered twice, on day one:** the front desk marks a record as the same person as another, searches lead to the record kept, and the administrator gets a list of them (brixa-api).
  - **Joining the two records** comes within the first month after go-live, by the administrator, keeping the older file unless it is nearly empty (brixa-api).
  - **The doctor books the review** from the consultation: "Review in" a number of days or a date, at the same clinic. A review is booked by date only, since clinics are first come, first served. The front desk checks the phone number and the answer about texts. The API already lets a doctor book.
  - **Missed reviews**, with what came of each call, come within the first month (brixa-api).
  - **Left without being seen:** triage and the clinician mark it from their own queues, as the front desk can. Marking one already called in needs the API to allow it (it takes waiting patients out today).
  - **At closing, on day one:** a list of the visits still open, those who left closed in one step, unfinished work flagged, and a visit with nothing unfinished closed after 24 hours, marked "auto-closed" (brixa-api).

### 13 Put a payment or a charge right, and 13b Pay a refund

- **Said:**
  - The cashier who took a payment puts it right today, crossing out the entry or writing a new receipt.
  - A charge added by mistake is removed by whoever added it, before anything is done or paid. A waiver is approved by the in-charge or administrator, and the doctor can ask for one. After payment, only the in-charge or finance reverses it or issues a credit note. "The cashier should not remove charges alone."
  - The cashier pays a refund out after approval. The patient signs a voucher: date, name, amount, reason, signature. Cash from the drawer is right.
- **Decision:** keep both, with these changes:
  - **Finding a payment (gap 35):** by receipt number, M-Pesa code, or patient (brixa-api).
  - **Nobody reverses a payment they took.** The cashier asks, and the in-charge or finance reverses it from Approvals, as decided above. The API already refuses a reversal by whoever took the payment; the cashier's request, and the in-charge reversing it, are gap 54 in `docs/outpatient-journey.md`.
  - **A doctor asking for a waiver** comes later. Until then the doctor tells the cashier, who asks.
  - **The refund slip** prints the date, the patient, the amount, the reason and a line for the patient's signature. A refund names its patient (gap 32).

### 14 Approvals

- **Said:**
  - One list is better for the in-charge, with filters by type.
  - Who approves depends on the type:
    - a waiver: the in-charge or administrator;
    - refunds, credit notes and write-offs: finance where there is one, otherwise the in-charge;
    - prices: finance proposes, the in-charge or the owner approves;
    - stock: the pharmacist proposes, the in-charge or finance approves, "whoever counts stock shouldn't be the only one to write it off".
  - At night the in-charge approves by phone, or the senior person on duty decides.
  - When the in-charge is away, a deputy is named in advance: the senior clinical officer, the nurse in charge or the owner. The owner approves from a phone if nobody is on site. The in-charge sees what was decided while away.
- **Decision:** keep, replacing the Waivers screen (9b):
  - **One list (gap 32):** each request says who asked, and the patient where there is one. Each approver sees the types they may decide, by role, and never their own.
  - **At night,** waivers are decided by whoever holds the approver role, which the in-charge gives the senior on duty. Everything else waits for the morning. No approval given by phone is typed in by someone else.
  - **A deputy** is given the approver role in advance, from a date until a date, and it ends by itself (brixa-api).
  - **Approvals works on a phone,** for the owner. It is the only screen made for one; every other desk stays desktop and tablet.
  - **Decided:** the list keeps who decided each request and when, so the in-charge can look back over the days away.

### 15 Stock, 16 Receive a delivery, 18 Count, 19 Write off

- **Said:**
  - One pharmacy, no main store.
  - Running low is noticed by eye and on the stock card, or stock is reordered on a fixed cycle. 90 days ahead is the right warning for expiry.
  - The pharmacist receives a delivery, usually with a second person checking (a nurse, the in-charge or the accountant). Packs and loose units both come in. Short-dated stock is sent back or replaced, or taken and given out first.
  - Counts: shelf by shelf for fast movers, controlled drugs and costly items, weekly or monthly; the whole store once or twice a year, or when the in-charge or an auditor asks. The pharmacist counts and a second person checks. A full count may close the pharmacy for part of a day, or be done after hours; a shelf count does not.
  - A write-off is signed by the pharmacist and the in-charge. Expired drugs are listed (item, batch, expiry, quantity, value, reason, date, method) and destroyed, with the pharmacist's, the in-charge's and a witness's signatures.
- **Decision:** keep, with these changes:
  - **One store:** no store to choose, and nothing "on its way" from a main store. Deliveries go straight into the pharmacy.
  - **Opening stock (gap 33):** counted onto a sheet and loaded once by us (brixa-api).
  - **A delivery records who checked it,** chosen from the staff (brixa-api).
  - **Counting:** the whole store or a shelf, as the API already does. The count stays blind: what is on the shelf is typed, and the book figure shows once it is submitted, so it cannot be copied. The checker approves the differences or sends them back, and a recount of those items is a shelf count. Nothing is scheduled.
  - **An approved write-off prints the disposal form,** filled in, with blank lines for the date, the method and the three signatures.

### 20 The controlled-drug register

- **Said:**
  - Controlled at the pilot: diazepam, phenobarbital, pethidine, codeine products and tramadol, morphine, midazolam and ketamine. "Let the pharmacist flag any item as controlled, with a starter list the site can edit."
  - The paper register: a page per drug, strength and form; the date and time of each entry; a running balance; receipts with the supplier, delivery note, batch and quantity; issues with the patient, prescriber, quantity and department; the issuer's and a witness's signatures; wastage with a witness; returns, breakages and disposals; counts against the book; numbered, bound pages.
  - The pharmacist or the nurse in charge of the cupboard counts, with a witness.
  - Wanted: a print view like the paper register, the screen being the working record and the print the inspection copy.
- **Decision:** keep, with these changes:
  - **Which drugs:** the national schedules are the starting list. The pharmacist can add an item, never remove a scheduled one (brixa-api).
  - **A witness,** chosen from the staff, on each controlled issue, count and disposal (brixa-api). This changes the pharmacy's hand-over for a controlled drug.
  - **Wastage** comes with the nurse's part, after go-live: there are no controlled injections on day one.
  - **A print view per drug,** laid out like the paper register.

### 21 Staff and roles, and 22 Prices

- **Said:**
  - The administrator, the in-charge or the owner invites. The person sets their own password. On the last day, today, often nothing formal happens, and a login can stay open for weeks.
  - The treating team for a service sees its private records: for HIV and TB, the clinician, the nurse or counsellor, the pharmacist for ARVs and the lab for its tests; similarly for mental health, GBV and reproductive health.
  - Fees change once or twice a year, drugs whenever the supplier's price does, and SHA-linked prices with the tariff. The price list is on a spreadsheet.
- **Decision:** keep both, with these changes:
  - **Invitations** go by email on day one, by text once Africa's Talking is on. Ending access on the last day is already in the API.
  - **The price list** is loaded once from the spreadsheet before go-live, as the opening stock is. Changes then go through Approvals.

### 23 Reports

- **Said:**
  - Every day:
    - the cashier's takings: by service (consultation, procedures, pharmacy, lab, clinic services, inpatient) and by method, with refunds, waivers, and the cash expected against the cash counted;
    - the visits, new and revisit;
    - low stock, stock-outs and near expiry;
    - results not reviewed, approvals waiting and visits still open at closing.
  - Every month:
    - MOH 705A and 705B: diagnoses by age and sex, under and over five;
    - MOH 717: visits and services;
    - revenue by service and method;
    - stock: opening and closing balances, receipts, issues, write-offs and value.
  - Other MOH returns (lab, MCH, HIV) may apply, to be settled when the forms come.
  - The nurse or clinical officer in charge, or the in-charge, fills in the MOH forms. The hardest parts are tallying diagnoses by age and sex, several diagnoses in one visit, new against revisit, and totals that do not agree.
  - A patient is "new" at their first visit ever.
- **Decision:** keep, with these changes:
  - **Day one (gap 34):** the cashier's takings, by service and method, with refunds and waivers (brixa-api). The cash counted against what was expected is the shift's close already. Stock alerts and the lists of open items exist already.
  - **Within the first month:** MOH 705A, 705B and 717, the month's revenue and stock, and the day's visits. The paper tally runs alongside until then.
  - **Counting diagnoses:** each diagnosis the visit ended with, principal and secondary, provisional too, once per visit. Age is taken on the visit's date.
  - **New or revisit:** new at a patient's first visit ever.
  - **When the forms come:** each MOH condition is matched to its diagnosis codes once, and a clinician checks the matching. The other returns are settled then.
  - **Totals agree** because every report counts the same records. Each shows its own cross-check.
  - SHA and insurance appear with claims, and inpatient with the inpatient screens, both later.

### Questions for everyone

- **Put right on paper, that no screen showed:**
  - the queue order, when an emergency or an elderly patient is moved up;
  - informal waivers and part payments ("balance Friday");
  - counts and stock changes written on the stock cards.
- **Never needed:**
  - a second person required on every correction, count or release, at a Level 3 site;
  - barcodes and printed sample labels at small sites;
  - fixed appointment times: clinics are first come, first served;
  - long required fields and reason pop-ups on routine actions;
  - blind counts and shelf counts on a fixed schedule;
  - purchase orders, since the pharmacist buys from the supplier by phone.
- **Power and the internet:** they go for hours only once in a while.
- **Decision:**
  - **Moving a patient up** works already: triage calls in any waiting patient, and its priority orders the clinic's queue.
  - **"Balance Friday":** the cashier adds a short note with a date to what is owed, and the front desk sees it with the money owed. Within the first month (brixa-api).
  - **Stock cards** are kept alongside for the first month, then dropped once a count shows the two agree.
  - **The pilot is Level 4,** so the second person stays where it was decided: the count's checker and the controlled-drug witness. For a Level 3 site, it can become a setting.
  - **Nothing on the never-needed list is built:** the lab number is written on the tube, appointments are booked by date, and deliveries are recorded as they come.
  - **A reason is one press,** from a list, with typing only for "other", and routine actions ask for none. This goes on the Rules board (board 0).
  - **Outages:** paper records for now. Before go-live: a second internet line that takes over when the first drops, a UPS for the router and for the front desk's and cashier's computers, and a restore of the backups tested. Working offline comes with P6.

### Day one, and what waits a month

- **Day one:**
  - registration and the queue, consultation and notes, lab orders and results, prescribing and dispensing, billing, receipts and the till's close (built);
  - the price list, the opening stock and the patient list, loaded;
  - staff logins and roles;
  - private records, breaking the glass and its review;
  - the cashier's takings report;
  - everything else on boards 10 to 23, except board 17 (not needed) and what is listed below as waiting.
- **Within the first month:** the MOH 705 and 717 returns, the month's revenue and stock, the day's visits, joining records of a patient registered twice, missed reviews, the "balance Friday" note.
- **After go-live, with no date yet:** SMS reminders and invitations by text (once Africa's Talking is on), licence expiry reminders, reorder suggestions, expiry alerts beyond the list, KHIS export, a doctor asking for a waiver, wastage of controlled drugs.
- **Licences:** the API already refuses clinical work once a licence has lapsed, so the expiry dates entered at set-up must be right, or someone is locked out on day one.

### Decided after the session (the owner, 2026-12-07)

- **The patient list is loaded before go-live,** where 2026-11-20 had decided to start afresh. It is a spreadsheet of about 5,000 patients, everyone with a paper file:
  - **names** in one column, first name first. The first word is the first name, the last word the last name, and any between are middle names. Most have two. A row with one name is listed by the check, to be fixed before loading;
  - **sex**;
  - **age**, as recorded when they came in, and **the date they came in**. The date of birth is worked out from the age on that date, marked estimated, and is at most a year off;
  - **phone**;
  - **the patient number**, kept as it is. New patients' numbers continue above the highest;
  - **where they live**, one optional line, kept for new patients too: it tells apart patients with the same name, and helps trace a missed review.
  - Nobody owes money, so no balances or deposits come over.
  - The list has no ID numbers, and some rows have no phone. The front desk fills them in at the patient's first visit. Until then, two patients with the same name are told apart by the age, the sex and where they live, which every search result shows: the clerk asks. An age worked out from an estimated date of birth may be a year out, so the search shows it as one ("about 34").
  - If those still do not tell two patients apart, the clerk asks for the patient's card or OP number, then has the paper file found. The clerk never picks one by guessing.
  - The list is checked first, which lists every bad row and likely duplicates, then loaded all at once or not at all, as the item list is. It is real patient data, so it is loaded on the live system only, never in development, the repository or a test.
- **New or revisit:** everyone on the list is a revisit at their first visit, and anyone else is new. Nobody is asked.
- **Numbers during a blackout:** nobody knows the next number while the system is down, so new patients registered on paper take numbers from a pre-printed series, PO0001 onwards. They are entered afterwards with that number, which stays theirs. The system never gives out a PO number itself, and accepts each one once.

### Still open

- **Visits written on paper during an outage:** how they are entered afterwards, with their real time. New patients' numbers are settled (PO, above).
