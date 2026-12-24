// Tradução da interface da extensão (pt-BR, en, es).
// Script "clássico" de propósito: roda igual no content script, no service worker,
// nas páginas da extensão e no Node (testes). Os dicionários ficam em src/locales/
// e são registrados em globalThis.WPMLAT_LOCALES antes deste arquivo.
(() => {
  const g = globalThis;
  const LOCALES = (g.WPMLAT_LOCALES = g.WPMLAT_LOCALES || {});
  let lang = 'en';

  // 'auto' segue o idioma do navegador; o que não for português nem espanhol vira inglês.
  function resolveLang(pref) {
    let code = pref && pref !== 'auto' ? pref : '';
    if (!code) {
      try {
        code = (g.chrome && g.chrome.i18n && g.chrome.i18n.getUILanguage && g.chrome.i18n.getUILanguage()) || '';
      } catch (e) {
        code = '';
      }
    }
    if (!code) code = (g.navigator && g.navigator.language) || 'en';
    code = String(code).toLowerCase();
    if (code.startsWith('pt')) return 'pt-BR';
    if (code.startsWith('es')) return 'es';
    return 'en';
  }

  function setLang(pref) {
    lang = resolveLang(pref);
    return lang;
  }

  function t(key, vars) {
    const dict = LOCALES[lang] || {};
    let s = dict[key];
    if (s === undefined) s = (LOCALES.en || {})[key];
    if (s === undefined) return key;
    if (!vars) return s;
    return s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  }

  // Aplica as traduções nos elementos marcados:
  //   data-i18n="chave"              → textContent
  //   data-i18n-html="chave"         → innerHTML (só textos fixos da própria extensão)
  //   data-i18n-placeholder / -title → atributos
  function applyI18n(root) {
    const doc = root || g.document;
    if (!doc) return;
    doc.querySelectorAll('[data-i18n]').forEach((el) => (el.textContent = t(el.dataset.i18n)));
    doc.querySelectorAll('[data-i18n-html]').forEach((el) => (el.innerHTML = t(el.dataset.i18nHtml)));
    doc.querySelectorAll('[data-i18n-placeholder]').forEach((el) => el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder)));
    doc.querySelectorAll('[data-i18n-title]').forEach((el) => el.setAttribute('title', t(el.dataset.i18nTitle)));
    if (g.document && g.document.documentElement) g.document.documentElement.lang = lang;
  }

  g.WPMLAT_I18N = { t, setLang, getLang: () => lang, resolveLang, applyI18n };
})();
