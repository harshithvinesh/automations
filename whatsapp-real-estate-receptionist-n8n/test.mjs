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
const prepare = (msgs, binaries = []) => run('prepare', { 'Check signature': msgs, $input: msgs.map((m, i) => ({ json: m.json, binary: binaries[i] })) });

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
  const [p] = await prepare(await arrive({ type: 'audio', audio: { id: '123', mime_type: 'audio/ogg; codecs=opus' } }), [{ audio: { fake: 'OggS' } }]);
  const last = p.json.gemini.contents.at(-1);
  assert.equal(last.parts.at(-1).inlineData.mimeType, 'audio/ogg');
  assert.equal(last.parts.at(-1).inlineData.data, Buffer.from('OggS').toString('base64'));
  assert.equal(p.json.text, '[voice note]');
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

console.log('all checks passed');
