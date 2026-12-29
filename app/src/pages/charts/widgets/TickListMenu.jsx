// What a widget shows, as a list of ticks beside it: the Breadth widget's readings, the Indexes card's symbols. A press
// anywhere on a row turns that one on or off, and the list stays open while the member goes through it. It closes on
// Escape (the focus goes back to `opener`) or on a press anywhere else.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import UIcon from '../../../components/ui/UIcon'
import useFollowButton from '../../../hooks/useFollowButton'
import { menusOfPage } from '../../../components/chart/menusOf'
import s from './TickListMenu.module.css'

const GAP = 8
const EDGE = 8
const TALL = 560

/** Beside the widget, on the side that faces the middle of the screen; inside the screen always. */
function placeBeside(host, width) {
  const r = host.getBoundingClientRect()
  const win = host.ownerDocument.defaultView || window      // a widget in a window of its own
  const right = r.right + GAP, left = r.left - GAP - width
  const fits = x => x >= EDGE && x + width <= win.innerWidth - EDGE
  const [first, second] = r.left + r.width / 2 < win.innerWidth / 2 ? [right, left] : [left, right]
  const x = fits(first) ? first : fits(second) ? second : first
  const h = Math.min(Math.round(win.innerHeight * 0.72), TALL)
  return {
    left: Math.round(Math.max(EDGE, Math.min(x, win.innerWidth - width - EDGE))),
    top: Math.round(Math.max(EDGE, Math.min(r.top, win.innerHeight - EDGE - h))),
  }
}

/** `groups`: [{ name, items: [{ key, label }] }]; a group without a name has no heading. `hidden`: the Set of keys that
 *  are off. `hostEl`: the widget. `opener` gets the focus back; `toggler` is a button whose own press closes the list.
 *  `themeVars`: a chart's own dark menu colours, where the menu does not follow the page. */
export default function TickListMenu({ title, groups, hidden, onToggle, onClose, opener = null, toggler = null, hostEl, themeVars = null, width = 300 }) {
  const ref = useRef(null)
  const menus = menusOfPage()   // the Journal's menus wear the member's theme (components/chart/menusOf.js)
  const doc = hostEl?.ownerDocument || document
  const [at, setAt] = useState(null)
  const place = () => setAt(placeBeside(hostEl, width))
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `place` is new every render; the widget and the width are what it stands by
  useLayoutEffect(() => { if (hostEl) place() }, [hostEl, width])
  useFollowButton(true, hostEl, place, onClose)
  const placed = at !== null
  useEffect(() => { if (placed) ref.current?.querySelector('button')?.focus({ preventScroll: true }) }, [placed])
  useEffect(() => {
    const away = (e) => { if (!ref.current?.contains(e.target) && !toggler?.contains(e.target)) onClose() }
    doc.addEventListener('pointerdown', away, true)
    return () => doc.removeEventListener('pointerdown', away, true)
  }, [doc, onClose, toggler])
  const onKey = (e) => {
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); opener?.focus({ preventScroll: true }); onClose(); return }
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    const rows = [...ref.current.querySelectorAll('button')]
    rows[(rows.indexOf(doc.activeElement) + step + rows.length) % rows.length]?.focus()
  }
  return createPortal((
    <div ref={ref} className={s.menu} data-menus={menus} role="menu" aria-label={title} onKeyDown={onKey}
      style={{ ...(menus ? null : themeVars), width, ...(at || { visibility: 'hidden' }) }}>
      <div className={s.head}>{title}</div>
      <div className={s.scroll}>
        {groups.map(g => (
          <div key={g.name || 'all'} role="group" aria-label={g.name || title}>
            {g.name && <div className={s.group}>{g.name}</div>}
            <div className={s.grid}>
              {g.items.map((it) => {
                const on = !hidden.has(it.key)
                return (
                  <button key={it.key} type="button" className={s.row} role="menuitemcheckbox" aria-checked={on}
                    title={on ? `Hide ${it.label}` : `Show ${it.label}`} onClick={() => onToggle(it.key)}>
                    <span className={s.tick} aria-hidden="true">{on && <UIcon name="check" size={11} strokeWidth={2.6} gold={false} />}</span>
                    <span className={s.name}>{it.label}</span>
                  </button>
                )
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  ), doc.body)
}
