import type { Vec2 } from '@durgakiran/glideline';

interface Camera { x: number; y: number; z: number }

interface CameraOwner {
  getCamera(): Camera;
  setCamera(patch: Partial<Camera>): void;
}

type Touch = Pick<PointerEvent, 'pointerId' | 'pointerType' | 'clientX' | 'clientY' | 'isPrimary'>;

interface Finger {
  point: Vec2;
  readonly start: Vec2;
  readonly startedAt: number;
  /** The farthest the finger has been from where it landed. */
  travel: number;
  /** A free finger works the tools. The others never reach them. */
  role: 'free' | 'navigates' | 'ignored';
}

interface Gesture {
  readonly ids: readonly [number, number];
  readonly camera: Camera;
  readonly middle: Vec2;
  readonly distance: number;
  /** The distance that stands for the starting zoom. Null while the fingers only move. */
  zoomFrom: number | null;
  moving: boolean;
}

export const MIN_TOUCH_ZOOM = 0.1;
export const MAX_TOUCH_ZOOM = 8;

/** How far fingers drift before they count as moving, in screen pixels. */
const MOVE_SLOP = 4;
const PEN_MOVE_SLOP = 10;
const ZOOM_SLOP = 12;
/** A touch this soon after the pen is the writing hand. */
const PALM_MS = 300;
/** A finger that has worked for this long and this far is not the first half of a pinch. */
const WORK_MS = 400;
const WORK_DISTANCE = 24;

const apart = (a: Vec2, b: Vec2) => Math.hypot(b.x - a.x, b.y - a.y);

/**
 * Two fingers move and zoom the board, whatever the tool.
 * Each method returns whether the touch is taken, so that the caller keeps it from the tools.
 */
export class TouchNavigation {
  private readonly fingers = new Map<number, Finger>();
  private gesture: Gesture | null = null;
  private frame: number | null = null;
  private penDown = false;
  private penAt = -Infinity;

  constructor(
    private readonly camera: CameraOwner,
    private readonly getElement: () => Element | null,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** Keeps the writing hand from moving the board. */
  pen(down: boolean): void {
    this.penDown = down;
    this.penAt = this.now();
    if (!down) return;
    this.stop();
    for (const finger of this.fingers.values()) finger.role = 'ignored';
  }

  /**
   * With `keepWork`, a second touch does not take over from a finger that is well into its stroke or drag.
   * With `penMode`, a touch right after the pen is taken for the writing hand.
   */
  down(event: Touch, { keepWork = false, penMode = false }: { keepWork?: boolean; penMode?: boolean } = {}): boolean {
    if (event.pointerType !== 'touch') return false;
    // The browser says that no other finger is down, so any left here never reported its end.
    if (event.isPrimary) this.reset();
    const point = this.locate(event);
    const at = this.now();
    const others = [...this.fingers];
    const ignored = this.penDown || (penMode && at - this.penAt < PALM_MS) || this.gesture !== null
      || (keepWork && others.some(([, { role, startedAt, travel }]) =>
        role === 'free' && at - startedAt > WORK_MS && travel > WORK_DISTANCE));
    // A finger left over from the last gesture can start the next one.
    const partner = ignored ? undefined : others.find(([, { role }]) => role !== 'ignored');
    this.fingers.set(event.pointerId, {
      point, start: point, startedAt: at, travel: 0,
      role: ignored ? 'ignored' : partner ? 'navigates' : 'free',
    });
    if (!partner) return ignored;
    partner[1].role = 'navigates';
    this.begin(partner[0], event.pointerId);
    return true;
  }

  move(event: Touch): boolean {
    const finger = this.fingers.get(event.pointerId);
    if (!finger) return false;
    finger.point = this.locate(event);
    finger.travel = Math.max(finger.travel, apart(finger.start, finger.point));
    if (this.gesture?.ids.includes(event.pointerId)) {
      // The browser reports one finger at a time. Wait for both, or a fast swipe looks like a pinch.
      this.frame ??= requestAnimationFrame(() => this.flush());
    }
    return finger.role !== 'free';
  }

  up(event: Pick<Touch, 'pointerId'>): boolean {
    this.flush();
    const finger = this.fingers.get(event.pointerId);
    this.fingers.delete(event.pointerId);
    // The finger that stays down keeps its role, so it cannot start to draw.
    if (this.gesture?.ids.includes(event.pointerId)) this.stop();
    return finger !== undefined && finger.role !== 'free';
  }

  /** Whether the touch belongs to a two-finger gesture or a resting hand. */
  owns(pointerId: number): boolean {
    return (this.fingers.get(pointerId)?.role ?? 'free') !== 'free';
  }

  /** Keeps the rest of a touch from the tools, for example after a long press. */
  ignore(pointerId: number): void {
    const finger = this.fingers.get(pointerId);
    if (finger) finger.role = 'ignored';
  }

  get active(): boolean {
    return this.gesture !== null;
  }

  reset(): void {
    this.fingers.clear();
    this.stop();
  }

  private stop(): void {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
    this.gesture = null;
  }

  private flush(): void {
    if (this.frame === null) return;
    cancelAnimationFrame(this.frame);
    this.frame = null;
    if (this.gesture) this.apply(this.gesture);
  }

  private locate(event: Touch): Vec2 {
    const bounds = this.getElement()?.getBoundingClientRect();
    return { x: event.clientX - (bounds?.left ?? 0), y: event.clientY - (bounds?.top ?? 0) };
  }

  private begin(first: number, second: number): void {
    const a = this.fingers.get(first)!.point;
    const b = this.fingers.get(second)!.point;
    this.gesture = {
      ids: [first, second],
      camera: { ...this.camera.getCamera() },
      middle: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      distance: apart(a, b),
      zoomFrom: null,
      moving: false,
    };
  }

  private apply(gesture: Gesture): void {
    const a = this.fingers.get(gesture.ids[0])!.point;
    const b = this.fingers.get(gesture.ids[1])!.point;
    const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const distance = Math.max(1, apart(a, b));
    const slop = this.penAt === -Infinity ? MOVE_SLOP : PEN_MOVE_SLOP;
    // Two fingers never keep an exact distance. Zoom only once they clearly spread or close.
    if (gesture.zoomFrom === null && Math.abs(distance - gesture.distance) > ZOOM_SLOP) gesture.zoomFrom = distance;
    gesture.moving ||= gesture.zoomFrom !== null || apart(gesture.middle, middle) > slop;
    if (!gesture.moving) return;

    const { camera } = gesture;
    const scale = gesture.zoomFrom === null ? 1 : distance / gesture.zoomFrom;
    const z = scale === 1 ? camera.z : Math.max(MIN_TOUCH_ZOOM, Math.min(MAX_TOUCH_ZOOM, camera.z * scale));
    // The point of the board between the fingers stays between them.
    this.camera.setCamera({
      x: camera.x + gesture.middle.x / camera.z - middle.x / z,
      y: camera.y + gesture.middle.y / camera.z - middle.y / z,
      z,
    });
  }
}
