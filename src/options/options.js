import { DEFAULT_SETTINGS, DEFAULT_SYSTEM_PROMPT, DEFAULT_USER_PROMPT, getSettings, saveSettings, t, setLang, applyI18n } from '../shared.js';

const form = document.querySelector('main');
const fields = () => [...form.querySelectorAll('[name]')];
const DEFAULT_URLS = {
  openai: 'http://localhost:1234/v1/chat/completions',
  ollama: 'http://localhost:11434/api/chat',
  custom: 'http://localhost:8000/translate'
};

function fill(s) {
  for (const el of fields()) {
    const v = s[el.name];
    if (el.type === 'checkbox') el.checked = !!v;
    else if (el.name === 'languageNames') el.value = JSON.stringify(v || {}, null, 2);
    else el.value = v ?? '';
  }
}

function read() {
  const s = {};
  for (const el of fields()) {
    const def = DEFAULT_SETTINGS[el.name];
    if (el.type === 'checkbox') s[el.name] = el.checked;
    else if (el.name === 'languageNames') {
      try {
        s.languageNames = JSON.parse(el.value || '{}');
      } catch {
        throw new Error(t('op_errLangNames'));
      }
    } else if (el.name === 'extraBody') {
      const v = el.value.trim();
      if (v) {
        try {
          const o = JSON.parse(v);
          if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error();
        } catch {
          throw new Error(t('op_errExtra'));
        }
      }
      s.extraBody = v;
    } else if (typeof def === 'number') s[el.name] = el.value === '' ? def : Number(el.value);
    else s[el.name] = el.value;
  }
  return s;
}

function flash(text, color = '#00a32a') {
  const el = document.getElementById('saved');
  el.style.color = color;
  el.textContent = text;
  setTimeout(() => (el.textContent = ''), 3000);
}

document.getElementById('btnSave').onclick = async () => {
  try {
    await saveSettings(read());
    flash(t('op_saved'));
  } catch (e) {
    flash(e.message, '#d63638');
  }
};

document.getElementById('btnDefaults').onclick = () => {
  if (confirm(t('op_confirmDefaults'))) fill(DEFAULT_SETTINGS);
};

document.getElementById('btnResetPrompts').onclick = () => {
  form.querySelector('[name="systemPrompt"]').value = DEFAULT_SYSTEM_PROMPT;
  form.querySelector('[name="userPrompt"]').value = DEFAULT_USER_PROMPT;
};

form.querySelector('[name="llmMode"]').addEventListener('change', (e) => {
  const url = form.querySelector('[name="llmUrl"]');
  if (!url.value || Object.values(DEFAULT_URLS).includes(url.value)) url.value = DEFAULT_URLS[e.target.value];
});

document.getElementById('btnTest').onclick = async () => {
  const out = document.getElementById('testResult');
  out.textContent = t('op_testing');
  try {
    const r = await chrome.runtime.sendMessage({ type: 'testLLM', settings: read() });
    out.textContent = r.ok
      ? `${t('op_testOk', { ms: r.ms })}\n\n` + r.input.map((x, i) => `• ${x}\n  → ${r.output[i]}`).join('\n')
      : t('op_testErr', { error: r.error });
  } catch (e) {
    out.textContent = t('op_testErr', { error: e.message || e });
  }
};

async function showTmStats() {
  const st = await chrome.runtime.sendMessage({ type: 'tmStats' });
  const parts = Object.entries(st || {}).map(([k, n]) => `${k.replace('|', ' → ')}: ${n}`);
  document.getElementById('tmStats').textContent = parts.length ? t('op_tmStats', { list: parts.join(', ') }) : t('op_tmEmpty');
}

document.getElementById('btnClearTM').onclick = async () => {
  if (!confirm(t('op_confirmClearTM'))) return;
  await chrome.runtime.sendMessage({ type: 'tmClear' });
  showTmStats();
};

// Troca o idioma da página na hora (vale para o resto da extensão depois de Salvar).
form.querySelector('[name="uiLanguage"]').addEventListener('change', (e) => {
  setLang(e.target.value);
  applyI18n();
  showTmStats();
});

getSettings().then((s) => {
  applyI18n();
  fill(s);
  showTmStats();
});
