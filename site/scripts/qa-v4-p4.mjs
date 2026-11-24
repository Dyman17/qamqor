import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';
import { launch } from './cdp.mjs';
import { mockSource } from './qa-mock-api.mjs';

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:4173');
assert(['localhost', '127.0.0.1'].includes(base.hostname), 'Use a local Vite preview');
const out = process.argv[3] ?? fileURLToPath(new URL('../../docs/frontend/qa/site-v4/p4/', import.meta.url));
const mode = process.argv[4] ?? 'ui';
mkdirSync(out, { recursive: true });

const results = [];
async function check(name, run) {
  try {
    await run();
    results.push({ name, ok: true });
    console.log('PASS', name);
  } catch (error) {
    results.push({ name, ok: false, detail: error.message });
    console.log('FAIL', name, error.message);
  }
}

const widths = [320, 375, 768, 1024, 1280, 1440];
const languages = ['kk', 'ru', 'en'];
const captions = {
  kk: 'Иллюстрацияны ЖИ жасаған',
  ru: 'Иллюстрация создана ИИ',
  en: 'AI-generated illustration',
};
const target = (route) => new URL(route, base).href;
const shown = (page, selector) => page.waitForSelector(selector, { visible: true, timeout: 5000 });
async function go(page, route, ready) {
  await page.goto(target(route), { waitUntil: 'domcontentloaded' });
  await shown(page, ready);
}
async function click(page, selector) {
  await shown(page, selector);
  await page.waitForFunction((sel) => !document.querySelector(sel)?.disabled, {}, selector);
  await page.focus(selector);
  await page.keyboard.press('Enter');
}
async function fill(page, selector, value) {
  await page.$eval(selector, (el, text) => { el.value = text; el.dispatchEvent(new Event('input', { bubbles: true })); }, value);
}
async function calls(page, method, path) {
  return page.evaluate((m, p) => window.__mock.requests.filter((r) => r.method === m && r.path === p), method, path);
}
async function fits(page) {
  const size = await page.evaluate(() => ({
    viewport: innerWidth,
    document: document.documentElement.scrollWidth,
    table: [...document.querySelectorAll('.collars-table-wrap')].every((el) => el.scrollWidth <= el.clientWidth),
  }));
  assert(size.document <= size.viewport && size.table, JSON.stringify(size));
}
async function shot(page, name) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(out, name + '.jpg'), type: 'jpeg', fullPage: true, quality: 72 });
}
async function browserChecks() {
  const chrome = await launch(0);
  let browser;
  try {
    browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:' + chrome.port, defaultViewport: null });
    async function withPage(lang, options, run) {
      const context = await browser.createBrowserContext();
      try {
        const page = await context.newPage();
        const cdp = await page.createCDPSession();
        await cdp.send('Network.enable');
        await cdp.send('Network.setBlockedURLs', { urls: ['*/api/v1/*'] });
        const errors = [];
        page.on('pageerror', (error) => errors.push(error.message));
        page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
        await page.evaluateOnNewDocument(mockSource());
        await page.evaluateOnNewDocument(({ app, role, lang }) => {
          window.__mock.p4 = true;
          window.__mock.role = role;
          localStorage.setItem('qamqor.lang', lang);
          if (app) {
            sessionStorage.setItem('qamqor.token', 'mock-token');
            sessionStorage.setItem('qamqor.farm', 'farm1');
          }
        }, { lang, app: true, role: 'OWNER', ...options });
        await page.setViewport({ width: 320, height: 844 });
        await run(page);
        assert.deepEqual(errors, [], 'Browser console and page errors');
      } finally {
        await context.close();
      }
    }

    await check('Alerts: All, Active, Resolved, type filter, severity, read-all, acknowledge and resolve', () => withPage('ru', {}, async (page) => {
      await go(page, '/app/alerts', '[data-id=al1]');
      const rowIds = () => page.$$eval('.alert-card', (rows) => rows.map((row) => row.dataset.id));
      assert.deepEqual(await rowIds(), ['al1', 'al2']);
      await click(page, '[data-status=""]');
      await shown(page, '[data-id=al4]');
      assert.deepEqual(await rowIds(), ['al1', 'al2', 'al3', 'al4']);
      for (const [id, icon] of [['al1', 'warning-circle'], ['al2', 'warning'], ['al3', 'info']]) {
        await shown(page, `[data-id=${id}] .severity-${icon}`);
        await shown(page, `[data-id=${id}] time`);
      }
      await page.select('#al-type', 'DEVICE_OFFLINE');
      await page.waitForFunction(() => document.querySelectorAll('.alert-card').length === 1);
      assert.deepEqual(await rowIds(), ['al2']);
      await page.select('#al-type', '');
      await shown(page, '[data-id=al1].unread');
      await click(page, '#read-all');
      await shown(page, '[data-id=al1]:not(.unread)');
      assert.equal((await calls(page, 'POST', '/alerts/read-all')).length, 1);
      await click(page, '[data-id=al1] [data-set=ACKNOWLEDGED]');
      await page.waitForSelector('[data-id=al1] [data-set=ACKNOWLEDGED]', { hidden: true });
      await click(page, '[data-status=ACKNOWLEDGED]');
      await shown(page, '[data-id=al1]');
      assert.ok((await rowIds()).includes('al1'), 'acknowledged filter isolates the acknowledged alert');
      await click(page, '[data-status=""]');
      await shown(page, '[data-id=al1] [data-set=RESOLVED]');
      await click(page, '[data-id=al1] [data-set=RESOLVED]');
      await page.waitForSelector('[data-id=al1] [data-set=RESOLVED]', { hidden: true });
      assert.deepEqual((await calls(page, 'PATCH', '/alerts/al1/status')).map((r) => r.body.status), ['ACKNOWLEDGED', 'RESOLVED']);
      await click(page, '[data-status=RESOLVED]');
      await shown(page, '[data-id=al4]');
      assert.deepEqual(await rowIds(), ['al1', 'al4']);
      await click(page, '[data-status=ACTIVE]');
      await shown(page, '[data-id=al2]');
      assert.deepEqual(await rowIds(), ['al2']);
      await page.evaluate(() => window.dispatchEvent(new Event('offline')));
      await shown(page, 'body.is-offline [data-id=al2] [data-set=RESOLVED]:disabled');
      assert.equal(await page.$eval('#read-all', (button) => button.disabled), true);
      await page.evaluate(() => {
        window.dispatchEvent(new Event('online'));
        window.__mock.fail = '/alerts';
      });
      await click(page, '[data-status=""]');
      await shown(page, '.skeleton-list');
      await shown(page, '#retry');
      await page.evaluate(() => { window.__mock.fail = null; window.__mock.empty = true; });
      await click(page, '#retry');
      await shown(page, '.alert-empty .icon');
      await fits(page);
    }));

    await check('K3: list, assignment, unassignment, three queued signals, rotation and deletion', () => withPage('kk', {}, async (page) => {
      await go(page, '/app/collars', '.collars-cards');
      await click(page, '.collars-cards a[href="/app/collars/COLLAR-09"]');
      await shown(page, '#pick');
      await page.select('#pick', 'a3');
      await click(page, '#assign');
      await shown(page, '#unassign');
      assert.equal(await page.$eval('.collar-detail a[href="/app/herd/a3"]', (a) => a.pathname), '/app/herd/a3');
      await click(page, '#unassign');
      await shown(page, '#pick');
      assert.deepEqual((await calls(page, 'PATCH', '/devices/COLLAR-09')).map((r) => r.body.animalId), ['a3', null]);
      for (const button of ['#t-spk', '#t-buz', '#t-vib']) {
        await click(page, button);
        await page.waitForSelector(button + '[aria-busy=true]', { hidden: true });
        await shown(page, '#queued');
        assert(await page.$eval('#queued', (el) => el.textContent.trim()));
      }
      assert.deepEqual((await calls(page, 'POST', '/devices/COLLAR-09/test-signal')).map((r) => r.body.signal), ['SPEAKER', 'BUZZER', 'VIBRATION']);
      await fits(page);
      await click(page, '#rotate');
      await fill(page, '[role=dialog] input', 'COLLAR-09');
      await click(page, '[role=dialog] .btn-danger');
      await shown(page, '#v-secret');
      await click(page, '#toggle');
      assert(!(await page.$eval('#v-secret', (el) => el.textContent)).includes('p4-test-credential'));
      await page.focus('#saved');
      await page.keyboard.press('Space');
      await click(page, '#next');
      await shown(page, '#live');
      await fits(page);
      // Reload the deep link before deleting the unassigned device.
      await go(page, '/app/collars/COLLAR-09', '#remove');
      await click(page, '#remove');
      await fill(page, '[role=dialog] input', 'COLLAR-09');
      await click(page, '[role=dialog] .btn-danger');
      await shown(page, '.collars-cards');
      assert.equal(await page.$('.collars-cards a[href="/app/collars/COLLAR-09"]'), null);
      assert.equal((await calls(page, 'DELETE', '/devices/COLLAR-09')).length, 1);
    }));

    await check('K3/K4 and settings worker permissions', () => withPage('en', { role: 'WORKER' }, async (page) => {
      await go(page, '/app/collars/COLLAR-01', '#t-spk');
      assert.equal(await page.$('#remove, #rotate'), null);
      assert.match(await page.$eval('.collar-detail .kv', (details) => details.textContent), /1\.2\.3/);
      await fits(page);
      await go(page, '/app/collars', '.collars-cards');
      assert.equal(await page.$('#page-actions a[href="/app/collars/connect"]'), null);
      await go(page, '/app/collars/connect', '.state-block');
      assert.equal(await page.$('#create'), null);
      await go(page, '/app/settings?tab=data', '[data-mode=REAL]');
      assert(await page.$$eval('[data-mode]', (buttons) => buttons.every((button) => button.disabled)));
      assert.equal(await page.$('[data-tab=people], [data-tab=signals]'), null);
    }));

    await check('K4: primary action, validation, conflict, wait guard, polling and first contact', () => withPage('ru', {}, async (page) => {
      await go(page, '/app/collars', '.collars-cards');
      await click(page, '#page-actions a.btn-primary[href="/app/collars/connect"]');
      await shown(page, '#did');
      await fill(page, '#did', '1234');
      await click(page, '#create');
      await shown(page, '#did-err');
      assert.equal((await calls(page, 'POST', '/devices')).length, 0);
      await fill(page, '#did', '11111111');
      await click(page, '#create');
      await shown(page, '#f1-err');
      assert.match(await page.$eval('#f1-err', (el) => el.textContent), /код/i);
      await fill(page, '#did', '12345678');
      await click(page, '#create');
      await shown(page, '#live .pulse-dot');
      assert.match(await page.$eval('.step-text', (el) => el.textContent), /2.*2/);
      await fits(page);
      await shot(page, 'connect-wait-320-ru');
      await click(page, '.bottom-nav a[href="/app/herd"]');
      await shown(page, '.modal[role=dialog]');
      await page.keyboard.press('Escape');
      await page.waitForSelector('.modal[role=dialog]', { hidden: true });
      assert.equal(new URL(page.url()).pathname, '/app/collars/connect');
      await page.waitForFunction(() => window.__mock.requests.some((r) => r.path === '/devices/QAM-12345678'));
      await page.waitForSelector('#s3-actions a[href="/app/collars/QAM-12345678"]', { timeout: 15000 });
      assert((await calls(page, 'GET', '/devices/QAM-12345678')).length >= 2, 'Expected the initial and retry polls for QAM-12345678');
      await page.select('#bind-an', 'a3');
      await click(page, '#bind-go');
      await shown(page, '#s3-actions [role=status]');
      assert.equal((await calls(page, 'PATCH', '/devices/QAM-12345678')).at(-1).body.animalId, 'a3');
      await click(page, '#s3-actions a[href="/app/collars/QAM-12345678"]');
      await shown(page, '#unassign');
      await click(page, '.collar-back');
      await shown(page, '.collars-cards');
      await click(page, '#btn-toggle-add');
      await shown(page, '#collar-code-input');
      await fill(page, '#collar-code-input', '99887766');
      await click(page, '#btn-submit-code');
      await shown(page, '.collars-cards a[href="/app/collars/QAM-99887766"]');
    }));

    await check('K4: 15-minute timeout stops waiting and retry resumes it', () => withPage('en', {}, async (page) => {
      await go(page, '/app/collars/connect', '#did');
      await fill(page, '#did', '22334455');
      await click(page, '#create');
      await shown(page, '#live .pulse-dot');
      await page.evaluate(() => {
        const now = Date.now.bind(Date);
        Date.now = () => now() + 15 * 60_000;
      });
      await shown(page, '#again');
      assert.equal((await calls(page, 'GET', '/devices/QAM-22334455')).length, 1);
      await click(page, '#again');
      await shown(page, '#live .pulse-dot');
      await page.waitForSelector('#s3-actions a[href="/app/collars/QAM-22334455"]');
    }));

    await check('Settings: groups open and K1 switches Real → Manual → Auto → Real', () => withPage('kk', {}, async (page) => {
      await go(page, '/app/settings', '#ff');
      for (const [tab, field] of [['people', '#inv'], ['signals', '#sl'], ['data', '[data-mode=REAL]']]) {
        await click(page, `[data-tab=${tab}]`);
        await shown(page, field);
        await shown(page, `[data-tab=${tab}][aria-current=true]`);
      }
      await click(page, '[data-mode=MANUAL]');
      await shown(page, '[data-mode=MANUAL][aria-pressed=true]');
      await click(page, '[data-mode=AUTO]');
      await shown(page, '[data-mode=AUTO][aria-pressed=true]');
      await shown(page, '.settings-danger #btn-reset-sim.btn-danger');
      await fits(page);
      await click(page, '[data-mode=REAL]');
      await click(page, '[role=dialog] .btn-danger');
      await shown(page, '[data-mode=REAL][aria-pressed=true]');
      await click(page, '[data-tab=account]');
      await shown(page, '#out');
    }));

    for (const lang of languages) {
      await withPage(lang, {}, async (page) => {
        const screens = [
          ['alerts', '/app/alerts', '[data-id=al1]'],
          ['collars', '/app/collars', '.collars-list .rule'],
          ['collar', '/app/collars/COLLAR-01', '#t-spk'],
          ['connect', '/app/collars/connect', '#did'],
          ['farm', '/app/settings', '#ff'],
          ['members', '/app/settings?tab=people', '#inv'],
          ['signals', '/app/settings?tab=signals', '#sl'],
          ['data-mode', '/app/settings?tab=data', '[data-mode=REAL]'],
        ];
        for (const [name, route, ready] of screens) {
          await go(page, route, ready);
          for (const width of widths) await check(`${name} ${lang} ${width}`, async () => {
            await page.setViewport({ width, height: 844 });
            await fits(page);
            assert.equal(await page.evaluate(() => document.documentElement.lang), lang);
            assert.equal(await page.$('a[href="/app/reports"], a[href="/app/chat"], a[href="/app/assistant"]'), null);
            if (name === 'members') assert(await page.$('[data-remove].btn-danger, [data-revoke].btn-danger'));
            if (lang === 'kk' && [375, 1440].includes(width)) await shot(page, `${name}-${width}-${lang}`);
          });
        }
      });
      for (const route of ['/login', '/register']) await withPage(lang, { app: false }, async (page) => {
        await go(page, route, '#email');
        for (const width of [...widths, 899, 900]) await check(`${route} ${lang} ${width}`, async () => {
          await page.setViewport({ width, height: 844 });
          await fits(page);
          assert.equal(await page.$eval('.auth-side', (el) => el.getClientRects().length > 0), width >= 900);
          if (width >= 900) {
            assert.equal(await page.$eval('.auth-side figcaption', (el) => el.textContent.trim()), captions[lang]);
            await page.waitForFunction(() => {
              const img = document.querySelector('.auth-side img');
              return img?.naturalWidth > 0 && img.currentSrc.includes('/img/project-cow-');
            }, { timeout: 5000 });
          }
          if (lang === 'kk' && [375, 1440].includes(width)) await shot(page, `${route.slice(1)}-${width}-${lang}`);
        });
      });
    }
  } finally {
    await browser?.disconnect();
    await chrome.close();
  }
}

async function audits() {
  assert(process.env.LIGHTHOUSE_MODULE, 'Set LIGHTHOUSE_MODULE to Lighthouse core/index.js');
  const { default: lighthouse } = await import(pathToFileURL(process.env.LIGHTHOUSE_MODULE).href);
  const rows = [];
  for (const route of ['/', '/login']) {
    for (let run = 1; run <= 3; run++) {
      const chrome = await launch(0);
      try {
        const { lhr } = await lighthouse(target(route), {
          port: chrome.port, logLevel: 'error',
          onlyCategories: route === '/' ? ['performance', 'accessibility'] : ['accessibility'],
        });
        assert(!lhr.runtimeError, lhr.runtimeError?.message);
        const row = {
          route, run, version: lhr.lighthouseVersion,
          performance: lhr.categories.performance?.score == null ? null : Math.round(lhr.categories.performance.score * 100),
          accessibility: Math.round(lhr.categories.accessibility.score * 100),
          lcpMs: lhr.audits['largest-contentful-paint']?.numericValue,
          failed: lhr.categories.accessibility.auditRefs.map(({ id }) => lhr.audits[id]).filter((audit) => audit.score === 0).map(({ id, details }) => ({ id, items: details?.items })),
        };
        rows.push(row);
        console.log(JSON.stringify(row));
      } finally {
        await chrome.close();
      }
    }
  }
  writeFileSync(join(out, 'lighthouse.json'), JSON.stringify(rows, null, 2) + '\n');
  const median = (route, key) => rows.filter((r) => r.route === route).map((r) => r[key]).sort((a, b) => a - b)[1];
  await check('Landing Lighthouse mobile Performance ≥ 90', () => assert(median('/', 'performance') >= 90));
  await check('Landing Lighthouse mobile Accessibility = 100', () => assert.equal(median('/', 'accessibility'), 100));
  await check('Login Lighthouse mobile Accessibility ≥ 95', () => assert(median('/login', 'accessibility') >= 95));
}

try {
  if (mode === 'ui') await browserChecks();
  else if (mode === 'lh') await audits();
  else throw new Error('Select ui or lh');
} catch (error) {
  await check(mode + ' setup', () => { throw error; });
} finally {
  writeFileSync(join(out, mode === 'ui' ? 'results.json' : 'lighthouse-results.json'), JSON.stringify(results, null, 2) + '\n');
  const failed = results.filter((result) => !result.ok).length;
  console.log(`${results.length - failed}/${results.length} checks passed`);
  if (failed) process.exitCode = 1;
}
