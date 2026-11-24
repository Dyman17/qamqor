import { defineConfig } from 'vite';
import { HERO_IMAGE, imageFile, imageSrcset } from './src/landing/image-variants.js';

// Built to site/dist; the Nest server serves it (server/src/config/site.ts) and owns /api and /health.
export default defineConfig({
  plugins: [{
    name: 'landing-preloads',
    transformIndexHtml: {
      order: 'post',
      handler(_html, { bundle, chunk }) {
        const landing = Object.values(bundle ?? {}).find(asset =>
          asset.type === 'chunk' && asset.facadeModuleId?.endsWith('/src/landing/landing.ts'),
        );
        const modules = landing?.type === 'chunk'
          ? [landing.fileName, ...landing.imports.filter(file => file !== chunk?.fileName)]
          : [];
        const styles = landing?.type === 'chunk' ? [...(landing.viteMetadata?.importedCss ?? [])] : [];
        return [{
          tag: 'script',
          injectTo: 'head',
          attrs: {
            src: '/landing-preload.js',
            async: true,
            fetchpriority: 'high',
            'data-mobile-query': HERO_IMAGE.mobileQuery,
            'data-mobile-src': imageFile(HERO_IMAGE.name, HERO_IMAGE.mobile),
            'data-srcset': imageSrcset(HERO_IMAGE.name, HERO_IMAGE.variants),
            'data-sizes': HERO_IMAGE.sizes,
            'data-modules': modules.map(file => '/' + file).join(' '),
            'data-styles': styles.map(file => '/' + file).join(' '),
          },
        }];
      },
    },
  }],
  build: {
    outDir: 'dist',
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 900,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:4000',
      '/health': 'http://localhost:4000',
    },
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    proxy: {
      '/api': 'http://localhost:4000',
      '/health': 'http://localhost:4000',
    },
  },
});
