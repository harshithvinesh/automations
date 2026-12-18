// What to do with each new WhatsApp message. Writes go out through the nodes after this one.
const HEALTH = /\b(pain|side.?effects?|allerg\w*|dizz\w*|emergency|doctor|vomit\w*|breath\w*|chest|fever|bleed\w*|rash|swell\w*|faint\w*|dard|chakkar|ulti|bukhar)\b/i;
const CONSENT_TEXT = `Hi, thanks for contacting ${STORE}. May we send your order updates and refill reminders here? ` +
  'We only keep your name, number, medicines and dates. Reply STOP any time to stop.';
const HEALTH_TEXT = 'Thank you. We have passed this to our pharmacist, who will reply or call you shortly. ' +
  'We cannot give medical advice here. If it is urgent, please contact a doctor or call 112.';
const base = String($env.WEBHOOK_URL || '').replace(/\/?$/, '/');

const customers = new Map(rows('Read customers', 'phone').map((r) => [String(r.phone), r]));
const meds = rows('Read medicines', 'med_id');
const mine = (phone, statuses) => meds.filter((m) => String(m.phone) === phone && statuses.includes(m.status));

for (const { json: { msg, name } } of $('Check signature').all()) {
  const phone = String(msg.from);
  const c = customers.get(phone) || { phone, name: '', consent_at: '', opted_out: '', last_inbound_at: '' };
  if (!c.name && name) c.name = name;
  c.last_inbound_at = nowIso;
  customers.set(phone, c);
  save.customer(c);

  const body = String((msg.text || {}).body || '').trim();
  const word = body.toUpperCase();
  const reply = msg.type === 'interactive' ? ((msg.interactive || {}).button_reply || {}).id
    : msg.type === 'button' ? (msg.button || {}).payload : '';

  if (word === 'STOP') {
    c.opted_out = 'yes';
    text(phone, `Done. ${STORE} will not message you again. Reply START if you change your mind.`);
    continue;
  }
  if (c.opted_out) {
    if (word === 'START') { c.opted_out = ''; c.consent_at = nowIso; text(phone, 'Welcome back. Reminders are on again.'); }
    continue; // never message someone who said STOP
  }
  if (body && HEALTH.test(body)) {
    call(c, 'health question', body.slice(0, 300));
    text(phone, HEALTH_TEXT);
    continue;
  }
  if (!c.consent_at) {
    if (['YES', 'HAAN'].includes(word) || reply === CONSENT) {
      c.consent_at = nowIso;
      text(phone, 'Thank you. Please send a clear photo of your prescription.');
    } else {
      buttons(phone, CONSENT_TEXT, [[CONSENT, 'Yes, I agree']]);
    }
    continue;
  }
  if (msg.type === 'image') {
    const mediaId = (msg.image || {}).id;
    save.order({ order_id: id('R'), phone, name: c.name, kind: 'new', photo: `${base}webhook/photo?id=${mediaId}`, medicines: '',
      status: 'Waiting', total: '', pharmacist: '', created_at: nowIso, processed: '' });
    text(phone, 'Got your prescription. Our pharmacist will check it and message you with the total.');
  } else if (reply === YES) {
    const again = mine(phone, ACTIVE);
    for (const m of again) { m.status = 'reorder'; save.med(m); }
    // Pre-fill last time's medicines so the pharmacist only checks them.
    const medicines = again.map((m) => [m.drug, m.qty, m.dose, dosesPerDay(m.dose) ? '' : m.days].filter((x) => x !== '').join(', ')).join('\n');
    save.order({ order_id: id('R'), phone, name: c.name, kind: 'repeat', photo: '', medicines, status: 'Waiting', total: '',
      pharmacist: '', created_at: nowIso, processed: '' });
    text(phone, 'Thanks. Our pharmacist will check your repeat order and send you the total shortly.');
  } else if (reply === LATER) {
    const sent = mine(phone, ['reminder_sent']);
    if (sent.length && Math.max(...sent.map((m) => Number(m.snoozes || 0))) >= MAX_SNOOZES) {
      for (const m of sent) { m.status = 'escalated'; save.med(m); }
      call(c, 'snoozed twice');
      text(phone, 'No problem. Our pharmacist will give you a call.');
    } else {
      for (const m of sent) {
        Object.assign(m, { status: 'reminder_set', remind_on: addDays(todayIst(), 2), snoozes: Number(m.snoozes || 0) + 1,
          sent_on: '', followed_up: '' });
        save.med(m);
      }
      text(phone, 'No problem. We will remind you again in 2 days.');
    }
  } else if (reply === TALK) {
    call(c, 'talk to pharmacist');
    text(phone, 'Our pharmacist will call you shortly.');
  } else {
    text(phone, 'To order, send a photo of your prescription. To stop messages, reply STOP.');
  }
}
return result();
