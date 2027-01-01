import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TouchNavigation } from './touch-navigation';

let frame: (() => void) | null = null;
const nextFrame = () => { const run = frame; frame = null; run?.(); };
beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => { frame = run; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => { frame = null; });
});
afterEach(() => { frame = null; vi.unstubAllGlobals(); });

function setup() {
  let now = 1000;
  let camera = { x: 0, y: 0, z: 1 };
  const navigation = new TouchNavigation({
    getCamera: () => camera,
    setCamera: patch => { camera = { ...camera, ...patch }; },
  }, () => null, () => now);
  const touch = (pointerId: number, clientX: number, clientY: number) => ({
    pointerId, clientX, clientY, pointerType: 'touch', isPrimary: pointerId === 1,
  });
  return { navigation, touch, camera: () => camera, wait: (ms: number) => { now += ms; } };
}

it('keeps the point between the fingers in place while they zoom', () => {
  const { navigation, touch, camera } = setup();
  expect(navigation.down(touch(1, 100, 200))).toBe(false);
  expect(navigation.down(touch(2, 200, 200))).toBe(true);
  navigation.move(touch(1, 90, 200));
  navigation.move(touch(2, 210, 200));
  nextFrame();
  const before = camera();
  const middle = { x: 150 / before.z + before.x, y: 200 / before.z + before.y };
  navigation.move(touch(1, 30, 200));
  navigation.move(touch(2, 270, 200));
  nextFrame();
  expect(camera().z).toBeGreaterThan(1.9);
  expect(150 / camera().z + camera().x).toBeCloseTo(middle.x);
  expect(200 / camera().z + camera().y).toBeCloseTo(middle.y);
});

it('moves without zooming when the fingers keep roughly the same distance', () => {
  const { navigation, touch, camera } = setup();
  navigation.down(touch(1, 100, 200));
  navigation.down(touch(2, 200, 200));
  navigation.move(touch(1, 165, 260));
  navigation.move(touch(2, 260, 260));
  nextFrame();
  expect(camera().z).toBe(1);
  expect(camera().y).toBe(-60);
});

it('stays within the zoom limits', () => {
  const { navigation, touch, camera } = setup();
  navigation.down(touch(1, 100, 200));
  navigation.down(touch(2, 120, 200));
  navigation.move(touch(2, 140, 200));
  nextFrame();
  navigation.move(touch(2, 9000, 200));
  nextFrame();
  expect(camera().z).toBe(8);
  navigation.move(touch(2, 101, 200));
  nextFrame();
  expect(camera().z).toBe(0.1);
});

it('keeps the finger that stays down from the tools, and lets it start the next gesture', () => {
  const { navigation, touch, camera } = setup();
  navigation.down(touch(1, 100, 200));
  navigation.down(touch(2, 200, 200));
  expect(navigation.up(touch(2, 200, 200))).toBe(true);
  expect(navigation.move(touch(1, 150, 250))).toBe(true);
  expect(camera()).toEqual({ x: 0, y: 0, z: 1 });
  expect(navigation.down(touch(3, 250, 250))).toBe(true);
  expect(navigation.active).toBe(true);
  navigation.up(touch(3, 250, 250));
  navigation.up(touch(1, 150, 250));
  expect(navigation.down(touch(1, 100, 200))).toBe(false);
});

it('ignores a second touch once a finger is well into its work', () => {
  const { navigation, touch, wait } = setup();
  navigation.down(touch(1, 100, 200));
  navigation.move(touch(1, 180, 200));
  wait(500);
  expect(navigation.down(touch(2, 300, 300), { keepWork: true })).toBe(true);
  expect(navigation.active).toBe(false);
  expect(navigation.move(touch(1, 200, 200))).toBe(false);
});

it('never moves the board with a hand that rests while the pen writes', () => {
  const { navigation, touch, camera, wait } = setup();
  navigation.pen(true);
  navigation.down(touch(1, 100, 200));
  navigation.down(touch(2, 200, 200));
  navigation.move(touch(2, 300, 200));
  navigation.pen(false);
  navigation.up(touch(1, 100, 200));
  navigation.up(touch(2, 300, 200));
  expect(navigation.down(touch(1, 100, 200), { penMode: true })).toBe(true);
  navigation.up(touch(1, 100, 200));
  expect(camera()).toEqual({ x: 0, y: 0, z: 1 });
  wait(400);
  navigation.down(touch(1, 100, 200), { penMode: true });
  navigation.down(touch(2, 200, 200), { penMode: true });
  expect(navigation.active).toBe(true);
});

it('forgets a finger whose end never arrived', () => {
  const { navigation, touch } = setup();
  navigation.down(touch(1, 100, 200));
  expect(navigation.down(touch(1, 100, 200))).toBe(false);
  expect(navigation.active).toBe(false);
});
