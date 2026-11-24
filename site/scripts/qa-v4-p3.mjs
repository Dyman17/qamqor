import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';
import { launch } from './cdp.mjs';

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:4173');
assert(['localhost', '127.0.0.1'].includes(base.hostname), 'Use a local Vite preview');
const out = process.argv[3] ?? fileURLToPath(new URL('../../docs/frontend/qa/site-v4/p3/', import.meta.url));
const mode = process.argv[4] ?? 'all';
mkdirSync(out, { recursive: true });

const runUi = mode === 'all' || mode === 'ui' || mode === 'stage';
let browser;
const wa = 'https://wa.me/77051841434';
const tg = 'https://t.me/Dyman17';
const heavy = /\/(?:assets\/stage-[^/]+\.js|models\/qamqor\.glb)$/;
const langKey = 'qamqor.lang';
const results = [];
let failures = 0;

async function withBrowser(run) {
  const chrome = await launch(0);
  try {
    browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:' + chrome.port });
    await run();
  } finally {
    await browser?.disconnect();
    browser = undefined;
    await chrome.close();
  }
}

function landingKeys() {
  const path = 'site/src/landing/';
  const repo = fileURLToPath(new URL('../../', import.meta.url));
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
  const keys = files => new Set(files.flatMap(source => source.match(/\bl\.[a-z0-9]+(?:\.[a-z0-9]+)*/g) ?? []));
  const before = keys(git('ls-tree', '--name-only', '-r', 'HEAD', path).trim().split(/\r?\n/)
    .filter(file => file.endsWith('.ts')).map(file => git('show', `HEAD:${file}`)));
  const now = keys(readdirSync(join(repo, path)).filter(file => file.endsWith('.ts'))
    .map(file => readFileSync(join(repo, path, file), 'utf8')));
  const missing = [...before].filter(key => !now.has(key));
  assert.deepEqual(missing, []);
  return `${before.size} at HEAD, ${now.size} now, ${missing.length} missing`;
}

async function check(name, run) {
  try {
    const detail = await run();
    results.push({ name, ok: true, detail });
    console.log('PASS', name, detail ?? '');
  } catch (error) {
    results.push({ name, ok: false, detail: error.message });
    failures++;
    console.error('FAIL', name, error.message);
  }
}

async function landing(width, lang, {
  reduced = false, touch = width < 1024, noWebGL = false, saveData = false,
  forcedMotion = false, height = width < 768 ? 844 : 1000, hash = '', noLcp = false,
} = {}) {
  const page = await browser.newPage();
  try {
    await page.setViewport({ width, height, isMobile: touch, hasTouch: touch });
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }]);
    const requests = [];
    page.on('request', request => requests.push(new URL(request.url()).pathname));
    await page.evaluateOnNewDocument((key, value, withoutWebGL, saving, forceMotion, withoutLcp) => {
      localStorage.setItem(key, value);
      if (forceMotion) {
        localStorage.setItem('qamqor.motion', 'on');
        if (navigator.connection) {
          Object.defineProperty(navigator.connection, 'effectiveType', { value: '4g' });
        }
      }
      new PerformanceObserver(list => {
        for (const entry of list.getEntries()) {
          if (entry.identifier === 'landing-hero') window.qaHeroPaint = entry.renderTime;
        }
      }).observe({ type: 'element', buffered: true });
      window.qaLcp = [];
      const lcpType = 'largest-contentful-paint';
      if (withoutLcp) {
        Object.defineProperty(PerformanceObserver, 'supportedEntryTypes', {
          value: PerformanceObserver.supportedEntryTypes.filter(type => type !== lcpType),
        });
      } else {
        new PerformanceObserver(list => {
          window.qaLcp.push(...list.getEntries().map(entry => ({
            paint: entry.startTime, observed: performance.now(), url: entry.url,
          })));
        }).observe({ type: lcpType, buffered: true });
      }
      addEventListener('load', () => { window.qaLoad = performance.now(); }, { once: true });
      addEventListener('keydown', event => {
        if (event.isTrusted) window.qaFirstInput ??= performance.now();
      }, { capture: true });
      if (withoutWebGL) {
        const original = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (type, ...args) {
          return type.startsWith('webgl') ? null : original.call(this, type, ...args);
        };
      }
      if (saving) Object.defineProperty(navigator.connection, 'saveData', { value: true });
    }, langKey, lang, noWebGL, saveData, forcedMotion, noLcp);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await page.goto(new URL(hash || base.href, base).href, { waitUntil: 'load' });
    await page.waitForSelector('.landing main');
    await page.evaluate(() => document.fonts.ready);
    return { page, errors, requests };
  } catch (error) {
    await page.close();
    throw error;
  }
}

async function shots(page, width, lang) {
  const name = `landing-${width}-${lang}`;
  const desktop = width === 1440 && lang !== 'en';
  if (desktop || (lang === 'kk' && [375, 768].includes(width))) {
    await page.screenshot({ path: join(out, name + '.png') });
  }
  if (desktop) {
    // Show all six scenes on the full-page capture using the accessible poster layout.
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    await page.waitForSelector('.landing[data-layout="static"]');
    await page.evaluate(async () => {
      const images = [...document.images].filter(image => image.getClientRects().length);
      await Promise.allSettled(images.map(image => {
        image.loading = 'eager';
        if (image.dataset.nearSrcset) image.srcset = image.dataset.nearSrcset;
        if (image.dataset.nearSrc) image.src = image.dataset.nearSrc;
        return image.decode();
      }));
    });
    const session = await page.createCDPSession();
    try {
      const { cssContentSize: { width, height } } = await session.send('Page.getLayoutMetrics');
      const { data } = await session.send('Page.captureScreenshot', {
        format: 'jpeg', quality: 70, captureBeyondViewport: true,
        clip: { x: 0, y: 0, width, height, scale: 0.5 },
      });
      writeFileSync(join(out, name + '-full.jpg'), Buffer.from(data, 'base64'));
    } finally { await session.detach(); }
    if (lang === 'ru') {
      const contacts = await page.$('#contacts');
      await contacts.screenshot({ path: join(out, 'contacts-1440-ru.png') });
    }
  }
}

async function menuCheck(width) {
  const { page } = await landing(width, 'kk', { reduced: true });
  try {
    await page.click('#menu-btn');
    assert(await page.$('#menu[role="dialog"][aria-modal="true"]:not([hidden])'));
    assert(await page.evaluate(() => document.activeElement.matches('.menu-close') && document.querySelector('main').inert));
    await page.keyboard.down('Shift');
    await page.keyboard.press('Tab');
    await page.keyboard.up('Shift');
    assert(await page.evaluate(() => document.activeElement === document.querySelector('#menu .lang-btn:last-child')));
    await page.keyboard.press('Tab');
    assert(await page.evaluate(() => document.activeElement.matches('.menu-close')));
    await page.screenshot({ path: join(out, `landing-${width}-kk-menu.png`) });
    await page.keyboard.press('Escape');
    assert(await page.evaluate(() => document.activeElement.id === 'menu-btn' &&
      document.querySelector('#menu').hidden && !document.querySelector('main').inert));
    await page.click('#menu-btn');
    await page.click('#menu a[href="#contacts"]');
    await page.waitForFunction(() => location.hash === '#contacts' && document.querySelector('#menu').hidden);
  } finally { await page.close(); }
}

async function kazakhFontCheck() {
  const { page } = await landing(375, 'kk', { reduced: true });
  try {
    await page.evaluate(async () => {
      const probe = document.createElement('div');
      probe.id = 'font-probe';
      probe.style.cssText = 'position:fixed; inset:var(--hh) 0 auto; z-index:100; padding:var(--space-4); background:var(--surface-0); color:var(--ink)';
      for (const weight of [400, 600, 700]) {
        const row = document.createElement('p');
        row.textContent = 'Ә Ғ Қ Ң Ө Ұ Ү Һ І / ә ғ қ ң ө ұ ү һ і';
        row.style.cssText = `font: ${weight} var(--fs-body)/var(--lh-body) ${getComputedStyle(document.querySelector('.hero-wordmark')).fontFamily}`;
        probe.append(row);
      }
      document.body.append(probe);
      await document.fonts.ready;
    });
    const session = await page.createCDPSession();
    await session.send('DOM.enable');
    await session.send('CSS.enable');
    const { root } = await session.send('DOM.getDocument');
    const { nodeIds } = await session.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: '#font-probe p' });
    assert.equal(nodeIds.length, 3);
    for (const nodeId of nodeIds) {
      const { fonts } = await session.send('CSS.getPlatformFontsForNode', { nodeId });
      assert(fonts.some(font => font.isCustomFont && font.familyName.startsWith('Inter') && font.glyphCount >= 18), JSON.stringify(fonts));
      assert(fonts.every(font => font.isCustomFont && font.familyName.startsWith('Inter')), JSON.stringify(fonts));
    }
    await (await page.$('#font-probe')).screenshot({ path: join(out, 'kazakh-inter.png') });
  } finally { await page.close(); }
}

async function posterCheck(name, width, options) {
  await check(name, async () => {
    const { page, errors } = await landing(width, 'kk', options);
    try {
      await page.evaluate(() => document.getElementById('stage').scrollIntoView({ behavior: 'instant' }));
      await page.waitForSelector('.landing[data-layout="static"]');
      await page.evaluate(async () => {
        for (const image of document.querySelectorAll('.scene-static-img')) {
          image.scrollIntoView({ behavior: 'instant', block: 'center' });
          const until = performance.now() + 2000;
          while (!image.currentSrc && performance.now() < until) {
            await new Promise(resolve => requestAnimationFrame(resolve));
          }
          if (image.currentSrc) await image.decode();
        }
      });
      const state = await page.evaluate(() => {
        const posters = [...document.querySelectorAll('.scene-static-img')];
        return { posters: posters.filter(image => image.getClientRects().length && image.naturalWidth).length,
          stagePosition: getComputedStyle(document.getElementById('stage-sticky')).position,
          dotfield: getComputedStyle(document.querySelector('.dotfield')).display,
          effects: document.querySelector('.landing').dataset.effects,
          reveal: document.documentElement.classList.contains('js-motion'),
          requests: performance.getEntriesByType('resource').map(entry => new URL(entry.name).pathname) };
      });
      assert.equal(state.posters, 6);
      assert.equal(state.stagePosition, 'static');
      if (!options.noWebGL) {
        assert.equal(state.dotfield, 'none');
        assert.equal(state.effects, 'off');
        assert.equal(state.reveal, false);
      }
      assert(!state.requests.some(url => heavy.test(url)), 'found stage JS or GLB in poster mode');
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  });
}

async function stageCheck() {
  // Keep the storyboard active under Chrome's software renderer, even if it lowers rendering quality.
  const { page, errors, requests } = await landing(1440, 'ru', { forcedMotion: true });
  try {
    await page.waitForFunction(() => window.qaHeroPaint &&
      performance.getEntriesByName('first-contentful-paint').length);
    const initial = await page.evaluate(() => ({
      fcp: performance.getEntriesByName('first-contentful-paint')[0].startTime,
      heroPaint: window.qaHeroPaint,
    }));
    assert(!requests.some(url => heavy.test(url)), 'heavy requests on the initial screen');
    // Make room to test the far side of the approach threshold even on a tall desktop viewport.
    await page.evaluate(async () => {
      const stage = document.getElementById('stage');
      const spacer = document.createElement('div');
      spacer.style.height = '300vh';
      stage.before(spacer);
      await new Promise(resolve => {
        const observer = new IntersectionObserver(([entry]) => {
          if (entry.isIntersecting) return;
          observer.disconnect();
          resolve();
        }, { rootMargin: `${Math.round(innerHeight * 1.5)}px 0px` });
        observer.observe(stage);
      });
      scrollTo({ top: 80, behavior: 'instant' });
      await new Promise(resolve => requestIdleCallback(resolve));
    });
    await page.waitForFunction(() => performance.getEntriesByName('landing-lcp-finalized', 'mark').length);
    assert(!requests.some(url => heavy.test(url)), 'heavy requests after LCP while the storyboard is far away');
    await page.evaluate(() => scrollTo({ top: document.getElementById('stage').getBoundingClientRect().top + scrollY - 2 * innerHeight, behavior: 'instant' }));
    await page.waitForFunction(() => performance.getEntriesByType('resource').some(entry => entry.name.endsWith('/models/qamqor.glb')))
      .catch(async error => {
        const state = await page.evaluate(() => ({
          hidden: document.hidden, layout: document.getElementById('root').dataset.layout,
          motion: document.documentElement.dataset.motion, memory: navigator.deviceMemory,
          connection: navigator.connection?.effectiveType, reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
          coarse: matchMedia('(pointer: coarse)').matches,
          gate: performance.getEntriesByName('landing-lcp-finalized', 'mark').map(mark => mark.toJSON()),
        }));
        throw new Error(`${error.message}; ${JSON.stringify({ ...state, heavy: requests.filter(url => heavy.test(url)) })}`);
      });
    assert.equal(await page.$('.stage-fig[data-live="1"]'), null, '3D rendered outside the visible area');
    await page.evaluate(() => scrollTo({ top: Math.ceil(document.getElementById('stage').getBoundingClientRect().top + scrollY), behavior: 'instant' }));
    await page.waitForFunction(() => document.getElementById('stage-fig').dataset.live === '1', { timeout: 20000 });
    const requested = await page.evaluate(() => performance.getEntriesByType('resource').map(({ name, startTime }) => ({
      url: new URL(name).pathname, startTime,
    })));
    const stage = requested.filter(({ url }) => heavy.test(url));
    assert.equal(stage.length, 2);
    assert(initial.heroPaint > 0, 'hero paint timestamp missing');
    assert(stage.every(({ startTime }) => startTime > initial.fcp && startTime > initial.heroPaint), 'heavy requests before the hero painted');
    await page.waitForSelector('.landing[data-rail="on"] .rail a');
    for (const scene of [2, 3, 4, 5, 6, 1]) {
      await page.$eval(`.rail a[data-scene-link="${scene}"]`, link => {
        link.focus({ preventScroll: true });
        if (document.activeElement !== link) throw new Error('scene navigation link did not receive focus');
        window.qaScrollEnded = false;
        document.addEventListener('scrollend', () => { window.qaScrollEnded = true; }, { once: true });
      });
      await page.keyboard.press('Enter');
      await page.waitForSelector(`.scene-${scene}[data-active="1"]`);
      await page.waitForFunction(() => window.qaScrollEnded);
      if (scene === 2) await page.screenshot({ path: join(out, 'storyboard-1440-ru.png') });
    }
    await page.evaluate(() => document.getElementById('stage-canvas').getContext('webgl2').getExtension('WEBGL_lose_context').loseContext());
    await page.waitForSelector('.stage-fig[data-live="0"] .stage-poster[data-poster="1"].on');
    assert.deepEqual(errors, []);
    return `FCP ${Math.round(initial.fcp)} ms, hero paint ${Math.round(initial.heroPaint)} ms, stage ${Math.round(stage[0].startTime)} ms, GLB ${Math.round(stage[1].startTime)} ms`;
  } finally { await page.close(); }
}

async function stageAtLoadCheck(mode) {
  // A tall viewport puts the storyboard within 1.5 screens before any interaction.
  // Anchor the top for the quiet case so native deep-link scrolling cannot end LCP.
  const { page, errors, requests } = await landing(1440, 'ru', {
    forcedMotion: true, height: 1500, hash: mode === 'quiet' ? '#hero' : '#stage',
    touch: mode === 'quiet', noLcp: mode === 'unsupported',
  });
  try {
    assert(await page.evaluate(() => {
      const { top, bottom } = document.getElementById('stage').getBoundingClientRect();
      return top < innerHeight * 2.5 && bottom > -innerHeight * 1.5;
    }), 'storyboard must be near at load');
    if (mode !== 'unsupported') {
      await page.waitForFunction(() => window.qaLcp.length > 0)
        .catch(() => assert.fail('no LCP candidate on the initial screen'));
      assert(!requests.some(url => heavy.test(url)), 'heavy request before the LCP gate opened');
      if (mode === 'input') await page.keyboard.press('a');
    }
    await page.waitForFunction(() => performance.getEntriesByType('resource').some(entry => entry.name.endsWith('/models/qamqor.glb')))
      .catch(() => assert.fail('no GLB after LCP gate in the tall viewport'));
    const timing = await page.evaluate(() => {
      const mark = performance.getEntriesByName('landing-lcp-finalized', 'mark').at(-1);
      return {
        load: window.qaLoad,
        input: window.qaFirstInput,
        candidates: window.qaLcp,
        finalized: mark?.startTime,
        reason: mark?.detail,
        assets: performance.getEntriesByType('resource').map(entry => ({
          url: new URL(entry.name).pathname, start: entry.startTime,
        })),
      };
    });
    const assets = timing.assets.filter(({ url }) => heavy.test(url));
    const evidence = JSON.stringify({ ...timing, assets });
    assert(timing.finalized >= (mode === 'input' ? timing.input : timing.load), 'missing or early LCP finalization ' + evidence);
    const expectedReasons = mode === 'quiet' ? ['quiet', 'timeout'] : [mode];
    assert(expectedReasons.includes(timing.reason), 'unexpected LCP gate reason ' + evidence);
    if (mode === 'quiet') {
      const beforeGate = timing.candidates.filter(({ observed }) => observed <= timing.finalized);
      assert(beforeGate.length > 0, 'LCP candidate missing before the gate');
      const earliest = timing.reason === 'timeout' ? timing.load + 3950 : Math.max(timing.load, beforeGate.at(-1).paint) + 500;
      assert(timing.finalized >= earliest, 'LCP finalized before the quiet period or timeout ' + evidence);
      assert(timing.candidates.every(({ paint }) => paint <= timing.finalized), 'new LCP candidate after the gate ' + evidence);
    }
    if (mode === 'input') assert(timing.finalized - timing.input < 100, 'input did not finish the gate ' + evidence);
    assert.equal(assets.length, 2);
    assert(assets.every(({ start }) => start >= timing.finalized), 'heavy request started before LCP finalization');
    assert.deepEqual(errors, []);
    return evidence;
  } finally { await page.close(); }
}

async function audits() {
  assert(process.env.LIGHTHOUSE_MODULE, 'Set LIGHTHOUSE_MODULE to the installed Lighthouse core/index.js');
  const { default: lighthouse, desktopConfig } = await import(pathToFileURL(process.env.LIGHTHOUSE_MODULE).href);
  const measurements = [];
  const runs = 3;
  for (const preset of process.env.QAMQOR_QA_PRESET ? [process.env.QAMQOR_QA_PRESET] : ['mobile', 'desktop']) {
    for (let run = 1; run <= runs; run++) {
      const auditChrome = await launch(0);
      let lhr;
      try {
        ({ lhr } = await lighthouse(base.href, {
          port: auditChrome.port,
          onlyCategories: ['performance', 'accessibility'],
          logLevel: 'error',
        }, preset === 'desktop' ? desktopConfig : undefined));
      } finally { await auditChrome.close(); }
      assert(!lhr.runtimeError, lhr.runtimeError?.message);
      const entry = {
        preset, run, version: lhr.lighthouseVersion, settings: lhr.configSettings,
        performance: Math.round(lhr.categories.performance.score * 100),
        accessibility: Math.round(lhr.categories.accessibility.score * 100),
        fcpMs: Math.round(lhr.audits['first-contentful-paint'].numericValue),
        lcpMs: Math.round(lhr.audits['largest-contentful-paint'].numericValue),
        lcpElement: lhr.audits['lcp-breakdown-insight']?.details,
        cls: lhr.audits['cumulative-layout-shift'].numericValue,
        tbtMs: Math.round(lhr.audits['total-blocking-time'].numericValue),
        transferBytes: lhr.audits['total-byte-weight'].numericValue,
        requests: lhr.audits['network-requests'].details?.items,
        failedAccessibility: lhr.categories.accessibility.auditRefs
          .map(({ id }) => lhr.audits[id]).filter(audit => audit.score === 0).map(({ id, details }) => ({ id, items: details?.items })),
      };
      measurements.push(entry);
      const { requests, settings, failedAccessibility, lcpElement, ...numbers } = entry;
      console.log(JSON.stringify(numbers), failedAccessibility.map(item => item.id).join(', '));
      writeFileSync(join(out, 'lighthouse.json'), JSON.stringify(measurements, null, 2) + '\n');
    }
    const scores = measurements.filter(entry => entry.preset === preset);
    const metrics = ['performance', 'accessibility', 'fcpMs', 'lcpMs', 'cls', 'tbtMs', 'transferBytes'];
    const median = Object.fromEntries(metrics.map(key =>
      [key, scores.map(entry => entry[key]).sort((a, b) => a - b)[Math.floor(runs / 2)]],
    ));
    console.log('MEDIAN', preset, JSON.stringify(median));
    if (mode !== 'baseline' && (median.accessibility < 100 ||
      (preset === 'mobile' && (median.performance < 90 || median.lcpMs > 2400 || median.tbtMs > 200 || median.cls > 0.1)))) failures++;
  }
}

try {
  if (runUi && mode !== 'stage') await withBrowser(async () => {
    await check('Landing l.* keys compared with HEAD', landingKeys);
    for (const width of [320, 375, 768, 1024, 1280, 1440]) for (const lang of ['kk', 'ru', 'en']) {
      await check(width + ' ' + lang + ' · layout, content, links, console', async () => {
        const { page, errors, requests } = await landing(width, lang);
        try {
          const state = await page.evaluate(() => {
            const required = ['#hero', '#features', '#stage', '#about', '#contacts', '#problems', '#how', '#animals', '#safety', '#app', '#roles', '#compare', '#specs', '#roadmap', '#faq', '.cta'];
            const mounted = required.filter(selector => document.querySelector(selector)).length;
            const broken = [...document.querySelectorAll('main h1, main h2, main h3, .hnav a, .hero-actions a, .feature-list p, .faq-btn, #contacts a')].filter(el => {
              if (!el.getClientRects().length || el.classList.contains('sr-only')) return false;
              const style = getComputedStyle(el);
              if (style.wordBreak === 'break-all' || (el.clientWidth && el.scrollWidth > el.clientWidth + 1)) return true;
              const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
              const range = document.createRange();
              while (text.nextNode()) {
                if (text.currentNode.parentElement.closest('.sr-only')) continue;
                for (const word of text.currentNode.textContent.matchAll(/\p{L}{8,}/gu)) {
                  range.setStart(text.currentNode, word.index);
                  range.setEnd(text.currentNode, word.index + word[0].length);
                  if (range.getClientRects().length > 1) return true;
                }
              }
              return false;
            }).map(el => el.textContent);
            const links = [...document.querySelectorAll('#contacts a')].map(a => [a.href, a.target, a.rel]);
            const hero = document.querySelector('.hero-art img');
            return { mounted, scenes: document.querySelectorAll('.scene').length, title: document.querySelector('h1')?.textContent,
              overflow: document.documentElement.scrollWidth - innerWidth, broken, links, lang: document.documentElement.lang,
              heroImage: new URL(hero.currentSrc).pathname, heroLoaded: hero.naturalWidth > 0 && hero.fetchPriority === 'high',
              wordmarkSize: parseFloat(getComputedStyle(document.querySelector('h1')).fontSize),
              features: document.querySelectorAll('#features li').length, nav: document.querySelectorAll('.hnav a').length,
              apk: document.querySelector('#app [download]')?.getAttribute('href'),
              missingCaptions: [...document.querySelectorAll('img[src^="/img/"], img[data-near-src^="/img/"]')].filter(img => !img.alt || !img.closest('figure')?.querySelector('figcaption')?.textContent.trim()).map(img => img.src || img.dataset.nearSrc),
              numberShown: document.body.innerText.includes('77051841434') };
          });
          assert.equal(state.mounted, 16);
          assert.equal(state.scenes, 6);
          assert.equal(state.title, 'QAMQOR');
          assert.equal(state.lang, lang);
          assert.equal(state.features, 4);
          assert.equal(state.nav, 5);
          assert(state.heroLoaded);
          assert.deepEqual(requests.filter(url => url.includes('/pasture-hero-')), [state.heroImage]);
          assert.equal(state.heroImage.endsWith('800x500.webp'), width < 768);
          assert(Math.abs(state.wordmarkSize - Math.min(96, Math.max(48, width * .07 + 25.6))) < .02);
          assert(state.apk?.endsWith('.apk'), 'APK link missing');
          assert(state.overflow <= 0, 'horizontal overflow ' + state.overflow);
          assert.deepEqual(state.broken, [], 'long headings or links overflow');
          assert.deepEqual(state.missingCaptions, [], 'AI image alt text and caption');
          assert.deepEqual(state.links, [[wa, '_blank', 'noopener'], [tg, '_blank', 'noopener']]);
          assert.equal(state.numberShown, false);
          assert.deepEqual(errors, []);
          await shots(page, width, lang);
        } finally { await page.close(); }
      });
    }
    await check('Kazakh Inter glyphs at 400, 600, 700', kazakhFontCheck);
    for (const width of [375, 768]) {
      await check(`${width} kk · menu dialog, focus trap, Esc and link`, () => menuCheck(width));
    }
    await posterCheck('Reduced motion · six posters, no stage or GLB', 1440, { reduced: true });
    await posterCheck('Touch phone · six posters, no effects or stage', 375, { touch: true });
    await posterCheck('Save-Data · six posters, no effects or stage', 1440, { saveData: true });
    await posterCheck('No WebGL · six posters, no stage or GLB', 1440, { noWebGL: true });
  });
  if (runUi) {
    // Use a fresh renderer for each 3D scenario, especially after forcing WebGL context loss.
    await withBrowser(() => check('Desktop · 3D after FCP and scroll, keyboard scene jump, context-loss fallback', stageCheck));
    for (const mode of ['quiet', 'input', 'unsupported']) {
      await withBrowser(() => check(`Tall viewport · 3D waits for LCP gate (${mode})`, () => stageAtLoadCheck(mode)));
    }
  }
} finally {
  if (runUi) writeFileSync(join(out, 'results.json'), JSON.stringify(results, null, 2) + '\n');
}
if (mode !== 'ui' && mode !== 'stage') await audits();
if (failures) process.exitCode = 1;

