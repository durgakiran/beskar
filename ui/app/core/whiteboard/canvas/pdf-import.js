import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

GlobalWorkerOptions.workerSrc = workerUrl

const resources = new URL(import.meta.env.BASE_URL + 'pdf-assets/', document.baseURI)

export const maxPdfBytes = 50 * 1024 * 1024

export async function openPdf(file, signal) {
  if (file.size > maxPdfBytes) throw new Error('Choose a PDF up to 50 MiB.')
  signal.throwIfAborted()
  const data = new Uint8Array(await file.arrayBuffer())
  signal.throwIfAborted()
  const task = getDocument({
    data,
    isEvalSupported: false,
    cMapUrl: new URL('cmaps/', resources).href,
    iccUrl: new URL('iccs/', resources).href,
    standardFontDataUrl: new URL('standard_fonts/', resources).href,
    wasmUrl: new URL('wasm/', resources).href,
  })
  const dispose = () => void task.destroy().catch(() => {})
  signal.addEventListener('abort', dispose, { once: true })
  try {
    return await task.promise
  } catch (error) {
    signal.removeEventListener('abort', dispose)
    dispose()
    if (error.name === 'PasswordException') throw new Error('Unlock the PDF before importing it.')
    throw error
  }
}

export async function renderPdfPage(pdf, pageNumber, maxEdge, signal) {
  const page = await pdf.getPage(pageNumber)
  signal.throwIfAborted()
  const natural = page.getViewport({ scale: 1 })
  const viewport = page.getViewport({ scale: maxEdge / Math.max(natural.width, natural.height) })
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.ceil(viewport.width))
  canvas.height = Math.max(1, Math.ceil(viewport.height))
  const task = page.render({ canvas, viewport, background: '#fff' })
  const cancel = () => task.cancel()
  signal.addEventListener('abort', cancel, { once: true })
  try {
    await task.promise
    signal.throwIfAborted()
    return canvas
  } finally {
    signal.removeEventListener('abort', cancel)
    page.cleanup()
  }
}

export async function renderPdfPageImage(pdf, pageNumber, signal) {
  const canvas = await renderPdfPage(pdf, pageNumber, 2048, signal)
  try {
    const image = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
    signal.throwIfAborted()
    if (!image) throw new Error('Could not render this page as an image.')
    return new Uint8Array(await image.arrayBuffer())
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
}
