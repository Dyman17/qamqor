import * as fs from 'fs';
import * as path from 'path';
import { buildCsp, ELEVATION_HOST } from '../src/config/csp';

/**
 * The site is served from Vercel (site/vercel.json) and from the API server (buildCsp()). The two lists must never drift apart.
 * This test fails in CI when either one is edited without the other.
 */
const vercelPath = path.join(__dirname, '..', '..', 'site', 'vercel.json');
const vercelCsp = (): string => {
  const cfg = JSON.parse(fs.readFileSync(vercelPath, 'utf8'));
  for (const rule of cfg.headers as { headers: { key: string; value: string }[] }[]) {
    const h = rule.headers.find((x) => x.key === 'Content-Security-Policy');
    if (h) return h.value;
  }
  throw new Error('no Content-Security-Policy header in site/vercel.json');
};
const directive = (csp: string, name: string): string[] => {
  const d = csp.split(';').map((s) => s.trim()).find((s) => s.startsWith(name + ' '));
  return d ? d.split(/\s+/).slice(1) : [];
};

describe('CSP parity: site/vercel.json equals buildCsp()', () => {
  it('is character-for-character the same string', () => {
    expect(vercelCsp()).toBe(buildCsp());
  });
  for (const [label, get] of [['vercel.json', vercelCsp], ['buildCsp()', () => buildCsp()]] as const) {
    for (const dir of ['img-src', 'connect-src']) {
      it(`${label} ${dir} has the elevation host and no wide amazonaws host`, () => {
        const src = directive(get(), dir);
        expect(src).toContain('https://elevation-tiles-prod.s3.amazonaws.com');
        expect(src).toContain(ELEVATION_HOST);
        expect(src).not.toContain('https://s3.amazonaws.com');
        expect(src).not.toContain('https://*.amazonaws.com');
      });
    }
  }
});
