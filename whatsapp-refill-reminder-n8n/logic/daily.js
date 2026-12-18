// The 9 am check. Safe to run more than once a day: each medicine is reminded once.
const today = todayIst();
const customers = rows('Read customers', 'phone');
const meds = rows('Read medicines', 'med_id');
const mine = (phone, status) => meds.filter((m) => String(m.phone) === String(phone) && m.status === status);

function remind(c, list, followUp) {
  const drugs = list.map((m) => m.drug).join(', ');
  const first = String(c.name || '').split(' ')[0] || 'there';
  const runsOut = fmt(list.map((m) => m.last_dose).sort()[0]);
  const body = followUp
    ? `Hi ${first}, just checking: your medicines (${drugs}) run out around ${runsOut}. Shall we send them?`
    : `Hi ${first}, your medicines (${drugs}) will run out around ${runsOut}. Shall we send the same order again?`;
  if (inWindow(c)) { buttons(c.phone, body, REMINDER_BUTTONS); return true; }
  if (!$env.REMINDER_TEMPLATE) {
    call(c, 'reminder not sent', 'More than 24 h since they wrote and no REMINDER_TEMPLATE is set.');
    return false;
  }
  out.messages.push({ messaging_product: 'whatsapp', to: c.phone, type: 'template', template: {
    name: $env.REMINDER_TEMPLATE, language: { code: $env.REMINDER_TEMPLATE_LANG || 'en' },
    components: [{ type: 'body', parameters: [first, drugs].map((t) => ({ type: 'text', text: t })) },
      ...[YES, LATER, TALK].map((p, i) => ({ type: 'button', sub_type: 'quick_reply', index: String(i), parameters: [{ type: 'payload', payload: p }] }))] } });
  return true;
}

for (const c of customers) {
  if (!c.consent_at || c.opted_out) continue;
  // One message per customer, listing everything that runs out in the next week.
  const due = mine(c.phone, 'reminder_set').filter((m) => m.remind_on && m.remind_on <= today);
  if (due.length) {
    const list = mine(c.phone, 'reminder_set').filter((m) => m.remind_on && m.remind_on <= addDays(today, 7));
    if (remind(c, list, false)) for (const m of list) { Object.assign(m, { status: 'reminder_sent', sent_on: today }); save.med(m); }
  }
  // No reply for 2 days: one gentle follow-up. Still nothing 2 days later: the store calls.
  const quiet = mine(c.phone, 'reminder_sent').filter((m) => m.sent_on && m.sent_on <= addDays(today, -2));
  if (!quiet.length) continue;
  const fresh = quiet.filter((m) => !m.followed_up);
  if (fresh.length) {
    if (remind(c, fresh, true)) for (const m of fresh) { Object.assign(m, { followed_up: 'yes', sent_on: today }); save.med(m); }
  } else {
    for (const m of quiet) { m.status = 'at_risk'; save.med(m); }
    call(c, 'at risk', 'No reply to the reminder or the follow-up.');
  }
}
return result();
