import { catmullRomPath, getAreaEraseCuts, STROKE_WIDTHS } from '@durgakiran/glideline'

const maxRasterSide = 1536
const maxContourPoints = 8192
const maskThreshold = 96

function maskColor(id) {
  // Separate channel values enough to survive Canvas premultiplying antialiased pixels.
  return `rgb(${(id >> 10) * 8}, ${((id >> 5) & 31) * 8}, ${(id & 31) * 8})`
}

function maskId(pixels, offset) {
  return (Math.round(pixels[offset] / 8) << 10) +
    (Math.round(pixels[offset + 1] / 8) << 5) + Math.round(pixels[offset + 2] / 8)
}

function findPixels(pixels, width, height, x, y, strokeCount) {
  const seed = y * width + x
  if (pixels[seed * 4 + 3] >= maskThreshold) return null
  const filled = new Uint8Array(width * height)
  const queue = new Uint32Array(filled.length)
  const boundaryCounts = new Map()
  let count = 1
  queue[0] = seed
  filled[seed] = 1

  for (let i = 0; i < count; i++) {
    const index = queue[i]
    const column = index % width
    const row = Math.floor(index / width)
    if (!column || column === width - 1 || !row || row === height - 1) return null
    for (const adjacent of [index - 1, index + 1, index - width, index + width]) {
      if (filled[adjacent]) continue
      const pixel = adjacent * 4
      if (pixels[pixel + 3] >= maskThreshold) {
        const id = maskId(pixels, pixel)
        if (id > 0 && id <= strokeCount) {
          const stroke = id - 1
          boundaryCounts.set(stroke, (boundaryCounts.get(stroke) ?? 0) + 1)
        }
      } else {
        filled[adjacent] = 1
        queue[count++] = adjacent
      }
    }
  }
  const strokes = [...boundaryCounts].filter(([, length]) => length > 2).map(([stroke]) => stroke)
  return strokes.length > 1 ? { filled, queue, count, strokes } : null
}

function traceContours({ filled, queue, count }, width) {
  // Trace oriented edges around the visited pixels. Opposite winding preserves holes.
  const stride = width + 1
  const directions = [1, stride, -1, -stride]
  const edges = new Map()
  const add = (corner, direction) => edges.set(corner, (edges.get(corner) ?? 0) | (1 << direction))
  for (let i = 0; i < count; i++) {
    const index = queue[i]
    const corner = index + Math.floor(index / width)
    if (!filled[index - width]) add(corner, 0)
    if (!filled[index + 1]) add(corner + 1, 1)
    if (!filled[index + width]) add(corner + stride + 1, 2)
    if (!filled[index - 1]) add(corner + stride, 3)
  }
  const contours = []
  while (edges.size) {
    const start = edges.keys().next().value
    const points = [start]
    let corner = start
    let direction = 0
    do {
      const options = edges.get(corner)
      // At a shared corner, take the right turn to trace each boundary separately.
      const next = [(direction + 1) % 4, direction, (direction + 3) % 4, (direction + 2) % 4]
        .find((candidate) => options & (1 << candidate))
      if (next === undefined) return null
      if (next !== direction && corner !== start) points.push(corner)
      const remaining = options & ~(1 << next)
      if (remaining) edges.set(corner, remaining)
      else edges.delete(corner)
      corner += directions[next]
      direction = next
    } while (corner !== start)
    if (points.length >= 3) contours.push(points.map((point) => ({ x: point % stride, y: Math.floor(point / stride) })))
  }
  return contours
}

function regionGeometry(contours, left, top, scale) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  let count = 0
  for (const contour of contours) {
    count += contour.length
    for (const { x, y } of contour) {
      minX = Math.min(minX, x)
      minY = Math.min(minY, y)
      maxX = Math.max(maxX, x)
      maxY = Math.max(maxY, y)
    }
  }
  const width = maxX - minX
  const height = maxY - minY
  if (!(width > 0 && height > 0) || count > maxContourPoints) return null
  const normalized = (point, origin, span) => Number(((point - origin) / span).toFixed(5))
  const path = contours.map((contour) => contour.map(({ x, y }, i) =>
    (i ? 'L' : 'M') + normalized(x, minX, width) + ' ' + normalized(y, minY, height)).join('') + 'Z').join('')
  return { x: left + minX / scale, y: top + minY / scale, w: width / scale, h: height / scale, path }
}

function findRegionInStrokes(editor, shapes, point, parentId) {
  const tap = editor.pageToParent(parentId, point)
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  const strokes = shapes.map((shape) => shape.props.points.map((sample) => {
    const page = editor.localToPage(shape.id, { x: sample.x - shape.x, y: sample.y - shape.y })
    const vertex = editor.pageToParent(parentId, page)
    left = Math.min(left, vertex.x)
    top = Math.min(top, vertex.y)
    right = Math.max(right, vertex.x)
    bottom = Math.max(bottom, vertex.y)
    return vertex
  }))
  if (tap.x <= left || tap.x >= right || tap.y <= top || tap.y >= bottom) return null
  const scale = Math.min(2, (maxRasterSide - 12) / Math.max(right - left, bottom - top))
  const padding = Math.max(4, 5 / scale)
  left -= padding
  top -= padding
  const surface = document.createElement('canvas')
  surface.width = Math.ceil((right - left + padding) * scale)
  surface.height = Math.ceil((bottom - top + padding) * scale)
  const context = surface.getContext('2d', { willReadFrequently: true })
  if (!context) return null
  context.setTransform(scale, 0, 0, scale, -left * scale, -top * scale)
  context.lineCap = 'round'
  context.lineJoin = 'round'
  for (const [i, stroke] of strokes.entries()) {
    const shape = shapes[i]
    context.strokeStyle = maskColor(i + 1)
    context.lineWidth = Math.max(1.5 / scale, (STROKE_WIDTHS[shape.props.strokeWidth] ?? 2.5) * 0.85)
    const data = catmullRomPath(stroke, shape.props.isClosed && !shape.meta?.whiteboardBucketLoop, 1 / 6)
    context.stroke(new Path2D(data))
  }
  const { width, height } = surface
  const region = findPixels(context.getImageData(0, 0, width, height).data, width, height,
    Math.floor((tap.x - left) * scale), Math.floor((tap.y - top) * scale), shapes.length)
  if (!region) return null
  const contours = traceContours(region, width)
  const geometry = contours && regionGeometry(contours, left, top, scale)
  if (!geometry) return null
  return { ...geometry, parentId, boundaryIds: new Set(region.strokes.map((i) => shapes[i].id)) }
}

function findAmongShapes(editor, shapes, point) {
  const groups = new Map()
  for (const shape of shapes) {
    if (shape.type !== 'freehand' || !shape.props.isComplete || shape.props.isHighlighter ||
      shape.props.points.length < 2 || editor.isShapeEffectivelyHidden(shape.id) || getAreaEraseCuts(shape).length) continue
    if (shape.parentId !== editor.getActivePageId()) {
      const parent = editor.getShape(shape.parentId)
      if (parent?.type !== 'group' && parent?.type !== 'frame') continue
      if (editor.isShapeEffectivelyLocked(parent.id) || editor.getClippingFrameAncestors(shape.id)
        .some((frame) => !editor.transforms.hitTestPagePoint(frame.id, point))) continue
    }
    const siblings = groups.get(shape.parentId) ?? []
    siblings.push(shape)
    groups.set(shape.parentId, siblings)
  }
  for (const [parentId, shapes] of [...groups].reverse()) {
    if (shapes.length < 2 || shapes.length > 32767) continue
    const region = findRegionInStrokes(editor, shapes, point, parentId)
    if (region) return region
  }
  return null
}

export function findInkRegion(editor, point) {
  if (typeof Path2D === 'undefined') return null
  const visible = editor.getShapesInViewport()
  const region = findAmongShapes(editor, visible, point)
  if (region) return region
  const seen = new Set(visible.map(({ id }) => id))
  const all = editor.getOrderedShapeIds().map((id) => editor.getShape(id))
    .filter((shape) => shape?.type === 'freehand' && !editor.isShapeEffectivelyHidden(shape.id))
  if (all.some(({ id }) => !seen.has(id))) return findAmongShapes(editor, all, point)
  return null
}
