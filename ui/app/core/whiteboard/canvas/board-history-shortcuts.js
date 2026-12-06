import { useEffect } from 'react'

function historyAction(event) {
  if (event.defaultPrevented || event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey)) return null
  const key = event.key.toLowerCase()
  // Embedded browsers and some keyboard layouts can report a control character instead of a letter.
  const letter = key === 'z' || key === 'y' ? key : { KeyZ: 'z', KeyY: 'y' }[event.code]
  if (letter === 'z') return event.shiftKey ? 'redo' : 'undo'
  if (letter === 'y' && event.ctrlKey && !event.metaKey && !event.shiftKey) return 'redo'
  return null
}

export function useBoardHistoryShortcuts(editor, canvas, readOnly) {
  useEffect(() => {
    if (!editor || readOnly) return
    function onKeyDown(event) {
      const action = historyAction(event)
      if (!action || editor.editingShapeId.peek()) return
      const host = canvas.current
      if (!host?.getClientRects().length) return
      const { ownerDocument } = host
      const elements = event.composedPath().filter((element) => element instanceof Element)
      const onBoard = elements.includes(host) ||
        elements.some((element) => element.hasAttribute('data-board-history'))
      const onDocument = event.target === ownerDocument.body || event.target === ownerDocument.documentElement
      if (!onBoard && (!onDocument || ownerDocument.querySelectorAll('.beskar-whiteboard').length !== 1)) return
      if (onDocument && ownerDocument.querySelector(
        ':is([role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"])[data-state="open"]:not([data-board-history])',
      )) return
      if (elements.some((element) => element.isContentEditable ||
        element.matches('input, select, textarea, [role="textbox"], [aria-modal="true"], [role="alertdialog"]'))) return
      const boundary = elements.find((element) => element.hasAttribute('data-glideboard-ignore-shortcuts'))
      if (boundary && !boundary.hasAttribute('data-board-history')) return

      // Apply history once, before tool widgets or the embedded editor consume the key.
      event.preventDefault()
      event.stopPropagation()
      editor[action]()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [editor, canvas, readOnly])
}
