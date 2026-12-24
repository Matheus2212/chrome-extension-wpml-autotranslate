// Gera as imagens da Chrome Web Store (capturas 1280×800 e bloco promocional 440×280)
// nos três idiomas, a partir da extensão real carregada no Chromium.
//
//   NODE_PATH=$(npm root -g) node store/generate.js
//
// As telas usam um processo simulado (estado gravado no chrome.storage), sem site real.
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const EXT = path.resolve(__dirname, '..');
const OUT = path.join(__dirname, 'screenshots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const COPY = {
  en: {
    s1: ['Translate your whole WPML site with an LLM', 'Goes through the wp-admin listings, fills every missing translation in the classic translation editor and saves it, page after page.'],
    s2: ['Stops on failure and resumes where it left off', 'If the site or the LLM goes down, the job pauses with the cause and picks up again later. Nothing already translated is lost.'],
    s3: ['Your LLM, local or remote', 'LM Studio, Ollama or any OpenAI-compatible API. Batching, translation memory and editable prompts.'],
    s4: ['Step-by-step guide in 3 languages', 'Interface and install guide in English, Portuguese and Spanish.'],
    promo: ['Auto-translate WPML', 'with your own LLM'],
    post: 'Summer skin care guide', target: 'es', site: 'https://example.com',
    sample: [['Free shipping on orders over $50', 'Envío gratis en pedidos superiores a 50 $'], ['Add to cart', 'Añadir al carrito']]
  },
  'pt-BR': {
    s1: ['Traduza o site WPML inteiro com uma LLM', 'Percorre as listagens do wp-admin, preenche cada tradução que falta no editor de tradução clássico e salva, página após página.'],
    s2: ['Para quando algo falha e continua de onde parou', 'Se o site ou a LLM caírem, o processo pausa com a causa e retoma depois. Nada do que já foi traduzido se perde.'],
    s3: ['Sua LLM, local ou remota', 'LM Studio, Ollama ou qualquer API compatível com OpenAI. Lotes, memória de tradução e prompts editáveis.'],
    s4: ['Guia passo a passo em 3 idiomas', 'Interface e tutorial de instalação em português, inglês e espanhol.'],
    promo: ['Traduza o WPML', 'com a sua própria LLM'],
    post: 'Guia de cuidados com a pele no verão', target: 'en', site: 'https://exemplo.com.br',
    sample: [['Frete grátis acima de R$ 199', 'Free shipping on orders over R$ 199'], ['Adicionar ao carrinho', 'Add to cart']]
  },
  es: {
    s1: ['Traduce todo tu sitio WPML con una LLM', 'Recorre los listados de wp-admin, completa cada traducción que falta en el editor de traducción clásico y la guarda, página tras página.'],
    s2: ['Se detiene ante un fallo y sigue donde se quedó', 'Si el sitio o la LLM fallan, el proceso se pausa indicando la causa y se reanuda después. No se pierde nada de lo ya traducido.'],
    s3: ['Tu LLM, local o remota', 'LM Studio, Ollama o cualquier API compatible con OpenAI. Lotes, memoria de traducción y prompts editables.'],
    s4: ['Guía paso a paso en 3 idiomas', 'Interfaz y guía de instalación en español, inglés y portugués.'],
    promo: ['Traduce WPML', 'con tu propia LLM'],
    post: 'Guía de cuidado de la piel en verano', target: 'en', site: 'https://ejemplo.es',
    sample: [['Envío gratis en pedidos superiores a 50 €', 'Free shipping on orders over €50'], ['Añadir al carrito', 'Add to cart']]
  }
};

// Estado do processo simulado, com o log montado pelas próprias traduções da extensão.
async function fakeState(page, lang, scene) {
  const c = COPY[lang];
  return page.evaluate(async ({ lang, c, scene }) => {
    const { t, setLang } = await import(chrome.runtime.getURL('src/shared.js'));
    setLang(lang);
    const list = `${c.site}/wp-admin/edit.php?post_type=post&lang=${lang === 'en' ? 'en' : lang === 'es' ? 'es' : 'pt-br'}`;
    const now = Date.now();
    const titles = [c.post, 'Vitamin C serum', 'Sunscreen 101', 'Hydration routine', 'Night cream'];
    const log = [];
    const add = (sec, level, msg) => log.push({ t: now - sec * 1000, level, msg });
    add(600, 'info', t('bg_startedWith', { n: 2 }));
    titles.slice(1).forEach((title, i) => {
      add(540 - i * 90, 'info', t('bg_openingEditor', { title, lang: c.target, status: t('tst_missing'), n: 1 }));
      add(500 - i * 90, 'success', t('bg_savedLog', { title, lang: c.target }));
    });
    const s = {
      status: 'running', phase: 'translating', tabId: 1, siteOrigin: c.site,
      queue: [list, list.replace('post_type=post', 'post_type=page')], queueIndex: 0, currentListUrl: list,
      pageInfo: { page: 3, total: 12, postType: 'post' },
      target: { title: c.post, lang: c.target, attempt: 1 },
      attempts: {}, skipped: {}, itemErrors: {},
      stats: { translated: 47, skipped: 2, failed: 1, pages: 2, startedAt: now - 600000 },
      retry: { count: 0, nextAt: null }, llmProgress: { batch: 2, batches: 3, done: 28, total: 41 },
      deadline: now + 3600000, message: '', lastError: null, log
    };
    add(20, 'info', t('bg_openingEditor', { title: c.post, lang: c.target, status: t('tst_missing'), n: 1 }));
    if (scene === 'retry') {
      const reason = t('bg_networkError', { url: `${c.site}/wp-admin/admin-ajax.php`, error: 'HTTP 502' });
      add(8, 'error', t('bg_failureCount', { reason, n: 1, max: 5 }));
      add(1, 'info', t('bg_resuming'));
      Object.assign(s, { status: 'waiting_retry', phase: 'editing', message: t('bg_retryIn', { s: 40 }), llmProgress: null, retry: { count: 1, nextAt: now + 40000 } });
    }
    await chrome.storage.local.set({ jobState: s });
  }, { lang, c, scene });
}

async function shot(ctx, id, url, { width, height, prepare, clip, full }) {
  const p = await ctx.newPage();
  await p.setViewportSize({ width, height });
  await p.goto(`chrome-extension://${id}/${url}`);
  await sleep(700);
  if (prepare) await prepare(p);
  await sleep(200);
  if (typeof clip === 'function') clip = await clip(p);
  const buf = await p.screenshot({ clip, fullPage: !!full });
  await p.close();
  return `data:image/png;base64,${buf.toString('base64')}`;
}

const FONT = `font-family: Inter, -apple-system, "Segoe UI", Roboto, sans-serif;`;
function slide([title, sub], art, layout = 'side') {
  return `<!doctype html><html><head><style>
  * { box-sizing: border-box; margin: 0; }
  body { width: 1280px; height: 800px; overflow: hidden; ${FONT}
    background: radial-gradient(1200px 700px at 85% 110%, #2c7fc4 0%, transparent 60%), linear-gradient(135deg, #101517 0%, #1d2327 55%, #1b3a57 100%); color: #fff; }
  .wrap { display: flex; height: 100%; align-items: center; gap: 48px; padding: 0 56px 0 72px; }
  .text { flex: 0 0 430px; }
  .brand { display: flex; align-items: center; gap: 12px; margin-bottom: 36px; font-weight: 600; font-size: 18px; color: #c3d9ee; }
  .brand img { width: 40px; height: 40px; border-radius: 9px; }
  h1 { font-size: 46px; line-height: 1.12; letter-spacing: -0.02em; font-weight: 750; }
  p { margin-top: 22px; font-size: 20px; line-height: 1.5; color: #c9d2da; }
  .art { flex: 1; display: flex; justify-content: center; align-items: center; height: 100%; }
  .card { border-radius: 12px; overflow: hidden; box-shadow: 0 30px 80px rgba(0,0,0,.55), 0 0 0 1px rgba(255,255,255,.08); background: #fff; position: relative; }
  .card img { display: block; }
  .fade::after { content: ''; position: absolute; left: 0; right: 0; bottom: 0; height: 90px; background: linear-gradient(transparent, #f6f7f7); }
  </style></head><body><div class="wrap">
  <div class="text"><div class="brand"><img src="${ICON}">WPML Auto Translate</div><h1>${title}</h1><p>${sub}</p></div>
  <div class="art">${art}</div></div></body></html>`;
}

function promo([a, b]) {
  return `<!doctype html><html><head><style>
  * { margin: 0; box-sizing: border-box; }
  body { width: 440px; height: 280px; overflow: hidden; ${FONT} color: #fff; display: flex; flex-direction: column; justify-content: center; padding: 0 36px;
    background: radial-gradient(500px 300px at 100% 120%, #2c7fc4 0%, transparent 65%), linear-gradient(135deg, #101517, #1d2327 60%, #1b3a57); }
  img { width: 64px; height: 64px; border-radius: 14px; margin-bottom: 18px; }
  h1 { font-size: 34px; line-height: 1.1; letter-spacing: -0.02em; font-weight: 750; }
  h2 { font-size: 22px; font-weight: 500; color: #9fc4e6; margin-top: 6px; }
  </style></head><body><img src="${ICON}"><h1>${a}</h1><h2>${b}</h2></body></html>`;
}

const ICON = `data:image/png;base64,${fs.readFileSync(path.join(EXT, 'icons/icon128.png')).toString('base64')}`;

(async () => {
  const ctx = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true, deviceScaleFactor: 2,
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`]
  });
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const id = sw.url().split('/')[2];
  const base = await ctx.newPage();
  await base.goto(`chrome-extension://${id}/src/options/options.html`);

  for (const lang of Object.keys(COPY)) {
    const c = COPY[lang];
    const dir = path.join(OUT, lang);
    fs.mkdirSync(dir, { recursive: true });
    await base.evaluate((lang) => chrome.storage.local.set({
      settings: { uiLanguage: lang, llmUrl: 'http://localhost:1234/v1/chat/completions', llmModel: 'gemma-3-12b-it', targetLangs: 'en, es' }
    }), lang);

    const popup = async (scene) => {
      await fakeState(base, lang, scene);
      return shot(ctx, id, 'src/popup/popup.html', { width: 460, height: 640, clip: { x: 0, y: 0, width: 460, height: 640 } });
    };
    const popupCard = (img) => `<div class="card fade" style="width:460px;height:640px"><img src="${img}" width="460" height="640"></div>`;

    const settings = await shot(ctx, id, 'src/options/options.html', {
      width: 960, height: 1400,
      // até o fim do resultado do teste de conexão
      clip: async (p) => ({ x: 0, y: 0, width: 960, height: Math.min(1000, await p.evaluate(() => document.getElementById('testResult').getBoundingClientRect().bottom + 20)) }),
      prepare: (p) => p.evaluate(async ({ lang, sample }) => {
        const { t, setLang } = await import(chrome.runtime.getURL('src/shared.js'));
        setLang(lang);
        for (const n of ['extraBody', 'systemPrompt', 'userPrompt']) document.querySelector(`[name="${n}"]`).closest('label').style.display = 'none';
        document.getElementById('testResult').textContent = `${t('op_testOk', { ms: 812 })}\n\n` + sample.map(([a, b]) => `• ${a}\n  → ${b}`).join('\n');
      }, { lang, sample: c.sample })
    });
    const help = await shot(ctx, id, 'src/help/help.html', { width: 860, height: 1000, clip: { x: 0, y: 0, width: 860, height: 720 } });

    const pages = [
      ['01-overview', slide(c.s1, popupCard(await popup('run')))],
      ['02-resume', slide(c.s2, popupCard(await popup('retry')))],
      ['03-settings', slide(c.s3, `<div class="card" style="width:660px"><img src="${settings}" width="660"></div>`)],
      ['04-guide', slide(c.s4, `<div class="card" style="width:660px"><img src="${help}" width="660"></div>`)]
    ];
    const r = await ctx.newPage();
    await r.setViewportSize({ width: 1280, height: 800 });
    for (const [name, html] of pages) {
      await r.setContent(html);
      await sleep(150);
      // A loja aceita 1280×800 em PNG 24 bits; a captura sai em 1× para ter esse tamanho exato.
      await r.screenshot({ path: path.join(dir, `${name}.png`), scale: 'css' });
    }
    await r.setViewportSize({ width: 440, height: 280 });
    await r.setContent(promo(c.promo));
    await sleep(150);
    await r.screenshot({ path: path.join(dir, 'promo-440x280.png'), scale: 'css' });
    await r.close();
    console.log(`${lang}: ok`);
  }
  await base.evaluate(() => chrome.storage.local.clear());
  await ctx.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
