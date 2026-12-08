import React, { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Popover } from '@radix-ui/themes'
import { LuHighlighter, LuPen, LuPencil } from 'react-icons/lu'
import { useSignal } from './useSignal.js'

const tools = [
  { id: 'draw', label: 'Draw', shortcut: 'D', icon: LuPen },
  { id: 'pencil', label: 'Pencil', shortcut: 'P', icon: LuPencil },
  { id: 'highlighter', label: 'Highlighter', shortcut: 'M', icon: LuHighlighter },
]

export function DrawTools({ canvas, editor }) {
  const [toolbar, setToolbar] = useState(null)
  const [open, setOpen] = useState(false)
  const [compact, setCompact] = useState(false)
  const [lastTool, setLastTool] = useState(tools[0])
  const picker = useRef(null)
  const active = useSignal(editor.currentToolId)
  const current = tools.find(({ id }) => id === active)
  const { icon: Icon, id, label } = current ?? lastTool

  useLayoutEffect(() => {
    setToolbar(canvas.current?.querySelector('[data-glideboard-role="toolbar-tools"]'))
  }, [canvas, editor])
  useLayoutEffect(() => {
    if (current) setLastTool(current)
  }, [current])

  if (!toolbar) return null

  function choose(toolId) {
    toolbar.querySelector(`[data-glideboard-tool="${toolId}"]`)?.click()
  }

  return createPortal(
    <Popover.Root open={open} onOpenChange={(next) => {
      if (next) {
        setCompact(window.matchMedia('(max-width: 600px)').matches)
        if (!current) choose(id)
      }
      setOpen(next)
    }}>
      <Popover.Trigger>
        <button type="button" className="glideboard-toolbar-button draw-tools-trigger"
          aria-label="Draw" title={`Draw tools · ${label}`}
          data-isactive={Boolean(current)}>
          <Icon size={16} aria-hidden="true" />
        </button>
      </Popover.Trigger>
      <Popover.Content ref={picker} aria-label="Draw tools" className="draw-tools-picker"
        side={compact ? 'bottom' : 'right'} align="start" sideOffset={8}
        data-glideboard-ignore-shortcuts="" data-board-history=""
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          picker.current?.querySelector('[aria-pressed="true"]')?.focus()
        }}>
        {tools.map(({ id: toolId, label, icon: ToolIcon, shortcut }) => (
          <button key={toolId} type="button" className="glideboard-toolbar-button"
            aria-label={label} aria-pressed={toolId === id} data-isactive={toolId === id}
            title={`${label} (${shortcut})`} onClick={() => {
              choose(toolId)
              setOpen(false)
            }}>
            <ToolIcon size={16} aria-hidden="true" />
          </button>
        ))}
      </Popover.Content>
    </Popover.Root>,
    toolbar,
  )
}
