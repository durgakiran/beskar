import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { StateNode, TLDRAW_COLORS } from '@durgakiran/glideline'
import { Button, Popover } from '@radix-ui/themes'
import { LuBan, LuCheck, LuPaintBucket, LuPaintRoller, LuPipette } from 'react-icons/lu'
import { bucketColor, fillShapeAt } from './bucket-fill.js'
import { setCanvasBackground, canvasBackground } from './canvas-background.js'
import { useSignal } from './useSignal.js'
import './bucket-fill.css'

const toolId = 'bucket-fill'
const colorKey = 'beskar.whiteboard.bucket-fill-color'
const colors = [
  ['White', '#ffffff'], ['Black', TLDRAW_COLORS.black], ['Red', TLDRAW_COLORS.tomato],
  ['Yellow', TLDRAW_COLORS.banana], ['Green', TLDRAW_COLORS.grass], ['Teal', TLDRAW_COLORS.teal],
  ['Blue', TLDRAW_COLORS.blue], ['Purple', TLDRAW_COLORS.violet],
]
const sessions = new WeakMap()

function bucketCursor(mark, color) {
  const icon = mark.cloneNode(true)
  icon.setAttribute('x', '11')
  icon.setAttribute('y', '11')
  icon.setAttribute('width', '21')
  icon.setAttribute('height', '21')
  icon.setAttribute('color', '#26212a')
  if (color) icon.lastElementChild?.setAttribute('fill', color)
  const drawing = new XMLSerializer().serializeToString(icon)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 36 36">
    <rect x="9" y="9" width="25" height="25" rx="7" fill="#fff" stroke="#22202a" stroke-width="1"/>
    <path d="M2 6h8M6 2v8" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round"/>
    <path d="M2 6h8M6 2v8" fill="none" stroke="#22202a" stroke-width="1.3" stroke-linecap="round"/>
    ${drawing}
  </svg>`
  // The hotspot is at the center of the crosshair, outside the bucket badge.
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 6 6, crosshair`
}

class BucketFillTool extends StateNode {
  static id = toolId
  start = null

  onPointerDown(event) {
    this.start = event.screenPoint
  }

  onPointerMove(event) {
    if (this.moved(event.screenPoint)) this.start = null
  }

  moved(point) {
    return this.start && point && Math.hypot(point.x - this.start.x, point.y - this.start.y) > 8
  }

  onPointerUp(event) {
    const tapped = this.start && !this.moved(event.screenPoint)
    this.start = null
    const session = sessions.get(this.editor)
    if (tapped && session) session.feedback(fillShapeAt(this.editor, event.point, session.color))
  }

  onPointerCancel() { this.start = null }
  onExit() { this.start = null }

  onKeyDown(event) {
    if (event.key === 'Escape') this.editor.setCurrentTool('select')
  }
}

export const bucketFillTool = { id: 'beskar-bucket-fill-tool', tools: [BucketFillTool] }

function initialColor() {
  try {
    const stored = localStorage.getItem(colorKey)
    if (stored === 'none') return null
    return bucketColor(stored) ?? TLDRAW_COLORS.blue
  } catch { return TLDRAW_COLORS.blue }
}

export function BucketFill({ editor, canvas }) {
  const [toolbar, setToolbar] = useState(null)
  const [open, setOpen] = useState(false)
  const [color, setColor] = useState(initialColor)
  const [feedback, setFeedback] = useState('')
  const glyph = useRef(null)
  const active = useSignal(editor.currentToolId) === toolId

  useLayoutEffect(() => {
    setToolbar(canvas.current?.querySelector('[data-glideboard-role="toolbar-tools"]'))
  }, [canvas, editor])

  useLayoutEffect(() => {
    sessions.set(editor, { color, feedback: setFeedback })
    return () => sessions.delete(editor)
  }, [editor, color])

  useLayoutEffect(() => {
    const host = canvas.current
    const icon = glyph.current?.firstElementChild
    if (!active || !host || !icon) return
    host.dataset.bucketFill = 'active'
    host.style.setProperty('--bucket-fill-cursor', bucketCursor(icon, color))
    return () => {
      delete host.dataset.bucketFill
      host.style.removeProperty('--bucket-fill-cursor')
    }
  }, [active, canvas, color, toolbar])

  useEffect(() => {
    if (!active) setFeedback('')
    if (!feedback) return
    const timer = setTimeout(() => setFeedback(''), 2400)
    return () => clearTimeout(timer)
  }, [active, feedback])

  function choose(value) {
    setColor(value)
    setFeedback('')
    try { localStorage.setItem(colorKey, value ?? 'none') } catch {}
  }

  function fillBackground() {
    if (!color) return
    const pageId = editor.activePageId.peek()
    const background = canvasBackground(editor.getPage(pageId))
    if (background.color !== color) setCanvasBackground(editor, pageId, { ...background, color })
    setOpen(false)
  }

  if (!toolbar) return null
  return <>
    {createPortal(
      <Popover.Root open={open} onOpenChange={(next) => {
        if (next && !active) editor.setCurrentTool(toolId)
        setFeedback('')
        setOpen(next)
      }}>
        <Popover.Trigger>
          <button type="button" aria-label="Bucket fill" aria-pressed={active} title="Bucket fill"
            className="glideboard-toolbar-button bucket-fill-trigger" data-isactive={active}>
            <span ref={glyph} className="bucket-fill-glyph" aria-hidden="true"><LuPaintBucket size={16} /></span>
          </button>
        </Popover.Trigger>
        <Popover.Content aria-label="Bucket fill" className="bucket-fill-picker" side="right" sideOffset={9}
          collisionPadding={10} data-glideboard-ignore-shortcuts="" data-board-history="">
          <h2>Bucket fill</h2>
          <div className="bucket-fill-colors" role="group" aria-label="Fill color">
            {colors.map(([name, value]) => (
              <button key={value} type="button" title={name} aria-label={name} aria-pressed={color === value}
                style={{ '--fill-color': value }} onClick={() => choose(value)}>
                {color === value && <LuCheck size={14} aria-hidden="true" />}
              </button>
            ))}
            <label className="bucket-fill-custom" title="Custom fill color">
              <LuPipette size={15} aria-hidden="true" />
              <input type="color" aria-label="Custom fill color" value={color ?? '#ffffff'}
                onChange={(event) => choose(event.target.value)} />
            </label>
          </div>
          <div className="bucket-fill-actions">
            <Button type="button" size="1" variant={color ? 'ghost' : 'soft'} color="gray" aria-pressed={!color}
              onClick={() => choose(null)}><LuBan size={14} aria-hidden="true" /> No fill</Button>
            <Button type="button" size="1" variant="ghost" color="gray" disabled={!color} onClick={fillBackground}>
              <LuPaintRoller size={14} aria-hidden="true" /> Fill canvas background
            </Button>
          </div>
        </Popover.Content>
      </Popover.Root>,
      toolbar,
    )}
    {active && feedback && <span role="status" className="bucket-fill-feedback">{feedback}</span>}
  </>
}
