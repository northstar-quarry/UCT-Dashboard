// The soft keyboard, for the report panel's sheet (Release 2 spec B4): the visual viewport's height and how far its
// bottom sits above the layout viewport's become --vvh and --vv-inset on the sheet's panel, and the panel's class
// (ReportPanel.module.css) keeps it inside both, so Send stays above the keyboard. The WidgetBuilderSheet method,
// reduced: iOS keeps the window's height and shrinks the visual viewport; Android shrinks both, and reads as no inset.
import { useEffect } from 'react'

/** What to write for the viewport as it is now: { height, inset } in whole pixels. Pure given the window. */
export function readViewport(win = typeof window !== 'undefined' ? window : null) {
  if (!win) return { height: 0, inset: 0 }
  const vv = win.visualViewport || null
  const inner = Number(win.innerHeight) || 0
  const height = Math.round(vv ? Number(vv.height) || 0 : inner)
  const inset = vv ? Math.max(0, Math.round(inner - (Number(vv.offsetTop) || 0) - (Number(vv.height) || 0))) : 0
  return { height, inset }
}

/**
 * `ref` is any element inside the sheet; the properties go on the sheet's own panel ([data-sheet-panel]).
 * Does nothing where there is no sheet around it (the desktop card).
 */
export default function useKeyboardInset(ref, active = true) {
  useEffect(() => {
    if (!active || typeof window === 'undefined') return undefined
    const panel = ref.current?.closest?.('[data-sheet-panel]') || null
    if (!panel) return undefined
    const vv = window.visualViewport || null
    const write = () => {
      const { height, inset } = readViewport(window)
      if (height > 0) panel.style.setProperty('--vvh', `${height}px`)
      panel.style.setProperty('--vv-inset', `${inset}px`)
    }
    write()
    vv?.addEventListener('resize', write)
    vv?.addEventListener('scroll', write)
    window.addEventListener('resize', write)
    return () => {
      vv?.removeEventListener('resize', write)
      vv?.removeEventListener('scroll', write)
      window.removeEventListener('resize', write)
      panel.style.removeProperty('--vvh')
      panel.style.removeProperty('--vv-inset')
    }
  }, [ref, active])
}
