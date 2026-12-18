# AI WhatsApp receptionist for real estate (pitch demo): design

Status: **approved** by Harshith, 18 Dec 2026.

## Why

Harshith pitches automations to real estate agencies in Hyderabad (first target: SLNS, an open-plot agency in Gachibowli, 4.9★, no website). Agents lose leads because nobody answers WhatsApp at 10 pm, and they spend time answering the same questions ("price per sq yd? HMDA approved? where exactly?"). The demo has to make an agent say "I want this" in a 5-minute meeting, on their own phone.

Success: in the meeting, the agent messages the demo number in Telugu, English or Hindi (typed or a voice note), gets correct answers about the listings within seconds, books a site visit, and sees the lead summary land on "their" phone as the agent.

## Goals

- A real conversation on real WhatsApp: it remembers what was said earlier in the chat.
- Answers only from the agency's listings sheet: project, area, plot sizes, price per sq yd, approvals, facing, amenities, location link, photos.
- Replies in the language the customer writes in: English, Hindi, Telugu, and Telugu or Hindi written in English letters ("plot rate entha?").
- Understands voice notes.
- Qualifies the lead naturally: budget, area, plot size, timeline, loan or own funds. Never all at once like a form.
- Books a site visit (day and time) and confirms it.
- Hands over to the agent: hot leads, visit bookings, "talk to a person", and anything it can't answer. The agent gets a WhatsApp with a 3-line summary.
- Everything visible in one Google Sheet: Listings (the agent edits), Leads, Chats, Visits.
- Rebrandable per pitch: agency name and agent number are settings.

## Non-goals (for this demo)

- Going live for a real agency (its own WhatsApp number, permanent token, server, paid AI plan). That's the next project once someone says yes.
- Meta lead ads integration, the day-before visit reminder, follow-ups after 1/3/7 days, a weekly report. Planned later; the refill bot already has the pattern.
- The clickable HTML backup demo (option B). Can be added later.
- Calendars (Google Calendar booking). Visits go in the sheet.

## Anti-goals (a failure even if it works)

- **Making things up.** A wrong price or a false "HMDA approved" in front of an agent kills the pitch and, live, would be a legal problem. If it isn't in the sheet, the bot says the agent will confirm.
- Sounding like a form or a robot. It should feel like a polite office assistant.
- Using a real agency's name, logo or listings without permission. The demo agency is fictional; listings are made up and clearly marked as demo.
- Promising discounts, loans, legal opinions or returns on investment.

## Approaches

Picked in the conversation (Harshith chose A):

| | How | Trade-off |
|---|---|---|
| **A. Real WhatsApp (chosen)** | n8n + WhatsApp Cloud API test number + Gemini | Most convincing. Test number talks to at most 5 added numbers; needs the Mac, n8n and a tunnel running during the pitch |
| B. Clickable HTML demo | Scripted chat page | Never breaks, but no real AI |
| C. Web chat | Same AI behind a chat page | Easy to share, but not WhatsApp |

## How it works

```
Customer WhatsApp ──► Meta ──► n8n webhook ──► check signature, skip repeats
   ──► read Listings + this customer's recent Chats + Lead row
   ──► Gemini (system rules + listings + chat so far + new message or voice note)
   ──► strict JSON back: reply, lead fields, intent, visit
   ──► code checks the JSON ──► send reply ──► save Chats, Leads, Visits
   ──► if hot / visit booked / needs a person: WhatsApp summary to the agent
```

- **Platform:** n8n workflows built from `logic/*.js` by `build.mjs`, tested with `node test.mjs`, exactly like `whatsapp-refill-reminder-n8n`. New folder: `automations/whatsapp-real-estate-receptionist-n8n/`.
- **AI:** Google Gemini through its HTTP API, a current Flash model (cheap and fast, understands audio, has a free tier). The listings are made up, so a free key is fine for the demo. The model name is a setting, checked at build time.
- **Voice notes:** the audio file is downloaded from Meta and sent to Gemini with the chat, so one call both understands and answers it.
- **The AI's answer is never trusted blindly.** Code checks the JSON: reply under WhatsApp's length limit, intent one of a fixed list, prices and project names in the reply must exist in Listings (if not, the reply is replaced with "our agent will confirm the exact details" and the agent is told).
- **Memory:** the last 12 messages of each chat from the Chats tab.
- **Lead score:** Hot / Warm / Cold from simple rules on what's been collected (budget matches a listing, timeline under 3 months, visit booked = Hot), not the AI's opinion, so it's explainable.
- **Agent alerts:** sent to `AGENT_PHONE`, which must be one of the 5 test recipients.
- **STOP** works as in the refill bot.

### The sheet

| Tab | Who writes it | Columns |
|---|---|---|
| Listings | the agent | project, area, location_link, plot_sizes_sq_yd, price_per_sq_yd, approval, facing, amenities, photo_link, status (available / sold out), notes |
| Leads | the bot | phone, name, language, area_wanted, budget, plot_size, timeline, funding, score, summary, last_message_at, handed_over |
| Chats | the bot | phone, at, from (customer / bot), text |
| Visits | the bot | phone, name, project, day, time, booked_at, status |

The demo comes with about 8 made-up listings in Gachibowli, Kokapet, Tellapur, Shankarpally and Shadnagar, with an approval column like `HMDA (demo)`.

## Setup needed (Harshith)

- **A second Meta app with its own test number**, the "receptionist number". One Meta app has one webhook, so this keeps the refill bot working at the same time. About 15 minutes, same steps as before.
- **A Gemini API key** from Google AI Studio, in `.env`.
- **A fixed public address for pitch days**, so the webhook doesn't change every few hours. **Decided: ngrok**, a free account with its one free static domain (a Cloudflare named tunnel would need a domain on Cloudflare).
- On the day: add the agent's number as a test recipient in Meta (about a minute).

## Calls made while writing this (Harshith can change them)

- **Fictional agency:** "Greenfield Plots (demo)", agent name "Ravi". Set with `AGENCY_NAME` and `AGENT_NAME`.
- **Checking prices in replies:** every number of 1,000 or more in the AI's reply must appear in the Listings price or plot-size columns; otherwise the reply is replaced (see above).
- **Visit dates:** today's date (India time) goes into the prompt, so "this Sunday" becomes a real date; Visits stores `day` as YYYY-MM-DD and `time` as text ("11 am").
- **If Gemini fails or times out:** the customer gets "Thanks! Ravi from Greenfield Plots will reply shortly", and the agent gets an alert. Sheet steps retry 3 times, like the refill bot.
- **Voice notes:** WhatsApp sends them as `audio/ogg`; the builder confirms Gemini accepts that format before relying on it.
- **Two apps, two numbers:** the receptionist gets its own Meta app and test number rather than sharing the refill bot's webhook.

## Left to the builder

- Exact Gemini prompt wording and JSON schema (within the rules above).
- How the agent alert is worded.
- Demo listing details, as long as they are clearly made up.
- Test cases: made-up chats in all three languages, a voice-note message, a price that isn't in the sheet, "talk to a person", STOP, Meta sending the same message twice.
