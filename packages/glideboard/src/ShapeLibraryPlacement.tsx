import React from 'react';
import { FiX } from 'react-icons/fi';
import type { Vec2 } from '@durgakiran/glideline';
import type { GlideboardController } from './GlideboardController.js';
import type { GlideboardShapeLibraryEntry } from './types.js';
import { wbTheme } from './theme.js';

const shapeDragType = 'application/x-glideboard-library-shape';

type Placement = {
  readonly entry: GlideboardShapeLibraryEntry;
  readonly abort: AbortController;
  status: 'armed' | 'loading' | 'error';
  error?: string;
  point?: Vec2;
};

export function useShapeLibraryPlacement(controller: GlideboardController, available: boolean) {
  const request = React.useRef<Placement | null>(null);
  const draggedEntry = React.useRef<GlideboardShapeLibraryEntry | null>(null);
  const origin = React.useRef<HTMLElement | null>(null);
  const ghost = React.useRef<HTMLDivElement>(null);
  const touchId = React.useRef<number | null>(null);
  const [placement, setPlacement] = React.useState<Placement | null>(null);

  const cancel = React.useCallback(() => {
    draggedEntry.current = null;
    request.current?.abort.abort();
    request.current = null;
    setPlacement(null);
  }, []);

  const close = React.useCallback(() => {
    cancel();
    origin.current?.focus({ preventScroll: true });
  }, [cancel]);

  React.useEffect(() => {
    if (!available) {
      cancel();
      return;
    }
    const { editor } = controller;
    const unsubscribePage = editor.activePageId.subscribe(cancel);
    const unsubscribeReadOnly = controller.readOnlySignal.subscribe(readOnly => { if (readOnly) cancel(); });
    const unsubscribeTool = editor.currentToolId.subscribe(() => {
      if (request.current?.status === 'armed') cancel();
    });
    return () => {
      unsubscribePage();
      unsubscribeReadOnly();
      unsubscribeTool();
      request.current?.abort.abort();
      request.current = null;
    };
  }, [available, cancel, controller]);

  function prepare(entry: GlideboardShapeLibraryEntry, trigger: HTMLElement | null) {
    if (!available || controller.readOnlySignal.peek()) return null;
    cancel();
    const next: Placement = { entry, abort: new AbortController(), status: 'armed' };
    request.current = next;
    origin.current = trigger;
    return next;
  }

  function arm(entry: GlideboardShapeLibraryEntry, trigger: HTMLElement | null) {
    const next = prepare(entry, trigger);
    if (!next) return;
    setPlacement(next);
    controller.getCanvasElement()?.focus({ preventScroll: true });
  }

  function beginDrag(entry: GlideboardShapeLibraryEntry, event: React.DragEvent<HTMLButtonElement>) {
    if (!available || controller.readOnlySignal.peek()) {
      event.preventDefault();
      return;
    }
    cancel();
    draggedEntry.current = entry;
    event.dataTransfer.setData(shapeDragType, entry.id);
    event.dataTransfer.effectAllowed = 'copy';
  }

  function endDrag() {
    draggedEntry.current = null;
  }

  function isShapeDrag(event: React.DragEvent) {
    return event.dataTransfer.types.includes(shapeDragType);
  }

  function dragOver(event: React.DragEvent) {
    if (!draggedEntry.current || !available || controller.readOnlySignal.peek() || !canvasPoint(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }

  function drop(event: React.DragEvent, trigger: HTMLElement | null) {
    const entry = draggedEntry.current;
    const point = canvasPoint(event);
    if (!entry || !point || event.dataTransfer.getData(shapeDragType) !== entry.id) return false;
    if (!prepare(entry, trigger)) return false;
    event.preventDefault();
    controller.getCanvasElement()?.focus({ preventScroll: true });
    place(point);
    return true;
  }

  function place(point?: Vec2) {
    const current = request.current;
    if (!current || current.status === 'loading') return;
    const next: Placement = { ...current, status: 'loading', point, error: undefined };
    request.current = next;
    setPlacement(next);
    void controller.placeLibraryShape(next.entry, { point, signal: next.abort.signal }).then(() => {
      if (request.current === next) cancel();
    }).catch((error: unknown) => {
      if (request.current !== next) return;
      if (next.abort.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
        cancel();
        return;
      }
      const failed: Placement = { ...next, status: 'error', error: error instanceof Error ? error.message : 'Try again.' };
      request.current = failed;
      setPlacement(failed);
    });
  }

  function canvasPoint(event: React.MouseEvent) {
    const canvas = controller.getCanvasElement();
    if (!canvas || !(event.target instanceof Node) || !canvas.contains(event.target)) return undefined;
    const bounds = canvas.getBoundingClientRect();
    return controller.editor.screenToPage({ x: event.clientX - bounds.left, y: event.clientY - bounds.top });
  }

  function pointerDown(event: React.PointerEvent) {
    if (request.current?.status !== 'armed' || event.button !== 0 || !event.isPrimary) return;
    const point = canvasPoint(event);
    if (!point) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.pointerType === 'touch') {
      // The finger may be half of a pinch, so the shape waits until it lifts.
      controller.touchNavigation.down(event);
      touchId.current = event.pointerId;
      return;
    }
    place(point);
  }

  function pointerUp(event: React.PointerEvent) {
    if (event.pointerId !== touchId.current) return;
    touchId.current = null;
    const point = canvasPoint(event);
    if (event.type === 'pointerup' && point && request.current?.status === 'armed'
      && !controller.touchNavigation.owns(event.pointerId)) place(point);
  }

  function followPointer(event: React.PointerEvent<HTMLDivElement>) {
    const preview = ghost.current;
    const canvas = controller.getCanvasElement();
    if (!preview || !canvas || !(event.target instanceof Node) || !canvas.contains(event.target)) {
      if (preview) preview.style.visibility = 'hidden';
      return;
    }
    const bounds = event.currentTarget.getBoundingClientRect();
    preview.style.left = `${event.clientX - bounds.left}px`;
    preview.style.top = `${event.clientY - bounds.top}px`;
    preview.style.visibility = 'visible';
  }

  function keyDown(event: React.KeyboardEvent) {
    const current = request.current;
    if (event.key === 'Escape' && (current || draggedEntry.current)) {
      event.preventDefault();
      event.stopPropagation();
      if (current) close();
      else endDrag();
    } else if (event.key === 'Enter' && event.target === controller.getCanvasElement() && current?.status === 'armed') {
      event.preventDefault();
      event.stopPropagation();
      place();
    }
  }

  const active = available ? placement : null;
  const overlay = active ? (
    <>
      {active.status === 'armed' && (
        <div ref={ghost} aria-hidden="true" style={{
          position: 'absolute', visibility: 'hidden', zIndex: 88, pointerEvents: 'none',
          transform: 'translate(-50%, -50%)', border: `1px dashed ${wbTheme.accent}`, borderRadius: 6,
          padding: 4, background: wbTheme.surface, opacity: .8,
        }}>
          <img src={active.entry.preview} alt="" width="84" height="52" style={{ display: 'block', objectFit: 'contain' }} />
        </div>
      )}
      <span role="status" data-glideboard-role="shape-library-placement" data-placement-status={active.status}
        style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap' }}>
        {active.status === 'armed' && `Place ${active.entry.name}. Click the board or press Enter to place at the center. Press Escape to cancel.`}
        {active.status === 'loading' && `Loading ${active.entry.name}…`}
      </span>
      {active.status === 'error' && <section data-glideboard-ignore-shortcuts style={{
          position: 'absolute', zIndex: 104, right: 'var(--glideboard-shape-library-inset, 12px)',
          bottom: 'calc(var(--glideboard-shape-library-bottom, 60px) + 48px)',
          boxSizing: 'border-box', width: 'max-content', maxWidth: 'min(320px, calc(100% - 24px))',
          display: 'flex', alignItems: 'center', gap: 8, padding: 8, background: wbTheme.surface, color: wbTheme.text,
          border: `1px solid ${wbTheme.border}`, borderRadius: 8, boxShadow: wbTheme.shadow, pointerEvents: 'none',
        }}>
        <span role="alert">Couldn't place {active.entry.name}. {active.error}</span>
        <button type="button" style={{ pointerEvents: 'auto' }} onClick={() => place(active.point)}>Retry</button>
        <button type="button" className="glideboard-toolbar-button" aria-label="Cancel shape placement"
          style={{ pointerEvents: 'auto' }} onClick={close}><FiX size={16} /></button>
      </section>}
    </>
  ) : null;

  return {
    arm, cancel, beginDrag, endDrag, isShapeDrag, dragOver, drop, pointerDown, pointerUp, keyDown,
    followPointer: active?.status === 'armed' ? followPointer : undefined, overlay,
  };
}
