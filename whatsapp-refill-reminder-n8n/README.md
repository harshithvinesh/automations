# WhatsApp Refill Reminder (n8n version)

The same automation as the [Python version](../whatsapp-refill-reminder), built as 3 n8n workflows with a Google Sheet as the store's records. The pharmacist works in the sheet, so there's no separate store page.

Built by [Harshith Vinesh](https://harshith-vinesh.vercel.app).

## Tested on real WhatsApp (18 Dec 2026)

Run on self-hosted n8n 1.123 with the WhatsApp Cloud API test number, a real phone and a real Google Sheet. Each step below was checked in n8n's execution log.

- [x] Meta's webhook check: the wrong verify token is refused (403), the right one is accepted
- [x] Messages signed by Meta are accepted; anything unsigned is ignored
- [x] "hi" → consent message with a **Yes, I agree** button
- [x] Tapping it saves consent and asks for the prescription photo
- [x] The photo → new row in **Orders** (status Waiting) and "Got your prescription"
- [x] The pharmacist opens the photo through the password-protected link
- [x] An order approved with an empty medicines cell goes back to Waiting, and a "fix medicines" row is added to **To call**
- [x] Approved with `Metformin 500, 60, 1-0-1` → "Verified by …" with the total; reminder set 3 days before the last dose (60 tablets at 2 a day = 30 days)
- [x] WhatsApp delivery and read notices are ignored

Covered by `node test.mjs` but not yet tried on a phone: the 9 am reminder buttons, Yes, send (repeat order with leftover days carried over), snoozing twice, STOP and health questions.

**Screenshots** (from the real test; no phone numbers, keys or sheet links shown):

| WhatsApp | n8n |
|---|---|
| ![Consent and photo request on WhatsApp](docs/whatsapp-consent.jpg) | ![The 3 workflows active in n8n](docs/n8n-workflows-active.jpg) |

![The Google Sheet's How to use tab](docs/sheet-how-to-use.jpg)

**The 3 workflows in n8n:**

1. Incoming WhatsApp: Meta's webhook check, incoming messages, and the pharmacist's photo link
   ![Workflow 1: Incoming WhatsApp](docs/workflow-1-incoming-whatsapp.jpg)
2. Pharmacist approvals: every minute, reads Approved or Rejected orders from the sheet
   ![Workflow 2: Pharmacist approvals](docs/workflow-2-pharmacist-approvals.jpg)
3. 9 am reminders: reminders, follow-ups and "call these people"
   ![Workflow 3: 9 am reminders](docs/workflow-3-daily-reminders.jpg)

## How it works

| Workflow | Starts when | What it does |
|---|---|---|
| **1. Incoming WhatsApp** | Meta sends a message to the webhook | Checks Meta's signature, skips repeats, then: consent → asks for a photo → adds an **Orders** row. Also handles STOP/START, health questions (to the pharmacist), and the reminder buttons *Yes, send* / *In 2 days* / *Talk to pharmacist*. It also shows the prescription photo to the pharmacist (behind a login). |
| **2. Pharmacist approvals** | Every minute | Finds orders set to **Approved** or **Rejected**, works out each medicine's last dose and reminder date, and messages the customer the total. |
| **3. 9 am reminders** | Every day at 9 am India time | One reminder per customer for everything running out within the week, a follow-up after 2 days, then adds them to **To call**. |

**The Google Sheet** ([template](refill-sheet-template.xlsx)) has these tabs:
- **Orders:** the pharmacist fills the yellow columns. Medicines go one per line, like `Metformin 500, 60, 1-0-1`. Repeat orders arrive pre-filled with last time's list.
- **To call:** people the store should phone.
- **Customers** and **Medicines:** written by the automation; don't edit them.

**Refill math** (same as Python): days = qty ÷ doses per day, last dose = start + days − 1, remind 3 days before but never before the order date. On an early refill, the new stock starts the day after the old stock runs out.

**WhatsApp rules it follows:** free-form messages only within 24 hours of the customer's last message. Outside that window it uses your approved template (`REMINDER_TEMPLATE`), or adds the customer to **To call** if no template is set. It never messages anyone who sent STOP.

## Set it up

You need Docker, a Google account, and the Meta WhatsApp app from the Python setup (same token, phone number ID and app secret).

**1. The sheet.** In Google Sheets choose *File → Import → Upload* and pick `refill-sheet-template.xlsx` (*Replace spreadsheet*). Copy the long ID from the sheet's link: `docs.google.com/spreadsheets/d/`**`THIS-PART`**`/edit`.

**2. Settings.** Make a file called `.env` in this folder (it's gitignored) with:

```
STORE_NAME="Sharma Medicos"
SHEET_ID=
WHATSAPP_PHONE_NUMBER_ID=
WHATSAPP_APP_SECRET=
WHATSAPP_VERIFY_TOKEN=any-long-random-text
WEBHOOK_URL=https://your-tunnel.trycloudflare.com/
REMINDER_TEMPLATE=
REMINDER_TEMPLATE_LANG=en
GENERIC_TIMEZONE=Asia/Kolkata
N8N_BLOCK_ENV_ACCESS_IN_NODE=false
NODE_FUNCTION_ALLOW_BUILTIN=crypto
```

Quote any value with spaces. Start the tunnel first (`cloudflared tunnel --url http://localhost:5678`) so you know `WEBHOOK_URL`. It must end in `/`.

**3. Start n8n:**

```bash
docker run -it --rm --name n8n -p 5678:5678 --env-file .env -v n8n_data:/home/node/.n8n docker.n8n.io/n8nio/n8n
```

Open http://localhost:5678 and create your login. Then add 3 credentials (*Credentials → Add*):
- **Google Sheets account** (Google Sheets OAuth2): sign in with the Google account that owns the sheet.
- **WhatsApp token** (Header Auth): name `Authorization`, value `Bearer ` followed by your token.
- **Store login** (Basic Auth): a username and password for the pharmacist to open prescription photos.

**4. Import the workflows.** *Workflows → Import from file*, once for each file in `workflows/`. In each one, open any node with a red warning and pick the matching credential. Then switch the workflow to **Active**.

**5. Point Meta at n8n.** In the Meta app, go to *WhatsApp → Configuration → Webhook*:
- Callback URL: `WEBHOOK_URL` + `webhook/whatsapp`
- Verify token: your `WHATSAPP_VERIFY_TOKEN`
- Subscribe to **messages**

If messages don't arrive, see "If messages do not arrive" in the [Python README](../whatsapp-refill-reminder/README.md#5-if-messages-do-not-arrive).

## Change the logic

Edit the files in `logic/`, never the workflow JSON. Then run:

```bash
node test.mjs && node build.mjs
```

and import the new files. `logic/_shared.js` is copied into the top of every Code node.

## Limits

- Google Sheets gets slow past a few thousand rows, and every run reads the whole Customers and Medicines tabs. That's fine for one store; move to a database (or the Python version) for a chain.
- The repeat-message check keeps the last 500 message IDs in n8n's workflow memory. It only works while the workflow is **Active**, not in manual test runs.
- If the laptop sleeps, nothing runs. For a real store, run n8n on a small server or n8n Cloud.
