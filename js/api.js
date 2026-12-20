// Data sources: Scryfall (cards, Cardmarket EUR prices), EDHREC (what other players run),
// Commander Spellbook (combos). All calls go straight from the browser; if one is blocked
// by CORS, a proxy prefix from settings is tried (see README / worker/cors-proxy.js).

const SCRYFALL = 'https://api.scryfall.com';
const EDHREC = 'https://json.edhrec.com/pages';
const SPELLBOOK = 'https://backend.commanderspellbook.com';

let proxyPrefix = '';
export function setProxy(p) { proxyPrefix = (p || '').trim(); }

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Scryfall asks for <= 10 requests/second.
let lastScryfall = 0;
async function scryfallThrottle() {
  const wait = lastScryfall + 110 - Date.now();
  if (wait > 0) await sleep(wait);
  lastScryfall = Date.now();
}

async function fetchJson(url, options = {}, { allowProxy = true } = {}) {
  let res;
  try {
    res = await fetch(url, options);
  } catch (err) {
    const host = new URL(url).host;
    if (!allowProxy || !proxyPrefix) {
      const e = new Error(host === new URL(SPELLBOOK).host
        ? 'Commander Spellbook only answers its own website (and localhost), so from this page it needs the free ' +
          'CORS proxy: see Advanced → CORS proxy and the README.'
        : `Could not reach ${host} (network or CORS block). If this keeps happening, set a CORS proxy under Advanced.`);
      e.cors = true;
      throw e;
    }
    res = await fetch(proxyPrefix + encodeURIComponent(url), options);
  }
  if (res.status === 429) { await sleep(1500); return fetchJson(url, options, { allowProxy }); }
  if (!res.ok) {
    const e = new Error(`${new URL(url).host} answered ${res.status}`);
    e.status = res.status;
    throw e;
  }
  return res.json();
}

// ---------- Scryfall ----------

export async function searchCommanders(text) {
  const q = `is:commander game:paper ${text}`;
  await scryfallThrottle();
  try {
    const data = await fetchJson(`${SCRYFALL}/cards/search?order=edhrec&q=${encodeURIComponent(q)}`);
    return data.data.slice(0, 12);
  } catch (e) {
    if (e.status === 404) return [];
    throw e;
  }
}

export async function getCardsByName(names, onProgress) {
  const out = new Map();
  for (let i = 0; i < names.length; i += 75) {
    const chunk = names.slice(i, i + 75);
    await scryfallThrottle();
    // Scryfall does not match "Front // Back" names here, so ask for the front face.
    const data = await fetchJson(`${SCRYFALL}/cards/collection`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifiers: chunk.map(name => ({ name: name.split(' // ')[0] })) }),
    });
    for (const c of data.data) {
      out.set(c.name, c);
      // EDHREC names double-faced cards by their front face only; deck sites use the full name.
      if (c.name.includes(' // ')) out.set(c.name.split(' // ')[0], c);
    }
    for (const name of chunk) {
      if (!out.has(name) && out.has(name.split(' // ')[0])) out.set(name, out.get(name.split(' // ')[0]));
    }
    onProgress?.(Math.min(i + 75, names.length), names.length);
  }
  return out;
}

// All paper printings of one card, cheapest Cardmarket price first.
export async function getCheapestPrinting(name) {
  const q = `!"${name}" game:paper`;
  await scryfallThrottle();
  try {
    const data = await fetchJson(`${SCRYFALL}/cards/search?unique=prints&order=eur&dir=asc&q=${encodeURIComponent(q)}`);
    return data.data.find(c => c.prices?.eur) || null;
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

export function eurPrice(card) {
  if (!card?.prices) return null;
  const p = card.prices;
  const v = p.eur ?? p.eur_foil;
  if (v != null) return parseFloat(v);
  if (p.usd != null) return parseFloat(p.usd) * 0.92; // rough fallback, marked in UI
  return null;
}

// ---------- EDHREC ----------

export function edhrecSlug(name) {
  return name.split(' // ')[0]
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export async function getEdhrecCommander(name, variant = '') {
  const slug = edhrecSlug(name);
  const url = `${EDHREC}/commanders/${slug}${variant ? '/' + variant : ''}.json`;
  const data = await fetchJson(url);
  if (data.redirect) {
    return fetchJson(`${EDHREC}${data.redirect}.json`);
  }
  return data;
}

// ---------- Commander Spellbook ----------

export async function findCombos(commanderNames, cardNames) {
  if (typeof commanderNames === "string") commanderNames = [commanderNames];
  const body = {
    commanders: commanderNames.map(card => ({ card, quantity: 1 })),
    main: cardNames.map(card => ({ card, quantity: 1 })),
  };
  const data = await fetchJson(`${SPELLBOOK}/find-my-combos`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return data.results || data;
}

// Spellbook answers in camelCase or snake_case depending on version; read either.
export function pick(obj, ...keys) {
  for (const k of keys) if (obj && obj[k] !== undefined) return obj[k];
  return undefined;
}

export async function estimateBracket(commanderNames, cardNames) {
  const body = {
    commanders: commanderNames.map(card => ({ card, quantity: 1 })),
    main: cardNames.map(card => ({ card, quantity: 1 })),
  };
  return fetchJson(`${SPELLBOOK}/estimate-bracket`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

// Moxfield, Archidekt, Deckstats and TappedOut links -> { main, commanders }.
export async function deckFromUrl(url) {
  return fetchJson(`${SPELLBOOK}/card-list-from-url?url=${encodeURIComponent(url)}`);
}

export async function deckFromText(text) {
  return fetchJson(`${SPELLBOOK}/card-list-from-text`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: text,
  });
}

// Official Commander bracket names.
export const BRACKET_NAMES = { 1: 'Exhibition', 2: 'Core', 3: 'Upgraded', 4: 'Optimized', 5: 'cEDH' };
// Spellbook tag -> lowest official bracket it implies.
export const TAG_NUM = { E: 1, C: 2, O: 3, P: 3, S: 4, R: 5 };

// Spellbook's estimator only looks at combos, so also apply the Game Changer rule
// (1-3 -> at least 3, 4+ -> at least 4). Bracket 1 (theme decks) can't be told from a list,
// so the lowest answer is 2.
export function combinedBracket(tag, gameChangers) {
  if (tag === 'B') return { n: '—', name: 'Contains a banned card', tag };
  const fromGc = gameChangers >= 4 ? 4 : gameChangers >= 1 ? 3 : 0;
  const fromCombos = TAG_NUM[tag] ?? 0;
  const n = Math.max(fromGc, fromCombos, 2);
  const why = fromCombos > 2 && fromCombos >= fromGc ? 'combos' : fromGc ? `${gameChangers} Game Changer${gameChangers > 1 ? 's' : ''}` : 'no Game Changers or combos';
  return { n, name: BRACKET_NAMES[n], tag, why, combosChecked: tag != null };
}

// Bracket tags used by Commander Spellbook's estimator.
export const BRACKET_TAGS = {
  E: { n: '1', name: 'Exhibition' },
  C: { n: '2', name: 'Core' },
  O: { n: '2–3', name: 'Oddball' },
  P: { n: '3', name: 'Powerful' },
  S: { n: '4', name: 'Spicy' },
  R: { n: '5', name: 'Ruthless' },
  B: { n: '—', name: 'Contains a banned card' },
};
