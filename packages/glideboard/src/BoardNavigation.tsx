import React, { memo, useEffect, useMemo, useState } from 'react';
import type { Box2d, GlideEditor, GlideShape, PageId, ShapeId } from '@durgakiran/glideline';
import { makeBox } from '@durgakiran/glideline';
import { BackToContentButton } from './BackToContentButton.js';
import { useGlideboardController } from './GlideboardContext.js';
import { wbTheme } from './theme.js';
import { useSignalValue } from './useSignalValue.js';

const EDIT_IDLE_DELAY = 1500;
const MINIMAP_COLUMNS = 32;
const MINIMAP_ROWS = 20;

type BoardItem = { shape: GlideShape; bounds: Box2d };

function intersects(a: Box2d, b: Box2d): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

function readBoardItem(editor: GlideEditor, shape: GlideShape): BoardItem | undefined {
  if (shape.type === 'group') return undefined;
  let { minX, minY, maxX, maxY } = editor.getShapeVisualWorldBounds(shape);
  for (const frame of editor.getClippingFrameAncestors(shape.id as ShapeId)) {
    const clip = editor.getShapeWorldBounds(frame);
    minX = Math.max(minX, clip.minX);
    minY = Math.max(minY, clip.minY);
    maxX = Math.min(maxX, clip.maxX);
    maxY = Math.min(maxY, clip.maxY);
  }
  if (maxX >= minX && maxY >= minY) {
    return { shape, bounds: makeBox(minX, minY, maxX - minX, maxY - minY) };
  }
  return undefined;
}

function distanceToContent(box: Box2d, x: number, y: number): number {
  return Math.hypot(Math.max(0, box.minX - x, x - box.maxX), Math.max(0, box.minY - y, y - box.maxY));
}

function useMinimapVisibility(editor: GlideEditor, editing: boolean): boolean {
  const [coolingDown, setCoolingDown] = useState(editing);
  const [localEditRevision, setLocalEditRevision] = useState(0);

  useEffect(() => editor.store.listen(change => {
    // Click-to-place, paste, and keyboard commands can commit without a live preview.
    if (change.scope !== 'document'
      || !['user', 'undo', 'redo'].includes(change.origin)
      || !change.deltas.some(({ before, after }) => {
        const kind = (after ?? before)?.['kind'];
        return kind === 'shape' || kind === 'binding';
      })) return;
    setCoolingDown(true);
    setLocalEditRevision(change.revision);
  }), [editor]);

  useEffect(() => {
    if (editing) {
      setCoolingDown(true);
      return;
    }
    if (coolingDown) {
      const timer = setTimeout(() => setCoolingDown(false), EDIT_IDLE_DELAY);
      return () => clearTimeout(timer);
    }
  }, [editing, coolingDown, localEditRevision]);
  return !editing && !coolingDown;
}

function rectProps(bounds: Box2d) {
  return { x: bounds.x, y: bounds.y, width: bounds.w, height: bounds.h };
}

function contentBounds(items: BoardItem[]): Box2d | undefined {
  if (!items.length) return undefined;
  let { minX, minY, maxX, maxY } = items[0]!.bounds;
  for (const { bounds } of items) {
    minX = Math.min(minX, bounds.minX);
    minY = Math.min(minY, bounds.minY);
    maxX = Math.max(maxX, bounds.maxX);
    maxY = Math.max(maxY, bounds.maxY);
  }
  return makeBox(minX, minY, maxX - minX, maxY - minY);
}

function InkCoverage({ inkBounds, bounds }: { inkBounds: Box2d[]; bounds: Box2d }) {
  const cellSize = Math.max(bounds.w / MINIMAP_COLUMNS, bounds.h / MINIMAP_ROWS, 1);
  const columns = Math.max(1, Math.min(MINIMAP_COLUMNS, Math.ceil(bounds.w / cellSize)));
  const rows = Math.max(1, Math.min(MINIMAP_ROWS, Math.ceil(bounds.h / cellSize)));
  const cells = new Uint8Array(columns * rows);
  for (const ink of inkBounds) {
    const left = Math.min(columns - 1, Math.floor((ink.minX - bounds.minX) / cellSize));
    const top = Math.min(rows - 1, Math.floor((ink.minY - bounds.minY) / cellSize));
    const right = Math.max(left, Math.min(columns - 1, Math.ceil((ink.maxX - bounds.minX) / cellSize) - 1));
    const bottom = Math.max(top, Math.min(rows - 1, Math.ceil((ink.maxY - bounds.minY) / cellSize) - 1));
    for (let row = top; row <= bottom; row++) cells.fill(1, row * columns + left, row * columns + right + 1);
  }

  // Merge neighbouring cells on each row into a single navigational overlay.
  const path: string[] = [];
  for (let row = 0; row < rows; row++) {
    let column = 0;
    while (column < columns) {
      if (!cells[row * columns + column]) {
        column++;
        continue;
      }
      const first = column++;
      while (column < columns && cells[row * columns + column]) column++;
      const width = column - first;
      path.push(`M${first} ${row}h${width}v1h-${width}z`);
    }
  }
  return <path data-glideboard-role="minimap-ink" d={path.join(' ')}
    transform={`translate(${bounds.x} ${bounds.y}) scale(${cellSize})`} fill={wbTheme.textSoft}
    opacity={0.65} stroke={wbTheme.textSoft} strokeWidth={0.5} vectorEffect="non-scaling-stroke" />;
}

const MinimapContent = memo(function MinimapContent({ editor, items, content }: {
  editor: GlideEditor; items: BoardItem[]; content?: Box2d;
}) {
  const inkBounds: Box2d[] = [];
  const landmarks: React.ReactNode[] = [];
  for (const item of items) {
    const { shape, bounds } = item;
    if (shape.type === 'freehand') {
      inkBounds.push(bounds);
      continue;
    }
    const id = shape.id as ShapeId;
    if (shape.type === 'arrow' || shape.type === 'line') {
      const points = editor.transforms.getWorldOutline(id);
      if (points.length > 1) {
        landmarks.push(<polyline key={id} points={points.map(point => `${point.x},${point.y}`).join(' ')}
          fill="none" stroke={wbTheme.textSoft} strokeLinecap="round" vectorEffect="non-scaling-stroke" />);
        continue;
      }
    }
    landmarks.push(<rect key={id} {...rectProps(bounds)}
      fill={shape.type === 'frame' ? 'none' : wbTheme.borderStrong}
      stroke={wbTheme.textSoft} strokeOpacity={0.65} vectorEffect="non-scaling-stroke" />);
  }
  return <>{content && inkBounds.length > 0 && <InkCoverage inkBounds={inkBounds} bounds={content} />}{landmarks}</>;
});

function Minimap({ editor, items, viewport }: { editor: GlideEditor; items: BoardItem[]; viewport: Box2d }) {
  const content = useMemo(() => contentBounds(items), [items]);
  const bounds = content ?? viewport;
  const minX = Math.min(bounds.minX, viewport.minX);
  const minY = Math.min(bounds.minY, viewport.minY);
  const maxX = Math.max(bounds.maxX, viewport.maxX);
  const maxY = Math.max(bounds.maxY, viewport.maxY);
  const padding = Math.max(maxX - minX, maxY - minY) * 0.05;
  const viewBox = [minX - padding, minY - padding, maxX - minX + 2 * padding, maxY - minY + 2 * padding].join(' ');

  return (
    <div data-glideboard-role="minimap" style={{
      position: 'absolute', right: 16, bottom: 68, zIndex: 49,
      width: 152, height: 98, padding: 5, boxSizing: 'border-box',
      background: wbTheme.surface, border: `1px solid ${wbTheme.border}`,
      borderRadius: 10, boxShadow: wbTheme.statusShadow,
      pointerEvents: 'none',
    }}>
      <svg role="img" aria-label="Minimap of the current whiteboard page and viewport"
        width="100%" height="100%" viewBox={viewBox}>
        <MinimapContent editor={editor} items={items} content={content} />
        <rect data-glideboard-role="minimap-viewport" {...rectProps(viewport)} fill={wbTheme.accentSurface}
          stroke={wbTheme.accent} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
  );
}

export function BoardNavigation({ viewportRevision, pointerEditing }: { viewportRevision: number; pointerEditing: boolean }) {
  const { editor, assetPlacementSignal } = useGlideboardController();
  const camera = useSignalValue(editor.camera.signal);
  const pageId = useSignalValue(editor.activePageId);
  const editingId = useSignalValue(editor.editingShapeId);
  const interactionKind = useSignalValue(editor.interactions.getKindSignal());
  const assetPlacement = useSignalValue(assetPlacementSignal);
  const documentVersion = useSignalValue(editor.getDocumentVersionSignal());
  // Lazy shape registration can make saved records renderable without a document edit.
  const runtimeShapeVersion = useSignalValue(editor.getRuntimeShapeVersionSignal());
  const editing = pointerEditing || interactionKind === 'document'
    || Boolean(editingId) || assetPlacement?.status === 'pending';
  // Document previews can change on every pointer move. Skip intermediate
  // preview revisions while the minimap is hidden.
  const contentVersion = editing ? editor.store.getVersionSignal().peek() : documentVersion;
  const viewport = useMemo(() => editor.getViewportBounds(), [editor, camera, viewportRevision]);
  const showMinimap = useMinimapVisibility(editor, editing);
  const readItem = useMemo(() => {
    const topLevelInk = new WeakMap<GlideShape, BoardItem>();
    return (shape: GlideShape) => {
      const cached = topLevelInk.get(shape);
      if (cached) return cached;
      const item = readBoardItem(editor, shape);
      // Page-level ink has no ancestor transform or clipping to invalidate its bounds.
      if (item && shape.type === 'freehand' && editor.getPage(shape.parentId as PageId)) {
        topLevelInk.set(shape, item);
      }
      return item;
    };
  }, [editor]);
  const needsBoardItems = useMemo(() => showMinimap
    || !editor.getShapesInBox(viewport, { ordered: false }).some(shape => {
      const item = readItem(shape);
      return item !== undefined && intersects(item.bounds, viewport);
    }), [editor, pageId, contentVersion, runtimeShapeVersion, editing, viewport, showMinimap, readItem]);
  // When visible content is confirmed and the minimap is hidden, neither
  // navigation control needs the geometry for the rest of the page.
  const items = useMemo(() => needsBoardItems
    ? editor.getShapes(true).map(readItem).filter(item => item !== undefined)
    : [], [editor, pageId, contentVersion, runtimeShapeVersion, editing, needsBoardItems, readItem]);

  if (viewport.w <= 0 || viewport.h <= 0) return null;
  const showBackToContent = items.length > 0 && !items.some(({ bounds }) => intersects(bounds, viewport));

  const returnToContent = () => {
    const { x, y, w, h } = editor.getViewportBounds();
    const centerX = x + w / 2;
    const centerY = y + h / 2;
    let nearest = items[0]!.bounds;
    let distance = distanceToContent(nearest, centerX, centerY);
    for (const { bounds } of items) {
      const nextDistance = distanceToContent(bounds, centerX, centerY);
      if (nextDistance < distance) {
        nearest = bounds;
        distance = nextDistance;
      }
    }
    editor.camera.setCamera({ x: nearest.x + (nearest.w - w) / 2, y: nearest.y + (nearest.h - h) / 2 });
  };

  return (
    <>
      {showMinimap ? <Minimap editor={editor} items={items} viewport={viewport} /> : null}
      {showBackToContent ? <BackToContentButton onClick={returnToContent} /> : null}
    </>
  );
}
