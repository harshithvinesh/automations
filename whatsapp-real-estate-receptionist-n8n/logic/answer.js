// Check each AI answer before anything is sent, then reply, save the lead and chat, book visits and tell the agent.
// Items arrive either straight from Prepare (skip: no AI needed) or as Gemini's response; each finds its Prepare item by pairing.
const listings = rows('Read listings', 'project');
const byName = (p) => listings.find((l) => String(l.project).toLowerCase() === String(p || '').trim().toLowerCase());
const lakh = (n) => (n ? `₹${Math.round(n / 1e5 * 10) / 10} L` : 'budget ?');
const LEAD_FIELDS = ['name', 'language', 'area_wanted', 'budget_rupees', 'plot_size_sq_yd', 'timeline_months', 'funding'];

const inputs = $input.all();
for (let i = 0; i < inputs.length; i++) {
  const p = $('Prepare').itemMatching(i).json;
  const phone = p.phone;
  const lead = { ...p.lead, phone, name: p.lead.name || p.name || '' };
  const chat = (from, text, sec = 0) => out.chats.push({ phone, at: new Date(NOW.getTime() + sec * 1000).toISOString(), from, text });
  chat('customer', p.text);

  if (p.skip) {
    if (p.direct) { text(phone, p.direct); chat('bot', p.direct, 1); }
    out.leads[phone] = { phone, opted_out: lead.opted_out || '', last_message_at: nowIso };
    continue;
  }

  const g = inputs[i].json;
  const a = g.error ? null : parseAi(g.candidates?.[0]?.content?.parts?.[0]?.text);
  const events = [];
  let reply;
  if (!a) {
    reply = FALLBACK;
    events.push('AI unavailable, please reply yourself');
  } else {
    for (const k of LEAD_FIELDS) {
      const v = k === 'language' ? a.language : a.lead?.[k];
      if (v !== null && v !== undefined && v !== '') lead[k] = v;
    }
    reply = a.reply;
    const check = checkReply(reply, listings, p.customerTexts || []);
    if (!check.ok) {
      reply = CONFIRM;
      events.push(`Reply held back: ₹${check.bad.map((n) => n.toLocaleString('en-IN')).join(', ₹')} is not in Listings`);
    }
    const soldOut = listings.filter((l) => !available([l]).length && reply.toLowerCase().includes(String(l.project).toLowerCase()));
    if (soldOut.length && !/sold/i.test(reply)) {
      reply = CONFIRM;
      events.push(`Reply held back: it mentions ${soldOut.map((l) => l.project).join(', ')}, which is sold out`);
    }
    if (a.intent === 'book_visit' && a.visit) {
      const l = byName(a.visit.project);
      const day = String(a.visit.day || '');
      const why = !l ? `${a.visit.project} is not in Listings`
        : available([l]).length === 0 ? `${l.project} is sold out`
        : !/^\d{4}-\d{2}-\d{2}$/.test(day) || day < todayIst() ? `the day "${day}" is not a future date` : '';
      if (why) {
        reply = `${AGENT} will confirm the visit with you shortly.`;
        events.push(`Visit not booked: ${why}`);
      } else {
        out.visits.push({ phone, name: lead.name, project: l.project, day, time: String(a.visit.time || ''), booked_at: nowIso, status: 'booked' });
        events.push(`Visit booked: ${l.project}, ${day}, ${a.visit.time}`);
      }
    }
    if (a.intent === 'human') events.push('Wants to talk to a person');
  }

  const wasHot = p.lead.score === 'Hot';
  const score = wasHot ? 'Hot' : scoreLead(lead, listings, out.visits.some((v) => v.phone === phone)); // once Hot, stays Hot
  const summary = `${lead.area_wanted || 'area ?'} · ${lakh(Number(lead.budget_rupees))} · ${lead.timeline_months ? lead.timeline_months + ' months' : 'when ?'}`;
  const newlyHot = score === 'Hot' && !wasHot && !events.some((e) => e.startsWith('Visit booked'));
  if (newlyHot) events.push('Budget fits and buying soon');
  if (events.length) {
    alertAgent(`${score === 'Hot' ? '🔥 Hot lead' : '📞 Lead'}: ${lead.name || phone} (+${phone})\n${summary}\n${events.join('. ')}`);
    lead.handed_over = 'yes';
  }

  text(phone, reply);
  chat('bot', out.messages.findLast((m) => m.to === phone).text.body, 1);
  out.leads[phone] = { ...lead, score, summary, last_message_at: nowIso };
}
return result();
