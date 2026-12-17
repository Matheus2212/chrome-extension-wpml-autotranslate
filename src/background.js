// Orquestrador: mantém o estado do processo em chrome.storage.local (sobrevive a
// quedas do site, do service worker e do navegador) e decide o próximo passo
// a cada página carregada na aba do processo.
import { getSettings, mergeSettings, langName, normLang, parseLangList } from './shared.js';
import { translateTexts, testConnection, needsTranslation } from './llm.js';
import * as tm from './tm.js';

const KEY = 'jobState';
const LOG_MAX = 400;
const IGNORED_PARAMS = new Set([
  'message', 'updated', 'deleted', 'trashed', 'untrashed', 'locked', 'skipped', 'ids',
  '_wpnonce', '_wp_http_referer', 'action', 'action2', 'return_url', 'filter_action'
]);

// ---------------------------------------------------------------- estado

function freshState() {
  return {
    status: 'idle', // idle | running | paused | waiting_retry | done
    phase: 'idle', // listing | editing | translating | saving | returning
    tabId: null,
    siteOrigin: null,
    queue: [],
    queueIndex: 0,
    currentListUrl: null,
    lastNavUrl: null,
    navToken: 0,
    pageInfo: null,
    target: null,
    attempts: {},
    skipped: {},
    itemErrors: {},
    stats: { translated: 0, skipped: 0, failed: 0, pages: 0, startedAt: null },
    retry: { count: 0, nextAt: null },
    llmProgress: null,
    deadline: null,
    message: '',
    lastError: null,
    log: []
  };
}

let lock = Promise.resolve();
function withLock(fn) {
  const run = lock.then(fn, fn);
  lock = run.catch(() => {});
  return run;
}

async function load() {
  const { [KEY]: s } = await chrome.storage.local.get(KEY);
  return s ? { ...freshState(), ...s } : freshState();
}

async function save(s) {
  await chrome.storage.local.set({ [KEY]: s });
}

// Toda alteração de estado passa por aqui (serializada).
function mutate(fn) {
  return withLock(async () => {
    const s = await load();
    const st = await getSettings();
    const r = await fn(s, st);
    await save(s);
    return r;
  });
}

function log(s, level, msg) {
  s.log.push({ t: Date.now(), level, msg });
  if (s.log.length > LOG_MAX) s.log.splice(0, s.log.length - LOG_MAX);
}

// ---------------------------------------------------------------- utilitários

function normalizedListKey(url) {
  try {
    const u = new URL(url);
    const p = {};
    for (const [k, v] of u.searchParams) if (!IGNORED_PARAMS.has(k) && v !== '') p[k] = v;
    if (!p.post_type) p.post_type = 'post';
    if (!p.paged) p.paged = '1';
    const keys = Object.keys(p).sort();
    return u.origin + u.pathname + '?' + keys.map((k) => `${k}=${p[k]}`).join('&');
  } catch {
    return String(url);
  }
}

const sameListing = (a, b) => !!a && !!b && normalizedListKey(a) === normalizedListKey(b);

function statusEnabled(status, st) {
  if (status === 'missing') return st.processMissing;
  if (status === 'needs-update') return st.processNeedsUpdate;
  if (status === 'in-progress') return st.processInProgress;
  return false;
}

function nav(s, st, url, delay = 0) {
  s.deadline = Date.now() + delay + st.pageTimeoutSec * 1000;
  s.lastNavUrl = url;
  s.navToken = (s.navToken || 0) + 1;
  const token = s.navToken;
  const tabId = s.tabId;
  setTimeout(async () => {
    const cur = await load();
    if (cur.status !== 'running' || cur.navToken !== token) return;
    try {
      await chrome.tabs.update(tabId, { url });
    } catch {
      await mutate((s2) => {
        if (s2.status !== 'running') return;
        s2.status = 'paused';
        s2.deadline = null;
        s2.message = 'A aba do processo não existe mais. Clique em "Retomar" para continuar em uma nova aba.';
        log(s2, 'error', s2.message);
      });
    }
  }, delay);
}

// Falha de infraestrutura (site fora, timeout, erro de rede, LLM fora).
// Aplica backoff exponencial e, após o limite, pausa o processo.
function failure(s, st, reason) {
  s.retry.count = (s.retry.count || 0) + 1;
  s.lastError = reason;
  s.deadline = null;
  log(s, 'error', `${reason} (falha ${s.retry.count}/${st.maxRetries})`);
  if (s.retry.count > st.maxRetries) {
    s.status = 'paused';
    s.message = `Pausado após ${st.maxRetries} falhas consecutivas. Último erro: ${reason}. Clique em "Retomar" quando o site/LLM estiver estável.`;
    chrome.alarms.clear('retry');
    return;
  }
  const delay = Math.min(st.backoffBaseSec * 2 ** (s.retry.count - 1), st.backoffMaxSec) * 1000;
  s.status = 'waiting_retry';
  s.retry.nextAt = Date.now() + delay;
  s.message = `Instabilidade detectada. Nova tentativa em ${Math.round(delay / 1000)}s.`;
  chrome.alarms.create('retry', { when: s.retry.nextAt });
  if (delay < 25000) setTimeout(() => doRetry(), delay + 100);
}

async function ensureTab(s, url) {
  if (s.tabId != null) {
    try {
      await chrome.tabs.get(s.tabId);
      return;
    } catch {
      /* aba fechada: cria outra */
    }
  }
  const tab = await chrome.tabs.create({ url: url || 'about:blank', active: true });
  s.tabId = tab.id;
}

function doRetry(force = false) {
  return mutate(async (s, st) => {
    if (s.status !== 'waiting_retry') return;
    if (!force && Date.now() < (s.retry.nextAt || 0) - 1500) return;
    s.status = 'running';
    s.phase = 'listing';
    s.target = null;
    s.message = 'Retomando de onde parou…';
    log(s, 'info', `Retomando: ${s.currentListUrl}`);
    await ensureTab(s, s.currentListUrl);
    nav(s, st, s.currentListUrl, 0);
  });
}

function finalizeSuccess(s) {
  if (s.target) {
    s.stats.translated++;
    delete s.itemErrors[s.target.key];
    log(s, 'success', `Tradução salva: "${s.target.title}" → ${s.target.lang}`);
  }
  s.target = null;
  s.llmProgress = null;
  s.retry.count = 0;
  s.lastError = null;
}

function skipItem(s, item, reason) {
  if (!item || s.skipped[item.key]) return;
  s.skipped[item.key] = { reason, title: item.title, lang: item.lang, url: item.href, at: Date.now() };
  s.stats.skipped++;
  log(s, 'warn', `Ignorado: "${item.title}" → ${item.lang}: ${reason}`);
}

// ---------------------------------------------------------------- páginas

function onListing(s, st, msg) {
  const L = msg.listing || { items: [] };

  if (s.phase === 'saving' || s.phase === 'returning') {
    finalizeSuccess(s);
  } else if ((s.phase === 'editing' || s.phase === 'translating') && s.target) {
    log(s, 'warn', `Voltou à listagem sem concluir "${s.target.title}" → ${s.target.lang}.`);
    s.target = null;
  }

  if (!sameListing(msg.url, s.currentListUrl)) {
    if (s.lastNavUrl && sameListing(s.lastNavUrl, s.currentListUrl) && s.phase === 'listing') {
      // Navegamos para a listagem e o WordPress redirecionou: adota a URL final.
      log(s, 'info', `Listagem redirecionada; usando ${msg.url}`);
      s.currentListUrl = msg.url;
    } else {
      s.phase = 'listing';
      nav(s, st, s.currentListUrl, st.actionDelayMs);
      return;
    }
  }

  s.phase = 'listing';
  s.message = '';
  s.pageInfo = { page: L.pageNum, total: L.totalPages, rows: L.rowCount, postType: L.postType };
  const targets = parseLangList(st.targetLangs);

  for (const it of L.items || []) {
    if (!it.href || !statusEnabled(it.status, st)) continue;
    if (targets.length && !targets.includes(normLang(it.lang))) continue;
    if (s.skipped[it.key]) continue;
    const src = it.sourceLang || L.listLang || st.defaultSourceLang;
    if (normLang(it.lang) === normLang(src)) {
      skipItem(s, it, `Idioma de destino detectado (${it.lang}) é igual ao de origem; verifique a coluna de idiomas desta listagem.`);
      continue;
    }
    const n = (s.attempts[it.key] || 0) + 1;
    if (n > st.maxAttemptsPerItem) {
      skipItem(s, it, s.itemErrors[it.key] || 'Número máximo de tentativas excedido');
      continue;
    }
    s.attempts[it.key] = n;
    s.target = {
      ...it,
      attempt: n,
      sourceLang: src
    };
    s.phase = 'editing';
    s.llmProgress = null;
    log(s, 'info', `Abrindo editor: "${it.title}" → ${it.lang} (${it.status}, tentativa ${n})`);
    nav(s, st, it.href, st.actionDelayMs);
    return;
  }

  // Nada pendente nesta página.
  if (L.nextPageUrl) {
    s.stats.pages++;
    s.retry.count = 0;
    s.currentListUrl = L.nextPageUrl;
    log(s, 'info', `Página ${L.pageNum || '?'} concluída. Indo para a próxima.`);
    nav(s, st, L.nextPageUrl, st.actionDelayMs);
    return;
  }

  s.stats.pages++;
  s.queueIndex++;
  if (s.queueIndex < s.queue.length) {
    s.retry.count = 0;
    s.currentListUrl = s.queue[s.queueIndex];
    s.pageInfo = null;
    log(s, 'info', `Listagem concluída. Próxima da fila: ${s.currentListUrl}`);
    nav(s, st, s.currentListUrl, st.actionDelayMs);
    return;
  }

  s.status = 'done';
  s.phase = 'idle';
  s.deadline = null;
  s.message = 'Processo concluído.';
  log(s, 'success', `Concluído. Traduções: ${s.stats.translated}, ignorados: ${s.stats.skipped}, falhas: ${s.stats.failed}.`);
}

function onEditor(s, st) {
  if ((s.phase === 'editing' || s.phase === 'translating') && s.target) {
    s.phase = 'translating';
    s.deadline = Date.now() + (st.editorLoadTimeoutSec + st.llmTimeoutSec + 60) * 1000;
    return { cmd: 'translate', target: s.target, settings: st };
  }
  if (s.phase === 'saving') {
    finalizeSuccess(s);
  }
  s.phase = 'returning';
  nav(s, st, s.currentListUrl, st.actionDelayMs);
  return { cmd: 'none' };
}

function onOtherAdmin(s, st, msg) {
  if (s.phase === 'saving' || s.phase === 'returning') {
    finalizeSuccess(s);
  } else if ((s.phase === 'editing' || s.phase === 'translating') && s.target) {
    skipItem(s, s.target, `O link não abriu o editor de tradução clássico (${msg.url}). Verifique se o WPML está configurado para o editor clássico.`);
    s.target = null;
  }
  s.phase = 'returning';
  nav(s, st, s.currentListUrl, st.actionDelayMs);
}

async function onHello(msg, tabId) {
  return mutate((s, st) => {
    if (s.status !== 'running' || s.tabId !== tabId) {
      const reason = s.tabId !== tabId && ['running', 'waiting_retry'].includes(s.status) ? 'other-tab' : s.status;
      return { cmd: 'none', reason };
    }
    switch (msg.pageType) {
      case 'login':
        s.status = 'paused';
        s.deadline = null;
        s.message = 'Sessão do WordPress expirada. Faça login nesta aba e clique em "Retomar".';
        log(s, 'error', s.message);
        return { cmd: 'none' };
      case 'error':
        failure(s, st, `Página de erro do servidor: "${msg.title || ''}" (${msg.url})`);
        return { cmd: 'none' };
      case 'listing':
        onListing(s, st, msg);
        return { cmd: 'none' };
      case 'editor':
        return onEditor(s, st);
      default:
        onOtherAdmin(s, st, msg);
        return { cmd: 'none' };
    }
  });
}

async function onEditorProgress(msg, tabId) {
  return mutate((s, st) => {
    if (s.status !== 'running' || s.tabId !== tabId) return;
    if (msg.key && s.target?.key !== msg.key) return;
    if (msg.stage === 'saving') {
      s.phase = 'saving';
      s.deadline = Date.now() + (st.saveTimeoutSec + 30) * 1000;
    }
  });
}

async function onEditorResult(msg, tabId) {
  return mutate((s, st) => {
    if (s.status !== 'running' || s.tabId !== tabId) return;
    if (msg.key && s.target?.key !== msg.key) return; // mensagem atrasada de um item anterior
    if (msg.ok && msg.review) {
      s.status = 'paused';
      s.phase = 'saving'; // ao retomar e voltar à listagem, conta como concluído
      s.deadline = null;
      s.message = 'Tradução preenchida (salvamento automático desativado). Revise, salve no editor e clique em "Retomar".';
      log(s, 'info', s.message);
      return;
    }
    if (msg.ok) {
      finalizeSuccess(s);
      s.phase = 'returning';
      nav(s, st, s.currentListUrl, st.actionDelayMs);
      return;
    }
    const t = s.target;
    s.stats.failed++;
    if (t) s.itemErrors[t.key] = msg.error;
    s.target = null;
    s.phase = 'listing';
    if (msg.pauseJob) {
      // Problema de configuração da LLM: repetir não resolve. Pausa sem gastar a tentativa do item.
      if (t && s.attempts[t.key]) s.attempts[t.key]--;
      s.status = 'paused';
      s.deadline = null;
      s.lastError = msg.error;
      s.message = `Pausado: ${msg.error}`;
      chrome.alarms.clear('retry');
      log(s, 'error', `Erro em "${t?.title}" → ${t?.lang} [${msg.stage}]: ${msg.error}`);
      return;
    }
    if (msg.retryable) {
      // Problema de infraestrutura: não "queima" a tentativa do item.
      if (t && s.attempts[t.key]) s.attempts[t.key]--;
      failure(s, st, `Erro em "${t?.title}" → ${t?.lang} [${msg.stage}]: ${msg.error}`);
    } else {
      log(s, 'error', `Erro em "${t?.title}" → ${t?.lang} [${msg.stage}]: ${msg.error}`);
      nav(s, st, s.currentListUrl, st.actionDelayMs);
    }
  });
}

function extendDeadline(tabId, ms, progress) {
  return mutate((s) => {
    if (s.status !== 'running' || s.tabId !== tabId) return;
    s.deadline = Math.max(s.deadline || 0, Date.now() + ms);
    if (progress) s.llmProgress = progress;
  });
}

// ---------------------------------------------------------------- comandos do popup

async function start(msg) {
  const urls = (msg.urls || []).map((u) => String(u).trim()).filter(Boolean);
  if (!urls.length) throw new Error('Informe ao menos uma URL de listagem.');
  for (const u of urls) new URL(u); // valida
  return mutate(async (s, st) => {
    const keepLog = s.log;
    Object.assign(s, freshState());
    s.log = keepLog;
    s.status = 'running';
    s.phase = 'listing';
    s.queue = urls;
    s.currentListUrl = urls[0];
    s.siteOrigin = new URL(urls[0]).origin;
    s.stats.startedAt = Date.now();
    s.tabId = msg.tabId ?? null;
    await ensureTab(s, urls[0]);
    log(s, 'info', `Iniciado com ${urls.length} listagem(ns).`);
    nav(s, st, urls[0], 0);
    ensureWatchdog();
  });
}

async function resume() {
  return mutate(async (s, st) => {
    if (!s.currentListUrl) throw new Error('Não há processo salvo para retomar.');
    s.status = 'running';
    s.retry = { count: 0, nextAt: null };
    if (s.phase !== 'saving') {
      s.target = null;
      s.phase = 'listing';
    }
    s.message = '';
    chrome.alarms.clear('retry');
    await ensureTab(s, s.currentListUrl);
    log(s, 'info', `Retomado a partir de ${s.currentListUrl}`);
    nav(s, st, s.currentListUrl, 0);
    ensureWatchdog();
  });
}

async function pause(reason) {
  return mutate((s) => {
    if (!['running', 'waiting_retry'].includes(s.status)) return;
    s.status = 'paused';
    s.deadline = null;
    s.message = reason || 'Pausado pelo usuário.';
    chrome.alarms.clear('retry');
    log(s, 'info', s.message);
  });
}

async function stop() {
  return mutate((s) => {
    s.status = 'idle';
    s.phase = 'idle';
    s.deadline = null;
    s.target = null;
    s.message = 'Processo encerrado.';
    chrome.alarms.clear('retry');
    log(s, 'info', s.message);
  });
}

// ---------------------------------------------------------------- mensagens

async function handle(msg, sender) {
  const tabId = sender.tab?.id;
  switch (msg?.type) {
    case 'hello':
      return onHello(msg, tabId);
    case 'heartbeat': {
      const st = await getSettings();
      const ms = (msg.stage === 'llm' ? st.llmTimeoutSec + 60 : st.pageTimeoutSec) * 1000;
      await extendDeadline(tabId, ms);
      return { ok: true };
    }
    case 'editorProgress':
      await onEditorProgress(msg, tabId);
      return { ok: true };
    case 'editorResult':
      await onEditorResult(msg, tabId);
      return { ok: true };
    case 'tmLookup': {
      // Resolve sem LLM o que já está na memória ou não precisa de tradução.
      const st = await getSettings();
      const texts = msg.texts || [];
      const hits = st.useTranslationMemory ? await tm.lookup(texts, msg.sourceLang, msg.targetLang) : {};
      texts.forEach((t, i) => {
        if (!(i in hits) && st.skipNonTranslatable && !needsTranslation(t)) hits[i] = t;
      });
      return { hits };
    }
    case 'llm': {
      const st = await getSettings();
      const texts = msg.texts || [];
      const opts = {
        settings: st,
        sourceLang: msg.sourceLang,
        targetLang: msg.targetLang,
        sourceName: langName(msg.sourceLang, st, msg.sourceName),
        targetName: langName(msg.targetLang, st, msg.targetName),
        onProgress: (p) => (msg.auto ? extendDeadline(tabId, (st.llmTimeoutSec + 60) * 1000, msg.progress || p) : null)
      };
      try {
        const out = texts.slice();
        const hits = st.useTranslationMemory ? await tm.lookup(texts, msg.sourceLang, msg.targetLang) : {};
        const missIdx = texts.map((_, i) => i).filter((i) => !(i in hits));
        for (const [i, t] of Object.entries(hits)) out[i] = t;
        if (missIdx.length) {
          const misses = missIdx.map((i) => texts[i]);
          const r = await translateTexts(misses, opts);
          missIdx.forEach((i, k) => (out[i] = r.translations[k]));
          if (st.useTranslationMemory) await tm.store(misses, r.translations, msg.sourceLang, msg.targetLang);
        }
        if (msg.auto) {
          const s = await load();
          if (s.status !== 'running' || s.tabId !== tabId) return { aborted: true };
        }
        return { translations: out, fromMemory: texts.length - missIdx.length };
      } catch (e) {
        return { error: e.message || String(e), retryable: !!e.retryable, pauseJob: !!e.pauseJob };
      }
    }
    case 'tmStats':
      return tm.stats();
    case 'tmClear':
      await tm.clear();
      return { ok: true };
    case 'getState':
      return load();
    case 'start':
      await start(msg);
      return { ok: true };
    case 'pause':
      await pause();
      return { ok: true };
    case 'resume':
      await resume();
      return { ok: true };
    case 'retryNow':
      await doRetry(true);
      return { ok: true };
    case 'stop':
      await stop();
      return { ok: true };
    case 'clearSkipped':
      await mutate((s) => {
        s.skipped = {};
        s.attempts = {};
        s.itemErrors = {};
        log(s, 'info', 'Lista de ignorados/tentativas limpa.');
      });
      return { ok: true };
    case 'clearLog':
      await mutate((s) => {
        s.log = [];
      });
      return { ok: true };
    case 'testLLM': {
      try {
        return { ok: true, ...(await testConnection(mergeSettings(msg.settings))) };
      } catch (e) {
        return { ok: false, error: e.message || String(e) };
      }
    }
    default:
      return { error: 'mensagem desconhecida' };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handle(msg, sender).then(sendResponse, (e) => sendResponse({ error: e?.message || String(e) }));
  return true;
});

// ---------------------------------------------------------------- vigilância

function ensureWatchdog() {
  chrome.alarms.get('watchdog', (a) => {
    if (!a) chrome.alarms.create('watchdog', { periodInMinutes: 0.5 });
  });
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === 'retry') return doRetry();
  if (alarm.name !== 'watchdog') return;
  const s = await load();
  if (s.status === 'waiting_retry' && Date.now() >= (s.retry.nextAt || 0)) return doRetry();
  if (s.status === 'running' && s.deadline && Date.now() > s.deadline) {
    await mutate((s2, st) => {
      if (s2.status !== 'running' || !s2.deadline || Date.now() <= s2.deadline) return;
      if (s2.target && s2.phase === 'translating') s2.itemErrors[s2.target.key] = 'Tempo esgotado no editor';
      failure(s2, st, `Tempo esgotado aguardando a página (fase: ${s2.phase})`);
    });
  }
});

// Erros de rede na aba do processo (site fora do ar, DNS, conexão recusada...).
chrome.webNavigation.onErrorOccurred.addListener(async (d) => {
  if (d.frameId !== 0 || d.error === 'net::ERR_ABORTED') return;
  const s = await load();
  if (s.status !== 'running' || s.tabId !== d.tabId) return;
  await mutate((s2, st) => {
    if (s2.status !== 'running' || s2.tabId !== d.tabId) return;
    failure(s2, st, `Erro de rede ao carregar ${d.url}: ${d.error}`);
  });
});

// Redirecionamento para fora do site (ex.: Advanced Translation Editor hospedado no WPML).
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (!info.url || /^(chrome|about|chrome-error|data):/.test(info.url)) return;
  const s = await load();
  if (s.status !== 'running' || s.tabId !== tabId || !s.siteOrigin) return;
  let origin;
  try {
    origin = new URL(info.url).origin;
  } catch {
    return;
  }
  if (origin === s.siteOrigin) return;
  await mutate((s2, st) => {
    if (s2.status !== 'running' || s2.tabId !== tabId) return;
    if ((s2.phase === 'editing' || s2.phase === 'translating') && s2.target) {
      skipItem(s2, s2.target, `Redirecionou para fora do site (${origin}); provavelmente o editor avançado (ATE).`);
      s2.target = null;
      s2.phase = 'returning';
      nav(s2, st, s2.currentListUrl, st.actionDelayMs);
    } else if (s2.phase !== 'returning') {
      failure(s2, st, `A aba saiu do site para ${origin}`);
    }
  });
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const s = await load();
  if (s.tabId === tabId && ['running', 'waiting_retry'].includes(s.status)) {
    await pause('A aba do processo foi fechada. Clique em "Retomar" para continuar em uma nova aba.');
  }
});

chrome.runtime.onStartup.addListener(async () => {
  ensureWatchdog();
  await mutate((s) => {
    if (['running', 'waiting_retry'].includes(s.status)) {
      s.status = 'paused';
      s.deadline = null;
      s.tabId = null;
      s.message = 'O navegador foi reiniciado. Clique em "Retomar" para continuar de onde parou.';
      log(s, 'info', s.message);
    }
  });
});

chrome.runtime.onInstalled.addListener(ensureWatchdog);
ensureWatchdog();
