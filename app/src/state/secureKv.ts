import * as SecureStore from 'expo-secure-store';
import type { KV } from './sessionStore';

// Android Keystore through expo-secure-store. The web build gets secureKv.web.ts (no secure store there).
export const secureKv: KV | null = {
  get: (k) => SecureStore.getItemAsync(k),
  set: (k, v) => SecureStore.setItemAsync(k, v),
  remove: (k) => SecureStore.deleteItemAsync(k),
};
