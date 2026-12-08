import React, { useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button, Popover } from '@radix-ui/themes'
import { LuCheck, LuPaintRoller, LuPipette, LuRotateCcw } from 'react-icons/lu'
import { backgroundPatterns, defaultBackground, patternTint, sameCanvasBackground, savedCanvasBackground, setCanvasBackground } from './canvas-background.js'
import { useSignal } from './useSignal.js'
import './canvas-background.css'

const colors = [
  ['White', '#ffffff'], ['Cream', '#fff5dc'], ['Blush', '#ffe9ee'],
  ['Lavender', '#eee9fc'], ['Sky', '#e5f2ff'], ['Mint', '#e5f5ec'], ['Slate', '#263347'],
]
const defaultCamera = { x: 0, y: 0, z: 1 }

function surfaceStyle({ color, pattern, spacing }, camera = defaultCamera, tint = patternTint(color)) {
  const cell = spacing * camera.z
  const tile = pattern === 'checkered' ? cell * 2 : cell
  const stroke = Math.min(1, cell / 4)
  const horizontal = `linear-gradient(${tint} ${stroke}px, transparent ${stroke}px)`
  const vertical = `linear-gradient(90deg, ${tint} ${stroke}px, transparent ${stroke}px)`
  const layers = { ruled: horizontal, grid: horizontal + ', ' + vertical,
    checkered: `conic-gradient(from 90deg, ${tint} 0 25%, transparent 0 50%, ${tint} 0 75%, transparent 0)`,
    dots: `radial-gradient(circle at 1px 1px, ${tint} ${stroke}px, transparent ${stroke + 0.4}px)` }
  return {
    backgroundColor: color,
    backgroundImage: cell >= 3 ? layers[pattern] ?? 'none' : 'none',
    backgroundSize: `${tile}px ${tile}px`,
    backgroundPosition: `${(-camera.x * camera.z) % tile}px ${(-camera.y * camera.z) % tile}px`,
  }
}

export function CanvasBackground({ editor, canvas, readOnly }) {
  const pageId = useSignal(editor.activePageId)
  const page = useSignal(editor.getShapeSignal(pageId))
  const saved = savedCanvasBackground(page)
  const current = saved ?? defaultBackground
  const [toolbar, setToolbar] = useState(null)
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(current)
  const [error, setError] = useState('')

  useLayoutEffect(() => {
    setToolbar(canvas.current?.querySelector('[data-glideboard-role="toolbar-actions"]'))
  }, [canvas, editor, readOnly])

  useLayoutEffect(() => {
    const host = canvas.current
    if (!host || !saved) return
    host.dataset.canvasBackground = saved.pattern
    function paint(camera) {
      const style = surfaceStyle(saved, camera)
      host.style.setProperty('--canvas-paper-color', style.backgroundColor)
      host.style.setProperty('--canvas-paper-pattern', style.backgroundImage)
      host.style.setProperty('--canvas-paper-pattern-size', style.backgroundSize)
      host.style.setProperty('--canvas-paper-pattern-position', style.backgroundPosition)
    }
    paint(editor.camera.getCamera())
    const stop = editor.camera.signal.subscribe(paint)
    return () => {
      stop()
      delete host.dataset.canvasBackground
      for (const variable of ['--canvas-paper-color', '--canvas-paper-pattern', '--canvas-paper-pattern-size', '--canvas-paper-pattern-position']) {
        host.style.removeProperty(variable)
      }
    }
  }, [canvas, saved, editor])

  useLayoutEffect(() => { setOpen(false) }, [pageId])
  if (!toolbar || readOnly || !page) return null
  const canApply = !sameCanvasBackground(current, draft)
  const canClear = Boolean(saved)

  function save(value) {
    try {
      setCanvasBackground(editor, pageId, value)
      setOpen(false)
    } catch (problem) {
      setError(problem.message)
    }
  }

  return createPortal(
    <Popover.Root open={open} onOpenChange={(next) => {
      if (next) {
        setDraft(current)
        setError('')
      }
      setOpen(next)
    }}>
      <Popover.Trigger>
        <button type="button" className="glideboard-toolbar-button canvas-background-trigger"
          aria-label="Canvas background" title="Canvas background">
          <LuPaintRoller size={16} aria-hidden="true" />
        </button>
      </Popover.Trigger>
      <Popover.Content className="canvas-background-picker" aria-label="Canvas background"
        side="top" sideOffset={10} collisionPadding={12} data-glideboard-ignore-shortcuts="" data-board-history="">
        <h2>Canvas background</h2>
        <div className="canvas-background-layout">
          <div className="canvas-background-patterns" role="group" aria-label="Background pattern">
            {backgroundPatterns.map(({ id, label }) => (
              <button key={id} type="button" aria-pressed={draft.pattern === id}
                onClick={() => setDraft((value) => ({ ...value, pattern: id }))}>
                <span aria-hidden="true" style={surfaceStyle({ color: '#ffffff', pattern: id, spacing: 7 },
                  defaultCamera, 'var(--gray-9)')} />
                {label}
              </button>
            ))}
          </div>
          <div className="canvas-background-fields">
            <div className="canvas-background-preview" aria-hidden="true"
              style={surfaceStyle(draft, { ...defaultCamera, z: 0.64 })} />
            <div className="canvas-background-field" role="group" aria-label="Canvas colors">
              <span>Canvas color</span>
              <div className="canvas-background-colors">
                {colors.map(([label, color]) => (
                  <button key={color} type="button" title={label} aria-label={label} aria-pressed={draft.color === color}
                    style={{ '--swatch': color }} onClick={() => setDraft((value) => ({ ...value, color }))}>
                    {draft.color === color && <LuCheck size={14} aria-hidden="true" />}
                  </button>
                ))}
                <label className="canvas-background-custom-color" title="Custom canvas color"
                  data-active={!colors.some(([, color]) => color === draft.color)} style={{ '--swatch': draft.color }}>
                  <LuPipette size={14} aria-hidden="true" />
                  <input type="color" aria-label="Custom canvas color" value={draft.color}
                    onChange={(event) => setDraft((value) => ({ ...value, color: event.target.value }))} />
                </label>
              </div>
            </div>
            <div className="canvas-background-field" role="group" aria-label="Pattern spacing">
              <span>Spacing <small>(px)</small></span>
              <div className="canvas-background-spacing">
                {[...new Set([16, 24, 32, 48, draft.spacing])].sort((a, b) => a - b).map((number) => (
                  <button key={number} type="button" disabled={draft.pattern === 'plain'} aria-label={number + ' px'}
                    aria-pressed={draft.pattern !== 'plain' && draft.spacing === number}
                    onClick={() => setDraft((value) => ({ ...value, spacing: number }))}>{number}</button>
                ))}
              </div>
            </div>
          </div>
        </div>
        <div className="canvas-background-footer">
          {error && <p className="canvas-background-error" role="alert">{error}</p>}
          <div className="canvas-background-actions">
            <Button type="button" size="1" variant="ghost" color="gray" disabled={!canClear}
              onClick={() => save(null)}><LuRotateCcw size={13} aria-hidden="true" />
              Clear background
            </Button>
            <Button type="button" size="2" disabled={!canApply}
              onClick={() => save(draft)}>Apply</Button>
          </div>
        </div>
      </Popover.Content>
    </Popover.Root>,
    toolbar,
  )
}
