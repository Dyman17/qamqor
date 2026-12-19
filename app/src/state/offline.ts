import AsyncStorage from '@react-native-async-storage/async-storage';
import { aesDecryptAsync, aesEncryptAsync, AESEncryptionKey, AESKeySize, AESSealedData } from 'expo-crypto';
import { createOfflineStore, SNAP_PREFIX, type CryptoPort, type OfflineStore } from './offlineStore';
import { secureKv } from './secureKv';
import { serverNow } from '../services/serverClock';

// Android: the private offline snapshot. Records in AsyncStorage (encrypted), the AES key in the Keystore (SecureStore).
// Crypto is expo-crypto's AES-GCM: a fresh random 12-byte nonce per record, 16-byte tag checked on decrypt (a changed byte,
// a wrong key or a wrong `additionalData` throws). The storage key of the record is passed as the authenticated data.
const utf8 = new TextEncoder();
const text = new TextDecoder();

const crypto: CryptoPort = {
  async newKey() {
    const k = await AESEncryptionKey.generate(AESKeySize.AES256);
    return k.encoded('base64');
  },
  async encrypt(key, plaintext, aad) {
    const k = await AESEncryptionKey.import(key, 'base64');
    const sealed = await aesEncryptAsync(utf8.encode(plaintext), k, { additionalData: utf8.encode(aad) });
    return sealed.combined('base64');
  },
  async decrypt(key, sealed, aad) {
    const k = await AESEncryptionKey.import(key, 'base64');
    const bytes = await aesDecryptAsync(AESSealedData.fromCombined(sealed), k, { additionalData: utf8.encode(aad) });
    return text.decode(bytes);
  },
};

/** null where there is no secure store (web): the app keeps today's behaviour, no snapshot */
export const offline: OfflineStore | null = secureKv
  ? createOfflineStore({
      disk: {
        get: (k) => AsyncStorage.getItem(k),
        set: (k, v) => AsyncStorage.setItem(k, v),
        remove: (k) => AsyncStorage.removeItem(k),
        keys: async () => (await AsyncStorage.getAllKeys()).filter((k) => k.startsWith(SNAP_PREFIX)),
      },
      keys: secureKv,
      crypto,
      clock: () => serverNow(),
    })
  : null;
