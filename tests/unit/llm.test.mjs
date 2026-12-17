// Testes do cliente da LLM contra um servidor HTTP local (sem navegador).
import http from 'node:http';
import assert from 'node:assert/strict';
import { translateTexts, LLMError, extractFromReasoning } from '../../src/llm.js';
import { mergeSettings } from '../../src/shared.js';

const PORT = Number(process.env.UNIT_LLM_PORT || 18190);
let handler = () => {};
let requests = [];
const server = http.createServer((req, res) => {
  let b = '';
  req.on('data', (c) => (b += c));
  req.on('end', () => {
    const body = JSON.parse(b);
    requests.push(body);
    handler(body, res);
  });
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

const json = (res, code, obj) => {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(typeof obj === 'string' ? obj : JSON.stringify(obj));
};
const echo = (body, res) => {
  const user = body.messages[1].content;
  const arr = JSON.parse(user.slice(user.indexOf('[')));
  json(res, 200, { choices: [{ message: { content: JSON.stringify({ translations: arr.map((t) => `EN:${t}`) }) }, finish_reason: 'stop' }] });
};
const opts = (over = {}) => ({
  settings: mergeSettings({ llmUrl: `http://127.0.0.1:${PORT}/v1/chat/completions`, ...over }),
  sourceLang: 'pt-br', targetLang: 'en', sourceName: 'Portuguese', targetName: 'English'
});

async function test(name, fn) {
  requests = [];
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    console.error(`FAIL ${name}\n     ${e.message}`);
    process.exitCode = 1;
  }
}

await test('raciocínio esgotou os tokens: pausa, sem dividir nem repetir o lote', async () => {
  handler = (body, res) => json(res, 200, {
    choices: [{ message: { role: 'assistant', content: '', reasoning_content: '* One small detail…' }, finish_reason: 'length' }],
    usage: { total_tokens: 8192, completion_tokens_details: { reasoning_tokens: 7031 } }
  });
  await assert.rejects(translateTexts(['Olá', 'Mundo', 'Pele'], opts()), (e) => {
    assert.ok(e instanceof LLMError);
    assert.equal(e.pauseJob, true);
    assert.match(e.message, /raciocínio/);
    assert.match(e.message, /7031/);
    return true;
  });
  assert.equal(requests.length, 1, `esperava 1 requisição, houve ${requests.length}`);
});

// Trechos fiéis às respostas reais do LM Studio (Gemma com raciocínio, content vazio, finish_reason=length).
const ORIG = [
  'Preenchimento',
  'finahfil acqua',
  'No entanto, com o <a href="https://alur.com.br/envelhecimento-cutaneo/">envelhecimento</a>, a pele muda.',
  'No dia a dia da estética, "skinbooster" virou nome de técnica.'
];
const REASONING_ES = [
  '*   Source language: Brazilian Portuguese.',
  '    *   Output format: JSON object `{"translations": ["...", "..."]}` with exactly 4 strings.',
  '',
  '    1.  "Preenchimento" -> "Relleno"',
  '    2.  "finahfil acqua" -> "finahfil acqua" (Brand name, keep as is)',
  '    3.  "No entanto, com o <a href=\\"https://alur.com.br/envelhecimento-cutaneo/\\">envelhecimento</a>, a pele muda." -> "Sin embargo, con el <a href=\\"https://alur.com.br/envelhecimento-cutaneo/\\">envejecimiento</a>, la piel cambia."',
  '    4.  "No dia a dia da estética, \\"skinbooster\\" virou nome de técnica." -> "En el día a día de la estética, \\"skinbooster\\" se ha convertido en el nombre de una técnica."',
  '',
  '    *Final check on count:*',
  '    1. Preenchimento',
  '    2. finahfil acqua',
  '    *Check "sulco".* "surco".',
  '    *Check "viço".* "brillo".',
  '    *Check "atrair e reter".* "atraer'
].join('\n');

await test('extrai traduções do raciocínio (formato real, com aspas escapadas, HTML e notas)', async () => {
  const got = extractFromReasoning(REASONING_ES, ORIG);
  assert.deepEqual(got, [
    'Relleno',
    'finahfil acqua',
    'Sin embargo, con el <a href="https://alur.com.br/envelhecimento-cutaneo/">envejecimiento</a>, la piel cambia.',
    'En el día a día de la estética, "skinbooster" se ha convertido en el nombre de una técnica.'
  ]);
});

await test('extrai usando a última correção da linha (`-> "a" (ou "b") -> "b"`)', async () => {
  const r = '1.  "Preenchimento" -> "Filling" (or "Filler", but "Preenchimento" usually refers to "Dermal filling".) -> "Dermal filling"';
  assert.deepEqual(extractFromReasoning(r, ['Preenchimento']), ['Dermal filling']);
});

await test('não extrai se faltar item ou se o original citado não bater', async () => {
  assert.equal(extractFromReasoning(REASONING_ES, [...ORIG, 'Quinto texto']), null);
  const changed = ORIG.slice();
  changed[1] = 'FinahFil® Acqua';
  assert.equal(extractFromReasoning(REASONING_ES, changed), null);
});

await test('resposta vazia com traduções no raciocínio: usa o raciocínio em vez de pausar', async () => {
  handler = (body, res) => json(res, 200, {
    choices: [{ message: { role: 'assistant', content: '', reasoning_content: REASONING_ES }, finish_reason: 'length' }],
    usage: { total_tokens: 8192, completion_tokens_details: { reasoning_tokens: 7031 } }
  });
  const r = await translateTexts(ORIG, opts({ skipNonTranslatable: false }));
  assert.equal(r.translations[0], 'Relleno');
  assert.equal(r.translations[3], 'En el día a día de la estética, "skinbooster" se ha convertido en el nombre de una técnica.');
  assert.equal(requests.length, 1);
});

await test('aproveitamento desligado: pausa mesmo com traduções no raciocínio', async () => {
  handler = (body, res) => json(res, 200, {
    choices: [{ message: { content: '', reasoning_content: REASONING_ES }, finish_reason: 'length' }]
  });
  await assert.rejects(translateTexts(ORIG, opts({ salvageFromReasoning: false, skipNonTranslatable: false })), (e) => e.pauseJob === true);
});

await test('pede para não pensar (chat_template_kwargs) por padrão', async () => {
  handler = echo;
  const r = await translateTexts(['Olá'], opts());
  assert.deepEqual(r.translations, ['EN:Olá']);
  assert.deepEqual(requests[0].chat_template_kwargs, { enable_thinking: false });
});

await test('servidor que rejeita chat_template_kwargs: repete sem ele', async () => {
  handler = (body, res) => (body.chat_template_kwargs
    ? json(res, 400, { error: "Unrecognized key 'chat_template_kwargs'" })
    : echo(body, res));
  const r = await translateTexts(['Olá'], opts());
  assert.deepEqual(r.translations, ['EN:Olá']);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].chat_template_kwargs, undefined);
});

await test('parâmetros extras são mesclados no corpo', async () => {
  handler = echo;
  await translateTexts(['Olá'], opts({ extraBody: '{"reasoning_effort":"none","top_p":0.9}' }));
  assert.equal(requests[0].reasoning_effort, 'none');
  assert.equal(requests[0].top_p, 0.9);
});

await test('resposta cortada (length) com conteúdo parcial: divide o lote', async () => {
  handler = (body, res) => {
    const user = body.messages[1].content;
    const arr = JSON.parse(user.slice(user.indexOf('[')));
    if (arr.length > 1) return json(res, 200, { choices: [{ message: { content: '{"translations": ["EN:' }, finish_reason: 'length' }] });
    echo(body, res);
  };
  const r = await translateTexts(['A1', 'B2'], opts({ llmRetries: 0 }));
  assert.deepEqual(r.translations, ['EN:A1', 'EN:B2']);
});

await test('timeout: pausa na primeira vez, sem repetir nem dividir o lote', async () => {
  const pending = [];
  handler = (body, res) => pending.push(res); // nunca responde
  const t0 = Date.now();
  await assert.rejects(translateTexts(['Olá', 'Mundo'], opts({ llmTimeoutSec: 10, llmRetries: 2 })), (e) => {
    assert.ok(e instanceof LLMError);
    assert.equal(e.pauseJob, true);
    assert.equal(e.retryable, true);
    assert.match(e.message, /não respondeu em 10s/);
    return true;
  });
  assert.equal(requests.length, 1, `esperava 1 requisição, houve ${requests.length}`);
  assert.ok(Date.now() - t0 < 15000, 'demorou mais que um timeout');
  pending.forEach((r) => r.destroy());
});

server.close();
