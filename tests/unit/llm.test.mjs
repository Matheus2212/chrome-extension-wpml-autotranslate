// Testes do cliente da LLM contra um servidor HTTP local (sem navegador).
import http from 'node:http';
import assert from 'node:assert/strict';
import { translateTexts, LLMError, extractFromReasoning, splitText, needsTranslation, repairUnescaped, parseTranslations } from '../../src/llm.js';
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
  settings: mergeSettings({ uiLanguage: 'pt-BR', llmUrl: `http://127.0.0.1:${PORT}/v1/chat/completions`, ...over }),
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

// Página Gutenberg num campo só (como "Page Builder Page 22848: Gutenberg").
const GUTENBERG = [
  '<!-- wp:paragraph -->',
  '<p>Explore todos os aspectos da <b>Intradermoterapia</b> com nosso guia! Se você busca aprimorar seus conhecimentos sobre esse procedimento estético, está no lugar certo.</p>',
  '<!-- /wp:paragraph -->',
  '<p>Neste guia você vai aprender tudo sobre <b>Intradermoterapia</b>, desde sua definição até suas indicações, técnicas de aplicação, cuidados e ativos utilizados.</p>',
  '<h2>O que é a Intradermoterapia?</h2>',
  '<figure class="wp-block-image"><img',
  '    src="https://alur.com.br/wp-content/uploads/2023/01/intradermo.jpg"',
  '    class="wp-image-123" width="800"></figure>',
  '<figure><img src="https://alur.com.br/wp-content/uploads/b.jpg" alt="Aplicação de intradermoterapia"></figure>',
  '<p>A intradermoterapia é uma técnica de aplicação de ativos diretamente na derme. Ela é usada em diversos tratamentos estéticos. O profissional deve conhecer bem a anatomia.</p>'
].join('\n') + '\n';

await test('splitText: concatenação idêntica, sem cortar dentro de tags', async () => {
  for (const max of [120, 200, 300, 1000]) {
    const pieces = splitText(GUTENBERG, max);
    assert.equal(pieces.join(''), GUTENBERG, `max=${max}`);
    for (const p of pieces) {
      const opens = (p.match(/</g) || []).length;
      const closes = (p.match(/>/g) || []).length;
      assert.equal(opens, closes, `pedaço com tag cortada (max=${max}): ${JSON.stringify(p.slice(0, 80))}`);
    }
  }
  assert.ok(splitText(GUTENBERG, 200).length > 3);
});

await test('needsTranslation: ignora HTML sem texto visível, mas considera alt', async () => {
  assert.equal(needsTranslation('<!-- wp:paragraph -->'), false);
  assert.equal(needsTranslation('<figure class="wp-block-image"><img\n src="https://x/y.jpg" class="wp-image-1"></figure>'), false);
  assert.equal(needsTranslation('<figure><img src="b.jpg" alt="Aplicação"></figure>'), true);
  assert.equal(needsTranslation('<p>Olá</p>'), true);
  assert.equal(needsTranslation('[contact-form-7 id="12"]'), false);
});

await test('repara JSON com aspas sem escape (1 e 2 itens)', async () => {
  assert.deepEqual(repairUnescaped('{"translations": ["<img src="a.jpg"> Hola\\nmundo"]}', 1), ['<img src="a.jpg"> Hola\nmundo']);
  assert.deepEqual(parseTranslations('{"translations": ["<a href="x">uno</a>", "dos \\"tres\\""]}', 2), ['<a href="x">uno</a>', 'dos "tres"']);
  assert.equal(repairUnescaped('{"translations": ["a", "b"]}', 3), null);
});

await test('campo Gutenberg grande: traduz em pedaços, pula pedaços sem texto e remonta', async () => {
  handler = echo;
  const r = await translateTexts([GUTENBERG], opts({ batchMaxChars: 300, batchMaxItems: 40 }));
  const out = r.translations[0];
  const sent = requests.flatMap((b) => { const u = b.messages[1].content; return JSON.parse(u.slice(u.indexOf('['))); });
  assert.ok(sent.every((t) => t.length <= 400), 'pedaços enviados deveriam ser pequenos');
  assert.ok(!sent.some((t) => /^\s*<!-- \/?wp:paragraph -->\s*$/.test(t)), 'comentário do Gutenberg sozinho não vai para a LLM');
  assert.ok(sent.every((t) => needsTranslation(t)), 'nenhum pedaço só de marcação (imagem sem alt, comentário) vai para a LLM');
  assert.ok(sent.some((t) => t.includes('alt="Aplicação')), 'imagem com alt vai para a LLM');
  assert.ok(out.includes('<figure class="wp-block-image"><img\n    src="https://alur.com.br/wp-content/uploads/2023/01/intradermo.jpg"'), 'tag multi-linha preservada');
  assert.equal(out.replace(/EN:/g, ''), GUTENBERG, 'remontagem deveria preservar tudo, exceto o texto traduzido');
});

await test('item único cortado (finish_reason=length): divide o próprio texto e remonta', async () => {
  handler = (body, res) => {
    const u = body.messages[1].content;
    const arr = JSON.parse(u.slice(u.indexOf('[')));
    if (arr[0].length > 250) {
      return json(res, 200, { choices: [{ message: { content: '{"translations": ["' + arr[0].slice(0, 50) }, finish_reason: 'length' }] });
    }
    echo(body, res);
  };
  const p = GUTENBERG.split('\n').filter((l) => l.startsWith('<p>')).join('\n');
  const r = await translateTexts([p], opts({ batchMaxChars: 4000, llmRetries: 0 }));
  assert.equal(r.translations[0].replace(/EN:/g, ''), p);
  assert.ok(requests.length >= 3);
});

await test('LLM sem modelo carregado (HTTP 400): pausa já na 1ª requisição, sem gastar as tentativas dos posts', async () => {
  handler = (body, res) => json(res, 400, { error: 'No models loaded. Please load a model in the developer page or use the `lms load` command.' });
  await assert.rejects(translateTexts(Array.from({ length: 10 }, (_, i) => `Texto ${i}`), opts()), (e) => {
    assert.equal(e.pauseJob, true);
    assert.match(e.message, /modelo está carregado/);
    return true;
  });
  assert.equal(requests.length, 1, `esperava 1 requisição, houve ${requests.length}`);
});

await test('token inválido (401) e URL errada (404): pausam sem repetir', async () => {
  for (const [code, re] of [[401, /token/], [404, /URL da LLM/]]) {
    requests = [];
    handler = (body, res) => json(res, code, { error: 'nope' });
    await assert.rejects(translateTexts(['Olá', 'Mundo'], opts()), (e) => e.pauseJob === true && re.test(e.message));
    assert.equal(requests.length, 1, `HTTP ${code}: esperava 1 requisição, houve ${requests.length}`);
  }
});

await test('contexto estourado (HTTP 400): divide o lote em vez de pausar', async () => {
  handler = (body, res) => {
    const u = body.messages[1].content;
    const arr = JSON.parse(u.slice(u.indexOf('[')));
    if (arr.length > 1) return json(res, 400, { error: 'The number of tokens to keep from the initial prompt is greater than the context length' });
    echo(body, res);
  };
  const r = await translateTexts(['A1', 'B2', 'C3'], opts({ llmRetries: 0 }));
  assert.deepEqual(r.translations, ['EN:A1', 'EN:B2', 'EN:C3']);
});

await test('resposta deslocada (pulou um item e repetiu outro): detecta e refaz em lotes menores', async () => {
  const items = [
    '<p>Saiba mais em <a href="https://alur.com.br/a/">nosso guia</a>.</p>',
    'Texto curto',
    '<p>Visite a <a href="https://loja.alur.com.br/">loja</a> e aproveite as ofertas exclusivas.</p>'
  ];
  handler = (body, res) => {
    const u = body.messages[1].content;
    const arr = JSON.parse(u.slice(u.indexOf('[')));
    if (arr.length === 3) {
      // mesma contagem, mas o 1º item sumiu e o último veio duplicado
      const t = [`EN:${arr[1]}`, `EN:${arr[2]}`, `EN:${arr[2]}`];
      return json(res, 200, { choices: [{ message: { content: JSON.stringify({ translations: t }) }, finish_reason: 'stop' }] });
    }
    echo(body, res);
  };
  const r = await translateTexts(items, opts({ llmRetries: 0 }));
  assert.deepEqual(r.translations, items.map((t) => `EN:${t}`));
});

server.close();
