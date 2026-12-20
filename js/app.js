import {
  setProxy, searchCommanders, getCardsByName, getCheapestPrinting, getEdhrecCommander,
  findCombos, estimateBracket, eurPrice, pick, combinedBracket, TAG_NUM,
} from './api.js';
import { parseEdhrec, prepareCandidates, buildDeck, swapIn, groupOf } from './builder.js';
import { loadDeck, analyzeDeck, matchup, comboCards, comboResults } from './analyze.js';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = v => v == null ? '?' : '€' + v.toFixed(2);
const pct = v => Math.round(v * 100) + '%';
const GC_CAP = { 1: 0, 2: 0, 3: 3, 4: 6, 5: Infinity };

const state = { commander: null, cands: null, result: null };

// ---------- settings ----------
const SETTINGS = ['budget', 'bracket', 'source', 'lands', 'ramp', 'draw', 'removal', 'wipes', 'proxy'];
for (const id of SETTINGS) {
  const saved = localStorage.getItem('mtgd.' + id);
  if (saved != null) $(id).value = saved;
  $(id).addEventListener('change', () => localStorage.setItem('mtgd.' + id, $(id).value));
}
setProxy($('proxy').value);
$('proxy').addEventListener('change', () => setProxy($('proxy').value));

// ---------- tabs ----------
function showTab(name) {
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.tab').forEach(t => { t.hidden = t.id !== 'tab-' + name; });
}
document.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));

function setStatus(el, msg, isError = false) {
  el.textContent = msg;
  el.classList.toggle('error', isError);
}

// ---------- card hover preview ----------
const hover = $('card-hover');
document.addEventListener('mouseover', e => {
  const a = e.target.closest('[data-img]');
  if (!a) { hover.hidden = true; return; }
  hover.src = a.dataset.img; hover.hidden = false;
});
document.addEventListener('mousemove', e => {
  if (hover.hidden) return;
  const x = e.clientX + 18, y = Math.min(e.clientY - 40, window.innerHeight - 320);
  hover.style.left = (x + 230 > window.innerWidth ? e.clientX - 240 : x) + 'px';
  hover.style.top = Math.max(8, y) + 'px';
});

function img(card) {
  return card?.image_uris?.normal || card?.card_faces?.[0]?.image_uris?.normal || '';
}
function cardLink(card, name) {
  const url = card?.purchase_uris?.cardmarket || card?.scryfall_uri || '#';
  return `<a class="card-link" href="${esc(url)}" target="_blank" rel="noopener" data-img="${esc(img(card))}">${esc(name || card?.name)}</a>`;
}

// ---------- commander search ----------
let searchTimer, suggestions = [];
$('commander').addEventListener('input', () => {
  clearTimeout(searchTimer);
  const text = $('commander').value.trim();
  if (text.length < 2) { $('suggestions').hidden = true; return; }
  searchTimer = setTimeout(async () => {
    try {
      suggestions = await searchCommanders(text);
      $('suggestions').innerHTML = suggestions.map((c, i) => `<li data-i="${i}">${esc(c.name)}</li>`).join('');
      $('suggestions').hidden = !suggestions.length;
    } catch (e) { setStatus($('status'), e.message, true); }
  }, 300);
});
$('suggestions').addEventListener('click', e => {
  const li = e.target.closest('li');
  if (li) chooseCommander(suggestions[+li.dataset.i]);
});
document.addEventListener('click', e => { if (!e.target.closest('.autocomplete')) $('suggestions').hidden = true; });

function chooseCommander(card) {
  state.commander = card; state.cands = null;
  $('commander').value = card.name;
  $('suggestions').hidden = true;
  $('commander-preview').innerHTML = `<img src="${esc(img(card))}" alt=""><div><b>${esc(card.name)}</b><br>
    <span class="hint">${esc(card.type_line)} · ${eur(eurPrice(card))}</span></div>`;
  $('build').disabled = false;
  localStorage.setItem('mtgd.commander', JSON.stringify(card));
}
try { const c = JSON.parse(localStorage.getItem('mtgd.commander')); if (c) chooseCommander(c); } catch {}
$('source').addEventListener('change', () => { state.cands = null; });
$('bracket').addEventListener('change', () => { state.cands = null; });

// ---------- build ----------
function opts() {
  const n = id => Math.max(0, parseInt($(id).value, 10) || 0);
  return {
    budget: parseFloat($('budget').value) || 0,
    lands: n('lands'), ramp: n('ramp'), draw: n('draw'), removal: n('removal'), wipes: n('wipes'),
    minBasics: Math.max(6, 3 * state.commander.color_identity.length),
    gcCap: GC_CAP[$('bracket').value] ?? Infinity,
  };
}

$('build').addEventListener('click', async () => {
  const btn = $('build'), st = $('status');
  btn.disabled = true;
  try {
    if (!state.cands) {
      setStatus(st, 'Reading what other players run on EDHREC…');
      let json;
      try { json = await getEdhrecCommander(state.commander.name, $('source').value); }
      catch (e) {
        if (e.status === 404) throw new Error('EDHREC has no page for this commander (too new or too rare).');
        throw e;
      }
      const { pool, deckCount } = parseEdhrec(json);
      if (!pool.size) throw new Error('EDHREC returned no card lists for this commander.');
      state.deckCount = deckCount;
      const names = [...pool.keys()];
      const cards = await getCardsByName(names, (d, t) => setStatus(st, `Getting Cardmarket prices from Scryfall… ${d}/${t}`));
      state.cands = prepareCandidates(pool, cards, state.commander, { gcCap: opts().gcCap });
    }
    setStatus(st, 'Fitting the deck to your budget…');
    state.result = buildDeck(state.cands, state.commander, opts());
    renderResult();
    setStatus(st, '');
    if ($('combos').checked) loadCombos();
    loadBracket();
  } catch (e) {
    console.error(e);
    setStatus(st, e.message, true);
  } finally { btn.disabled = false; }
});

function deckNames() { return [...state.result.deck].map(c => c.card.name); }

function renderResult() {
  const r = state.result, cmd = state.commander;
  const nonBasic = [...r.deck];
  const over = r.cost > r.budget + 0.01;
  const gcs = nonBasic.filter(c => c.gameChanger).length;
  $('result').hidden = false;
  $('summary').innerHTML = `
    <img src="${esc(img(cmd))}" alt="">
    <div class="stat"><b class="${over ? 'over' : 'under'}">${eur(r.cost)}</b><span>of ${eur(r.budget)} budget</span></div>
    <div class="stat"><b>${state.deckCount || '?'}</b><span>EDHREC decks learned from</span></div>
    <div class="stat"><b>${gcs}</b><span>Game Changers</span></div>
    <div class="stat"><b id="bracket-est">…</b><span>Estimated bracket</span></div>
    ${over ? '<p class="over">Even the cheapest picks go over budget. Raise the budget or lower the role counts.</p>' : ''}`;

  const groups = {};
  for (const c of nonBasic) (groups[groupOf(c)] ||= []).push(c);
  const order = ['Creatures', 'Planeswalkers', 'Battles', 'Instants', 'Sorcery', 'Artifacts', 'Enchantments', 'Other', 'Lands'];
  let html = '';
  for (const g of order) {
    const list = (groups[g] || []).sort((a, b) => b.score - a.score);
    const basics = g === 'Lands' ? r.basics : [];
    if (!list.length && !basics.length) continue;
    const count = list.length + basics.reduce((s, b) => s + b.count, 0);
    html += `<div class="group"><h4>${g === 'Sorcery' ? 'Sorceries' : g} (${count})</h4><table>`;
    for (const c of list) html += cardRow(c);
    for (const b of basics) html += `<tr><td>${b.count} ${esc(b.name)}</td><td class="num hide-m"></td><td class="price">€0.10</td></tr>`;
    html += '</table></div>';
  }
  $('deck').innerHTML = html;

  const bench = state.cands.filter(c => !r.deck.has(c)).sort((a, b) => b.score - a.score).slice(0, 20);
  $('bench').innerHTML = '<table>' + bench.map(c => cardRow(c, true)).join('') + '</table>';
}

function cardRow(c, bench = false) {
  const tags = [
    c.gameChanger ? '<span class="tag gc">Game Changer</span>' : '',
    c.slot ? `<span class="tag">${c.slot}</span>` : '',
    c.combo ? '<span class="tag combo">combo</span>' : '',
  ].join('');
  const action = bench ? ` <button class="secondary swap" data-name="${esc(c.name)}" style="margin:0;padding:2px 8px;font-size:.8rem">swap in</button>` : '';
  return `<tr><td>${cardLink(c.card, c.name)}${tags}${action}</td>
    <td class="num hide-m">${pct(c.rate)} of decks${c.synergy ? ` · ${c.synergy > 0 ? '+' : ''}${pct(c.synergy)} syn` : ''}</td>
    <td class="price">${eur(c.price)}${c.usdFallback ? '*' : ''}</td></tr>`;
}

$('result').addEventListener('click', e => {
  const b = e.target.closest('button.swap, button.add-combo');
  if (!b) return;
  const c = state.cands.find(x => x.name === b.dataset.name);
  if (!c) return;
  swapIn(state.result, state.cands, c);
  renderResult();
  loadBracket();
});

async function loadCombos() {
  const box = $('combo-box');
  box.innerHTML = '<p class="hint">Looking for combos on Commander Spellbook…</p>';
  try {
    const res = await findCombos(state.commander.name, deckNames());
    const included = pick(res, 'included') || [];
    const almost = pick(res, 'almostIncluded', 'almost_included') || [];
    const inDeck = new Set(deckNames().map(n => n.split(' // ')[0]).concat(state.commander.name));
    const byName = new Map(state.cands.map(c => [c.card.name.split(' // ')[0], c]));
    for (const v of included) for (const n of comboCards(v)) { const c = byName.get(n); if (c) c.combo = true; }
    const lowBracket = +$('bracket').value <= 3;
    let html = `<h3>Combos in this deck (${included.length})</h3>`;
    html += included.slice(0, 10).map(v => `<div class="combo">${esc(comboCards(v).join(' + '))}<br><small>${esc(comboResults(v).join(', '))}</small></div>`).join('') || '<p class="hint">None found.</p>';
    if (lowBracket && included.some(v => comboCards(v).length <= 2)) {
      html += '<p class="over">This deck has a two-card combo. Brackets 1–3 ask you not to run those, so consider swapping one piece out.</p>';
    }
    const maxBracket = +$('bracket').value;
    const addable = almost.filter(v => (TAG_NUM[pick(v, 'bracketTag')] ?? 0) <= maxBracket).map(v => {
      const missing = comboCards(v).filter(n => !inDeck.has(n));
      const cand = missing.length === 1 ? byName.get(missing[0]) : null;
      return cand ? { v, cand } : null;
    }).filter(Boolean).slice(0, 8);
    if (addable.length && !(+$('bracket').value <= 2)) {
      html += '<h3>One card away</h3>' + addable.map(({ v, cand }) =>
        `<div class="combo">${esc(comboCards(v).join(' + '))}<br><small>${esc(comboResults(v).join(', '))} · missing ${cardLink(cand.card, cand.name)} ${eur(cand.price)}</small><br>
        <button class="secondary add-combo" data-name="${esc(cand.name)}">Add ${esc(cand.name)}</button></div>`).join('');
    }
    box.innerHTML = html;
    renderResultKeepCombos();
  } catch (e) {
    box.innerHTML = `<p class="hint">Combo lookup failed: ${esc(e.message)}</p>`;
  }
}
function renderResultKeepCombos() {
  const combos = $('combo-box').innerHTML;
  renderResult();
  $('combo-box').innerHTML = combos;
  loadBracket();
}

let bracketSeq = 0;
async function loadBracket() {
  const seq = ++bracketSeq;
  const gcs = [...state.result.deck].filter(c => c.gameChanger).length;
  let tag;
  try {
    const res = await estimateBracket([state.commander.name], deckNames());
    tag = pick(res, 'bracketTag', 'bracket_tag');
  } catch {}
  if (seq !== bracketSeq || !$('bracket-est')) return;
  const b = combinedBracket(tag, gcs);
  $('bracket-est').textContent = `${b.n} ${b.name}`;
  $('bracket-est').title = b.combosChecked ? `From ${b.why}` : `From ${b.why} only (combos not checked)`;
}

function deckText() {
  const r = state.result;
  const lines = [`1 ${state.commander.name}`, ''];
  for (const c of r.deck) lines.push(`1 ${c.card.name}`);
  for (const b of r.basics) lines.push(`${b.count} ${b.name}`);
  return lines.join('\n');
}
function deckTextSections() {
  const r = state.result;
  return ['Commander', `1 ${state.commander.name}`, '', 'Deck',
    ...[...r.deck].map(c => `1 ${c.card.name}`), ...r.basics.map(b => `${b.count} ${b.name}`)].join('\n');
}

$('copy').addEventListener('click', async () => {
  await navigator.clipboard.writeText(deckText());
  $('copy').textContent = 'Copied!';
  setTimeout(() => { $('copy').textContent = 'Copy decklist'; }, 1500);
});

$('cheapest').addEventListener('click', async () => {
  const btn = $('cheapest'); btn.disabled = true;
  const list = [...state.result.deck].filter(c => c.price > 0.3);
  let saved = 0, i = 0;
  try {
    for (const c of list) {
      btn.textContent = `Checking ${++i}/${list.length}…`;
      const cheap = await getCheapestPrinting(c.card.name);
      const p = eurPrice(cheap);
      if (cheap && p != null && p < c.price) {
        saved += c.price - p;
        c.price = p; c.card = { ...c.card, purchase_uris: cheap.purchase_uris, image_uris: cheap.image_uris || c.card.image_uris, set_name: cheap.set_name };
      }
    }
    state.result.cost -= saved;
    renderResultKeepCombos();
    setStatus($('status'), `Cheapest printings found: saved ${eur(saved)}. Links now go to those printings. Press "Build deck" again to spend the savings.`);
  } catch (e) { setStatus($('status'), e.message, true); }
  btn.disabled = false; btn.textContent = 'Find cheapest printings';
});

$('to-analyze').addEventListener('click', () => { $('an-input').value = deckTextSections(); showTab('analyze'); $('an-go').click(); });
$('to-compare').addEventListener('click', () => { $('cmp-a').value = deckTextSections(); showTab('compare'); $('cmp-b').focus(); });

// ---------- analyze ----------
$('an-go').addEventListener('click', async () => {
  const st = $('an-status'), btn = $('an-go');
  btn.disabled = true; $('an-result').hidden = true;
  try {
    setStatus(st, 'Reading the deck…');
    const deck = await loadDeck($('an-input').value);
    if (!deck.main.length) throw new Error('No cards found in that link or list.');
    const s = await analyzeDeck(deck, m => setStatus(st, m));
    $('an-result').innerHTML = renderAnalysis(s);
    $('an-result').hidden = false;
    setStatus(st, '');
  } catch (e) { console.error(e); setStatus(st, e.message, true); }
  btn.disabled = false;
});

function renderAnalysis(s) {
  const cmd = s.cmdCards[0];
  const b = s.bracket ? `${s.bracket.n} ${s.bracket.name}` : '?';
  const maxCurve = Math.max(1, ...s.curve);
  let html = `<div class="summary">
    ${s.cmdCards.map(c => `<img src="${esc(img(c))}" alt="">`).join('')}
    <div class="stat"><b>${eur(s.price)}</b><span>Cardmarket trend total</span></div>
    <div class="stat"><b>${b}</b><span>Estimated bracket${s.bracket?.why ? ` (${esc(s.bracket.why)}${s.bracket.combosChecked ? '' : ', combos not checked'})` : ''}</span></div>
    <div class="stat"><b>${s.power}</b><span>Strength (0–100, rough)</span></div>
    <div class="stat"><b>${s.avgCmc.toFixed(2)}</b><span>Avg. mana value</span></div>
  </div>
  <h3>Mana curve</h3>
  <div class="bars">${s.curve.map(n => `<div style="height:${100 * n / maxCurve}%"><span>${n}</span></div>`).join('')}</div>
  <div class="bars-x">${s.curve.map((_, i) => `<span>${i === 7 ? '7+' : i}</span>`).join('')}</div>
  <h3>Building blocks</h3>
  <table>
    <tr><td>Lands</td><td class="price">${s.lands}</td><td class="num">~36</td></tr>
    <tr><td>Ramp</td><td class="price">${s.roles.ramp}</td><td class="num">~10</td></tr>
    <tr><td>Card draw</td><td class="price">${s.roles.draw}</td><td class="num">~10</td></tr>
    <tr><td>Removal</td><td class="price">${s.roles.removal}</td><td class="num">~8</td></tr>
    <tr><td>Board wipes</td><td class="price">${s.roles.wipes}</td><td class="num">~3</td></tr>
    <tr><td>Tutors</td><td class="price">${s.roles.tutors}</td><td class="num"></td></tr>
    <tr><td>Game Changers</td><td class="price">${s.gameChangers.length}</td><td class="num">${esc(s.gameChangers.join(', '))}</td></tr>
  </table>
  <p class="hint">Roles are detected from card text, so a few cards may be counted wrong.</p>`;
  if (s.tips.length) html += `<h3>What to improve</h3><ul class="tips">${s.tips.map(t => `<li>${esc(t)}</li>`).join('')}</ul>`;
  if (s.adds.length) {
    html += `<h3>Popular cards you don't run</h3><table>` + s.adds.map(a => `<tr><td>${cardLink(a.card, a.name)}</td>
      <td class="num hide-m">${pct(a.rate)} of decks · ${a.synergy > 0 ? '+' : ''}${pct(a.synergy)} syn</td><td class="price">${eur(a.price)}</td></tr>`).join('') + '</table>';
  }
  if (s.cuts.length) {
    html += `<h3>Cards few others play (cut candidates)</h3><table>` + s.cuts.map(e => `<tr><td>${cardLink(e.card, e.name)}</td>
      <td class="num">${e.rate ? pct(e.rate) + ' of decks' : 'not in EDHREC\'s lists'}</td><td class="price">${eur(eurPrice(e.card))}</td></tr>`).join('') + '</table>';
  }
  if (s.edh?.error) html += `<p class="hint">EDHREC data unavailable: ${esc(s.edh.error)}</p>`;
  const inc = s.combos.included, almost = s.combos.almostIncluded;
  html += `<h3>Combos (${inc.length})</h3>` + (inc.slice(0, 10).map(v => `<div class="combo">${esc(comboCards(v).join(' + '))}<br><small>${esc(comboResults(v).join(', '))}</small></div>`).join('') || '<p class="hint">None found.</p>');
  if (almost.length) html += '<h3>One card away</h3>' + almost.slice(0, 8).map(v => `<div class="combo">${esc(comboCards(v).join(' + '))}<br><small>${esc(comboResults(v).join(', '))}</small></div>`).join('');
  return html;
}

// ---------- compare ----------
$('cmp-go').addEventListener('click', async () => {
  const st = $('cmp-status'), btn = $('cmp-go');
  btn.disabled = true; $('cmp-result').hidden = true;
  try {
    const [da, db] = await Promise.all([loadDeck($('cmp-a').value), loadDeck($('cmp-b').value)]);
    if (!da.main.length || !db.main.length) throw new Error('Both decks need cards.');
    const a = await analyzeDeck(da, m => setStatus(st, 'Deck A: ' + m));
    const b = await analyzeDeck(db, m => setStatus(st, 'Deck B: ' + m));
    $('cmp-result').innerHTML = renderCompare(a, b);
    $('cmp-result').hidden = false;
    setStatus(st, '');
  } catch (e) { console.error(e); setStatus(st, e.message, true); }
  btn.disabled = false;
});

function renderCompare(a, b) {
  const m = matchup(a, b);
  const name = s => s.cmdCards.map(c => c.name.split(',')[0]).join(' + ');
  const row = (label, va, vb, better = 'high') => {
    const win = va === vb ? '' : ((va > vb) === (better === 'high') ? 'a' : 'b');
    return `<div>${label}</div><div class="${win === 'a' ? 'under' : ''}">${va}</div><div class="${win === 'b' ? 'under' : ''}">${vb}</div>`;
  };
  const br = s => s.bracket ? `${s.bracket.n} ${s.bracket.name}` : '?';
  let html = `<h3>${esc(name(a))} vs ${esc(name(b))}</h3>
    <div>Deck A wins head-to-head about <b>${pct(m.headToHead)}</b> of the time (estimate)</div>
    <div class="meter"><div style="width:${pct(m.headToHead)}"></div></div>
    <div class="hint">In a 4-player pod: A against three copies of B wins about ${pct(m.podVsThree)}; B against three copies of A wins about ${pct(m.podBVsThree)}. An even pod is 25%.</div>
    <div class="cmp" style="margin-top:12px">
      <div></div><div><b>A</b></div><div><b>B</b></div>
      ${row('Strength (0–100)', a.power, b.power)}
      ${row('Estimated bracket', br(a), br(b), 'none')}
      ${row('Price', eur(a.price), eur(b.price), 'none')}
      ${row('Avg. mana value', +a.avgCmc.toFixed(2), +b.avgCmc.toFixed(2), 'low')}
      ${row('Lands', a.lands, b.lands, 'none')}
      ${row('Ramp', a.roles.ramp, b.roles.ramp)}
      ${row('Card draw', a.roles.draw, b.roles.draw)}
      ${row('Removal', a.roles.removal, b.roles.removal)}
      ${row('Board wipes', a.roles.wipes, b.roles.wipes)}
      ${row('Tutors', a.roles.tutors, b.roles.tutors)}
      ${row('Game Changers', a.gameChangers.length, b.gameChangers.length)}
      ${row('Combos', a.combos.included.length, b.combos.included.length)}
    </div>`;
  const advice = (s, other, label) => {
    const t = [...s.tips];
    if (s.roles.removal + s.roles.wipes < other.roles.removal + other.roles.wipes - 3) t.push('Much less interaction than the other deck. Add removal to answer its threats.');
    if (s.roles.ramp < other.roles.ramp - 3) t.push('The other deck is faster. More cheap ramp helps keep up.');
    return t.length ? `<h3>Improve deck ${label}</h3><ul class="tips">${t.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '';
  };
  html += advice(a, b, 'A') + advice(b, a, 'B');
  return html;
}

// ---------- installable app ----------
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
