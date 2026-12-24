# Privacy Policy — WPML Auto Translate (LLM)

_Last updated: December 24, 2026_

**English** · [Português](#política-de-privacidade) · [Español](#política-de-privacidad)

WPML Auto Translate (LLM) is a browser extension that translates the content of WordPress sites that use the WPML plugin, by sending texts to a language model (LLM) that **you** configure.

## What data the extension handles

- **Website content:** the texts of the posts and pages being translated, read from the WPML classic translation editor of the site you are logged in to.
- **Settings:** the LLM endpoint URL, model name, access token (if your LLM requires one), prompts and other options you enter.
- **Progress and translation memory:** the job state (queue, current page, counters, log) and previously translated texts, kept so the job can resume and repeated texts are not sent again.

## Where the data goes

- Post texts are sent **only** to the LLM endpoint URL you enter in the settings (for example, LM Studio on your own computer, or a remote API you choose). The access token is sent only to that same endpoint.
- Translations are written back into your WordPress site through your own logged-in session.
- Settings, progress and translation memory are stored **only in your browser** (`chrome.storage.local`). You can erase them at any time in the settings ("Clear translation memory", "Restore defaults") or by removing the extension.

## What the extension does not do

- It has no servers of its own and does not send data to the developer or to any third party other than the LLM endpoint you configure.
- It does not collect analytics, does not track browsing, and does not read pages other than the WordPress admin and login screens (`/wp-admin/`, `wp-login.php`).
- It does not sell or transfer data, and does not use it for any purpose other than translating your site.

The LLM provider you choose has its own privacy policy; if you use a remote API, review it before sending content.

## Contact

Questions or requests: open an issue at <https://github.com/Matheus2212/chrome-extension-wpml-autotranslate/issues>.

---

## Política de privacidade

_Última atualização: 24 de dezembro de 2026_

O WPML Auto Translate (LLM) é uma extensão de navegador que traduz o conteúdo de sites WordPress com o plugin WPML, enviando os textos para uma LLM que **você** configura.

**Dados tratados**
- **Conteúdo do site:** os textos dos posts e páginas em tradução, lidos do editor de tradução clássico do WPML do site em que você está logado.
- **Configurações:** URL da LLM, modelo, token de acesso (se a sua LLM exigir), prompts e demais opções.
- **Progresso e memória de tradução:** estado do processo (fila, página, contadores, log) e textos já traduzidos, para retomar o processo e não reenviar textos repetidos.

**Para onde os dados vão**
- Os textos são enviados **somente** para a URL da LLM informada nas configurações (por exemplo, o LM Studio no seu computador ou uma API remota escolhida por você). O token vai apenas para essa mesma URL.
- As traduções são gravadas no seu WordPress pela sua própria sessão.
- Configurações, progresso e memória ficam **apenas no seu navegador** (`chrome.storage.local`) e podem ser apagados nas configurações ou removendo a extensão.

**O que a extensão não faz:** não tem servidores próprios, não envia dados ao desenvolvedor nem a terceiros além da LLM configurada, não coleta estatísticas, não rastreia a navegação, não lê páginas além do painel e da tela de login do WordPress (`/wp-admin/`, `wp-login.php`) e não vende nem repassa dados.

O provedor de LLM escolhido tem a própria política de privacidade.

---

## Política de privacidad

_Última actualización: 24 de diciembre de 2026_

WPML Auto Translate (LLM) es una extensión de navegador que traduce el contenido de sitios WordPress con el plugin WPML, enviando los textos a una LLM que **tú** configuras.

**Datos tratados**
- **Contenido del sitio:** los textos de las entradas y páginas en traducción, leídos del editor de traducción clásico de WPML del sitio en el que has iniciado sesión.
- **Configuración:** URL de la LLM, modelo, token de acceso (si tu LLM lo requiere), prompts y demás opciones.
- **Progreso y memoria de traducción:** estado del proceso (cola, página, contadores, registro) y textos ya traducidos, para reanudar el proceso y no reenviar textos repetidos.

**A dónde van los datos**
- Los textos se envían **solo** a la URL de la LLM indicada en la configuración (por ejemplo, LM Studio en tu ordenador o una API remota que elijas). El token solo se envía a esa misma URL.
- Las traducciones se guardan en tu WordPress mediante tu propia sesión.
- La configuración, el progreso y la memoria se guardan **solo en tu navegador** (`chrome.storage.local`) y pueden borrarse en la configuración o eliminando la extensión.

**Lo que la extensión no hace:** no tiene servidores propios, no envía datos al desarrollador ni a terceros aparte de la LLM configurada, no recopila estadísticas, no rastrea la navegación, no lee páginas aparte del panel y de la pantalla de acceso de WordPress (`/wp-admin/`, `wp-login.php`) y no vende ni cede datos.

El proveedor de LLM elegido tiene su propia política de privacidad.
