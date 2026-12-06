import { STROKE_WIDTHS, catmullRomPath } from '@durgakiran/glideline'

function segmentIntersection(a, b, c, d) {
  const first = { x: b.x - a.x, y: b.y - a.y }
  const second = { x: d.x - c.x, y: d.y - c.y }
  const offset = { x: c.x - a.x, y: c.y - a.y }
  const cross = (left, right) => left.x * right.y - left.y * right.x
  const determinant = cross(first, second)
  if (!determinant) return null
  const start = cross(offset, second) / determinant
  const end = cross(offset, first) / determinant
  return start >= 0 && start <= 1 && end >= 0 && end <= 1 ? { start, end } : null
}

function nearestPoint(point, a, b) {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const lengthSquared = dx * dx + dy * dy
  const fraction = lengthSquared ? Math.max(0,
    Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSquared)) : 0
  return { fraction, gap: Math.hypot(point.x - a.x - fraction * dx, point.y - a.y - fraction * dy) }
}

export function penLoopRange(shape, zoom = 1) {
  const { points, isComplete, isClosed, isHighlighter, strokeWidth } = shape.props
  if (!isComplete || isHighlighter || points.length < 4) return null
  const last = points.length - 1
  if (isClosed) {
    const range = shape.meta?.whiteboardBucketLoop
    if (Array.isArray(range) && range.length === 2 && range.every(Number.isFinite) &&
      range[0] >= 0 && range[0] < range[1] && range[1] <= last) return range
    return [0, last]
  }

  const tolerance = Math.max((STROKE_WIDTHS[strokeWidth] ?? 0) * 1.5, Math.min(18, 8 / zoom))
  const minimumLength = Math.max(12, tolerance * 3)
  const lengths = [0]
  for (let i = 1; i <= last; i++)
    lengths.push(lengths[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y))
  const total = lengths[last]
  if (total < minimumLength) return null
  const end = points[last]
  if (Math.hypot(end.x - points[0].x, end.y - points[0].y) <= tolerance) return [0, last]

  // Check the end of the stroke against earlier ink. This allows a short overrun without sealing a large gap.
  for (let j = last - 1; j >= Math.max(1, last - 24) && total - lengths[j + 1] <= tolerance * 4; j--) {
    for (let i = 0; i < j - 1 && lengths[j] - lengths[i + 1] >= minimumLength; i++) {
      const hit = segmentIntersection(points[i], points[i + 1], points[j], points[j + 1])
      if (hit) return [i + hit.start, j + hit.end]
    }
  }

  let closest = null
  for (let i = 0; i < last - 2 && total - lengths[i + 1] >= minimumLength; i++) {
    const hit = nearestPoint(end, points[i], points[i + 1])
    if (hit.gap <= tolerance && (!closest || hit.gap < closest.gap))
      closest = { ...hit, start: i + hit.fraction }
  }
  return closest ? [closest.start, last] : null
}

function pointAt(points, position) {
  const index = Math.floor(position)
  const from = points[index]
  const to = points[index + 1] ?? from
  const fraction = position - index
  return { x: from.x + (to.x - from.x) * fraction, y: from.y + (to.y - from.y) * fraction }
}

export function penLoopPath(shape, [start, end]) {
  const { points } = shape.props
  const outline = [pointAt(points, start), ...points.slice(Math.floor(start) + 1, Math.ceil(end)), pointAt(points, end)]
  if (outline.length < 3) return null
  return catmullRomPath(outline.map(({ x, y }) => ({ x: x - shape.x, y: y - shape.y })), true, 1 / 6)
}
