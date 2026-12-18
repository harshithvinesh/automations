// Build one Gemini request per incoming message: the rules, the listings, this customer's chat so far, and the new message.
// Voice notes are downloaded after this node (see add-voice.js). STOP / START, opted-out customers and message types we can't read are answered here without the AI (skip: true).
const listings = rows('Read listings', 'project');
const leads = Object.fromEntries(rows('Read leads', 'phone').map((l) => [String(l.phone), l]));
const chats = rows('Read chats', 'phone');

const table = listings.map((l) => [l.project, l.area, `sizes ${l.plot_sizes_sq_yd} sq yd`, `₹${l.price_per_sq_yd} per sq yd`,
  l.approval, l.facing, l.amenities, l.location_link, l.photo_link, l.notes,
  String(l.status || '').toLowerCase() === 'sold out' ? 'SOLD OUT' : 'available'].filter(Boolean).join(' | ')).join('\n');

const system = `You are the WhatsApp receptionist for ${AGENCY}, a plot agency near Hyderabad. ${AGENT} is the agent.
Today is ${todayIst()} (India time).

Listings (the only facts you know):
${table}

Rules:
- Answer only from the listings. Never invent a price, size, approval, discount, loan offer, legal opinion or return on investment. If something isn't in the listings, say ${AGENT} will confirm it.
- Never offer or book a SOLD OUT project.
- Reply in the customer's language: English, Hindi or Telugu, including Hindi or Telugu typed in English letters. Keep replies short and warm, like a polite office assistant. One question at a time, never a form.
- Over the chat, find out: area wanted, budget, plot size, when they want to buy, loan or own funds.
- To book a site visit, agree a project, a day (YYYY-MM-DD, today or later) and a time.
- If they ask for a person or the agent, say ${AGENT} will call them.

Answer with JSON only, in exactly this shape:
{"reply": string, "language": "en"|"hi"|"te",
 "lead": {"name": string, "area_wanted": string, "budget_rupees": number|null, "plot_size_sq_yd": number|null, "timeline_months": number|null, "funding": "loan"|"own"|""},
 "intent": "question"|"book_visit"|"human"|"other",
 "visit": {"project": string, "day": "YYYY-MM-DD", "time": string} | null}`;

const msgs = $('Check signature').all();
const outItems = [];
for (let i = 0; i < msgs.length; i++) {
  const { msg, name } = msgs[i].json;
  const phone = String(msg.from);
  const lead = { ...(leads[phone] || {}), phone };
  const body = msg.type === 'text' ? String(msg.text?.body || '').trim() : '';
  const word = body.toUpperCase();
  const base = { phone, name: name || lead.name || '', lead, skip: true, direct: '' };

  if (word === 'STOP') {
    outItems.push({ json: { ...base, text: body, lead: { ...lead, opted_out: 'yes' },
      direct: `Done, we won't message you again. Send START any time to chat with ${AGENCY}.` } });
    continue;
  }
  if (lead.opted_out === 'yes' && word !== 'START') { outItems.push({ json: { ...base, text: body } }); continue; }
  if (word === 'START') lead.opted_out = '';
  if (msg.type === 'reaction') { outItems.push({ json: { ...base, text: `[reaction ${msg.reaction?.emoji || ''}]` } }); continue; } // a 👍 needs no reply
  if (!body && msg.type !== 'audio') {
    outItems.push({ json: { ...base, text: `[${msg.type}]`, direct: 'Thanks! Could you type what you are looking for? Area, budget or plot size helps.' } });
    continue;
  }

  const all = chats.filter((c) => String(c.phone) === phone).sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const history = all.slice(-HISTORY);
  const turn = { role: 'user', parts: [{ text: body || 'The customer sent this voice note. Understand it and reply.' }] };
  const known = Object.entries(lead).filter(([k, v]) => v !== '' && v != null && !['phone', 'summary', 'last_message_at', 'handed_over', 'opted_out'].includes(k));
  outItems.push({ json: {
    ...base, skip: false, text: body || '[voice note]', mediaId: msg.type === 'audio' ? String(msg.audio?.id || '') : '',
    customerTexts: [...all.filter((c) => c.from === 'customer').map((c) => String(c.text)), body],
    gemini: {
      systemInstruction: { parts: [{ text: system + (known.length ? `\n\nAlready known about this customer: ${JSON.stringify(Object.fromEntries(known))}` : '') }] },
      contents: [...history.map((c) => ({ role: c.from === 'bot' ? 'model' : 'user', parts: [{ text: String(c.text) }] })), turn],
      generationConfig: { responseMimeType: 'application/json', temperature: 0.4 },
    },
  } });
}
return outItems;
