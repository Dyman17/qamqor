import { $, html, raw, setHtml } from '../../dom';
import { t } from '../../i18n';
import { icon } from '../../ui/icons';
import { navigate } from '../../router';
import type { AppView } from '../app';
import { fmtAt } from '../common';
import { nowMs } from '../clock';
import { loadHerd } from '../paging';

/** /app/more: the phone's fourth tab. A real page (not a sheet) with the screens that do not fit the bottom bar. From 600 px the rail has them all. */
export const mount: AppView['mount'] = (el, ctx) => {
  if (window.matchMedia('(min-width: 600px)').matches) { void navigate('/app', { replace: true }); return; }
  ctx.setTitle(t('a.nav.short.more'));
  const row = (href: string, ic: string, key: string): ReturnType<typeof html> => html`<a class="row one link" href="${href}"><span class="lead">${raw(icon(ic, 24))}</span><span class="main t-body-l">${t(key as 'a.nav.fence')}</span><span class="trail">${raw(icon('caret-right', 20))}</span></a>`;
  setHtml(el, html`
    <div class="farmhead"><p class="t-title-m" data-farm-name>${ctx.farm.name}</p><p class="t-body-m c-variant state" id="more-conn" hidden></p></div>
    ${ctx.farms.length > 1 ? html`<div class="farmpick" style="padding:0 var(--margin) var(--s-2)"><label class="sr-only" for="farmsel">${t('a.nav.farm')}</label><select class="select" id="farmsel">${ctx.farms.map((f) => html`<option value="${f.id}" ${f.id === ctx.farm.id ? raw('selected') : ''}>${f.name}</option>`)}</select></div>` : ''}
    <div class="list">${row('/app/fence', 'polygon', 'a.nav.fence')}${row('/app/collars', 'broadcast', 'a.nav.collars')}${row('/app/collars/gateways', 'cell-tower', 'a.gw.title')}${row('/app/settings', 'gear-six', 'a.nav.settings')}</div>
    <div class="more-foot"><button type="button" class="btn text danger has-icon" id="more-logout">${raw(icon('sign-out', 20))}${t('a.nav.logout')}</button></div>`);
  $('#farmsel', el)?.addEventListener('change', (e) => { const v = (e.target as HTMLSelectElement).value; if (v !== ctx.farm.id) void ctx.switchFarm(v); });
  $('#more-logout', el)!.addEventListener('click', () => ctx.logout());
  // the connection line of the farm (system-site.md 3.2): the same two numbers as the map panel; no line when the herd cannot be read
  const conn = $('#more-conn', el)!;
  void loadHerd().then((animals) => {
    if (!conn.isConnected || !animals.length) return;
    const on = animals.filter((a) => a.status !== 'offline').length;
    conn.innerHTML = html`<span class="dot ${on < animals.length ? 'off' : ''}"></span><span>${t('a.conn.long', { on, all: animals.length })} · ${t('a.ov.updated', { time: fmtAt(nowMs(), ctx.farm.timezone) })}</span>`.s;
    conn.hidden = false;
  }).catch(() => undefined);
};
