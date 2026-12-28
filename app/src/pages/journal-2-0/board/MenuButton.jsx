// One button that opens a short list of actions, written out in words. Drawn in the document that holds the button (a
// widget's own window has its own document), under the button's right edge, kept on screen.
// `items`: { label, name?, icon, run(button), danger?, off?, line?, on?, tick? }; `line` draws a rule above the item. `on`
// (true or false) makes it one of a choice, `tick` something that is on or off by itself: both show a tick when they are.
// `foot`: words under the rows, for something the menu holds back and why. Choosing a row gives the focus back to the
// button first, so a window that the row opens returns it there when it closes.
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import UIcon from '../../../components/ui/UIcon'
import s from './Board.module.css'

export default function MenuButton({ label, menuLabel = label, title = 'More', items, className = s.wBtn, icon = 'more', size = 15, testId = 'widget-menu', buttonRef = null, children = null, buttonProps = null, foot = null }) {
  const [at, setAt] = useState(null)
  const own = useRef(null)
  const btn = buttonRef || own
  const menu = useRef(null)
  useEffect(() => {
    if (!at) return undefined
    const doc = btn.current?.ownerDocument || document
    const away = (e) => { if (!menu.current?.contains(e.target) && !btn.current?.contains(e.target)) setAt(null) }
    doc.addEventListener('pointerdown', away, true)
    menu.current?.querySelector('[role^="menuitem"]:not([disabled])')?.focus()
    return () => doc.removeEventListener('pointerdown', away, true)
  }, [at, btn])
  if (!items.length) return null
  const close = (refocus) => { setAt(null); if (refocus) btn.current?.focus() }
  const open = () => {
    const r = btn.current.getBoundingClientRect()
    const win = btn.current.ownerDocument.defaultView || window
    const row = win.innerWidth <= 1024 ? 44 : 34
    setAt({ top: Math.max(8, Math.min(r.bottom + 4, win.innerHeight - 16 - items.length * row - (foot ? 72 : 0))), right: Math.max(8, win.innerWidth - r.right), body: btn.current.ownerDocument.body })
  }
  const onKey = (e) => {
    const all = [...menu.current.querySelectorAll('[role^="menuitem"]:not([disabled])')]
    const i = all.indexOf(e.target.ownerDocument.activeElement)
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); close(true) }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus()
    }
  }
  return (
    <>
      <button ref={btn} type="button" className={className} aria-label={label} title={title} aria-haspopup="menu" aria-expanded={!!at}
        data-open={at ? '' : undefined} onClick={() => (at ? close(false) : open())} {...(buttonProps || {})}><UIcon name={icon} size={size} gold={false} />{children}</button>
      {at && createPortal(
        <div ref={menu} className={s.wMenu} data-testid={testId} style={{ top: at.top, right: at.right }} onKeyDown={onKey}>
          <div role="menu" aria-label={menuLabel} className={s.wMenuRows}>{items.map(it => (
            <button key={it.label} type="button" role={it.on !== undefined ? 'menuitemradio' : it.tick !== undefined ? 'menuitemcheckbox' : 'menuitem'} aria-checked={it.on ?? it.tick} className={s.wMenuItem} aria-label={it.name} disabled={it.off} data-line={it.line ? '' : undefined} data-danger={it.danger ? '' : undefined}
              onClick={() => { const el = btn.current; close(true); it.run(el) }}>
              <span className={s.wMenuIcon}>{(it.on ?? it.tick ?? true) && <UIcon name={it.on || it.tick ? 'check' : it.icon} size={14} gold={false} />}</span><span>{it.label}</span>
            </button>
          ))}</div>
          {foot && <div className={s.wMenuFoot}>{foot}</div>}
        </div>, at.body)}
    </>
  )
}
