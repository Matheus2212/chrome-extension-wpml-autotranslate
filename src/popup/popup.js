import { getSettings } from '../shared.js';

const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);
const STATUS_LABEL = {
  idle: 'parado',
  running: 'executando',
  paused: 'pausado',
  waiting_retry: 'aguardando',
  done: 'concluído'
};

let activeTab = null;
let queueTouched = false;

const isListingUrl = (u) => /\/wp-admin\/edit\.php/.test(u || '');

function fmtTime(t) {
  return new Date(t).toLocaleTimeString('pt-BR');
}

function render(s) {
  const badge = $('status');
  badge.textContent = STATUS_LABEL[s.status] || s.status;
  badge.className = `badge ${s.status}`;

  let msg = s.message || '';
  if (s.status === 'waiting_retry' && s.retry?.nextAt) {
    const secs = Math.max(0, Math.round((s.retry.nextAt - Date.now()) / 1000));
    msg = `${msg} (${secs}s)`;
  }
  $('message').textContent = msg;

  $('list').textContent = s.currentListUrl ? `${s.currentListUrl}  [${s.queueIndex + 1}/${s.queue.length}]` : '—';
  $('page').textContent = s.pageInfo ? `${s.pageInfo.page || '?'} de ${s.pageInfo.total || '?'} (${s.pageInfo.postType})` : '—';
  $('target').textContent = s.target ? `${s.target.title} → ${s.target.lang} (${s.phase}, tentativa ${s.target.attempt})` : s.phase || '—';
  const p = s.llmProgress;
  $('llm').textContent = p && s.target ? `lote ${p.batch}/${p.batches} — ${p.done}/${p.total} textos` : '—';

  $('sTranslated').textContent = s.stats.translated;
  $('sSkipped').textContent = s.stats.skipped;
  $('sFailed').textContent = s.stats.failed;
  $('sPages').textContent = s.stats.pages;

  const active = s.status === 'running' || s.status === 'waiting_retry';
  $('btnPause').disabled = !active;
  $('btnResume').disabled = active || !s.currentListUrl || s.status === 'idle' && !s.queue.length;
  $('btnRetryNow').disabled = s.status !== 'waiting_retry';
  $('btnStop').disabled = s.status === 'idle';

  if (!queueTouched && document.activeElement !== $('queue')) {
    if (s.queue.length && s.status !== 'idle') $('queue').value = s.queue.join('\n');
    else if (!$('queue').value && activeTab && isListingUrl(activeTab.url)) $('queue').value = activeTab.url;
  }

  const skipped = Object.entries(s.skipped || {});
  $('skippedCount').textContent = skipped.length;
  $('skippedList').innerHTML = '';
  for (const [key, v] of skipped.slice(-100).reverse()) {
    const li = document.createElement('li');
    li.textContent = `${v.title || key} → ${v.lang}: ${v.reason}`;
    $('skippedList').appendChild(li);
  }

  const logEl = $('log');
  logEl.innerHTML = '';
  for (const e of s.log.slice(-60).reverse()) {
    const li = document.createElement('li');
    li.className = e.level;
    const time = document.createElement('time');
    time.textContent = fmtTime(e.t);
    li.append(time, document.createTextNode(e.msg));
    logEl.appendChild(li);
  }
}

async function refresh() {
  try {
    render(await send({ type: 'getState' }));
  } catch (e) {
    $('message').textContent = String(e.message || e);
  }
}

async function act(msg) {
  const r = await send(msg);
  if (r?.error) alert(r.error);
  refresh();
}

async function init() {
  [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });

  $('openOptions').onclick = (e) => {
    e.preventDefault();
    chrome.runtime.openOptionsPage();
  };
  $('queue').addEventListener('input', () => (queueTouched = true));
  $('btnPause').onclick = () => act({ type: 'pause' });
  $('btnResume').onclick = () => act({ type: 'resume' });
  $('btnRetryNow').onclick = () => act({ type: 'retryNow' });
  $('btnStop').onclick = () => confirm('Encerrar o processo? (o progresso das traduções já salvas permanece no site)') && act({ type: 'stop' });
  $('btnClearSkipped').onclick = () => act({ type: 'clearSkipped' });
  $('btnClearLog').onclick = () => act({ type: 'clearLog' });

  $('btnAddCurrent').onclick = () => {
    if (!activeTab?.url) return;
    const lines = $('queue').value.split('\n').map((l) => l.trim()).filter(Boolean);
    if (!lines.includes(activeTab.url)) lines.push(activeTab.url);
    $('queue').value = lines.join('\n');
    queueTouched = true;
  };

  $('btnStart').onclick = async () => {
    const urls = $('queue').value.split('\n').map((l) => l.trim()).filter(Boolean);
    if (!urls.length) return alert('Informe ao menos uma URL de listagem do wp-admin.');
    const bad = urls.filter((u) => !isListingUrl(u));
    if (bad.length && !confirm(`Estas URLs não parecem listagens (edit.php):\n${bad.join('\n')}\n\nContinuar mesmo assim?`)) return;
    let tabId = null;
    try {
      if (activeTab?.url && new URL(activeTab.url).origin === new URL(urls[0]).origin) tabId = activeTab.id;
    } catch {
      /* ignore */
    }
    queueTouched = false;
    await act({ type: 'start', urls, tabId });
  };

  // Editor aberto na aba atual: permite traduzir manualmente (teste).
  try {
    const info = await chrome.tabs.sendMessage(activeTab.id, { type: 'pageInfo' });
    if (info?.pageType === 'editor') {
      const st = await getSettings();
      $('manualBox').hidden = false;
      $('mSource').value = info.langs.source || st.defaultSourceLang;
      $('mTarget').value = info.langs.target || '';
      $('btnManual').onclick = async () => {
        const target = { sourceLang: $('mSource').value.trim(), lang: $('mTarget').value.trim() };
        if (!target.lang) return alert('Informe o idioma de destino (ex.: en).');
        $('manualResult').textContent = 'Traduzindo…';
        $('btnManual').disabled = true;
        const r = await chrome.tabs.sendMessage(activeTab.id, { type: 'manualTranslate', target, settings: await getSettings() });
        $('btnManual').disabled = false;
        $('manualResult').textContent = r?.ok
          ? `Pronto: ${r.translated} de ${r.fields} campos traduzidos. Revise e salve no editor.`
          : `Erro (${r?.stage || '?'}): ${r?.error || 'sem resposta'}`;
      };
    }
  } catch {
    /* aba sem content script */
  }

  refresh();
  setInterval(refresh, 1000);
}

init();
