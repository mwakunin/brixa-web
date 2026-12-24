# The timed test

How to run the timed simplicity test on one laptop: new staff in each role do their daily tasks after one short training session, while someone watches and times them (`../api/SPEC.md` §7.9). **Wherever they get stuck is a defect** in the screens, not a failing of the person.

Decided on 2026-12-24: the test runs on the owner's laptop, one person at a time, with made-up patients. The production server comes later.

---

## 1. The plan for the day

- **One laptop, one person at a time.** A browser profile for each desk is signed in before anyone arrives. Between people, you switch windows; nobody signs in during the test.
- **Each role, in turn:** a short training session (at most 10 minutes) on the first patient in that desk's list, then the tasks on that role's cards, timed. The training session shows the desk once and names its main button, nothing more.
- **Every desk starts with its own work waiting.** The seed puts patients at each step of a visit, so nobody waits for another desk. Each step holds enough for the training session and **three people timed** in each role. Where a card names a patient, the three people have a card each, marked **A**, **B** and **C**, so nobody repeats what the one before already did. For a fourth person in a role, seed again between groups (section 3, "Starting again").
- **Order:** front desk, triage, doctor, lab, lab supervisor, pharmacy, cashier. Every desk has its own patients, with one exception: the lab supervisor needs the results the lab's people save, so the lab goes before the lab supervisor (section 5).
- **Made-up data only.** People type only what is on their cards. Nobody types a real patient's details, even to try something.
- **What the laptop cannot show:** M-Pesa (the laptop is not connected to Safaricom), the upright tablet layout, the hospital's own computers and network, and two people working at once. Those are tried on the production server before real patients go in.

---

## 2. The day before

1. **Update both repositories to `main`:** run `git pull` in `brixa-api` and in `brixa-web`.
2. **Build the staff app**, in `brixa-web`:

   ```sh
   pnpm build
   ```

   On this laptop a build takes 1 to 15 minutes. A build that seems stuck is usually the disk swapping, so let it finish.
3. **Download WHO's ICD-11 file (recommended).** Without it the doctor finds only the handful of diagnoses in the test sample (malaria, pneumonia, HIV), and a doctor who types anything else gets "No diagnosis by that name": the test set-up's fault, not the screen's. Download `https://icdcdn.who.int/static/releasefiles/2026-01/SimpleTabulation-ICD-11-MMS-en.zip` and unzip it, for example into `~/Downloads`.
4. **Print** the task cards (section 5), cut out one card per task, and print one timing sheet (section 6) for each person tested.
5. **Ask each person to come** at their role's time, with nothing to prepare.

---

## 3. The morning of the test

The seeded visits are that day's, so seed on the morning itself.

### Start afresh, in `brixa-api`

```sh
docker compose up -d --wait    # PostgreSQL and Redis, ready before going on
docker exec hospital-postgres-dev dropdb -U hospital --maintenance-db=postgres --force hospital_dev
docker exec hospital-postgres-dev createdb -U hospital hospital_dev
pnpm db:migrate
pnpm icd11:load ~/Downloads/SimpleTabulation-ICD-11-MMS-en.txt    # if you downloaded it
pnpm db:seed --test-day
```

The seed prints every account. Every password is `brixa-dev-password`.

### Start the two servers, each in its own terminal

```sh
# brixa-api
pnpm dev

# brixa-web
pnpm start
```

Open `http://localhost:3000` to check that the sign-in page shows.

### Sign in every desk's browser profile

In Chrome or Edge, make one profile per desk (the profile menu, then **Add**) and name it after the desk. In each one, open `http://localhost:3000` and sign in:

| Profile | Email | Then |
|---|---|---|
| Front desk | `frontdesk@sample-hospital.test` | |
| Triage | `triage@sample-hospital.test` | |
| Doctor | `doctor@sample-hospital.test` | Choose **General OPD** |
| Lab | `lab@sample-hospital.test` | |
| Lab supervisor | `labsupervisor@sample-hospital.test` | |
| Pharmacy | `pharmacy@sample-hospital.test` | |
| Cashier | `cashier@sample-hospital.test` | Her shift is already open |

- **The code** after the password: run `pnpm dev:code` in `brixa-api`. It changes every 30 seconds.
- **Pace:** sign in one profile every 10 seconds or so. The development API allows 10 sign-ins a minute; if it refuses, wait a minute.
- **Starting again** (for a second group) signs everyone out: sign each profile in again afterwards.

### Set up the laptop

- Plugged in, with sleep and the screensaver off, and notifications silenced.
- Cursor and other heavy programs closed: the laptop needs its memory.
- A mouse, if the staff use one at their desks.
- The browser at 100% zoom, in full screen (F11).

---

## 4. Watching and timing

**Before each task:** hand the person the card and let them read it. Say "start when you are ready". Start the stopwatch at their first click or keypress.

**Stop the stopwatch** when the screen confirms the task is done, whatever the desk: a message saying what was done (the patient in the next queue, **Collected**, **Saved for a second person to check**, **Verified**, **Prepared**, **Handed over to** the patient, the booking, the shift closed), or the receipt or slip shown. Where no message shows, the patient leaving the list is the stop.

**While they work:**
- Say nothing, and don't point. Watch the screen and their face.
- **Stuck** means any of these: they pause for more than about 10 seconds unsure what to do, they go the wrong way and come back, or they ask. Write down each time, on the timing sheet: **where** on the screen, **what they tried**, and whether they found their way alone.
- Help only when they ask twice, or after a minute stuck. Write down the help you gave.
- A slip (a wrong value typed, the wrong patient opened) is written down too, with whether they noticed.

**After each person:** ask two questions and write the answers down. "What was hard?" "What did you expect to find that wasn't there?"

**A stuck moment caused by the test set-up** (made-up data, no M-Pesa, the laptop) is marked "set-up", not counted as a defect.

### Afterwards

Put every stuck moment in one list, by desk. **A place where two or more people got stuck is a defect to fix before go-live.** One person alone is judged case by case. The times show which tasks are slow; there are no target times, so compare the people with one another.

---

## 5. The task cards

The first patient in each desk's list is from the plain seed: use them for the training session. The patients named below are the test's own (brixa-api `TEST_DAY`, in `src/dev/seed.ts`): change them together. A desk's list puts urgent patients first, then the oldest, so whoever is next is not always the next name on the card: give the card that matches the patient the person calls in.

### Front desk

**Training:** Wanjiru Gathoni, phone 0700 000 201, has been here before. Start her visit.

| Task | Person A | Person B | Person C |
|---|---|---|---|
| 1. A returning patient | "I have been here before. My name is Kevin Ochieng." Start his visit today. | "I came last year. My number is 0700 000 203." She is Purity Wangari. Start her visit today. | "I have been here before. My name is Hassan Abdi." Start his visit today. |
| 2. A new patient | Brenda Achola, female, born 12 March 1995, phone 0700 000 301, no ID card with her. Register her and start her visit. | Kelvin Mutai, male, born 2 August 1979, phone 0700 000 303, no ID card with him. Register him and start his visit. | Lydia Wairegi, female, born 7 November 1988, phone 0700 000 305, no ID card with her. Register her and start her visit. |
| 3. A new patient, a child | Zawadi Mutheu, a girl, born 2 May 2023, with her mother, whose phone is 0700 000 302. Register her and start her visit. | Baraka Odera, a boy, born 19 September 2021, with his father, whose phone is 0700 000 304. Register him and start his visit. | Neema Jelimo, a girl, born 30 January 2024, with her mother, whose phone is 0700 000 306. Register her and start her visit. |
| 4. A booking | Aminah Hassan's mother asks to book her at the Dental clinic next Monday. Book it. | Amina Wambui Karanja asks to be booked at the General OPD next Wednesday. Book it. | Peter Otieno asks to come back to the General OPD in two weeks. Book it. |

### Triage

Each card is the patient's readings. Give the one for whoever is called in. Send every patient to the **General OPD**.

| Patient | Complaint | Temperature | Pulse | Breathing | Blood pressure | Weight |
|---|---|---|---|---|---|---|
| Samuel Mutua (4) | Fever and not eating | 38.1 | 120 | 28 | | 16 kg |
| Esther Wanjiku (67) | Dizzy since morning | 36.9 | 76 | 18 | 146/88 | 70 kg |
| Nancy Mwende | Fever for two days | 37.9 | 88 | 18 | 118/76 | 64 kg |
| Collins Barasa | Cough and fever | 38.4 | 96 | 22 | 122/78 | 71 kg |
| Beatrice Moraa | Painful knees | 37.1 | 72 | 16 | 152/92 | 58 kg |
| Victor Kipchumba (6) | Fever since yesterday | 38.6 | 110 | 26 | | 20 kg |
| Fatuma Halake | Headache and fever | 38.0 | 90 | 20 | 128/82 | 76 kg |
| Kennedy Otiende | Chest pain on and off | 36.8 | 84 | 18 | 158/96 | 88 kg |
| Gladys Chepkemoi | Pain in the stomach | 37.3 | 82 | 18 | 110/70 | 60 kg |
| Samson Langat (9) | Cough for a week | 37.8 | 104 | 24 | | 27 kg |
| Anyone else, 12 or older | Fever for two days | 37.9 | 88 | 18 | 120/80 | 65 kg |
| Anyone else, under 12 | Fever and cough | 38.2 | 112 | 26 | | 18 kg |

The ten named patients are enough for the training session and three tasks each for three people. The last two cards are for patients the front desk sent on during the test.

| Task | Card |
|---|---|
| 1, 2, 3 | Call in the next patient, record their readings from their card, and send them to the General OPD. |

### Doctor

**Seeing a new patient** (Amina Njeri is the training patient):

| Patient | Card |
|---|---|
| Lilian Adhiambo, Joseph Nyaga, Sharon Chepngetich, Felix Wafula, and anyone else sent on from triage | Fever, headache and joint pains for two days. You suspect malaria. Write the complaint, record malaria as the diagnosis, not confirmed yet, and order a malaria test. |

**A patient back with results** (Mary Chebet is the training patient):

| Patient | Card |
|---|---|
| Eunice Nafula, Doris Akoth | Read the result. If the malaria test is positive: diagnosis malaria, and prescribe artemether/lumefantrine 20/120 mg, 4 tablets twice a day for 3 days. Then send her on. |
| Paul Kiprono, Michael Gitau | Read the result. If the malaria test is negative: prescribe paracetamol 500 mg, 2 tablets three times a day for 3 days, and ask him to come back if he is no better. Then send him on. |

| Task | Card |
|---|---|
| 1 | See the next new patient (the card above). |
| 2 | See the next patient back with results (the card above). |

### Lab

| Task | Card |
|---|---|
| 1. Collect | Collect the specimen from the next patient waiting, and label the tube with its lab number. (James Omondi is the training patient.) |
| 2. Enter results | Enter the results for the next specimen in the lab, from its card below. The supervisor is on duty today and checks results. |

Results cards:

| Patient | Malaria test | Blood count |
|---|---|---|
| Irene Kemunto | Negative | |
| George Maina | Positive | |
| Winnie Awuor | Negative | |
| Simon Kirui | Negative | Haemoglobin 11.2, white cells 7.5, platelets 210 |
| Anyone the tester collected from | Negative | Haemoglobin 13.0, white cells 6.0, platelets 250 |

### Lab supervisor

| Task | Card |
|---|---|
| 1, 2 | Check the next results waiting and verify them. (John Kariuki's are the training.) |

Six results wait at the start. Run the lab before the lab supervisor: the results the lab's three people save for checking make up the rest.

### Pharmacy

| Task | Card |
|---|---|
| 1. Prepare | Prepare the next prescription waiting. (Brian Kiplagat is the training patient.) |
| 2. Hand over | Hand over the next medicine prepared and paid for. |

Ruth Akinyi's medicine is prepared but **not paid for**. Use her only as a last, separate task: "Ruth Akinyi is at the window for her medicine." Margaret Wanjala, Charles Onyango, Susan Mumbua and Ian Macharia have paid.

### Cashier

The cashier's shift is already open, with 2,000 shillings in the drawer.

**Training:** Felix Wafula pays everything he owes, in cash, with the exact amount.

| Task | Person A | Person B | Person C |
|---|---|---|---|
| 1. Cash | Lilian Adhiambo pays everything she owes, in cash. She gives you 1,000 shillings. Give her the receipt. | Caroline Muthoni pays everything she owes, in cash. She gives you 1,000 shillings. Give her the receipt. | Irene Kemunto pays everything she owes, in cash. She gives you 2,000 shillings. Give her the receipt. |
| 2. Card | Joseph Nyaga pays everything he owes by card. The card slip number is 448812. | Erick Owino pays everything he owes by card. The card slip number is 448813. | George Maina pays everything he owes by card. The card slip number is 448814. |
| 3. Part payment | Sharon Chepngetich can pay only 200 shillings now, in cash. She will pay the rest later. | Diana Jeptoo can pay only 200 shillings now, in cash. She will pay the rest later. | Winnie Awuor can pay only 200 shillings now, in cash. She will pay the rest later. |
| 4. Closing (person C only) | | | It is the end of your shift. Count the drawer and close the shift. The observer tells you what the drawer holds. |

For task 4, tell them the 2,000 float plus the cash taken that day, from the day's cash receipts. A difference is fine: the screen records it. Closing ends the shift, so after task 4 nobody can take money until a shift is opened again.

---

## 6. The timing sheet

One per person. Copy the table for each task.

**Person:** ________________ **Role:** ________________ **Date:** ________________

| Task | Time (min:s) | Stuck: where, what they tried, found alone? | Help given | Slips |
|---|---|---|---|---|
| Training | (not timed) | | | |
| 1 | | | | |
| 2 | | | | |
| 3 | | | | |
| 4 | | | | |
| 5 | | | | |

**What was hard?**

**What did you expect to find that wasn't there?**
