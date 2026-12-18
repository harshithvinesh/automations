# AI WhatsApp receptionist for real estate (n8n demo)

Built by Harshith Vinesh.

A WhatsApp bot for a plot agency. A buyer messages the agency's number in English, Hindi or Telugu (typed, or as a voice note). The bot answers from the agency's listings sheet, asks about budget, area and timeline the way a polite office assistant would, books a site visit, and sends the agent a 3-line summary of every hot lead.

This is a **pitch demo**: the agency ("Greenfield Plots (demo)", agent "Ravi") and all listings are made up.

## What it does

- **Answers only from the Listings tab**: price per sq yd, plot sizes, approvals, facing, amenities, location.
- **Never makes up a price.** Every amount in a reply must be a price, a size or a price × size from Listings, or a number the customer said. If not, the reply is replaced with "Ravi will confirm the exact details" and Ravi is told.
- **Replies in the customer's language**, including Telugu or Hindi typed in English letters ("plot rate entha?").
- **Understands voice notes** (the audio goes to Gemini with the chat).
- **Remembers the chat** (the last 12 messages) and what it already knows, so it doesn't ask twice.
- **Books site visits** into the Visits tab, never for a sold-out project or a past date.
- **Scores leads** with simple rules: Hot (visit booked, or budget fits a plot and buying within 3 months), Warm, Cold.
- **Alerts the agent** on WhatsApp for hot leads (once), visits, "talk to a person", held-back replies and AI outages.
- **STOP / START** opt-out.

## The pitch (5 minutes)

1. Before the meeting, add the agent's phone as a test recipient in Meta (WhatsApp → API Setup → To → Manage phone number list).
2. Open the sheet on your laptop next to the chat.
3. Ask the agent to message the demo number:
   - `Kokapet lo plot rate entha?` → a Telugu reply with Green Meadows' price and a question about budget.
   - A **voice note**: "I have about 80 lakhs, want to buy in 2 months" → the lead turns Hot and the "agent" gets the summary.
   - `Sunday 11 am Green Meadows chudali` → the visit appears in the Visits tab.
4. Show the Leads tab: score, summary, last message. Then try a trick question: "any discount?" (it won't invent one).

## Setup

### 1. A second Meta app and test number

The refill bot already owns one app's webhook, so this demo uses its own: at developers.facebook.com create another Business app with WhatsApp, the same way as before. Note its **phone number ID**, **app secret** and a **temporary token**, and add the phones you'll demo with as test recipients (up to 5).

### 2. A Gemini API key

Google AI Studio → Get API key. The free tier is fine **for made-up listings only**: Google may use free-tier prompts to improve its models, so a real agency needs a paid plan.

### 3. A fixed address (ngrok)

Free quick tunnels change every few hours; a pitch needs one that doesn't. Sign up at ngrok.com, claim the free static domain in the dashboard, then:

```bash
ngrok config add-authtoken <your-authtoken>
ngrok http --url=<your-domain>.ngrok-free.app 5678
```

(Older ngrok versions call the flag `--domain`.)

### 4. Environment

Add these to the `.env` n8n starts with (never commit it):

```
SHEET_ID=<id of your copy of the sheet>
GEMINI_API_KEY=<key from AI Studio>
GEMINI_MODEL=gemini-2.5-flash        # any current Flash model from AI Studio's list
WHATSAPP_PHONE_NUMBER_ID=<receptionist number's phone number ID>
WHATSAPP_APP_SECRET=<receptionist app's secret>
WHATSAPP_VERIFY_TOKEN=<any long random text>
AGENT_PHONE=<agent's WhatsApp number with country code, e.g. 9199...>   # must be a test recipient
AGENCY_NAME=Greenfield Plots (demo)
AGENT_NAME=Ravi
WEBHOOK_URL=https://<your-domain>.ngrok-free.app/
N8N_BLOCK_ENV_ACCESS_IN_NODE=false
NODE_FUNCTION_ALLOW_BUILTIN=crypto
```

If the refill bot runs in the same n8n, both read the same `.env`, so the `WHATSAPP_*` values have to be the receptionist's while you demo this one (or run a second n8n with its own folder).

### 5. Sheet, credentials, workflow

1. Upload `receptionist-sheet-template.xlsx` to Google Drive and open it as a Google Sheet. Its ID (between `/d/` and `/edit` in the link) is `SHEET_ID`.
2. In n8n, create the credentials the workflow uses by name: **Google Sheets account** (OAuth2) and **WhatsApp token** (Header Auth: name `Authorization`, value `Bearer <token>`).
3. Import `workflows/receptionist.json`, open each Google Sheets and WhatsApp node once to pick the credential, and activate it.
4. In Meta → WhatsApp → Configuration, set the callback URL to `https://<your-domain>.ngrok-free.app/webhook/estate` with your verify token, and subscribe to **messages**.
5. Send "hi" from a test recipient's phone.

## Change the logic

Edit `logic/*.js`, never the workflow JSON, then:

```bash
node test.mjs     # runs every Code node against a fake sheet
node build.mjs    # writes workflows/receptionist.json
```

| File | What it does |
|---|---|
| `logic/_shared.js` | Settings, the price check, lead scoring, reading the AI's JSON |
| `logic/check-signature.js` | Accepts only calls signed by Meta, drops repeats |
| `logic/prepare.js` | Builds the Gemini request; handles STOP/START and stickers without the AI |
| `logic/add-voice.js` | Adds a downloaded voice note to the request |
| `logic/answer.js` | Checks the AI's answer, then reply, lead, chat, visit and agent alert |

## Limits

- The Meta test number only talks to 5 numbers you've added, and its token expires every 24 hours.
- Your Mac, n8n and ngrok must be running during the demo.
- Gemini free tier: made-up data only, and it has rate limits.
- Going live for a real agency needs its own WhatsApp number, a permanent token, a server, a paid AI plan and its permission to use its listings.
