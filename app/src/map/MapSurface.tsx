// The generic entry of the map surface. Metro picks MapSurface.android.tsx on Android and MapSurface.web.tsx on the web;
// every other platform (and tsc) gets the SVG scheme from here. It is a .tsx on purpose: a .ts would win over .android.tsx.
export { MapSurface, default } from './MapSurface.web';
