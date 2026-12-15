// Status = a SHAPE as well as a colour (brief A3: not colour alone). One mapping for the list mark, the map icons and their generator.
// Design v5: ok = circle, attention = diamond, outside the pen = triangle, no connection = ring.
export type StatusShape = 'circle' | 'diamond' | 'triangle' | 'ring';

export function statusShape(status: string): StatusShape {
  switch (status) {
    case 'ok':
      return 'circle';
    case 'warning':
      return 'diamond';
    case 'danger':
      return 'triangle';
    case 'offline':
      return 'ring';
    default:
      return 'ring'; // a status this version does not know looks like "no data", never like "ok"
  }
}
