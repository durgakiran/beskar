/**
 * Draw, Pencil, and Highlighter share a freehand stroke interaction.
 *
 * FSM: Idle → Drawing
 *
 * Idle:
 *   pointerDown → create freehand shape with first point, transition to Drawing
 *
 * Drawing:
 *   pointerMove   → append new sample point (live preview, history: ignore)
 *   pointerUp     → commit the stroke, including a stationary tap as a dot
 *   pointerCancel → browser/OS-initiated abort (e.g. trackpad gesture
 *                   disambiguation on a fast short drag) — commit whatever
 *                   was drawn so far rather than losing it, same as pointerUp
 *   Escape        → user-initiated abort; discard the stroke
 *
 * Preview points use page space. Attached ink is converted to image-local
 * coordinates in the final staged update.
 * Pressure is taken from PointerEvent.pressure (0.5 for mouse / keyboard).
 *
 * The in-progress stroke is staged under its real, final shape id via
 * beginHistoryPreview()/recordHistoryPreview() (the same InteractionManager
 * preview lifecycle SelectTool uses for drag/resize/rotate). The record lives
 * only in the interaction overlay until commit — it never touches the real
 * store or gets a second, different id swapped in, so there's no
 * delete-then-recreate step for the renderer to race against.
 */

import { StateNode } from '../state-node.js';
import type { PointerDownEvent, PointerMoveEvent, PointerUpEvent, KeyDownEvent } from '../state-node.js';
import type { ShapeId, Vec2 } from '../types.js';
import type { FreehandPoint } from '../shapes/FreehandUtil.js';
import { isRasterAnnotationSurface } from '../shapes/RasterImageUtil.js';
import { HIGHLIGHTER_COLORS, HIGHLIGHTER_DEFAULT_WIDTH, PENCIL_DEFAULT_WIDTH } from '../styles.js';

/** Minimum spacing in CSS pixels, independent of canvas zoom. */
const MIN_SCREEN_DISTANCE = 0.75;

function distSq(a: Vec2, b: Vec2): number {
  return (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
}

// ─────────────────────────────────────────────────────────────
// Idle
// ─────────────────────────────────────────────────────────────

class Idle extends StateNode {
  static override readonly id = 'idle';

  override onPointerDown(e: PointerDownEvent): void {
    this.parent!.transition('drawing', e);
  }
}

// ─────────────────────────────────────────────────────────────
// Drawing
// ─────────────────────────────────────────────────────────────

class Drawing extends StateNode {
  static override readonly id = 'drawing';

  private _id!: ShapeId;
  private _points: FreehandPoint[] = [];
  private _lastPt: Vec2 = { x: 0, y: 0 };
  private _pressureSensitive = false;
  private _simulatePressure = false;
  private _annotationSurfaceId?: ShapeId;

  private get strokeStyle() {
    if (this.isPencil) return 'solid';
    return this.isHighlighter ? 'solid' : this.editor.activeStyles.peek().strokeStyle ?? 'solid';
  }

  private get isPencil(): boolean {
    return this.parent instanceof PencilTool;
  }

  private get isHighlighter(): boolean {
    return this.parent instanceof HighlighterTool;
  }

  private get strokeWidth() {
    const styles = this.editor.activeStyles.peek();
    if (this.isPencil) return styles.pencilStrokeWidth ?? PENCIL_DEFAULT_WIDTH;
    if (this.isHighlighter) return styles.highlighterStrokeWidth ?? HIGHLIGHTER_DEFAULT_WIDTH;
    return styles.strokeWidth ?? 'medium';
  }

  override onEnter(info: PointerDownEvent): void {
    this._annotationSurfaceId = this.editor.getTopShapeAtPoint(info.point, isRasterAnnotationSurface)?.id as ShapeId | undefined;
    this._pressureSensitive = !this.isPencil && !this.isHighlighter && this.editor.activeStyles.value.pressureSensitive === true;
    this._simulatePressure = this._pressureSensitive && info.pointerType !== 'pen';
    const firstPt = this.makePoint(info.point, info);
    this._points = [firstPt];
    this._lastPt = info.point;
    this._id     = this.editor.createShapeId('freehand');

    this.editor.beginHistoryPreview();
    this.editor.batch('Draw Preview', () => {
      this.editor.createShape({
        id:       this._id,
        type:     'freehand',
        x:        info.point.x,
        y:        info.point.y,
        rotation: 0,
        meta:     {},
        props: {
          ...(this.isPencil && {
            isPencil: true,
            color: this.editor.activeStyles.peek().pencilColor ?? 'black',
            opacity: 0.78,
          }),
          ...(this.isHighlighter && {
            isHighlighter: true,
            color: this.editor.activeStyles.peek().highlighterColor ?? HIGHLIGHTER_COLORS.yellow,
            opacity: 0.32,
          }),
          points:     [firstPt],
          strokeWidth: this.strokeWidth,
          strokeStyle: this.strokeStyle,
          pressureSensitive: this._pressureSensitive,
          simulatePressure: this._simulatePressure,
          isClosed:   false,
          isComplete: false,
        },
      });
    }, { history: 'ignore' });
  }

  override onPointerMove(e: PointerMoveEvent): void {
    const minDistSq = (MIN_SCREEN_DISTANCE / this.editor.camera.getCamera().z) ** 2;
    const accepted: FreehandPoint[] = [];
    const append = (point: FreehandPoint) => {
      if (distSq(this._lastPt, point) < minDistSq) return;
      accepted.push(point);
      this._lastPt = point;
    };
    for (const sample of e.samples ?? []) append(this.makePoint(sample, sample));
    append(this.makePoint(e.point, e));
    if (!accepted.length) return;
    this._points = this._points.concat(accepted);

    this.editor.batch('Draw Preview Update', () => {
      this.editor.updateShape(this._id, {
        props: {
          points:     this._points,
          strokeWidth: this.strokeWidth,
          strokeStyle: this.strokeStyle,
          pressureSensitive: this._pressureSensitive,
          simulatePressure: this._simulatePressure,
          isClosed:   false,
          isComplete: false,
        },
      });
    }, { history: 'ignore' });
  }

  override onPointerUp(e: PointerUpEvent): void {
    // PointerUp can contain a final sample that never arrived as pointerMove.
    // Keep it so the committed stroke ends where the pointer actually ended.
    if (distSq(this._lastPt, e.point) > 0) {
      const last = this._points.at(-1);
      this._points = [...this._points, this.makePoint(e.point, {
        pressure: this.isPencil && !e.pressure ? last?.pressure : e.pressure,
        tilt: e.tilt ?? last?.tilt,
        tiltDirection: e.tiltDirection ?? last?.tiltDirection,
      })];
    }
    this._finishStroke();
  }

  private makePoint({ x, y }: Vec2, input: Omit<Partial<FreehandPoint>, 'x' | 'y'>): FreehandPoint {
    const point: FreehandPoint = { x, y, pressure: input.pressure ?? 0.5 };
    if (this.isPencil && input.tilt !== undefined) {
      point.tilt = input.tilt;
      if (input.tiltDirection) point.tiltDirection = input.tiltDirection;
    }
    return point;
  }

  override onPointerCancel(): void {
    // The browser/OS can cancel an in-progress pointer sequence for reasons
    // that have nothing to do with user intent — e.g. a trackpad
    // disambiguating a fast, short drag as a scroll/gesture attempt instead
    // of delivering a normal pointerUp. Losing a stroke the user can see on
    // screen is worse than keeping one that ends a sample early, so commit
    // whatever was actually drawn rather than discarding it.
    if (this._points.length === 1) {
      this.parent!.transition('idle');
      return;
    }
    this._finishStroke();
  }

  override onKeyDown(e: KeyDownEvent): void {
    if (e.key === 'Escape') {
      this.editor.cancelHistoryPreview();
      this.parent!.transition('idle');
    }
  }

  private _finishStroke(): void {
    try {
      this._commitStroke();
    } finally {
      // A stroke that cannot be saved must still end. Otherwise the next one
      // continues it, and the preview grows with everything that is written.
      this.parent!.transition('idle');
    }
  }

  private _commitStroke(): void {
    const surfaceId = this._annotationSurfaceId;
    const parentId = surfaceId && isRasterAnnotationSurface(this.editor.getShape(surfaceId))
      && this.editor.getShapePageId(surfaceId) === this.editor.getActivePageId() ? surfaceId : undefined;
    const pts = parentId ? this._points.map(point => ({
      ...point,
      ...this.editor.pageToParent(parentId, point),
      ...(point.tiltDirection && { tiltDirection: this.editor.pageDeltaToParent(parentId, point.tiltDirection) }),
    })) : this._points;

    // Compute AABB origin for shape.x/y
    let minX = Infinity, minY = Infinity;
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
    }

    // Final touch-up to the still-staged record (same id throughout).
    this.editor.batch('Draw Preview Update', () => {
      const changes = {
        x: minX,
        y: minY,
        props: {
          points:     pts,
          strokeWidth: this.strokeWidth,
          strokeStyle: this.strokeStyle,
          pressureSensitive: this._pressureSensitive,
          simulatePressure: this._simulatePressure,
          isClosed:   false,
          isComplete: true,
        },
      };
      if (parentId) {
        const { index, rebalanced } = this.editor.allocateIndexAbove(parentId);
        this.editor.executeCommand({
          id: 'shape.attach-ink',
          label: 'Attach Ink to Image',
          affectedIds: [this._id, ...rebalanced.keys()],
          execute: tx => {
            for (const [id, key] of rebalanced) tx.update(id, record => ({ ...record, index: key }));
            tx.update(this._id, record => ({
              ...record, ...changes, parentId, index,
              props: { ...(record['props'] as Record<string, unknown>), ...changes.props },
            }));
          },
        });
      } else {
        this.editor.updateShape(this._id, changes);
      }
    }, { history: 'ignore' });

    // Promote the staged record into the real store as a single atomic,
    // history-recorded transaction under its original id.
    this.editor.recordHistoryPreview('Create Freehand Stroke', new Map([[this._id, null]]));
  }

  override onExit(): void {
    // Safety net: if the tool is switched away mid-stroke without a
    // pointerUp/Escape, make sure no staged preview is left dangling.
    this.editor.cancelHistoryPreview();
  }
}

// ─────────────────────────────────────────────────────────────
// DrawTool (root)
// ─────────────────────────────────────────────────────────────

class FreehandTool extends StateNode {
  static override children = () => [Idle, Drawing];
}

export class DrawTool extends FreehandTool {
  static override readonly id = 'draw';
}

export class PencilTool extends FreehandTool {
  static override readonly id = 'pencil';
}

export class HighlighterTool extends FreehandTool {
  static override readonly id = 'highlighter';
}
