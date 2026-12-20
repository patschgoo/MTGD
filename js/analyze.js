// Analyse an existing deck (from a link or pasted list) and compare two decks.
import {
  getCardsByName, getEdhrecCommander, edhrecSlug, estimateBracket, findCombos,
  deckFromUrl, eurPrice, pick, combinedBracket,
} from './api.js';
import { detectRoles, parseEdhrec, groupOf } from './builder.js';

export const TARGETS = { lands: 36, ramp: 10, draw: 10, removal: 8, wipes: 3 };

// "1x Sol Ring (CMM) 410 *F*" -> { card: 'Sol Ring', quantity: 1 }
export function parseDeckText(text) {
  const main = [], commanders = [];
  let section = 'main';
  for (let raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    if (!line) continue;
    const header = line.replace(/^\/\/\s*|[:\s]+$/g, '').toLowerCase();
    if (/^(commanders?|command zone)( \(\d+\))?$/.test(header)) { section = 'cmd'; continue; }
    if (/^(deck|main|mainboard|library|creatures?|instants?|sorcery|sorceries|artifacts?|enchantments?|lands?|planeswalkers?|other)( \(\d+\))?$/.test(header)) { section = 'main'; continue; }
    if (/^(sideboard|maybeboard|considering|tokens?)( \(\d+\))?$/.test(header)) { section = 'skip'; continue; }
    if (section === 'skip' || line.startsWith('//') || line.startsWith('#')) continue;
    const m = line.match(/^(\d+)\s*x?\s+(.+)$/i);
    let quantity = 1, name = line;
    if (m) { quantity = +m[1]; name = m[2]; }
    const isCmdr = /\*CMDR\*/i.test(name);
    name = name.replace(/\*[A-Z]+\*/gi, '').replace(/\s*\([A-Z0-9]{2,6}\)\s*[\w-]*\s*$/i, '').replace(/\s*\[.*?\]\s*/g, ' ').replace(/\s*#.*$/, '').trim();
    if (!name) continue;
    if (section === 'cmd' || isCmdr) commanders.push({ card: name, quantity: 1 });
    else main.push({ card: name, quantity });
  }
  return { main, commanders };
}

export async function loadDeck(input) {
  input = input.trim();
  if (/^https?:\/\//i.test(input)) {
    let d;
    try { d = await deckFromUrl(input); }
    catch (e) {
      if (e.cors) throw new Error('Deck links are read through Commander Spellbook, which this page can only reach with the ' +
        'CORS proxy (Advanced → CORS proxy). Without it, paste the decklist as text instead ' +
        '(Moxfield: More → Export → Copy plain text; Archidekt: Export).');
      if (e.status === 400) throw new Error('That deck could not be read. Check that the link is public, or paste the list as text.');
      throw e;
    }
    return { main: d.main || [], commanders: d.commanders || [] };
  }
  return parseDeckText(input);
}

function canBeCommander(card) {
  return /Legendary.*Creature/.test(card.type_line || '') || /can be your commander/i.test(card.oracle_text || '');
}

function avg(xs) { return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0; }

export async function analyzeDeck(deckIn, onStatus = () => {}) {
  const deck = { main: [...deckIn.main], commanders: [...deckIn.commanders] };
  const names = [...new Set([...deck.commanders, ...deck.main].map(c => c.card))];
  onStatus(`Looking up ${names.length} cards on Scryfall…`);
  const cards = await getCardsByName(names);

  if (!deck.commanders.length) {
    const idx = deck.main.findIndex(e => cards.get(e.card) && canBeCommander(cards.get(e.card)));
    if (idx >= 0) deck.commanders.push(deck.main.splice(idx, 1)[0]);
  }
  if (!deck.commanders.length) throw new Error('Could not tell which card is the commander. Put it under a "Commander" line.');

  const cmdCards = deck.commanders.map(c => cards.get(c.card)).filter(Boolean);
  const identity = new Set(cmdCards.flatMap(c => c.color_identity));
  const missing = names.filter(n => !cards.get(n));

  const entries = deck.main.map(e => ({ ...e, card: cards.get(e.card), name: e.card })).filter(e => e.card);
  let price = cmdCards.reduce((s, c) => s + (eurPrice(c) || 0), 0);
  const roles = { ramp: 0, draw: 0, removal: 0, wipes: 0, tutors: 0 };
  const curve = [0, 0, 0, 0, 0, 0, 0, 0];
  let lands = 0, gameChangers = [], offColor = [], cmcs = [];
  for (const e of entries) {
    const c = e.card;
    price += (eurPrice(c) || 0) * e.quantity;
    const isLand = (c.type_line || '').split(' // ')[0].includes('Land');
    if (isLand) { lands += e.quantity; } else {
      cmcs.push(c.cmc);
      curve[Math.min(7, Math.floor(c.cmc))] += e.quantity;
      for (const r of detectRoles(c)) roles[r] += e.quantity;
      if (/search your library for an? (card|instant|sorcery|creature|artifact|enchantment)(?! cards? with)/i.test(c.oracle_text || '') && !/land/i.test((c.oracle_text || '').match(/search your library for [^.]*/i)?.[0] || '')) roles.tutors++;
    }
    if (c.game_changer) gameChangers.push(c.name);
    if (!c.color_identity.every(x => identity.has(x))) offColor.push(c.name);
  }
  const count = entries.reduce((s, e) => s + e.quantity, 0) + deck.commanders.length;

  // What other players run with this commander.
  let edh = null;
  try {
    onStatus('Reading EDHREC data for this commander…');
    const cmdNames = deck.commanders.map(c => c.card);
    const name = cmdNames.length > 1 ? [...cmdNames].sort().map(edhrecSlug).join('-') : cmdNames[0];
    edh = parseEdhrec(await getEdhrecCommander(name));
  } catch (e) { edh = { error: e.message }; }

  let cuts = [], adds = [];
  if (edh?.pool) {
    const inDeck = new Set(entries.map(e => e.card.name.split(' // ')[0]));
    for (const e of entries) {
      const s = edh.pool.get(e.card.name.split(' // ')[0]);
      e.rate = s?.rate ?? 0; e.synergy = s?.synergy ?? 0;
    }
    cuts = entries.filter(e => !/Basic/.test(e.card.type_line) && e.rate < 0.06 && e.synergy < 0.05)
      .sort((a, b) => a.rate - b.rate).slice(0, 12);
    const addNames = [...edh.pool.values()].filter(p => !inDeck.has(p.name) && !deck.commanders.some(c => c.card === p.name))
      .map(p => ({ ...p, score: p.rate + 0.8 * Math.max(p.synergy, 0) }))
      .sort((a, b) => b.score - a.score).slice(0, 15);
    const addCards = await getCardsByName(addNames.map(a => a.name)).catch(() => new Map());
    adds = addNames.map(a => ({ ...a, card: addCards.get(a.name), price: eurPrice(addCards.get(a.name)) }));
  }

  let bracket = null, combos = { included: [], almostIncluded: [] };
  try {
    onStatus('Estimating bracket and finding combos (Commander Spellbook)…');
    const mainNames = entries.map(e => e.card.name);
    const cmdNames = cmdCards.map(c => c.name);
    const [b, f] = await Promise.all([
      estimateBracket(cmdNames, mainNames).catch(e => ({ error: e.message })),
      findCombos(cmdNames, mainNames).catch(e => ({ error: e.message })),
    ]);
    const tag = pick(b, 'bracketTag', 'bracket_tag');
    bracket = { ...combinedBracket(tag, gameChangers.length), error: tag ? undefined : b.error };
    combos = {
      included: pick(f, 'included') || [],
      almostIncluded: pick(f, 'almostIncluded', 'almost_included') || [],
      error: f.error,
    };
  } catch (e) { bracket = { ...combinedBracket(undefined, gameChangers.length), error: e.message }; }

  const stats = {
    deck, cards, cmdCards, entries, count, lands, price, roles, curve,
    avgCmc: avg(cmcs), gameChangers, offColor, missing, edh, cuts, adds, bracket, combos,
  };
  stats.power = powerScore(stats);
  stats.tips = tips(stats);
  return stats;
}

const BRACKET_BASE = { 1: 10, 2: 25, 3: 45, 4: 65, 5: 85 };

// A rough 0–100 strength rating. It is a heuristic, not a game simulation.
export function powerScore(s) {
  const base = BRACKET_BASE[s.bracket?.n] ?? (25 + 6 * Math.min(s.gameChangers.length, 6));
  const speed = s.roles.ramp * 0.9 + Math.max(0, 3.3 - s.avgCmc) * 7;
  const interaction = (s.roles.removal + s.roles.wipes) * 0.7;
  const cards = s.roles.draw * 0.5 + s.roles.tutors * 1.2;
  const combos = Math.min(12, s.combos.included.length * 3);
  const consistency = s.edh?.pool ? avg(s.entries.map(e => e.rate || 0)) * 15 : 0;
  return Math.max(0, Math.min(100, Math.round(base + speed + interaction + cards + combos + consistency - 20)));
}

function tips(s) {
  const t = [];
  const gap = (have, want, label) => {
    if (have < want - 1) t.push(`Only ${have} ${label}. Most decks run about ${want}.`);
  };
  if (s.count !== 100) t.push(`The deck has ${s.count} cards, not 100.`);
  if (s.lands < 33) t.push(`Only ${s.lands} lands. ${s.avgCmc > 3 ? 'With this curve, 36–38' : '34–36'} is safer.`);
  if (s.lands > 40) t.push(`${s.lands} lands is a lot. Consider cutting a few for spells.`);
  gap(s.roles.ramp, TARGETS.ramp, 'ramp pieces');
  gap(s.roles.draw, TARGETS.draw, 'card draw sources');
  gap(s.roles.removal, TARGETS.removal, 'targeted removal/interaction');
  gap(s.roles.wipes, TARGETS.wipes, 'board wipes');
  if (s.avgCmc > 3.6) t.push(`Average mana value is ${s.avgCmc.toFixed(2)}, which is slow. Swap some 5+ drops for cheaper cards.`);
  if (s.offColor.length) t.push(`Outside the commander's colors: ${s.offColor.join(', ')}.`);
  if (s.missing.length) t.push(`Not recognised: ${s.missing.join(', ')}.`);
  if (s.combos.error) t.push(`Combos were not checked: ${s.combos.error}`);
  if (s.combos.almostIncluded.length) t.push(`${s.combos.almostIncluded.length} combos are one card away (see below).`);
  return t;
}

// Win chances from the two strength ratings. Rough, for comparing, not a prediction.
export function matchup(a, b) {
  const k = 12;
  const headToHead = 1 / (1 + Math.exp(-(a.power - b.power) / k));
  const ea = Math.exp(a.power / k), eb = Math.exp(b.power / k);
  return { headToHead, podVsThree: ea / (ea + 3 * eb), podBVsThree: eb / (eb + 3 * ea) };
}

export function comboCards(v) {
  return (pick(v, 'uses') || []).map(u => u.card?.name || u.card || u.name).filter(Boolean);
}
export function comboResults(v) {
  return (pick(v, 'produces') || []).map(p => p.feature?.name || p.name).filter(Boolean);
}

export { groupOf };
