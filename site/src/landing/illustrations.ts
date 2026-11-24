import { html, raw, type Safe } from '../dom';
import type { Key } from '../i18n';

import { HERO_IMAGE, imageFile, imageSrcset, type ImageVariant } from './image-variants';

function picture(name: string, alt: Key, variants: readonly ImageVariant[], sizes: string, mobile?: ImageVariant, loading: 'eager' | 'lazy' | 'near' = 'lazy'): Safe {
  const [w, h] = variants[0];
  return html`<picture class="photo">
    ${mobile ? html`<source media="${HERO_IMAGE.mobileQuery}" srcset="${imageFile(name, mobile)}" width="${mobile[0]}" height="${mobile[1]}">` : ''}
    <img ${loading === 'near'
      ? html`data-near-src="${imageFile(name, variants[0])}" data-near-srcset="${imageSrcset(name, variants)}"`
      : html`src="${imageFile(name, variants[0])}" srcset="${imageSrcset(name, variants)}"`}
      sizes="${sizes}" width="${w}" height="${h}" alt="" data-i18n-alt="${alt}"
      ${raw(loading === 'eager' ? 'fetchpriority="high" elementtiming="landing-hero"' : 'loading="lazy" decoding="async"')}>
  </picture>`;
}

export const illustrationCredit = (key: Key = 'l.image.credit') => html`<span class="image-credit caption" data-i18n="${key}"></span>`;

export const heroPicture = () => picture(HERO_IMAGE.name, 'l.alt.hero', HERO_IMAGE.variants, HERO_IMAGE.sizes, HERO_IMAGE.mobile, 'eager');

export const aboutPicture = () => picture('project-cow', 'l.alt.cow', [[800, 1000], [560, 700]],
  '(min-width: 1328px) 480px, (min-width: 768px) 40vw, calc(100vw - 32px)', [800, 600]);

export const animalPicture = (species: 'cattle' | 'camels' | 'horses', alt: Key) =>
  picture('pasture-' + species, alt, [[1200, 800], [600, 400]], species === 'cattle'
    ? '(min-width: 1328px) 1200px, calc(100vw - 32px)'
    : '(min-width: 1328px) 584px, (min-width: 900px) 44vw, calc(100vw - 32px)');

export const duskPicture = () => picture('steppe-dusk', 'l.alt.dusk', [[1920, 1080], [960, 540]], '100vw', undefined, 'near');

// Native lazy-loading can fetch several storyboard frames while the visitor is
// still on the hero. Let the storyboard images compete for bandwidth on approach.
export function observeStoryboardImages(root: HTMLElement): () => void {
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const image = entry.target as HTMLImageElement;
      if (image.dataset.nearSrcset) image.srcset = image.dataset.nearSrcset;
      image.src = image.dataset.nearSrc!;
      observer.unobserve(image);
    }
  }, { rootMargin: '200px 0px' });
  root.querySelectorAll('img[data-near-src]').forEach(image => observer.observe(image));
  return () => observer.disconnect();
}
