// Mock de WordPress + WPML (editor clássico) e de uma LLM compatível com OpenAI.
// Cenários: 7 posts em 3 páginas, idiomas en/es; já traduzido (lápis), em andamento
// (engrenagem), link para ATE externo, link que abre o Gutenberg, um 503 na listagem
// e um erro 500 na primeira chamada à LLM.
const http = require('http');
const { URL } = require('url');

const LANGS = ['en', 'es'];

function createMock({ wpPort = 8080, llmPort = 8081 } = {}) {
const posts = {};
for (let i = 1; i <= 7; i++) posts[100 + i] = { title: `Post ${i}`, t: { en: 'missing', es: 'missing' } };
posts[102].t.en = 'done';
posts[103].t.es = 'in-progress';
posts[105].t.en = 'ate'; // link externo (ATE)
posts[106].t.es = 'wpeditor'; // abre post-new.php
const saved = {};
const stats = { listingHits: 0, fail503Done: false, fatalSaveDone: false, llmCalls: 0, llmFailDone: false, saves: 0, responseFormats: [], llmTexts: [], inFlight: 0, maxInFlight: 0 };

const PER_PAGE = 3;

function listing(u) {
  const pt = u.searchParams.get('post_type') || 'post';
  const paged = parseInt(u.searchParams.get('paged') || '1', 10);
  const ids = Object.keys(posts);
  const total = Math.ceil(ids.length / PER_PAGE);
  const pageIds = ids.slice((paged - 1) * PER_PAGE, paged * PER_PAGE);
  const rows = pageIds.map((id) => {
    const p = posts[id];
    const links = LANGS.map((l) => {
      const st = p.t[l];
      const ret = encodeURIComponent(u.pathname + u.search);
      // Formato visto no site real (WPML 4.7): sem trid/language_code na URL; o destino vem da bandeira da coluna.
      const te = `/wp-admin/admin.php?page=tm%2Fmenu%2Fmain.php&tab=tasks&return_url=${ret}&lang=pt-br&mock_post=${id}&mock_lang=${l}`;
      if (st === 'done') return `<a href="/wp-admin/post.php?post=${id}9&action=edit&lang=${l}" class="js-wpml-translate-link"><i class="otgs-ico-edit js-otgs-popover-tooltip" title="Editar a tradução ${l}"></i></a>`;
      if (st === 'in-progress') return `<a href="${te}" class="js-wpml-translate-link"><i class="otgs-ico-in-progress" title="Tradução em andamento"></i></a>`;
      if (st === 'ate') return `<a href="http://localhost:${wpPort}/ate?trid=${id}&lang=${l}"><i class="otgs-ico-add" title="Adicionar tradução para ${l}"></i></a>`;
      if (st === 'wpeditor') return `<a href="/wp-admin/post-new.php?post_type=${pt}&trid=${id}&lang=${l}&source_lang=pt-br"><i class="otgs-ico-add" title="Adicionar tradução para ${l}"></i></a>`;
      return `<a href="${te}" class="js-wpml-translate-link"><i class="otgs-ico-add js-otgs-popover-tooltip" title="Adicionar tradução para ${l}"></i></a>`;
    }).join('');
    return `<tr id="post-${id}"><th class="check-column"><input type="checkbox" value="${id}"></th><td class="title column-title"><strong><a class="row-title" href="#">${p.title}</a></strong></td><td class="column-icl_translations">${links}</td></tr>`;
  }).join('');
  const qs = (n) => { const x = new URL(u); x.searchParams.set('paged', n); return x.pathname + x.search; };
  const next = paged < total ? `<a class="next-page button" href="${qs(paged + 1)}">›</a>` : `<span class="tablenav-pages-navspan button disabled">›</span>`;
  return `<!doctype html><html><head><title>Posts</title></head><body class="wp-admin edit-php">
<div class="tablenav top"><div class="tablenav-pages"><input id="current-page-selector" value="${paged}"> de <span class="total-pages">${total}</span> ${next}</div></div>
<table><thead><tr><th></th><th>Título</th><th id="icl_translations" class="column-icl_translations"><img src="/flags/en.svg" alt="Inglês"><img src="/flags/es.svg" alt="Espanhol"></th></tr></thead>
<tbody id="the-list">${rows}</tbody></table></body></html>`;
}

function editor(u) {
  const trid = u.searchParams.get('mock_post');
  const lang = u.searchParams.get('mock_lang');
  const ret = u.searchParams.get('return_url');
  const p = posts[trid];
  return `<!doctype html><html><head><title>Editor</title>
<script>
// jQuery falso (só o necessário)
(function(){ var h=[]; function $(x){ return { ajaxComplete:function(fn){h.push(fn)}, off:function(){}, trigger:function(){} }; }
 $.__fire=function(xhr,settings){ h.forEach(function(fn){fn({},xhr,settings)}) }; window.jQuery=$; })();
// TinyMCE falso
(function(){ var eds=[]; window.tinymce={ editors:eds, get:function(id){ return eds.find(function(e){return e.id===id})||null; },
 _create:function(id){ var ta=document.getElementById(id); var e={id:id,initialized:false,_c:ta.value,
  setContent:function(c){this._c=c}, getContent:function(){return this._c}, save:function(){ta.value=this._c}, fire:function(){}, undoManager:{add:function(){}}, setDirty:function(){} };
  ta.style.display='none'; eds.push(e); setTimeout(function(){e.initialized=true},700); } }; })();
</script></head>
<body class="wp-admin admin_page_wpml-translation-management">
<div id="app">Carregando…</div>
<script>
setTimeout(function(){
  var app=document.getElementById('app');
  app.innerHTML = [
   '<div class="wpml-form-row"><label>Title</label><input readonly class="original_value" value="${p.title} — título em português"><input id="job_field_title" class="translated_value" name="fields[title][data]" value=""><div class="field_translation_complete"><label><input type="checkbox" name="fields[title][finished]">Concluído</label></div></div>',
   '<div class="wpml-form-row"><label>Slug</label><input readonly class="original_value" value="post-em-portugues-${trid}"><input id="job_field_slug" class="translated_value" name="fields[URL][data]" value=""><div class="field_translation_complete"><label><input type="checkbox">Concluído</label></div></div>',
   '<div class="wpml-form-row"><label>Body</label><textarea readonly class="original_value">  <p>Conteúdo <strong>rico</strong> do ${p.title}.</p>\\n</textarea><textarea id="job_field_body" class="translated_value"></textarea><div class="field_translation_complete"><label><input type="checkbox">Concluído</label></div></div>',
   '<div class="wpml-form-row"><label>Link</label><input readonly class="original_value" value="https://alur.com.br"><input id="job_field_link" class="translated_value" value=""><div class="field_translation_complete"><label><input type="checkbox">Concluído</label></div></div>',
   '<div class="wpml-form-row"><label>Categoria</label><input readonly class="original_value" value="Preenchimento"><input id="job_field_cat" class="translated_value" value=""><div class="field_translation_complete"><label><input type="checkbox">Concluído</label></div></div>',
   '<div class="wpml-form-row"><label>Tag 1</label><input readonly class="original_value" value="ácido hialurônico"><input id="job_field_tag1" class="translated_value" value=""><div class="field_translation_complete"><label><input type="checkbox">Concluído</label></div></div>',
   '<div class="wpml-form-row"><label>Tag 2</label><input readonly class="original_value" value="ácido hialurônico"><input id="job_field_tag2" class="translated_value" value=""><div class="field_translation_complete"><label><input type="checkbox">Concluído</label></div></div>',
   '<div class="wpml-form-row"><label>Vazio</label><input readonly class="original_value" value=""><input id="job_field_empty" class="translated_value" value=""><div class="field_translation_complete"><label><input type="checkbox">Concluído</label></div></div>',
   '<footer><label><input type="checkbox" class="js-translation-complete" disabled>Tradução concluída</label><span class="js-saving-message" style="display:none">Salvando…</span><button class="js-save-and-close">Salvar e fechar</button><button class="js-save">Salvar</button></footer>'
  ].join('');
  tinymce._create('job_field_body');
  // habilita o checkbox geral quando todos os campos estão concluídos
  document.addEventListener('change', function(){
    var all=[].every.call(document.querySelectorAll('.field_translation_complete input'), function(c){return c.checked});
    document.querySelector('.js-translation-complete').disabled=!all;
  });
  document.querySelector('.js-save-and-close').onclick=function(){
    var fields={}; document.querySelectorAll('.translated_value').forEach(function(el){
      var ed=tinymce.get(el.id); fields[el.id]= ed? ed.getContent(): el.value; });
    var complete=document.querySelector('.js-translation-complete').checked;
    var msg=document.querySelector('.js-saving-message'); msg.style.display='inline';
    var data='action=wpml_save_job_ajax&trid=${trid}';
    fetch('/save',{method:'POST',body:JSON.stringify({trid:'${trid}',lang:'${lang}',fields:fields,complete:complete})}).then(function(r){return r.text().then(function(t){
      msg.style.display='none';
      jQuery.__fire({status:r.status,responseText:t},{url:'/wp-admin/admin-ajax.php',data:data});
      if(r.ok) setTimeout(function(){ location.href=${JSON.stringify(ret)}; },300);
    })});
  };
}, 3500); // mais lento que a espera curta antiga (2,5s)
</script></body></html>`;
}

const wp = http.createServer((req, res) => {
  const u = new URL(req.url, `http://127.0.0.1:${wpPort}`);
  const send = (code, body, type = 'text/html') => { res.writeHead(code, { 'Content-Type': type + '; charset=utf-8' }); res.end(body); };
  if (u.pathname === '/wp-admin/edit.php') {
    stats.listingHits++;
    if (stats.listingHits === 4 && !stats.fail503Done) { stats.fail503Done = true; return send(503, '<html><head><title>503 Service Unavailable</title></head><body><h1>503</h1></body></html>'); }
    return send(200, listing(u));
  }
  if (u.pathname === '/wp-admin/admin.php') return send(200, editor(u));
  if (u.pathname === '/wp-admin/post-new.php') return send(200, '<html><head><title>Novo post</title></head><body class="wp-admin post-new-php"><div id="editor">Gutenberg</div></body></html>');
  if (u.pathname === '/save' && req.method === 'POST') {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
      const d = JSON.parse(b);
      if (String(d.trid) === '104' && d.lang === 'en' && !stats.fatalSaveDone) {
        // Erro fatal de PHP do WordPress no primeiro salvamento deste item (nada é gravado).
        stats.fatalSaveDone = true;
        return send(500, '<p>There has been a critical error on this website.</p><p><a href="https://wordpress.org/documentation/article/faq-troubleshooting/">Learn more about troubleshooting WordPress.</a></p>');
      }
      stats.saves++;
      saved[`${d.trid}:${d.lang}`] = d;
      posts[d.trid].t[d.lang] = d.complete ? 'done' : 'in-progress';
      send(200, JSON.stringify({ success: true }), 'application/json');
    });
    return;
  }
  if (u.pathname === '/__state') return send(200, JSON.stringify({ posts, saved, stats }, null, 2), 'application/json');
  send(404, '<html><body>404</body></html>');
});

// LLM falsa
const llm = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    stats.llmCalls++;
    if (req.headers.authorization !== 'Bearer test-token') { res.writeHead(401); return res.end('bad token'); }
    if (!stats.llmFailDone) { stats.llmFailDone = true; res.writeHead(500); return res.end('boom'); }
    const body = JSON.parse(b);
    const rf = body.response_format && body.response_format.type;
    if (rf) stats.responseFormats.push(rf);
    if (rf && rf !== 'json_schema' && rf !== 'text') { // igual ao LM Studio
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: "'response_format.type' must be 'json_schema' or 'text'" }));
    }
    const user = body.messages[1].content;
    const arr = JSON.parse(user.slice(user.indexOf('[')));
    const target = /to (\w+)/.exec(user)[1];
    const out = arr.map((t) => `[${target}] ${t.trim()}`);
    arr.forEach((t) => stats.llmTexts.push(`${target}:${t}`));
    stats.inFlight++;
    stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
    setTimeout(() => { // simula o tempo de geração (permite medir paralelismo)
    stats.inFlight--;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: '<think>hmm</think>\n```json\n' + JSON.stringify({ translations: out }) + '\n```' } }] }));
    }, 300);
  });
});

  return {
    posts, saved, stats,
    async listen() {
      await Promise.all([new Promise((r) => wp.listen(wpPort, r)), new Promise((r) => llm.listen(llmPort, '127.0.0.1', r))]);
    },
    async close() {
      await Promise.all([new Promise((r) => wp.close(r)), new Promise((r) => llm.close(r))]);
    }
  };
}

module.exports = { createMock };

if (require.main === module) {
  createMock().listen().then(() => console.log('mock: WP em http://127.0.0.1:8080, LLM em http://127.0.0.1:8081'));
}
