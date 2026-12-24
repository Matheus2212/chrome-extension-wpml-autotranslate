# chrome-extension-wpml-autotranslate

Extensão do Chrome (Manifest V3) que percorre as listagens do `wp-admin` (posts, páginas e qualquer post type) e cria as traduções faltantes do **WPML** usando o **editor de tradução clássico** (que roda dentro do próprio site, sem passar pelo servidor do WPML) e uma **LLM local ou remota** configurável (URL + token).

## Como funciona

1. Você abre uma listagem, por exemplo `…/wp-admin/edit.php?post_type=page` (de preferência filtrada pelo idioma de origem, ex.: **PT**), e clica em **Iniciar** no popup. Dá para enfileirar várias listagens, uma por linha.
2. Em cada linha da tabela, a extensão lê a coluna de idiomas do WPML (os ícones de bandeira) e encontra a primeira tradução pendente:
   - `+` → tradução faltante (padrão: processa)
   - engrenagem → tradução em andamento (padrão: processa)
   - atualizar → tradução desatualizada (padrão: **não** processa; dá para ativar)
   - lápis → concluída (ignora)
3. Ela abre o link do editor clássico, lê todos os `input.original_value, textarea.original_value`, envia os textos para a LLM (em lotes, como array JSON) e escreve o resultado nos `translated_value` correspondentes. Campos TinyMCE são preenchidos com `tinymce.get(id).setContent()`.
4. Marca `.field_translation_complete input` e o checkbox geral **Tradução concluída**, clica em **Salvar e fechar** e confirma o salvamento (pelo AJAX do WPML ou pelo indicador "Salvando…").
5. Volta para a mesma página da listagem, procura de novo na mesma linha o próximo idioma pendente, depois passa para a linha seguinte. No fim da página, segue a paginação (`a.next-page`). No fim da listagem, passa para a próxima URL da fila.

É basicamente o seu script de console automatizado, com a etapa de copiar e colar na LLM substituída por uma chamada HTTP.

## Retomada e instabilidade

- Todo o estado (fila, página atual, item atual, tentativas, ignorados, log) fica salvo em `chrome.storage.local` a cada passo. Se o navegador fechar, o service worker reiniciar ou a aba for fechada, o processo vira **pausado** e o botão **Retomar** continua da página da listagem onde parou.
- **Site lento ou fora do ar** (erro de rede, 5xx, página de erro, Cloudflare, timeout): nova tentativa com backoff exponencial (15s, 30s, 60s… até 10 min). Depois de N falhas seguidas (padrão 8), o processo pausa e espera você clicar em **Retomar**.
- **LLM fora do ar / HTTP 5xx / 429**: mesmo comportamento, e isso **não** gasta as tentativas do item.
- **LLM não respondeu dentro do "Timeout por chamada"**: o processo pausa na hora com uma explicação, sem repetir a mesma chamada lenta (normalmente é um modelo de raciocínio pensando demais). Desligue o raciocínio, aumente o timeout ou diminua o lote e clique em **Retomar**. A tentativa do item não é gasta.
- **Sessão expirada** (caiu no `wp-login.php`): pausa. Faça login na aba e clique em **Retomar**.
- **Problemas do próprio item** (a LLM devolveu um JSON inválido mesmo depois de dividir o lote, o editor não carregou, o link abre o Gutenberg ou o ATE externo): o item é tentado até **N vezes** (padrão 2) e depois vai para a lista de **Ignorados**, sem travar o restante. Dá para limpar essa lista no popup.
- Ao retomar, a listagem é relida do começo da página. Linhas já traduzidas mostram o lápis e são puladas naturalmente.

## Instalação

1. `chrome://extensions` → ative o **Modo do desenvolvedor**.
2. **Carregar sem compactação** → selecione a pasta deste repositório.
3. Abra as **Configurações** da extensão (ícone → ⚙) e configure a LLM.

Na primeira instalação a extensão abre o tutorial **Como instalar e usar** (também acessível pelo popup e pelas configurações, em `src/help/help.html`).

### Idiomas da interface

A interface (popup, configurações, tutorial, avisos no editor e log) está em **português, inglês e espanhol**. Em **Configurações → Idioma da interface**, "Automático" segue o idioma do navegador (o que não for português nem espanhol fica em inglês). O nome e a descrição da extensão na Chrome Web Store vêm de `_locales/`.

Para adicionar um idioma: copie `src/locales/en.js`, traduza os valores, registre o arquivo em `src/shared.js` e no `content_scripts` do `manifest.json`, acrescente a opção em `src/options/options.html` e o mapeamento em `resolveLang` (`src/i18n.js`). O teste `tests/unit/i18n.test.mjs` acusa chaves ou placeholders faltando.

### Requisitos no WordPress

- WPML → Configurações → **Editor de tradução**: selecione o **Editor de tradução clássico** (o ATE abre em domínio externo e é ignorado).
- O usuário logado precisa poder traduzir (admin ou tradutor com os pares de idiomas).

## Configuração da LLM

| Formato | URL típica | Observação |
|---|---|---|
| Compatível com OpenAI | `http://localhost:1234/v1/chat/completions` (LM Studio), `http://localhost:8080/v1/chat/completions` (llama.cpp), `http://localhost:11434/v1/chat/completions` (Ollama) | Envia `messages` e lê `choices[0].message.content` |
| Ollama nativo | `http://localhost:11434/api/chat` | Lê `message.content` |
| Personalizado | sua API | `POST {source_lang, target_lang, source_lang_name, target_lang_name, texts: [...], system_prompt, model}` e espera um array, ou `{translations: [...]}` |

- **Token**: vai no header configurável (padrão `Authorization: Bearer <token>`). Se a sua API usar `X-API-Key`, troque o header e deixe o prefixo vazio.
- **Forçar modo JSON**: no formato OpenAI envia `response_format` do tipo `json_schema` (aceito por LM Studio, OpenAI, llama.cpp e vLLM). Se o servidor recusar, a extensão repete sem o modo JSON e o desliga até o service worker reiniciar.
- A resposta pode ser um array JSON ou `{"translations": [...]}`. Blocos ```` ```json ```` e `<think>…</think>` (modelos de raciocínio) são removidos.
- Se a quantidade de itens retornada não bater, o lote é repetido e depois dividido ao meio recursivamente até chegar a itens isolados.
- **Campos grandes** (ex.: uma página Gutenberg inteira num campo só) são quebrados em pedaços de até "Lote: máx. caracteres", sempre em quebras de linha, fechamentos de bloco ou comentários do Gutenberg, nunca dentro de uma tag. Depois são remontados. Pedaços sem texto visível (imagem sem `alt`, comentários `<!-- wp:… -->`) não vão para a LLM. Se a resposta vier cortada pelo limite de tokens, o pedaço é dividido de novo.
- Respostas com aspas sem escape dentro das strings (ex.: `<img src="...">` copiado cru) são consertadas quando o número de itens bate.
- Espaços e quebras de linha do início e do fim de cada campo são preservados. Campos de **slug** passam por slugify. URLs, e-mails, números e shortcodes isolados não são enviados à LLM (dá para desligar isso).
- O botão **Testar conexão** nas configurações faz uma chamada real com textos de exemplo.

Os prompts são editáveis e aceitam os placeholders `{source}`, `{target}`, `{source_code}`, `{target_code}`, `{count}` e `{json}`. Os nomes de idioma enviados à LLM vêm do mapa *código → nome* nas configurações (ex.: `"pt-br": "Brazilian Portuguese"`).

## Velocidade

O tempo é dominado pela geração da LLM local. O que a extensão faz para reduzir:

- **Preenchimento progressivo**: cada lote é escrito na tela assim que volta. O indicador no editor mostra "lote x/y, N campos preenchidos" e o tempo decorrido.
- **Memória de tradução**: textos já traduzidos (termos de categorias e tags, CTAs, blocos repetidos do Elementor) são reaproveitados sem chamar a LLM, e textos repetidos no mesmo post vão uma vez só. Fica salva no navegador e pode ser limpa nas configurações.
- **Lotes em paralelo** (configuração "Lotes em paralelo"): só ajuda se o servidor atender requisições simultâneas, por exemplo o LM Studio com *Max Concurrent Predictions* maior que 1. Caso contrário, deixe em 1.

Outros ajustes que costumam pesar mais:
- **Modelos de "raciocínio"** (ex.: Gemma 4 com thinking, Qwen3, DeepSeek-R1) podem gastar milhares de tokens pensando antes de responder, ou nunca responder. Por padrão, a extensão pede ao servidor para não pensar (`chat_template_kwargs: {enable_thinking: false}` no formato OpenAI, `think: false` no Ollama). Nem todo servidor respeita isso: no LM Studio, desligue o raciocínio nas configurações do modelo. Se a resposta vier vazia mas o raciocínio listar as traduções no formato `N. "original" -> "tradução"` (comum no Gemma), a extensão as aproveita. Isso só acontece se todos os itens estiverem presentes e cada original citado for idêntico ao enviado; dá para desligar nas configurações. Se não der para aproveitar, o processo pausa com uma mensagem explicando, em vez de ficar repetindo. Mesmo aproveitando, cada chamada continua lenta: o ideal é desligar o raciocínio.
- **Parâmetros extras**: um objeto JSON mesclado no corpo da requisição (ex.: `{"reasoning_effort": "none"}`), para opções específicas do seu servidor.
- Aumente o tamanho do contexto do modelo no servidor: com 8k tokens, um lote grande mal cabe na resposta.
- Um "Lote: máx. caracteres" maior gera menos chamadas, se o contexto do modelo aguentar.
- Diminua a "Pausa entre ações".

## Popup

- Status, listagem, página, item atual e progresso dos lotes da LLM.
- **Pausar / Retomar / Tentar agora / Encerrar**.
- Fila de listagens, com o botão **+ Aba atual**.
- Com um editor de tradução aberto na aba: **Traduzir esta página (sem salvar)**, útil para testar o prompt/modelo.
- Lista de ignorados (com o motivo) e log.

## Dicas

- Deixe a aba do processo **visível** (de preferência numa janela só para ela). O Chrome reduz muito a velocidade dos timers de abas em segundo plano.
- Para revisar antes de salvar, desmarque **Salvar automaticamente**: a extensão preenche, pausa, você revisa e salva, e depois clica em **Retomar**.
- Se o seu WPML usar outros seletores para os botões, ajuste em **Seletores do editor (avançado)**.

## Publicação na Chrome Web Store

- [`store/LISTING.md`](store/LISTING.md): descrições nos três idiomas, justificativas das permissões, práticas de privacidade e o comando para gerar o ZIP.
- [`store/screenshots/`](store/screenshots/): capturas 1280×800 e bloco promocional 440×280 por idioma, gerados por `store/generate.js` a partir da extensão real.
- [`PRIVACY.md`](PRIVACY.md): política de privacidade (URL exigida pela loja).

## Testes

Teste de ponta a ponta com Playwright: carrega a extensão no Chromium e roda um processo completo contra um WordPress/WPML simulado (listagem paginada, editor clássico renderizado via JS, TinyMCE e jQuery falsos) e uma LLM falsa compatível com OpenAI.

```bash
npm install
npx playwright install chromium
npm test            # testes do cliente da LLM + ponta a ponta
npm run test:unit   # só os testes do cliente da LLM (rápido, sem navegador)
```

Cenários cobertos: 7 posts em 3 páginas, idiomas en/es, itens já traduzidos e em andamento, link para o ATE externo e link que abre o Gutenberg (ambos devem ser ignorados), um 503 na listagem, um erro 500 da LLM e pausar/retomar no meio do processo. Também são verificados os valores salvos: TinyMCE, slug, URL não enviada à LLM e o checkbox de concluído.

Variáveis: `WP_PORT` / `LLM_PORT` (padrão 8080/8081), `HEADED=1` para ver o navegador, `VERBOSE=1` para imprimir o log. `npm run mock` sobe só o mock, para testar a extensão manualmente em `http://127.0.0.1:8080/wp-admin/edit.php`.

## Estrutura

```
manifest.json
src/background.js       orquestrador (máquina de estados, retomada, backoff, watchdog)
src/llm.js              cliente da LLM (lotes, validação, parsing tolerante)
src/tm.js               memória de tradução
src/shared.js           configurações padrão e acesso às traduções da interface
src/i18n.js             tradução da interface (t, setLang, applyI18n)
src/locales/            textos da interface: pt-BR, en, es
_locales/               nome e descrição da extensão (Chrome Web Store)
src/help/               tutorial "Como instalar e usar"
src/content/content.js  leitura da listagem + automação do editor clássico
src/content/bridge.js   roda no contexto da página (TinyMCE / jQuery)
src/popup/              interface do ícone
src/options/            configurações
tests/e2e/              mock do WordPress/WPML/LLM e teste de ponta a ponta
tests/unit/             cliente da LLM e consistência das traduções
```
