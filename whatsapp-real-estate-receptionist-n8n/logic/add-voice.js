// After the voice note is downloaded: add the audio to that message's Gemini request (WhatsApp voice notes are Ogg Opus).
const items = $input.all();
const outItems = [];
for (let i = 0; i < items.length; i++) {
  const p = $('Prepare').itemMatching(i).json;
  const audio = await this.helpers.getBinaryDataBuffer(i, 'audio');
  const contents = p.gemini.contents.slice(0, -1);
  const last = p.gemini.contents.at(-1);
  contents.push({ ...last, parts: [...last.parts, { inlineData: { mimeType: 'audio/ogg', data: audio.toString('base64') } }] });
  outItems.push({ json: { ...p, gemini: { ...p.gemini, contents } }, pairedItem: { item: i } });
}
return outItems;
