// Runs the Code-node logic outside n8n with a fake sheet, so the refill rules are tested. Run: node test.mjs
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const shared = readFileSync('logic/_shared.js', 'utf8');
const AsyncFn = Object.getPrototypeOf(async function () {}).constructor;
const sheet = { Customers: [], Orders: [], Medicines: [], 'To call': [] };
const KEY = { Customers: 'phone', Orders: 'order_id', Medicines: 'med_id' };
const memory = {};
let env = { STORE_NAME: 'Sharma Medicos', WHATSAPP_APP_SECRET: 'secret', WHATSAPP_VERIFY_TOKEN: 'vt', WEBHOOK_URL: 'https://x.test/' };

// Run one Code node. inputs: node name -> items. Applies its output to the fake sheet like the Save nodes do.
async function run(file, inputs = {}, withShared = true) {
  const src = (withShared ? shared + '\n' : '') + readFileSync(`logic/${file}.js`, 'utf8');
  const items = (name) => {
    const tab = { 'Read customers': 'Customers', 'Read orders': 'Orders', 'Read medicines': 'Medicines' }[name];
    return tab ? (sheet[tab].length ? sheet[tab].map((r) => ({ json: { ...r } })) : [{ json: {} }]) : inputs[name];
  };
  const fn = new AsyncFn('$env', '$', '$input', '$getWorkflowStaticData', 'require', src);
  const ctx = { helpers: { getBinaryDataBuffer: async () => inputs.raw } };
  const res = await fn.call(ctx, env, (n) => ({ all: () => items(n), first: () => items(n)[0] }),
    { first: () => inputs.$input[0], all: () => inputs.$input }, () => memory, require);
  const o = res[0]?.json;
  if (o && o.messages) {
    for (const [tab, list] of [['Customers', o.customers], ['Orders', o.orders], ['Medicines', o.medicines]]) {
      for (const r of list) {
        const i = sheet[tab].findIndex((x) => String(x[KEY[tab]]) === String(r[KEY[tab]]));
        if (i >= 0) Object.assign(sheet[tab][i], r); else sheet[tab].push(r);
      }
    }
    sheet['To call'].push(...o.toCall);
  }
  return res;
}

let seq = 0;
const phone = '919900000001';
async function say(msg) {
  const body = JSON.stringify({ entry: [{ changes: [{ value: { contacts: [{ wa_id: phone, profile: { name: 'Rajesh Kumar' } }],
    messages: [{ id: 'wamid.' + ++seq, from: phone, ...msg }] } }] }] });
  const raw = Buffer.from(body);
  const sig = 'sha256=' + createHmac('sha256', 'secret').update(raw).digest('hex');
  const msgs = await run('check-signature', { raw, $input: [{ json: { headers: { 'x-hub-signature-256': sig } } }] }, false);
  const out = await run('incoming', { 'Check signature': msgs });
  return out[0].json.messages;
}
const at = (iso) => (env = { ...env, NOW_OVERRIDE: iso });
const textOf = (m) => m.text?.body || m.interactive?.body?.text || `[template ${m.template?.name}]`;

// Helpers on their own
const h = new AsyncFn('$env', '$', shared + 'return { dosesPerDay, plan, inr };');
const { dosesPerDay, plan, inr } = await h(env, () => ({ all: () => [] }));
assert.equal(dosesPerDay('1-0-1'), 2);
assert.equal(dosesPerDay('1/2-0-1'), 1.5);
assert.equal(dosesPerDay('SOS'), null);
assert.deepEqual(plan('2026-12-01', 30), ['2026-12-30', '2026-12-27']);
assert.deepEqual(plan('2026-12-01', 2), ['2026-12-02', '2026-12-01'], 'reminder never before the order');
assert.deepEqual(plan('2026-12-20', 30, '2026-12-25'), ['2027-01-24', '2027-01-21'], 'early refill carries leftover days');
assert.equal(inr(125000), '₹1,25,000');

// Webhook security
assert.deepEqual(await run('check-signature', { raw: Buffer.from('{}'), $input: [{ json: { headers: { 'x-hub-signature-256': 'sha256=bad' } } }] }, false), []);
const vt = (t) => run('verify-token', { $input: [{ json: { query: { 'hub.mode': 'subscribe', 'hub.verify_token': t, 'hub.challenge': '42' } } }] }, false);
assert.deepEqual((await vt('vt'))[0].json, { ok: true, body: '42' });
assert.equal((await vt('nope'))[0].json.ok, false);
await assert.rejects(run('photo-id', { $input: [{ json: { query: { id: '../me' } } }] }, false));

// Full journey: hi -> consent -> photo -> approve -> 9 am reminder -> Yes, send -> repeat approved
at('2026-12-01T04:00:00Z');
let m = await say({ type: 'text', text: { body: 'hi' } });
assert.equal(m[0].interactive.action.buttons[0].reply.id, 'CONSENT_YES');
m = await say({ type: 'interactive', interactive: { button_reply: { id: 'CONSENT_YES' } } });
assert.match(textOf(m[0]), /photo of your prescription/);
m = await say({ type: 'image', image: { id: '1234567' } });
assert.equal(sheet.Orders.length, 1);
assert.equal(sheet.Orders[0].photo, 'https://x.test/webhook/photo?id=1234567');

// Same message delivered twice by Meta: handled once.
seq--; m = await say({ type: 'image', image: { id: '1234567' } });
assert.equal(m.length, 0); assert.equal(sheet.Orders.length, 1);

// Pharmacist fills in the sheet and approves.
const order = sheet.Orders[0];
Object.assign(order, { status: 'Approved', total: 1250, pharmacist: 'Anil', medicines: 'Metformin 500 60 1-0-1' });
let a = (await run('approve'))[0].json;
assert.equal(a.messages.length, 0, 'a line it cannot read goes back to the pharmacist');
assert.equal(order.status, 'Waiting'); assert.equal(sheet['To call'].at(-1).reason, 'fix medicines');
Object.assign(order, { status: 'Approved', medicines: 'Metformin 500, 60, 1-0-1\nInhaler, 1, SOS' });
a = (await run('approve'))[0].json;
assert.match(textOf(a.messages[0]), /Verified by Anil[\s\S]*₹1,250[\s\S]*27 Dec/);
const met = () => sheet.Medicines.find((x) => x.drug === 'Metformin 500' && x.order_id === order.order_id);
assert.equal(met().remind_on, '2026-12-27');
assert.equal(sheet.Medicines.find((x) => x.drug === 'Inhaler').status, 'no_reminder');
assert.equal((await run('approve'))[0].json.messages.length, 0, 'approved once only');

// 9 am, 26 Dec: nothing due. 27 Dec: reminder. But last message was 1 Dec, so no 24h window and no template -> call.
at('2026-12-26T03:30:00Z'); assert.equal((await run('daily'))[0].json.messages.length, 0);
at('2026-12-27T03:30:00Z');
let d = (await run('daily'))[0].json;
assert.equal(d.messages.length, 0); assert.equal(d.toCall[0].reason, 'reminder not sent');
env.REMINDER_TEMPLATE = 'refill_reminder';
d = (await run('daily'))[0].json;
assert.equal(d.messages[0].type, 'template');
assert.equal(met().status, 'reminder_sent');
assert.equal((await run('daily'))[0].json.messages.length, 0, 'reminded once a day');

// Customer taps "Yes, send" -> repeat order, pre-filled with last time's medicines; leftover days carry over.
at('2026-12-27T05:00:00Z');
m = await say({ type: 'button', button: { payload: 'REFILL_YES' } });
assert.match(textOf(m[0]), /repeat order/);
const repeat = sheet.Orders.find((o) => o.kind === 'repeat');
assert.equal(repeat.medicines, 'Metformin 500, 60, 1-0-1', 'repeat order is pre-filled');
Object.assign(repeat, { status: 'Approved', total: 600, pharmacist: 'Anil' });
a = (await run('approve'))[0].json;
assert.match(textOf(a.messages[0]), /Metformin 500 × 60/);
assert.equal(met().status, 'refilled');
const next = () => sheet.Medicines.find((x) => x.order_id === repeat.order_id);
assert.equal(next().last_dose, '2027-01-29', 'new stock starts after the old runs out on 30 Dec');

// Snooze twice, then the third "later" goes to the pharmacist.
for (const day of ['2027-01-26', '2027-01-28', '2027-01-30']) {
  at(day + 'T03:30:00Z'); await run('daily');
  m = await say({ type: 'interactive', interactive: { button_reply: { id: 'REFILL_LATER' } } });
}
assert.match(textOf(m[0]), /pharmacist will give you a call/);
assert.equal(next().status, 'escalated');

// Health words and STOP.
m = await say({ type: 'text', text: { body: 'I feel dizzy after the tablet' } });
assert.match(textOf(m[0]), /cannot give medical advice/);
assert.equal(sheet['To call'].at(-1).reason, 'health question');
m = await say({ type: 'text', text: { body: 'stop' } });
assert.match(textOf(m[0]), /will not message you again/);
m = await say({ type: 'text', text: { body: 'hello?' } });
assert.equal(m.length, 0, 'silent after STOP');
at('2027-02-10T03:30:00Z'); assert.equal((await run('daily'))[0].json.messages.length, 0);

console.log('all checks passed');
