# Chrome Web Store — material de publicação

Tudo que o painel do desenvolvedor da Chrome Web Store pede, pronto para colar.
O nome e a descrição curta vêm de `_locales/*/messages.json` (o pacote já os traz nos três idiomas);
a descrição detalhada e as imagens são preenchidas por idioma em **Store listing**.

| Item | Valor |
|---|---|
| Pacote | ZIP com `manifest.json`, `_locales/`, `icons/`, `src/` (sem `tests/`, `store/`, `node_modules/`) |
| Categoria | Ferramentas para desenvolvedores (Developer Tools) — alternativa: Produtividade (Productivity) |
| Idioma padrão | Inglês (`default_locale: "en"`) |
| Ícone da loja | `icons/icon128.png` (128×128) |
| Capturas (1280×800) | `store/screenshots/<idioma>/01-overview.png` … `04-guide.png` |
| Bloco promocional pequeno (440×280) | `store/screenshots/<idioma>/promo-440x280.png` |
| Site | https://github.com/Matheus2212/chrome-extension-wpml-autotranslate |
| Suporte | https://github.com/Matheus2212/chrome-extension-wpml-autotranslate/issues |
| Política de privacidade | https://github.com/Matheus2212/chrome-extension-wpml-autotranslate/blob/main/PRIVACY.md |

Para regerar as imagens depois de mudar a interface: `NODE_PATH=$(npm root -g) node store/generate.js`.

Para montar o ZIP:

```bash
zip -r wpml-auto-translate-1.1.0.zip manifest.json _locales icons src
```

---

## Descrição detalhada

### English

```
Create the missing WPML translations of your WordPress site automatically, using a language model (LLM) you choose: a local one such as LM Studio or Ollama, or any OpenAI-compatible API.

HOW IT WORKS
• Open a wp-admin listing (posts, pages, products or any post type) filtered by the source language.
• The extension goes through every row, opens each missing translation in the WPML classic translation editor, fills all fields with the LLM and saves.
• Then it returns to the listing, moves to the next page and continues with the next listing in the queue.

BUILT FOR LONG JOBS
• Resumes where it stopped: if the site, the network or the LLM fails, the job pauses with the cause and retries with backoff. Progress survives browser restarts.
• Posts that crash WordPress on save (HTTP 500) are skipped and listed, so the queue keeps moving.
• Clear errors for LLM problems (model not loaded, wrong token or URL, timeout) instead of silent failures.

TRANSLATION QUALITY AND SPEED
• Sends texts in batches with a JSON schema, keeps HTML, shortcodes and placeholders intact, and checks that the answer is aligned with the input.
• Translation memory: repeated texts are reused instead of sent again.
• Editable system and user prompts, language names, temperature, token limits and parallel batches.
• "Translate this page (without saving)" to try it in a single editor first.

PRIVACY
• Post texts are sent only to the LLM address you configure. No servers of our own, no analytics, no tracking.
• Settings, progress and translation memory stay in your browser.

REQUIREMENTS
• WordPress with WPML set to the Classic Translation Editor (the Advanced Translation Editor is not supported).
• A user who can translate in WPML, logged in in this browser.
• An LLM endpoint: LM Studio, Ollama, llama.cpp, vLLM or a remote OpenAI-compatible API.

Interface and step-by-step install guide in English, Portuguese and Spanish.

Open source: https://github.com/Matheus2212/chrome-extension-wpml-autotranslate

WPML is a trademark of its respective owner. This extension is an independent project and is not affiliated with or endorsed by WPML or OnTheGoSystems.
```

### Português (Brasil)

```
Crie automaticamente as traduções do WPML que faltam no seu site WordPress, usando uma LLM que você escolhe: local, como LM Studio ou Ollama, ou qualquer API compatível com OpenAI.

COMO FUNCIONA
• Abra uma listagem do wp-admin (posts, páginas, produtos ou qualquer tipo de post) filtrada pelo idioma de origem.
• A extensão percorre cada linha, abre cada tradução que falta no editor de tradução clássico do WPML, preenche todos os campos com a LLM e salva.
• Depois volta para a listagem, passa para a próxima página e segue para a próxima listagem da fila.

FEITA PARA PROCESSOS LONGOS
• Continua de onde parou: se o site, a rede ou a LLM falharem, o processo pausa com a causa e tenta de novo com espera progressiva. O progresso sobrevive ao fechamento do navegador.
• Posts que derrubam o WordPress ao salvar (HTTP 500) são ignorados e listados, e a fila segue.
• Erros claros para problemas da LLM (modelo não carregado, token ou URL errados, tempo esgotado), sem falhas silenciosas.

QUALIDADE E VELOCIDADE
• Envia os textos em lotes com schema JSON, preserva HTML, shortcodes e placeholders e confere se a resposta está alinhada com o que foi enviado.
• Memória de tradução: textos repetidos são reaproveitados em vez de reenviados.
• Prompts de sistema e de usuário editáveis, nomes dos idiomas, temperatura, limite de tokens e lotes em paralelo.
• "Traduzir esta página (sem salvar)" para testar primeiro em um único editor.

PRIVACIDADE
• Os textos dos posts vão somente para o endereço da LLM que você configurar. Sem servidores próprios, sem estatísticas, sem rastreamento.
• Configurações, progresso e memória de tradução ficam no seu navegador.

REQUISITOS
• WordPress com o WPML configurado no Editor de Tradução Clássico (o Editor de Tradução Avançado não é suportado).
• Um usuário que possa traduzir no WPML, logado neste navegador.
• Uma LLM: LM Studio, Ollama, llama.cpp, vLLM ou uma API remota compatível com OpenAI.

Interface e tutorial de instalação passo a passo em português, inglês e espanhol.

Código aberto: https://github.com/Matheus2212/chrome-extension-wpml-autotranslate

WPML é marca registrada do respectivo proprietário. Esta extensão é um projeto independente, sem vínculo com o WPML ou a OnTheGoSystems e sem endosso deles.
```

### Español

```
Crea automáticamente las traducciones de WPML que faltan en tu sitio WordPress, usando una LLM que tú eliges: local, como LM Studio u Ollama, o cualquier API compatible con OpenAI.

CÓMO FUNCIONA
• Abre un listado de wp-admin (entradas, páginas, productos o cualquier tipo de contenido) filtrado por el idioma de origen.
• La extensión recorre cada fila, abre cada traducción que falta en el editor de traducción clásico de WPML, completa todos los campos con la LLM y guarda.
• Después vuelve al listado, pasa a la página siguiente y continúa con el siguiente listado de la cola.

PENSADA PARA PROCESOS LARGOS
• Sigue donde se quedó: si el sitio, la red o la LLM fallan, el proceso se pausa indicando la causa y reintenta con espera progresiva. El progreso sobrevive al cierre del navegador.
• Las entradas que hacen fallar a WordPress al guardar (HTTP 500) se omiten y se listan, y la cola sigue.
• Errores claros para los problemas de la LLM (modelo no cargado, token o URL incorrectos, tiempo agotado), sin fallos silenciosos.

CALIDAD Y VELOCIDAD
• Envía los textos en lotes con esquema JSON, conserva HTML, shortcodes y marcadores y comprueba que la respuesta esté alineada con lo enviado.
• Memoria de traducción: los textos repetidos se reutilizan en lugar de reenviarse.
• Prompts de sistema y de usuario editables, nombres de idiomas, temperatura, límite de tokens y lotes en paralelo.
• "Traducir esta página (sin guardar)" para probar primero en un solo editor.

PRIVACIDAD
• Los textos de las entradas se envían solo a la dirección de la LLM que configures. Sin servidores propios, sin estadísticas, sin seguimiento.
• La configuración, el progreso y la memoria de traducción se quedan en tu navegador.

REQUISITOS
• WordPress con WPML configurado en el Editor de Traducción Clásico (el Editor de Traducción Avanzado no es compatible).
• Un usuario que pueda traducir en WPML, con la sesión iniciada en este navegador.
• Una LLM: LM Studio, Ollama, llama.cpp, vLLM o una API remota compatible con OpenAI.

Interfaz y guía de instalación paso a paso en español, inglés y portugués.

Código abierto: https://github.com/Matheus2212/chrome-extension-wpml-autotranslate

WPML es una marca registrada de su respectivo propietario. Esta extensión es un proyecto independiente, sin vínculo con WPML ni con OnTheGoSystems y sin su respaldo.
```

---

## Aba "Privacy practices" (em inglês, como o painel pede)

### Single purpose

```
Translates WordPress posts managed by the WPML plugin: it goes through wp-admin listings, opens each missing translation in the WPML classic translation editor, fills it using a language model endpoint configured by the user, and saves it.
```

### Justificativa de cada permissão

| Permissão | Justificativa |
|---|---|
| `storage` | Stores the user's settings, the job progress (queue, current page, counters, log) so the job can resume after failures or browser restarts, and the translation memory. |
| `unlimitedStorage` | The translation memory keeps every translated text so repeated strings are not sent to the LLM again; on large sites it can exceed the default 10 MB local storage quota. |
| `tabs` | Reads the URL of the active tab to add the current wp-admin listing to the queue, opens or reuses the tab where the job runs, navigates it between the listing and the translation editor, and detects when that tab is closed so the job can pause. |
| `alarms` | Schedules retries with backoff after a site or LLM failure and runs a watchdog that resumes or pauses the job if a page stops responding, since the service worker can be suspended between steps. |
| `webNavigation` | Detects page loads, redirects and network errors in the job tab, so the extension knows when the listing or the editor finished loading and can pause or retry when navigation fails. |
| Host permission `<all_urls>` | The extension works on any WordPress site the user administers, whose domain is not known in advance; content scripts run only on WordPress admin and login pages (`/wp-admin/`, `wp-login.php`), the latter to detect an expired session. It also sends the texts to the LLM endpoint the user types in the settings, which can be any address, including localhost (LM Studio, Ollama) or a remote API. |

### Remote code

```
No, I am not using remote code. All JavaScript is included in the package.
```

### Data usage

Marque:

- **Authentication information** — o token da LLM, se o usuário informar um. Fica só no navegador e é enviado apenas à URL da LLM configurada.
- **Website content** — os textos dos posts em tradução, enviados apenas à URL da LLM configurada pelo usuário.

E as três declarações:

- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

---

## Antes de enviar

- [ ] A URL da política de privacidade só funciona depois que `PRIVACY.md` estiver na `main`.
- [ ] O nome começa com "WPML", marca de terceiros. A loja pode recusar nomes que pareçam oficiais; se acontecer, use um nome como "Auto Translate for WPML (LLM)" em `_locales/*/messages.json`. O aviso de que o projeto é independente já está no fim das descrições.
- [ ] Testar o ZIP em um perfil limpo do Chrome (`chrome://extensions` → Carregar sem compactação) antes de enviar.
