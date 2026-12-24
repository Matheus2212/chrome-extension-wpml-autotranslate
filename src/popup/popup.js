import { getSettings, t, applyI18n } from '../shared.js';

const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);

let activeTab = null;
let queueTouched = false;

const isListingUrl = (u) => /\/wp-admin\/edit\.php/.test(u || '');

function fmtTime(t) {
  return new Date(t).toLocaleTimeString(document.documentElement.lang || undefined);
}

function render(s) {
  const badge = $('status');
  badge.textContent = t(`status_${s.status}`);
  badge.className = `badge ${s.status}`;

  let msg = s.message || '';
  if (s.status === 'waiting_retry' && s.retry?.nextAt) {
    const secs = Math.max(0, Math.round((s.retry.nextAt - Date.now()) / 1000));
    msg = t('bg_retryIn', { s: secs }); // contagem regressiva ao vivo
  }
  $('message').textContent = msg;

  $('list').textContent = s.currentListUrl ? `${s.currentListUrl}  [${s.queueIndex + 1}/${s.queue.length}]` : '—';
  $('page').textContent = s.pageInfo ? t('pp_pageOf', { page: s.pageInfo.page || '?', total: s.pageInfo.total || '?', type: s.pageInfo.postType }) : '—';
  $('target').textContent = s.target
    ? t('pp_targetLine', { title: s.target.title, lang: s.target.lang, phase: t(`phase_${s.phase}`), n: s.target.attempt })
    : s.phase && s.phase !== 'idle' ? t(`phase_${s.phase}`) : '—';
  const p = s.llmProgress;
  $('llm').textContent = p && s.target ? t('pp_llmLine', p) : '—';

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
  await getSettings(); // aplica o idioma da interface
  applyI18n();
  [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });

  $('openOptions').onclick = (e) => {
    e.preventDefault();
    chrome.runtime.openOptionsPage();
  };
  $('openHelp').onclick = (e) => {
    e.preventDefault();
    chrome.tabs.create({ url: chrome.runtime.getURL('src/help/help.html') });
  };
  $('queue').addEventListener('input', () => (queueTouched = true));
  $('btnPause').onclick = () => act({ type: 'pause' });
  $('btnResume').onclick = () => act({ type: 'resume' });
  $('btnRetryNow').onclick = () => act({ type: 'retryNow' });
  $('btnStop').onclick = () => confirm(t('pp_confirmStop')) && act({ type: 'stop' });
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
    if (!urls.length) return alert(t('pp_needUrl'));
    const bad = urls.filter((u) => !isListingUrl(u));
    if (bad.length && !confirm(t('pp_notListing', { urls: bad.join('\n') }))) return;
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
        if (!target.lang) return alert(t('pp_needTarget'));
        $('manualResult').textContent = t('pp_translatingNow');
        $('btnManual').disabled = true;
        const r = await chrome.tabs.sendMessage(activeTab.id, { type: 'manualTranslate', target, settings: await getSettings() });
        $('btnManual').disabled = false;
        $('manualResult').textContent = r?.ok
          ? t('pp_manualDone', { n: r.translated, total: r.fields })
          : t('pp_manualError', { stage: r?.stage || '?', error: r?.error || t('pp_noResponse') });
      };
    }
  } catch {
    /* aba sem content script */
  }

  refresh();
  setInterval(refresh, 1000);
}

init();
