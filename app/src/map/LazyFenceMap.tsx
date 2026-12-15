import React, { Suspense } from 'react';
import type { FenceMapHandle, FenceMapProps } from './fenceMapTypes';

// Loaded only when the editor opens (the native map module is not evaluated at startup); if it fails, the plain scheme takes over.
const Native = React.lazy(() => import('./FenceMap').catch(() => import('./FenceMap.web')));
const Scheme = React.lazy(() => import('./FenceMap.web'));

class Boundary extends React.Component<{ fallback: React.ReactNode; children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export const LazyFenceMap = React.forwardRef<FenceMapHandle, FenceMapProps>(function LazyFenceMap(props, ref) {
  return (
    <Boundary
      fallback={
        <Suspense fallback={null}>
          <Scheme ref={ref} {...props} />
        </Suspense>
      }
    >
      <Suspense fallback={null}>
        <Native ref={ref} {...props} />
      </Suspense>
    </Boundary>
  );
});
