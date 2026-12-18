// Runs the Code-node logic outside n8n with a fake sheet. Run: node test.mjs
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createHmac } from 'node:crypto';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const shared = readFileSync('logic/_shared.js', 'utf8');
const AsyncFn = Object.getPrototypeOf(async function () {}).constructor;
let env = { AGENCY_NAME: 'Greenfield Plots (demo)', AGENT_NAME: 'Ravi', AGENT_PHONE: '919900000099', NOW_OVERRIDE: '2026-12-18T06:00:00Z' };

// Loads the shared helpers on their own, for unit tests.
const helpers = async () => new AsyncFn('$env', '$', shared + 'return { parseAi, numbersIn, checkReply, scoreLead, todayIst };')(env, () => ({ all: () => [] }));

// ---- harness: run one Code node against a fake sheet ----
const sheet = { Listings: [], Leads: [], Chats: [], Visits: [] };
const memory = {};
const READ = { 'Read listings': 'Listings', 'Read leads': 'Leads', 'Read chats': 'Chats' };
async function run(file, inputs = {}, withShared = true) {
  const src = (withShared ? shared + '\n' : '') + readFileSync(`logic/${file}.js`, 'utf8');
  const items = (name) => READ[name] ? (sheet[READ[name]].length ? sheet[READ[name]].map((r) => ({ json: { ...r } })) : [{ json: {} }]) : inputs[name];
  const node = (n) => ({ all: () => items(n), first: () => items(n)[0], itemMatching: (i) => items(n)[i] });
  const fn = new AsyncFn('$env', '$', '$input', '$getWorkflowStaticData', 'require', src);
  const ctx = { helpers: { getBinaryDataBuffer: async (i, prop) => prop === 'data' ? inputs.raw : Buffer.from(inputs.$input[i].binary[prop].fake) } };
  return fn.call(ctx, env, node, { first: () => inputs.$input[0], all: () => inputs.$input }, () => memory, require);
}
let seq = 0;
const phone = '919900000001';
// A signed Meta webhook call with one message, through check-signature (dedup lives there).
async function arrive(msg, id = 'wamid.' + ++seq) {
  const raw = Buffer.from(JSON.stringify({ entry: [{ changes: [{ value: { contacts: [{ wa_id: phone, profile: { name: 'Anil Reddy' } }],
    messages: [{ id, from: phone, ...msg }] } }] }] }));
  const sig = 'sha256=' + createHmac('sha256', 'secret').update(raw).digest('hex');
  return run('check-signature', { raw, $input: [{ json: { headers: { 'x-hub-signature-256': sig } } }] }, false);
}
const prepare = (msgs) => run('prepare', { 'Check signature': msgs });

// ---- Task 1: helpers ----
const { parseAi, numbersIn, checkReply, scoreLead, todayIst } = await helpers();
assert.equal(todayIst(), '2026-12-18');
assert.deepEqual(parseAi('```json\n{"reply":"Hi"}\n```'), { reply: 'Hi' }, 'parseAi strips fences');
assert.deepEqual(parseAi('Sure! {"reply":"Hi","intent":"question"} hope that helps'), { reply: 'Hi', intent: 'question' });
assert.equal(parseAi('sorry, I cannot'), null);
assert.equal(parseAi('{"reply":""}'), null);
assert.equal(parseAi(undefined), null);
assert.deepEqual(numbersIn('₹45,000 per sq yd, 200 sq yd, total 60,00,000'), [45000, 6000000]);
assert.deepEqual(numbersIn('call 2 pm, plot no 7'), []);
const L = [
  { project: 'Green Meadows', area: 'Kokapet', plot_sizes_sq_yd: '150, 200, 267', price_per_sq_yd: '45000', status: 'available' },
  { project: 'Old Banyan', area: 'Kokapet', plot_sizes_sq_yd: '100', price_per_sq_yd: '20000', status: 'sold out' },
];
assert.deepEqual(checkReply('Green Meadows is ₹45,000 per sq yd', L, []), { ok: true, bad: [] });
assert.deepEqual(checkReply('Only ₹39,000 per sq yd!', L, []), { ok: false, bad: [39000] });
assert.equal(checkReply('200 sq yd at ₹45,000 comes to ₹90,00,000', L, []).ok, true, 'a total worked out from the sheet is allowed');
assert.equal(checkReply('Your budget of ₹60,00,000 works', L, ['budget 60,00,000']).ok, true, 'checkReply allows customer numbers');
assert.equal(scoreLead({}, L, true), 'Hot');
assert.equal(scoreLead({ budget_rupees: 7000000, timeline_months: 2, area_wanted: 'Kokapet' }, L, false), 'Hot', '45000×150 = 67.5 L fits');
assert.equal(scoreLead({ budget_rupees: 3000000, timeline_months: 2, area_wanted: 'Kokapet' }, L, false), 'Warm', 'sold-out 20 L plot does not count');
assert.equal(scoreLead({ budget_rupees: 7000000, timeline_months: 6 }, L, false), 'Warm');
assert.equal(scoreLead({}, L, false), 'Cold');
assert.equal(scoreLead({ budget_rupees: 7000000, timeline_months: 2 }, [{ ...L[0], price_per_sq_yd: '45,000' }], false), 'Hot', 'prices read from Sheets with commas');

// ---- final review fixes ----
assert.equal(checkReply('Booked for 2026-12-20, 11 am. See you on 20-12-2026!', L, []).ok, true, 'dates are not prices');
assert.deepEqual(numbersIn('₹1.2 Cr, 80 lakhs, 45k, 67.5 లక్షలు, 50 लाख'), [12000000, 8000000, 45000, 6750000, 5000000]);
assert.equal(checkReply('A 150 sq yd plot at Green Meadows is about ₹67.5 lakhs', L, []).ok, true, 'lakh totals from the sheet pass');
assert.equal(checkReply('200 sq yd comes to ₹90 L', L, []).ok, true);
assert.equal(checkReply('Green Meadows 267 sq yd: ₹1.2 Cr', L, []).ok, true, '45000×267 = 1.2 Cr, rounded like the AI does');
assert.equal(checkReply('Plots start at just ₹15 lakhs!', L, []).ok, false, 'made-up lakh prices are caught');
assert.equal(checkReply('Green Meadows 150 sq yd ధర 1.71 కోట్లు', L, []).ok, false, 'made-up crore prices are caught (Telugu)');
assert.equal(checkReply('आपका 80 लाख बजट ठीक है', L, ['budget 80 lakhs']).ok, true, 'the customer\'s own lakh budget passes');

// ---- Task 2: prepare the AI request ----
env = { ...env, WHATSAPP_APP_SECRET: 'secret' };
sheet.Listings.push(...L);
sheet.Chats.push(
  ...Array.from({ length: 14 }, (_, i) => ({ phone, at: `2026-12-17T10:${String(i).padStart(2, '0')}:00Z`, from: i % 2 ? 'bot' : 'customer', text: 'old ' + i })),
  { phone: '919900000002', at: '2026-12-17T11:00:00Z', from: 'customer', text: 'someone else' });
{
  const [p] = await prepare(await arrive({ type: 'text', text: { body: 'Kokapet lo plot rate entha?' } }));
  const g = p.json.gemini, sys = g.systemInstruction.parts[0].text;
  assert.equal(p.json.skip, false);
  assert.equal(p.json.phone, phone);
  assert.ok(sys.includes('Green Meadows') && sys.includes('2026-12-18') && sys.includes('Greenfield Plots (demo)'));
  assert.ok(sys.includes('SOLD OUT'), 'sold-out listings are marked');
  assert.equal(g.generationConfig.responseMimeType, 'application/json');
  assert.equal(g.contents.length, 13, 'last 12 chat messages + the new one');
  assert.equal(g.contents[0].parts[0].text, 'old 2', 'oldest first, only the last 12');
  assert.ok(!JSON.stringify(g.contents).includes('someone else'), 'only this customer\'s chat');
  assert.equal(g.contents[1].role, 'model');
  assert.deepEqual(g.contents.at(-1), { role: 'user', parts: [{ text: 'Kokapet lo plot rate entha?' }] });
  assert.ok(p.json.customerTexts.includes('Kokapet lo plot rate entha?') && p.json.customerTexts.includes('old 0'));
}
{
  const [p] = await prepare(await arrive({ type: 'audio', audio: { id: '123', mime_type: 'audio/ogg; codecs=opus' } }));
  assert.equal(p.json.mediaId, '123', 'voice notes are downloaded after Prepare');
  assert.equal(p.json.text, '[voice note]');
  // The downloaded file is added to the request; Add voice note finds its Prepare item by pairing.
  const [v] = await run('add-voice', { Prepare: [p], $input: [{ json: {}, binary: { audio: { fake: 'OggS' } } }] });
  const last = v.json.gemini.contents.at(-1);
  assert.equal(last.parts.at(-1).inlineData.mimeType, 'audio/ogg');
  assert.equal(last.parts.at(-1).inlineData.data, Buffer.from('OggS').toString('base64'));
  assert.deepEqual(v.pairedItem, { item: 0 });
  assert.equal(v.json.phone, phone);
}
{
  const [p] = await prepare(await arrive({ type: 'sticker', sticker: { id: '9' } }));
  assert.equal(p.json.skip, true, 'non-text message');
  assert.match(p.json.direct, /looking for/);
}
{
  const [p] = await prepare(await arrive({ type: 'text', text: { body: 'STOP' } }));
  assert.equal(p.json.skip, true);
  assert.equal(p.json.lead.opted_out, 'yes');
  assert.match(p.json.direct, /won't message you/);
  sheet.Leads.push({ phone, opted_out: 'yes' });
  const [q] = await prepare(await arrive({ type: 'text', text: { body: 'hello?' } }));
  assert.equal(q.json.skip, true, 'opted-out customers get nothing');
  assert.equal(q.json.direct, '');
  const [r] = await prepare(await arrive({ type: 'text', text: { body: 'start' } }));
  assert.equal(r.json.lead.opted_out, '');
  assert.equal(r.json.skip, false, 'START goes on to a normal reply');
  sheet.Leads.length = 0;
}
{
  const first = await arrive({ type: 'text', text: { body: 'hi' } }, 'wamid.same');
  const again = await arrive({ type: 'text', text: { body: 'hi' } }, 'wamid.same');
  assert.equal(first.length, 1);
  assert.equal(again.length, 0, 'duplicate ignored');
}

// ---- Task 3: check the answer, book visits, alert the agent ----
// Answer gets each item either straight from Prepare (skip) or as Gemini's HTTP response; it finds its Prepare item by index.
async function answer(prepared, aiAnswers) {
  const res = await run('answer', { Prepare: prepared, $input: aiAnswers.length ? aiAnswers.map((a) => ({ json: a })) : prepared });
  const o = res[0].json;
  for (const r of o.leads) {
    const i = sheet.Leads.findIndex((x) => String(x.phone) === String(r.phone));
    if (i >= 0) Object.assign(sheet.Leads[i], r); else sheet.Leads.push(r);
  }
  sheet.Chats.push(...o.chats); sheet.Visits.push(...o.visits);
  return o;
}
const ai = (j) => ({ candidates: [{ content: { parts: [{ text: typeof j === 'string' ? j : JSON.stringify(j) }] } }] });
const toCustomer = (o) => o.messages.filter((m) => m.to === phone).map((m) => m.text.body);
const toAgent = (o) => o.messages.filter((m) => m.to === env.AGENT_PHONE).map((m) => m.text.body);
const ask = async (text) => prepare(await arrive({ type: 'text', text: { body: text } }));
const lead0 = { name: 'Anil', area_wanted: 'Kokapet', budget_rupees: null, plot_size_sq_yd: null, timeline_months: null, funding: '' };
sheet.Chats.length = 0;
{
  const chatsBefore = sheet.Chats.length;
  const o = await answer(await ask('Kokapet plot rate?'), [ai({ reply: 'Green Meadows in Kokapet is ₹45,000 per sq yd. What budget do you have in mind?', language: 'en', lead: lead0, intent: 'question', visit: null })]);
  assert.deepEqual(toCustomer(o), ['Green Meadows in Kokapet is ₹45,000 per sq yd. What budget do you have in mind?']);
  assert.equal(sheet.Chats.length - chatsBefore, 2);
  assert.deepEqual(sheet.Chats.slice(-2).map((c) => c.from), ['customer', 'bot']);
  const l = sheet.Leads.find((x) => x.phone === phone);
  assert.equal(l.area_wanted, 'Kokapet'); assert.equal(l.score, 'Warm'); assert.equal(l.name, 'Anil');
  assert.deepEqual(toAgent(o), [], 'a warm question does not bother the agent');
}
{
  const o = await answer(await ask('budget 70 lakhs, buying in 2 months'), [ai({ reply: 'Great, a 150 sq yd plot fits that budget.', language: 'en', lead: { ...lead0, budget_rupees: 7000000, timeline_months: 2 }, intent: 'question', visit: null })]);
  assert.equal(sheet.Leads.find((x) => x.phone === phone).score, 'Hot');
  assert.equal(toAgent(o).length, 1);
  assert.match(toAgent(o)[0], /^🔥 Hot lead: Anil/);
  assert.match(toAgent(o)[0], /Kokapet · ₹70 L · 2 months/);
  const again = await answer(await ask('ok'), [ai({ reply: 'Shall I book a visit?', language: 'en', lead: lead0, intent: 'question', visit: null })]);
  assert.deepEqual(toAgent(again), [], 'the agent hears about a hot lead once');
  assert.equal(sheet.Leads.find((x) => x.phone === phone).budget_rupees, 7000000, 'empty AI fields keep what we knew');
}
{
  const o = await answer(await ask('Sunday 11 am Green Meadows'), [ai({ reply: 'Booked! Sunday 20 Dec, 11 am at Green Meadows.', language: 'en', lead: lead0, intent: 'book_visit', visit: { project: 'green meadows', day: '2026-12-20', time: '11 am' } })]);
  assert.deepEqual(sheet.Visits.at(-1), { phone, name: 'Anil', project: 'Green Meadows', day: '2026-12-20', time: '11 am', booked_at: '2026-12-18T06:00:00.000Z', status: 'booked' });
  assert.match(toAgent(o)[0], /Visit booked: Green Meadows, 2026-12-20, 11 am/);
}
{
  const visits = sheet.Visits.length;
  const o = await answer(await ask('Old Banyan visit tomorrow'), [ai({ reply: 'Booked Old Banyan tomorrow 10 am!', language: 'en', lead: lead0, intent: 'book_visit', visit: { project: 'Old Banyan', day: '2026-12-19', time: '10 am' } })]);
  assert.equal(sheet.Visits.length, visits, 'sold-out visit blocked');
  assert.match(toCustomer(o)[0], /Ravi will confirm/);
  assert.match(toAgent(o)[0], /Visit not booked: Old Banyan is sold out/);
  const past = await answer(await ask('yesterday?'), [ai({ reply: 'Booked for yesterday', language: 'en', lead: lead0, intent: 'book_visit', visit: { project: 'Green Meadows', day: '2026-12-17', time: '10 am' } })]);
  assert.equal(sheet.Visits.length, visits, 'a visit in the past is not booked');
  assert.match(toAgent(past)[0], /Visit not booked/);
}
{
  const o = await answer(await ask('any discount?'), [ai({ reply: 'For you, only ₹39,000 per sq yd!', language: 'en', lead: lead0, intent: 'question', visit: null })]);
  assert.match(toCustomer(o)[0], /Ravi will confirm the exact details/);
  assert.match(toAgent(o)[0], /Reply held back: ₹39,000 is not in Listings/);
  assert.equal(sheet.Chats.at(-1).text, toCustomer(o)[0], 'the chat records what was really sent');
}
for (const bad of [{ error: { message: 'timeout' } }, ai('sorry, cannot help')]) {
  const o = await answer(await ask('hello'), [bad]);
  assert.deepEqual(toCustomer(o), ['Thanks! Ravi from Greenfield Plots (demo) will reply shortly.']);
  assert.match(toAgent(o)[0], /AI unavailable/);
}
{
  const o = await answer(await ask('can I talk to someone'), [ai({ reply: 'Sure, Ravi will call you.', language: 'en', lead: lead0, intent: 'human', visit: null })]);
  assert.match(toAgent(o)[0], /Wants to talk to a person/);
  assert.equal(sheet.Leads.find((x) => x.phone === phone).handed_over, 'yes');
}
{
  const o = await answer(await ask('tell me everything'), [ai({ reply: 'x'.repeat(5000), language: 'en', lead: lead0, intent: 'question', visit: null })]);
  assert.equal(toCustomer(o)[0].length, 4000);
}
{
  const o = await answer(await ask('STOP'), []);
  assert.match(toCustomer(o)[0], /won't message you/);
  assert.equal(sheet.Leads.find((x) => x.phone === phone).opted_out, 'yes');
  const silent = await answer(await ask('hello?'), []);
  assert.deepEqual(silent.messages, [], 'nothing is sent to an opted-out customer');
  await answer(await ask('START'), [ai({ reply: 'Welcome back!', language: 'en', lead: lead0, intent: 'other', visit: null })]);
  assert.equal(sheet.Leads.find((x) => x.phone === phone).opted_out, '');
}
{
  // Two messages in one call: a skipped sticker and a text. Each reply must go to its own customer.
  const a = await arrive({ type: 'sticker', sticker: { id: '1' } });
  const b = await arrive({ type: 'text', text: { body: 'price?' } });
  b[0].json.msg.from = '919900000003';
  const p = await prepare([...a, ...b]);
  const textOnly = p.filter((x) => !x.json.skip);
  const o = await run('answer', { Prepare: textOnly, $input: [{ json: ai({ reply: 'Kokapet starts at ₹45,000.', language: 'en', lead: lead0, intent: 'question', visit: null }) }] });
  assert.deepEqual(o[0].json.messages.map((m) => m.to), ['919900000003'], 'replies are paired with the right customer');
}

{
  const [p] = await prepare(await arrive({ type: 'reaction', reaction: { emoji: '👍' } }));
  assert.equal(p.json.skip, true);
  assert.equal(p.json.direct, '', 'a 👍 reaction gets no reply');
  const [v] = await prepare(await arrive({ type: 'audio', audio: { id: '55' } }));
  const [w] = await run('add-voice', { Prepare: [v], $input: [{ json: { error: { message: 'token expired' } } }] });
  assert.ok(!JSON.stringify(w.json.gemini).includes('inlineData'));
  assert.match(w.json.gemini.contents.at(-1).parts[0].text, /could not be downloaded/, 'a failed voice download still gets a reply');
}
{
  const o = await answer(await ask('any plots in Kokapet?'), [ai({ reply: 'Old Banyan in Kokapet is a great fit for you!', language: 'en', lead: lead0, intent: 'question', visit: null })]);
  assert.match(toCustomer(o)[0], /Ravi will confirm/, 'a sold-out project offered in a reply is held back');
  assert.match(toAgent(o)[0], /mentions Old Banyan, which is sold out/);
  const ok = await answer(await ask('Old Banyan?'), [ai({ reply: 'Sorry, Old Banyan is sold out. Green Meadows is close by.', language: 'en', lead: lead0, intent: 'question', visit: null })]);
  assert.match(toCustomer(ok)[0], /sold out/, 'saying it is sold out is fine');
}

console.log('all checks passed');
