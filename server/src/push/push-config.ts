export interface FcmCredentials {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

/** Read from the environment only. All three present and non-empty, otherwise push is OFF. The values are never logged. */
export function fcmCredentialsFromEnv(env: Record<string, string | undefined>): FcmCredentials | null {
  const projectId = env.FCM_PROJECT_ID?.trim();
  const clientEmail = env.FCM_CLIENT_EMAIL?.trim();
  // A key pasted into an environment variable usually carries literal "\n" sequences.
  const privateKey = env.FCM_PRIVATE_KEY?.replace(/\\n/g, '\n').trim();
  if (!projectId || !clientEmail || !privateKey) return null;
  return { projectId, clientEmail, privateKey };
}

/** Some but not all of the three set: a mistake worth one line in the log (names only, never values). */
export function fcmPartialConfig(env: Record<string, string | undefined>): string[] | null {
  const names = ['FCM_PROJECT_ID', 'FCM_CLIENT_EMAIL', 'FCM_PRIVATE_KEY'];
  const set = names.filter((n) => !!env[n]?.trim());
  return set.length > 0 && set.length < names.length ? names.filter((n) => !set.includes(n)) : null;
}

/** How long a subscription stays valid without being renewed by the app (days). */
export function installationTtlDays(env: Record<string, string | undefined>): number {
  const n = Number(env.PUSH_INSTALLATION_TTL_DAYS);
  return Number.isInteger(n) && n >= 1 && n <= 365 ? n : 90;
}
