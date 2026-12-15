import type { Bounds, Point } from './types.js';

// Reserve headroom below Number.MAX_SAFE_INTEGER so routing stubs, margins, and centers stay exact.
export const MAX_SAVED_COORDINATE = 1e12;
export const MAX_COORDINATE = 1e13;

function usableCoordinate(value: number, limit: number): boolean {
  return Number.isFinite(value) && Math.abs(value) <= limit;
}

export function validBounds(bounds: Bounds | undefined, limit = MAX_COORDINATE): bounds is Bounds {
  if (!bounds || bounds.width <= 0 || bounds.height <= 0) return false;
  const right = bounds.x + bounds.width;
  const bottom = bounds.y + bounds.height;
  return [bounds.x, bounds.y, bounds.width, bounds.height, right, bottom].every((value) => usableCoordinate(value, limit))
    && right > bounds.x && bottom > bounds.y;
}

export function validWaypoints(points: readonly Point[], limit = MAX_COORDINATE): boolean {
  if (points.length < 2) return false;
  const start = points[0];
  let hasLength = false;
  for (const point of points) {
    if (!usableCoordinate(point.x, limit) || !usableCoordinate(point.y, limit)) return false;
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

export function intersection(a: Bounds | undefined, b: Bounds | undefined): Bounds | undefined {
  if (!a || !b) return a ?? b;
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  return {
    x, y,
    width: Math.min(a.x + a.width, b.x + b.width) - x,
    height: Math.min(a.y + a.height, b.y + b.height) - y,
  };
}

export function unionBounds(a: Bounds | undefined, b: Bounds): Bounds {
  if (!a) return b;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x, y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

export function fitBounds(bounds: Bounds, area?: Bounds): Bounds | undefined {
  if (!area) return bounds;
  if (bounds.width > area.width || bounds.height > area.height) return undefined;
  return {
    ...bounds,
    x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - bounds.width)),
    y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - bounds.height)),
  };
}

export function expanded(bounds: Bounds, clearance: number): Bounds {
  return {
    x: bounds.x - clearance,
    y: bounds.y - clearance,
    width: bounds.width + clearance * 2,
    height: bounds.height + clearance * 2,
  };
}
