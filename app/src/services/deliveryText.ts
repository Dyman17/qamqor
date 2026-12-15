// The words of a delivery state (next.md section 2). Pure: the key names are the state names, so a new state cannot be forgotten silently (tsc).
import type { Fmt } from '../i18n/translate.ts';
import type { TFn } from '../i18n/types';
import { durationText } from '../track/segments.ts';
import { isRejection, type DeliveryInfo, type PenDelivery } from './delivery.ts';

/** the one word of the state: "Ждёт ошейник", "Граница в ошейнике" */
export const deliveryWord = (t: TFn, info: DeliveryInfo): string => t(`fence.w.${info.key}` as const);

/** the sentence under the word. It always says "может действовать прежняя", never "действует": the contract does not promise more. */
export function deliveryText(t: TFn, fmt: Fmt, info: DeliveryInfo, now: number): string {
  const when = info.at ? fmt.dateTime(info.at) : '';
  switch (info.key) {
    case 'synced':
      return when ? t('fence.d.synced', { when }) : t('fence.d.syncedNoTime');
    case 'expired':
      return when ? t('fence.d.expired', { when }) : t('fence.d.expiredNoTime');
    case 'offline': {
      const since = info.at ? Date.parse(info.at) : Number.NaN;
      return Number.isFinite(since) ? t('fence.d.offline', { span: durationText(Math.max(0, now - since), t) }) : t('fence.d.offlineNoTime');
    }
    case 'rejcrc':
    case 'rejgeo':
    case 'rejver':
    case 'rejother':
      return t(`fence.d.${info.key}` as const, { at: when ? ` (${when})` : '' });
    default:
      return t(`fence.d.${info.key}` as const);
  }
}

/** "Действует до …" for a confirmed border whose grant ends within a day; null otherwise */
export const deliveryUntil = (t: TFn, fmt: Fmt, info: DeliveryInfo): string | null => (info.key === 'synced' && info.until ? t('fence.d.until', { when: fmt.dateTime(info.until) }) : null);

/** the fix is the pen's shape: only these states offer "Изменить границу" (the editor is a later phase) */
export const needsNewShape = (info: DeliveryInfo): boolean => info.key === 'notbuildable' || info.key === 'rejgeo';

/** the line of the profile under "Текущий загон": only for a deviation; a confirmed, quiet or unknown state writes nothing */
export function profileFenceLine(t: TFn, fmt: Fmt, info: DeliveryInfo, now: number): string | null {
  switch (info.key) {
    case 'pending':
    case 'pendingPlain':
    case 'changed':
    case 'offline':
      return t('profile.fenceWaits');
    case 'notbuildable':
    case 'expired':
    case 'removal':
      return deliveryWord(t, info);
    default:
      return isRejection(info.key) ? deliveryWord(t, info) : null;
  }
}

// ---- a pen ----------------------------------------------------------------------------------------------------------------------

export interface Tally {
  text: string;
  /** quiet = the norm, strong = a mixed group (weight 500), danger = a refusal */
  tone: 'quiet' | 'strong' | 'danger';
}

/** the third line of a pen row; null = nothing to say (no animals, collars not loaded) */
export function penTally(t: TFn, d: PenDelivery): Tally | null {
  switch (d.kind) {
    case 'unavailable':
    case 'none':
      return null;
    case 'server':
      return { text: t('pens.tally.server', { n: d.serverOnly }), tone: 'quiet' };
    case 'ok':
      return { text: t('pens.tally.count', { n: d.confirmed, m: d.total }), tone: 'quiet' };
    case 'wait':
      return { text: t('pens.tally.count', { n: d.confirmed, m: d.total }), tone: 'strong' };
    case 'bad':
      return { text: d.rejected > 0 ? t('pens.tally.rej', { n: d.rejected }) : t('pens.tally.nb', { n: d.notBuildable }), tone: 'danger' };
    case 'unknown':
      return { text: t('pens.tally.unknown'), tone: 'quiet' };
  }
}

/** the first line of a pen and the sentence under it; null while the collars are not loaded (nothing is claimed) */
export function penHeadline(t: TFn, fmt: Fmt, d: PenDelivery): { title: string; sub: string } | null {
  const count = t('pen.head.count', { n: d.confirmed, m: d.total });
  switch (d.kind) {
    case 'unavailable':
      return null;
    case 'none':
      return { title: t('pen.head.none'), sub: t('pen.sub.none') };
    case 'server':
      return { title: t('pen.head.server'), sub: t('pen.sub.server') };
    case 'ok': {
      const times = d.confirmedRows.map((r) => (r.info.at ? Date.parse(r.info.at) : Number.NaN)).filter((x) => Number.isFinite(x));
      const last = times.length === d.confirmedRows.length && times.length > 0 ? new Date(Math.max(...times)).toISOString() : null;
      return { title: count, sub: last ? t('pen.sub.all', { when: fmt.dateTime(last) }) : t('pen.sub.allNoTime') };
    }
    case 'wait':
      // "saved, not in the collars yet" is said only when no collar's state is unknown: an unknown one may already hold it
      return { title: count, sub: d.unknown.length > 0 ? t('pen.sub.unknownSome') : d.confirmed === 0 ? t('pen.sub.saved') : t('pen.sub.rest') };
    case 'bad':
      return { title: count, sub: t('pen.sub.bad') };
    case 'unknown':
      return d.confirmed === 0 && d.waiting.length === 0 ? { title: t('pen.head.unknown'), sub: t('pen.sub.unknown') } : { title: count, sub: t('pen.sub.unknownSome') };
  }
}
