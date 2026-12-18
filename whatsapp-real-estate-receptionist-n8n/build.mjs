// Builds the importable n8n workflow in workflows/ from the logic/*.js files.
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
  columns: { mappingMode: 'autoMapInputData', value: {}, matchingColumns: key ? [key] : [], schema: [] },
  options: { cellFormat: 'RAW' }, // customer text like "=..." or "+91 ..." must stay text, never a formula
}, { credentials: GOOGLE, ...(key ? RETRY : {}) }); // update-or-add is safe to repeat; a plain add could duplicate a row
const send = () => node('Send WhatsApp', 'n8n-nodes-base.httpRequest', 4.3, {
  method: 'POST', url: `=${GRAPH}/{{ $env.WHATSAPP_PHONE_NUMBER_ID }}/messages`,
  authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth',
  sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json) }}', options: {},
}, { credentials: WA_TOKEN, onError: 'continueRegularOutput' });

// After Answer: split its result into rows for each tab and messages to send.
function writeOut(decide) {
  const pick = (label, field) => code(label, `return $input.first().json.${field}.map((r) => ({ json: r }));`);
  const pairs = [
    [pick('Lead rows', 'leads'), upsert('Leads', 'phone')],
    [pick('Chat rows', 'chats'), upsert('Chats', null)],
    [pick('Visit rows', 'visits'), upsert('Visits', null)],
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

const to = (...names) => names.map((n) => ({ node: n, type: 'main', index: 0 }));
const ifNode = (name, leftValue, operator) => node(name, 'n8n-nodes-base.if', 2.2, {
  conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 },
    conditions: [{ id: name, leftValue, rightValue: '', operator: { ...operator, singleValue: true } }], combinator: 'and' },
  options: {},
});

const nodes = [
  node('Meta checks the webhook', 'n8n-nodes-base.webhook', 2.1,
    { httpMethod: 'GET', path: 'estate', responseMode: 'responseNode', options: {} }, { webhookId: 'estate-verify' }),
  code('Check verify token', logic('verify-token')),
  node('Answer Meta', 'n8n-nodes-base.respondToWebhook', 1.5,
    { respondWith: 'text', responseBody: '={{ $json.body }}', options: { responseCode: '={{ $json.ok ? 200 : 403 }}' } }),
  node('WhatsApp message in', 'n8n-nodes-base.webhook', 2.1,
    { httpMethod: 'POST', path: 'estate', responseMode: 'onReceived', options: { rawBody: true } }, { webhookId: 'estate-in' }),
  code('Check signature', logic('check-signature')),
  read('Listings'), read('Leads'), read('Chats'),
  code('Prepare', logic('prepare', true)),
  ifNode('Needs the AI?', '={{ $json.skip }}', { type: 'boolean', operation: 'false' }),
  ifNode('Voice note?', '={{ $json.mediaId }}', { type: 'string', operation: 'notEmpty' }),
  node('Ask Meta for the voice note', 'n8n-nodes-base.httpRequest', 4.3, {
    url: `=${GRAPH}/{{ $json.mediaId }}`, authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth', options: {},
  }, { credentials: WA_TOKEN, onError: 'continueRegularOutput' }),
  node('Download voice note', 'n8n-nodes-base.httpRequest', 4.3, {
    url: '={{ $json.url }}', authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth',
    options: { response: { response: { responseFormat: 'file', outputPropertyName: 'audio' } } },
  }, { credentials: WA_TOKEN, onError: 'continueRegularOutput' }), // a failed download still gets a reply (add-voice.js)
  code('Add voice note', logic('add-voice')),
  node('Ask Gemini', 'n8n-nodes-base.httpRequest', 4.3, {
    method: 'POST', url: '=https://generativelanguage.googleapis.com/v1beta/models/{{ $env.GEMINI_MODEL }}:generateContent',
    sendHeaders: true, headerParameters: { parameters: [{ name: 'x-goog-api-key', value: '={{ $env.GEMINI_API_KEY }}' }] },
    sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json.gemini) }}', options: { timeout: 20000 },
  }, { onError: 'continueRegularOutput' }), // a failed call reaches Answer as { error }, which sends the fallback and alerts the agent
  code('Answer', logic('answer', true)),
];
const tail = writeOut('Answer');
const connections = {
  ...chain('Meta checks the webhook', 'Check verify token', 'Answer Meta'),
  ...chain('WhatsApp message in', 'Check signature', 'Read listings', 'Read leads', 'Read chats', 'Prepare', 'Needs the AI?'),
  'Needs the AI?': { main: [to('Voice note?'), to('Answer')] },
  'Voice note?': { main: [to('Ask Meta for the voice note'), to('Ask Gemini')] },
  ...chain('Ask Meta for the voice note', 'Download voice note', 'Add voice note', 'Ask Gemini', 'Answer'),
  ...tail.connections,
};
const wf = workflow('Estate receptionist · WhatsApp AI', [...nodes, ...tail.nodes], connections);

mkdirSync('workflows', { recursive: true });
writeFileSync('workflows/receptionist.json', JSON.stringify(wf, null, 2) + '\n');
console.log(`workflows/receptionist.json · ${wf.nodes.length} nodes`);
