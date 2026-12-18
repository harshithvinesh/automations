// After the voice note is downloaded: add the audio to that message's Gemini request (WhatsApp voice notes are Ogg Opus).
const items = $input.all();
const outItems = [];
for (let i = 0; i < items.length; i++) {
  const p = $('Prepare').itemMatching(i).json;
  const contents = p.gemini.contents.slice(0, -1);
  const last = p.gemini.contents.at(-1);
  let audio = null;
  if (!items[i].json.error) { try { audio = await this.helpers.getBinaryDataBuffer(i, 'audio'); } catch (e) { audio = null; } }
  contents.push(audio
    ? { ...last, parts: [...last.parts, { inlineData: { mimeType: 'audio/ogg', data: audio.toString('base64') } }] }
    // Download failed (expired token, deleted media): still answer, asking them to type it.
    : { ...last, parts: [{ text: 'The customer sent a voice note that could not be downloaded. Apologise and ask them to type their question.' }] });
  outItems.push({ json: { ...p, gemini: { ...p.gemini, contents } }, pairedItem: { item: i } });
}
return outItems;
