import type { PushLocale } from './push-sender';

/**
 * The visible text of the urgent push. Neutral on purpose: it carries no animal name, no coordinates, no farm name and no collar code
 * (a lock-screen text can be read by anyone). The details are fetched by the app after the tap.
 * [ПРОВЕРИТЬ] The Kazakh text is a machine draft and has not been checked by a native speaker.
 */
export const PUSH_TEXT: Record<PushLocale, { title: string; body: string }> = {
  ru: { title: 'Qamqor: срочное оповещение', body: 'Возможен выход животного за границу загона. Откройте приложение.' },
  kk: { title: 'Qamqor: шұғыл хабарландыру', body: 'Жануар қора шекарасынан шығып кеткен болуы мүмкін. Қосымшаны ашыңыз.' },
};

export const PUSH_CHANNEL_ID = 'breach';
export const PUSH_DATA_TYPE = 'GEOFENCE_BREACH';
