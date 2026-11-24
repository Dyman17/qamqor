Status: implemented

# Overview mini-map robustness

The mini-map shows animal markers and zone labels as soon as MapLibre is initialized. The zone source and layers are installed on `style.load` and restored when the style is replaced. The existing fallback still appears after 10 seconds if the tiles stall. SSE can worsen an animal's status, while a fresh Overview snapshot can improve it.

P1b now waits for specific DOM, map rendering, or request states with named timeout errors. The browser probe held the style response and tile metadata separately. It observed the markers before the style loaded and the polygon before the tile metadata arrived. The fallback appeared 10.016–10.051 seconds after the style request across the five runs. Replacing the style restored the polygon and cleared the fallback.

| Verification | Result |
| --- | --- |
| P1b runs 1–5, in order | 166/166, 166/166, 166/166, 166/166, 166/166 |
| P1a | 169/169 |
| P2 | 221/221, including 100/100 Lighthouse accessibility for Herd and Fence |
| `tsc --noEmit` | Passed |
| `node scripts/check-css-vars.mjs` | Passed with zero undefined variables |
| `npm run build` | Passed with the 900 kB threshold warning for the MapLibre bundle |

The browser runs used a local Vite preview and [the mocked API](../../../site/scripts/qa-mock-api.mjs). The contrast check sampled real OpenFreeMap tiles. Screenshots and result files from these runs went to temporary directories. The production API, physical devices, and browsers outside Chromium were beyond this verification.

## Review fixes

- The 10-second fallback starts at mini-map mount, before the MapLibre import, and is canceled on recovery or teardown.
- An idle event inside the 1.5-second error window schedules recovery for the end of that window. A new error cancels the pending recovery.
- P1b measures fallback timing from mini-map mount and checks recovery after a final idle. The two telemetry pings are one second apart, so the second contact time confirms the stream processed the event after the stale update.

P1b passed 167/167 in each of three consecutive runs, with identical check names and outcomes. The fallback appeared 9.992–10.036 seconds after mount while tile metadata was held. In a separate Chromium probe with the JavaScript chunk held, it appeared after 9.989 seconds and cleared when the chunk was released.

P1a passed 169/169. P2 passed 221/221 with Lighthouse configured, including 100/100 accessibility for Herd and Fence. The first P2 run had two setup failures because `LIGHTHOUSE_MODULE` was unset. TypeScript, CSS variable validation, and the production build passed. The build still reports the MapLibre chunk size warning.
