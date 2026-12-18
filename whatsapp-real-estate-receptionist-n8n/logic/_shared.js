// ---- shared helpers (build.mjs puts this at the top of every Code node) ----
const AGENCY = $env.AGENCY_NAME || 'Greenfield Plots (demo)';
const AGENT = $env.AGENT_NAME || 'Ravi';
const NOW = $env.NOW_OVERRIDE ? new Date($env.NOW_OVERRIDE) : new Date();
const nowIso = NOW.toISOString();
const HISTORY = 12;
const MAX_REPLY = 4000;
const FALLBACK = `Thanks! ${AGENT} from ${AGENCY} will reply shortly.`;
const CONFIRM = `Good question. ${AGENT} will confirm the exact details for you shortly.`;

const todayIst = () => new Date(NOW.getTime() + 5.5 * 3600e3).toISOString().slice(0, 10);

// Rows from a Google Sheets "read" node; an empty tab gives one empty item, which is dropped here.
const rows = (node, key) => $(node).all().map((i) => ({ ...i.json })).filter((r) => r[key] !== undefined && r[key] !== '')
  .map((r) => { delete r.row_number; return r; });

// The model is asked for JSON but may wrap it in ``` fences or add a sentence around it.
function parseAi(text) {
  const s = String(text ?? '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b < a) return null;
  try {
    const j = JSON.parse(s.slice(a, b + 1));
    return j && typeof j.reply === 'string' && j.reply.trim() ? j : null;
  } catch (e) { return null; }
}

// Amounts in a reply or message, with how precisely they were written: "₹45,000" (exact), "67.5 lakhs" (to ₹10,000), "₹1.2 Cr" (to ₹10 L).
// Dates are removed first so "2026-12-20" isn't read as ₹2,026.
const UNITS = [[/^(crores?|cr|కోట్లు|కోటి|करोड़)$/i, 1e7], [/^(lakhs?|lacs?|l|లక్షలు|లక్షల|లక్ష|लाख)$/i, 1e5], [/^k$/i, 1e3]];
function amountsIn(text) {
  let s = String(text ?? '').replace(/\d{4}-\d{2}-\d{2}|\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}/g, ' ');
  const found = [];
  s = s.replace(/(\d+(?:\.\d+)?)\s*(crores?|cr|lakhs?|lacs?|l|k|కోట్లు|కోటి|లక్షలు|లక్షల|లక్ష|करोड़|लाख)(?![a-z])/gi, (m, n, u) => {
    const unit = UNITS.find(([re]) => re.test(u))[1];
    const decimals = (n.split('.')[1] || '').length;
    found.push({ value: Math.round(Number(n) * unit), step: unit / 10 ** decimals });
    return ' ';
  });
  for (const x of s.match(/\d{1,3}(?:,\d{2,3})+|\d+/g) || []) found.push({ value: Number(x.replace(/,/g, '')), step: 1 });
  return found.filter((a) => a.value >= 1000);
}
const numbersIn = (text) => amountsIn(text).map((a) => a.value);

const priceOf = (l) => Number(String(l.price_per_sq_yd ?? '').replace(/[^\d.]/g, '')) || 0; // Sheets may send "78,000"
const sizesOf = (l) => String(l.plot_sizes_sq_yd ?? '').split(/[^\d.]+/).filter(Boolean).map(Number);
const available = (listings) => listings.filter((l) => String(l.status || '').toLowerCase() !== 'sold out');

// Never invent a price: every amount must come from the sheet (a price, a size, or price × size) or from the customer.
// A rounded amount ("₹1.2 Cr") passes if it rounds from a real one, within 5% at most.
function checkReply(reply, listings, customerTexts) {
  const allowed = customerTexts.flatMap(numbersIn);
  for (const l of listings) {
    const price = priceOf(l);
    allowed.push(price);
    for (const s of sizesOf(l)) allowed.push(s, Math.round(price * s));
  }
  const bad = amountsIn(reply).filter((a) => !allowed.some((v) => Math.abs(v - a.value) <= Math.min(a.step / 2, a.value * 0.05)))
    .map((a) => a.value);
  return { ok: bad.length === 0, bad };
}

// Simple rules, not the AI's opinion, so the agent can see why a lead is Hot.
function scoreLead(lead, listings, visitBooked) {
  if (visitBooked) return 'Hot';
  const area = String(lead.area_wanted || '').toLowerCase();
  const pool = available(listings).filter((l) => !area || String(l.area || '').toLowerCase().includes(area));
  const cheapest = Math.min(...pool.flatMap((l) => sizesOf(l).map((s) => priceOf(l) * s)));
  const budget = Number(lead.budget_rupees) || 0, months = Number(lead.timeline_months) || 0;
  if (budget && budget >= cheapest && months && months <= 3) return 'Hot';
  return budget || area || months ? 'Warm' : 'Cold';
}

const out = { messages: [], leads: {}, chats: [], visits: [], alerts: [] };
const text = (to, body) => out.messages.push({ messaging_product: 'whatsapp', to, type: 'text', text: { body: String(body).slice(0, MAX_REPLY) } });
const alertAgent = (body) => { if ($env.AGENT_PHONE) text($env.AGENT_PHONE, body); out.alerts.push(body); };
const result = () => [{ json: { messages: out.messages, leads: Object.values(out.leads), chats: out.chats, visits: out.visits, alerts: out.alerts } }];
// ---- end of shared helpers ----
