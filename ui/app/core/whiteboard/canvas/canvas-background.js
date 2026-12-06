export const backgroundPatterns = [
  { id: 'plain', label: 'Plain' },
  { id: 'ruled', label: 'Ruled' },
  { id: 'checkered', label: 'Checkered' },
  { id: 'grid', label: 'Grid' },
  { id: 'dots', label: 'Dot grid' },
]

export const defaultBackground = Object.freeze({ color: '#ffffff', pattern: 'plain', spacing: 24 })

export function readCanvasBackground(value) {
  if (!backgroundPatterns.some(({ id }) => id === value?.pattern) ||
    typeof value.color !== 'string' || !/^#[a-f0-9]{6}$/i.test(value.color) ||
    !Number.isInteger(value.spacing) || value.spacing < 12 || value.spacing > 96)
    return null
  return { color: value.color, pattern: value.pattern, spacing: value.spacing }
}

export function savedCanvasBackground(page) {
  const value = page?.meta?.whiteboardBackground
  return readCanvasBackground(value) ? value : null
}

export function sameCanvasBackground(left, right) {
  return left?.color === right?.color && left?.pattern === right?.pattern && left?.spacing === right?.spacing
}

export function setCanvasBackground(editor, pageId, value) {
  editor.executeCommand({
    id: 'whiteboard.canvas.background', label: 'Change canvas background', affectedIds: [pageId],
    execute(tx) {
      tx.update(pageId, (page) => {
        const meta = { ...page.meta }
        if (value) meta.whiteboardBackground = value
        else delete meta.whiteboardBackground
        return { ...page, meta }
      })
    },
  })
}

export function canvasBackground(page) {
  return savedCanvasBackground(page) ?? defaultBackground
}

export function patternTint(color) {
  const [r, g, b] = color.slice(1).match(/../g).map((part) => parseInt(part, 16))
  const dark = r * 0.2126 + g * 0.7152 + b * 0.0722 < 128
  const toward = dark ? 255 : 0
  return '#' + [r, g, b].map((part) => Math.round(part + (toward - part) * 0.15).toString(16).padStart(2, '0')).join('')
}

export function includeCanvasBackground(svg, page) {
  const background = savedCanvasBackground(page)
  if (!background) return svg
  const { color, pattern, spacing } = background
  const tint = patternTint(color)
  const tile = pattern === 'checkered' ? spacing * 2 : spacing
  const horizontal = `<path d="M0 .5H${tile}" stroke="${tint}"/>`
  const vertical = `<path d="M.5 0V${tile}" stroke="${tint}"/>`
  const checks = `<path d="M0 0h${spacing}v${spacing}H0ZM${spacing} ${spacing}h${spacing}v${spacing}H${spacing}Z" fill="${tint}"/>`
  const dots = `<circle cx="1" cy="1" r="1" fill="${tint}"/>`
  const paint = { ruled: horizontal, grid: horizontal + vertical, checkered: checks, dots }[pattern]
  const graphic = svg === '<svg></svg>'
    ? '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="270" viewBox="0 0 480 270"></svg>'
    : svg
  const doc = new DOMParser().parseFromString(graphic, 'image/svg+xml')
  const root = doc.documentElement
  if (root.localName !== 'svg') throw new Error('Invalid exported whiteboard')
  const [x, y, width, height] = root.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number) ?? [
    0, 0, Number(root.getAttribute('width')), Number(root.getAttribute('height')),
  ]
  const rect = `x="${x}" y="${y}" width="${width}" height="${height}"`
  const id = 'beskar-canvas-background'
  const underlay = `<rect ${rect} fill="${color}"/>` + (paint
    ? `<defs><pattern id="${id}" width="${tile}" height="${tile}" patternUnits="userSpaceOnUse">${paint}</pattern></defs>` +
      `<rect ${rect} fill="url(#${id})"/>`
    : '')
  // The SVG comes from Glideboard's portable exporter. The underlay uses validated colors and patterns.
  return graphic.replace(/<svg\b[^>]*>/, tag => tag + underlay)
}
