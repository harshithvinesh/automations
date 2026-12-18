// Builds the three importable n8n workflows in workflows/ from the logic/*.js files.
// Run: node build.mjs   (edit logic/*.js, never the JSON by hand)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const logic = (name, shared = false) =>
  (shared ? readFileSync('logic/_shared.js', 'utf8') + '\n' : '') + readFileSync(`logic/${name}.js`, 'utf8');

const SHEET = { __rl: true, value: '={{ $env.SHEET_ID }}', mode: 'id' };
const GOOGLE = { googleSheetsOAuth2Api: { id: '', name: 'Google Sheets account' } };
const WA_TOKEN = { httpHeaderAuth: { id: '', name: 'WhatsApp token' } };
const GRAPH = 'https://graph.facebook.com/v26.0';

let n = 0;
const node = (name, type, typeVersion, parameters, extra = {}) =>
  ({ id: `n${++n}`, name, type, typeVersion, position: [0, 0], parameters, ...extra });
const code = (name, jsCode) => node(name, 'n8n-nodes-base.code', 2, { jsCode });
// Google Sheets sometimes times out; one timeout at 9 am would skip a whole day of reminders.
const RETRY = { retryOnFail: true, maxTries: 3, waitBetweenTries: 5000 };
const read = (tab) => node(`Read ${tab.toLowerCase()}`, 'n8n-nodes-base.googleSheets', 4.7,
  { operation: 'read', documentId: SHEET, sheetName: { __rl: true, value: tab, mode: 'name' }, options: {} },
  { credentials: GOOGLE, executeOnce: true, alwaysOutputData: true, ...RETRY });
const upsert = (tab, key) => node(`Save ${tab}`, 'n8n-nodes-base.googleSheets', 4.7, {
  operation: key ? 'appendOrUpdate' : 'append', documentId: SHEET, sheetName: { __rl: true, value: tab, mode: 'name' },
  columns: { mappingMode: 'autoMapInputData', value: {}, matchingColumns: key ? [key] : [], schema: [] }, options: {},
}, { credentials: GOOGLE, ...(key ? RETRY : {}) }); // update-or-add is safe to repeat; a plain add could duplicate a row
const send = () => node('Send WhatsApp', 'n8n-nodes-base.httpRequest', 4.3, {
  method: 'POST', url: `=${GRAPH}/{{ $env.WHATSAPP_PHONE_NUMBER_ID }}/messages`,
  authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth',
  sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json) }}', options: {},
}, { credentials: WA_TOKEN, onError: 'continueRegularOutput' });

// After a "decide" Code node: split its result into rows for each tab and messages to send.
function writeOut(decide) {
  const pick = (label, field) => code(label, `return $input.first().json.${field}.map((r) => ({ json: r }));`);
  const pairs = [
    [pick('Customer rows', 'customers'), upsert('Customers', 'phone')],
    [pick('Order rows', 'orders'), upsert('Orders', 'order_id')],
    [pick('Medicine rows', 'medicines'), upsert('Medicines', 'med_id')],
    [pick('People to call', 'toCall'), upsert('To call', null)],
    [pick('Messages', 'messages'), send()],
  ];
  const nodes = pairs.flat();
  const connections = { [decide]: { main: [pairs.map(([p]) => ({ node: p.name, type: 'main', index: 0 }))] } };
  for (const [p, w] of pairs) connections[p.name] = { main: [[{ node: w.name, type: 'main', index: 0 }]] };
  return { nodes, connections };
}

const chain = (...names) => Object.fromEntries(names.slice(0, -1).map((a, i) =>
  [a, { main: [[{ node: names[i + 1], type: 'main', index: 0 }]] }]));

function layout(nodes, connections) {
  // Place nodes left to right by depth so the canvas is readable after import.
  const depth = {}, rowsAt = {};
  const visit = (name, d) => { if ((depth[name] ?? -1) >= d) return; depth[name] = d;
    for (const out of connections[name]?.main || []) for (const c of out) visit(c.node, d + 1); };
  const targets = new Set(Object.values(connections).flatMap((c) => c.main.flat().map((x) => x.node)));
  let lane = 0;
  for (const nd of nodes) if (!targets.has(nd.name)) { visit(nd.name, 0); nd._lane = lane++; }
  for (const nd of nodes) { const d = depth[nd.name] ?? 0; rowsAt[d] = (rowsAt[d] ?? -1) + 1;
    nd.position = [d * 260, rowsAt[d] * 140]; delete nd._lane; }
  return nodes;
}

const workflow = (name, nodes, connections) => ({
  name, nodes: layout(nodes, connections), connections, active: false,
  settings: { executionOrder: 'v1', timezone: 'Asia/Kolkata' }, pinData: {},
});

// 1. Incoming WhatsApp: Meta's webhook check, messages, and the photo link for the pharmacist.
const w1 = (() => {
  const nodes = [
    node('Meta checks the webhook', 'n8n-nodes-base.webhook', 2.1,
      { httpMethod: 'GET', path: 'whatsapp', responseMode: 'responseNode', options: {} }, { webhookId: 'wa-verify' }),
    code('Check verify token', logic('verify-token')),
    node('Answer Meta', 'n8n-nodes-base.respondToWebhook', 1.5,
      { respondWith: 'text', responseBody: '={{ $json.body }}', options: { responseCode: '={{ $json.ok ? 200 : 403 }}' } }),
    node('WhatsApp message in', 'n8n-nodes-base.webhook', 2.1,
      { httpMethod: 'POST', path: 'whatsapp', responseMode: 'onReceived', options: { rawBody: true } }, { webhookId: 'wa-in' }),
    code('Check signature', logic('check-signature')),
    read('Customers'), read('Medicines'),
    code('Decide', logic('incoming', true)),
    node('Pharmacist opens photo', 'n8n-nodes-base.webhook', 2.1,
      { httpMethod: 'GET', path: 'photo', authentication: 'basicAuth', responseMode: 'responseNode', options: {} },
      { webhookId: 'wa-photo', credentials: { httpBasicAuth: { id: '', name: 'Store login' } } }),
    code('Check photo id', logic('photo-id')),
    node('Ask Meta for the photo', 'n8n-nodes-base.httpRequest', 4.3, {
      url: `=${GRAPH}/{{ $json.mediaId }}`, authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth', options: {},
    }, { credentials: WA_TOKEN }),
    node('Download the photo', 'n8n-nodes-base.httpRequest', 4.3, {
      url: '={{ $json.url }}', authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth',
      options: { response: { response: { responseFormat: 'file' } } },
    }, { credentials: WA_TOKEN }),
    node('Show the photo', 'n8n-nodes-base.respondToWebhook', 1.5, { respondWith: 'binary', options: {} }),
  ];
  const tail = writeOut('Decide');
  return workflow('Refill reminder · 1. Incoming WhatsApp', [...nodes, ...tail.nodes], {
    ...chain('Meta checks the webhook', 'Check verify token', 'Answer Meta'),
    ...chain('WhatsApp message in', 'Check signature', 'Read customers', 'Read medicines', 'Decide'),
    ...chain('Pharmacist opens photo', 'Check photo id', 'Ask Meta for the photo', 'Download the photo', 'Show the photo'),
    ...tail.connections,
  });
})();

// 2. Every minute: orders the pharmacist set to Approved or Rejected.
const w2 = (() => {
  const nodes = [
    node('Every minute', 'n8n-nodes-base.scheduleTrigger', 1.2, { rule: { interval: [{ field: 'minutes', minutesInterval: 1 }] } }),
    read('Orders'), read('Customers'), read('Medicines'),
    code('Approve', logic('approve', true)),
  ];
  const tail = writeOut('Approve');
  return workflow('Refill reminder · 2. Pharmacist approvals', [...nodes, ...tail.nodes], {
    ...chain('Every minute', 'Read orders', 'Read customers', 'Read medicines', 'Approve'), ...tail.connections,
  });
})();

// 3. Every day at 9 am (India time): reminders, follow-ups, and "call these people".
const w3 = (() => {
  const nodes = [
    node('Every day at 9 am', 'n8n-nodes-base.scheduleTrigger', 1.2, { rule: { interval: [{ field: 'days', triggerAtHour: 9 }] } }),
    read('Customers'), read('Medicines'),
    code('Reminders', logic('daily', true)),
  ];
  const tail = writeOut('Reminders');
  return workflow('Refill reminder · 3. 9 am reminders', [...nodes, ...tail.nodes], {
    ...chain('Every day at 9 am', 'Read customers', 'Read medicines', 'Reminders'), ...tail.connections,
  });
})();

mkdirSync('workflows', { recursive: true });
for (const [file, wf] of [['1-incoming-whatsapp', w1], ['2-pharmacist-approvals', w2], ['3-daily-reminders', w3]]) {
  writeFileSync(`workflows/${file}.json`, JSON.stringify(wf, null, 2) + '\n');
  console.log(`workflows/${file}.json · ${wf.nodes.length} nodes`);
}
