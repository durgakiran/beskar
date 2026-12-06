export function attachImageInk(editor, imageId, selectedInkIds) {
  const image = editor.getShape(imageId)
  if (image?.type !== 'raster-image' || editor.getShapePageId(imageId) !== editor.getActivePageId()) return

  const ink = editor.getChildren(image.parentId).filter((shape) => {
    if (shape.type !== 'freehand' || editor.isShapeEffectivelyLocked(shape.id)) return false
    if (selectedInkIds.length) return selectedInkIds.includes(shape.id)
    const start = shape.props.points[0]
    if (!start) return false
    const point = editor.localToPage(shape.id, { x: start.x - shape.x, y: start.y - shape.y })
    return editor.transforms.hitTestPagePoint(image.id, point)
  })
  if (image.props.annotationSurface && !ink.length) return

  const last = editor.getChildren(image.id).at(-1)
  const indices = ink.length ? editor.generateIndicesBetween(image.id, last?.index ?? null, null, ink.length) : []
  editor.executeCommand({
    id: 'shape.attach-image-ink',
    label: 'Attach Ink to Image',
    affectedIds: [image.id, ...ink.map(({ id }) => id)],
    execute(tx) {
      tx.update(image.id, (record) => ({
        ...record,
        props: { ...record.props, annotationSurface: true },
      }))
      for (const [ordinal, stroke] of ink.entries()) {
        const position = editor.transforms.getLocalPlacementForWorldTransform(
          stroke, editor.getWorldTransform(stroke.id), image.id,
        )
        tx.update(stroke.id, (record) => ({
          ...record,
          ...position,
          parentId: image.id,
          index: indices[ordinal],
          props: {
            ...record.props,
            points: stroke.props.points.map((point) => ({
              ...point,
              x: point.x + position.x - stroke.x,
              y: point.y + position.y - stroke.y,
            })),
          },
        }))
      }
    },
  })
  editor.setSelectedShapeIds([image.id])
}
