/**
 * A freehand stroke stores its points in its parent's space, the same space as
 * x and y. Whatever changes the position must therefore carry the points along.
 */
import type { AnyRecord, Vec2 } from './types.js';

interface Placed { type?: unknown; x?: unknown; y?: unknown; props?: unknown }

/** Returns the shape at another position, with a stroke's points moved along. */
export function withPosition<S extends object>(shape: S, position: Vec2): S {
  const { type, x, y, props } = shape as Placed;
  const dx = position.x - Number(x);
  const dy = position.y - Number(y);
  const moved = { ...shape, x: position.x, y: position.y };
  if (type !== 'freehand' || (!dx && !dy)) return moved;
  const { points } = props as { points: Vec2[] };
  return {
    ...moved,
    props: { ...(props as AnyRecord), points: points.map(point => ({ ...point, x: point.x + dx, y: point.y + dy })) },
  };
}

/** Moves a stroke's points with an update that changed only its position. */
export function carryStrokePoints(before: AnyRecord, after: AnyRecord): AnyRecord {
  if (after['type'] !== 'freehand') return after;
  const points = (after['props'] as AnyRecord | undefined)?.['points'];
  if (points !== (before['props'] as AnyRecord | undefined)?.['points']) return after;
  return withPosition(
    { ...after, x: before['x'], y: before['y'] },
    { x: Number(after['x']), y: Number(after['y']) },
  );
}
