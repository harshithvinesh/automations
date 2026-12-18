# AI WhatsApp Receptionist (real estate demo) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A pitch-demo WhatsApp bot for a fictional plot agency that answers buyers from a listings sheet in English, Hindi or Telugu (text or voice note), qualifies them, books site visits and alerts the agent.

**Architecture:** One n8n workflow built by `build.mjs` from `logic/*.js`, like `whatsapp-refill-reminder-n8n`. Code nodes hold all logic; pure helpers live in `logic/_shared.js` (copied to the top of every Code node) so `node test.mjs` can test them outside n8n. Gemini is called by an HTTP Request node; its JSON answer is checked by code before anything is sent.

**Tech Stack:** n8n 1.123 (self-hosted), WhatsApp Cloud API Graph v26.0, Google Gemini `generateContent` (Flash model, JSON output), Google Sheets, Node 22 for build and tests, ngrok static domain.

**Spec:** `docs/superpowers/specs/2026-12-18-real-estate-receptionist-design.md`

## Global Constraints

- Folder: `automations/whatsapp-real-estate-receptionist-n8n/`. Edit `logic/*.js`, never the workflow JSON; `node build.mjs` writes `workflows/receptionist.json`.
- No dependencies beyond Node's standard library (Code nodes may `require('crypto')`, allowed by `NODE_FUNCTION_ALLOW_BUILTIN=crypto`).
- Settings come from `$env`: `AGENCY_NAME` (default `Greenfield Plots (demo)`), `AGENT_NAME` (default `Ravi`), `AGENT_PHONE`, `SHEET_ID`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`. The WhatsApp token is the n8n credential `WhatsApp token` (Header Auth), Sheets is `Google Sheets account`.
- Never invent a price or approval: every number ≥ 1,000 in a reply must appear in Listings `price_per_sq_yd` or `plot_sizes_sq_yd`, or in the customer's own messages; otherwise the reply is replaced with the "agent will confirm" text and the agent is alerted.
- Fallback text when Gemini fails, times out or returns bad JSON: `Thanks! ${AGENT_NAME} from ${AGENCY_NAME} will reply shortly.` plus an agent alert.
- Chat memory: last 12 messages for the phone, oldest first.
- WhatsApp text limit: replies cut to 4,000 characters.
- Sheet steps retry 3 times, 5 s apart (reads and update-or-add saves only; plain appends don't retry).
- Made-up data only in the sheet template, tests and screenshots. No real agency names. Approvals written like `HMDA (demo)`.
- Commits under Harshith's name with **no** `Co-Authored-By: Claude` line.

## Review Focus

1. Gemini wraps its JSON in ```json fences or adds text around it → `parseAi` must still read it, else fallback (Task 1 test `parseAi strips fences`).
2. A customer sends a sticker, image or location instead of text → a polite reply asking what they're looking for, no crash (Task 2 test `non-text message`).
3. The AI offers or books a **sold-out** project → the visit isn't saved and the agent is alerted (Task 3 test `sold-out visit blocked`).
4. The AI echoes the customer's own budget ("₹60,00,000") → allowed, not blocked by the price check (Task 1 test `checkReply allows customer numbers`).
5. Meta delivers the same message twice → answered once (Task 2 test `duplicate ignored`, using the refill bot's seen-ids memory).

---

### Task 1: Shared helpers and test harness

**Files:**
- Create: `logic/_shared.js`, `test.mjs`
- Copy unchanged from `../whatsapp-refill-reminder-n8n/logic/`: `check-signature.js`, `verify-token.js`

**Interfaces:**
- Produces (all in `_shared.js`, plain functions, no `$` use except where noted):
  - `todayIst(): string` (YYYY-MM-DD, honours `$env.NOW_OVERRIDE`)
  - `rows(nodeName: string, key: string): object[]` (as in the refill bot)
  - `parseAi(text: string): object | null` (strips ``` fences and text outside the outermost `{…}`; returns null if not valid JSON or `reply` isn't a non-empty string)
  - `numbersIn(text: string): number[]` (digit groups with Indian or western commas, e.g. `₹45,000` → 45000, `60,00,000` → 6000000; ignores numbers < 1000)
  - `checkReply(reply: string, listings: object[], customerTexts: string[]): {ok: boolean, bad: number[]}`
  - `scoreLead(lead: object, listings: object[], visitBooked: boolean): 'Hot'|'Warm'|'Cold'`
  - `out` / `text(to, body)` / `result()` collectors like the refill bot, with collections `messages, leads, chats, visits, alerts`
- Lead fields: `name, language, area_wanted, budget_rupees, plot_size_sq_yd, timeline_months, funding`.

- [ ] **Step 1: Write failing tests in `test.mjs`** (harness copied from the refill bot's `test.mjs`: `AsyncFunction` with fake `$env`, `$`, `$input`)

```js
assert.deepEqual(parseAi('```json\n{"reply":"Hi"}\n```'), { reply: 'Hi' });       // parseAi strips fences
assert.equal(parseAi('sorry, I cannot'), null);
assert.equal(parseAi('{"reply":""}'), null);
assert.deepEqual(numbersIn('₹45,000 per sq yd, 200 sq yd, total 60,00,000'), [45000, 6000000]);
const L = [{ project: 'Green Meadows', area: 'Kokapet', plot_sizes_sq_yd: '150, 200, 267', price_per_sq_yd: '45000', status: 'available' }];
assert.deepEqual(checkReply('Green Meadows is ₹45,000 per sq yd', L, []), { ok: true, bad: [] });
assert.deepEqual(checkReply('Only ₹39,000 per sq yd!', L, []), { ok: false, bad: [39000] });
assert.equal(checkReply('Your budget of ₹60,00,000 works', L, ['budget 60,00,000']).ok, true);   // checkReply allows customer numbers
assert.equal(scoreLead({}, L, true), 'Hot');
assert.equal(scoreLead({ budget_rupees: 7000000, timeline_months: 2, area_wanted: 'Kokapet' }, L, false), 'Hot');  // 45000×150 = 67.5 L fits
assert.equal(scoreLead({ budget_rupees: 3000000, timeline_months: 2 }, L, false), 'Warm');
assert.equal(scoreLead({}, L, false), 'Cold');
```

- [ ] **Step 2: Run `node test.mjs`**, expect failure (`parseAi is not defined`).
- [ ] **Step 3: Implement the helpers.** Score rules: Hot = visit booked, or budget ≥ the cheapest available plot (price × smallest size) in `area_wanted` (any area if empty) **and** `timeline_months` ≤ 3. Warm = any of budget, area or timeline known. Cold = nothing known. Sold-out listings never count.
- [ ] **Step 4: Run `node test.mjs`**, expect `all checks passed`.
- [ ] **Step 5: Commit** `feat(receptionist): shared helpers and tests`.

### Task 2: Prepare the AI request

**Files:**
- Create: `logic/prepare.js`
- Test: `test.mjs`

**Interfaces:**
- Consumes: `rows`, `todayIst`, `text`, `result` (Task 1); input items from `Check signature` (`{msg, name}`), nodes `Read listings`, `Read leads`, `Read chats`, optional binary `audio` from node `Download voice note`.
- Produces: one item per message: `{ json: { phone, name, skip: boolean, gemini: <request body>, customerTexts: string[], lead: object, history: object[] }, binary? }`. `skip: true` items carry the direct reply in `out` (STOP, START, non-text, blocked users) and don't call Gemini.
- Gemini body: `{ systemInstruction: {parts:[{text}]}, contents: [...history as user/model turns, the new user turn], generationConfig: { responseMimeType: 'application/json', temperature: 0.4 } }`. A voice note adds `{ inlineData: { mimeType: 'audio/ogg', data: <base64> } }` to the new user turn.
- System text must state: agency and agent names, today's date (India), the listings as a compact table (sold-out rows marked SOLD OUT), the rules from the spec's anti-goals, the reply language rule, and the exact JSON shape: `{"reply":string,"language":"en"|"hi"|"te","lead":{…lead fields…},"intent":"question"|"book_visit"|"human"|"stop"|"other","visit":{"project":string,"day":"YYYY-MM-DD","time":string}|null}`.

- [ ] **Step 1: Write failing tests**: a text message builds a body whose last turn contains the text and whose system text contains `Green Meadows` and today's date; history comes from Chats for that phone only, last 12, oldest first; `STOP` → `skip: true` and a goodbye text; a sticker (`type: 'sticker'`) → `skip: true`, reply asks what they're looking for (`non-text message`); an `audio` message with a binary → last turn has `inlineData.mimeType === 'audio/ogg'`; the same message id twice → answered once (`duplicate ignored`, the seen-ids memory lives in `check-signature.js`).
- [ ] **Step 2: Run `node test.mjs`**, expect the new checks to fail.
- [ ] **Step 3: Implement `logic/prepare.js`.**
- [ ] **Step 4: Run `node test.mjs`**, expect all passing.
- [ ] **Step 5: Commit** `feat(receptionist): build the Gemini request from chat and listings`.

### Task 3: Check the answer and decide what to send

**Files:**
- Create: `logic/answer.js`
- Test: `test.mjs`

**Interfaces:**
- Consumes: Task 1 helpers; items from `Prepare` paired by index with the `Ask Gemini` node's output (`candidates[0].content.parts[0].text`, or an `error` field when the call failed).
- Produces: `result()` with `messages` (customer reply, agent alerts), `leads` (upsert by `phone`), `chats` (two rows: customer text or `[voice note]`, and the bot reply), `visits` (append), all with ISO timestamps.
- Agent alert text (to `AGENT_PHONE`): three lines: `🔥 Hot lead: <name or phone>` / `<area_wanted> · <budget in lakh> · <timeline>` / `<what happened>` (visit booked for …, asked for a person, reply blocked: price ₹X not in listings, AI unavailable).

- [ ] **Step 1: Write failing tests**: a valid answer sends the reply and saves lead + 2 chat rows; `intent: 'book_visit'` with an available project saves a Visits row, scores Hot and alerts the agent; a reply with `₹39,000` (not in Listings) is replaced by the "agent will confirm" text and alerts the agent; a visit for a **sold-out** project isn't saved and alerts the agent (`sold-out visit blocked`); Gemini error or unparseable text sends the fallback text and alerts; `intent: 'human'` alerts; replies over 4,000 characters are cut.
- [ ] **Step 2: Run `node test.mjs`**, expect failures.
- [ ] **Step 3: Implement `logic/answer.js`.**
- [ ] **Step 4: Run `node test.mjs`**, expect all passing.
- [ ] **Step 5: Commit** `feat(receptionist): check AI answers, book visits, alert the agent`.

### Task 4: Build the workflow

**Files:**
- Create: `build.mjs`, `workflows/receptionist.json` (generated)

**Interfaces:**
- Consumes: all `logic/*.js`; node helpers copied from the refill bot's `build.mjs` (`node`, `code`, `read`, `upsert`, `send`, `RETRY`, `layout`, `writeOut`).
- Node chain: `Meta checks the webhook` (GET `/webhook/estate`) → `Check verify token` → `Answer Meta`; `WhatsApp message in` (POST `/webhook/estate`, raw body) → `Check signature` → `Read listings` → `Read leads` → `Read chats` → `Has voice note?` (IF `msg.type === 'audio'`) → [`Ask Meta for the voice note` → `Download voice note`] → `Prepare` → `Ask Gemini` (HTTP POST `https://generativelanguage.googleapis.com/v1beta/models/{{$env.GEMINI_MODEL}}:generateContent`, header `x-goog-api-key: {{$env.GEMINI_API_KEY}}`, body `{{ JSON.stringify($json.gemini) }}`, timeout 20 s, `onError: continueRegularOutput`, skipped when `skip`) → `Answer` → `writeOut` (Leads upsert by phone, Chats append, Visits append, Send WhatsApp).

- [ ] **Step 1: Run `node build.mjs`**, expect `workflows/receptionist.json · N nodes`.
- [ ] **Step 2: Import into a throwaway n8n** (`N8N_USER_FOLDER=<scratchpad>/n8n-check`, `n8n import:workflow --input=workflows/receptionist.json`), expect `Successfully imported 1 workflow`.
- [ ] **Step 3: Commit** `feat(receptionist): n8n workflow`.

### Task 5: Demo sheet, setup guide

**Files:**
- Create: `receptionist-sheet-template.xlsx` (made with openpyxl via `uv run --with openpyxl`), `README.md`

- [ ] **Step 1: Make the template**: tabs `How to use`, `Listings` (8 made-up rows across Gachibowli, Kokapet, Tellapur, Shankarpally, Shadnagar; one `sold out`; approvals like `HMDA (demo)`), `Leads`, `Chats`, `Visits` with the spec's columns; phone columns as text; Listings headers yellow.
- [ ] **Step 2: Write `README.md`**: what it does, the pitch script (3 messages to try: Telugu price question, a voice note, "book a visit Sunday"), setup (second Meta app + test number, Gemini key from AI Studio, ngrok free static domain `ngrok http --url=<domain> 5678`, `.env` list, credentials, import, Meta webhook `https://<domain>/webhook/estate`), limits (5 test recipients, Mac must be on, free AI tier is for made-up data only).
- [ ] **Step 3: Commit** `docs(receptionist): demo sheet and setup guide`.

### Task 6: Live check with real Gemini and WhatsApp

- [ ] **Step 1:** With Harshith's key, confirm one text call and one `audio/ogg` call to Gemini return JSON that `parseAi` accepts (record the working `GEMINI_MODEL` in the README).
- [ ] **Step 2:** On the receptionist number, run the README's pitch script; check each reply, the Leads, Chats and Visits rows, and the agent alert.
- [ ] **Step 3:** Add cropped screenshots with no numbers or keys to `docs/`, a "Tested on real WhatsApp" checklist to the README, and commit.
