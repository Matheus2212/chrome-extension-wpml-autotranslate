// Configurações padrão e utilitários compartilhados (background, popup e opções).
import './locales/pt-BR.js';
import './locales/en.js';
import './locales/es.js';
import './i18n.js';

// Tradução da interface (ver src/i18n.js).
export const { t, setLang, getLang, resolveLang, applyI18n } = globalThis.WPMLAT_I18N;

export const PROJECT_URL = 'https://github.com/Matheus2212/chrome-extension-wpml-autotranslate';
export const AUTHOR_URL = 'https://github.com/Matheus2212/';

export const DEFAULT_SYSTEM_PROMPT = `You are a professional translator for a WordPress website (health / aesthetics products).
Translate every string of the JSON array you receive from {source} to {target}.
Rules:
- Keep HTML tags, attributes, inline styles, shortcodes ([...]), placeholders (%s, %d, {{x}}), URLs and e-mails exactly as they are. Translate only the human-readable text.
- Keep brand and product names (e.g. names with ® or ™) unchanged.
- Keep line breaks and the overall formatting.
- Never merge, split, reorder, add or drop items.
- Inside the JSON strings, escape double quotes as \\" and line breaks as \\n (the output must be valid JSON).
- Do not add explanations or comments.
Answer ONLY with a valid JSON object in the form {"translations": ["...", "..."]} containing exactly {count} strings, in the same order as the input.`;

export const DEFAULT_USER_PROMPT = `Translate these {count} strings from {source} to {target}. Input JSON array:
{json}`;

export const DEFAULT_SETTINGS = {
  // Interface
  uiLanguage: 'auto', // auto (idioma do navegador) | pt-BR | en | es

  // LLM
  llmMode: 'openai', // openai | ollama | custom
  llmUrl: 'http://localhost:1234/v1/chat/completions',
  llmToken: '',
  authHeader: 'Authorization',
  authPrefix: 'Bearer ',
  llmModel: '',
  temperature: 0.2,
  maxTokens: 0,
  jsonMode: false,
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  userPrompt: DEFAULT_USER_PROMPT,
  batchMaxChars: 4000,
  batchMaxItems: 40,
  llmRetries: 2,
  llmTimeoutSec: 240,
  llmConcurrency: 1, // lotes simultâneos (o servidor precisa aceitar requisições paralelas)
  useTranslationMemory: true,
  salvageFromReasoning: true, // aproveita traduções listadas no raciocínio quando a resposta vem vazia
  disableReasoning: true, // pede ao servidor para não "pensar" (chat_template_kwargs / think:false)
  extraBody: '', // JSON mesclado no corpo da requisição, ex.: {"reasoning_effort":"none"}

  // Idiomas
  languageNames: {
    'pt-br': 'Brazilian Portuguese',
    pt: 'Portuguese',
    'pt-pt': 'European Portuguese',
    en: 'English',
    es: 'Spanish',
    fr: 'French',
    it: 'Italian',
    de: 'German'
  },
  defaultSourceLang: 'pt-br',
  targetLangs: '', // separado por vírgula; vazio = todos

  // O que processar
  processMissing: true, // ícone "+"
  processNeedsUpdate: false, // ícone de "atualizar"
  processInProgress: true, // ícone de engrenagem (em andamento)
  onlyUnfinishedFields: true,
  skipNonTranslatable: true,
  autoMarkComplete: true,
  autoSave: true,

  // Robustez
  actionDelayMs: 1500,
  pageTimeoutSec: 90,
  editorLoadTimeoutSec: 60,
  saveTimeoutSec: 90,
  maxRetries: 8,
  backoffBaseSec: 15,
  backoffMaxSec: 600,
  maxAttemptsPerItem: 2,

  // Seletores (avançado)
  saveButtonSelector: '.js-save-and-close',
  saveFallbackSelector: '.js-save'
};

export async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return mergeSettings(settings);
}

export function mergeSettings(saved) {
  const s = { ...DEFAULT_SETTINGS, ...(saved || {}) };
  s.languageNames = { ...DEFAULT_SETTINGS.languageNames, ...((saved && saved.languageNames) || {}) };
  // Toda leitura das configurações acompanha o idioma escolhido para a interface.
  setLang(s.uiLanguage);
  return s;
}

export async function saveSettings(settings) {
  await chrome.storage.local.set({ settings });
}

export function fillTemplate(tpl, vars) {
  return String(tpl || '').replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

export function normLang(code) {
  return String(code || '').trim().toLowerCase().replace(/_/g, '-');
}

export function langName(code, settings, fallback) {
  const c = normLang(code);
  const names = settings.languageNames || {};
  if (names[c]) return names[c];
  const base = c.split('-')[0];
  if (names[base]) return names[base];
  return fallback || code || 'unknown';
}

export function parseLangList(str) {
  return String(str || '')
    .split(/[,;\s]+/)
    .map(normLang)
    .filter(Boolean);
}
