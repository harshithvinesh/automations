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

// Amounts of 1,000 or more, with Indian (60,00,000) or western (6,000,000) commas.
const numbersIn = (text) => (String(text ?? '').match(/\d{1,3}(?:,\d{2,3})+|\d+/g) || [])
  .map((x) => Number(x.replace(/,/g, ''))).filter((n) => n >= 1000);

const priceOf = (l) => Number(String(l.price_per_sq_yd ?? '').replace(/[^\d.]/g, '')) || 0; // Sheets may send "78,000"
const sizesOf = (l) => String(l.plot_sizes_sq_yd ?? '').split(/[^\d.]+/).filter(Boolean).map(Number);
const available = (listings) => listings.filter((l) => String(l.status || '').toLowerCase() !== 'sold out');

// Never invent a price: every amount must come from the sheet (a price, a size, or price × size) or from the customer.
function checkReply(reply, listings, customerTexts) {
  const allowed = new Set(customerTexts.flatMap(numbersIn));
  for (const l of listings) {
    const price = priceOf(l);
    allowed.add(price);
    for (const s of sizesOf(l)) { allowed.add(s); allowed.add(Math.round(price * s)); }
  }
  const bad = numbersIn(reply).filter((n) => !allowed.has(n));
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
