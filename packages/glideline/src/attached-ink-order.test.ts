// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createEditor, getMutableStoreForTesting, type GlideEditor } from './editor.js';
import { generateOrderKeysBetween, OrderKeySpaceExhaustedError } from './ordering.js';
import { FreehandPlugin } from './shapes/FreehandUtil.js';
import { RasterImageUtil } from './shapes/RasterImageUtil.js';
import { DrawTool } from './tools/DrawTool.js';
import type { ShapeId } from './types.js';

let editor: GlideEditor;
let page: ShapeId;

function pointer(type: 'pointerDown' | 'pointerMove' | 'pointerUp', x: number, y: number) {
  editor.dispatchEvent({ type, point: { x, y }, pressure: 0.5, shiftKey: false, altKey: false } as never);
}

function write(count = 1) {
  for (let stroke = 0; stroke < count; stroke++) {
    pointer('pointerDown', 100, 100);
    pointer('pointerMove', 120, 120);
    pointer('pointerUp', 140, 100);
  }
}

const ink = () => editor.getOrderedChildIds(page);
const points = (id: ShapeId) => (editor.getShape(id)!.props['points'] as unknown[]).length;

beforeEach(() => {
  editor = createEditor({
    plugins: [FreehandPlugin, { id: 'raster-image', shapes: [RasterImageUtil as never] }], tools: [DrawTool],
  });
  const assetId = 'asset:page';
  getMutableStoreForTesting(editor).transact({ origin: 'system', history: 'ignore' }, tx => {
    tx.insert({
      id: assetId, kind: 'asset', type: 'raster-image', schemaVersion: 1, meta: {},
      props: { hash: '0'.repeat(64), mimeType: 'image/png', byteLength: 1, width: 1, height: 1 },
    });
  });
  page = editor.createShape({
    type: 'raster-image', x: 0, y: 0, props: { assetId, w: 500, h: 500, annotationSurface: true },
  } as never) as ShapeId;
  editor.setCurrentTool('draw');
});

describe('ink on a picture', () => {
  it('keeps every stroke, in the order it was written', () => {
    write(300);
    expect(ink()).toHaveLength(300);
    expect(new Set(ink().map(points))).toEqual(new Set([3]));
    const last = ink().at(-1);
    write();
    expect(ink().at(-2)).toBe(last);
    expect(editor.interactions.active).toBe(false);
  });

  it('makes room on a picture that an earlier version filled up', () => {
    // Earlier versions halved the space that was left with every stroke.
    vi.spyOn(editor, 'allocateIndexAbove').mockImplementation(parentId => {
      const top = editor.getShape(editor.getOrderedChildIds(parentId as ShapeId).at(-1)!)?.index ?? null;
      return { index: generateOrderKeysBetween(top, null, 1)[0]!, rebalanced: new Map() };
    });
    expect(() => write(200)).toThrow(OrderKeySpaceExhaustedError);
    vi.restoreAllMocks();
    const before = ink();
    expect(before.length).toBeGreaterThan(100);

    write(3);
    expect(ink().slice(0, before.length)).toEqual(before);
    expect(ink()).toHaveLength(before.length + 3);
    for (let undone = 0; undone < 3; undone++) editor.undo();
    expect(ink()).toEqual(before);
    editor.redo();
    expect(ink()).toHaveLength(before.length + 1);
  });

  it('ends a stroke that cannot be saved, so the next one starts on its own', () => {
    vi.spyOn(editor, 'allocateIndexAbove').mockImplementationOnce(() => { throw new Error('No room'); });
    expect(() => write()).toThrow('No room');
    expect(editor.interactions.active).toBe(false);
    write();
    expect(ink().map(points)).toEqual([3]);
  });
});

it('exports a full page without reading every shape once per stroke', () => {
  write(200);
  const read = vi.spyOn(editor, 'getShape');
  const svg = editor.exportToSvg([page]);
  // Each stroke costs a fixed number of reads, however many strokes there are.
  expect(read.mock.calls.length).toBeLessThan(200 * 40);
  const paths = new DOMParser().parseFromString(svg, 'image/svg+xml').querySelectorAll('path');
  expect(paths.length).toBe(200);
});
