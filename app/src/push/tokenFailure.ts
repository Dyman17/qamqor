// SERVICE_NOT_AVAILABLE is NOT "no Google": FCM raises it for a transient network or service failure, so it is an error the person can retry.
/** what a failure of getDevicePushTokenAsync means: no Play services on the phone, no Firebase config in this build (no google-services.json), or something else */
export function tokenFailure(message: string): 'noGoogle' | 'noFirebase' | 'error' {
  if (/play services|GOOGLE_PLAY/i.test(message)) return 'noGoogle';
  if (/FirebaseApp|Firebase.*(not|default)|google-services|default app/i.test(message)) return 'noFirebase';
  return 'error';
}
