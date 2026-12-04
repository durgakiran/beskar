import { readCreationStyles, type PageId, type SnapSettings } from '@durgakiran/glideline';
import type { ReadonlySignal } from '@preact/signals';
import type { GlideboardController } from './GlideboardController.js';
import { mergeBoardPreferences, pendingPreferencesKey, readStoredPreferences, syncBoardPreferences, writeStoredPreferences, type GlideboardPreferenceStorage } from './boardPreferencesSync.js';

type Camera = ReturnType<GlideboardController['editor']['camera']['getCamera']>;
export type GlideboardPreferences = {
  snapping?: Partial<SnapSettings>;
  cameras?: Record<string, Camera>;
  pageId?: string;
  creationStyles?: Record<string, unknown>;
  route?: GlideboardController['arrowRouteStyleSignal']['value'];
  arrowheadStart?: GlideboardController['arrowheadStartSignal']['value'];
  arrowheadEnd?: GlideboardController['arrowheadEndSignal']['value'];
  eraser?: GlideboardController['eraserToolSignal']['value'];
  shape?: string;
  panel?: GlideboardController['openPanelSignal']['value'];
};

type Preferences = GlideboardPreferences;

function readSnapping(value: Preferences['snapping']): Partial<SnapSettings> {
  const settings: Partial<SnapSettings> = {};
  for (const key of ['showGrid', 'snapToGrid', 'snapToObjects', 'snapToGaps'] as const) {
    const entry = value?.[key];
    if (typeof entry === 'boolean') settings[key] = entry;
  }
  if (typeof value?.gridSize === 'number' && Number.isFinite(value.gridSize) && value.gridSize >= 2) {
    settings.gridSize = value.gridSize;
  }
  if (typeof value?.tolerancePx === 'number' && Number.isFinite(value.tolerancePx) && value.tolerancePx >= 0) {
    settings.tolerancePx = value.tolerancePx;
  }
  return settings;
}

function readCamera(value: Camera | undefined): Camera | undefined {
  if (value && Number.isFinite(value.x) && Number.isFinite(value.y) && Number.isFinite(value.z) && value.z > 0) {
    return { x: value.x, y: value.y, z: value.z };
  }
}

function onChange<T>(source: ReadonlySignal<T>, callback: (value: T, previous: T) => void) {
  let previous = source.peek();
  return source.subscribe(value => {
    if (Object.is(value, previous)) return;
    const before = previous;
    previous = value;
    callback(value, before);
  });
}

function changedFields<T extends object>(value: T, previous: T): Partial<T> {
  const patch: Partial<T> = {};
  for (const key of Object.keys(value) as Array<keyof T>) {
    if (!Object.is(value[key], previous[key])) patch[key] = value[key];
  }
  return patch;
}

export function bindBoardPreferences(
  controller: GlideboardController,
  identity: string,
  storage?: GlideboardPreferenceStorage,
): () => void {
  const key = `glideboard:preferences:v1:${identity}`;
  const { editor } = controller;
  const saved = readStoredPreferences(key);
  const cameras = new Map<PageId, Camera>();
  let cameraPage = editor.getActivePageId();
  const defaults = {
    snapping: editor.snapping.settings.peek(),
    styles: editor.activeStyles.peek(),
    pageId: cameraPage,
    camera: editor.camera.getCamera(),
    route: controller.arrowRouteStyleSignal.peek(),
    arrowheadStart: controller.arrowheadStartSignal.peek(),
    arrowheadEnd: controller.arrowheadEndSignal.peek(),
    eraser: controller.eraserToolSignal.peek(),
    shape: controller.shapeToolSignal.peek(),
    panel: controller.openPanelSignal.peek(),
  };
  let applying = false;
  const restore = (preferences: Preferences) => {
    applying = true;
    try {
      for (const id of editor.getPageIds()) {
        const camera = readCamera(preferences.cameras?.[id]);
        if (camera) cameras.set(id, camera);
        else cameras.delete(id);
      }
      editor.snapping.updateSettings({ ...defaults.snapping, ...readSnapping(preferences.snapping) });
      editor.activeStyles.value = { ...defaults.styles, ...readCreationStyles(preferences.creationStyles) };
      const { route, arrowheadStart, arrowheadEnd, eraser, shape, panel } = preferences;
      controller.setArrowRouteStyle(route === 'curve' || route === 'ortho' || route === 'smart' ? route : defaults.route);
      controller.setArrowheadStart(arrowheadStart === 'none' || arrowheadStart === 'arrow' ? arrowheadStart : defaults.arrowheadStart);
      controller.setArrowheadEnd(arrowheadEnd === 'none' || arrowheadEnd === 'arrow' ? arrowheadEnd : defaults.arrowheadEnd);
      controller.eraserToolSignal.value = eraser === 'eraser' || eraser === 'whole-stroke-eraser'
        || eraser === 'partial-eraser' || eraser === 'area-eraser' ? eraser : defaults.eraser;
      controller.shapeToolSignal.value = typeof shape === 'string' ? shape : defaults.shape;
      controller.openPanelSignal.value = panel === 'layers' || panel === 'assets' || panel === null ? panel : defaults.panel;

      if (!editor.interactions.active && !editor.editingShapeId.peek() && controller.activePointerIdRef.current === null) {
        const pageId = preferences.pageId ?? defaults.pageId;
        if (typeof pageId === 'string' && editor.getPage(pageId as PageId)) editor.setActivePage(pageId as PageId);
        cameraPage = editor.getActivePageId();
        editor.camera.setCamera(cameras.get(cameraPage) ?? defaults.camera);
      }
    } finally {
      applying = false;
    }
  };
  restore(storage ? mergeBoardPreferences(saved, readStoredPreferences(pendingPreferencesKey(key))) : saved);

  let sync: ReturnType<typeof syncBoardPreferences> | undefined;
  let pending: Preferences = {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active = true;
  let restoringCamera = false;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    if (Object.keys(pending).length === 0) return;
    if (sync) {
      sync.queue(pending);
    } else if (!writeStoredPreferences(key, mergeBoardPreferences(readStoredPreferences(key), pending))) {
      return;
    }
    pending = {};
  };
  const schedule = () => {
    timer ??= setTimeout(flush, 250);
  };
  const track = <K extends keyof Preferences>(source: ReadonlySignal<Preferences[K]>, field: K) =>
    onChange(source, value => {
      if (applying) return;
      pending[field] = value;
      schedule();
    });

  const disposers = [
    onChange(editor.snapping.settings, (value, previous) => {
      if (applying) return;
      pending.snapping = { ...pending.snapping, ...changedFields(value, previous) };
      schedule();
    }),
    onChange(editor.activeStyles, (value, previous) => {
      if (applying) return;
      const patch = readCreationStyles(changedFields(value, previous));
      if (Object.keys(patch).length === 0) return;
      pending.creationStyles = { ...pending.creationStyles, ...patch };
      schedule();
    }),
    onChange(editor.camera.signal, value => {
      if (applying || restoringCamera || cameraPage !== editor.getActivePageId()) return;
      const camera = readCamera(value);
      if (!camera) return;
      cameras.set(cameraPage, camera);
      pending.cameras = { ...pending.cameras, [cameraPage]: camera };
      schedule();
    }),
    onChange(editor.activePageId, pageId => {
      if (applying) return;
      pending.pageId = pageId;
      schedule();
      // The editor sets its in-memory camera immediately after changing pages.
      // Restore the browser's camera after that transition has finished.
      queueMicrotask(() => {
        if (!active || editor.getActivePageId() !== pageId) return;
        const camera = cameras.get(pageId);
        restoringCamera = true;
        cameraPage = pageId;
        if (camera) editor.camera.setCamera(camera);
        restoringCamera = false;
      });
    }),
    track(controller.arrowRouteStyleSignal, 'route'),
    track(controller.arrowheadStartSignal, 'arrowheadStart'),
    track(controller.arrowheadEndSignal, 'arrowheadEnd'),
    track(controller.eraserToolSignal, 'eraser'),
    track(controller.shapeToolSignal, 'shape'),
    track(controller.openPanelSignal, 'panel'),
  ];

  if (storage) {
    sync = syncBoardPreferences(storage, key, saved, remote => {
      flush();
      const preferences = mergeBoardPreferences(remote, sync?.pending() ?? {});
      writeStoredPreferences(key, preferences);
      restore(preferences);
    });
  }
  const pageHide = () => {
    flush();
    sync?.flush();
  };
  window.addEventListener('pagehide', pageHide);
  return () => {
    active = false;
    for (const dispose of disposers) dispose();
    window.removeEventListener('pagehide', pageHide);
    flush();
    sync?.dispose();
  };
}
