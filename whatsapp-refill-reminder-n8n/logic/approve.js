// Orders the pharmacist marked Approved or Rejected in the sheet, and not handled yet.
const customers = new Map(rows('Read customers', 'phone').map((r) => [String(r.phone), r]));
const meds = rows('Read medicines', 'med_id');
const today = todayIst();
const tell = (c, body) => (inWindow(c) ? text(c.phone, body) : call(c, 'call customer', `Could not message (more than 24 h since they wrote): ${body.slice(0, 120)}`));

for (const o of rows('Read orders', 'order_id')) {
  const status = String(o.status || '').trim().toLowerCase();
  if (o.processed || !['approved', 'rejected'].includes(status)) continue;
  const phone = String(o.phone);
  const c = customers.get(phone) || { phone, name: o.name || '', last_inbound_at: '' };
  const pharmacist = String(o.pharmacist || '').trim() || 'our pharmacist';
  o.processed = nowIso;
  save.order(o);

  if (status === 'rejected') {
    for (const m of meds.filter((m) => String(m.phone) === phone && m.status === 'reorder')) { m.status = 'reminder_set'; save.med(m); }
    call(c, 'call customer', `Order ${o.order_id} rejected by ${pharmacist}.`);
    tell(c, `${pharmacist}, our pharmacist, needs to check something with you and will call you shortly.`);
    continue;
  }

  // The pharmacist types one medicine per line: "name, qty, dose" or "name, qty, dose, days" (days when the dose is SOS etc.).
  const lines = [], bad = [];
  for (const line of String(o.medicines || '').split(/[\n;]/).map((l) => l.trim()).filter(Boolean)) {
    const [drug, qty, dose = '', days = ''] = line.split(',').map((x) => x.trim());
    if (drug && Number(qty) > 0) lines.push({ med_id: id('M'), order_id: o.order_id, phone, drug, qty: Number(qty), dose, days });
    else bad.push(line);
  }
  if (!lines.length || bad.length) {
    Object.assign(o, { processed: '', status: 'Waiting' });
    call(c, 'fix medicines', `Order ${o.order_id}: write each medicine as "name, qty, dose", then set Approved again.` +
      (bad.length ? ` Could not read: ${bad.join(' / ').slice(0, 150)}` : ''));
    continue;
  }

  const reminders = [];
  for (const m of lines) {
    const per = dosesPerDay(m.dose);
    const days = Number(m.days) > 0 ? Math.floor(Number(m.days)) : per ? Math.floor(Number(m.qty) / per) : 0;
    const old = meds.filter((x) => String(x.phone) === phone && x.order_id !== o.order_id &&
      String(x.drug).trim().toLowerCase() === String(m.drug).trim().toLowerCase() &&
      ['reorder', ...ACTIVE].includes(x.status)).sort((a, b) => String(b.last_dose).localeCompare(String(a.last_dose)))[0];
    if (old) { old.status = 'refilled'; save.med(old); }
    Object.assign(m, { phone, dispensed_on: today, snoozes: 0, sent_on: '', followed_up: '' });
    if (days > 0) {
      const [last, remind] = plan(today, days, old && old.last_dose);
      Object.assign(m, { days, last_dose: last, remind_on: remind, status: 'reminder_set' });
      reminders.push(remind);
    } else {
      Object.assign(m, { last_dose: '', remind_on: '', status: 'no_reminder' }); // inhaler, drops, "as needed"
    }
    save.med(m);
  }
  // Anything from the last order the pharmacist did not dispense again (for example the doctor stopped it).
  for (const m of meds.filter((m) => String(m.phone) === phone && m.status === 'reorder')) { m.status = 'stopped'; save.med(m); }

  let body = `Verified by ${pharmacist}, our pharmacist.\n\n` + lines.map((m) => `• ${m.drug} × ${m.qty}`).join('\n') +
    `\n\nYour order total is ${inr(o.total)}.`;
  if (reminders.length) body += ` We will remind you before they run out, around ${fmt(reminders.sort()[0])}.`;
  tell(c, body);
}
return result();
