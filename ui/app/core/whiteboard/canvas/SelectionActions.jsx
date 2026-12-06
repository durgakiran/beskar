import React, { useCallback, useLayoutEffect, useRef } from 'react'
import { DropdownMenu } from '@radix-ui/themes'
import {
  LuArrowDown, LuArrowUp, LuBringToFront, LuCopy, LuCopyPlus,
  LuFlipHorizontal, LuFlipVertical, LuGroup, LuLayers, LuSendToBack,
  LuLink2, LuLock, LuLockOpen, LuTrash2, LuUngroup, LuZap,
} from 'react-icons/lu'
import './selection-actions.css'
import { attachImageInk } from './image-annotations.js'
import { useSignal } from './useSignal.js'

const canvasSelector = '[data-glideboard-role="canvas"]'

function Action({ icon: Icon, children, ...props }) {
  return <DropdownMenu.Item {...props}>
    <Icon size={16} aria-hidden="true" />
    {children}
  </DropdownMenu.Item>
}

function ActionMenu({ icon: Icon, label, disabled, children }) {
  return <DropdownMenu.Root modal={false}>
    <DropdownMenu.Trigger>
      <button type="button" aria-label={label} title={label} disabled={disabled}>
        <Icon size={16} aria-hidden="true" />
      </button>
    </DropdownMenu.Trigger>
    <DropdownMenu.Content size="2" sideOffset={8} data-glideboard-ignore-shortcuts="" data-board-history="">
      {children}
    </DropdownMenu.Content>
  </DropdownMenu.Root>
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(value, max))
}

export function SelectionActions({ editor, onCopy }) {
  const selection = useSignal(editor.getSelectionSignal())
  const editing = useSignal(editor.textEditing.session)
  const camera = useSignal(editor.camera.signal)
  const revision = useSignal(editor.interactions.getVersionSignal())
  const bar = useRef(null)
  const shapes = selection.map(id => editor.getShape(id)).filter(Boolean)
  const visible = shapes.length > 0 && !editing

  const place = useCallback(() => {
    const toolbar = bar.current
    const surface = toolbar?.parentElement
    const canvas = surface?.querySelector(canvasSelector)
    if (!canvas) return

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const id of editor.getSelectedShapeIds()) {
      const shape = editor.getShape(id)
      if (!shape) continue
      const bounds = editor.getShapeVisualWorldBounds(shape)
      minX = Math.min(minX, bounds.minX)
      minY = Math.min(minY, bounds.minY)
      maxX = Math.max(maxX, bounds.maxX)
      maxY = Math.max(maxY, bounds.maxY)
    }
    const start = editor.pageToScreen({ x: minX, y: minY })
    const end = editor.pageToScreen({ x: maxX, y: maxY })
    const viewport = canvas.getBoundingClientRect()
    const onScreen = start.x < viewport.width && end.x >= 0 && start.y < viewport.height && end.y >= 0
    toolbar.style.visibility = onScreen ? 'visible' : 'hidden'
    if (!onScreen) return

    const surfaceRect = surface.getBoundingClientRect()
    const { width, height } = toolbar.getBoundingClientRect()
    // Leave space for the drawing rail and bottom controls.
    const right = Math.max(8, viewport.width - width - 12)
    const bottom = Math.max(8, viewport.height - height - 52)
    const top = Math.min(104, bottom)
    const centerX = (Math.max(0, start.x) + Math.min(viewport.width, end.x)) / 2
    const below = end.y + 16
    // Leave clearance for the rotation handle above the selection.
    const above = start.y - height - 32
    const x = clamp(centerX - width / 2, Math.min(62, right), right)
    const y = clamp(below > bottom && above >= top ? above : below, top, bottom)
    toolbar.style.left = `${viewport.left - surfaceRect.left + x}px`
    toolbar.style.top = `${viewport.top - surfaceRect.top + y}px`
  }, [editor])

  useLayoutEffect(place, [place, camera, revision, selection, visible])
  useLayoutEffect(() => {
    if (!visible) return
    const toolbar = bar.current
    const canvas = toolbar?.parentElement?.querySelector(canvasSelector)
    if (!canvas) return
    const observer = new ResizeObserver(place)
    observer.observe(canvas)
    observer.observe(toolbar)
    return () => observer.disconnect()
  }, [place, visible])

  if (!visible) return null

  const ids = shapes.map(shape => shape.id)
  const locked = ids.some(id => editor.isShapeEffectivelyLocked(id))
  const lockTargets = shapes.filter(shape => shape.isLocked || !editor.isShapeEffectivelyLocked(shape.id))
  const lockInherited = !lockTargets.length
  const allLocked = !lockInherited && lockTargets.every(shape => shape.isLocked)
  const LockIcon = allLocked || lockInherited ? LuLock : LuLockOpen
  const lockLabel = lockInherited ? 'Locked by parent' : allLocked ? 'Unlock selection' : 'Lock selection'
  const canDelete = id => !editor.isShapeEffectivelyLocked(id)
    && editor.getChildren(id).every(child => canDelete(child.id))
  const canUngroup = !locked && shapes.every(shape => shape.type === 'group')
  const image = shapes.find(shape => shape.type === 'raster-image')
  const ink = shapes.filter(shape => shape.type === 'freehand' && shape.parentId === image?.parentId)
  const canAttachInk = image && shapes.length === ink.length + 1

  function copy() {
    const surface = bar.current?.parentElement
    onCopy()
    surface?.querySelector(canvasSelector)?.focus({ preventScroll: true })
  }

  function remove() {
    const canvas = bar.current?.parentElement?.querySelector(canvasSelector)
    editor.batch('Delete Shapes', () => editor.deleteShapes(ids))
    canvas?.focus({ preventScroll: true })
  }

  return <div className="selection-actions" ref={bar} role="group" aria-label="Selection actions"
    data-glideboard-ignore-shortcuts="" data-board-history="">
    <ActionMenu icon={LuLayers} label="Layers">
      <Action icon={LuArrowUp} disabled={locked} onSelect={() => editor.reorderShapes(ids, 'forward')}>
        Bring forward
      </Action>
      <Action icon={LuBringToFront} disabled={locked} onSelect={() => editor.reorderShapes(ids, 'front')}>
        Bring to front
      </Action>
      <Action icon={LuArrowDown} disabled={locked} onSelect={() => editor.reorderShapes(ids, 'backward')}>
        Send backward
      </Action>
      <Action icon={LuSendToBack} disabled={locked} onSelect={() => editor.reorderShapes(ids, 'back')}>
        Send to back
      </Action>
      <DropdownMenu.Separator />
      <Action icon={LuGroup} disabled={!editor.canGroupShapes(ids)} onSelect={() => editor.groupShapes(ids)}>
        Group
      </Action>
      <Action icon={LuUngroup} disabled={!canUngroup} onSelect={() => editor.ungroupShapes(ids)}>
        Ungroup
      </Action>
      {canAttachInk && <Action icon={LuLink2}
        onSelect={() => attachImageInk(editor, image.id, ink.map(({ id }) => id))}>
        Attach ink to image
      </Action>}
    </ActionMenu>
    <ActionMenu icon={LuZap} label="Special actions" disabled={locked}>
      <Action icon={LuFlipHorizontal} onSelect={() => editor.flipShapes(ids, 'horizontal')}>
        Flip horizontally
      </Action>
      <Action icon={LuFlipVertical} onSelect={() => editor.flipShapes(ids, 'vertical')}>
        Flip vertically
      </Action>
    </ActionMenu>
    <button type="button" aria-label="Duplicate" title="Duplicate"
      onClick={() => editor.duplicateShapes(ids, { x: 20, y: 20 })}>
      <LuCopyPlus size={16} aria-hidden="true" />
    </button>
    <button type="button" aria-label="Copy" title="Copy" onClick={copy}>
      <LuCopy size={16} aria-hidden="true" />
    </button>
    <button type="button" className="selection-lock" aria-label={lockLabel} title={lockLabel}
      disabled={lockInherited} data-locked={allLocked} onClick={() =>
        editor.setLocked(lockTargets.filter(shape => shape.isLocked === allLocked).map(({ id }) => id), !allLocked)}>
      <LockIcon size={16} aria-hidden="true" />
    </button>
    <button className="selection-delete" type="button" aria-label="Delete selection"
      title="Delete selection" disabled={!ids.every(canDelete)} onClick={remove}>
      <LuTrash2 size={16} aria-hidden="true" />
    </button>
  </div>
}
