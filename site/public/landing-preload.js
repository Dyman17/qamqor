// Run independently of the SPA bundle. Only the landing route needs the image.
if (location.pathname === '/') {
  const { mobileQuery, mobileSrc, srcset, sizes, modules, styles } = document.currentScript.dataset;
  const image = document.createElement('link');
  image.rel = 'preload';
  image.as = 'image';
  image.fetchPriority = 'high';
  if (matchMedia(mobileQuery).matches) {
    image.href = mobileSrc;
  } else {
    image.imageSrcset = srcset;
    image.imageSizes = sizes;
  }
  document.head.append(image);
  for (const href of modules.split(' ').filter(Boolean)) {
    const link = document.createElement('link');
    link.rel = 'modulepreload';
    link.href = href;
    link.crossOrigin = '';
    document.head.append(link);
  }
  for (const href of styles.split(' ').filter(Boolean)) {
    const link = document.createElement('link');
    link.rel = 'preload';
    link.as = 'style';
    link.href = href;
    link.crossOrigin = '';
    document.head.append(link);
  }
}
