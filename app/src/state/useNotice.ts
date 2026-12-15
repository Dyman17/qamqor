import { useEffect, useState } from 'react';
import { takeNotice } from './notice';

/** The one-shot message left for this screen by the one before it (see notice.ts): read on mount and on every focus, shown once. */
export function useNotice(navigation: { addListener?: (e: 'focus', cb: () => void) => () => void }): [string | null, () => void] {
  const [key, setKey] = useState<string | null>(() => takeNotice());
  useEffect(() => {
    const read = () => {
      const k = takeNotice();
      if (k) setKey(k);
    };
    return navigation.addListener?.('focus', read);
  }, [navigation]);
  return [key, () => setKey(null)];
}
