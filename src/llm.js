// Cliente da LLM: monta lotes, chama o endpoint, valida e devolve um array
// com o MESMO tamanho e a MESMA ordem do array de entrada.
import { fillTemplate } from './shared.js';

export class LLMError extends Error {
  constructor(message, { retryable = false, fatal = false, pauseJob = false } = {}) {
    super(message);
    this.retryable = retryable; // falha de infraestrutura (rede, 5xx, timeout): não conta tentativa do item
    this.fatal = fatal; // não adianta repetir nem dividir o lote (ex.: 401)
    this.pauseJob = pauseJob; // problema de configuração da LLM: pausar o processo inteiro
  }
}

// Se o servidor rejeitar o modo JSON, desliga até o service worker reiniciar.
let jsonModeUnsupported = false;
let noThinkUnsupported = false;
let extraBodyUnsupported = false;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Textos que não precisam ir para a LLM (URL, e-mail, números, cores, shortcodes isolados...).
export function needsTranslation(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  if (!/\p{L}/u.test(t)) return false; // sem nenhuma letra
  if (/[<\[]/.test(t)) {
    // HTML/shortcodes: só vale se sobrar texto visível ou atributos de texto (alt, title…).
    const attrs = [...t.matchAll(/\b(?:alt|title|aria-label|placeholder)\s*=\s*("[^"]*"|'[^']*')/gi)].map((m) => m[1]).join(' ');
    const visible = t
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]*>/g, ' ')
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/&[a-z0-9#]+;/gi, ' ');
    if (!/\p{L}/u.test(visible + ' ' + attrs)) return false;
  }
  if (/^(https?:\/\/|www\.)\S+$/i.test(t)) return false;
  if (/^[\w.+-]+@[\w-]+\.[\w.-]+$/.test(t)) return false;
  if (/^#[0-9a-f]{3,8}$/i.test(t)) return false;
  if (/^\[[^\]]+\]$/.test(t)) return false; // shortcode isolado
  if (/^[\w-]+\.(jpe?g|png|gif|webp|svg|pdf|mp4|webm)$/i.test(t)) return false;
  return true;
}

// Divide um texto grande em pedaços cuja concatenação é exatamente o texto original.
// Corta de preferência após quebras de linha, fechamento de blocos HTML ou comentários
// do Gutenberg, nunca dentro de uma tag.
export function splitText(text, maxLen) {
  if (text.length <= maxLen) return [text];
  const cuts = []; // [posição, prioridade]
  let inTag = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '<') inTag = true;
    else if (c === '>') {
      inTag = false;
      const before = text.slice(Math.max(0, i - 12), i + 1);
      if (/(<\/(p|h[1-6]|li|ul|ol|div|figure|table|blockquote|section|tr)>|-->)$/i.test(before)) cuts.push([i + 1, 2]);
    } else if (!inTag && c === '\n') cuts.push([i + 1, 3]);
    else if (!inTag && (c === '.' || c === '!' || c === '?') && text[i + 1] === ' ') cuts.push([i + 2, 1]);
  }
  const pieces = [];
  let start = 0;
  while (text.length - start > maxLen) {
    const inRange = cuts.filter(([p]) => p > start && p <= start + maxLen && p < text.length);
    let cut;
    if (inRange.length) {
      const best = Math.max(...inRange.map(([, pr]) => pr));
      cut = Math.max(...inRange.filter(([, pr]) => pr === best).map(([p]) => p));
    } else {
      const after = cuts.find(([p]) => p > start + maxLen && p < text.length);
      if (!after) break;
      cut = after[0];
    }
    pieces.push(text.slice(start, cut));
    start = cut;
  }
  pieces.push(text.slice(start));
  return pieces;
}

function makeBatches(indexes, texts, st) {
  const maxChars = Math.max(200, Number(st.batchMaxChars) || 4000);
  const maxItems = Math.max(1, Number(st.batchMaxItems) || 40);
  const batches = [];
  let cur = [];
  let chars = 0;
  for (const i of indexes) {
    const len = texts[i].length;
    if (cur.length && (chars + len > maxChars || cur.length >= maxItems)) {
      batches.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push(i);
    chars += len;
  }
  if (cur.length) batches.push(cur);
  return batches;
}

// Reaplica espaços/quebras do início e fim do original (LLMs costumam "aparar").
function keepOuterWhitespace(original, translated) {
  const lead = original.match(/^\s*/)[0];
  const trail = original.match(/\s*$/)[0];
  return lead + String(translated ?? '').trim() + trail;
}

/**
 * @param {string[]} texts
 * @param {{settings, sourceLang, targetLang, sourceName, targetName, onProgress?}} opts
 */
export async function translateTexts(texts, opts) {
  const st = opts.settings;
  const out = texts.slice();
  const maxChars = Math.max(200, Number(st.batchMaxChars) || 4000);

  // Unidades de tradução: textos inteiros ou pedaços de textos grandes (ex.: página Gutenberg).
  const units = []; // { i, k, text }
  const parts = new Map(); // i -> pedaços (traduzidos ou originais)
  texts.forEach((t, i) => {
    if (typeof t !== 'string' || !t.trim()) return;
    if (st.skipNonTranslatable && !needsTranslation(t)) return;
    const pieces = splitText(t, maxChars);
    parts.set(i, pieces.slice());
    pieces.forEach((piece, k) => {
      if (!piece.trim() || (st.skipNonTranslatable && !needsTranslation(piece))) return;
      units.push({ i, k, text: piece });
    });
  });

  const unitTexts = units.map((u) => u.text);
  const batches = makeBatches(unitTexts.map((_, j) => j), unitTexts, st);
  let done = 0;
  for (let b = 0; b < batches.length; b++) {
    const batch = batches[b];
    opts.onProgress?.({ done, total: units.length, batch: b + 1, batches: batches.length });
    const res = await translateBatch(batch.map((j) => unitTexts[j]), opts);
    batch.forEach((j, x) => {
      const u = units[j];
      parts.get(u.i)[u.k] = keepOuterWhitespace(u.text, res[x]);
    });
    done += batch.length;
  }
  for (const [i, pieces] of parts) out[i] = pieces.join('');
  opts.onProgress?.({ done, total: units.length, batch: batches.length, batches: batches.length });
  return { translations: out, translatedCount: parts.size, batches: batches.length };
}

async function translateBatch(arr, opts) {
  const st = opts.settings;
  const retries = Math.max(0, Number(st.llmRetries) || 0);
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await requestOnce(arr, opts);
      if (Array.isArray(res) && res.length === arr.length) {
        const out = res.map((x) => (typeof x === 'string' ? x : x == null ? '' : String(x)));
        const bad = misaligned(arr, out);
        if (bad === null) return out;
        lastErr = new LLMError(`Resposta da LLM fora de ordem ou incompleta (item ${bad + 1}).`);
        continue;
      }
      lastErr = new LLMError(`A LLM retornou ${Array.isArray(res) ? res.length : 0} itens; esperado ${arr.length}.`);
    } catch (e) {
      lastErr = e instanceof LLMError ? e : new LLMError(String(e?.message || e), { retryable: true });
      if (lastErr.fatal) throw lastErr;
      if (lastErr.retryable && attempt < retries) await sleep(3000 * (attempt + 1));
    }
  }
  // Item único grande que volta quebrado (cortado ou com aspas sem escape): divide o texto.
  if (arr.length === 1 && !lastErr.retryable && arr[0].length > 300) {
    const pieces = splitText(arr[0], Math.ceil(arr[0].length / 2));
    if (pieces.length > 1) {
      const translated = [];
      for (const piece of pieces) {
        if (!piece.trim() || !needsTranslation(piece)) translated.push(piece);
        else translated.push(keepOuterWhitespace(piece, (await translateBatch([piece], opts))[0]));
      }
      return [translated.join('')];
    }
  }
  // Lote com problema de formato: divide ao meio e tenta de novo (até itens isolados).
  if (arr.length > 1 && !lastErr.retryable) {
    const mid = Math.ceil(arr.length / 2);
    const a = await translateBatch(arr.slice(0, mid), opts);
    const b = await translateBatch(arr.slice(mid), opts);
    return [...a, ...b];
  }
  throw lastErr;
}

// Confere se cada tradução corresponde ao seu original. A contagem bater não basta:
// o modelo às vezes pula um item e duplica outro, deslocando o resto do lote.
// Devolve o índice do primeiro item suspeito, ou null.
function urlsOf(s) {
  const norm = (u) => u.replace(/&amp;/g, '&').replace(/\/+$/, '');
  const attrs = [...s.matchAll(/\b(?:href|src)\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]);
  const bare = [...s.replace(/<[^>]*>/g, ' ').matchAll(/https?:\/\/[^\s"'<>)]+/g)].map((m) => m[0]);
  return [...new Set([...attrs, ...bare].map(norm))];
}

function misaligned(arr, out) {
  for (let i = 0; i < arr.length; i++) {
    const o = arr[i];
    const t = out[i];
    if (needsTranslation(o) && !t.trim()) return i;
    if (arr.length === 1) continue;
    const tNorm = t.replace(/&amp;/g, '&');
    if (urlsOf(o).some((u) => !tNorm.includes(u))) return i;
    const lo = o.trim().length;
    const lt = t.trim().length;
    if (lo >= 40 && lt >= 1 && (lt / lo > 3.5 || lt / lo < 0.3)) return i;
  }
  return null;
}

function buildRequest(arr, opts) {
  const st = opts.settings;
  const vars = {
    source: opts.sourceName,
    target: opts.targetName,
    source_code: opts.sourceLang || '',
    target_code: opts.targetLang || '',
    count: arr.length,
    json: JSON.stringify(arr)
  };
  const system = fillTemplate(st.systemPrompt, vars);
  const user = fillTemplate(st.userPrompt, vars);
  const temperature = Number(st.temperature);
  const maxTokens = Number(st.maxTokens) || 0;

  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: user }
  ];

  if (st.llmMode === 'ollama') {
    const body = { messages, stream: false, options: { temperature } };
    if (st.llmModel) body.model = st.llmModel;
    if (maxTokens) body.options.num_predict = maxTokens;
    if (st.jsonMode) body.format = 'json';
    if (st.disableReasoning && !noThinkUnsupported) body.think = false;
    return withExtra(body, st);
  }
  if (st.llmMode === 'custom') {
    return {
      source_lang: opts.sourceLang,
      target_lang: opts.targetLang,
      source_lang_name: opts.sourceName,
      target_lang_name: opts.targetName,
      texts: arr,
      system_prompt: system,
      model: st.llmModel || undefined
    };
  }
  // openai-compatible (LM Studio, llama.cpp server, vLLM, Ollama /v1, OpenRouter...)
  const body = { messages, temperature, stream: false };
  if (st.llmModel) body.model = st.llmModel;
  if (maxTokens) body.max_tokens = maxTokens;
  if (st.jsonMode && !jsonModeUnsupported) {
    // json_schema é aceito por OpenAI, LM Studio, llama.cpp e vLLM (LM Studio rejeita json_object).
    body.response_format = {
      type: 'json_schema',
      json_schema: {
        name: 'translations',
        strict: true,
        schema: {
          type: 'object',
          properties: { translations: { type: 'array', items: { type: 'string' } } },
          required: ['translations'],
          additionalProperties: false
        }
      }
    };
  }
  if (st.disableReasoning && !noThinkUnsupported) {
    // Desliga o "pensamento" em servidores que aceitam (llama.cpp, vLLM, SGLang…).
    body.chat_template_kwargs = { enable_thinking: false };
  }
  return withExtra(body, st);
}

// Parâmetros extras definidos pelo usuário (JSON), mesclados no corpo da requisição.
function withExtra(body, st) {
  if (extraBodyUnsupported || !String(st.extraBody || '').trim()) return body;
  try {
    const extra = JSON.parse(st.extraBody);
    if (extra && typeof extra === 'object' && !Array.isArray(extra)) return { ...body, ...extra };
  } catch {
    throw new LLMError('"Parâmetros extras" nas configurações não é um JSON válido.', { retryable: true, fatal: true, pauseJob: true });
  }
  return body;
}

async function requestOnce(arr, opts) {
  const st = opts.settings;
  if (!st.llmUrl) throw new LLMError('URL da LLM não configurada (abra as configurações da extensão).', { fatal: true, retryable: true, pauseJob: true });

  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (st.llmToken) headers[st.authHeader || 'Authorization'] = (st.authPrefix ?? '') + st.llmToken;

  const ctrl = new AbortController();
  const timeoutMs = Math.max(10, Number(st.llmTimeoutSec) || 240) * 1000;
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let status = 0;
  let text = '';
  try {
    const resp = await fetch(st.llmUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(buildRequest(arr, opts)),
      signal: ctrl.signal
    });
    status = resp.status;
    text = await resp.text();
    if (!resp.ok && status === 400 && st.jsonMode && !jsonModeUnsupported && /response_format|json_schema|json_object|format/i.test(text)) {
      // Servidor não aceita o modo JSON: repete sem ele (o parsing tolerante dá conta da resposta).
      jsonModeUnsupported = true;
      console.warn('[wpml-autotranslate] servidor rejeitou o modo JSON; repetindo sem ele:', text.slice(0, 200));
      clearTimeout(timer);
      return requestOnce(arr, opts);
    }
    if (!resp.ok && status === 400 && st.disableReasoning && !noThinkUnsupported && /chat_template_kwargs|enable_thinking|think/i.test(text)) {
      noThinkUnsupported = true;
      console.warn('[wpml-autotranslate] servidor rejeitou o parâmetro para desligar o raciocínio; repetindo sem ele:', text.slice(0, 200));
      clearTimeout(timer);
      return requestOnce(arr, opts);
    }
    if (!resp.ok) {
      const detail = `LLM respondeu HTTP ${status}: ${text.slice(0, 300)}`;
      // Erro do texto enviado (contexto estourado): dividir o lote resolve.
      const tooLong = /context|token|too long|length|n_ctx|exceed/i.test(text);
      if (status >= 500 || status === 429 || status === 408) throw new LLMError(detail, { retryable: true });
      if (status === 400 && tooLong) throw new LLMError(detail);
      // Configuração (token, URL, modelo não carregado…): não é culpa do post. Repetir ou dividir
      // só gastaria as tentativas de todos os posts da fila; pausa o processo.
      const hint = status === 401 || status === 403
        ? 'Verifique o token nas configurações.'
        : status === 404
          ? 'Verifique a URL da LLM e o nome do modelo.'
          : 'Verifique se o modelo está carregado e as configurações da LLM.';
      throw new LLMError(`${detail} — ${hint} Depois clique em "Retomar".`, { retryable: true, fatal: true, pauseJob: true });
    }
  } catch (e) {
    if (e instanceof LLMError) throw e;
    if (e?.name === 'AbortError') {
      // Repetir a mesma chamada lenta só multiplica a espera (3 × timeout): pausa logo.
      // Causa comum: modelo de raciocínio gerando milhares de tokens antes de responder.
      throw new LLMError(
        `A LLM não respondeu em ${timeoutMs / 1000}s. Se o modelo "pensa" antes de responder (ex.: Gemma 4, Qwen3), ` +
          'desative o raciocínio nas configurações do modelo (no LM Studio); senão, aumente o "Timeout por chamada" ' +
          'ou diminua o tamanho do lote nas configurações da extensão. Depois clique em "Retomar".',
        { retryable: true, fatal: true, pauseJob: true }
      );
    }
    throw new LLMError(`Falha de conexão com a LLM (${st.llmUrl}): ${e?.message || e}`, { retryable: true });
  } finally {
    clearTimeout(timer);
  }

  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* resposta não-JSON: tratada abaixo */
  }
  const salvaged = checkReasoningExhaustion(json, arr, st);
  if (salvaged) return salvaged;
  const content = json !== null ? extractContent(json) : text;
  const finish = json?.choices?.[0]?.finish_reason || json?.done_reason || '';
  try {
    return parseTranslations(content, arr.length);
  } catch (e) {
    if (finish === 'length') {
      throw new LLMError('A resposta da LLM foi cortada pelo limite de tokens (o texto é grande demais para uma resposta). ' +
        'Diminua "Lote: máx. caracteres" ou aumente o contexto/"Máx. tokens" do modelo.');
    }
    throw e;
  }
}

// Modelo de "raciocínio" que gastou todos os tokens pensando e não respondeu nada.
// Repetir ou dividir o lote não resolve: pausa o processo com uma explicação.
function checkReasoningExhaustion(json, arr, st) {
  if (!json || typeof json !== 'object') return null;
  const choice = json.choices?.[0];
  const msg = choice?.message || json.message || {};
  const content = msg.content ?? choice?.text ?? json.response ?? '';
  const reasoning = msg.reasoning_content || msg.reasoning || msg.thinking || '';
  const finish = choice?.finish_reason || json.done_reason || '';
  if (String(content).trim()) return null;
  const usage = json.usage || {};
  const rTokens = usage.completion_tokens_details?.reasoning_tokens;
  if (reasoning || finish === 'length') {
    // Plano B: muitos modelos listam as traduções no raciocínio ("1. "orig" -> "trad"").
    if (reasoning && st.salvageFromReasoning !== false) {
      const got = extractFromReasoning(String(reasoning), arr);
      if (got) {
        console.warn('[wpml-autotranslate] traduções recuperadas do raciocínio do modelo (desligue o raciocínio para ficar mais rápido).');
        return got;
      }
    }
    const detail = finish === 'length'
      ? `bateu no limite de tokens${usage.total_tokens ? ` (${usage.total_tokens} no total${rTokens ? `, ${rTokens} só raciocinando` : ''})` : ''}`
      : 'respondeu só com o raciocínio';
    throw new LLMError(
      `A LLM ${detail} e não devolveu a tradução. Desative o raciocínio/"thinking" do modelo ` +
        '(no LM Studio, nas configurações do modelo) ou use um modelo sem raciocínio; aumente também o tamanho do contexto. ' +
        'Depois clique em "Retomar".',
      { retryable: true, fatal: true, pauseJob: true }
    );
  }
}

// Lê linhas no formato `N. "original" -> "tradução"` do texto de raciocínio.
// Só aceita se TODOS os itens aparecerem e cada original citado for idêntico ao enviado.
export function extractFromReasoning(text, arr) {
  const LIT = /"(?:[^"\\\n]|\\.)*"/g;
  const parse = (lit) => {
    try {
      return JSON.parse(lit);
    } catch {
      return undefined;
    }
  };
  const norm = (x) => String(x).replace(/\s+/g, ' ').trim();
  const found = new Array(arr.length);
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*(\d+)\.\s+(.*)$/);
    if (!m) continue;
    const i = Number(m[1]) - 1;
    if (i < 0 || i >= arr.length || found[i] !== undefined) continue;
    const rest = m[2];
    const arrow = rest.indexOf('->');
    if (arrow < 0) continue;
    const left = parse((rest.slice(0, arrow).match(LIT) || [])[0]);
    if (left === undefined || norm(left) !== norm(arr[i])) continue;
    // Usa o último `-> "..."` da linha (o modelo às vezes corrige: `-> "a" (ou "b") -> "b"`).
    const rights = [...rest.slice(arrow).matchAll(/->\s*("(?:[^"\\\n]|\\.)*")/g)];
    const right = rights.length ? parse(rights[rights.length - 1][1]) : undefined;
    if (typeof right !== 'string') continue;
    found[i] = right;
  }
  for (let i = 0; i < arr.length; i++) if (found[i] === undefined) return null;
  return found;
}

function extractContent(json) {
  if (Array.isArray(json)) return json;
  const c =
    json?.choices?.[0]?.message?.content ??
    json?.choices?.[0]?.text ??
    json?.message?.content ??
    json?.response ??
    json?.output_text;
  return c !== undefined ? c : json;
}

function pickArray(v, n, depth = 0) {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string' && n === 1) return [v];
  if (!v || typeof v !== 'object' || depth > 2) throw new Error('sem array');
  for (const k of ['translations', 'translation', 'texts', 'data', 'result', 'results', 'output', 'items']) {
    if (k in v) {
      try {
        return pickArray(v[k], n, depth + 1);
      } catch {
        /* tenta a próxima chave */
      }
    }
  }
  const arrays = Object.values(v).filter(Array.isArray);
  if (arrays.length === 1) return arrays[0];
  const keys = Object.keys(v);
  if (keys.length && keys.every((k) => /^\d+$/.test(k))) {
    return keys.sort((a, b) => a - b).map((k) => v[k]);
  }
  throw new Error('sem array');
}

// Lê `{"translations": ["...", "..."]}` mesmo quando há aspas sem escape dentro das strings.
// Só aceita se o número de itens bater.
export function repairUnescaped(s, n) {
  const a = s.indexOf('[');
  const b = s.lastIndexOf(']');
  if (a === -1 || b <= a) return null;
  const inner = s.slice(a + 1, b).trim();
  if (!inner.startsWith('"') || !inner.endsWith('"')) return null;
  const raw = n === 1 ? [inner.slice(1, -1)] : inner.slice(1, -1).split(/"\s*,\s*"/);
  if (raw.length !== n) return null;
  return raw.map((x) =>
    x.replace(/\\(["\\/bfnrt]|u[0-9a-fA-F]{4})/g, (m, c) => {
      if (c[0] === 'u') return String.fromCharCode(parseInt(c.slice(1), 16));
      return { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }[c];
    })
  );
}

export function parseTranslations(content, n) {
  if (content && typeof content === 'object') {
    try {
      return pickArray(content, n);
    } catch {
      throw new LLMError(`Resposta da LLM sem array de traduções: ${JSON.stringify(content).slice(0, 200)}`);
    }
  }
  let s = String(content ?? '');
  s = s.replace(/<think>[\s\S]*?<\/think>/gi, '').trim(); // modelos de "raciocínio"
  s = s.replace(/^```[a-z]*\s*/i, '').replace(/\s*```\s*$/, '').trim();

  const tryParse = (str) => {
    try {
      return pickArray(JSON.parse(str), n);
    } catch {
      return null;
    }
  };
  let r = tryParse(s);
  if (r) return r;
  for (const [o, c] of [['{', '}'], ['[', ']']]) {
    const a = s.indexOf(o);
    const b = s.lastIndexOf(c);
    if (a !== -1 && b > a) {
      r = tryParse(s.slice(a, b + 1));
      if (r) return r;
    }
  }
  // Strings com aspas sem escape (ex.: <img src="..."> copiado cru dentro do JSON).
  r = repairUnescaped(s, n);
  if (r) return r;
  // Para um único item, aceita texto puro se não parecer JSON quebrado.
  if (n === 1 && s && !/^[[{]/.test(s)) return [s];
  throw new LLMError(`Resposta da LLM não é um JSON válido: ${s.slice(0, 200)}`);
}

export async function testConnection(settings) {
  const sample = ['Olá, mundo!', '<p>Conheça o nosso <strong>novo produto</strong> para a pele.</p>', 'https://example.com'];
  const started = Date.now();
  const r = await translateTexts(sample, {
    settings,
    sourceLang: 'pt-br',
    targetLang: 'en',
    sourceName: settings.languageNames?.['pt-br'] || 'Portuguese',
    targetName: settings.languageNames?.en || 'English'
  });
  return { input: sample, output: r.translations, ms: Date.now() - started };
}
