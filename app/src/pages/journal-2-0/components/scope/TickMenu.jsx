// A list to tick more than one thing in (setups, tags): a button that says how many are chosen, and a list that stays open
// while the member ticks. It hangs on <body>, so no card or page edge can cut it, and stays inside the window. `words`: how
// an option is written out.
import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { menusOf } from '../../../../components/chart/menusOf'
import { Tick } from '../../board/panelKit'
import styles from './ScopeBar.module.css'

const WIDTH = 220

// Under its button (or over it, where there is no room), inside the window.
function boxAt(r, count) {
  const room = Math.min(320, count * 36 + 10)
  const top = r.bottom + 4 + room > window.innerHeight - 8 ? Math.max(8, r.top - 4 - room) : r.bottom + 4
  return { left: Math.max(8, Math.min(r.left, window.innerWidth - WIDTH - 8)), top, width: WIDTH }
}

export default function TickMenu({ label, options, chosen, onToggle, empty, words = (o) => o }) {
  const [at, setAt] = useState(null)
  const btn = useRef(null)
  const box = useRef(null)
  const id = useId()
  const open = !!at
  const count = options.length

  useEffect(() => {
    if (!open) return undefined
    const away = (e) => { if (!box.current?.contains(e.target) && !btn.current?.contains(e.target)) setAt(null) }
    const close = () => setAt(null)
    // The page scrolls: the list goes with its button, and closes when that is out of sight.
    const follow = (e) => {
      if (!e.target.contains(btn.current)) return
      const r = btn.current.getBoundingClientRect()
      if (r.bottom < (e.target.getBoundingClientRect?.().top || 0)) setAt(null)
      else setAt((was) => was && { ...was, box: boxAt(r, count) })
    }
    document.addEventListener('pointerdown', away, true)
    window.addEventListener('scroll', follow, true)
    window.addEventListener('resize', close)
    box.current?.querySelector('button')?.focus()
    return () => {
      document.removeEventListener('pointerdown', away, true)
      window.removeEventListener('scroll', follow, true)
      window.removeEventListener('resize', close)
    }
  }, [open, count])

  const toggle = () => setAt(at ? null : { box: boxAt(btn.current.getBoundingClientRect(), count), menus: menusOf(btn.current) })
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setAt(null); btn.current?.focus() }
    if (e.key === 'Tab') setAt(null)
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const all = [...box.current.querySelectorAll('button')]
    all[(all.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus()
  }

  return (
    <>
      <button ref={btn} type="button" className={styles.menuBtn} data-on={chosen.length ? '' : undefined} aria-expanded={open} aria-controls={at ? id : undefined} onClick={toggle}>
        <span className={styles.menuWord}>{label}{chosen.length === 1 ? ` · ${words(chosen[0])}` : chosen.length ? ` · ${chosen.length}` : ''}</span>
        <svg width="9" height="6" viewBox="0 0 9 6" aria-hidden="true"><path d="M1 1l3.5 3.5L8 1" fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>
      </button>
      {at && createPortal(
        <div ref={box} id={id} role="group" aria-label={label} className={styles.ticks} style={at.box} data-menus={at.menus} onKeyDown={onKey}>
          {options.length
            ? options.map((o) => <Tick key={o} name={words(o)} checked={chosen.includes(o)} onChange={() => onToggle(o)} />)
            : <p className={styles.empty}>{empty}</p>}
        </div>, document.body)}
    </>
  )
}
