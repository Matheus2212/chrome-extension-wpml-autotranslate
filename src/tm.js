// Memória de tradução: guarda pares (texto original → tradução) por par de idiomas,
// para não pedir de novo à LLM termos, CTAs e blocos que se repetem entre posts.
import { normLang } from './shared.js';

const KEY = 'tmCache';
const MAX_TEXT = 2000; // textos maiores são quase sempre únicos: não vale guardar
const MAX_ENTRIES = 50000;

let cache = null; // { "pt-br|en": { "texto": "tradução" } }
let saveTimer = null;

async function ensure() {
  if (!cache) {
    const { [KEY]: c } = await chrome.storage.local.get(KEY);
    cache = c && typeof c === 'object' ? c : {};
  }
  return cache;
}

const pairKey = (src, tgt) => `${normLang(src)}|${normLang(tgt)}`;

export async function lookup(texts, src, tgt) {
  const c = await ensure();
  const map = c[pairKey(src, tgt)] || {};
  const hits = {};
  texts.forEach((t, i) => {
    if (typeof t === 'string' && Object.prototype.hasOwnProperty.call(map, t)) hits[i] = map[t];
  });
  return hits;
}

export async function store(originals, translations, src, tgt) {
  const c = await ensure();
  const k = pairKey(src, tgt);
  const map = (c[k] = c[k] || {});
  originals.forEach((o, i) => {
    const t = translations[i];
    if (typeof o !== 'string' || !o.trim() || typeof t !== 'string' || o.length > MAX_TEXT) return;
    if (t === o) return; // não guarda o que não foi traduzido (URLs, números…)
    map[o] = t;
  });
  const keys = Object.keys(map);
  if (keys.length > MAX_ENTRIES) keys.slice(0, keys.length - MAX_ENTRIES).forEach((x) => delete map[x]);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => chrome.storage.local.set({ [KEY]: cache }), 1000);
}

export async function stats() {
  const c = await ensure();
  return Object.fromEntries(Object.entries(c).map(([k, v]) => [k, Object.keys(v).length]));
}

export async function clear() {
  cache = {};
  clearTimeout(saveTimer);
  await chrome.storage.local.remove(KEY);
}
