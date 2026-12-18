// Content script: identifica o tipo de página, lê a listagem (status de cada
// tradução) e executa o preenchimento no editor clássico de tradução do WPML.
(() => {
  if (window.__wpmlAutoTranslateLoaded) return;
  window.__wpmlAutoTranslateLoaded = true;

  const CH = 'wpml-autotranslate-ext';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const htmlToText = (s) =>
    String(s || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
  const T0 = performance.now();
  const dbg = (...a) => console.debug(`[wpml-autotranslate +${Math.round(performance.now() - T0)}ms]`, ...a);

  class FlowError extends Error {
    constructor(message, retryable = false, pauseJob = false) {
      super(message);
      this.retryable = retryable;
      this.pauseJob = pauseJob;
    }
  }

  async function send(msg) {
    try {
      return await chrome.runtime.sendMessage(msg);
    } catch (e) {
      return undefined;
    }
  }

  // ------------------------------------------------------------ ponte (MAIN world)
  let seq = 0;
  const pending = new Map();
  const ajaxSaveEvents = [];
  let autoSaveInFlight = false;
  let currentKey = null;
  window.addEventListener('message', (e) => {
    if (e.source !== window) return;
    const d = e.data;
    if (!d || d.ch !== CH || d.dir !== 'toContent') return;
    if (d.type === 'ajaxSave') {
      ajaxSaveEvents.push(d);
      // O WPML costuma redirecionar logo após o AJAX: avisa o sucesso imediatamente.
      if (d.ok && autoSaveInFlight) {
        autoSaveInFlight = false;
        send({ type: 'editorResult', ok: true, key: currentKey });
      }
      return;
    }
    const cb = pending.get(d.reqId);
    if (cb) {
      pending.delete(d.reqId);
      cb(d.result);
    }
  });

  function bridge(type, payload = {}, timeout = 5000) {
    return new Promise((resolve) => {
      const reqId = `${++seq}-${Math.random().toString(36).slice(2)}`;
      pending.set(reqId, resolve);
      window.postMessage({ ...payload, ch: CH, dir: 'toPage', reqId, type }, location.origin);
      setTimeout(() => {
        if (pending.has(reqId)) {
          pending.delete(reqId);
          resolve(null);
        }
      }, timeout);
    });
  }

  // ------------------------------------------------------------ detecção de página
  const TRANSLATED_SEL = 'input.translated_value, textarea.translated_value';
  const ORIGINAL_SEL = 'input.original_value, textarea.original_value';
  const COMPLETE_SEL = '.field_translation_complete input[type="checkbox"]';

  function detectPageType() {
    const path = location.pathname;
    const qs = new URLSearchParams(location.search);
    const body = document.body;
    if (/wp-login\.php$/.test(path) || document.getElementById('loginform')) return 'login';
    if (!body || body.id === 'error-page') return 'error';
    if (!body.classList.contains('wp-admin')) return 'error';
    const page = qs.get('page') || '';
    if (document.querySelector(TRANSLATED_SEL)) return 'editor';
    if (/translations-queue|tm\/menu\/main/.test(page) && (qs.get('job_id') || qs.get('trid'))) return 'editor';
    if (/\/edit\.php$/.test(path) && document.getElementById('the-list')) return 'listing';
    return 'admin';
  }

  // ------------------------------------------------------------ listagem
  function langFromFlag(img) {
    const src = img?.getAttribute('src') || '';
    const m = src.match(/\/([a-z]{2,3}(?:[-_][a-z0-9]{2,4})?)\.(?:svg|png|gif|jpe?g|webp)(?:\?|$)/i);
    return m ? m[1].toLowerCase().replace('_', '-') : null;
  }

  function detectStatus(a) {
    const parts = [a.className, a.getAttribute('title'), a.getAttribute('aria-label'), a.getAttribute('data-original-title')];
    a.querySelectorAll('*').forEach((el) => {
      parts.push(el.getAttribute('class'), el.getAttribute('title'), el.getAttribute('src'), el.getAttribute('alt'));
      if (el.tagName === 'use') parts.push(el.getAttribute('href'), el.getAttribute('xlink:href'));
    });
    const hay = parts.filter(Boolean).join(' ').toLowerCase();
    if (/ico-add|icon-add|\badd\b|add[-_ ]translation|adicionar|añadir|agregar/.test(hay)) return 'missing';
    if (/refresh|needs[-_ ]?update|update|atualizar|actualizar/.test(hay)) return 'needs-update';
    if (/in[-_ ]?progress|waiting|progress|andamento|espera|curso|gear|cog/.test(hay)) return 'in-progress';
    if (/edit|pencil|editar|complete/.test(hay)) return 'done';
    if (/duplicate|duplicad/.test(hay)) return 'duplicate';
    return 'unknown';
  }

  function scanListing() {
    const qs = new URLSearchParams(location.search);
    const postType = qs.get('post_type') || 'post';
    const th = document.querySelector('thead th.column-icl_translations, thead th[id*="icl_translations"]');
    const headerLangs = th ? [...th.querySelectorAll('img')].map((img) => ({ code: langFromFlag(img), name: img.alt || img.title || '' })) : [];

    const rows = [...document.querySelectorAll('#the-list > tr')];
    const items = [];
    rows.forEach((tr, rowIndex) => {
      const postId = (tr.id.match(/(\d+)$/) || [])[1] || tr.querySelector('th.check-column input')?.value;
      const cell = tr.querySelector('td.column-icl_translations, td[class*="icl_translations"]');
      if (!postId || !cell) return;
      const title = (tr.querySelector('.row-title')?.textContent || tr.querySelector('td.title strong, td.column-title strong')?.textContent || `#${postId}`).trim();
      [...cell.querySelectorAll('a')].forEach((a, i) => {
        const status = detectStatus(a);
        const raw = a.getAttribute('href') || '';
        let href = null;
        let params = new URLSearchParams();
        if (raw && raw !== '#' && !/^javascript:/i.test(raw)) {
          try {
            const u = new URL(raw, location.href);
            href = u.href;
            params = u.searchParams;
          } catch (e) {
            /* ignore */
          }
        }
        const sourceLang = params.get('source_language_code') || params.get('source_lang') || params.get('lang_from') || null;
        // Atenção: o WPML acrescenta `lang=<idioma do admin>` aos links do editor de tradução,
        // então `lang` é a ÚLTIMA opção, e só vale se for diferente do idioma de origem/listagem.
        const listLang = (qs.get('lang') || '').toLowerCase();
        const langParam = (params.get('lang') || '').toLowerCase();
        const lang = (
          params.get('language_code') ||
          params.get('target_lang') ||
          params.get('lang_to') ||
          headerLangs[i]?.code ||
          (langParam && langParam !== listLang && langParam !== (sourceLang || '').toLowerCase() ? langParam : '') ||
          `col${i}`
        ).toLowerCase();
        items.push({
          key: `${postType}:${postId}:${lang}`,
          postId,
          postType,
          title,
          lang,
          langName: headerLangs[i]?.name || '',
          sourceLang: sourceLang ? sourceLang.toLowerCase() : null,
          status,
          href,
          rowIndex
        });
      });
    });

    const next = document.querySelector('.tablenav.top a.next-page, .tablenav a.next-page');
    const pageNum = parseInt(document.querySelector('#current-page-selector')?.value || qs.get('paged') || '1', 10);
    const totalPages = parseInt((document.querySelector('.tablenav.top .total-pages, .total-pages')?.textContent || '1').replace(/\D/g, ''), 10) || 1;
    return {
      postType,
      listLang: qs.get('lang') && qs.get('lang') !== 'all' ? qs.get('lang').toLowerCase() : null,
      rowCount: rows.length,
      items,
      nextPageUrl: next ? new URL(next.getAttribute('href'), location.href).href : null,
      pageNum,
      totalPages
    };
  }

  // ------------------------------------------------------------ indicador na página
  let statusEl = null;
  let statusTimer = null;
  function showStatus(text, kind = 'info', { timer = false } = {}) {
    if (!document.body) return;
    if (!statusEl) {
      statusEl = document.createElement('div');
      statusEl.id = 'wpml-autotranslate-status';
      statusEl.style.cssText =
        'position:fixed;left:180px;bottom:72px;z-index:2147483647;max-width:520px;padding:8px 12px;border-radius:4px;' +
        'font:13px/1.4 -apple-system,Segoe UI,Roboto,sans-serif;color:#fff;box-shadow:0 2px 8px rgba(0,0,0,.3);pointer-events:none;white-space:pre-wrap';
      document.body.appendChild(statusEl);
    }
    clearInterval(statusTimer);
    statusEl.style.background = kind === 'error' ? '#b32d2e' : kind === 'success' ? '#007017' : '#1d2327';
    const started = Date.now();
    const render = () => {
      const secs = Math.round((Date.now() - started) / 1000);
      statusEl.textContent = `WPML Auto Translate: ${text}${timer ? ` (${secs}s)` : ''}`;
    };
    render();
    if (timer) statusTimer = setInterval(render, 1000);
  }

  // ------------------------------------------------------------ editor
  const isVisible = (el) => !!el && !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);

  function fire(el, type) {
    el.dispatchEvent(new Event(type, { bubbles: true }));
  }

  function setNativeValue(el, value) {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
  }

  function slugify(text) {
    return String(text || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/<[^>]*>/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  }

  // Sobe na árvore até achar um ancestral que contenha exatamente 1 elemento do seletor.
  function findNear(el, selector, maxDepth = 8) {
    let node = el.parentElement;
    for (let d = 0; node && d < maxDepth; d++, node = node.parentElement) {
      const found = node.querySelectorAll(selector);
      if (found.length === 1) return found[0];
      if (found.length > 1) return null;
    }
    return null;
  }

  async function waitForEditor(st) {
    const deadline = Date.now() + (Number(st.editorLoadTimeoutSec) || 60) * 1000;
    let last = -1;
    let stable = 0;
    while (Date.now() < deadline) {
      const n = document.querySelectorAll(TRANSLATED_SEL).length;
      if (n > 0 && n === last) {
        if (++stable >= 3) break;
      } else stable = 0;
      last = n;
      await sleep(500);
    }
    if (!document.querySelectorAll(TRANSLATED_SEL).length) {
      throw new FlowError('O editor de tradução clássico não carregou (nenhum campo .translated_value encontrado).');
    }
    // Aguarda só os editores TinyMCE que já existem e ainda não inicializaram
    // (um <textarea> escondido sem editor não segura o processo).
    const tmDeadline = Date.now() + 15000;
    while (Date.now() < tmDeadline) {
      const status = await bridge('tinymceStatus', {}, 2000);
      if (!status || !status.available) break;
      const ids = new Set([...document.querySelectorAll('textarea.translated_value[id], textarea.original_value[id]')].map((t) => t.id));
      const pendingEds = status.editors.filter((e) => ids.has(e.id) && !e.init);
      if (!pendingEds.length) break;
      await sleep(400);
    }
  }

  async function readValue(el) {
    if (el.tagName === 'TEXTAREA' && el.id) {
      const r = await bridge('getTinymce', { id: el.id });
      if (r && r.found && (r.content || !el.value)) return r.content || '';
    }
    return el.value || '';
  }

  async function collectFields() {
    const origs = [...document.querySelectorAll(ORIGINAL_SEL)];
    const trans = [...document.querySelectorAll(TRANSLATED_SEL)];
    const completes = [...document.querySelectorAll(COMPLETE_SEL)];
    const byIndex = origs.length === trans.length;
    const fields = [];
    for (let i = 0; i < trans.length; i++) {
      const t = trans[i];
      const o = byIndex ? origs[i] : findNear(t, ORIGINAL_SEL);
      if (!o) continue;
      const cb = completes.length === trans.length ? completes[i] : findNear(t, COMPLETE_SEL);
      const labelEl = findNear(t, 'label');
      const label = (labelEl?.textContent || '').trim();
      let original = o.value || '';
      if (!original && o.tagName === 'TEXTAREA' && o.id) original = await readValue(o);
      fields.push({
        index: i,
        transEl: t,
        original,
        current: await readValue(t),
        completeCb: cb,
        label,
        isSlug: /slug/i.test(`${t.name} ${t.id} ${label}`)
      });
    }
    return fields;
  }

  async function setFieldValue(f, value) {
    const el = f.transEl;
    if (el.tagName === 'TEXTAREA' && el.id) {
      const r = await bridge('setTinymce', { id: el.id, content: value });
      if (r && r.found) return;
    }
    el.focus?.();
    setNativeValue(el, value);
    fire(el, 'input');
    fire(el, 'change');
    el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
    el.blur?.();
  }

  function check(cb) {
    if (!cb || cb.checked) return;
    if (!cb.disabled) cb.click();
    if (!cb.checked) {
      cb.checked = true;
      fire(cb, 'change');
    }
  }

  async function markComplete(fields) {
    const set = new Set(fields.map((f) => f.completeCb).filter(Boolean));
    document.querySelectorAll(COMPLETE_SEL).forEach((cb) => set.add(cb));
    set.forEach(check);
    await sleep(300);
    // Checkbox geral "Tradução concluída" (sem ele a tradução fica "em andamento").
    const globalSel = '.js-translation-complete, input[name="complete"], #icl_tm_translation_is_complete';
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      const g = [...document.querySelectorAll(globalSel)].find((el) => !set.has(el));
      if (!g) break;
      if (!g.disabled) {
        check(g);
        break;
      }
      await sleep(250);
    }
  }

  function visibleErrors() {
    return [...document.querySelectorAll('.notice-error, .error, .wpml-error, .js-error, .otgs-notice.error')]
      .filter(isVisible)
      .map((el) => el.textContent.trim())
      .filter(Boolean);
  }

  function findButton(selectors, textRe) {
    for (const sel of selectors.filter(Boolean)) {
      try {
        const el = [...document.querySelectorAll(sel)].find(isVisible);
        if (el) return el;
      } catch (e) {
        /* seletor inválido */
      }
    }
    return [...document.querySelectorAll('button, input[type="submit"], input[type="button"], a.button')]
      .filter(isVisible)
      .find((el) => textRe.test((el.textContent || el.value || '').trim()));
  }

  async function saveEditor(st) {
    const btn =
      findButton([st.saveButtonSelector, '#icl_tm_save_and_close'], /salvar e fechar|save (&|and) close|guardar y cerrar/i) ||
      findButton([st.saveFallbackSelector, '#icl_tm_save', 'input[name="save"]'], /^(salvar|save|guardar)$/i);
    if (!btn) throw new FlowError('Botão de salvar não encontrado no editor (ajuste o seletor nas configurações).');

    const errorsBefore = new Set(visibleErrors());
    await bridge('disableBeforeUnload');
    ajaxSaveEvents.length = 0;
    btn.click();

    const deadline = Date.now() + (Number(st.saveTimeoutSec) || 90) * 1000;
    let sawSaving = false;
    let idleSince = null;
    const started = Date.now();
    while (Date.now() < deadline) {
      await sleep(500);
      const ev = ajaxSaveEvents.shift();
      if (ev) {
        if (ev.ok) return { ok: true };
        const msg = htmlToText(ev.message).slice(0, 300);
        if (/critical error|erro cr[ií]tico|error cr[ií]tico|fatal error/i.test(ev.message || '')) {
          // Erro fatal de PHP no salvamento: é deste post (plugin, memória, conteúdo), não queda do site.
          // Não repete em backoff: conta a tentativa e segue; na volta à listagem, se o WPML
          // chegou a salvar, o item já aparece concluído.
          throw new FlowError(
            `O WordPress deu erro fatal ao salvar (HTTP ${ev.status}: "${msg}"). ` +
              'Veja o erro real em wp-content/debug.log (ative WP_DEBUG e WP_DEBUG_LOG) ou tente salvar este item manualmente.',
            false
          );
        }
        const retryable = ev.status === 0 || ev.status >= 500 || ev.status === 429;
        throw new FlowError(`Falha ao salvar (HTTP ${ev.status}): ${msg}`, retryable);
      }
      const newErr = visibleErrors().find((t) => !errorsBefore.has(t));
      if (newErr && Date.now() - started > 1500) throw new FlowError(`O editor exibiu um erro ao salvar: ${newErr.slice(0, 300)}`);
      const savingEl = [...document.querySelectorAll('.js-saving-message, .wpml-saving, .js-saving, .spinner.is-active')].find(isVisible);
      if (savingEl) {
        sawSaving = true;
        idleSince = null;
        continue;
      }
      if (sawSaving) {
        idleSince = idleSince || Date.now();
        if (Date.now() - idleSince > 3000) return { ok: true, heuristic: true };
      }
    }
    throw new FlowError('Tempo esgotado aguardando o salvamento da tradução.');
  }

  // Agrupa textos em lotes (mesma regra do cliente da LLM).
  function makeBatches(texts, st) {
    const maxChars = Math.max(200, Number(st.batchMaxChars) || 4000);
    const maxItems = Math.max(1, Number(st.batchMaxItems) || 40);
    const out = [];
    let cur = [];
    let chars = 0;
    texts.forEach((t, i) => {
      if (cur.length && (chars + t.length > maxChars || cur.length >= maxItems)) {
        out.push(cur);
        cur = [];
        chars = 0;
      }
      cur.push(i);
      chars += t.length;
    });
    if (cur.length) out.push(cur);
    return out;
  }

  // Traduz e preenche lote a lote: textos repetidos vão uma vez só, o que já está
  // na memória de tradução é preenchido na hora e cada lote é escrito assim que volta.
  async function translateProgressively(todo, totalFields, target, st, auto) {
    const groups = new Map(); // texto original -> campos
    for (const f of todo) {
      if (!groups.has(f.original)) groups.set(f.original, []);
      groups.get(f.original).push(f);
    }
    const uniq = [...groups.keys()];
    const route = { sourceLang: target.sourceLang, targetLang: target.lang, targetName: target.langName };
    let filled = 0;
    const fill = async (text, value) => {
      for (const f of groups.get(text)) {
        await setFieldValue(f, f.isSlug ? slugify(value) : value);
        filled++;
      }
    };

    const look = await send({ type: 'tmLookup', texts: uniq, ...route });
    const hits = look?.hits || {};
    for (const [i, v] of Object.entries(hits)) await fill(uniq[i], v);
    const pending = uniq.filter((_, i) => !(i in hits));
    dbg('campos', todo.length, 'únicos', uniq.length, 'da memória', Object.keys(hits).length, 'para a LLM', pending.length);

    const batches = makeBatches(pending, st).map((idx) => idx.map((i) => pending[i]));
    const concurrency = Math.max(1, Math.min(8, Number(st.llmConcurrency) || 1));
    let done = 0;
    let next = 0;
    let failure = null;
    const label = () =>
      `traduzindo ${todo.length} de ${totalFields} campos (${target.sourceLang} → ${target.lang}): lote ${done}/${batches.length} pronto, ${filled} campos preenchidos` +
      (Object.keys(hits).length ? `, ${Object.keys(hits).length} da memória` : '') + '…';
    showStatus(label(), 'info', { timer: true });

    const worker = async () => {
      while (!failure && next < batches.length) {
        const b = next++;
        const texts = batches[b];
        const r = await send({ type: 'llm', auto, texts, ...route, progress: { batch: done + 1, batches: batches.length, done: filled, total: todo.length } });
        if (failure) return;
        if (!r) failure = new FlowError('Sem resposta do service worker da extensão.', true);
        else if (r.aborted) failure = Object.assign(new FlowError('Processo pausado.'), { aborted: true });
        else if (r.error) failure = new FlowError(r.error, r.retryable, r.pauseJob);
        else if (!Array.isArray(r.translations) || r.translations.length !== texts.length) {
          failure = new FlowError('Quantidade de traduções diferente da quantidade de campos.');
        }
        if (failure) return;
        for (let k = 0; k < texts.length; k++) await fill(texts[k], r.translations[k]);
        done++;
        showStatus(label(), 'info', { timer: true });
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, batches.length) }, worker));
    if (failure) throw failure;
  }

  let running = false;
  async function runEditor(target, st, { auto }) {
    if (running) return { ok: false, error: 'Já existe uma tradução em andamento nesta página.' };
    running = true;
    currentKey = target?.key || null;
    let stage = 'load';
    const hb = auto ? setInterval(() => send({ type: 'heartbeat', stage }), 15000) : null;
    try {
      showStatus('aguardando o editor carregar…', 'info', { timer: true });
      await waitForEditor(st);
      stage = 'collect';
      dbg('etapa', stage);
      const fields = await collectFields();
      if (!fields.length) throw new FlowError('Nenhum par de campos original/tradução encontrado no editor.');
      dbg('campos', fields.length, fields.map((f) => f.transEl.id || f.transEl.name));

      const todo = fields.filter((f) => {
        if (!f.original.trim()) return false;
        if (st.onlyUnfinishedFields && f.completeCb?.checked && f.current.trim()) return false;
        return true;
      });

      if (todo.length) {
        stage = 'llm';
        dbg('etapa', stage);
        await translateProgressively(todo, fields.length, target, st, auto);
        await sleep(500);
      }

      if (st.autoMarkComplete) {
        stage = 'complete';
        dbg('etapa', stage);
        await markComplete(fields);
        await sleep(500);
      }

      if (auto) {
        if (st.autoSave) {
          stage = 'save';
        showStatus('salvando…', 'info', { timer: true });
        dbg('etapa', stage);
          await send({ type: 'editorProgress', stage: 'saving', key: currentKey });
          autoSaveInFlight = true;
          try {
            await saveEditor(st);
          } catch (e) {
            if (!autoSaveInFlight) return { ok: true }; // sucesso já reportado
            throw e;
          }
          if (autoSaveInFlight) {
            autoSaveInFlight = false;
            await send({ type: 'editorResult', ok: true, key: currentKey });
          }
        } else {
          await send({ type: 'editorResult', ok: true, review: true, key: currentKey });
        }
      }
      showStatus(`pronto: ${todo.length} campos traduzidos${auto && st.autoSave ? ', salvo' : ' — revise e salve'}.`, 'success');
      return { ok: true, fields: fields.length, translated: todo.length };
    } catch (e) {
      if (e?.aborted) {
        showStatus('processo pausado; o que já foi traduzido ficou nos campos.', 'error');
        return { ok: false, aborted: true };
      }
      const error = e?.message || String(e);
      showStatus(`erro na etapa "${stage}": ${error}`, 'error');
      if (auto) await send({ type: 'editorResult', ok: false, error, retryable: !!e.retryable, pauseJob: !!e.pauseJob, stage, key: currentKey });
      return { ok: false, error, stage };
    } finally {
      if (hb) clearInterval(hb);
      autoSaveInFlight = false;
      running = false;
    }
  }

  function editorLangsFromUrl() {
    const qs = new URLSearchParams(location.search);
    return {
      target: (qs.get('language_code') || qs.get('lang') || qs.get('target_lang') || '').toLowerCase(),
      source: (qs.get('source_language_code') || qs.get('source_lang') || '').toLowerCase()
    };
  }

  // ------------------------------------------------------------ comandos
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg?.type === 'pageInfo') {
      const type = detectPageType();
      sendResponse({ pageType: type, url: location.href, langs: editorLangsFromUrl(), listing: type === 'listing' ? scanListing() : null });
      return false;
    }
    if (msg?.type === 'manualTranslate') {
      runEditor(msg.target, msg.settings, { auto: false }).then(sendResponse);
      return true;
    }
    return false;
  });

  async function main() {
    let pageType = detectPageType();
    if (pageType === 'admin') {
      // O editor clássico é renderizado via JS: dá um tempo antes de concluir que não é ele.
      const page = new URLSearchParams(location.search).get('page') || '';
      const wait = /wpml|translat|icl|tm\/menu/i.test(page) ? 20000 : 2500;
      const until = Date.now() + wait;
      while (Date.now() < until && pageType === 'admin') {
        await sleep(500);
        pageType = detectPageType();
      }
    }
    const hello = { type: 'hello', pageType, url: location.href, title: document.title };
    if (pageType === 'listing') hello.listing = scanListing();
    const res = await send(hello);
    dbg('página', pageType, '→', res?.cmd);
    if (pageType === 'editor' && res?.cmd === 'none') {
      if (res.reason === 'paused') showStatus('processo pausado — clique em "Retomar" no popup (ou use "Traduzir esta página").', 'error');
      else if (res.reason === 'waiting_retry') showStatus('processo aguardando nova tentativa (veja o popup).');
      else if (res.reason === 'other-tab') showStatus('o processo está rodando em outra aba.');
    }
    if (res?.cmd === 'translate') await runEditor(res.target, res.settings, { auto: true });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', main);
  else main();
})();
