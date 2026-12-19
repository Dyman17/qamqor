Status: draft

# QA: site risk batch (commits 8d8f822 and d695754)

Date: 2026-12-20. Branch android-app-v2, site tree clean at HEAD 5d9301e.

## Setup

- Build: `vite build` of the current `site/` into the session scratchpad (`dist-qa`), nothing written into the repo.
- Browser: Microsoft Edge (Chromium) headless via the repo's `puppeteer-core`. External hosts blocked, so map tiles fail by design (the "Не удалось загрузить карту" banner on the map in screenshots is the sandbox, not a bug).
- Mock: local Node server in the scratchpad (`site-qa2/lib.mjs`, fixture copied from earlier QA). Serves `dist-qa` and a fixture API, sets the `Date` header itself, and streams SSE on request. Fake JWT, no real server, no real credentials.
- Scripts and screenshots: session scratchpad `site-qa2/` (not in the repo) (`matrix.mjs`, `feat.mjs`, `dlg2.mjs`, `forced2.mjs`, `hasrow.mjs`, `sse.mjs`, `retry*.mjs`; images in `shots\`, raw data in `matrix.json`, `feat-*.json`, `sse.json`).

## Summary

| Check | Result |
|---|---|
| 1 Matrix, 5 widths x 3 languages x 8 pages (120 loads) | pass: 0 horizontal overflow, 0 console or page errors, `cab--map` set and `.cab` height equals viewport on map and fence at every width |
| 2 `:has` disabled | partial: map and fence fill correctly through the classes; alerts and bases break (finding F1) |
| 3 No WebGL | pass |
| 4 Clock skew +10 / -10 min | pass for relative labels; one local-clock label (F3) |
| 5 Dialog inert | pass; nested case has a low issue (F6) |
| 6 forced-colors | fail for buttons, chips, inputs, FABs (F2); normal mode unchanged by CSSOM check |
| 7 Android-only note | pass |
| 8 SSE | pass with notes (F4, F5) |

## Findings

### F1. Medium (High for the old-browser goal): rows with action buttons collapse without `:has`

`ui.css:183` `.row:has(> .acts) { flex-wrap: wrap; }` has no class fallback. Today's commits moved the page-level `:has` rules to classes but left this one. A browser without `:has` renders alert rows and base rows with a zero-width text column, one letter per line.

- Measured with the `:has` rules deleted from the CSSOM (`hasrow.mjs`): alerts row 136 px -> 2160 px at 1280, page height 900 -> 5512; bases row 264 -> 5400. At 375 the page also overflows horizontally (scrollWidth 409 on alerts, 378 on bases).
- Evidence: `shots\has_alerts_1280.jpg`, `shots\has_bases_1280.jpg`, `shots\hasrow_alerts_375.jpg`, `shots\hasrow_bases_375.jpg`.
- Steps: open `/app/alerts` (or `/app/collars/gateways`) with the fixture, delete every rule whose selector contains `:has(` (or use a browser older than Chrome 105 / Safari 15.4 / Firefox 121).
- The rule predates today's commits, but it defeats their purpose. Suggested fix: put `flex-wrap: wrap` on `.row` itself, or add a class (for example `.row.has-acts`) set where `.acts` is rendered.
- Smaller `:has` leftovers, cosmetic only: `landing.css:82` (`.bigpic` margin), `screens.css:172` (`.fence-handle` z-index).

### F2. Medium: forced-colors borders do not apply to buttons, chips, inputs and FABs

The `@media (forced-colors: active)` block in `base.css` is overridden by later rules of equal specificity in `ui.css` (`.btn { border: 0 }` and similar). `base.css` is imported before `ui.css`.

- Measured in emulated `forced-colors: active` over 7 pages at 1280 (`forced2.mjs`): elements with a visible border: `.btn` 0/32, `.chip` 0/14, `.input` 0/3, `.fab` 0/1, `.fab-map` 0/2. Applied correctly: `.list`, `.search`, `.banner`, `.inset`, `.pick`, `.hdr`, `.ftr`, `.fold`, `th`, `.tabrow`, `.float`, `.sheet`, `.zoom`.
- Effect: input fields and filter chips have no visible edge in Windows High Contrast. In `shots\forced_herd_375.jpg` the chips and the "+ Животное" button have no outline. Text stays readable and focus outlines work (3 px, system colour, on all tabbed elements).
- Fix: move the forced-colors block to the last stylesheet, or raise specificity without `!important`.
- Normal mode: not compared against the previous build (not run). CSSOM check on herd, animal and landing: no `CanvasText`, `Highlight` or `LinkText` declarations outside the forced-colors media block, and computed borders in normal mode are 0 where the block would set 1 px.
- Screenshots: `shots\forced_*_375.jpg`, `shots\forced_*_1280.jpg`, normal mode `shots\normal_*_1280.jpg`. Zero overflow and zero errors in forced mode.

### F3. Low: "Данные на HH:MM" uses the device clock

`map.ts:54`, `:164` and `more.ts:26` format `Date.now()`, not `nowMs()`. With the server 10 min ahead, the map header reads "Данные на 02:31" while the banner right next to it says the base has been offline since 02:16 (server time). Relative labels are correct (see Check 4). Suggested: use `nowMs()` there.

### F4. Low: polling fallback status

- On the map the app already polls `/animals` every 5 s (`startPolling(tick, 5000)`), so the fallback adds an extra refetch every 15 s and the text "данные обновляются раз в 15 с" is inaccurate there (request log in `sse.json`, `A_failing50s.animalsGets`: 0.2, 5.2, 10.2, 15.2, 20.2, 21.7, 25.3 ...).
- At 375 the fixed `#live-status` chip covers the last row of the bottom sheet (`shots\sse_status_375.jpg`).
- The animal page passes no `refetch` hook to `openStream`, so there the status appears but no fallback polling happens. Not verified further.

### F5. Low: wake reconnect resets the backoff

- Healthy stream (heartbeat every 5 s): 20 visibility toggles in 2.4 s and 12 more spaced 1.2 s produce 1 stream request in total, and refetches are capped by the 1 s debounce (5 and 19 `/animals` GETs). No storm.
- Stream that stays open but sends no bytes: every wake aborts and reconnects (1 -> 4 -> 16 requests for the same toggles). Bounded at about 1 per second.
- Failing server (closes at once): 3 stream requests in 30 s without toggles, 25 with a wake every 1.2 s. Bounded by the 1 s debounce, but the backoff is reset on each wake. Suggested: keep a minimum spacing of a few seconds after a failed attempt.

### F6. Low, hypothetical: one Esc closes stacked dialogs

Each `openModal` registers its own capture `keydown` on `document`, so `stopPropagation()` does not stop the lower dialog's handler. With two confirm dialogs stacked, one Esc closed both. The inert reference count itself is correct. No UI path that stacks dialogs was found; reproduced only by a programmatic `click()` on `#remove` while the first confirm was open (`dlg2.mjs`).

## Check details

### 1. Matrix
120 loads (landing, map, herd, animal, fence, alerts, bases, settings; 320/375/768/1280/1440; ru/kk/en). `matrix.json`: no `scrollWidth > innerWidth`, no console errors, no page errors. Map and fence: `.cab` height equals `innerHeight` and the document does not scroll, at every width. Screenshots `shots\m_<page>_<lang>_<width>.jpg`. Landing was not checked in forced or reduced-motion modes.

### 2. `:has` disabled
`:has` rules deleted from the CSSOM after load. Map (375/768/1280/1440): class `cab--map` set, cab height equals viewport. Fence (1280/1440): `cab--fence` keeps the height at 900 (without the class 924). Alerts and bases: `.bar` max-width 840 px kept through `cab--alerts` / `cab--bases`. Fence at 768 grows to 1308 px: caused by F1 (the pen rows), not by the fill rule. Limitation: for the map the control (class removed) still measured 900, so the map check does not prove the class is what fills the height; the fence control does (924 vs 900). Screenshots `shots\has_*`.

### 3. No WebGL
Browser launched with `--disable-gpu --disable-webgl --disable-3d-apis` (`webgl2` returned null with the flags alone) plus a `getContext` override. ru/kk/en at 320, 375, 1280:
- Animal page: "Координаты: 43.65000, 51.15000" (kk "Координаттар", en "Coordinates") and an OpenStreetMap link (`target=_blank`, `rel=noopener noreferrer`, href with `mlat/mlon`). Animal with no coordinates: no block, no error.
- Map and fence: the plain "map not supported" message in all three languages, retry button hidden, no loading spinner left, no overflow.
- Herd list and the map panel list (6 rows) keep working. Zero errors. Screenshots `shots\gl_*`.
- Landing simplified-mode note (`l.light.notice`): not run.

### 4. Clock skew
Mock `Date` header and fixture timestamps both shifted by 0, +10 min, -10 min; pages herd, animal (three states), collar, collars, map, alerts (ru, 1280). Relative labels ("1 мин назад", "2 дн. назад", "На связи", "Последний пакет 1 мин назад") are identical in all three runs. Control with the `Date` header removed: "через 9 мин", which proves the test detects the skew. Exception: F3.

### 5. Dialogs
Confirm dialog on the animal page (375 and 1280): `#root` and `noscript` become inert, the scrim stays live, `role=dialog` and `aria-modal=true`, 8 Tab presses stay inside, hit test on a background link returns the scrim, Esc releases inert, focus returns to `#remove`. Release also verified when the scrim is removed from the DOM and on history Back. Gateway flow: add form, then key dialog (non-dismissible: Esc ignored, "done" closes it), inert released each time and focus returns to the opener. Landing mobile menu: `.hdr`, `main`, `.ftr` inert while open and released after Esc, focus back on the menu button. Nesting: F6. Screenshots `shots\dlg_*`.

### 6. forced-colors
See F2. Screenshots of 7 pages at 375 and 1280.

### 7. Android-only note
Desktop UA and iPhone UA: `#apk-android-only` visible, text in ru, kk and en, at 375 and 1280, no overflow. Android UA: note absent, download link present. The download link is present for every UA. Screenshots `shots\ua_*`.

### 8. SSE
- Always failing (50 s): status appears at 6.8 s (third empty connection), stream requests at 0.2, 2, 6.7, 14.8, 30.8 s (backoff 2, 4, 8, 16). After the server is healthy the status disappeared 8.3 s later.
- Exactly 3 empty closes then data: status appears at 5.9 s and disappears at 12.7 s, when the fourth connection delivered its first bytes (the code clears it on any bytes, not only on a message).
- Visibility toggles and request counts: F5.
- Status text in kk and en at runtime: not run (keys exist in the locale files).
- Screenshots `shots\sse_status_1280.jpg`, `shots\sse_status_375.jpg`, `shots\sse_recovered_1280.jpg`.

### GET retry while the server wakes
Partly run. With every `/animals` GET reset by the server: the same caller retried at +1 s and +2 s (3 attempts), then showed the error block with "Повторить" and did not loop. With the first two GETs reset, the herd list loaded (4 rows, no error). Chromium also retries reset keep-alive GETs by itself, so the raw request counts in `retry.mjs` are inflated and the retry timing is not clean evidence. A POST that is not retried: not run.

## Not run

- Text contrast measurement, reduced motion, focus visibility in normal (non-forced) mode.
- Real GPU WebGL map rendering (tiles blocked), real Android device, a browser that really lacks `:has`.
- Normal mode against a build from before 8d8f822.
- Landing in forced-colors or with reduced motion at all widths (only 375 and 1280 screenshots in forced mode).
- Special-letter rendering beyond what the screenshots show (kk letters in the fixture names render in forced_herd_375 and the herd screenshots; no systematic check).
