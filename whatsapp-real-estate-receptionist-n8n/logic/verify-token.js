// Meta's one-time check when you save the webhook: answer with the challenge only if the verify token matches.
const q = $input.first().json.query || {};
const ok = q['hub.mode'] === 'subscribe' && !!$env.WHATSAPP_VERIFY_TOKEN && q['hub.verify_token'] === $env.WHATSAPP_VERIFY_TOKEN;
return [{ json: { ok, body: ok ? String(q['hub.challenge'] || '') : 'forbidden' } }];
