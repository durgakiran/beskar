import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { getOrthoRouteMenu, type ArrowShape, type OrthoRoutePoint, type ShapeId } from '@durgakiran/glideline';
import { useGlideboardController } from './GlideboardContext.js';
import { findShortcut, shortcutText, type GlideboardShortcutId } from './shortcuts.js';
import { wbTheme } from './theme.js';
import type { GlideboardMenuClipboard } from './types.js';

const EDGE = 8;

interface ContextMenuProps {
  position: { x: number; y: number } | null;
  onClose: () => void;
  clipboard?: GlideboardMenuClipboard;
}

export function ContextMenu({ position, onClose, clipboard }: ContextMenuProps) {
  const controller = useGlideboardController();
  const editor = controller.editor;
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!position) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        onClose();
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [onClose, position]);

  // Keep the whole menu on screen. A phone is often shorter than the menu, which then scrolls.
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu || !position) return;
    const { width, height } = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(EDGE, Math.min(position.x, window.innerWidth - width - EDGE))}px`;
    menu.style.top = `${Math.max(EDGE, Math.min(position.y, window.innerHeight - height - EDGE))}px`;
  }, [position]);

  if (!position) return null;

  const selectedIds = editor.getSelectedShapeIds();
  const hasSelection = selectedIds.length > 0;
  const selectedShapes = selectedIds.map(id => editor.getShape(id)).filter(Boolean);
  const canGroup = editor.canGroupShapes(selectedIds);
  const allGroups = selectedShapes.length > 0 && selectedShapes.every(shape => shape!.type === 'group');
  const allFrames = selectedShapes.length > 0 && selectedShapes.every(shape => shape!.type === 'frame');
  const allLocked = selectedShapes.length > 0 && selectedShapes.every(shape => shape!.isLocked);
  const allHidden = selectedShapes.length > 0 && selectedShapes.every(shape => shape!.isHidden);
  const locked = selectedIds.some(id => editor.isShapeEffectivelyLocked(id));
  const selectedSet = new Set(selectedIds);
  const transformRootCount = selectedIds.filter(id => !editor.getAncestors(id)
    .some(shape => selectedSet.has(shape.id as ShapeId))).length;
  const arrow = selectedShapes.length === 1 && selectedShapes[0]?.type === 'arrow'
    ? selectedShapes[0] as ArrowShape : null;
  const canvasBounds = controller.getCanvasElement()?.getBoundingClientRect();
  const routeMenu = arrow && canvasBounds ? getOrthoRouteMenu(editor, arrow, editor.screenToPage({
    x: position.x - canvasBounds.left, y: position.y - canvasBounds.top,
  })) : null;
  const editRoute = (label: string, manualRoute: OrthoRoutePoint[] | null) => {
    const current = arrow && editor.getShape<ArrowShape>(arrow.id as ShapeId);
    if (current?.props.routeStyle === 'ortho' && !editor.isShapeEffectivelyLocked(current.id as ShapeId)) {
      editor.batch(label, () => {
        editor.updateShape<ArrowShape>(current.id as ShapeId, {
          props: { ...current.props, manualRoute, ...(manualRoute === null ? { bend: 0 } : {}) },
        });
      });
    }
    onClose();
  };

  const handlePaste = () => {
    const canvas = controller.getCanvasElement();
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const pagePoint = editor.screenToPage({
      x: position.x - rect.left,
      y: position.y - rect.top,
    });
    if (clipboard) clipboard.paste(pagePoint);
    else editor.paste(pagePoint);
    onClose();
  };

  return (
    <div
      ref={menuRef}
      data-glideboard-role="context-menu"
      style={{
        position: 'fixed',
        left: position.x,
        top: position.y,
        background: wbTheme.surface,
        border: `1px solid ${wbTheme.border}`,
        borderRadius: 8,
        boxShadow: wbTheme.shadowStrong,
        padding: '8px 0',
        zIndex: 9999,
        minWidth: 180,
        boxSizing: 'border-box',
        maxHeight: `calc(100dvh - ${2 * EDGE}px)`,
        overflowY: 'auto',
        overscrollBehavior: 'contain',
        color: wbTheme.text,
        fontFamily: 'inherit',
        fontSize: 13,
        userSelect: 'none',
      }}
      onContextMenu={event => event.preventDefault()}
    >
      {routeMenu && (routeMenu.add || routeMenu.remove !== undefined || routeMenu.canReset) && (
        <>
          {routeMenu.add && <MenuItem label="Add waypoint" disabled={false}
            onClick={() => editRoute('Add Connector Waypoint', routeMenu.add!)} />}
          {routeMenu.remove !== undefined && <MenuItem label="Remove waypoint" disabled={false}
            onClick={() => editRoute('Remove Connector Waypoint', routeMenu.remove ?? null)} />}
          {routeMenu.canReset && <MenuItem label="Reset route" disabled={false}
            onClick={() => editRoute('Reset Connector Route', null)} />}
          <div style={{ height: 1, background: wbTheme.border, margin: '6px 0' }} />
        </>
      )}
      <MenuItem label="Copy" shortcut="copy" disabled={!hasSelection} onClick={() => {
        if (clipboard) clipboard.copy(selectedIds as ShapeId[]);
        else editor.copy(selectedIds);
        onClose();
      }} />
      <MenuItem label="Paste" shortcut="paste" disabled={false} onClick={handlePaste} />
      <MenuItem label="Duplicate" shortcut="duplicate" disabled={!hasSelection} onClick={() => { editor.duplicateShapes(selectedIds, { x: 20, y: 20 }); onClose(); }} />
      <div style={{ height: 1, background: wbTheme.border, margin: '6px 0' }} />
      {canGroup && <MenuItem label="Group" shortcut="group" disabled={false} onClick={() => { editor.groupShapes(selectedIds); onClose(); }} />}
      {allGroups && !locked && <MenuItem label="Ungroup" shortcut="ungroup" disabled={false} onClick={() => { editor.ungroupShapes(selectedIds); onClose(); }} />}
      {allFrames && !locked && <MenuItem label="Remove Frame, Keep Content" disabled={false} onClick={() => { editor.removeFramesKeepContent(selectedIds); onClose(); }} />}
      <MenuItem label={allLocked ? 'Unlock' : 'Lock'} shortcut="lock" disabled={!hasSelection} onClick={() => { editor.setLocked(selectedIds, !allLocked); onClose(); }} />
      <MenuItem label={allHidden ? 'Show' : 'Hide'} shortcut="hide" disabled={!hasSelection} onClick={() => { editor.setHidden(selectedIds, !allHidden); onClose(); }} />
      <div style={{ height: 1, background: wbTheme.border, margin: '6px 0' }} />
      <MenuItem label="Bring to front" shortcut="front" disabled={!hasSelection} onClick={() => { editor.reorderShapes(selectedIds, 'front'); onClose(); }} />
      <MenuItem label="Bring forward" shortcut="forward" disabled={!hasSelection} onClick={() => { editor.reorderShapes(selectedIds, 'forward'); onClose(); }} />
      <MenuItem label="Send backward" shortcut="backward" disabled={!hasSelection} onClick={() => { editor.reorderShapes(selectedIds, 'backward'); onClose(); }} />
      <MenuItem label="Send to back" shortcut="back" disabled={!hasSelection} onClick={() => { editor.reorderShapes(selectedIds, 'back'); onClose(); }} />
      {!locked && hasSelection && <div style={{ height: 1, background: wbTheme.border, margin: '6px 0' }} />}
      {!locked && transformRootCount >= 2 && <MenuItem label="Align left" disabled={false} onClick={() => { editor.alignShapes(selectedIds, 'left'); onClose(); }} />}
      {!locked && transformRootCount >= 2 && <MenuItem label="Align top" disabled={false} onClick={() => { editor.alignShapes(selectedIds, 'top'); onClose(); }} />}
      {!locked && transformRootCount >= 3 && <MenuItem label="Distribute horizontally" disabled={false} onClick={() => { editor.distributeShapes(selectedIds, 'horizontal'); onClose(); }} />}
      {!locked && transformRootCount >= 3 && <MenuItem label="Distribute vertically" disabled={false} onClick={() => { editor.distributeShapes(selectedIds, 'vertical'); onClose(); }} />}
      {!locked && hasSelection && <MenuItem label="Flip horizontally" disabled={false} onClick={() => { editor.flipShapes(selectedIds, 'horizontal'); onClose(); }} />}
      {!locked && hasSelection && <MenuItem label="Flip vertically" disabled={false} onClick={() => { editor.flipShapes(selectedIds, 'vertical'); onClose(); }} />}
      <div style={{ height: 1, background: wbTheme.border, margin: '6px 0' }} />
      <MenuItem
        label="Delete"
        shortcut="delete"
        disabled={!hasSelection}
        color={wbTheme.dangerText}
        onClick={() => {
          editor.batch('Delete Shapes', () => editor.deleteShapes(selectedIds));
          onClose();
        }}
      />
    </div>
  );
}

function MenuItem({
  label,
  shortcut,
  disabled,
  onClick,
  color,
}: {
  label: string;
  shortcut?: GlideboardShortcutId;
  disabled: boolean;
  onClick: () => void;
  color?: string;
}) {
  const touch = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  return (
    <div
      onClick={disabled ? undefined : onClick}
      style={{
        padding: touch ? '12px 16px' : '6px 16px',
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.4 : 1,
        color: color || 'inherit',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        background: 'transparent',
      }}
      onPointerEnter={event => {
        if (!disabled) event.currentTarget.style.background = wbTheme.surfaceInset;
      }}
      onPointerLeave={event => {
        if (!disabled) event.currentTarget.style.background = 'transparent';
      }}
    >
      <span>{label}</span>
      {!touch && shortcut && <span style={{ opacity: 0.5, fontSize: 11, marginLeft: 24 }}>{shortcutText(findShortcut(shortcut))}</span>}
    </div>
  );
}
