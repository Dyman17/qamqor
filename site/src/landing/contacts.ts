import whatsapp from '@phosphor-icons/core/assets/regular/whatsapp-logo.svg?raw';
import telegram from '@phosphor-icons/core/assets/regular/telegram-logo.svg?raw';
import external from '@phosphor-icons/core/assets/regular/arrow-up-right.svg?raw';
import { html, raw } from '../dom';
import type { Lang } from '../i18n';

export const CONTACTS = {
  whatsapp: 'https://wa.me/77051841434',
  telegram: 'https://t.me/Dyman17',
  address: { ru: 'Актау, 33-16', en: 'Aktau, 33-16', kk: 'Ақтау, 33-16' } satisfies Record<Lang, string>,
};

function icon(svg: string, size: number) {
  return raw(svg.replace('<svg', `<svg width="${size}" height="${size}" aria-hidden="true" focusable="false" class="icon"`));
}

export function contactLink(service: 'whatsapp' | 'telegram', classes: string) {
  return html`<a class="${classes} contact-link" href="${CONTACTS[service]}" target="_blank" rel="noopener">
    ${icon(service === 'whatsapp' ? whatsapp : telegram, 24)}
    ${service === 'whatsapp' ? html`<span data-i18n="l.contacts.whatsapp"></span>`
      : html`<span data-i18n="l.contacts.telegram"></span>`}
    <span class="sr-only" data-i18n="l.contacts.newtab"></span>
    ${icon(external, 16)}
  </a>`;
}
