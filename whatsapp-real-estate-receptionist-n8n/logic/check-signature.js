// Accept only calls signed by Meta, then list the new messages (WhatsApp sometimes sends the same one twice).
const crypto = require('crypto');
const secret = $env.WHATSAPP_APP_SECRET || '';
const raw = await this.helpers.getBinaryDataBuffer(0, 'data');
const got = String(($input.first().json.headers || {})['x-hub-signature-256'] || '');
const want = 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex');
if (!secret || got.length !== want.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want))) {
  return []; // not from Meta: ignore it
}
let body;
try { body = JSON.parse(raw.toString('utf8')); } catch (e) { return []; }

const memory = $getWorkflowStaticData('global');
memory.seen = memory.seen || [];
const items = [];
for (const entry of body.entry || []) {
  for (const change of entry.changes || []) {
    const v = change.value || {};
    const names = Object.fromEntries((v.contacts || []).map((c) => [c.wa_id, (c.profile || {}).name || '']));
    for (const msg of v.messages || []) {
      if (memory.seen.includes(msg.id)) continue;
      memory.seen.push(msg.id);
      items.push({ json: { msg, name: names[msg.from] || '' } });
    }
  }
}
memory.seen = memory.seen.slice(-500);
return items;
