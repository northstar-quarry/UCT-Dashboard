// A right-click on a stock in a list opens the menu a ticker has everywhere in the app (TickerActions.jsx): its chart and
// research, a flag, a color tag, a watchlist, a note, a price alert. The keyboard's menu key opens it for the stock the list is on.
// `off`: a phone's list, which has a press-and-hold of its own.
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import TickerActionsMenu from '../../../components/TickerActions'

const STOCK = '[data-stock], [data-watch-sym]' // a row here, a row of Charts' list of a past day
const symOf = el => el?.dataset.stock || el?.dataset.watchSym
const WIDE = 220, EDGE = 8

export default function StockMenu({ off = false, className, children }) {
  const [menu, setMenu] = useState(null) // { sym, x, y, body, back }
  const holder = useRef(null)
  const close = useCallback(() => { setMenu(null); menu?.back?.focus({ preventScroll: true }) }, [menu])
  const open = e => {
    if (e.defaultPrevented) return
    const byKey = e.button !== 2 && e.target.getAttribute('aria-activedescendant')
    const row = byKey ? e.target.ownerDocument.getElementById(byKey) : e.target.closest(STOCK)
    const sym = symOf(row)
    if (!sym) return
    e.preventDefault()
    const doc = e.target.ownerDocument, at = byKey && row.getBoundingClientRect()
    setMenu({ sym, x: at ? at.left + 24 : e.clientX, y: at ? at.bottom : e.clientY, body: doc.body, back: e.target.closest('[tabindex]'), byKey: !!byKey })
  }
  // The whole menu is on the page, whatever it opens to (its list picker, its alert): placed by its own height, before it is seen.
  useEffect(() => {
    if (!menu) return undefined
    const box = holder.current.firstElementChild?.firstElementChild, View = menu.body.ownerDocument.defaultView
    if (!box) return undefined
    const fit = () => {
      box.style.left = `${Math.max(EDGE, Math.min(menu.x, View.innerWidth - Math.max(WIDE, box.offsetWidth) - EDGE))}px`
      box.style.top = `${Math.max(EDGE, Math.min(menu.y, View.innerHeight - box.offsetHeight - EDGE))}px`
    }
    fit()
    if (menu.byKey) box.querySelector('button')?.focus()
    const sized = View.ResizeObserver ? new View.ResizeObserver(fit) : null
    sized?.observe(box)
    const key = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close() } }
    View.addEventListener('keydown', key, true)
    return () => { sized?.disconnect(); View.removeEventListener('keydown', key, true) }
  }, [menu, close])
  return (
    <div className={className} onContextMenu={off ? undefined : open}>
      {children}
      {menu && createPortal(<div ref={holder}><TickerActionsMenu key={menu.sym} menu={menu} onClose={close} /></div>, menu.body)}
    </div>
  )
}
