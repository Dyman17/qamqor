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

| Platform | Where | Notes |
|---|---|---|
| Android | the token in the Android Keystore (`expo-secure-store`); the rest of the session (user, farms, chosen farm) in AsyncStorage | A random non-secret binding id is stored on both sides, so an interrupted login never restores the token of one user with the data of another. A durable "signed out" marker is written first on sign-out; a deletion that failed cannot bring the session back. A storage read error never deletes a stored session. |
| Web | one JSON value (with the token) in AsyncStorage (localStorage) | `expo-secure-store` has no web support, so the token is in plain browser storage. The web build is a demo/QA build, not a secure client. |

The logic is `src/state/sessionStore.ts` (storage) and `src/state/sessionCore.ts` (sign-in, restore, sign-out), both tested with `node --test`.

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
