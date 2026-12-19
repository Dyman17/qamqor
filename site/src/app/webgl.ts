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
