// The data mode of the active farm (REAL / MANUAL / AUTO) and who may write it.
// Pure, no React: session.tsx and ModeSection use exactly this controller, and node --test runs it.
//
// State: loading (asked, no answer yet) -> confirmed (the server said) or error (the first answer failed).
// Only `confirmed` may be treated as a mode; REAL is never assumed.
//
// Writers: every async writer (farm read, simulation poll, mode change, simulation start) takes a write ticket with begin().
//   - a farm switch, sign-out or sign-in calls reset(): the epoch moves on, so every older ticket is dead,
//     also when the user comes back to the same farm (A -> B -> A);
//   - reads are ordered by START, across getFarm and simulation polls: when a newer read already delivered, an older one is dropped,
//     whatever order the answers arrive in;
//   - a read is dropped when a mutation started or finished after the read began (it may show the old mode);
//   - only the newest mutation may write.
import type { DataMode } from '../types';

/** the server's three modes; anything else is not a mode */
export const parseDataMode = (v: unknown): DataMode | null => (v === 'REAL' || v === 'MANUAL' || v === 'AUTO' ? v : null);

export type ModeState = { kind: 'loading' } | { kind: 'error' } | { kind: 'confirmed'; mode: DataMode };

export interface ModeWrite {
  /** true when the answer was applied; false when it was obsolete or the mode is not one of REAL/MANUAL/AUTO (then it counts as a failure) */
  commit(mode: unknown): boolean;
  /** the request failed. A failed first read becomes `error`; a failed refresh keeps the confirmed mode. */
  fail(): boolean;
  /** the request is no longer needed (nothing to write) */
  cancel(): void;
}

export interface FarmMode {
  get(): ModeState;
  reset(): void;
  begin(kind: 'read' | 'mutation'): ModeWrite;
}

export function createFarmMode(onChange: (s: ModeState) => void = () => {}): FarmMode {
  let state: ModeState = { kind: 'loading' };
  let epoch = 0;
  let mutSeq = 0; // id of the newest mutation
  let mutActive = 0;
  let mutEvents = 0; // grows on every mutation start and end
  let readSeq = 0; // start order of reads
  let readDelivered = 0; // start number of the newest read that delivered

  const set = (s: ModeState) => {
    state = s;
    onChange(s);
  };

  return {
    get: () => state,
    reset() {
      epoch++;
      mutActive = 0;
      mutEvents++;
      set({ kind: 'loading' });
    },
    begin(kind) {
      const myEpoch = epoch;
      let finished = false;
      let mySeq = 0;
      const myRead = kind === 'read' ? ++readSeq : 0;
      const eventsAtStart = mutEvents;
      if (kind === 'mutation') {
        mySeq = ++mutSeq;
        mutActive++;
        mutEvents++;
      }
      const alive = () => myEpoch === epoch;
      const finish = () => {
        if (finished) return;
        finished = true;
        if (kind === 'mutation' && alive()) {
          mutActive--;
          mutEvents++;
        }
      };
      const current = () =>
        alive() && (kind === 'mutation' ? mySeq === mutSeq : mutActive === 0 && mutEvents === eventsAtStart && myRead > readDelivered);
      const fail = () => {
        if (finished) return false;
        const ok = current();
        finish();
        if (ok && kind === 'read' && state.kind === 'loading') set({ kind: 'error' });
        return ok;
      };
      return {
        commit(value) {
          if (finished) return false;
          const mode = parseDataMode(value);
          if (!mode) {
            fail(); // a missing or unknown mode is not a confirmation
            return false;
          }
          const ok = current();
          finish();
          if (ok) {
            if (kind === 'read') readDelivered = myRead;
            set({ kind: 'confirmed', mode });
          }
          return ok;
        },
        fail,
        cancel: finish,
      };
    },
  };
}

// ---- what the shell shows -----------------------------------------------------------------------

/** Show the "checking" notice only after this long, so a normal fast load never flashes it. */
export const CHECKING_NOTICE_DELAY_MS = 700;

/** NOSAVE / NOSAVE_OLD come from the session (the sign-in could not be stored), the rest from the farm mode */
export type Banner = 'AUTO' | 'MANUAL' | 'CHECKING' | 'FAILED' | 'NOSAVE' | 'NOSAVE_OLD';

/** The notice bar of the shell: null = nothing. REAL is shown as "no bar" only when confirmed. */
export function bannerFor(state: ModeState, ready: boolean, checkingSlow: boolean): Banner | null {
  if (!ready) return null;
  if (state.kind === 'confirmed') return state.mode === 'REAL' ? null : state.mode;
  if (state.kind === 'error') return 'FAILED';
  return checkingSlow ? 'CHECKING' : null;
}

/** The mode, or null while it is not confirmed. Mode-dependent actions are allowed only for a non-null mode. */
export const confirmedMode = (s: ModeState): DataMode | null => (s.kind === 'confirmed' ? s.mode : null);
