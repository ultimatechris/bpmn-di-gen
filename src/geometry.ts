import type { Bounds, Point } from './types.js';

export function validBounds(bounds: Bounds | undefined): bounds is Bounds {
  return !!bounds && Number.isFinite(bounds.x) && Number.isFinite(bounds.y)
    && Number.isFinite(bounds.width) && Number.isFinite(bounds.height)
    && bounds.width > 0 && bounds.height > 0;
}

export function validWaypoints(points: readonly Point[]): boolean {
  if (points.length < 2) return false;
  const start = points[0];
  let hasLength = false;
  for (const point of points) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return false;
    if (point.x !== start.x || point.y !== start.y) hasLength = true;
  }
  return hasLength;
}

export function contains(outer: Bounds, inner: Bounds): boolean {
  return inner.x >= outer.x && inner.x + inner.width <= outer.x + outer.width
    && inner.y >= outer.y && inner.y + inner.height <= outer.y + outer.height;
}

export function overlaps(a: Bounds, b: Bounds): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width
    && a.y < b.y + b.height && b.y < a.y + a.height;
}

export function expanded(bounds: Bounds, clearance: number): Bounds {
  return {
    x: bounds.x - clearance,
    y: bounds.y - clearance,
    width: bounds.width + clearance * 2,
    height: bounds.height + clearance * 2,
  };
}
