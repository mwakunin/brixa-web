# Starting a new hospital on Brixa HMIS

This guide takes a hospital from nothing to its first patient, in order. It is for two people:

- **Brixa support**, who adds the hospital and stays on hand.
- **The hospital's administrator**, who sets it up and invites everyone else.

Words in **bold** are the ones on the screen. Every name, number and price here is made up.

## The steps at a glance

| Step | What happens | Who does it | Where |
|---|---|---|---|
| 1 | Add the hospital and invite its administrator | Brixa support | Hospitals |
| 2 | Accept the invitation and set up sign-in | Administrator | The link in the email |
| 3 | Set up the hospital, its clinics and its pharmacy store | Administrator | Setup |
| 4 | Invite the staff, starting with whoever will approve the prices | Administrator | Staff |
| 5 | Load the item list, with prices | Administrator | Load the sheets |
| 6 | Approve the prices | Finance manager, or a second administrator | Approvals |
| 7 | Choose each clinic's consultation fee | Administrator | Setup |
| 8 | Set up each lab test | Lab supervisor, or the administrator | Lab tests |
| 9 | Connect M-Pesa, if the hospital takes it, and check bank payments | Administrator, finance | Setup, Money |
| 10 | Load the patient list, once | Administrator | Load the sheets |
| 11 | Load the opening stock, once, just before opening | Administrator | Load the sheets |
| 12 | Check everything, then open | Everyone | Each person's desk |

The order matters in three places:

- **Someone must be able to approve the prices before you load them.** Whoever loads the item list cannot approve its prices.
- **The item list comes before the opening stock.** Stock can only be loaded for items on the list.
- **The opening stock comes last.** Once any stock has come in, it can no longer be loaded.

## What to have ready

Collect these first. Missing licence numbers and unfinished sheets are what hold a hospital up.

**For Brixa support to add the hospital:**

- the hospital's name, exactly as it should print at the top of receipts
- its KMHFR code (its code in the Kenya Master Health Facility Registry) and its KEPH level, 1 to 6
- its county, if known
- the administrator's full name and an email address they can open
- if the hospital uses paper registers: the highest outpatient and inpatient numbers given so far

**For the administrator to set it up:**

- the phone number patients should call, and the address to print on receipts
- the list of clinics, and the consultation fee at each
- for each member of staff: full name, their own email address, and what they do
- for each clinical member of staff: licence number and the last day it is valid
- the lab's own list of tests: for each, what is taken from the patient, what is measured and in which unit, the usual ranges by sex and age, and the limits it treats as critical
- the three sheets, described in [The three sheets](#the-three-sheets)
- if the hospital takes M-Pesa: its paybill number, and the consumer key, consumer secret and passkey for it from Safaricom's Daraja portal. The paybill must be this hospital's alone. **Start on these early: Safaricom gives them out, not Brixa**

**For each person:** a phone with an authenticator app, such as Google Authenticator or Microsoft Authenticator. Everyone signs in as themselves. Nobody shares an account.

## Before the first hospital

This is done once for the whole system, by whoever runs the server. The commands are in `docs/deployment.md`, in the `brixa-api` repository.

- **Create an account for each person in Brixa support** (section 6, step 9). The command prints the password once.
- **Load the drug list and the diagnosis list** (section 3). Without them, nothing can be prescribed and no diagnosis can be recorded.

## The steps

### 1. Add the hospital

*Brixa support, on Hospitals*

1. Sign in. Hospitals opens.
2. Under **Add a hospital**, type the hospital's name, KMHFR code, county and level.
3. Type the first administrator's full name and email.
4. Look at **Patient numbers**. A new hospital can leave them as they are. One moving from paper types the letters its own numbers begin with, for outpatients and for inpatients, and the next number after the highest it has used: if the last outpatient was MR4210, type MR and 4211. If the letters are left as OP, patients loaded from paper keep their MR numbers but new ones are given OP.
5. **Check the patient numbers, letters and all.** Once the hospital is added, they cannot be changed. The rest can be corrected here later.
6. Press **Add the hospital and invite its administrator**.

The administrator is emailed a link that works for 7 days. Until they join, the hospital's row says who it is waiting for.

### 2. Accept the invitation

*The administrator first. Everyone invited later does the same.*

1. Open the link in the email.
2. Choose a password of at least 10 characters, type it again, and press **Accept the invitation**. Someone who already has a Brixa account leaves the password empty and keeps the one they have.
3. Sign in with your email and password.
4. Set up two-step sign-in: type your password, scan the code with your authenticator app, then type the 6 digits the app shows.
5. **Print the backup codes, or write them down, and keep them away from the computer.** They are shown only once. Each one signs you in once if you lose your phone.
6. Press **I have kept them**.

### 3. Set up the hospital

*The administrator, on Setup*

1. **The hospital's details.** Type the phone number and address, then press **Save the hospital's details**. Appointment reminders give this phone number, and receipts print both.
   - **The logo and letterhead**, if the hospital has them. Open **Logo**, choose the picture, press **See it on a sample receipt**, then **Save the logo**. It shows beside the hospital's name on every screen. Do the same for **Letterhead**, with a picture of only the strip at the top of the page. It is printed across the top of every receipt, slip and report, in place of the logo, phone and address. The Reports page and the controlled drugs register, which the browser prints itself, show the hospital's name alone.
2. **One triage point.** Press **Add a triage point or clinic** and choose Triage. Every new visit starts there. Without one, new patients join no queue.
3. **Each clinic.** Add them one at a time, named as staff say it. Without a clinic, triage has nowhere to send patients. Leave the fee for step 7.
4. **The emergency area**, if there is one. Open that clinic and mark it **Emergency area**. Emergencies then go straight there. Only one clinic can have this mark.
5. **Private clinics**, such as an HIV clinic. Open the clinic and choose under **Private records**. Only staff given those records will see what is written there. In an emergency, a clinician without them can still open a patient's private records by giving a reason: those who wrote them are told, and every opening is recorded and reviewed. Decide this before opening: once a patient has been seen there, the mark stays.
6. **The pharmacy store.** Press **Set up the pharmacy store**. The opening stock is loaded into it.

### 4. Invite the staff

*The administrator, on Staff*

**First, invite the person who will approve the prices**, and make sure they have joined before step 5. This is the finance manager, or a second administrator.

For each person:

1. Press **Invite someone new**.
2. Type their name and email, and tick what they will do. One person may have several roles: someone who registers patients and takes payments is both Records clerk and Cashier.
3. For a clinical role, type the licence number and its last valid day. **Copy the date from the licence itself.** The day after it, that person can do no clinical work until the renewed licence is typed in.
4. Press **Send the invitation**. The link works for 7 days.

| Role | What it opens | Licence needed |
|---|---|---|
| Records clerk | Front desk | |
| Cashier | Cashier | |
| Nurse | Triage | NCK |
| Doctor | Consultation, results to review | KMPDC |
| Clinical officer | Consultation, results to review | COC |
| Lab technician | Laboratory | KMLTTB |
| Lab supervisor | Laboratory, lab tests | KMLTTB |
| Pharmacist | Pharmacy, stock, controlled drugs | PPB |
| Pharmacy technician | Pharmacy, stock | PPB |
| Storekeeper | Stock | |
| Finance manager | Approvals, money, prices, reports | |
| Auditor | Reports, to read only | |
| Administrator | Staff, setup, lab tests, approvals, money, prices, reports, stock, controlled drugs | |

"Stock" here means the stock, deliveries, counts and write-offs desks.

Once someone has joined, open them on Staff to give them any **private records** they work with, such as HIV or mental health.

### 5. Load the item list

*The administrator. Open Staff or Stock, then **Load the sheets**.*

The item list is everything the hospital charges for: fees, tests, procedures, medicines and supplies. [Sheet 1](#sheet-1-the-item-list) shows how to fill it in.

1. Press **Load items** and choose the sheet.
2. Choose **The day its prices start**. The prices must be approved on or before that day, so allow the approver a few days. The day must be no later than opening day.
3. Read the check. It changes nothing, so correct the sheet and choose it again as often as you need.
4. When every row is ready, load it.

The items are now on the list. Their prices are not in use yet: they wait in Approvals.

### 6. Approve the prices

*The finance manager or a second administrator, on Approvals*

1. Open the request called **New prices**. It holds every price on the sheet.
2. Check them against the hospital's own price list, then approve. A stocked item's price is for **one unit**, such as "per tablet", with its pack size under its name: a price that is right for the whole pack is wrong here.

Whoever loaded the sheet cannot approve it, even if they are also the finance manager. If nobody else is able to, the administrator can go to Staff, press **Name a stand-in** and choose another member of staff, for up to 31 days.

### 7. Choose the consultation fees

*The administrator, on Setup*

Open each clinic that charges, choose its **Consultation fee**, and save. The fee is charged once a visit, when the patient joins that clinic's queue.

**Do this once the prices have started.** While a clinic's fee has no price in use, patients cannot be sent to that clinic. A clinic that charges nothing is left at **No fee**.

### 8. Set up each lab test

*The lab supervisor, or the administrator, on Lab tests*

The item list gives a test its name and price. **Doctors cannot order it until it is also set up here.** Tests still to do wait under **Not set up yet**.

For each one, press **Set up**, then:

1. Choose **What is taken from the patient**, such as blood or urine.
2. For a test such as HIV, choose under **Private records**. Its orders and results are then seen only by the staff given those records, and by everyone who works in the lab.
3. Say what it measures, and how the result is given: **A number**, **One of a list** (such as Negative or Positive), or **In words**.
4. For a number, type its unit and its **Usual ranges**. Add a range for each sex or age the lab treats differently. "Under age 12 years" stops on the day the patient turns 12. No two ranges may cover the same patients.
5. Type the **Critical limits**, if the lab has any. Beyond them, the lab must record who was told before the result goes out.
6. For one of a list, type the answers and tick those that are not normal.
7. For a test that gives several results, such as a full blood count, press **Add another result**. Put them in the order the result slip should print them: this cannot be changed later.
8. Press **Set up**.

**Use the hospital's own reference list, and have a second person from the lab read every range back from the screen.** Brixa fills in none, and a wrong limit can hide a dangerous result.

### 9. Connect M-Pesa, and check bank payments

#### Bank payments

*Finance, on the Money desk*

Every hospital that takes bank payments does this, with M-Pesa or without.

A paybill that belongs to a bank, with the hospital's account number, cannot be connected: Safaricom tells the bank of each payment, not Brixa. The cashier records those as **Bank transfer**, with the M-Pesa code from the message.

**Finance checks bank payments against the bank's statement**, on the Money desk, as Brixa hears nothing from the bank:

1. Open **Bank payments** under **To check**.
2. Look for each code on the statement, and press **Found** or **Not found**. This changes no money. Whoever took a payment cannot mark it.
3. For one not found, ask the cashier who took it, and look again a day later, as a bank may be slow. If the money never came, press **Open the payment** and reverse it.

A code pays once. If one transfer paid for two patients, the cashier is told the code is already on a receipt. Finance finds that payment on the Money desk, chooses **One transfer paid for two** and says why. The cashier can then take one more payment with the code, that day only. Whoever allowed it cannot take that payment.

#### M-Pesa

*The administrator, on Setup*

Skip this part if the hospital does not take M-Pesa. Until it is done, the cashier can still take cash, card and bank payments.

**Ask Brixa support first whether the system is switched to live M-Pesa.** Until it is, real keys are refused. Whoever runs the server switches it once, when the first hospital goes live (`MPESA_ENV` in `docs/deployment.md`, in the `brixa-api` repository).

1. Open **M-Pesa**.
2. Type the **Paybill number**. Paste the **Consumer key**, **Consumer secret** and **Passkey** from Safaricom's Daraja portal. Each one is hidden and is never shown again, so nobody needs to send them to anyone, Brixa support included.
3. Press **Connect M-Pesa**, then wait for Safaricom's answer. The screen checks by itself.
4. When it says **M-Pesa is connected**, it is done.

The passkey is only tried when the cashier first sends a prompt to a phone. If prompts fail on the first day, type all four again.

**If Safaricom's callback addresses may have been seen by someone who should not have them**, tell Brixa support at once. They hold a secret, which no screen shows or changes. The technical team replaces it together with the hospital's administrator, as the system takes that change from the administrator alone. Safaricom may then refuse the new addresses, as it takes a paybill's only once. If M-Pesa on Setup says so, delete the old registration on the Daraja portal, then press **Ask Safaricom again**.

**The name on text messages.** If the hospital has its own registered sender name, tell Brixa support. It has no screen yet, so it goes to the technical team. Otherwise messages go out under the system's name.

### 10. Load the patient list

*The administrator, on Load the sheets*

Do this only if the hospital has a paper register to bring in. [Sheet 3](#sheet-3-the-patient-list) shows how to fill it in.

**It loads once.** Read the check carefully before you press load, above all the numbers and the rows marked **may be the same person**. Anyone it misses is registered at the front desk.

### 11. Load the opening stock

*The administrator, on Load the sheets*

1. Count the pharmacy as close to opening as you can, ideally the evening before. [Sheet 2](#sheet-2-the-opening-stock) shows how to fill it in.
2. Load the sheet before anyone receives a delivery or gives out a medicine.

**It loads once.** After that, a wrong quantity is put right by a count or a write-off. Expired stock goes on the sheet as counted. Brixa never lets it be given out, and the pharmacist or storekeeper then asks to write it off.

### 12. Check, then open

**Practise somewhere else.** Nothing is ever deleted from Brixa, so a made-up patient in the live hospital stays in its records, reports and takings. Ask Brixa support for a separate practice system, and take one made-up patient through every desk there: front desk, triage, consultation, lab, pharmacy and cashier.

Then check the live hospital without creating anyone:

- [ ] Every member of staff has signed in once and sees the right desks
- [ ] Nobody on Staff is under **Needs attention**
- [ ] Setup shows no warning about triage, clinics or the pharmacy store
- [ ] On Prices, a few items show the right price today
- [ ] Each clinic shows the right fee
- [ ] Lab tests shows nothing under **Not set up yet**, and every range has been checked by a second person
- [ ] Stock shows what was counted
- [ ] If M-Pesa is used, Setup says it is connected
- [ ] The printer works at each desk that prints
- [ ] Everyone's backup codes are kept somewhere safe

Be ready for a power or internet failure:

- a second internet connection, and backup power for the computers and router
- pre-printed patient cards, numbered the way Setup shows beside **Numbers given on paper**
- the paper stock cards, kept going beside Brixa for the first month

Brixa support should also have tested that a backup can be restored.

## The three sheets

Each sheet is a CSV file, which Excel and Google Sheets can both save. For each one, press **Download the blank sheet** and fill it in. Keep the first row exactly as it is.

**Three habits prevent most problems:**

- **Set every column to Text before typing.** Otherwise Excel rewrites dates and drops the zeros at the front of numbers.
- **Keep your working copy as an ordinary Excel file**, and save a CSV copy each time you load. A CSV opened again in Excel can lose those zeros.
- **Write dates as year-month-day**, such as `2027-03-31`.

Either every row loads or none does, so a sheet with mistakes does no harm.

### Sheet 1: the item list

```csv
code,name,category,drug_code,base_unit,pack_size,unit_price
CONS-GEN,General consultation,consultation,,,,500
LAB-MAL,Malaria test,lab,,,,200
DRESS-S,"Dressing, small",procedure,,,,300
PCM-500,Paracetamol 500 mg,drug,PCM-500-TAB,tablet,100,2.50
GLOVE-M,"Gloves, medium",consumable,,pair,50,20
```

| Column | What to type |
|---|---|
| `code` | Your own short code: capital letters, digits, and `.` `/` `-`, up to 24. The opening stock uses the same code |
| `name` | The name staff know it by |
| `category` | One of `consultation`, `bed_day`, `lab`, `imaging`, `procedure`, `drug`, `consumable`, `service`, `other` |
| `drug_code` | For a drug only: its code in Brixa's drug list. Leave it empty and the check suggests some to copy in |
| `base_unit` | For a drug or consumable: the smallest unit you count, such as tablet, mL, vial or pair |
| `pack_size` | For a drug or consumable: how many of that unit are in a pack |
| `unit_price` | Shillings for **one unit**: one tablet, not one pack. Empty if there is no price yet |

It holds up to 5,000 rows. This is the one sheet that can be loaded again: new items are added, and items already on the list are left as they are. A single fee, service or medicine can also be added later on the Prices desk, without a sheet. A new lab test always comes with a sheet.

### Sheet 2: the opening stock

```csv
code,batch_number,expires_on,quantity,unit_cost
PCM-500,B2291,2028-03-31,2400,1.20
PCM-500,B2310,2028-09-30,1000,1.25
GLOVE-M,,,300,12
```

| Column | What to type |
|---|---|
| `code` | The item's code, the same as on the item list |
| `batch_number` | As printed on the pack. Needed for a drug |
| `expires_on` | The expiry date. Needed for a drug. If the pack shows only a month, use that month's last day |
| `quantity` | How many of the **smallest unit**: 24 packs of 100 tablets is `2400` |
| `unit_cost` | What **one unit** cost the hospital, in shillings. `0` for donated stock |

Give each batch its own row. It holds up to 5,000 rows, in one file.

### Sheet 3: the patient list

```csv
name,sex,age,seen_on,phone,op_number,residence
Amina Wanjiru Njeri,F,34,2026-08-14,0700 000 001,OP4102,Nakuru
Peter Otieno,M,61,2025-11-02,,OP3877,Molo
Baraka Mwangi,M,4,2026-10-20,0700 000 002,,
```

| Column | What to type |
|---|---|
| `name` | At least two names, the given name first and the family name last |
| `sex` | `M`, `F`, or `I` for intersex |
| `age` | Whole years, as written on the paper file. `0` for a baby |
| `seen_on` | The day that age was written down. Brixa works out a birth year from the two |
| `phone` | Such as `0712 345 678`. Empty if there is none |
| `op_number` | As on the paper file. Empty, and Brixa gives the next number |
| `residence` | Where they live. It may be empty |

**Write each number with the letters the hospital's outpatient numbers begin with**, such as `OP4102` rather than `4102`. Brixa then carries on after the highest one. A number without the letters is kept as you typed it and is not counted.

It holds up to 10,000 patients, in one file. If the register is longer, speak to Brixa support before loading anything.

**This sheet names real patients.** Keep it on one computer, do not send it by email or WhatsApp, and never load it into a practice system.

## When something goes wrong

### Invitations and signing in

| What happened | What to do |
|---|---|
| The first administrator's email never came, or the link expired | Ask them to check the spam folder. Then Brixa support opens Hospitals and presses **Send the invitation again** |
| The first administrator's email was typed wrong | The same button: correct the address, then send. The old link stops working |
| A staff invitation was lost, expired or sent to the wrong address | On Staff, open the invitation. Press **Withdraw invitation** if it still works, then send a new one |
| Someone wants to change their password | They press their own name at the top of the screen. It asks for the password they use now, and signs out their other devices |
| Someone is asked to sign in again during the day | A sign-in lasts 12 hours, then ends by itself, so a shared computer is never left open for days. They sign in again and come back to the page they were on |
| Someone forgot their password | They press the forgotten password link on the sign-in page. The email's link works for one hour |
| Someone lost their phone | They press **Use a backup code instead** when asked for a code |
| Someone lost their phone and their backup codes | They ask Brixa support, who first call a number they already have, to be sure it is really them. Then on Hospitals, support presses **Reset someone's two-step sign-in**. The person signs in with their password and sets up the app again. If support's screen says no answer came, call the person before pressing **Try again**: once they have set up the new app, pressing it takes that one off too. If they have, reload the page instead, which clears the form |
| The code from the app is refused | Set the phone to get its time automatically, then type the code showing now |
| "Too many wrong codes" | Wait 15 minutes, then try again |
| Someone signs in but a desk is missing | On Staff, open them and check their roles |
| A clinician cannot do clinical work | On Staff, check their licence number and its last valid day |

### Sheets and prices

| What happened | What to do |
|---|---|
| "This is not a CSV file" | In the spreadsheet, choose Save as, then CSV |
| The first row is refused | Download the blank sheet again and copy your rows under its first row |
| Rows to put right | Nothing was loaded. Correct those rows in the sheet and choose it again |
| Nobody can approve the prices | The person who loaded them cannot. A finance manager, a second administrator or a stand-in can |
| The prices were not approved by their start day | They can no longer be approved. The administrator loads the same sheet again with a later day. Items already on the list stay as they are |
| A price was loaded wrong | Ask for the new price on the Prices desk. Someone else approves it |
| The opening stock is refused because stock has already come in | Receive what is missing as a delivery |
| The opening stock had a wrong quantity | Put it right with a count or a write-off |
| The patient list missed someone | Register them at the front desk |

### On the first day

| What happened | What to do |
|---|---|
| New patients do not appear in triage | On Setup, check that exactly one triage point is in use |
| Patients cannot be sent to a clinic, because its fee has no price today | Get the price approved. To keep patients moving meanwhile, set the clinic to **No fee** on Setup. **Once the price is approved and has started, choose the fee again on Setup and save it.** Until then, patients there are not charged |
| A medicine cannot be given out because it has no price | Ask for its price on the Prices desk, starting today, and have it approved |
| The doctor cannot find a lab test | On Lab tests, look under **Not set up yet** and **Not in use**. See step 8 |
| The doctor cannot order a lab test because it has no price | Ask for its price on the Prices desk, starting today, and have it approved |
| A usual range or critical limit is wrong | On Lab tests, open the test and press **Change**. Results already given keep the range they were judged by, so have the lab look at those again |
| The hospital's name, KMHFR code, level or county is wrong | Ask Brixa support, who press **Correct the details** on Hospitals. Receipts already printed keep the old ones |
| Setup says Safaricom does not recognise the consumer key or secret | Press **Change the paybill or its keys** and paste them again. If they are right, ask Brixa support whether the system is switched to live M-Pesa |
| Setup says Safaricom has not accepted the paybill | If another system used this paybill before, delete its registration on the Daraja portal, then press **Ask Safaricom again** |
| An M-Pesa payment does not show on the patient's bill | If the patient paid to the paybill themselves, the cashier finds it among the payments waiting to be matched, and chooses it. If they paid from a prompt sent to their phone, finance looks on the Money desk: when **Phone prompts not recorded** shows under **To check**, open it and press **Record it**. If it does not show, or the payment is not in it, call Brixa support with the M-Pesa code. Do not ask the patient to pay again |
| The cashier is told a bank code is already on another receipt | Look at that receipt. If one transfer paid for both, finance allows the code once more. See step 9 |
