import { useEffect, useState } from 'react';

/** true once `on` has been true for `ms` without a break; false again as soon as it turns false */
export function useAfter(on: boolean, ms: number): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    setLate(false);
    if (!on) return;
    const id = setTimeout(() => setLate(true), ms);
    return () => clearTimeout(id);
  }, [on, ms]);
  return late;
}
