// ---- shared helpers (build.mjs puts this at the top of every Code node) ----
const STORE = $env.STORE_NAME || 'Sharma Medicos';
const LEAD_DAYS = 3;
const MAX_SNOOZES = 2;
const ACTIVE = ['reminder_set', 'reminder_sent', 'escalated', 'at_risk'];
const YES = 'REFILL_YES', LATER = 'REFILL_LATER', TALK = 'REFILL_TALK', CONSENT = 'CONSENT_YES';
const REMINDER_BUTTONS = [[YES, 'Yes, send'], [LATER, 'In 2 days'], [TALK, 'Talk to pharmacist']];
const NOW = $env.NOW_OVERRIDE ? new Date($env.NOW_OVERRIDE) : new Date();
const nowIso = NOW.toISOString();
const DAY = 864e5;

// Dates are 'YYYY-MM-DD' strings in India time.
const todayIst = () => new Date(NOW.getTime() + 5.5 * 3600e3).toISOString().slice(0, 10);
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
const fmt = (d) => { const x = new Date(d + 'T00:00:00Z'); return `${x.getUTCDate()} ${x.toLocaleString('en', { month: 'short', timeZone: 'UTC' })}`; };
const inr = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');

// '1-0-1' -> 2, '1/2-0-1' -> 1.5. Anything else ('SOS', 'as directed') -> null, so a person sets the days.
function dosesPerDay(pattern) {
  const parts = String(pattern || '').trim().split('-');
  if (parts.length !== 3) return null;
  let total = 0;
  for (const p of parts.map((s) => s.trim())) {
    let m;
    if ((m = p.match(/^(\d+)\/(\d+)$/)) && Number(m[2]) > 0) total += Number(m[1]) / Number(m[2]);
    else if (/^\d+(\.\d+)?$/.test(p)) total += Number(p);
    else return null;
  }
  return total || null;
}

// Returns [lastDose, remindOn]. carryFrom: the last dose of stock the customer still has (early refill).
function plan(dispensedOn, daysSupply, carryFrom) {
  const start = carryFrom && carryFrom >= dispensedOn ? addDays(carryFrom, 1) : dispensedOn;
  const last = addDays(start, daysSupply - 1);
  const remind = addDays(last, -LEAD_DAYS);
  return [last, remind < dispensedOn ? dispensedOn : remind];
}

// WhatsApp only allows free-form messages within 24 hours of the customer's last message.
const inWindow = (c) => !!(c && c.last_inbound_at) && NOW - Date.parse(c.last_inbound_at) < DAY;

// Rows from a Google Sheets "read" node; an empty tab gives one empty item, which is dropped here.
const rows = (node, key) => $(node).all().map((i) => ({ ...i.json })).filter((r) => r[key] !== undefined && r[key] !== '')
  .map((r) => { delete r.row_number; return r; });
const id = (prefix) => prefix + NOW.getTime().toString(36) + Math.random().toString(36).slice(2, 6);

const out = { messages: [], customers: {}, orders: {}, medicines: {}, toCall: [] };
const text = (to, body) => out.messages.push({ messaging_product: 'whatsapp', to, type: 'text', text: { body } });
const buttons = (to, body, btns) => out.messages.push({ messaging_product: 'whatsapp', to, type: 'interactive',
  interactive: { type: 'button', body: { text: body }, action: { buttons: btns.map(([i, t]) => ({ type: 'reply', reply: { id: i, title: t } })) } } });
const call = (c, reason, detail = '') => out.toCall.push({ phone: c.phone, name: c.name || '', reason, detail, created_at: nowIso, done: '' });
const save = { customer: (c) => (out.customers[c.phone] = c), order: (o) => (out.orders[o.order_id] = o), med: (m) => (out.medicines[m.med_id] = m) };
const result = () => [{ json: { messages: out.messages, customers: Object.values(out.customers), orders: Object.values(out.orders),
  medicines: Object.values(out.medicines), toCall: out.toCall } }];
// ---- end of shared helpers ----
