import { html, raw, type Safe } from '../dom';
import { t } from '../i18n';
import { icon } from '../ui/icons';

/**
 * The one template of every page outside the cabinet (system-site.md 3.3, "Вход"): a column of 400 in the middle, no picture,
 * the sign and the word Qamqor top left, the language top right, one heading, one or two fields, one filled button.
 * Used by sign-in, registration, password pages, invitation, the first-farm page and the load-failure page.
 */
export function langSeg(): Safe {
  return html`<div class="lang-switch on-light" role="group" aria-label="${t('a.auth.lang')}">${(['ru', 'kk', 'en'] as const).map((l) => html`<button type="button" class="lang-btn" lang="${l}" data-set-lang="${l}" data-lang-current="${l}">${l.toUpperCase()}</button>`)}</div>`;
}

export function authShell(inner: Safe, o: { lang?: boolean } = {}): Safe {
  return html`
    <a class="skip-link" href="#main">${t('a.skip')}</a>
    <div class="authpage">
      <header class="authtop">
        <a class="brandlink" href="/"><img src="/favicon.svg" width="32" height="32" alt="">Qamqor</a>
        ${o.lang === false ? '' : langSeg()}
      </header>
      <main id="main" class="auth" tabindex="-1">
        ${inner}
        <p class="t-body-m legal">${t('a.auth.tagline')}</p>
      </main>
    </div>`;
}

/** A banner row with a glyph, one message and optional quiet action (the retry button is wired by the caller). */
export function noteBanner(iconName: string, text: string, cls = ''): Safe {
  return html`<div class="banner ${cls}" role="status">${raw(icon(iconName, 24))}<span>${text}</span></div>`;
}
