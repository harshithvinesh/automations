// The photo link carries a WhatsApp media id. Only digits are allowed, so the link can't be used to ask Meta for anything else.
const mediaId = String(($input.first().json.query || {}).id || '');
if (!/^\d{5,30}$/.test(mediaId)) throw new Error('Not a photo id');
return [{ json: { mediaId } }];
