import React, { useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { LuChevronDown, LuChevronUp } from 'react-icons/lu'
import './board-navigation.css'

const preferenceKey = 'beskar.whiteboard.minimap.collapsed'

export function MinimapToggle({ canvas }) {
  const [widget, setWidget] = useState(null)
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(preferenceKey) === 'true' }
    catch { return false }
  })

  useLayoutEffect(() => {
    setWidget(canvas.current?.querySelector('[data-glideboard-role="zoom-widget"]'))
  }, [canvas])

  if (!widget) return null
  const Icon = collapsed ? LuChevronUp : LuChevronDown
  const label = collapsed ? 'Expand minimap' : 'Minimize minimap'

  return createPortal(
    <button type="button" className="minimap-toggle" aria-label={label} title={label}
      aria-expanded={!collapsed} data-glideboard-ignore-shortcuts="" data-board-history=""
      onClick={() => {
        setCollapsed(!collapsed)
        try { localStorage.setItem(preferenceKey, String(!collapsed)) } catch {}
      }}>
      <Icon size={16} aria-hidden="true" />
    </button>,
    widget,
  )
}
