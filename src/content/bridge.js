// Roda no "MAIN world" da página (acesso a window.tinymce e window.jQuery).
// Comunica-se com o content script via window.postMessage.
(() => {
  if (window.__wpmlAutoTranslateBridge) return;
  window.__wpmlAutoTranslateBridge = true;
  const CH = 'wpml-autotranslate-ext';

  const reply = (reqId, result) => window.postMessage({ ch: CH, dir: 'toContent', reqId, result }, location.origin);
  const emit = (type, data) => window.postMessage({ ch: CH, dir: 'toContent', type, ...data }, location.origin);

  function fireNative(el, type) {
    if (!el) return;
    el.dispatchEvent(new Event(type, { bubbles: true }));
  }

  const handlers = {
    tinymceStatus() {
      const tm = window.tinymce;
      if (!tm || !tm.editors) return { available: false, editors: [] };
      const list = Array.isArray(tm.editors) ? tm.editors : Object.values(tm.editors);
      return {
        available: true,
        editors: list.filter(Boolean).map((ed) => ({ id: ed.id, init: !!ed.initialized }))
      };
    },
    getTinymce({ id }) {
      const ed = window.tinymce && window.tinymce.get(id);
      if (!ed) return { found: false };
      return { found: true, content: ed.getContent() };
    },
    setTinymce({ id, content }) {
      const ed = window.tinymce && window.tinymce.get(id);
      const ta = document.getElementById(id);
      if (!ed) return { found: false };
      ed.setContent(content || '');
      try {
        ed.save(); // sincroniza o <textarea>
      } catch (e) {
        /* ignore */
      }
      if (ta && ta.value !== ed.getContent()) ta.value = ed.getContent();
      try {
        ed.undoManager && ed.undoManager.add();
        ed.fire('change');
        ed.fire('input');
        ed.fire('keyup');
        ed.setDirty && ed.setDirty(true);
      } catch (e) {
        /* ignore */
      }
      ['input', 'change', 'keyup'].forEach((t) => fireNative(ta, t));
      if (window.jQuery && ta) window.jQuery(ta).trigger('change');
      return { found: true };
    },
    disableBeforeUnload() {
      window.onbeforeunload = null;
      if (window.jQuery) window.jQuery(window).off('beforeunload');
      return { ok: true };
    }
  };

  window.addEventListener('message', (e) => {
    if (e.source !== window) return;
    const d = e.data;
    if (!d || d.ch !== CH || d.dir !== 'toPage') return;
    const fn = handlers[d.type];
    let result;
    try {
      result = fn ? fn(d) : { error: 'unknown' };
    } catch (err) {
      result = { error: String((err && err.message) || err) };
    }
    reply(d.reqId, result);
  });

  // Observa o AJAX de salvamento do editor clássico do WPML.
  function hookAjax() {
    const $ = window.jQuery;
    if (!$ || hookAjax.done) return !!hookAjax.done;
    hookAjax.done = true;
    $(document).ajaxComplete((ev, xhr, settings) => {
      const data = typeof settings.data === 'string' ? settings.data : (() => {
        try {
          return JSON.stringify(settings.data || '');
        } catch (e) {
          return '';
        }
      })();
      const hay = `${settings.url || ''} ${data}`;
      if (!/save_job|wpml_save|icl_tm_save|save_translation/i.test(hay)) return;
      let ok = xhr.status >= 200 && xhr.status < 300;
      let message = '';
      const text = xhr.responseText || '';
      try {
        const json = JSON.parse(text);
        if (json && json.success === false) {
          ok = false;
          message = typeof json.data === 'string' ? json.data : JSON.stringify(json.data || '');
        }
      } catch (e) {
        if (ok && /^\s*0\s*$|^\s*-1\s*$/.test(text)) {
          ok = false;
          message = `resposta "${text.trim()}"`;
        }
      }
      if (!ok && !message) message = text.slice(0, 300);
      emit('ajaxSave', { ok, status: xhr.status, message });
    });
    return true;
  }
  if (!hookAjax()) {
    document.addEventListener('DOMContentLoaded', hookAjax);
    window.addEventListener('load', hookAjax);
  }
})();
