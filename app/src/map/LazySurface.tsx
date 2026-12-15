import React, { Suspense } from 'react';
import type { MapSurfaceHandle, MapSurfaceProps } from './types';

// The map surface is loaded only when a screen shows it (the native map module is not evaluated at startup). If it is missing or fails to
// load, the SVG scheme takes its place. The same pattern as the map screen, for a screen that needs a read-only map (the track).
const NativeSurface = React.lazy(() => import('./MapSurface').catch(() => import('./MapSurface.web')));
const SchemeSurface = React.lazy(() => import('./MapSurface.web'));

class SurfaceBoundary extends React.Component<{ fallback: React.ReactNode; children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export const LazySurface = React.forwardRef<MapSurfaceHandle, MapSurfaceProps>(function LazySurface(props, ref) {
  return (
    <SurfaceBoundary
      fallback={
        <Suspense fallback={null}>
          <SchemeSurface {...props} />
        </Suspense>
      }
    >
      <Suspense fallback={null}>
        <NativeSurface ref={ref} {...props} />
      </Suspense>
    </SurfaceBoundary>
  );
});
