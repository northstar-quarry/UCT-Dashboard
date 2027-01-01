// One button that opens a short list of actions, written out in words. Drawn in the document that holds the button (a
// widget's own window has its own document), under the button's right edge, kept on screen.
// `items`: { label, name?, icon, run(button), danger?, off?, line?, on?, tick? }; `line` draws a rule above the item. `on`
// (true or false) makes it one of a choice, `tick` something that is on or off by itself: both show a tick when they are.
// `foot`: words under the rows, for something the menu holds back and why. Choosing a row gives the focus back to the
// button first, so a window that the row opens returns it there when it closes.
// `openRef`: given a function that opens the same list from another button, under that one.
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import UIcon from '../../../components/ui/UIcon'
import useFollowButton from '../../../hooks/useFollowButton'
import s from './Board.module.css'

export default function MenuButton({ label, menuLabel = label, title = 'More', items, className = s.wBtn, icon = 'more', size = 15, testId = 'widget-menu', buttonRef = null, openRef = null, children = null, buttonProps = null, foot = null }) {
  const [at, setAt] = useState(null)
  const own = useRef(null)
  const btn = buttonRef || own
  const from = useRef(null)      // the button the list hangs on
  const menu = useRef(null)
  const open = !!at
  const place = () => {
    const el = from.current
    if (!el) return
    const r = el.getBoundingClientRect()
    const win = el.ownerDocument.defaultView || window
    const [wide, tall] = [menu.current?.offsetWidth || 0, menu.current?.offsetHeight || 0]
    const next = {
      top: Math.round(Math.max(8, Math.min(r.bottom + 4, win.innerHeight - 8 - tall))),
      right: Math.round(Math.max(8, Math.min(win.innerWidth - r.right, win.innerWidth - 8 - wide))),
    }
    setAt((was) => (was && was.top === next.top && was.right === next.right ? was : { ...next, body: el.ownerDocument.body }))
  }
  // Its size is known once it is drawn, and changes with the rows: a long one is moved up until its end shows.
  useLayoutEffect(() => { if (open) place() }, [open, items.length])
  useFollowButton(open, from, place, () => setAt(null))
  useEffect(() => {
    if (!open) return undefined
    const doc = from.current?.ownerDocument || document
    const away = (e) => { if (!menu.current?.contains(e.target) && !from.current?.contains(e.target)) setAt(null) }
    doc.addEventListener('pointerdown', away, true)
    menu.current?.querySelector('[role^="menuitem"]:not([disabled])')?.focus()
    return () => doc.removeEventListener('pointerdown', away, true)
  }, [open])
  const press = (el) => {
    if (open) { setAt(null); return }
    from.current = el || btn.current
    place()
  }
  useImperativeHandle(openRef, () => press)
  if (!items.length) return null
  const close = (refocus) => { setAt(null); if (refocus) from.current?.focus() }
  const onKey = (e) => {
    const all = [...menu.current.querySelectorAll('[role^="menuitem"]:not([disabled])')]
    const i = all.indexOf(e.target.ownerDocument.activeElement)
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); close(true) }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus()
    }
  }
  // The sign before a row: its tick, or its picture. A list in which no row has one keeps no place for it.
  const sign = it => (it.on ?? it.tick ?? true) && (it.on || it.tick ? 'check' : it.icon)
  const signs = items.some(it => it.icon || it.on !== undefined || it.tick !== undefined)
  return (
    <>
      <button ref={btn} type="button" className={className} aria-label={label} title={title} aria-haspopup="menu" aria-expanded={open}
        data-open={open ? '' : undefined} onClick={e => press(e.currentTarget)} {...(buttonProps || {})}><UIcon name={icon} size={size} gold={false} />{children}</button>
      {at && createPortal(
        <div ref={menu} className={s.wMenu} data-testid={testId} style={{ top: at.top, right: at.right }} onKeyDown={onKey}>
          <div role="menu" aria-label={menuLabel} className={s.wMenuRows}>{items.map(it => (
            <button key={it.label} type="button" role={it.on !== undefined ? 'menuitemradio' : it.tick !== undefined ? 'menuitemcheckbox' : 'menuitem'} aria-checked={it.on ?? it.tick} className={s.wMenuItem} aria-label={it.name} disabled={it.off} data-line={it.line ? '' : undefined} data-danger={it.danger ? '' : undefined}
              onClick={() => { const el = from.current; close(true); it.run(el) }}>
              {signs && <span className={s.wMenuIcon}>{sign(it) && <UIcon name={sign(it)} size={14} gold={false} />}</span>}<span>{it.label}</span>
            </button>
          ))}</div>
          {foot && <div className={s.wMenuFoot}>{foot}</div>}
        </div>, at.body)}
    </>
  )
}
