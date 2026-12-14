# Qamqor Mobile App (`app/`)

Status: implemented (client of the deployed server; see `docs/architecture/api-contract.md`).

Expo (SDK 56) + React Native 0.85 + TypeScript. Russian and Kazakh UI (Kazakh is a draft, see the gate below). Design: `docs/frontend/app-design-brief.md` (tokens in `src/theme/tokens.ts`, phone scaling in `src/theme/scale.tsx`).

## Server

Base URL, in order of priority: `EXPO_PUBLIC_API_URL`, `app.json` `expo.extra.apiUrl`, default `https://qamqor-api.onrender.com/api/v1`.
The free Render instance may need up to a minute to wake up on the first request.

## Screens (all on real endpoints)

- **Вход / регистрация**: `POST /auth/login`, `/auth/register`; response `{token,user,memberships}`. The session is stored as described in "Session storage" below and restored on start.
- **Выбор фермы**: shown when the user has several farms; every data request carries `x-farm-id`.
- **Карта**: pens (GeoJSON polygons) and animal markers drawn with `react-native-svg` on a plain canvas (no satellite tiles).
- **Стадо**: list, search, status filter, "+ Животное" (`POST /animals`).
- **Профиль животного**: details, bind/unbind a collar, test signals (sound / vibration) via `POST /devices/:id/test-signal` (queued; the collar executes it on its next ping).
- **Оповещения**: list, acknowledge / resolve (`PATCH /alerts/:id/status`); tab badge = active alerts.
- **Ошейники**: list; the owner adds a collar by its 8-digit code (`^[0-9]{8}$`, `docs/architecture/device-code-protocol.md`).
- **Настройки**: account, farm, role, "worker can edit boundaries" (owner only), switch farm, sign out.

Roles: OWNER and WORKER. There is no impulse control and no battery indicator.

## Known assumptions

- Collar registration calls `POST /devices {deviceId: <8-digit code>}` (`registerCollarByCode` in `src/services/api.ts`). Change only that function if the server adds a dedicated claim endpoint.

## Commands

```
npm install
npx tsc --noEmit
npx expo start              # dev
npx expo export --platform android   # JS bundle check
```

APK build: the GitHub workflow `.github/workflows/android-apk.yml` (`expo prebuild`, Gradle `assembleRelease` for arm64-v8a and armeabi-v7a, then an inspection of targetSdk, ABIs, signer and 16 KB alignment of the 64-bit libraries). The APK is signed with the Expo/Gradle debug key: for sideloading tests, not for a store. Locally: `npx expo prebuild --platform android` then Gradle. Android package `kz.qamqor.app`, versionCode 1.

**Native modules need a rebuild.** MapLibre, SecureStore, Crypto and Notifications are native: Expo Go cannot run them, and after adding or changing one the Android project must be prebuilt and built again (the web export does not need it).

## Session storage

The signed-in session is **one record under one key** (`qamqor.session.v3`): token, user id, chosen farm and, when it fits, the small display data. One key means one write, so there is no half-written state to bind or repair.

| Platform | Where the record lives |
|---|---|
| Android | Android Keystore (`expo-secure-store`), within its 2048-byte limit (display data is dropped before the token if the record would not fit) |
| Web | the same single key in AsyncStorage (localStorage). `expo-secure-store` has no web support, so the token is in plain browser storage: the web build is a demo/QA build, not a secure client |

- Memberships (large, not secret) are cached in plain storage as `qamqor.cache.v3`, tagged with the user id. They are used only when that id equals the record's and are never a source of identity.
- The older schemes (v1 plain copy, v2 token + snapshot + binding + marker) are never read. Their keys are deleted, best effort, on every start; a user of an older build signs in once.
- Logout overwrites the record with a signed-out value, then deletes it. Either one succeeding is durable. If both fail, the user is told and can retry.
- A storage read error never deletes anything: the app shows "could not read the saved session" with retry and sign-in. Only a confirmed corrupt record is removed.
- A sign-in whose record cannot be saved works in memory and says that the user must sign in again after a restart. A record of an earlier account is wiped first; if that fails too, the user is told that the earlier account may return.

The logic is `src/state/sessionStore.ts` (storage) and `src/state/sessionCore.ts` (sign-in, restore, sign-out). Tests (`node --experimental-strip-types --test`): `sessionStore.test.ts`, `sessionCore.test.ts` and `sessionFaults.test.ts` (every read, write and delete failing once and permanently, in the secure and plain store, across login, farm change, logout, account switch and restart).

## Languages and the Kazakh gate

The app has two typed dictionaries, `src/i18n/ru.ts` (source of keys and parameters) and `src/i18n/kk.ts`. The Kazakh strings are drafts: no native speaker has checked them (list: `docs/frontend/qa/kk-app-pending.md`). Until that happens, a published build must not offer or select Kazakh.

One build-time flag decides it, `EXPO_PUBLIC_KK_DRAFT` (`src/i18n/flags.ts`):

| Build | Flag | Kazakh |
|---|---|---|
| development (`expo start`) | unset, so on in `__DEV__` | offered; chosen automatically on a kk device |
| verify build (CI: push to master, manual run without `publish`) | `true` | offered |
| published build (manual run on master with `publish=true`) | `false` | not offered, not auto-selected; a saved `kk` choice falls back to Russian (the saved value is kept) |

The language switch (login and Settings) is hidden when only one language is on offer. To open Kazakh for everyone, set the flag to `true` in `.github/workflows/android-apk.yml` after the native-speaker check, not before.

Local test of a published-like build: `EXPO_PUBLIC_KK_DRAFT=false npx expo export --platform web --clear`.
