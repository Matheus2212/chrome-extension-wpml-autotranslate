// Confere os dicionários da interface: mesmas chaves nos três idiomas, mesmos
// placeholders, e toda chave usada no código/HTML existe.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { t, setLang, resolveLang } from '../../src/shared.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const L = globalThis.WPMLAT_LOCALES;
const LANGS = ['pt-BR', 'en', 'es'];

async function test(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    console.error(`FAIL ${name}\n     ${e.message}`);
    process.exitCode = 1;
  }
}

const vars = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

await test('os três idiomas têm as mesmas chaves e os mesmos placeholders', () => {
  const base = Object.keys(L.en).sort();
  for (const lang of LANGS) {
    const keys = Object.keys(L[lang]).sort();
    assert.deepEqual(keys.filter((k) => !base.includes(k)), [], `${lang}: chaves a mais`);
    assert.deepEqual(base.filter((k) => !keys.includes(k)), [], `${lang}: chaves faltando`);
    for (const k of base) {
      if (k.startsWith('hp_') || k.startsWith('op_mode_') || k === 'op_extraHint' || k === 'op_placeholders' || k === 'op_errExtra') continue;
      assert.equal(vars(L[lang][k]), vars(L.en[k]), `${lang}.${k}: placeholders diferentes do inglês`);
    }
  }
});

function walk(dir, out = []) {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name);
    if (f.isDirectory()) walk(p, out);
    else if (/\.(js|html)$/.test(f.name) && f.name !== 'i18n.js' && !p.includes(`${path.sep}locales${path.sep}`)) out.push(p);
  }
  return out;
}

await test('toda chave usada no código e no HTML existe', () => {
  const used = new Set();
  for (const file of walk(path.join(ROOT, 'src'))) {
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(/\b(?:t|tr)\(\s*'([a-z]+_[A-Za-z0-9_]+)'/g)) used.add(m[1]);
    for (const m of src.matchAll(/\b(?:t|tr)\(\s*[a-z].*?\?\s*'([a-z]+_[A-Za-z0-9_]+)'\s*:\s*'([a-z]+_[A-Za-z0-9_]+)'/g)) {
      used.add(m[1]);
      used.add(m[2]);
    }
    for (const m of src.matchAll(/data-i18n(?:-html|-placeholder|-title)?="([^"]+)"/g)) used.add(m[1]);
  }
  for (const s of ['idle', 'running', 'paused', 'waiting_retry', 'done']) used.add(`status_${s}`);
  for (const x of ['missing', 'needs_update', 'in_progress']) used.add(`tst_${x}`);
  for (const p of ['idle', 'listing', 'editing', 'translating', 'saving', 'returning']) used.add(`phase_${p}`);
  assert.ok(used.size > 150, `poucas chaves encontradas (${used.size}); a busca quebrou?`);
  const missing = [...used].filter((k) => !(k in L.en));
  assert.deepEqual(missing, []);
});

await test('troca de idioma e "auto" pelo idioma do navegador', () => {
  setLang('es');
  assert.equal(t('pp_resume'), 'Reanudar');
  setLang('pt-BR');
  assert.equal(t('bg_savedLog', { title: 'X', lang: 'en' }), 'Tradução salva: "X" → en');
  setLang('en');
  assert.equal(t('pp_resume'), 'Resume');
  assert.equal(resolveLang('pt-br'), 'pt-BR');
  assert.equal(resolveLang('es-MX'), 'es');
  assert.equal(resolveLang('fr'), 'en');
  assert.equal(t('chave_inexistente'), 'chave_inexistente');
});

await test('manifest e _locales: nome e descrição em todos os idiomas, descrição ≤ 132 caracteres', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  assert.equal(manifest.default_locale, 'en');
  for (const dir of ['en', 'pt_BR', 'es']) {
    const msgs = JSON.parse(fs.readFileSync(path.join(ROOT, '_locales', dir, 'messages.json'), 'utf8'));
    assert.ok(msgs.extName?.message, `${dir}: extName`);
    assert.ok(msgs.extDescription?.message && msgs.extDescription.message.length <= 132, `${dir}: extDescription`);
  }
  const cs = manifest.content_scripts[0].js;
  assert.ok(cs.indexOf('src/i18n.js') < cs.indexOf('src/content/content.js'), 'i18n.js precisa carregar antes do content.js');
});
