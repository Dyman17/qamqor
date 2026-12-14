import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useSession } from './session';

// The animal open in the herd's right pane. It lives ABOVE the panes (above the navigator): crossing 839 <-> 840 or rotating swaps
// the layout, not this value, so the selection survives. It belongs to one account + farm and is dropped when either changes.
interface Sel {
  id: string | null;
  /** the selected animal vanished from the list: the pane says so until another one is chosen */
  gone: boolean;
  /** the animal whose detail heading should take screen-reader focus once it is shown: set by a user selection, not by a plain
   *  layout change; the detail clears it after moving focus */
  focusId: string | null;
}
interface HerdSelection extends Sel {
  /** `fromUser`: a tap in the list (moves focus to the detail heading); false: carrying an open animal over a layout change */
  select: (id: string, fromUser?: boolean) => void;
  close: () => void;
  /** the detail has moved focus to its heading */
  focusDone: () => void;
  markGone: () => void;
}

const Ctx = createContext<HerdSelection | null>(null);

export const HerdSelectionProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, farmId } = useSession();
  const [s, setS] = useState<Sel>({ id: null, gone: false, focusId: null });
  useEffect(() => {
    setS({ id: null, gone: false, focusId: null });
  }, [user?.id, farmId]);
  const select = useCallback((id: string, fromUser = true) => setS({ id, gone: false, focusId: fromUser ? id : null }), []);
  const focusDone = useCallback(() => setS((p) => (p.focusId ? { ...p, focusId: null } : p)), []);
  const close = useCallback(() => setS((p) => ({ ...p, id: null, gone: false, focusId: null })), []);
  const markGone = useCallback(() => setS((p) => (p.id ? { ...p, id: null, gone: true } : p)), []);
  const value = useMemo(() => ({ ...s, select, close, markGone, focusDone }), [s, select, close, markGone, focusDone]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
};

export function useHerdSelection(): HerdSelection {
  const v = useContext(Ctx);
  if (!v) throw new Error('HerdSelectionProvider missing');
  return v;
}
