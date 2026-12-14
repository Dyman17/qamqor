// Status = a SHAPE as well as a colour (brief A3: not colour alone). One mapping for the list mark, the map icons and their generator.
export type StatusShape = 'circle' | 'diamond' | 'triangle' | 'square';

export function statusShape(status: string): StatusShape {
  switch (status) {
    case 'ok':
      return 'circle';
    case 'warning':
      return 'diamond';
    case 'danger':
      return 'triangle';
    case 'offline':
      return 'square';
    default:
      return 'square'; // a status this version does not know looks like "no data", never like "ok"
  }
}

/** points of a shape in a 0..100 box (polygon shapes), for an SVG mark */
export function shapePoints(shape: Exclude<StatusShape, 'circle'>): string {
  return shape === 'diamond' ? '50,6 94,50 50,94 6,50' : shape === 'triangle' ? '50,8 94,90 6,90' : '10,10 90,10 90,90 10,90';
}
