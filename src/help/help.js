import { getSettings, setLang, getLang, applyI18n } from '../shared.js';

function render() {
  applyI18n();
  document.querySelectorAll('[data-lang]').forEach((b) => b.classList.toggle('active', b.dataset.lang === getLang()));
}

// Os botões só trocam o idioma desta página; o idioma da extensão fica nas configurações.
document.querySelectorAll('[data-lang]').forEach((b) =>
  b.addEventListener('click', () => {
    setLang(b.dataset.lang);
    render();
  })
);

document.getElementById('openSettings').addEventListener('click', (e) => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});

getSettings().then(render);
