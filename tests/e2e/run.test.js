// Teste de ponta a ponta: carrega a extensão no Chromium (Playwright) e roda um
// processo completo contra o mock de WordPress/WPML e da LLM.
//
//   npm install && npx playwright install chromium   (só na primeira vez)
//   npm test
//
// Variáveis: WP_PORT (padrão 8080), LLM_PORT (padrão 8081), HEADED=1 para ver o navegador.
const path = require('path');
const assert = require('assert/strict');
const { chromium } = require('playwright');
const { createMock } = require('./mock-server');

const EXT = path.resolve(__dirname, '../..');
const WP_PORT = Number(process.env.WP_PORT || 8080);
const LLM_PORT = Number(process.env.LLM_PORT || 8081);
const TIMEOUT_MS = 180000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const mock = createMock({ wpPort: WP_PORT, llmPort: LLM_PORT });
  await mock.listen();
  const ctx = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: !process.env.HEADED,
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`]
  });

  try {
    let [sw] = ctx.serviceWorkers();
    if (!sw) sw = await ctx.waitForEvent('serviceworker');
    const extId = sw.url().split('/')[2];

    const ext = await ctx.newPage();
    await ext.goto(`chrome-extension://${extId}/src/options/options.html`);
    const call = (msg) => ext.evaluate((m) => chrome.runtime.sendMessage(m), msg);

    await ext.evaluate((port) => chrome.storage.local.set({
      settings: {
        uiLanguage: 'pt-BR', // as verificações do log abaixo usam as mensagens em português
        llmUrl: `http://127.0.0.1:${port}/v1/chat/completions`,
        llmToken: 'test-token',
        jsonMode: true,
        llmConcurrency: 2,
        batchMaxItems: 2,
        actionDelayMs: 200,
        backoffBaseSec: 2,
        backoffMaxSec: 5,
        pageTimeoutSec: 20,
        editorLoadTimeoutSec: 15,
        saveTimeoutSec: 15
      }
    }), LLM_PORT);

    const listUrl = `http://127.0.0.1:${WP_PORT}/wp-admin/edit.php?post_type=post&lang=pt-br`;
    assert.deepEqual(await call({ type: 'start', urls: [listUrl] }), { ok: true });

    // Acompanha o processo; pausa e retoma no meio para testar a retomada.
    const t0 = Date.now();
    let s;
    let pausedOnce = false;
    while (Date.now() - t0 < TIMEOUT_MS) {
      await sleep(1000);
      s = await call({ type: 'getState' });
      if (!pausedOnce && s.stats.translated >= 3) {
        pausedOnce = true;
        await call({ type: 'pause' });
        await sleep(3000);
        const p = await call({ type: 'getState' });
        assert.equal(p.status, 'paused', 'deveria estar pausado');
        assert.ok(p.currentListUrl, 'deveria manter a URL de onde parou');
        await call({ type: 'resume' });
        continue;
      }
      if (s.status === 'done' || s.status === 'paused') break;
    }

    if (process.env.VERBOSE || s.status !== 'done') {
      for (const e of s.log) console.log(e.level.padEnd(7), e.msg);
    }

    // Processo
    assert.equal(s.status, 'done', `processo deveria terminar (status: ${s.status}, ${s.message})`);
    assert.equal(s.stats.translated, 11, 'traduções contabilizadas');
    assert.equal(s.stats.failed, 1, 'falhas (só o erro fatal injetado)');
    assert.ok(s.log.some((e) => /erro fatal ao salvar/.test(e.msg) && !/<p>/.test(e.msg)), 'deveria registrar o erro fatal do WordPress, sem HTML');
    assert.deepEqual(Object.keys(s.skipped).sort(), ['post:105:en', 'post:106:es'], 'itens ignorados (ATE e Gutenberg)');
    assert.match(s.skipped['post:105:en'].reason, /fora do site/);
    assert.match(s.skipped['post:106:es'].reason, /editor de tradução clássico/);
    assert.ok(s.log.some((e) => /503/.test(e.msg)), 'deveria registrar o 503');

    // Servidor
    assert.equal(mock.stats.saves, 11, 'salvamentos no servidor');
    assert.ok(mock.stats.fail503Done && mock.stats.llmFailDone && mock.stats.fatalSaveDone, 'falhas injetadas deveriam ter ocorrido');
    for (const [id, p] of Object.entries(mock.posts)) {
      for (const [lang, st] of Object.entries(p.t)) {
        const expected = (id === '105' && lang === 'en') ? 'ate' : (id === '106' && lang === 'es') ? 'wpeditor' : 'done';
        assert.equal(st, expected, `post ${id} ${lang}`);
      }
    }

    // Conteúdo salvo
    const f = mock.saved['101:en'].fields;
    assert.equal(mock.saved['101:en'].complete, true, 'tradução marcada como concluída');
    assert.equal(f.job_field_title, '[English] Post 1 — título em português');
    assert.equal(f.job_field_slug, 'english-post-em-portugues-101', 'slug deveria passar por slugify');
    assert.match(f.job_field_body, /^ {2}\[English\] <p>Conteúdo <strong>rico<\/strong>/, 'TinyMCE preenchido preservando espaços');
    assert.equal(f.job_field_link, 'https://alur.com.br', 'URL não deveria ir para a LLM');
    assert.equal(f.job_field_empty, '', 'campo vazio continua vazio');
    assert.match(mock.saved['101:es'].fields.job_field_title, /^\[Spanish\]/);
    assert.equal(f.job_field_cat, '[English] Preenchimento');
    assert.equal(f.job_field_tag1, '[English] ácido hialurônico');
    assert.equal(f.job_field_tag2, '[English] ácido hialurônico', 'texto repetido no mesmo post também é preenchido');
    const sent = (t) => mock.stats.llmTexts.filter((x) => x === t).length;
    assert.equal(sent('English:Preenchimento'), 1, 'memória de tradução: termo repetido entre posts vai uma vez à LLM');
    assert.equal(sent('English:ácido hialurônico'), 1, 'texto repetido vai uma vez à LLM');
    assert.ok(mock.stats.maxInFlight >= 2, `lotes em paralelo (máximo simultâneo: ${mock.stats.maxInFlight})`);
    assert.ok(s.log.every((e) => !/→ pt-br/.test(e.msg)), 'o destino não pode ser o idioma do admin (lang=pt-br)');
    assert.ok(mock.stats.responseFormats.length && mock.stats.responseFormats.every((t) => t === 'json_schema'), 'modo JSON deveria usar json_schema');

    console.log(`OK: ${s.stats.translated} traduções, ${Object.keys(s.skipped).length} ignorados, ${mock.stats.llmCalls} chamadas à LLM, ${Math.round((Date.now() - t0) / 1000)}s`);
  } finally {
    await ctx.close();
    await mock.close();
  }
}

main().catch((e) => {
  console.error('FALHOU:', e.message);
  process.exit(1);
});
