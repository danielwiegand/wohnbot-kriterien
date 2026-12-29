// Kriterien für wohnbot bearbeiten (Telegram Mini App).
//
// Die aktuellen Kriterien bringt der Bot als `#k=z:…` in der Adresse mit
// (gepacktes JSON, base64url). „Speichern“ schickt sie über
// Telegram.WebApp.sendData() an den Bot zurück; dort prüft wohnbot alles
// noch einmal. Diese Seite lädt nichts nach und sendet nirgendwohin sonst.
// Texte werden nur als textContent gesetzt, nie als HTML.
'use strict';

const MAX_DATA = 4096;
const MAX_CRITERIA = 40;
const MAX_POINTS = 60;
const MUENCHEN = [48.137, 11.575];
const ART_RANK = { muss: 0, gern: 1, nicht: 2 };

const FIELDS = {
  warmmiete: ['Warmmiete', 'zahl', '€'],
  kaltmiete: ['Kaltmiete', 'zahl', '€'],
  nebenkosten: ['Nebenkosten', 'zahl', '€'],
  kaution: ['Kaution', 'zahl', '€'],
  euro_pro_qm: ['Kaltmiete pro m²', 'zahl', '€/m²'],
  flaeche: ['Wohnfläche', 'zahl', 'm²'],
  zimmer: ['Zimmer', 'zahl', ''],
  etage: ['Etage', 'zahl', '(0 = EG)'],
  etagen: ['Etagen im Haus', 'zahl', ''],
  baujahr: ['Baujahr', 'zahl', ''],
  frei_ab: ['Frei ab', 'datum', ''],
  haustiere: ['Haustiere erlaubt', 'janein', ''],
  privat: ['Privat vermietet', 'janein', ''],
  balkon: ['Balkon/Terrasse', 'janein', ''],
  einbaukueche: ['Einbauküche', 'janein', ''],
  keller: ['Keller', 'janein', ''],
  aufzug: ['Aufzug', 'janein', ''],
  garten: ['Garten', 'janein', ''],
  stufenlos: ['Stufenlos', 'janein', ''],
  gaeste_wc: ['Gäste-WC', 'janein', ''],
  wohnungstyp: ['Wohnungstyp', 'text', ''],
  zustand: ['Zustand', 'text', ''],
  stadtteil: ['Stadtteil', 'text', ''],
  plz: ['Postleitzahl', 'text', ''],
};
const OPS = {
  zahl: [['<=', 'höchstens'], ['>=', 'mindestens'], ['<', 'unter'], ['>', 'über'], ['==', 'genau'], ['!=', 'nicht']],
  datum: [['<=', 'spätestens'], ['>=', 'frühestens'], ['==', 'genau am']],
  text: [['in', 'einer von'], ['==', 'ist'], ['!=', 'ist nicht']],
};
const ARTEN = [['muss', 'Muss'], ['gern', 'Wunsch'], ['nicht', 'Darf nicht']];
const QUELLEN = [['text', 'Text'], ['bilder', 'Fotos'], ['text+bilder', 'Text und Fotos']];
const RULE_RE = /^\s*([a-z_]+)\s*(?:(<=|>=|==|!=|<|>|in)\s*(.+?))?\s*$/;
const GEOCODE_RE = /^\/de(\/[a-z0-9][a-z0-9_-]{0,60}){1,4}$/;

const tg = window.Telegram && window.Telegram.WebApp;
// Über einen Tastatur-Knopf gestartet ist initData leer, daher platform prüfen.
const inTelegram = Boolean(tg && tg.platform && tg.platform !== 'unknown');
let state = null;      // { suche, items: [...] }
let original = '';     // zum Erkennen von Änderungen

// ---------- Kleine DOM-Helfer ----------

function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'value') node.value = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k in node && typeof v !== 'string') node[k] = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

function row(label, ...content) {
  return el('div', { class: 'row' }, label ? el('span', { class: 'label', text: label }) : null, ...content);
}

function segmented(options, value, onPick, cls) {
  const box = el('div', { class: 'seg ' + (cls || ''), role: 'group' });
  for (const [v, label] of options) {
    box.append(el('button', {
      type: 'button', 'data-v': v, 'aria-pressed': String(v === value), text: label,
      onclick: () => { onPick(v); },
    }));
  }
  return box;
}

// ---------- Ein- und Auspacken ----------

function b64decode(text) {
  const s = text.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
}

function b64encode(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function pipe(bytes, stream) {
  const out = new Blob([bytes]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

async function unpack(data) {
  const sep = data.indexOf(':');
  const kind = data.slice(0, sep);
  let bytes = b64decode(data.slice(sep + 1));
  if (kind === 'z') {
    if (typeof DecompressionStream === 'undefined') throw new Error('Telegram ist zu alt für diese Seite. Bitte aktualisieren.');
    bytes = await pipe(bytes, new DecompressionStream('deflate-raw'));
  } else if (kind !== 'j') {
    throw new Error('Format unbekannt');
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

async function pack(doc) {
  const bytes = new TextEncoder().encode(JSON.stringify(doc));
  if (typeof CompressionStream !== 'undefined') {
    return 'z:' + b64encode(await pipe(bytes, new CompressionStream('deflate-raw')));
  }
  return 'j:' + b64encode(bytes);
}

function hashParam(name) {
  // Telegram hängt eigene Werte mit & an (#k=…&tgWebAppData=…)
  for (const part of location.hash.replace(/^#/, '').split('&')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i) === name) return decodeURIComponent(part.slice(i + 1));
  }
  return null;
}

// ---------- Regeln lesen und schreiben ----------

function parseRule(text) {
  const m = RULE_RE.exec(text || '');
  if (!m || !FIELDS[m[1]]) return null;
  const [, field, op, raw] = m;
  const type = FIELDS[field][1];
  if (!op) return type === 'janein' ? { field, op: '==', value: 'ja' } : null;
  if (type === 'janein') {
    const v = raw.trim().toLowerCase();
    if (op === '==' && (v === 'ja' || v === 'nein')) return { field, op, value: v };
    if (op === '!=' && (v === 'ja' || v === 'nein')) return { field, op: '==', value: v === 'ja' ? 'nein' : 'ja' };
    return null;
  }
  if (!OPS[type].some(([o]) => o === op)) return null;
  if (op === 'in') {
    const inner = raw.trim();
    if (!inner.startsWith('[') || !inner.endsWith(']')) return null;
    const list = inner.slice(1, -1).split(',').map(unquote).filter(Boolean);
    return { field, op, value: list.join(', ') };
  }
  if (type === 'zahl') return { field, op, value: raw.trim().replace(',', '.') };
  if (type === 'datum') return { field, op, value: raw.trim() };
  return { field, op, value: unquote(raw) };
}

function unquote(s) {
  return s.trim().replace(/^["']|["']$/g, '').trim();
}

// Liefert [regel, fehler]
function buildRule(r) {
  const type = FIELDS[r.field][1];
  if (type === 'janein') return [r.value === 'nein' ? `${r.field} == nein` : r.field, null];
  const v = String(r.value || '').trim();
  if (type === 'zahl') {
    if (!/^-?\d{1,7}([.,]\d{1,2})?$/.test(v)) return [null, 'Zahl fehlt'];
    return [`${r.field} ${r.op} ${v.replace(',', '.')}`, null];
  }
  if (type === 'datum') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return [null, 'Datum fehlt'];
    return [`${r.field} ${r.op} ${v}`, null];
  }
  if (/[\[\]"'\n]/.test(v)) return [null, 'ohne Klammern und Anführungszeichen'];
  if (r.op === 'in') {
    const list = v.split(',').map((s) => s.trim()).filter(Boolean);
    if (!list.length || list.length > 30 || list.some((s) => s.length > 60)) return [null, '1 bis 30 Einträge, durch Komma getrennt'];
    return [`${r.field} in [${list.join(', ')}]`, null];
  }
  if (!v || v.length > 60 || v.includes(',')) return [null, 'Text (1–60 Zeichen, ohne Komma)'];
  return [`${r.field} ${r.op} ${v}`, null];
}

function defaultRule(field) {
  const type = FIELDS[field][1];
  if (type === 'janein') return { field, op: '==', value: 'ja' };
  return { field, op: OPS[type][0][0], value: '' };
}

// ---------- Zustand ----------

function fromDoc(doc) {
  const suche = Object.assign({}, doc.suche || {});
  const items = (doc.kriterium || []).map((k) => {
    const item = {
      name: k.name || '', art: k.art || 'muss', quelle: k.quelle || 'daten',
      gewicht: k.gewicht || 1, frage: k.frage || '', rule: null, raw: null, gebiet: null,
    };
    if (Array.isArray(k.gebiet)) {
      item.gebiet = k.gebiet.map((p) => [Number(p[0]), Number(p[1])]);
    } else if (item.quelle === 'daten') {
      item.rule = parseRule(k.regel);
      if (!item.rule) item.raw = k.regel || '';   // unbekannte Form: als Text lassen
    }
    return item;
  });
  // Fingerabdruck der Datei, unverändert zurück: so erkennt wohnbot alte Seiten
  const stand = typeof doc.stand === 'string' ? doc.stand : null;
  return { suche, items: sortItems(items), stand };
}

// Reihenfolge ist für das Ergebnis egal: fest Muss, Wunsch, Darf nicht
function sortItems(items) {
  return items
    .map((it, i) => [it, i])
    .sort((a, b) => (ART_RANK[a[0].art] - ART_RANK[b[0].art]) || (a[1] - b[1]))
    .map(([it]) => it);
}

// Liefert [doc, fehlerliste]; fehler = [{ where, text }]
function toDoc() {
  const errors = [];
  const s = state.suche;
  const suche = {};
  const orte = (s.orte || []).map((o) => o.trim()).filter(Boolean);
  if (orte.some((o) => !GEOCODE_RE.test(o))) errors.push({ where: 'orte', text: 'Ort wie /de/bayern/muenchen' });
  if (orte.length) suche.orte = orte;
  if (s.umkreis) {
    const u = s.umkreis;
    const ok = [u.lat, u.lon, u.km].every((n) => typeof n === 'number' && isFinite(n)) &&
      Math.abs(u.lat) <= 90 && Math.abs(u.lon) <= 180 && u.km > 0 && u.km <= 50;
    if (!ok) errors.push({ where: 'umkreis', text: 'Umkreis: Breite, Länge und 1–50 km' });
    suche.umkreis = { lat: u.lat, lon: u.lon, km: u.km };
  }
  if (!orte.length && !s.umkreis) errors.push({ where: 'orte', text: 'Ort oder Umkreis angeben' });
  // Orts-IDs bei Kleinanzeigen; fehlt der Wert, nimmt wohnbot München
  if (Array.isArray(s.kleinanzeigen)) suche.kleinanzeigen = s.kleinanzeigen;
  suche.takt_minuten = s.takt_minuten;
  if (!(s.zeit_von && s.zeit_bis)) errors.push({ where: 'zeiten', text: 'Zeiten fehlen' });
  suche.zeiten = `${s.zeit_von}-${s.zeit_bis}`;
  suche.spielraum = s.spielraum;

  const names = new Set();
  const kriterium = state.items.map((it, i) => {
    const where = 'item' + i;
    const name = it.name.trim();
    if (!name || name.length > 40) errors.push({ where, text: `Kriterium ${i + 1}: Name (1–40 Zeichen)` });
    if (names.has(name.toLowerCase())) errors.push({ where, text: `„${name}“ gibt es doppelt` });
    names.add(name.toLowerCase());
    const k = { name, art: it.art, quelle: it.quelle };
    if (it.art === 'gern') k.gewicht = it.gewicht;
    if (it.gebiet) {
      if (it.gebiet.length < 3 || it.gebiet.length > MAX_POINTS) {
        errors.push({ where, text: `${name || 'Gebiet'}: 3 bis ${MAX_POINTS} Ecken auf der Karte setzen` });
      }
      k.gebiet = it.gebiet.map(([lat, lon]) => [round5(lat), round5(lon)]);
    } else if (it.quelle === 'daten') {
      if (it.raw !== null) {
        k.regel = it.raw.trim();
      } else {
        const [regel, err] = buildRule(it.rule);
        if (err) errors.push({ where, text: `${name || 'Kriterium ' + (i + 1)}: ${err}` });
        k.regel = regel || '';
      }
    } else {
      const frage = it.frage.trim();
      if (frage.length < 5 || frage.length > 300) errors.push({ where, text: `${name || 'Kriterium ' + (i + 1)}: Frage (5–300 Zeichen)` });
      k.frage = frage;
    }
    return k;
  });
  if (kriterium.length > MAX_CRITERIA) errors.push({ where: 'list', text: `höchstens ${MAX_CRITERIA} Kriterien` });
  const doc = { suche, kriterium };
  if (state.stand !== null) doc.stand = state.stand;
  return [doc, errors];
}

function round5(n) {
  return Math.round(n * 1e5) / 1e5;
}

function changed() {
  const [doc] = toDoc();
  const dirty = JSON.stringify(doc) !== original;
  if (inTelegram) {
    if (dirty) tg.enableClosingConfirmation(); else tg.disableClosingConfirmation();
  }
  return dirty;
}

// ---------- Darstellung ----------

function renderSearch() {
  const s = state.suche;
  const card = document.getElementById('search-card');
  card.replaceChildren();

  const orte = el('textarea', {
    rows: 2, spellcheck: false, autocapitalize: 'off',
    value: (s.orte || []).join('\n'),
    oninput: (e) => { s.orte = e.target.value.split('\n'); update(); },
  });
  orte.dataset.where = 'orte';
  card.append(row('Orte bei ImmoScout (einer pro Zeile)', orte,
    el('span', { class: 'note', text: 'z. B. /de/bayern/muenchen oder /de/bayern/muenchen/schwabing' })));

  const radiusOn = Boolean(s.umkreis);
  const radius = el('div', { class: 'inline' });
  if (radiusOn) {
    for (const [key, label, step] of [['lat', 'Breite', '0.0001'], ['lon', 'Länge', '0.0001'], ['km', 'km', '0.5']]) {
      const input = el('input', {
        type: 'number', inputmode: 'decimal', step, class: 'num', 'aria-label': label,
        value: String(s.umkreis[key] ?? ''),
        oninput: (e) => { s.umkreis[key] = e.target.value === '' ? NaN : Number(e.target.value); update(); },
      });
      input.dataset.where = 'umkreis';
      radius.append(el('span', { class: 'unit', text: label }), input);
    }
  }
  card.append(row('Auch im Umkreis um einen Punkt suchen (zusätzlich zu den Orten)',
    segmented([['nein', 'Nein'], ['ja', 'Ja']], radiusOn ? 'ja' : 'nein', (v) => {
      s.umkreis = v === 'ja' ? (s.umkreis || { lat: 48.1372, lon: 11.5755, km: 5 }) : undefined;
      renderSearch(); update();
    }), radiusOn ? radius : null));

  const kaOn = !Array.isArray(s.kleinanzeigen) || s.kleinanzeigen.length > 0;
  card.append(row('Auch bei Kleinanzeigen suchen (München)',
    segmented([['nein', 'Nein'], ['ja', 'Ja']], kaOn ? 'ja' : 'nein', (v) => {
      // „Ja“ ohne eigene IDs: Voreinstellung von wohnbot (München)
      s.kleinanzeigen = v === 'ja' ? undefined : [];
      renderSearch(); update();
    })));

  const takt = el('span', { class: 'unit' });
  const setTakt = () => { takt.textContent = `alle ${s.takt_minuten} Minuten`; };
  setTakt();
  card.append(row('Wie oft nachsehen',
    el('div', { class: 'inline' },
      el('input', {
        type: 'range', min: 3, max: 120, step: 1, value: String(s.takt_minuten),
        oninput: (e) => { s.takt_minuten = Number(e.target.value); setTakt(); update(); },
      }), takt)));

  const zeiten = el('div', { class: 'inline' });
  for (const key of ['zeit_von', 'zeit_bis']) {
    const input = el('input', {
      type: 'time', class: 'time', value: s[key], required: true,
      oninput: (e) => { s[key] = e.target.value; update(); },
    });
    input.dataset.where = 'zeiten';
    zeiten.append(input);
    if (key === 'zeit_von') zeiten.append(el('span', { class: 'unit', text: 'bis' }));
  }
  card.append(row('Wann nachsehen', zeiten));

  const spiel = el('span', { class: 'unit' });
  const setSpiel = () => {
    spiel.textContent = s.spielraum ? `${s.spielraum} %` : 'aus';
  };
  setSpiel();
  card.append(row('Spielraum für die Statistik',
    el('div', { class: 'inline' },
      el('input', {
        type: 'range', min: 0, max: 50, step: 5, value: String(s.spielraum),
        oninput: (e) => { s.spielraum = Number(e.target.value); setSpiel(); update(); },
      }), spiel),
    el('span', { class: 'note', text: 'Sucht etwas weiter als die Muss-Grenzen, damit die Statistik knapp verpasste Angebote sieht. Themen gibt es trotzdem nur für passende.' })));
}

function kindLabel(it) {
  if (it.gebiet) return 'Gebiet';
  if (it.quelle === 'daten') return 'feste Angabe';
  return 'Claude: ' + QUELLEN.find(([v]) => v === it.quelle)[1];
}

// Sprünge per scrollIntoView statt href="#…": der Hash trägt die Daten.
function jump(id) {
  const target = document.getElementById(id);
  if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderToc() {
  const links = [['Suche', 'search']];
  state.items.forEach((it, i) => links.push([it.name.trim() || '(ohne Namen)', 'item' + i, it]));
  document.getElementById('toc-list').replaceChildren(...links.map(([text, id, it]) =>
    el('li', null, el('button', {
      type: 'button', class: 'toc-link' + (it ? ' art-' + it.art : ''), text,
      onclick: () => jump(id),
    }))));
}

function renderItem(it, i) {
  const li = el('li', { class: 'card item', id: 'item' + i });
  li.dataset.where = 'item' + i;
  const name = el('input', {
    class: 'name', value: it.name, maxlength: 40, placeholder: 'Name, z. B. Balkon',
    'aria-label': 'Name', oninput: (e) => { it.name = e.target.value; update(); },
  });
  li.append(el('div', { class: 'head' },
    name,
    el('div', { class: 'tools' },
      el('button', {
        type: 'button', class: 'icon del', 'aria-label': 'löschen', text: '✕',
        onclick: () => { state.items.splice(i, 1); renderList(); update(); },
      }))));

  const artRow = row(null, el('div', { class: 'inline' },
    segmented(ARTEN, it.art, (v) => { it.art = v; state.items = sortItems(state.items); renderList(); update(); }, 'art'),
    el('span', { class: 'kind', text: kindLabel(it) })));
  li.append(artRow);

  if (it.art === 'gern') {
    const dots = el('div', { class: 'dots', role: 'group', 'aria-label': 'Gewicht' });
    for (let g = 1; g <= 3; g++) {
      dots.append(el('button', {
        type: 'button', class: g <= it.gewicht ? 'on' : '', 'aria-label': `Gewicht ${g}`,
        'aria-pressed': String(g === it.gewicht),
        onclick: () => { it.gewicht = g; renderList(); update(); },
      }));
    }
    li.append(row('Wie wichtig', el('div', { class: 'inline' }, dots,
      el('span', { class: 'unit', text: ['', 'nett', 'wichtig', 'sehr wichtig'][it.gewicht] }))));
  }

  if (it.gebiet) li.append(renderArea(it));
  else if (it.quelle === 'daten') li.append(renderRule(it));
  else {
    li.append(row('Woraus Claude antwortet',
      segmented(QUELLEN, it.quelle, (v) => { it.quelle = v; renderList(); update(); })));
    li.append(row('Frage (mit Ja oder Nein zu beantworten)',
      el('textarea', {
        value: it.frage, maxlength: 300, placeholder: 'z. B. Ist die Wohnung ruhig gelegen?',
        oninput: (e) => { it.frage = e.target.value; update(); },
      })));
  }
  li.append(el('button', { type: 'button', class: 'top', text: '↑ nach oben', onclick: () => jump('toc') }));
  return li;
}

function renderRule(it) {
  if (it.raw !== null) {
    return row('Regel (Textform)', el('input', {
      value: it.raw, spellcheck: false, autocapitalize: 'off',
      oninput: (e) => { it.raw = e.target.value; update(); },
    }), el('span', { class: 'note', text: 'Diese Regel kann die Seite nicht als Formular zeigen.' }));
  }
  const r = it.rule;
  const [, type, unit] = FIELDS[r.field];
  const field = el('select', {
    'aria-label': 'Angabe',
    onchange: (e) => { it.rule = defaultRule(e.target.value); renderList(); update(); },
  }, Object.entries(FIELDS).map(([k, [label]]) => el('option', { value: k, text: label, selected: k === r.field })));
  const parts = [];
  if (type === 'janein') {
    parts.push(segmented([['ja', 'Ja'], ['nein', 'Nein']], r.value, (v) => { r.value = v; renderList(); update(); }));
  } else {
    parts.push(el('select', {
      'aria-label': 'Vergleich',
      onchange: (e) => { r.op = e.target.value; update(); },
    }, OPS[type].map(([o, label]) => el('option', { value: o, text: label, selected: o === r.op }))));
    const attrs = {
      value: r.value, 'aria-label': 'Wert',
      oninput: (e) => { r.value = e.target.value; update(); },
    };
    if (type === 'zahl') Object.assign(attrs, { type: 'text', inputmode: 'decimal', class: 'num', placeholder: '0' });
    if (type === 'datum') Object.assign(attrs, { type: 'date' });
    if (type === 'text') Object.assign(attrs, { class: 'wide', placeholder: r.op === 'in' ? 'a, b, c' : 'Text' });
    parts.push(el('input', attrs));
    if (unit) parts.push(el('span', { class: 'unit', text: unit }));
  }
  return row('Regel', el('div', { class: 'rule' }, field, el('div', { class: 'cmp' }, parts)));
}

// ---------- Gebiet auf der Karte ----------

let districts = null;   // Stadtbezirke München (Orientierung)

async function loadDistricts() {
  try {
    const res = await fetch('stadtbezirke.json');
    districts = (await res.json()).bezirke;
  } catch (e) {
    districts = [];
  }
}

const maps = [];

function renderArea(it) {
  const box = el('div', { class: 'map' });
  const count = el('span', { class: 'unit' });
  const undo = el('button', { type: 'button', class: 'small', text: 'Letzte Ecke weg' });
  const clear = el('button', { type: 'button', class: 'small', text: 'Neu zeichnen' });
  const wrap = row('Gebiet',
    el('span', { class: 'note', text: 'Tippe der Reihe nach auf die Ecken des Gebiets. Ecken lassen sich verschieben. Angebote mit verborgener Adresse nahe am Rand gelten als „offen“.' }),
    box, el('div', { class: 'inline' }, undo, clear, count));
  maps.push(() => drawMap(it, box, count, undo, clear));
  return wrap;
}

function drawMap(it, box, count, undo, clear) {
  if (typeof L === 'undefined') {
    box.textContent = 'Karte nicht verfügbar.';
    return;
  }
  const css = getComputedStyle(document.documentElement);
  const teal = css.getPropertyValue('--teal').trim();
  const sand = css.getPropertyValue('--sand').trim();
  const map = L.map(box, { zoomControl: true, attributionControl: true, tap: true });
  map.attributionControl.setPrefix(false);
  // Kacheln von OpenStreetMap; die Farben dämpft app.css
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 18, minZoom: 9,
    attribution: '© OpenStreetMap · Bezirke: LH München',
  }).addTo(map);
  for (const d of districts || []) {
    L.polygon(d.ring.map(([lon, lat]) => [lat, lon]), {
      color: sand, weight: 1, fill: false, interactive: false,
    }).addTo(map);
  }
  const shape = L.polygon([], { color: teal, weight: 2.5, fillColor: teal, fillOpacity: 0.15, interactive: false }).addTo(map);
  const corners = L.layerGroup().addTo(map);
  const icon = L.divIcon({ className: 'corner', iconSize: [18, 18] });

  function redraw() {
    shape.setLatLngs(it.gebiet);
    corners.clearLayers();
    it.gebiet.forEach((p, idx) => {
      const m = L.marker(p, { icon, draggable: true, keyboard: false });
      m.on('drag', (e) => {
        const ll = e.target.getLatLng();
        it.gebiet[idx] = [ll.lat, ll.lng];
        shape.setLatLngs(it.gebiet);
      });
      m.on('dragend', () => update());
      corners.addLayer(m);
    });
    const n = it.gebiet.length;
    count.textContent = n < 3 ? `${n} Ecken – mindestens 3` : `${n} Ecken`;
    undo.disabled = !n;
    clear.disabled = !n;
  }

  map.on('click', (e) => {
    if (it.gebiet.length >= MAX_POINTS) return;
    it.gebiet.push([e.latlng.lat, e.latlng.lng]);
    redraw(); update();
  });
  undo.addEventListener('click', () => { it.gebiet.pop(); redraw(); update(); });
  clear.addEventListener('click', () => { it.gebiet.length = 0; redraw(); update(); });

  if (it.gebiet.length >= 3) map.fitBounds(L.latLngBounds(it.gebiet), { padding: [20, 20] });
  else map.setView(MUENCHEN, 11);
  redraw();
}

function renderList() {
  maps.length = 0;
  document.getElementById('list').replaceChildren(...state.items.map(renderItem));
  for (const draw of maps) draw();
  document.getElementById('add-data').disabled = state.items.length >= MAX_CRITERIA;
  document.getElementById('add-question').disabled = state.items.length >= MAX_CRITERIA;
  document.getElementById('add-area').disabled = state.items.length >= MAX_CRITERIA;
}

function update() {
  const [, errors] = toDoc();
  document.querySelectorAll('.bad').forEach((n) => n.classList.remove('bad'));
  for (const e of errors) {
    document.querySelectorAll(`[data-where="${e.where}"]`).forEach((n) => n.classList.add('bad'));
  }
  renderToc();
  const status = document.getElementById('status');
  const dirty = changed();
  status.classList.toggle('err', errors.length > 0);
  status.textContent = errors.length ? errors[0].text : dirty ? 'Ungespeicherte Änderungen' : 'Keine Änderungen';
  if (inTelegram) {
    if (dirty && !errors.length) tg.MainButton.enable(); else tg.MainButton.disable();
  }
  return errors;
}

async function save() {
  const [doc, errors] = toDoc();
  if (errors.length) { update(); return; }
  const data = await pack(doc);
  const status = document.getElementById('status');
  if (data.length > MAX_DATA) {
    status.classList.add('err');
    status.textContent = 'Zu viel Text für Telegram. Bitte Fragen kürzen.';
    return;
  }
  if (!inTelegram) {
    status.classList.remove('err');
    status.textContent = `Vorschau: ${data.length} Zeichen. Speichern geht nur in Telegram.`;
    return;
  }
  tg.disableClosingConfirmation();
  tg.sendData(data);   // schließt die Seite; der Bot antwortet im Chat
}

function fail(text) {
  const p = document.getElementById('problem');
  p.textContent = text;
  p.hidden = false;
}

async function start() {
  if (inTelegram) {
    document.documentElement.classList.add('in-telegram');
    if (tg.colorScheme === 'dark') document.documentElement.dataset.theme = 'dark';
    tg.setHeaderColor && tg.setHeaderColor(tg.colorScheme === 'dark' ? '#1d1c1a' : '#fbf8f3');
    tg.setBackgroundColor && tg.setBackgroundColor(tg.colorScheme === 'dark' ? '#1d1c1a' : '#fbf8f3');
    tg.ready();
    tg.expand();
    // sonst schließt ein Wisch nach unten auf der Karte die Seite
    if (tg.disableVerticalSwipes) tg.disableVerticalSwipes();
  } else if (window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches) {
    document.documentElement.dataset.theme = 'dark';
  }

  const data = hashParam('k');
  if (!data) {
    fail('Diese Seite öffnest du über den Knopf „Kriterien bearbeiten“ im Privatchat mit wohnbot (/kriterien).');
    return;
  }
  let doc;
  try {
    doc = await unpack(data);
  } catch (e) {
    fail('Die Kriterien ließen sich nicht lesen. ' + (e && e.message ? e.message : ''));
    return;
  }
  await loadDistricts();
  state = fromDoc(doc);
  const [von, bis] = String(state.suche.zeiten || '07:00-23:00').split('-');
  state.suche.zeit_von = von;
  state.suche.zeit_bis = bis;
  state.suche.takt_minuten = state.suche.takt_minuten ?? 5;
  state.suche.spielraum = state.suche.spielraum ?? 20;
  original = JSON.stringify(toDoc()[0]);

  for (const id of ['toc', 'search', 'criteria', 'footer']) document.getElementById(id).hidden = false;
  renderSearch();
  renderList();

  const add = (item) => {
    state.items = sortItems([...state.items, item]);
    renderList(); update();
    const li = document.querySelectorAll('#list > li')[state.items.indexOf(item)];
    li.scrollIntoView({ behavior: 'smooth', block: 'center' });
    li.querySelector('input.name').focus({ preventScroll: true });
  };
  const blank = { name: '', gewicht: 1, frage: '', rule: null, raw: null, gebiet: null };
  document.getElementById('add-data').addEventListener('click', () => {
    add({ ...blank, art: 'muss', quelle: 'daten', rule: defaultRule('warmmiete') });
  });
  document.getElementById('add-question').addEventListener('click', () => {
    add({ ...blank, art: 'gern', quelle: 'text', gewicht: 2 });
  });
  document.getElementById('add-area').addEventListener('click', () => {
    add({ ...blank, name: 'Im Gebiet', art: 'muss', quelle: 'daten', gebiet: [] });
  });
  document.getElementById('save').addEventListener('click', save);
  if (inTelegram) {
    tg.MainButton.setParams({ text: 'Speichern', color: '#2f6f73', text_color: '#ffffff' });
    tg.MainButton.onClick(save);
    tg.MainButton.show();
  }
  update();
}

start();
