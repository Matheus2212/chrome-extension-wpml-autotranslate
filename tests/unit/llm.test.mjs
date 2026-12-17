// Testes do cliente da LLM contra um servidor HTTP local (sem navegador).
import http from 'node:http';
import assert from 'node:assert/strict';
import { translateTexts, LLMError } from '../../src/llm.js';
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

server.close();
