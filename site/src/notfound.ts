import { html, setHtml } from './dom';
import { applyI18n, bindLangSwitch, getLang, onLang, t } from './i18n';
import type { View } from './router';
import { authShell } from './app/auth-shell';
import './styles/cab.css';

/** The 404 page uses the same one-column template as sign-in (system-site.md 3.3): one heading, one sentence, one filled button. */
const view: View = {
  mount(root) {
    root.className = 'app-root';
    const draw = (): void => {
      document.title = `${t('notfound.title')} | Qamqor`;
      setHtml(root, authShell(html`
        <h1 class="t-headline">${t('notfound.title')}</h1>
        <p class="t-body-l c-variant">${t('notfound.text')}</p>
        <a class="btn filled block" href="/">${t('notfound.home')}</a>`));
      bindLangSwitch(root);
      applyI18n(root);
      root.querySelectorAll<HTMLElement>('.lang-btn').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.setLang === getLang())));
    };
    draw();
    return onLang(draw);
  },
};
export const mount = view.mount;
