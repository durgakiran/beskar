import React, { useId, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button, Dialog, IconButton, TextField } from '@radix-ui/themes'
import { LuChevronLeft, LuChevronRight, LuFileText } from 'react-icons/lu'
import './pdf-import.css'

function selectedPages(value, total) {
  if (!value.trim()) return []
  const pages = new Set()
  for (const part of value.split(',')) {
    const range = part.trim().match(/^(\d+)(?:\s*[-–]\s*(\d+))?$/)
    if (!range) return null
    const first = Number(range[1])
    const last = Number(range[2] ?? range[1])
    if (first < 1 || last < first || last > total) return null
    for (let page = first; page <= last; page++) pages.add(page)
  }
  return [...pages].sort((a, b) => a - b)
}

function PdfPreview({ document, pageNumber }) {
  const preview = useRef(null)
  const [status, setStatus] = useState('Loading preview…')
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const container = preview.current
    setStatus('Loading preview…')
    document.renderPdfPage(document.pdf, pageNumber, 640, signal).then((image) => {
      if (signal.aborted) return
      image.setAttribute('aria-label', `Preview of page ${pageNumber}`)
      image.setAttribute('role', 'img')
      container.replaceChildren(image)
      setStatus('')
    }).catch(() => {
      if (!signal.aborted) setStatus('Preview unavailable.')
    })
    return () => {
      controller.abort()
      container.replaceChildren()
    }
  }, [document, pageNumber])

  return <div className="pdf-import-preview" aria-busy={status === 'Loading preview…'}>
    <div ref={preview} />
    {status && <span role="status">{status}</span>}
  </div>
}

function PdfImportDialog({ file, board, editor, close, trigger }) {
  const [document, setDocument] = useState(null)
  const [openError, setOpenError] = useState('')
  const [importError, setImportError] = useState('')
  const [pageNumber, setPageNumber] = useState(1)
  const [selection, setSelection] = useState('1')
  const [progress, setProgress] = useState(null)
  const operation = useRef(null)
  const pageField = useId()
  const total = document?.pdf.numPages ?? 0
  const pages = selectedPages(selection, total)

  useEffect(() => {
    const lifetime = new AbortController()
    const { signal } = lifetime
    import('./pdf-import.js').then(async (renderer) => {
      const pdf = await renderer.openPdf(file, signal)
      if (!signal.aborted) setDocument({ ...renderer, pdf })
    }).catch((error) => {
      if (!signal.aborted) setOpenError(error.message || 'Could not open this PDF.')
    })
    return () => {
      operation.current?.abort()
      lifetime.abort()
    }
  }, [file])

  async function addPages() {
    if (operation.current || !pages?.length || !board.current || !document) return
    const handle = board.current
    const destination = handle.getActivePageId()
    const viewport = editor.camera.getViewportBounds()
    const origin = { x: viewport.x + Math.max(16, (viewport.w - 480) / 2), y: viewport.y + 32 }
    const controller = new AbortController()
    const { signal } = controller
    operation.current = controller
    setImportError('')
    let added = 0
    try {
      for (const page of pages) {
        setProgress(`Importing page ${page} (${added + 1} of ${pages.length})…`)
        const bytes = await document.renderPdfPageImage(document.pdf, page, signal)
        signal.throwIfAborted()
        if (board.current !== handle || handle.getActivePageId() !== destination) {
          throw new Error('The destination canvas changed. Reopen the PDF to import it here.')
        }
        const task = handle.queueAssetImport({
          kind: 'raster',
          bytes,
          declaredMimeType: 'image/png',
          name: `${file.name} · Page ${page}`,
          point: { x: origin.x + added * 504, y: origin.y },
          preserveTool: true,
          locked: true,
          annotationSurface: true,
        })
        const cancel = () => handle.cancelAssetImport(task.id)
        signal.addEventListener('abort', cancel, { once: true })
        try {
          await task.result
          added++
        } finally {
          signal.removeEventListener('abort', cancel)
        }
      }
      close()
    } catch (error) {
      if (!signal.aborted) {
        setSelection(pages.slice(added).join(', '))
        const message = error.message || 'Could not import the PDF page.'
        setImportError(added ? `${added} of ${pages.length} pages imported. ${message}` : message)
      }
    } finally {
      operation.current = null
      if (!signal.aborted) setProgress(null)
    }
  }

  function togglePreviewedPage() {
    const selected = new Set(pages)
    if (selected.has(pageNumber)) selected.delete(pageNumber)
    else selected.add(pageNumber)
    setSelection([...selected].sort((a, b) => a - b).join(', '))
  }

  return <Dialog.Root open onOpenChange={(open) => { if (!open) close() }}>
    <Dialog.Content className="pdf-import-dialog" data-glideboard-ignore-shortcuts=""
      onCloseAutoFocus={(event) => {
        event.preventDefault()
        trigger.current?.focus()
      }}>
      <Dialog.Title>Import PDF pages</Dialog.Title>
      <Dialog.Description className="pdf-import-filename">{file.name}</Dialog.Description>
      {openError && <p role="alert">{openError}</p>}
      {!document && !openError && <p role="status">Opening PDF…</p>}
      {document && <>
        <PdfPreview document={document} pageNumber={pageNumber} />
        <div className="pdf-import-navigation">
          <IconButton variant="soft" size="2" aria-label="Previous PDF page"
            disabled={pageNumber === 1 || Boolean(progress)} onClick={() => setPageNumber(pageNumber - 1)}>
            <LuChevronLeft />
          </IconButton>
          <span>Page {pageNumber} of {total}</span>
          <IconButton variant="soft" size="2" aria-label="Next PDF page"
            disabled={pageNumber === total || Boolean(progress)} onClick={() => setPageNumber(pageNumber + 1)}>
            <LuChevronRight />
          </IconButton>
          <label className="pdf-import-include">
            <input type="checkbox" checked={pages?.includes(pageNumber) ?? false}
              disabled={!pages || Boolean(progress)} onChange={togglePreviewedPage} />
            Include page {pageNumber}
          </label>
        </div>
        <label className="pdf-import-range" htmlFor={pageField}>Pages to import</label>
        <TextField.Root id={pageField} value={selection} disabled={Boolean(progress)}
          placeholder="1, 3–5" aria-invalid={!pages} aria-describedby={pageField + "-hint"}
          onChange={(event) => setSelection(event.target.value)} />
        <p id={pageField + "-hint"} className="pdf-import-hint">
          {pages ? 'Enter page numbers or ranges, such as 1, 3-5.' : `Enter valid pages from 1 to ${total}.`}
        </p>
      </>}
      {importError && <p role="alert">{importError}</p>}
      {progress && <p role="status">{progress}</p>}
      <div className="pdf-import-actions">
        <Dialog.Close><Button variant="soft" color="gray">{progress ? 'Stop import' : 'Cancel'}</Button></Dialog.Close>
        {document && <Button disabled={!pages?.length || Boolean(progress)} onClick={addPages}>
          {pages?.length ? `Import ${pages.length} ${pages.length === 1 ? 'page' : 'pages'}` : 'Import pages'}
        </Button>}
      </div>
    </Dialog.Content>
  </Dialog.Root>
}

export function PdfImport({ board, canvas, editor }) {
  const label = 'Import PDF'
  const [toolbar, setToolbar] = useState(null)
  const [file, setFile] = useState(null)
  const input = useRef(null)
  const trigger = useRef(null)
  useLayoutEffect(() => {
    setToolbar(canvas.current?.querySelector('[data-glideboard-role="toolbar-actions"]'))
  }, [canvas, editor])

  if (!toolbar) return null
  return <>
    {createPortal(
      <button ref={trigger} type="button" className="glideboard-toolbar-button pdf-import-trigger"
        title={label} aria-label={label} onClick={() => input.current?.click()}>
        <LuFileText size={16} aria-hidden="true" />
      </button>,
      toolbar,
    )}
    <input ref={input} type="file" accept=".pdf,application/pdf" aria-label="Choose a PDF" hidden
      onChange={(event) => {
        setFile(event.target.files?.[0] ?? null)
        event.target.value = ''
      }} />
    {file && <PdfImportDialog file={file} board={board} editor={editor} close={() => setFile(null)} trigger={trigger} />}
  </>
}
