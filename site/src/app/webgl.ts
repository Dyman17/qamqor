import { lowMemory, saveDataOn } from '../motion';
let cached: boolean | undefined;
/** MapLibre GL needs WebGL2. Probed once; the context is released at once. */
export function webgl2Available(): boolean {
  if (cached !== undefined) return cached;
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2');
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    cached = Boolean(gl);
  } catch { cached = false; }
  return cached;
}

let probed: 'none' | 'soft' | 'gpu' | undefined;
/**
 * The one start-up probe of the map (dashboard-v6-brief 3.8): no WebGL2 = 'none'; WebGL2 only through software rendering
 * (a context with failIfMajorPerformanceCaveat is refused), or data saver / little memory = 'soft'; otherwise 'gpu'. Once per page load.
 */
export function probeGpu(): 'none' | 'soft' | 'gpu' {
  if (probed) return probed;
  if (!webgl2Available()) return (probed = 'none');
  let hard = false;
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2', { failIfMajorPerformanceCaveat: true });
    hard = Boolean(gl);
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch { hard = false; }
  return (probed = hard && !saveDataOn() && !lowMemory() ? 'gpu' : 'soft');
}
