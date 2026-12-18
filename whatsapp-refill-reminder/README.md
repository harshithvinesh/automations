# WhatsApp refill reminder (the real one)

A working version of the [clickable demo](../whatsapp-reminder-demo/). A medical store's customers order on WhatsApp, the pharmacist approves every order, and the app reminds each customer 3 days before their medicine runs out, with one-tap reorder.

**Step 1 (this folder):** WhatsApp in and out, consent, the pharmacist's page, the refill math, the 9 am reminder check, snooze, follow-up, STOP, and health questions passed to a person.
**Step 2 (next):** AI reads the prescription photo and fills in the medicine list for the pharmacist.

## Tested on real WhatsApp (18 Dec 2026)

Run on a laptop with Meta's free test number and my own phone:

- [x] Meta's webhook check passes, and fake (unsigned) calls are refused
- [x] "hi" → the consent message with a **Yes, I agree** button
- [x] Tapping it → the bot asks for a prescription photo
- [x] The photo → a new order on the store page, with the photo loaded from WhatsApp
- [x] The pharmacist approves → the customer gets the total and their reminder date
- [x] The 9 am check → the reminder with **Yes, send / In 2 days / Talk to pharmacist**
- [x] **Yes, send** → a repeat order waiting for the pharmacist

Covered by the tests but not yet tried on a real phone: approving the repeat order, snooze, follow-up, STOP, health questions, and template reminders after 24 hours.

### Screenshots (made-up customers)

The store's page: orders to check, people to call, and what is due.

![Store page](docs/store-page.jpg)

The pharmacist checks a repeat order. The last order's medicines are filled in.

![Checking an order](docs/check-order.jpg)

What the customer sees on WhatsApp (from the [clickable demo](https://harshith-refill-demo.vercel.app)).

![Refill reminder on WhatsApp](docs/reminder.jpg)

## How it works

1. A customer messages the store's WhatsApp number. The bot asks if it may send reminders (**Yes, I agree**).
2. They send a photo of the prescription. It shows up on the store's page under **Waiting for the pharmacist**.
3. The pharmacist opens it, types the medicines, quantity and dose (`1-0-1`), and the total, then taps **Approve**. The customer gets the total and the date they'll be reminded.
4. The app works out when each medicine runs out: `days = qty ÷ doses per day`, `last dose = dispensed + days − 1`, `reminder = last dose − 3 days`.
5. Every day at 9 am (India time) it sends the reminder with three buttons: **Yes, send**, **In 2 days**, **Talk to pharmacist**.
6. **Yes, send** puts a repeat order on the pharmacist's page. Leftover tablets carry over to the next date.
7. No reply for 2 days: one follow-up. Still nothing: the customer appears under **Call these people**. Two snoozes also end up there.
8. Any message with words like *pain, dizzy, allergy, doctor, chakkar* gets "our pharmacist will call you", and the bot never answers it itself. **STOP** ends all messages.

## Run it on your laptop

You need Python 3.11+.

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
cp .env.example .env
```

In `.env`, put quotes around values with spaces, like `STORE_NAME="Sharma Medicos"`.

### 1. Get a WhatsApp test number (free)

1. Go to [developers.facebook.com](https://developers.facebook.com), log in, and create an app (type **Business**). Add the **WhatsApp** product.
2. Open **WhatsApp → API Setup**. Meta gives you a test phone number.
   - Copy the **Phone number ID** into `WHATSAPP_PHONE_NUMBER_ID`.
   - Copy the **access token** into `WHATSAPP_TOKEN`. (The one on this page lasts 24 hours. For longer, make a System User token in Business Settings.)
   - Under **To**, add your own phone number and confirm the code. The test number can only message numbers you add here (up to 5).
3. Open **App settings → Basic**, show the **App secret**, and copy it into `WHATSAPP_APP_SECRET`.
4. Make up a long random word for `WHATSAPP_VERIFY_TOKEN`, and a password for `ADMIN_PASSWORD`.

### 2. Start the app

```bash
.venv/bin/uvicorn app.main:app --env-file .env --port 8000
```

The store's page is at http://localhost:8000 (user `store`, your `ADMIN_PASSWORD`).

### 3. Let WhatsApp reach your laptop

Meta needs a public `https` address. In a second terminal, with [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) installed:

```bash
cloudflared tunnel --url http://localhost:8000
```

Copy the `https://….trycloudflare.com` address it prints. In Meta, go to **WhatsApp → Configuration → Webhook → Edit**:
- Callback URL: `https://….trycloudflare.com/webhook`
- Verify token: your `WHATSAPP_VERIFY_TOKEN`
- Then **Manage** webhook fields and subscribe to **messages**.

### 4. Try it

1. From your phone, send "hi" to the test number. Tap **Yes, I agree**, then send any photo.
2. On http://localhost:8000, open it, add a medicine (for example `Telmisartan 40 mg`, qty `30`, dose `1-0-0`), a total and **Approve**. Your phone gets the message.
3. Under **Test the 9 am check**, pick a date on or after the reminder date and press **Run it now**. Your phone gets the reminder with buttons.

### 5. If messages do not arrive

Two Meta steps that are easy to miss:
- **Publish the app** (left menu → Publish). While it is unpublished, Meta only sends test webhooks from the dashboard, not real messages. It asks for a privacy policy URL.
- **Link the WhatsApp account to the app** once. Copy the *WhatsApp Business Account ID* from API Setup, then:
  ```bash
  set -a; source .env; set +a
  curl -X POST "https://graph.facebook.com/v26.0/<WABA_ID>/subscribed_apps" -H "Authorization: Bearer $WHATSAPP_TOKEN"
  ```
  It should print `{"success":true}`.

## Before a real store uses it

- **Reminders more than 24 hours later need a template.** WhatsApp only allows free-form messages within 24 hours of the customer's last message, and a refill reminder goes out weeks later. Create a template in Meta (**WhatsApp Manager → Message templates**), category *Utility*, with the body and three quick-reply buttons from `.env.example`, wait for approval, and set `REMINDER_TEMPLATE`. Until then, reminders outside the window show up under **Call these people** instead of being sent.
- **The store's own number:** a real store needs its number on the WhatsApp Business Platform and a verified Meta business.
- **Hosting:** run it on a small server that is always on (for example Render or Railway) so the 9 am check runs. The database is one SQLite file (`refill.db`): back it up.
- **Consent and data:** it stores only name, phone, medicines and dates, and the photo stays on Meta's servers. Check the rules that apply to the store (pharmacy record-keeping, India's DPDP Act) before going live.

## Not built yet

- AI reading of the prescription photo (step 2).
- Payment links (Razorpay or UPI). The total is sent as text for now.
- Hinglish messages. Everything is in English.
- More than one store, or separate logins for each pharmacist.

## Tests

```bash
.venv/bin/python -m pytest
```

They use a fake WhatsApp, so they never send real messages. All names and numbers in them are made up.
