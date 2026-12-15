// The web export has no offline areas: every call answers "not available".
import type { Bounds } from './limits';
import type { PackMeta } from './packState';
import type { SavedPack, Listener, ErrorListener } from './native';

export type { SavedPack, Listener, ErrorListener };
export const offlineSupported = (): boolean => false;
export const listPacks = async (): Promise<SavedPack[] | null> => null;
export const createPack = async (_o: { styleUrl: string; bounds: Bounds; minZoom: number; maxZoom: number; meta: PackMeta }, _p: Listener, _e: ErrorListener): Promise<string> => { throw new Error('not available'); };
export const pausePack = async (_id: string): Promise<void> => {};
export const resumePack = async (_id: string): Promise<void> => {};
export const deletePack = async (_id: string): Promise<void> => {};
