// Pure logic of the group move ("перегон", S4). No React, no network: see steerLogic.test.ts.
import type { Animal } from '../types';

/** Subset of an animal the logic needs; the full Animal fits. */
export type SteerAnimal = Pick<Animal, 'id' | 'name' | 'penId'>;

export interface SteerResponse {
  updated: number;
  skippedOffline: string[];
}

/** One steer call: animals that all came from the same pen move to `targetPenId`. */
export interface SteerGroup {
  targetPenId: string;
  animalIds: string[];
}

/** Server limit of POST /animals/steer (SteerDto: ArrayMaxSize). */
export const STEER_MAX_IDS = 500;

export function toggleId(selected: readonly string[], id: string): string[] {
  return selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id];
}

/** Adds every id in `ids` (no duplicates, order kept). */
export function addIds(selected: readonly string[], ids: readonly string[]): string[] {
  const have = new Set(selected);
  return [...selected, ...ids.filter((id) => !have.has(id) && have.add(id))];
}

/** Drops ids that are no longer in the loaded herd (the animal was deleted or the list reloaded). */
export function pruneSelection(selected: readonly string[], animals: readonly SteerAnimal[]): string[] {
  const known = new Set(animals.map((a) => a.id));
  return selected.filter((id) => known.has(id));
}

/** Animals of the herd that are selected, in herd order. */
export function selectedAnimals<T extends SteerAnimal>(animals: readonly T[], selected: readonly string[]): T[] {
  const sel = new Set(selected);
  return animals.filter((a) => sel.has(a.id));
}

/** Animals worth sending: the ones that are not already in the target pen. */
export function splitByTarget<T extends SteerAnimal>(moving: readonly T[], targetPenId: string) {
  const toMove = moving.filter((a) => a.penId !== targetPenId);
  return { toMove, alreadyThere: moving.length - toMove.length };
}

/** Selected animals grouped by their current pen (null = no pen). Pens keep first-seen order. */
export function groupByOriginPen<T extends SteerAnimal>(animals: readonly T[]): { penId: string | null; animals: T[] }[] {
  const map = new Map<string | null, T[]>();
  for (const a of animals) {
    const list = map.get(a.penId);
    if (list) list.push(a);
    else map.set(a.penId, [a]);
  }
  return Array.from(map, ([penId, list]) => ({ penId, animals: list }));
}

/** "3 из «Север», 2 без загона" (review step). */
export function describeSources(animals: readonly SteerAnimal[], penName: (id: string) => string): string {
  return groupByOriginPen(animals)
    .map((g) => (g.penId ? `${g.animals.length} из «${penName(g.penId)}»` : `${g.animals.length} без загона`))
    .join(', ');
}

/** Russian plural: 1 животное, 2 животных... forms = [one, few, many]. */
export function plural(n: number, forms: [string, string, string]): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return forms[0];
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return forms[1];
  return forms[2];
}
export const animalsWord = (n: number) => `${n} ${plural(n, ['животное', 'животных', 'животных'])}`;

/** Splits ids into server-sized batches. */
export function chunk<T>(items: readonly T[], size = STEER_MAX_IDS): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Forward move: one call per batch of 500 (the server accepts 1..500 ids). */
export function planForward(toMove: readonly SteerAnimal[], targetPenId: string): SteerGroup[] {
  return chunk(toMove.map((a) => a.id)).map((animalIds) => ({ targetPenId, animalIds }));
}

/**
 * "Вернуть обратно": one call per original pen, so animals that came from different pens each go home.
 * Animals that had no pen cannot be returned (the server cannot clear a pen), they are counted separately.
 */
export function planUndo(sent: readonly SteerAnimal[]): { groups: SteerGroup[]; unreturnable: SteerAnimal[] } {
  const groups: SteerGroup[] = [];
  const unreturnable: SteerAnimal[] = [];
  for (const g of groupByOriginPen(sent)) {
    if (g.penId === null) unreturnable.push(...g.animals);
    else for (const animalIds of chunk(g.animals.map((a) => a.id))) groups.push({ targetPenId: g.penId, animalIds });
  }
  return { groups, unreturnable };
}

export interface GroupRun {
  group: SteerGroup;
  res?: SteerResponse;
  /** failure of this call only; nothing was changed by it */
  error?: unknown;
}

/** Runs the calls one after another; a failed call does not stop or hide the others. */
export async function runGroups(
  groups: readonly SteerGroup[],
  steer: (g: SteerGroup) => Promise<SteerResponse>,
): Promise<GroupRun[]> {
  const runs: GroupRun[] = [];
  for (const group of groups) {
    try {
      runs.push({ group, res: await steer(group) });
    } catch (error) {
      runs.push({ group, error });
    }
  }
  return runs;
}

export interface RunSummary {
  updated: number;
  /** ids reassigned but without a reachable collar right now */
  skippedOffline: string[];
  failedGroups: SteerGroup[];
  firstError: unknown;
}

export function summarizeRuns(runs: readonly GroupRun[]): RunSummary {
  const failed = runs.filter((r) => r.error !== undefined);
  return {
    updated: runs.reduce((n, r) => n + (r.res?.updated ?? 0), 0),
    skippedOffline: runs.flatMap((r) => r.res?.skippedOffline ?? []),
    failedGroups: failed.map((r) => r.group),
    firstError: failed[0]?.error,
  };
}

/** Names for ids; an unknown id (animal gone) is skipped, never shown as a raw uuid. */
export function namesOf(ids: readonly string[], animals: readonly SteerAnimal[]): string[] {
  const byId = new Map(animals.map((a) => [a.id, a.name]));
  return ids.map((id) => byId.get(id)).filter((n): n is string => !!n);
}
