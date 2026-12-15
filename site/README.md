Status: implemented (v0.1, prototype; see docs/frontend/site-brief.md for the spec and docs/frontend/qa/site/ for screenshots)

# site: landing and web dashboard

Plain TypeScript + Vite. Runtime dependencies: `three` (lazy chunk, landing only) and `maplibre-gl` (lazy chunk, map route only). Dev dependencies: `vite`, `typescript`.

```
npm install
npm run dev        # http://localhost:5173, proxies /api and /health to http://localhost:4000
npm run build      # tsc --noEmit + vite build -> dist/ (served by the Nest server, see server/src/config/site.ts)
npm run preview    # http://127.0.0.1:4173
npm run build:model  # rebuild public/models/qamqor.glb from hardware/enclosure/stl/*.stl (no dependencies)
```

QA scripts (`scripts/`; need Chrome or Edge, no extra packages; start `npm run build && npx vite preview --host 127.0.0.1 --port 4173` first; all dashboard checks run against a mocked `/api/v1` from `qa-mock-api.mjs`, never a real server; the browser harness is `cdp.mjs`):
- `qa-app.mjs <base> <outDir>`: dashboard behaviour checks (login states, shell, herd, animal, zones editor, alerts, collars, bases, connect, settings, roles), 131 checks.
- `qa-landing.mjs <base> <outDir>`: landing audit at 5 widths x ru/kk/en (overflow, clipped text, contrast, section height, three.js not loaded before a click).
- `qa-audit.mjs <base> [out.json]`: the same page audit on 16 cabinet routes x ru/kk/en x 5 widths.
- `check-css-vars.mjs`, `check-vercel.mjs`: static checks (undefined CSS custom properties; vercel.json routes and rewrites).
- Not QA: `optimize-images.py` (raw JPG to WebP, Pillow), `stl-to-glb.mjs` (`npm run build:model`).
The audit scripts read the golden-design-rules `audit.js` (override the path with `AUDIT_JS`).

Notes: Roboto is one self-hosted variable file (`public/fonts/Roboto-wght.woff2`: Latin, Cyrillic incl. Kazakh letters, wght 400 to 700; licence `public/fonts/OFL-roboto.txt`). Icons: Phosphor (MIT, `public/licenses/`).
Kazakh strings are a copy of Russian until the translation arrives (owner decision 2026-11-08).
