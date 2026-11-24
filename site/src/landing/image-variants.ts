export type ImageVariant = readonly [width: number, height: number];

export const HERO_IMAGE = {
  name: 'pasture-hero',
  variants: [[1400, 1050], [1000, 750]],
  mobile: [800, 500],
  mobileQuery: '(max-width: 767px)',
  sizes: '(min-width: 1328px) 684px, (min-width: 1024px) 54vw, calc(100vw - 64px)',
} as const;

export const imageFile = (name: string, [w, h]: ImageVariant) => '/img/' + name + '-' + w + 'x' + h + '.webp';
export const imageSrcset = (name: string, variants: readonly ImageVariant[]) =>
  variants.map((variant) => imageFile(name, variant) + ' ' + variant[0] + 'w').join(', ');
