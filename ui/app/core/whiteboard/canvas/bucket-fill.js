import { compareSiblingOrder, getAreaEraseCuts, makeBox } from '@durgakiran/glideline'
import { findInkRegion } from './ink-region.js'
import { penLoopPath, penLoopRange } from './pen-loop.js'

const svgNs = 'http://www.w3.org/2000/svg'
const closedShapes = [
  'box', 'ellipse', 'triangle', 'diamond', 'hexagon', 'star', 'rounded-rect', 'parallelogram',
  'chevron', 'document', 'cylinder', 'note', 'callout', 'frame',
]
let hitContext
const inkHitPaths = new WeakMap()
const regionHitPaths = new WeakMap()
const resizedOrigins = new WeakMap()

export function bucketColor(value) {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : null
}

function outline(svg) {
  return svg.querySelector(':scope > rect, :scope > ellipse, :scope > polygon, :scope > path')
}

function regionData(shape) {
  if (shape.type !== 'box') return null
  const data = shape.meta?.whiteboardInkRegion
  return bucketColor(data?.color) && typeof data.path === 'string' && data.path.length <= 160000 &&
    /^M[MLZ0-9. ]+Z$/.test(data.path) ? data : null
}

function insideRegion(shape, region, point) {
  if (typeof Path2D === 'undefined' || shape.props.w <= 0 || shape.props.h <= 0) return false
  if (!regionHitPaths.has(shape)) regionHitPaths.set(shape, new Path2D(region.path))
  return insidePath(regionHitPaths.get(shape), { x: point.x / shape.props.w, y: point.y / shape.props.h }, 'evenodd')
}

function renderRegion(shape, region) {
  const group = document.createElementNS(svgNs, 'g')
  const fill = document.createElementNS(svgNs, 'path')
  fill.setAttribute('d', region.path)
  fill.setAttribute('transform', `scale(${shape.props.w} ${shape.props.h})`)
  fill.setAttribute('fill', region.color)
  fill.setAttribute('fill-rule', 'evenodd')
  fill.setAttribute('opacity', String(shape.props.opacity))
  fill.setAttribute('data-beskar-ink-region', '')
  group.append(fill)
  return group
}

function managesLoop(shape) {
  return Boolean(shape?.type === 'freehand' && shape.props.isClosed && shape.meta &&
    Object.hasOwn(shape.meta, 'whiteboardBucketFill'))
}

function translatePoints(points, dx, dy) {
  return points.map((point) => ({ ...point, x: point.x + dx, y: point.y + dy }))
}

function installLoopTransforms(editor, util) {
  const update = editor.updateShape.bind(editor)
  editor.updateShape = (id, patch) => {
    const shape = editor.getShape(id)
    if (managesLoop(shape) && (patch.x !== undefined || patch.y !== undefined)) {
      const replacement = patch.props?.points
      const origin = replacement ? resizedOrigins.get(replacement) : shape
      if (origin) {
        const dx = (patch.x ?? shape.x) - origin.x
        const dy = (patch.y ?? shape.y) - origin.y
        if (dx || dy) return update(id, {
          ...patch, props: { ...patch.props, points: translatePoints(replacement ?? shape.props.points, dx, dy) },
        })
      }
    }
    return update(id, patch)
  }

  const resize = util.onResize.bind(util)
  util.onResize = (shape, info) => {
    const result = resize(shape, info)
    if (!managesLoop(shape)) return result
    // Ink samples use parent coordinates. Rebase them when the editor changes the shape's origin.
    const bounds = util.getGeometry({ ...shape, x: 0, y: 0 }).getBounds()
    const initial = info.initialBounds
    const isLocal = shape.x === initial.minX && shape.y === initial.minY
    const origin = isLocal ? { x: bounds.minX - initial.minX, y: bounds.minY - initial.minY } : shape
    const points = shape.props.points.map((point) => ({
      ...point,
      x: bounds.minX + (point.x - bounds.minX) * info.scaleX,
      y: bounds.minY + (point.y - bounds.minY) * info.scaleY,
    }))
    resizedOrigins.set(points, origin)
    return { x: result.x, y: result.y, props: { points } }
  }
}

export const bucketFillRendering = {
  id: 'beskar-bucket-fill-rendering',
  onInstall(editor) {
    for (const type of closedShapes) {
      const util = editor.getShapeUtil(type)
      const render = util.toSvg.bind(util)
      if (type === 'box') {
        const hit = util.hitTestPoint.bind(util)
        util.hitTestPoint = (shape, point) => {
          const region = regionData(shape)
          return region ? insideRegion(shape, region, point) : hit(shape, point)
        }
      }
      util.toSvg = (shape, ...args) => {
        const region = regionData(shape)
        if (region) return renderRegion(shape, region)
        const svg = render(shape, ...args)
        const color = bucketColor(shape.meta?.whiteboardBucketFill)
        if (color && shape.props.fillStyle === 'solid') outline(svg)?.setAttribute('fill', color)
        return svg
      }
    }
    const freehand = editor.getShapeUtil('freehand')
    installLoopTransforms(editor, freehand)
    const renderInk = freehand.toSvg.bind(freehand)
    const hitInk = freehand.hitTestPoint.bind(freehand)
    freehand.hitTestPoint = (shape, point) => hitInk(shape, point) ||
      (shape.props.isClosed && bucketColor(shape.meta?.whiteboardBucketFill) && insideLoop(shape, point))
    freehand.toSvg = (shape, ...args) => {
      const color = bucketColor(shape.meta?.whiteboardBucketFill)
      const range = color && shape.props.isClosed && penLoopRange(shape)
      const path = range && penLoopPath(shape, range)
      // A bucket-detected loop can have a visible tail. Keep the original pen stroke open.
      const inkShape = shape.props.isClosed && shape.meta?.whiteboardBucketLoop
        ? { ...shape, props: { ...shape.props, isClosed: false } } : shape
      const ink = renderInk(inkShape, ...args)
      if (shape.props.isClosed && !shape.props.isPencil && !shape.props.pressureSensitive &&
        shape.meta && Object.hasOwn(shape.meta, 'whiteboardBucketFill'))
        ink.querySelector('path[fill-opacity]')?.setAttribute('fill', 'none')
      if (!path) return ink
      const group = document.createElementNS(svgNs, 'g')
      const fill = document.createElementNS(svgNs, 'path')
      fill.setAttribute('d', path)
      fill.setAttribute('fill', color)
      fill.setAttribute('fill-rule', 'evenodd')
      fill.setAttribute('data-beskar-ink-fill', '')
      group.append(fill, ink)
      return group
    }
  },
}

function insidePath(path, point, rule = 'nonzero') {
  hitContext ??= document.createElement('canvas').getContext('2d')
  return hitContext?.isPointInPath(path, point.x, point.y, rule) ?? false
}

function inkLoop(shape, zoom = 1) {
  if (typeof Path2D === 'undefined') return null
  const cached = inkHitPaths.get(shape)
  if (cached?.zoom === zoom) return cached
  const range = penLoopRange(shape, zoom)
  const outline = range && penLoopPath(shape, range)
  const entry = { zoom, range, path: outline ? new Path2D(outline) : null }
  inkHitPaths.set(shape, entry)
  return entry
}

function insideLoop(shape, point, zoom) {
  const loop = inkLoop(shape, zoom)
  return Boolean(loop?.path && insidePath(loop.path, point, 'evenodd'))
}

function contains(editor, shape, point) {
  const local = editor.pageToLocal(shape.id, point)
  const region = regionData(shape)
  if (region) return insideRegion(shape, region, local)
  if (shape.type === 'freehand') return insideLoop(shape, local, editor.camera.getCamera().z)
  if (!closedShapes.includes(shape.type)) return false
  const util = editor.getShapeUtil(shape.type)
  if (!util.getGeometry(shape).hitTestPoint(local)) return false
  const edge = outline(util.toSvg(shape))
  if (edge?.localName === 'path') return insidePath(new Path2D(edge.getAttribute('d')), local)
  if (edge?.localName === 'rect' && Number(edge.getAttribute('rx')) > 0) {
    const path = new Path2D()
    path.roundRect(0, 0, shape.props.w, shape.props.h, Number(edge.getAttribute('rx')))
    return insidePath(path, local)
  }
  return true
}

function fillInkRegion(editor, { parentId, boundaryIds, x, y, w, h, path }, color) {
  const siblings = [...editor.getChildren(parentId)].sort(compareSiblingOrder)
  const boundary = siblings.findIndex((shape) => boundaryIds.has(shape.id))
  editor.batch('Fill ink region', () => {
    const id = editor.createShape({
      type: 'box', parentId, x, y,
      props: { w, h, opacity: 1, fillStyle: 'none', strokeStyle: 'solid' },
      meta: { whiteboardInkRegion: { path, color } },
    }, { after: siblings[boundary - 1]?.id })
    if (boundary === 0) editor.reorderShapes([id], 'back')
  })
}

export function fillShapeAt(editor, point, color) {
  const candidates = editor.getShapesInBox(makeBox(point.x - 0.5, point.y - 0.5, 1, 1))
  const shape = candidates.findLast((candidate) => contains(editor, candidate, point) &&
    editor.getClippingFrameAncestors(candidate.id).every((frame) => contains(editor, frame, point)))
  if (color && (!shape || (shape.type === 'freehand' && !shape.meta?.whiteboardBucketFill))) {
    const region = findInkRegion(editor, point)
    if (region) {
      fillInkRegion(editor, region, color)
      return ''
    }
  }
  if (!shape) return 'Tap inside a closed shape or pen loop.'
  if (editor.isShapeEffectivelyLocked(shape.id)) return 'Unlock this shape to fill it.'
  const region = regionData(shape)
  if (region) {
    if (!color) editor.deleteShapes([shape.id])
    else if (region.color !== color) editor.updateShape(shape.id, {
      meta: { ...shape.meta, whiteboardInkRegion: { ...region, color } },
    })
    return ''
  }
  const freehand = shape.type === 'freehand'
  if (color && freehand && getAreaEraseCuts(shape).length) return 'Fill a pen loop with an unbroken outline.'
  const loopRange = freehand && !shape.props.isClosed && color
    ? inkLoop(shape, editor.camera.getCamera().z)?.range : null
  const fillStyle = color ? 'solid' : 'none'
  const current = shape.meta?.whiteboardBucketFill
  if (freehand) {
    if (current === color && (color === null || shape.props.isClosed)) return ''
    if (color === null && current === undefined && !shape.props.isClosed) return ''
  } else if ((current ?? null) === color && shape.props.fillStyle === fillStyle) return ''

  editor.executeCommand({
    id: 'beskar.whiteboard.bucket.fill',
    label: color ? 'Fill shape' : 'Remove shape fill',
    affectedIds: [shape.id],
    execute(tx) {
      tx.update(shape.id, (record) => {
        const meta = { ...record.meta }
        if (freehand) {
          meta.whiteboardBucketFill = color
          if (loopRange) meta.whiteboardBucketLoop = loopRange
          // Keep the accepted loop closed across resizes. The ink eraser opens cut fragments.
          return { ...record, meta, props: { ...record.props, isClosed: Boolean(color) || record.props.isClosed } }
        }
        if (color) meta.whiteboardBucketFill = color
        else delete meta.whiteboardBucketFill
        return { ...record, meta, props: { ...record.props, fillStyle } }
      })
    },
  })
  return ''
}
