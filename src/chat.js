// Text chat with an AI model (deck builder and rules judge).
// Gemini (direct key or Docker server), OpenAI or OpenRouter. Gemini can look things up
// with Google Search grounding, which helps with new cards and current ban lists.
const GEM = 'https://generativelanguage.googleapis.com/v1beta/models';
const trim = b => (b || '').replace(/\/$/, '');

export const CHAT_MODELS = {
  gemini: ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-4-argon', 'gemini-3.1-pro-preview'],
  openai: [],          // typed in by the user
  openrouter: [],      // typed in by the user, e.g. google/gemini-3.8-flash
};

function parts(u) { const m = /^data:([^;]+);base64,(.*)$/s.exec(u || ''); return m ? { mime: m[1], data: m[2] } : null; }
async function readJson(res) {
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j?.error?.message || j?.error || j?.message || `HTTP ${res.status}`);
  return j;
}

// messages: [{ role: 'user'|'assistant', text, images?: [dataURL], audio?: dataURL }]
// ctx: { provider, model, useServer, serverBase, token, geminiKey, openaiKey, openrouterKey }
export async function chat({ system, messages, search = false, thinking = 'low', json = false }, ctx) {
  if (ctx.provider === 'gemini') return geminiChat({ system, messages, search, thinking, json }, ctx);
  return openaiStyleChat({ system, messages, json }, ctx);
}

async function geminiChat({ system, messages, search, thinking, json }, ctx) {
  const contents = messages.map(m => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [
      ...(m.text ? [{ text: m.text }] : []),
      ...(m.images || []).map(parts).filter(Boolean).map(p => ({ inline_data: { mime_type: p.mime, data: p.data } })),
      ...(m.audio ? [parts(m.audio)].filter(Boolean).map(p => ({ inline_data: { mime_type: p.mime, data: p.data } })) : []),
    ],
  }));
  const body = { contents, generationConfig: { thinkingConfig: { thinkingLevel: thinking } } };
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  if (search) body.tools = [{ google_search: {} }];
  if (json) body.generationConfig.responseMimeType = 'application/json';
  const model = ctx.model || CHAT_MODELS.gemini[0];
  const url = ctx.useServer ? `${trim(ctx.serverBase)}/api/gemini/${encodeURIComponent(model)}` : `${GEM}/${encodeURIComponent(model)}:generateContent`;
  const headers = { 'Content-Type': 'application/json', ...(ctx.useServer ? (ctx.token ? { 'X-Studio-Token': ctx.token } : {}) : { 'x-goog-api-key': ctx.geminiKey }) };
  if (!ctx.useServer && !ctx.geminiKey) throw new Error('Add a Gemini API key in ⚙ Settings (or connect the Docker server).');
  let res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  if (res.status === 400) {   // some models reject a thinking level or search: try once without
    const j = await res.clone().json().catch(() => ({}));
    if (/thinking|google_search|tool/i.test(j?.error?.message || '')) {
      delete body.generationConfig.thinkingConfig; if (/google_search|tool/i.test(j.error.message)) delete body.tools;
      res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
    }
  }
  const j = await readJson(res);
  const c = j.candidates?.[0];
  const text = (c?.content?.parts || []).filter(p => p.text && !p.thought).map(p => p.text).join('').trim();
  if (!text) throw new Error(c?.finishReason ? `No answer (${c.finishReason})` : 'No answer from the AI');
  const sources = (c?.groundingMetadata?.groundingChunks || []).map(g => g.web).filter(Boolean).map(w => ({ title: w.title || w.uri, url: w.uri }));
  return { text, sources };
}

async function openaiStyleChat({ system, messages, json }, ctx) {
  const isOR = ctx.provider === 'openrouter';
  const key = isOR ? ctx.openrouterKey : ctx.openaiKey;
  const base = ctx.useServer ? `${trim(ctx.serverBase)}/api/${isOR ? 'openrouter' : 'openai'}` : (isOR ? 'https://openrouter.ai/api/v1' : 'https://api.openai.com/v1');
  if (!ctx.useServer && !key) throw new Error(`Add your ${isOR ? 'OpenRouter' : 'OpenAI'} key in ⚙ Settings.`);
  if (!ctx.model) throw new Error('Type a chat model name in ⚙ Settings → Chat AI.');
  const msgs = [];
  if (system) msgs.push({ role: 'system', content: system });
  for (const m of messages) {
    const content = [{ type: 'text', text: m.text || '' }, ...(m.images || []).map(u => ({ type: 'image_url', image_url: { url: u } }))];
    msgs.push({ role: m.role, content: content.length === 1 ? content[0].text : content });
  }
  const headers = { 'Content-Type': 'application/json', ...(ctx.useServer ? (ctx.token ? { 'X-Studio-Token': ctx.token } : {}) : { Authorization: `Bearer ${key}` }) };
  if (isOR) headers['X-Title'] = 'MTG Alt-Art Deck Studio';
  const body = { model: ctx.model, messages: msgs };
  if (json) body.response_format = { type: 'json_object' };
  const j = await readJson(await fetch(`${base}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(body) }));
  const text = String(j.choices?.[0]?.message?.content || '').trim();
  if (!text) throw new Error('No answer from the AI');
  return { text, sources: [] };
}

// ---------- prompts ----------
export const DECK_SYSTEM = `You are an expert Magic: The Gathering deck builder, focused on Commander (EDH).
Know the Commander rules: exactly 100 cards including the commander(s), singleton except basic lands and cards that say otherwise, every card within the commander's color identity, the current Commander banned list, and partner / background / companion rules. Know the brackets and power levels, and common archetypes, staples, combos and synergies.
Talk with the player about the commander, budget, power level and play style. Ask short questions when you need to, but don't stall: suggest a direction.
When you give a full or partial decklist, put it in ONE fenced block that starts with \`\`\`deck and lists one card per line as "1 Card Name", using exact English card names as Scryfall spells them. Put the commander(s) under a line "Commander", then the rest under "Deck". For a full deck, the total must be exactly 100 including the commander. Use basic land counts like "12 Forest".
Outside the block, explain the plan in a few short lines (mana curve, ramp, draw, removal, win conditions). Never invent cards. If you aren't sure a card exists or is legal, leave it out.`;

export const JUDGE_SYSTEM = `You are a Magic: The Gathering rules judge with Level 3 knowledge of the Comprehensive Rules, the Magic Tournament Rules, the Infraction Procedure Guide and Commander rules, and you know card interactions well.
You are given the exact Oracle text and official Scryfall rulings for the cards involved. Treat that text as authoritative: the Oracle text, not the printed text, is what counts.
Answer like a judge at the table:
1. **Ruling:** the answer in one or two plain sentences.
2. **Why:** step by step, citing Comprehensive Rules numbers (e.g. 603.2, 613.1f, 702.19b) and the relevant card rulings. Walk through the stack, layers, state-based actions or replacement effects when they matter.
3. **Watch out for:** a common misunderstanding or a detail that would change the answer, if there is one.
If the situation is missing something that changes the answer (whose turn it is, what's on the stack, the order things happened), say which detail matters and give the answer for each likely case. Be honest when something is genuinely unclear. Keep it concise and easy to follow out loud.`;

// pull a decklist out of a reply (```deck block, else lines that look like "1 Card")
export function extractDeck(text) {
  const m = /```deck\s*\n([\s\S]*?)```/i.exec(text) || /```(?:txt|text)?\s*\n((?:\s*(?:\d+x?\s+.+|commander|deck|sideboard)\s*\n?){5,})```/i.exec(text);
  if (!m) return null;
  const lines = m[1].split('\n').map(l => l.trim()).filter(Boolean);
  const out = []; let section = 'deck', commanders = [];
  for (const l of lines) {
    if (/^commanders?:?$/i.test(l)) { section = 'commander'; continue; }
    if (/^(deck|main ?deck|library):?$/i.test(l)) { section = 'deck'; continue; }
    if (/^sideboard:?$/i.test(l)) { section = 'side'; continue; }
    const c = /^(\d+)x?\s+(.+?)\s*$/.exec(l); if (!c) continue;
    const item = { qty: +c[1], name: c[2].replace(/\s*\([A-Z0-9]{2,6}\)\s*[\w-]*$/, '').trim() };
    if (section === 'commander') commanders.push(item.name);
    if (section !== 'side') out.push(item);
  }
  if (!out.length) return null;
  return { cards: out, commanders, total: out.reduce((t, c) => t + c.qty, 0) };
}
