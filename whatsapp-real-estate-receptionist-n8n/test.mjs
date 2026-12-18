// Runs the Code-node logic outside n8n with a fake sheet. Run: node test.mjs
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const shared = readFileSync('logic/_shared.js', 'utf8');
const AsyncFn = Object.getPrototypeOf(async function () {}).constructor;
let env = { AGENCY_NAME: 'Greenfield Plots (demo)', AGENT_NAME: 'Ravi', AGENT_PHONE: '919900000099', NOW_OVERRIDE: '2026-12-18T06:00:00Z' };

// Loads the shared helpers on their own, for unit tests.
const helpers = async () => new AsyncFn('$env', '$', shared + 'return { parseAi, numbersIn, checkReply, scoreLead, todayIst };')(env, () => ({ all: () => [] }));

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

console.log('all checks passed');
