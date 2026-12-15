// A pen's name is drawn under the animals (layer order) and is hidden when an animal marker would cover any of it: a name cut by a marker
// reads as another word ("Загон Степной" became "Загон …лной"). Pure, so node --test runs it. Used by the web surface; the native one
// gets the same result from MapLibre's own collision (the animal icons take part in it, see MapSurface.android.tsx; the name is anchored on the pen's top edge).

export interface Pt {
  x: number;
  y: number;
}

/** the box of a one-line label of `size` px centred on x, with its baseline at y; about 0.6 em per character is the width of a Roboto medium letter */
export function labelBox(at: Pt, text: string, size = 12): { l: number; t: number; r: number; b: number } {
  const w = Math.max(1, text.length) * size * 0.6 + 8;
  return { l: at.x - w / 2, t: at.y - size, r: at.x + w / 2, b: at.y + size * 0.35 };
}

/** does a marker (a disc of `radius` around its centre) touch the label's box, with `gap` of air around the box? */
export function labelCollides(at: Pt, text: string, markers: readonly Pt[], radius = 16, gap = 4, size = 12): boolean {
  const k = labelBox(at, text, size);
  return markers.some((m) => {
    const cx = Math.max(k.l - gap, Math.min(m.x, k.r + gap));
    const cy = Math.max(k.t - gap, Math.min(m.y, k.b + gap));
    return (m.x - cx) ** 2 + (m.y - cy) ** 2 < radius * radius;
  });
}
