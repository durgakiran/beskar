import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { LuSlidersHorizontal, LuX } from 'react-icons/lu'
import './style-strip.css'

const panelSelector = '[data-glideboard-role$="-style-panel"]'
const groupSelector = ':scope > [role="group"], :scope > [data-glideboard-role="core-style-controls"] > [role="group"]'

const sections = [
  { name: 'Color and opacity', labels: ['Color', 'Background', 'Text color', 'Opacity'] },
  { name: 'Fills', labels: ['Fill'] },
  { name: 'Stroke width', labels: ['Stroke width'] },
  { name: 'Stroke style', labels: ['Stroke style'] },
]
const directCounts = { Fill: 3, 'Stroke style': 2 }

// Read the native inspector so tool defaults, mixed selections, and undo share one source of truth.
function inspect(host) {
  const panel = host?.querySelector(panelSelector)
  if (!panel) return null
  const groups = [...panel.querySelectorAll(groupSelector)].map(element => {
    const label = element.getAttribute('aria-label')
    const selected = element.querySelector('[aria-pressed="true"]')
    const value = element.querySelector('output')?.textContent
      || selected?.getAttribute('aria-label') || selected?.textContent || 'Mixed'
    const color = ['Color', 'Background', 'Text color'].includes(label)
      ? selected?.firstElementChild?.style.background : null
    const choices = directCounts[label] ? [...element.querySelectorAll('button[aria-pressed]')] : []
    if (label === 'Stroke style') {
      const preferred = choices.find(button => button.ariaLabel === 'Pressure-sensitive stroke')
        || choices.find(button => button.ariaLabel === 'Sketch stroke')
      if (preferred) {
        choices.splice(choices.indexOf(preferred), 1)
        choices.unshift(preferred)
      }
    }
    return { label, value, color, element, selected, choices }
  })
  return { host, panel, groups, title: panel.querySelector('[role="heading"]')?.textContent }
}

function StylePreview({ item }) {
  const preview = useRef(null)
  const { selected, value, label, color } = item
  // Reuse Glideboard's current fill, line, arrowhead, or typography sample.
  useLayoutEffect(() => {
    if (preview.current && selected?.firstElementChild) {
      preview.current.replaceChildren(selected.firstElementChild.cloneNode(true))
    }
  }, [selected, value])
  if (label === 'Stroke width') return <svg aria-hidden width="20" height="20" viewBox="0 0 20 20" stroke="currentColor" strokeLinecap="round">
    <path d="M2 4h16" strokeWidth="1" />
    <path d="M2.5 9.5h15" strokeWidth="2" />
    <path d="M3 16h14" strokeWidth="3.5" />
  </svg>
  if (color) return <span aria-hidden className="style-swatch" style={{ background: color }} />
  if (label === 'Opacity') return <span aria-hidden className="opacity-preview">
    <span className="opacity-swatch" style={{ '--amount': value === 'Mixed' ? '50%' : value }} />
    <span>{value === 'Mixed' ? '—' : value}</span>
  </span>
  if (value === 'Mixed') return <span aria-hidden className="style-mixed" />
  if (selected?.firstElementChild) return <span aria-hidden className="style-sample" ref={preview} />
  if (label === 'Frame content') return <svg aria-hidden width="18" height="18" viewBox="0 0 18 18">
    <rect x="2" y="2" width="11" height="11" fill="none" stroke="currentColor" />
    <rect x="7" y="7" width={value === 'Clip' ? 6 : 10} height={value === 'Clip' ? 6 : 10} fill="currentColor" />
  </svg>
  return <span aria-hidden className="style-more">•••</span>
}

export function StyleStrip({ canvas }) {
  const [model, setModel] = useState(null)
  const [open, setOpen] = useState(null)
  const [propertiesOpen, setPropertiesOpen] = useState(false)
  const propertiesId = useId()
  const propertiesButton = useRef(null)
  const closeButton = useRef(null)
  const strip = useRef(null)
  useEffect(() => {
    let host
    const refresh = () => setModel(inspect(host))
    const inspector = new MutationObserver(refresh)
    const connect = () => {
      const next = canvas.current?.querySelector('[data-glideboard-role="style-panel-host"]')
      if (next === host) return
      inspector.disconnect()
      host = next
      if (host) inspector.observe(host, { subtree: true, childList: true, characterData: true,
        attributes: true, attributeFilter: ['aria-pressed', 'aria-valuetext', 'aria-label'] })
      refresh()
    }
    const rootObserver = new MutationObserver(connect)
    if (canvas.current) rootObserver.observe(canvas.current, { childList: true, subtree: true })
    connect()
    return () => { rootObserver.disconnect(); inspector.disconnect() }
  }, [canvas])

  const propertiesHost = model?.host
  useEffect(() => {
    if (!propertiesHost) setPropertiesOpen(false)
  }, [propertiesHost])

  useLayoutEffect(() => {
    if (!propertiesOpen || !propertiesHost) return
    propertiesHost.dataset.propertiesOpen = ''
    propertiesHost.id = propertiesId
    propertiesHost.setAttribute('role', 'complementary')
    propertiesHost.setAttribute('aria-labelledby', propertiesId + '-title')
    closeButton.current?.focus({ preventScroll: true })
    function escape(event) {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.stopPropagation()
      propertiesButton.current?.focus({ preventScroll: true })
      setPropertiesOpen(false)
    }
    propertiesHost.addEventListener('keydown', escape)
    return () => {
      delete propertiesHost.dataset.propertiesOpen
      propertiesHost.removeAttribute('id')
      propertiesHost.removeAttribute('role')
      propertiesHost.removeAttribute('aria-labelledby')
      propertiesHost.removeEventListener('keydown', escape)
    }
  }, [propertiesOpen, propertiesHost, propertiesId])

  const group = model?.groups.find(item => open?.element === item.element && open.label === item.label && open.title === model.title)
  useEffect(() => {
    if (!group && open) setOpen(null)
  }, [group, open])

  useEffect(() => {
    if (!open || !group) return
    const { panel } = model
    const { element, label, trigger } = open
    const place = () => {
      const rect = trigger.getBoundingClientRect()
      const host = canvas.current?.getBoundingClientRect()
      if (!host) return
      panel.style.setProperty('--picker-left', Math.max(8, Math.min(rect.left - host.left, host.width - panel.offsetWidth - 8)) + 'px')
      panel.style.setProperty('--picker-top', (rect.bottom - host.top + 6) + 'px')
    }
    panel.dataset.picker = 'style'
    element.dataset.currentStyle = ''
    const direct = open.choices?.slice(0, directCounts[label]) || []
    direct.forEach(button => { button.dataset.inlineChoice = '' })
    place()
    const close = () => { setOpen(null); trigger.focus({ preventScroll: true }) }
    const outside = event => {
      if (!panel.contains(event.target) && !strip.current?.contains(event.target)) setOpen(null)
    }
    const escape = event => { if (event.key === 'Escape') { event.stopPropagation(); close() } }
    const choose = event => { if (element.querySelector('[aria-pressed]') && event.target.closest('button')) close() }
    panel.addEventListener('click', choose)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    document.addEventListener('keydown', escape, true)
    window.addEventListener('resize', place)
    const bar = strip.current
    bar.addEventListener('scroll', place)
    const focusTarget = element.querySelector('[aria-pressed="true"]:not([data-inline-choice])')
      || element.querySelector('input:not([disabled]):not([type="hidden"]), button:not([disabled], [data-inline-choice])')
    focusTarget?.focus({ preventScroll: true })
    return () => {
      direct.forEach(button => { delete button.dataset.inlineChoice })
      delete panel.dataset.picker
      delete element.dataset.currentStyle
      panel.removeEventListener('click', choose)
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
      document.removeEventListener('keydown', escape, true)
      window.removeEventListener('resize', place)
      bar.removeEventListener('scroll', place)
    }
  }, [open, group?.element, model?.panel])

  if (!model) return null
  const byLabel = new Map(model.groups.map(item => [item.label, item]))
  const rows = sections.map(({ name, labels }) => ({
    name, items: labels.map(label => byLabel.get(label)).filter(Boolean),
  }))
  rows.push({ name: 'Additional styles', items: model.groups.filter(item =>
    !sections.some(section => section.labels.includes(item.label))) })

  function controls(item) {
    const limit = directCounts[item.label]
    const direct = item.choices?.slice(0, limit) || []
    const overflow = direct.length > 0
    const pickerName = overflow ? 'More ' + (item.label === 'Fill' ? 'fills' : 'stroke styles') :
      item.label + ' ' + item.value
    return <React.Fragment key={item.label}>
      {direct.map(choice => {
        const name = choice.getAttribute('aria-label')
        return <button key={name} type="button" title={name} aria-label={name}
          aria-pressed={choice === item.selected}
          onMouseDown={event => event.preventDefault()}
          onClick={() => { setOpen(null); choice.click() }}>
          <StylePreview item={{ selected: choice, value: name }} />
        </button>
      })}
      {(!overflow || item.choices.length > limit) && <button type="button"
        className={overflow ? 'style-overflow' : undefined}
        aria-label={pickerName} aria-expanded={group?.element === item.element}
        title={overflow ? pickerName + ' · ' + item.value : item.label + ' · ' + item.value}
        onClick={event => {
          setPropertiesOpen(false)
          setOpen(group?.element === item.element ? null :
            { ...item, title: model.title, trigger: event.currentTarget })
        }}>
        {(!overflow || (item.selected && !direct.includes(item.selected))) && <StylePreview item={item} />}
        {overflow && <svg aria-hidden width="12" height="12" viewBox="0 0 12 12">
          <path d="m2 4 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>}
      </button>}
    </React.Fragment>
  }

  return <div className="style-strip" role="group" aria-label="Current styles" ref={strip}>
    <button type="button" className="properties-toggle" ref={propertiesButton} aria-expanded={propertiesOpen}
      aria-controls={propertiesOpen ? propertiesId : undefined} onClick={() => {
        setOpen(null)
        setPropertiesOpen(!propertiesOpen)
      }}>
      <LuSlidersHorizontal size={15} aria-hidden="true" />
      Properties
    </button>
    {rows.filter(row => row.items.length).map(row =>
      <div className="style-section" role="group" aria-label={row.name} key={row.name}>
        {row.items.map(controls)}
      </div>)}
    {propertiesOpen && createPortal(
      <header className="whiteboard-properties-header">
        <h2 id={propertiesId + '-title'}>Properties</h2>
        <button type="button" ref={closeButton} aria-label="Close properties" onClick={() => {
          propertiesButton.current?.focus({ preventScroll: true })
          setPropertiesOpen(false)
        }}><LuX size={17} aria-hidden="true" /></button>
      </header>,
      propertiesHost,
    )}
  </div>
}
