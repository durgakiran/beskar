// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { createEditor, type GlideEditor } from './editor.js';
import { FreehandPlugin, type FreehandShape } from './shapes/FreehandUtil.js';
import { GroupUtil } from './shapes/GroupUtil.js';
import { SelectTool } from './tools/SelectTool.js';
import type { ShapeId } from './types.js';

let editor: GlideEditor;
let id: ShapeId;

const draw = (x = 100, y = 100) => editor.createShape({
  type: 'freehand', x, y,
  props: {
    ...editor.getShapeUtil('freehand').getDefaultProps(), isComplete: true,
    points: [{ x, y, pressure: 0.5 }, { x: x + 100, y: y + 50, pressure: 0.5 }],
  },
} as never) as ShapeId;

/** Where the ink is on the page. */
function ink(shapeId = id): number[] {
  const { x, y, props } = editor.getShape(shapeId) as FreehandShape;
  return props.points.flatMap(point => {
    const page = editor.localToPage(shapeId, { x: point.x - x, y: point.y - y });
    return [page.x, page.y];
  }).map(value => Math.round(value * 1000) / 1000 + 0);
}

const start = [100, 100, 200, 150];
const moved = (dx: number, dy: number, from = start) => from.map((value, index) => value + (index % 2 ? dy : dx));

function pointer(type: 'pointerDown' | 'pointerMove' | 'pointerUp', x: number, y: number, extra = {}) {
  editor.dispatchEvent({ type, point: { x, y }, shiftKey: false, altKey: false, ...extra } as never);
}

beforeEach(() => {
  editor = createEditor({ plugins: [FreehandPlugin, { id: 'group', shapes: [GroupUtil as never] }], tools: [SelectTool] });
  id = draw();
});

describe('moving ink', () => {
  it('follows a drag, and undo and redo', () => {
    editor.setCurrentTool('select');
    pointer('pointerDown', 150, 125, { target: 'shape', shapeId: id });
    pointer('pointerMove', 170, 140);
    pointer('pointerMove', 190, 155);
    expect(ink()).toEqual(moved(40, 30));
    pointer('pointerUp', 190, 155);
    expect(ink()).toEqual(moved(40, 30));
    editor.undo();
    expect(ink()).toEqual(start);
    editor.redo();
    expect(ink()).toEqual(moved(40, 30));
  });

  it('goes back when a drag is cancelled', () => {
    editor.setCurrentTool('select');
    pointer('pointerDown', 150, 125, { target: 'shape', shapeId: id });
    pointer('pointerMove', 170, 140);
    pointer('pointerMove', 190, 155);
    editor.dispatchEvent({ type: 'keyDown', key: 'Escape' } as never);
    expect(ink()).toEqual(start);
  });

  it('follows the arrow keys, alignment and position fields', () => {
    editor.nudgeShapes([id], { x: 10, y: -5 });
    expect(ink()).toEqual(moved(10, -5));
    editor.updateShape(id, { x: 300 });
    expect(ink()).toEqual(moved(200, -5));
  });

  it('is offset when duplicated, copied and pasted', () => {
    const [copy] = editor.duplicateShapes([id], { x: 20, y: 20 });
    expect(ink(copy)).toEqual(moved(20, 20));
    editor.copy([id]);
    const [pasted] = editor.paste({ x: 500, y: 600 });
    expect(ink(pasted)).toEqual(moved(400, 500));
    expect(ink()).toEqual(start);
  });

  it('stays in place when points are given with a position', () => {
    const { props } = editor.getShape(id) as FreehandShape;
    editor.updateShape<FreehandShape>(id, { x: 400, props: { ...props, points: props.points.map(point => ({ ...point })) } });
    expect(ink()).toEqual(start);
  });
});

describe('ink in groups', () => {
  it('stays where it is when grouped, copied out of the group and ungrouped', () => {
    const other = draw(300, 300);
    const group = editor.groupShapes([id, other]);
    expect(ink()).toEqual(start);
    expect(ink(other)).toEqual(moved(200, 200));
    const [copy] = editor.duplicateShapes([id], { x: 5, y: 5 });
    expect(ink(copy)).toEqual(moved(5, 5));
    editor.nudgeShapes([group], { x: 10, y: 10 });
    expect(ink()).toEqual(moved(10, 10));
    editor.ungroupShapes([group]);
    expect(ink()).toEqual(moved(10, 10));
  });
});

describe('ink transforms', () => {
  it('turns around its middle and moves while turned', () => {
    editor.setShapePrecision(id, { rotation: Math.PI / 2 });
    expect(ink()).toEqual([175, 75, 125, 175]);
    editor.nudgeShapes([id], { x: 10, y: 0 });
    expect(ink()).toEqual([185, 75, 135, 175]);
  });

  it('scales with a corner handle, away from the opposite corner', () => {
    editor.setCurrentTool('select');
    editor.setSelectedShapeIds([id]);
    pointer('pointerDown', 200, 150, { target: 'handle', handleId: 'se' });
    pointer('pointerMove', 250, 175);
    pointer('pointerMove', 300, 200);
    pointer('pointerUp', 300, 200);
    expect(ink()).toEqual([100, 100, 300, 200]);
    editor.undo();
    pointer('pointerDown', 100, 100, { target: 'handle', handleId: 'nw' });
    pointer('pointerMove', 50, 75);
    pointer('pointerUp', 0, 50);
    expect(ink()).toEqual([0, 50, 200, 150]);
    editor.undo();
    expect(ink()).toEqual(start);
  });

  it('scales with other shapes and inside a group', () => {
    const other = draw(300, 300);
    editor.setCurrentTool('select');
    editor.setSelectedShapeIds([id, other]);
    const resize = () => {
      pointer('pointerDown', 400, 350, { target: 'handle', handleId: 'se' });
      pointer('pointerMove', 600, 500);
      pointer('pointerUp', 700, 600);
    };
    resize();
    expect(ink()).toEqual([100, 100, 300, 200]);
    expect(ink(other)).toEqual([500, 500, 700, 600]);
    editor.undo();
    editor.setSelectedShapeIds([editor.groupShapes([id, other])]);
    resize();
    expect(ink()).toEqual([100, 100, 300, 200]);
    expect(ink(other)).toEqual([500, 500, 700, 600]);
  });

  it('takes an exact size and an exact angle', () => {
    editor.setShapePrecision(id, { w: 200, h: 100 });
    expect(ink()).toEqual([50, 75, 250, 175]);
    editor.setShapePrecision(id, { rotation: Math.PI, x: editor.getShapeVisualWorldBounds(editor.getShape(id)!).minX + 10 });
    expect(ink()).toEqual([260, 175, 60, 75]);
  });
});
