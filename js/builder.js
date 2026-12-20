// Turns EDHREC stats + Scryfall card data into a 99-card list that fits a budget.
import { eurPrice } from './api.js';

const BASICS = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest' };
export const ROLE_ORDER = ['wipes', 'removal', 'ramp', 'draw'];

function oracle(card) {
  if (card.oracle_text) return card.oracle_text;
  return (card.card_faces || []).map(f => f.oracle_text || '').join('\n');
}

function frontType(card) {
  return card.card_faces?.[0]?.type_line && !card.type_line?.includes('Land')
    ? card.card_faces[0].type_line
    : (card.type_line || '');
}

export function detectRoles(card) {
  const t = oracle(card).replace(new RegExp(card.name.split(' // ')[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), 'CARDNAME');
  const roles = new Set();
  if (/(destroy|exile) all (other )?(creatures|nonland permanents|permanents|artifacts|enchantments|nontoken)|each creature gets -\d|all creatures get -\d|deals \d+ damage to each creature|each player sacrifices all/i.test(t)) roles.add('wipes');
  if (/(destroy|exile) (up to (one|two|three) )?target|counter target (spell|activated|noncreature|creature)|return (up to one )?target (creature|nonland permanent|permanent|artifact|enchantment)[^.]*to (its|their) owner'?s? hand|deals? (\d+|x) damage to (any target|target creature|target planeswalker)|target (player|opponent) sacrifices|fights? (up to one )?target/i.test(t)) roles.add('removal');
  if (/\{t\}[^.\n]*: add |add (\{[wubrgc]\}|one mana|two mana|three mana|x mana|mana of any)|search your library for (a|up to \w+|two) [^.]*lands? cards?[^.]*onto the battlefield|put (a|up to \w+) lands? cards? from your hand onto the battlefield/i.test(t)) roles.add('ramp');
  if (/draws? (a|an additional|two|three|four|five|seven|x|that many) cards?|draw cards equal|draws? cards? equal/i.test(t)) roles.add('draw');
  return roles;
}

// Merge every EDHREC card list into one candidate pool.
export function parseEdhrec(json) {
  const dict = json?.container?.json_dict || {};
  const lists = dict.cardlists || [];
  const pool = new Map();
  let potential = 0;
  for (const list of lists) {
    for (const cv of list.cardviews || []) {
      const pot = cv.potential_decks || 0;
      potential = Math.max(potential, pot);
      const decks = cv.num_decks ?? cv.inclusion ?? 0;
      const rate = pot ? decks / pot : 0;
      const prev = pool.get(cv.name);
      const entry = prev || { name: cv.name, rate, synergy: cv.synergy ?? 0, decks, tags: new Set() };
      entry.tags.add(list.tag || list.header);
      if (rate > entry.rate) { entry.rate = rate; entry.decks = decks; }
      pool.set(cv.name, entry);
    }
  }
  return { pool, deckCount: json.num_decks_avg || dict.card?.num_decks || potential };
}

function baseScore(e) {
  let s = e.rate + 0.8 * Math.max(e.synergy, 0);
  if (e.tags.has('highsynergycards')) s += 0.05;
  return s;
}

// Attach Scryfall data, roles, price and score; drop what cannot be played or priced.
export function prepareCandidates(pool, cards, commander, { gcCap = Infinity } = {}) {
  const identity = new Set(commander.color_identity);
  const out = [];
  for (const e of pool.values()) {
    const card = cards.get(e.name);
    if (!card || card.name === commander.name) continue;
    if (card.legalities?.commander !== 'legal') continue;
    if (!card.color_identity.every(c => identity.has(c))) continue;
    const gameChanger = !!card.game_changer || e.tags.has('gamechangers');
    if (gcCap === 0 && gameChanger) continue;
    const price = eurPrice(card);
    if (price == null) continue;
    const isLand = frontType(card).includes('Land');
    if (isLand && /Basic/.test(card.type_line)) continue;
    out.push({
      ...e, card, price, isLand, gameChanger,
      usdFallback: card.prices?.eur == null && card.prices?.eur_foil == null,
      roles: isLand ? new Set() : detectRoles(card),
      score: baseScore(e),
    });
  }
  return out;
}

const BASIC_SCORE = 0.15; // a nonbasic land must beat a free basic to get in

function pickFor(lambda, cands, opts) {
  const adj = c => c.score - lambda * c.price;
  const chosen = new Set();
  let gc = 0;
  const gcCap = opts.gcCap ?? Infinity;
  const add = c => {
    if (c.gameChanger) { if (gc >= gcCap) return false; gc++; }
    chosen.add(c); return true;
  };
  const lands = cands.filter(c => c.isLand).sort((a, b) => adj(b) - adj(a));
  const maxNonbasic = Math.max(0, opts.lands - opts.minBasics);
  for (const c of lands) {
    if (chosen.size >= maxNonbasic) break;
    if (adj(c) > BASIC_SCORE) add(c);
  }
  const nonbasicCount = chosen.size;
  const spells = cands.filter(c => !c.isLand).sort((a, b) => adj(b) - adj(a));
  const spellSlots = 99 - opts.lands;
  const roleFill = {};
  for (const role of ROLE_ORDER) {
    roleFill[role] = 0;
    for (const c of spells) {
      if (roleFill[role] >= opts[role]) break;
      if (chosen.has(c) || !c.roles.has(role)) continue;
      if (chosen.size - nonbasicCount >= spellSlots) break;
      if (add(c)) { c.slot = role; roleFill[role]++; }
    }
  }
  for (const c of spells) {
    if (chosen.size - nonbasicCount >= spellSlots) break;
    if (!chosen.has(c) && add(c)) c.slot = null;
  }
  const cost = [...chosen].reduce((s, c) => s + c.price, 0);
  return { chosen, cost, nonbasicCount };
}

export function buildDeck(cands, commander, opts) {
  const commanderPrice = eurPrice(commander) || 0;
  const budget = Math.max(0, opts.budget - commanderPrice - 0.1 * opts.lands); // basics ~€0.10
  let result = pickFor(0, cands, opts);
  if (result.cost > budget) {
    let lo = 0, hi = 0.05;
    while (pickFor(hi, cands, opts).cost > budget && hi < 1e4) hi *= 2;
    for (let i = 0; i < 30; i++) {
      const mid = (lo + hi) / 2;
      if (pickFor(mid, cands, opts).cost > budget) lo = mid; else hi = mid;
    }
    result = pickFor(hi, cands, opts);
  }
  const deck = new Set(result.chosen);
  upgrade(deck, cands, budget, opts.gcCap ?? Infinity);

  const spellCount = [...deck].filter(c => !c.isLand).length;
  const nonbasics = [...deck].filter(c => c.isLand).length;
  const basics = basicSplit(commander, [...deck], 99 - spellCount - nonbasics);
  const cost = [...deck].reduce((s, c) => s + c.price, 0) + commanderPrice + 0.1 * basics.reduce((s, b) => s + b.count, 0);
  return { deck, basics, cost, commanderPrice, budget: opts.budget };
}

// Spend leftover money: swap a card for a clearly better one if it still fits.
function upgrade(deck, cands, budget, gcCap) {
  for (let iter = 0; iter < 60; iter++) {
    const left = budget - [...deck].reduce((s, c) => s + c.price, 0);
    let best = null;
    for (const inC of cands) {
      if (deck.has(inC)) continue;
      const gcNow = [...deck].filter(c => c.gameChanger).length;
      for (const outC of deck) {
        if (inC.gameChanger && !outC.gameChanger && gcNow >= gcCap) continue;
        if (outC.isLand !== inC.isLand) continue;
        if (outC.slot && !inC.roles.has(outC.slot)) continue;
        const gain = inC.score - outC.score;
        if (gain <= 0.01 || inC.price - outC.price > left) continue;
        if (!best || gain > best.gain) best = { inC, outC, gain };
      }
    }
    if (!best) return;
    best.inC.slot = best.outC.slot;
    deck.delete(best.outC);
    deck.add(best.inC);
  }
}

function basicSplit(commander, deck, total) {
  const ids = commander.color_identity.filter(c => BASICS[c]);
  if (total <= 0) return [];
  if (!ids.length) return [{ name: 'Wastes', count: total }];
  const pips = Object.fromEntries(ids.map(c => [c, 1]));
  for (const c of deck) {
    const cost = c.card.mana_cost || c.card.card_faces?.[0]?.mana_cost || '';
    for (const sym of cost.matchAll(/\{([WUBRG])(?:\/[WUBRGP])?\}/g)) if (pips[sym[1]] != null) pips[sym[1]]++;
  }
  const sum = Object.values(pips).reduce((a, b) => a + b, 0);
  const split = ids.map(c => ({ name: BASICS[c], color: c, count: Math.floor(total * pips[c] / sum), frac: (total * pips[c] / sum) % 1 }));
  let rest = total - split.reduce((s, b) => s + b.count, 0);
  split.sort((a, b) => b.frac - a.frac);
  for (const b of split) { if (rest-- > 0) b.count++; }
  return split.filter(b => b.count > 0).map(({ name, count }) => ({ name, count }));
}

export function swapIn(result, cands, newCard) {
  const sameKind = [...result.deck].filter(c => c.isLand === newCard.isLand && !c.slot);
  const pool = sameKind.length ? sameKind : [...result.deck].filter(c => c.isLand === newCard.isLand);
  const worst = pool.sort((a, b) => a.score - b.score)[0];
  if (worst) result.deck.delete(worst);
  newCard.slot = null;
  result.deck.add(newCard);
  result.cost += newCard.price - (worst?.price || 0);
  return worst;
}

export function groupOf(c) {
  const t = frontType(c.card);
  for (const g of ['Land', 'Creature', 'Planeswalker', 'Battle', 'Instant', 'Sorcery', 'Artifact', 'Enchantment']) {
    if (t.includes(g)) return g === 'Land' ? 'Lands' : g + (g === 'Sorcery' ? '' : 's');
  }
  return 'Other';
}
