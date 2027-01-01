import React, { useEffect, useRef } from 'react';
import {
  type LineShape,
  getArrowBendHandlePoint,
  getOrthoHandles,
  type ArrowShape,
  type ArrowUtil,
  type GlideEditor,
  type GlideShape,
  type ResizeHandle,
  type ShapeId,
} from '@durgakiran/glideline';
import { useGlideboardController } from './GlideboardContext.js';
import { wbTheme } from './theme.js';

const HANDLE_SIZE = 8;
const ROTATION_HANDLE_OFFSET = 20;

function resolveColor(color: string): string {
  if (typeof window === 'undefined') return color;
  if (!color.startsWith('var(')) return color;

  const match = color.match(/^var\((--[a-zA-Z0-9-]+)(?:,\s*(.+))?\)$/);
  if (!match) return color;

  const propName = match[1];
  const fallback = match[2];

  const resolved = window.getComputedStyle(document.documentElement || document.body)
    .getPropertyValue(propName)
    .trim();

  if (resolved) return resolved;
  if (fallback) {
    return resolveColor(fallback);
  }
  return color;
}

interface OverlayBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  w: number;
  h: number;
  rotation: number;
}

function getSelectionData(editor: GlideEditor) {
  const selectedIds = editor.getSelectionSignal().value;
  if (!selectedIds || selectedIds.length === 0) return null;

  const boxes: OverlayBounds[] = [];
  const shapes: GlideShape[] = [];
  for (const id of selectedIds) {
    const shape = editor.getShapeSignal(id).value as GlideShape | null;
    if (!shape || editor.isShapeEffectivelyHidden(id)) continue;
    const worldBounds = editor.getShapeWorldBounds(shape);
    boxes.push({
      minX: worldBounds.minX,
      minY: worldBounds.minY,
      maxX: worldBounds.maxX,
      maxY: worldBounds.maxY,
      w: worldBounds.w,
      h: worldBounds.h,
      rotation: shape.rotation ?? 0,
    });
    shapes.push(shape);
  }

  return { boxes, shapes };
}

const ORTHO_RESIZE_CURSORS = ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'] as const;

export function getCursorForHandle(handleId: string, editor?: GlideEditor): string {
  if (editor && handleId.startsWith('ortho-segment-')) {
    const [id] = editor.getSelectedShapeIds();
    const arrow = id && editor.getShape(id);
    if (arrow?.type === 'arrow') {
      const { a, b, c, d } = editor.transforms.getParentWorldTransform(arrow.parentId);
      const angle = handleId.startsWith('ortho-segment-x-') ? Math.atan2(b, a) : Math.atan2(d, c);
      const direction = Math.round(angle / (Math.PI / 4));
      return ORTHO_RESIZE_CURSORS[(direction + 4) % 4]!;
    }
  }
  if (handleId.startsWith('ortho-segment-x-')) return 'ew-resize';
  if (handleId.startsWith('ortho-segment-y-')) return 'ns-resize';
  if (handleId.startsWith('ortho-waypoint-')) return 'move';
  if (handleId === 'connector-label') return 'grab';
  if (handleId === 'rotate' || handleId === 'bend') {
    return 'grab';
  }
  if (handleId === 'start' || handleId === 'end') {
    return 'crosshair';
  }
  const map: Record<string, string> = {
    nw: 'nw-resize',
    n: 'n-resize',
    ne: 'ne-resize',
    e: 'e-resize',
    se: 'se-resize',
    s: 's-resize',
    sw: 'sw-resize',
    w: 'w-resize',
  };
  return map[handleId] || 'default';
}

interface HandlePoint { readonly id: string; readonly point: { x: number; y: number } }

/** Half of the area that takes a press on a handle, in screen pixels. A fingertip covers about 44 pixels. */
const HANDLE_RADIUS = 8;
const TOUCH_HANDLE_RADIUS = 22;

/**
 * The handle under a press. A finger gets a wider area, but never so wide
 * that a small shape can only be resized and no longer moved.
 */
export function getHandleAtPagePoint(editor: GlideEditor, pageX: number, pageY: number, touch = false): string | null {
  const selData = getSelectionData(editor);
  if (!selData || selData.boxes.length === 0) return null;

  const { boxes, shapes } = selData;
  const zoom = editor.camera.signal.value.z;
  const nearest = (handles: readonly HandlePoint[], radius: number): string | null => {
    let found: string | null = null;
    let closest = radius;
    for (const { id, point } of handles) {
      const distance = Math.hypot(pageX - point.x, pageY - point.y) * zoom;
      if (distance > closest || (distance === closest && found)) continue;
      found = id;
      closest = distance;
    }
    return found;
  };
  const radius = touch ? TOUCH_HANDLE_RADIUS : HANDLE_RADIUS;

  const single = shapes.length === 1 ? shapes[0] : undefined;
  if (single?.type === 'arrow' || single?.type === 'line') {
    const { start, end } = getEndpointPositions(editor, single as ArrowShape | LineShape);
    const length = Math.hypot(end.x - start.x, end.y - start.y) * zoom;
    const reach = touch ? Math.max(HANDLE_RADIUS, Math.min(radius, length / 4)) : radius;
    const endpoint = nearest([{ id: 'start', point: start }, { id: 'end', point: end }], reach);
    if (endpoint || single.type === 'line') return endpoint;
    const arrow = single as ArrowShape;
    if (isOverConnectorLabel(editor, arrow, { x: pageX, y: pageY })) return 'connector-label';
    if (arrow.props.routeStyle === 'ortho') return nearest(getOrthoHandles(editor, arrow), reach);
    const bendPoint = getArrowBendHandlePoint(editor, arrow);
    return bendPoint ? nearest([{ id: 'bend', point: bendPoint }], reach) : null;
  }

  const shape = shapes.length === 1 ? shapes[0]! : null;
  const bounds = shape ? editor.getShapeUtil(shape.type).getGeometry(shape as any).getBounds() : {
    minX: Math.min(...boxes.map(box => box.minX)), minY: Math.min(...boxes.map(box => box.minY)),
    maxX: Math.max(...boxes.map(box => box.maxX)), maxY: Math.max(...boxes.map(box => box.maxY)),
  };
  const util = shape && editor.getShapeUtil(shape.type);
  const toPage = (x: number, y: number) => shape ? editor.localToPage(shape.id as any, { x, y }) : { x, y };
  const centerX = (bounds.minX + bounds.maxX) / 2;
  const centerY = (bounds.minY + bounds.maxY) / 2;
  const { x, y } = shape ? editor.pageToLocal(shape.id as any, { x: pageX, y: pageY }) : { x: pageX, y: pageY };
  const inside = x > bounds.minX && x < bounds.maxX && y > bounds.minY && y < bounds.maxY;
  const side = Math.min(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY) * zoom;
  const reach = touch && inside ? Math.max(HANDLE_RADIUS, Math.min(radius, side / 4)) : radius;

  const canRotate = shape ? !util!.hideRotateHandle(shape as any) : boxes.length === 1;
  const canResize = !util?.hideResizeHandles(shape as any);
  const rotate = { id: 'rotate', point: toPage(centerX, bounds.minY - ROTATION_HANDLE_OFFSET / zoom) };
  const supported = shape ? util!.getResizeHandles(shape as any) : null;
  const resize = canResize ? [
    { id: 'nw', point: toPage(bounds.minX, bounds.minY) },
    { id: 'n', point: toPage(centerX, bounds.minY) },
    { id: 'ne', point: toPage(bounds.maxX, bounds.minY) },
    { id: 'e', point: toPage(bounds.maxX, centerY) },
    { id: 'se', point: toPage(bounds.maxX, bounds.maxY) },
    { id: 's', point: toPage(centerX, bounds.maxY) },
    { id: 'sw', point: toPage(bounds.minX, bounds.maxY) },
    { id: 'w', point: toPage(bounds.minX, centerY) },
  ].filter(handle => !supported || supported.includes(handle.id as ResizeHandle)) : [];

  // The rotate handle sits close to the top one. Whichever is nearer to the press takes it.
  return nearest(canRotate ? [rotate, ...resize] : resize, reach);
}

function isOverConnectorLabel(editor: GlideEditor, arrow: ArrowShape, point: { x: number; y: number }): boolean {
  const util = editor.getShapeUtil('arrow') as ArrowUtil;
  return util.hitTestLabel(arrow, editor.pageToLocal(arrow.id, point));
}

function drawGeometryOutline(
  editor: GlideEditor,
  ctx: CanvasRenderingContext2D,
  shape: GlideShape,
  stroke: string,
  fill: string,
  strokeWidth: number,
  zoom: number,
) {
  const geometry = editor.getShapeUtil(shape.type).getGeometry(shape as any);
  const outline = geometry.getOutline();
  if (outline.length === 0) return;

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(outline[0].x, outline[0].y);
  for (let i = 1; i < outline.length; i++) {
    ctx.lineTo(outline[i].x, outline[i].y);
  }
  if (shape.type !== 'arrow' && shape.type !== 'freehand') {
    ctx.closePath();
  }

  ctx.lineWidth = strokeWidth / zoom;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = resolveColor(stroke);
  ctx.fillStyle = resolveColor(fill);

  if (fill !== 'transparent') {
    ctx.fill();
  }
  ctx.stroke();
  ctx.restore();
}

function drawCandidate(
  editor: GlideEditor,
  ctx: CanvasRenderingContext2D,
  shape: GlideShape,
  candidate: any,
  stroke: string,
  fill: string,
  strokeWidth: number,
  anchorRadius: number,
  activeRadius: number,
  zoom: number,
) {
  ctx.save();
  const transform = editor.getWorldTransform(shape.id as any);
  ctx.transform(transform.a, transform.b, transform.c, transform.d, transform.e, transform.f);
  drawGeometryOutline(editor, ctx, shape, stroke, fill, strokeWidth, zoom);
  ctx.restore();

  ctx.save();
  ctx.lineWidth = 2 / zoom;
  ctx.strokeStyle = resolveColor(stroke);
  ctx.fillStyle = resolveColor(wbTheme.selectionFill);
  for (const anchor of candidate.candidateAnchors) {
    ctx.beginPath();
    ctx.arc(anchor.point.x, anchor.point.y, anchorRadius / zoom, 0, 2 * Math.PI);
    ctx.fill();
    ctx.stroke();
  }

  ctx.beginPath();
  ctx.arc(candidate.point.x, candidate.point.y, activeRadius / zoom, 0, 2 * Math.PI);
  ctx.fillStyle = resolveColor(stroke);
  ctx.strokeStyle = resolveColor(wbTheme.selectionFill);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawSelectedShapeOutline(
  editor: GlideEditor,
  ctx: CanvasRenderingContext2D,
  shape: GlideShape,
  stroke: string,
  zoom: number,
) {
  const id = shape.id as ShapeId;
  ctx.save();

  // Match the shape layer's clipping frame, in page coordinates.
  const frame = editor.getClippingFrameAncestors(id)[0];
  if (frame) {
    const corners = editor.getShapeLocalOutline(frame.id as ShapeId)
      .map(point => editor.localToPage(frame.id as ShapeId, point));
    ctx.beginPath();
    ctx.moveTo(corners[0]!.x, corners[0]!.y);
    for (const point of corners.slice(1)) ctx.lineTo(point.x, point.y);
    ctx.closePath();
    ctx.clip();
  }

  const { a, b, c, d, e, f } = editor.getWorldTransform(id);
  ctx.transform(a, b, c, d, e, f);
  ctx.setLineDash([]);
  drawGeometryOutline(editor, ctx, shape, stroke, 'transparent', 2, zoom);
  ctx.restore();
}

function getEndpointPositions(editor: GlideEditor, shape: ArrowShape | LineShape) {
  const { start, end } = shape.props;
  return {
    start: editor.localToPage(shape.id, 'point' in start ? start.point : start),
    end: editor.localToPage(shape.id, 'point' in end ? end.point : end),
  };
}

function drawSelection(editor: GlideEditor, ctx: CanvasRenderingContext2D, zoom: number) {
  const selData = getSelectionData(editor);
  if (!selData || selData.boxes.length === 0) return;

  const { boxes, shapes } = selData;

  const single = shapes.length === 1 ? shapes[0] : undefined;
  if (single?.type === 'arrow' || single?.type === 'line') {
    const arrow = single.type === 'arrow' ? single as ArrowShape : undefined;
    const bendPoint = arrow && arrow.props.routeStyle !== 'ortho' ? getArrowBendHandlePoint(editor, arrow) : null;
    const { start: startWorld, end: endWorld } = getEndpointPositions(editor, single as ArrowShape | LineShape);

    const hs = HANDLE_SIZE / zoom;

    ctx.save();
    ctx.lineWidth = 1 / zoom;
    ctx.strokeStyle = resolveColor(wbTheme.accent);
    ctx.fillStyle = resolveColor(wbTheme.selectionFill);
    ctx.setLineDash([]);

    // Start diamond
    ctx.save();
    ctx.translate(startWorld.x, startWorld.y);
    ctx.rotate(Math.PI / 4);
    ctx.fillRect(-hs / 2, -hs / 2, hs, hs);
    ctx.strokeRect(-hs / 2, -hs / 2, hs, hs);
    ctx.restore();

    // End diamond
    ctx.save();
    ctx.translate(endWorld.x, endWorld.y);
    ctx.rotate(Math.PI / 4);
    ctx.fillRect(-hs / 2, -hs / 2, hs, hs);
    ctx.strokeRect(-hs / 2, -hs / 2, hs, hs);
    ctx.restore();

    for (const { point, moveAxis } of arrow ? getOrthoHandles(editor, arrow) : []) {
      if (isOverConnectorLabel(editor, arrow!, point)) continue;
      ctx.save();
      ctx.translate(point.x, point.y);
      if (moveAxis) {
        const origin = editor.pageToParent(single.parentId, point);
        const along = editor.parentToPage(single.parentId, {
          x: origin.x + (moveAxis === 'y' ? 1 : 0),
          y: origin.y + (moveAxis === 'x' ? 1 : 0),
        });
        ctx.rotate(Math.atan2(along.y - point.y, along.x - point.x));
      }
      const w = (moveAxis ? 14 : 8) / zoom;
      const h = (moveAxis ? 6 : 8) / zoom;
      if (moveAxis && ctx.roundRect) {
        ctx.beginPath();
        ctx.roundRect(-w / 2, -h / 2, w, h, h / 2);
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.fillRect(-w / 2, -h / 2, w, h);
        ctx.strokeRect(-w / 2, -h / 2, w, h);
      }
      ctx.restore();
    }

    // Curve bend handle
    if (bendPoint && arrow && !isOverConnectorLabel(editor, arrow, bendPoint)) {
      ctx.beginPath();
      ctx.arc(bendPoint.x, bendPoint.y, 5 / zoom, 0, 2 * Math.PI);
      ctx.fillStyle = resolveColor(wbTheme.accent);
      ctx.strokeStyle = resolveColor(wbTheme.selectionFill);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  if (shapes.length === 1) {
    const shape = shapes[0]!;
    const util = editor.getShapeUtil(shape.type);
    const bounds = util.getGeometry(shape as any).getBounds();
    const centerX = bounds.minX + bounds.w / 2;
    const transform = editor.getWorldTransform(shape.id as any);
    ctx.save();
    ctx.transform(transform.a, transform.b, transform.c, transform.d, transform.e, transform.f);
    ctx.strokeStyle = resolveColor(wbTheme.accent);
    ctx.lineWidth = 1 / zoom;
    ctx.setLineDash([4 / zoom, 2 / zoom]);
    ctx.strokeRect(bounds.minX, bounds.minY, bounds.w, bounds.h);

    ctx.setLineDash([]);
    if (!util.hideRotateHandle(shape as any)) {
      const rotateY = bounds.minY - ROTATION_HANDLE_OFFSET / zoom;
      ctx.beginPath();
      ctx.moveTo(centerX, bounds.minY);
      ctx.lineTo(centerX, rotateY);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(centerX, rotateY, 5 / zoom, 0, 2 * Math.PI);
      ctx.fillStyle = resolveColor(wbTheme.selectionFill);
      ctx.fill();
      ctx.stroke();
    }
    if (!util.hideResizeHandles(shape as any)) {
      const hs = HANDLE_SIZE / zoom;
      const allPoints: { id: ResizeHandle; x: number; y: number }[] = [
        { id: 'nw', x: bounds.minX, y: bounds.minY },
        { id: 'n', x: centerX, y: bounds.minY },
        { id: 'ne', x: bounds.maxX, y: bounds.minY },
        { id: 'e', x: bounds.maxX, y: bounds.minY + bounds.h / 2 },
        { id: 'se', x: bounds.maxX, y: bounds.maxY },
        { id: 's', x: centerX, y: bounds.maxY },
        { id: 'sw', x: bounds.minX, y: bounds.maxY },
        { id: 'w', x: bounds.minX, y: bounds.minY + bounds.h / 2 },
      ];
      const points = allPoints.filter(handle => util.getResizeHandles(shape as any).includes(handle.id));
      for (const { x, y } of points) {
        ctx.fillRect(x! - hs / 2, y! - hs / 2, hs, hs);
        ctx.strokeRect(x! - hs / 2, y! - hs / 2, hs, hs);
      }
    }
    ctx.restore();
    return;
  }

  const accent = resolveColor(wbTheme.accent);
  for (const shape of shapes) drawSelectedShapeOutline(editor, ctx, shape, accent, zoom);

  const minX = Math.min(...boxes.map(box => box.minX));
  const minY = Math.min(...boxes.map(box => box.minY));
  const maxX = Math.max(...boxes.map(box => box.maxX));
  const maxY = Math.max(...boxes.map(box => box.maxY));
  const width = maxX - minX;
  const height = maxY - minY;
  const cx = minX + width / 2;
  const cy = minY + height / 2;
  const rotation = boxes.length === 1 ? boxes[0]!.rotation : 0;

  ctx.save();
  if (boxes.length === 1 && rotation !== 0) {
    ctx.translate(cx, cy);
    ctx.rotate(rotation);
    ctx.translate(-cx, -cy);
  }

  // Bounding dashed rect
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1 / zoom;
  ctx.setLineDash([4 / zoom, 2 / zoom]);
  ctx.strokeRect(minX, minY, width, height);

  let showRotate = true;
  let showResize = true;
  if (boxes.length === 1) {
    const util = editor.getShapeUtil(shapes[0]!.type);
    showRotate = !util.hideRotateHandle(shapes[0] as any);
    showResize = !util.hideResizeHandles(shapes[0] as any);
  }

  ctx.setLineDash([]);

  // Rotate handle
  if (showRotate && boxes.length === 1) {
    const rotY = minY - ROTATION_HANDLE_OFFSET / zoom;
    ctx.beginPath();
    ctx.moveTo(cx, minY);
    ctx.lineTo(cx, rotY);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, rotY, 5 / zoom, 0, 2 * Math.PI);
    ctx.fillStyle = resolveColor(wbTheme.selectionFill);
    ctx.fill();
    ctx.stroke();
  }

  // Resize handles
  if (showResize) {
    const hs = HANDLE_SIZE / zoom;
    const rx = 1 / zoom;
    const handles = [
      { id: 'nw', px: minX, py: minY },
      { id: 'n', px: cx, py: minY },
      { id: 'ne', px: maxX, py: minY },
      { id: 'e', px: maxX, py: minY + height / 2 },
      { id: 'se', px: maxX, py: maxY },
      { id: 's', px: cx, py: maxY },
      { id: 'sw', px: minX, py: maxY },
      { id: 'w', px: minX, py: minY + height / 2 },
    ];

    ctx.fillStyle = resolveColor(wbTheme.selectionFill);
    for (const h of handles) {
      if (ctx.roundRect) {
        ctx.beginPath();
        ctx.roundRect(h.px - hs / 2, h.py - hs / 2, hs, hs, rx);
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.fillRect(h.px - hs / 2, h.py - hs / 2, hs, hs);
        ctx.strokeRect(h.px - hs / 2, h.py - hs / 2, hs, hs);
      }
    }
  }

  ctx.restore();
}

function drawMarquee(editor: GlideEditor, ctx: CanvasRenderingContext2D, zoom: number) {
  const selectTool = editor.getCurrentTool();
  const marqueeState = (selectTool as any)._childMap?.get('marqueeSelecting');
  const rect = marqueeState?.marqueeBoxSignal?.value as { minX: number; minY: number; w: number; h: number } | undefined;

  if (!rect || rect.w === 0 || rect.h === 0) return;

  ctx.save();
  ctx.fillStyle = resolveColor(wbTheme.accentSurface);
  ctx.strokeStyle = resolveColor(wbTheme.accent);
  ctx.lineWidth = 1 / zoom;
  ctx.setLineDash([3 / zoom, 2 / zoom]);
  ctx.fillRect(rect.minX, rect.minY, rect.w, rect.h);
  ctx.strokeRect(rect.minX, rect.minY, rect.w, rect.h);
  ctx.restore();
}

function drawSnapGuides(editor: GlideEditor, ctx: CanvasRenderingContext2D, zoom: number) {
  const guides = editor.snapping.guides.peek();
  if (guides.length === 0) return;
  ctx.save();
  ctx.strokeStyle = resolveColor(wbTheme.accent);
  ctx.lineWidth = 1 / zoom;
  ctx.setLineDash([3 / zoom, 3 / zoom]);
  for (const guide of guides) {
    ctx.beginPath();
    if (guide.axis === 'x') {
      ctx.moveTo(guide.position, guide.start);
      ctx.lineTo(guide.position, guide.end);
    } else {
      ctx.moveTo(guide.start, guide.position);
      ctx.lineTo(guide.end, guide.position);
    }
    ctx.stroke();
  }
  ctx.restore();
}

function drawBindingPreview(editor: GlideEditor, ctx: CanvasRenderingContext2D, zoom: number) {
  const preview = editor.bindingPreview.value;
  if (!preview) return;

  const activeSig = editor.getShapeSignal(preview.targetId);
  const activeShape = activeSig.value as GlideShape | null;
  if (!activeShape) return;

  const sourceSig = preview.sourceCandidate ? editor.getShapeSignal(preview.sourceCandidate.targetId) : undefined;
  const sourceShape = sourceSig?.value as GlideShape | null;

  if (preview.sourceCandidate && sourceShape) {
    drawCandidate(
      editor,
      ctx,
      sourceShape,
      preview.sourceCandidate,
      '#74c7ec', // BINDING_SOURCE_PREVIEW_STROKE
      'rgba(116, 199, 236, 0.1)',
      2,
      5,
      7,
      zoom
    );
  }

  drawCandidate(
    editor,
    ctx,
    activeShape,
    preview,
    '#a6e3a1', // BINDING_PREVIEW_STROKE
    'rgba(166, 227, 161, 0.12)',
    2,
    5,
    7,
    zoom
  );
}

export function CanvasOverlays() {
  const controller = useGlideboardController();
  const { editor } = controller;
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let marqueeSignal: { subscribe(callback: () => void): () => void } | null = null;
    let disposeMarquee: (() => void) | null = null;
    let subscribingMarquee = false;

    const syncMarqueeSubscription = () => {
      const selectTool = editor.currentToolId.peek() === 'select'
        ? editor.getCurrentTool()
        : null;
      const nextSignal = (selectTool as any)?._childMap
        ?.get('marqueeSelecting')
        ?.marqueeBoxSignal as typeof marqueeSignal;
      if (nextSignal === marqueeSignal) return;

      disposeMarquee?.();
      marqueeSignal = nextSignal ?? null;
      disposeMarquee = null;
      if (marqueeSignal) {
        subscribingMarquee = true;
        disposeMarquee = marqueeSignal.subscribe(() => {
          if (!subscribingMarquee) draw();
        });
        subscribingMarquee = false;
      }
    };

    const draw = () => {
      syncMarqueeSubscription();
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const { x: cx, y: cy, z: zoom } = editor.camera.signal.value;
      const dpr = window.devicePixelRatio || 1;

      // Get bounds and adjust dimensions for high-DPI scaling
      const rect = canvas.getBoundingClientRect();
      const w = rect.width;
      const h = rect.height;

      const physicalW = Math.ceil(w * dpr);
      const physicalH = Math.ceil(h * dpr);
      if (canvas.width !== physicalW || canvas.height !== physicalH) {
        canvas.width = physicalW;
        canvas.height = physicalH;
      }

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      ctx.scale(zoom * dpr, zoom * dpr);
      ctx.translate(-cx, -cy);

      drawSelection(editor, ctx, zoom);
      drawSnapGuides(editor, ctx, zoom);
      drawMarquee(editor, ctx, zoom);
      drawBindingPreview(editor, ctx, zoom);
    };

    const observedSignals = [
      editor.camera.signal,
      editor.bindingPreview,
      editor.getSelectionSignal(),
      editor.currentToolId,
      editor.interactions.getChangedIdsSignal(),
      editor.snapping.guides,
    ];
    let subscribingBaseSignals = true;
    const disposers = observedSignals.map(observed => observed.subscribe(() => {
      if (!subscribingBaseSignals) draw();
    }));
    subscribingBaseSignals = false;
    const disposeStore = editor.store.listen(changes => {
      const selectedIds = editor.getSelectedShapeIds();
      const relevantIds = new Set<string>([
        ...selectedIds,
        ...editor.interactions.changedIds,
      ]);
      const preview = editor.bindingPreview.peek();
      if (preview) {
        relevantIds.add(preview.targetId);
        if (preview.sourceCandidate) relevantIds.add(preview.sourceCandidate.targetId);
      }
      const selectedGroups = new Set<string>();
      for (const selectedId of selectedIds) {
        for (const ancestor of editor.getAncestors(selectedId)) relevantIds.add(ancestor.id);
        if (editor.getShape(selectedId)?.type === 'group') selectedGroups.add(selectedId);
        for (const binding of editor.getBindingsFromShape(selectedId)) {
          relevantIds.add(binding.id);
          relevantIds.add(binding.toId);
        }
      }
      if (changes.changedIds.some(id => relevantIds.has(id))) {
        draw();
        return;
      }
      // Check both parents so deletion and moving a child out of a group
      // refresh the group's outline as well as additions and moves within it.
      if (selectedGroups.size > 0 && changes.deltas.some(({ before, after }) =>
        [before, after].some(record => {
          if (record?.['kind'] !== 'shape') return false;
          const parentId = record['parentId'] as ShapeId;
          return selectedGroups.has(parentId)
            || editor.getAncestors(parentId).some(parent => selectedGroups.has(parent.id));
        }),
      )) draw();
    });

    const resizeObserver = typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(() => draw());
    resizeObserver?.observe(canvas);
    draw();

    return () => {
      resizeObserver?.disconnect();
      disposeMarquee?.();
      disposeStore();
      for (const dispose of disposers) dispose();
    };
  }, [editor]);

  return (
    <canvas
      ref={canvasRef}
      style={{
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
      }}
    />
  );
}
