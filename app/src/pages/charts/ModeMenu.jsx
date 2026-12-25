// app/src/pages/charts/ModeMenu.jsx
//
// Top-bar option E (owner 2026-12-21): the charts page has two MODES, and the open one is the
// title at the start of the top bar ("Workspace ▾" / "Multi Chart ▾"). The menu switches between
// them. It replaces the Layout Dock's permanent "Multi chart" tab, so the tabs after it belong to
// the open mode only.
//
// Escape and an outside press close the menu. Escape is element-scoped (TERM-063: no new document
// key listener outside the shortcut registry): the menu takes focus when it opens.
import { useEffect, useRef, useState } from 'react'
import UIcon from '../../components/ui/UIcon'
import GridGlyph from './grid/GridGlyph'
import styles from './ModeMenu.module.css'

const MODES = [
  { key: 'workspace', name: 'Workspace', hint: 'Widgets', desc: 'Your layouts of widgets: charts, watchlists, scanners.' },
  { key: 'grid', name: 'Multi Chart', hint: 'Chart grid', desc: 'A grid of charts. Peer fill loads a ticker’s related stocks; Scan pages through any list.' },
]

function WorkspaceGlyph({ size = 15 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <rect x="3" y="3" width="11" height="18" rx="1" /><rect x="17" y="3" width="4" height="8" rx="1" /><rect x="17" y="14" width="4" height="7" rx="1" />
    </svg>
  )
}

export default function ModeMenu({ gridMode, onWorkspace, onMultiChart, onOpenMenu }) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef(null)
  const btnRef = useRef(null)
  const menuRef = useRef(null)
  const current = gridMode ? MODES[1] : MODES[0]

  useEffect(() => {
    if (!open) return undefined
    menuRef.current?.focus({ preventScroll: true })
    const doc = rootRef.current?.ownerDocument || document
    const onDown = (e) => { if (!rootRef.current?.contains(e.target)) setOpen(false) }
    doc.addEventListener('mousedown', onDown, true)
    return () => doc.removeEventListener('mousedown', onDown, true)
  }, [open])

  const pick = (key) => {
    setOpen(false)
    if (key === 'grid' && !gridMode) onMultiChart?.()
    if (key === 'workspace' && gridMode) onWorkspace?.()
  }

  return (
    <div className={styles.root} ref={rootRef}>
      <button
        ref={btnRef}
        type="button"
        className={styles.title}
        data-guide="workspace.modeMenu"
        data-testid="workspace-mode-menu"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Mode: ${current.name}`}
        title="Switch between Workspace and Multi Chart"
        onClick={() => { const n = !open; if (n) onOpenMenu?.(); setOpen(n) }}
      >
        <span className={styles.titleIcon} aria-hidden="true">{gridMode ? <GridGlyph size={15} /> : <WorkspaceGlyph />}</span>
        <span className={styles.titleText}>{current.name}</span>
        <UIcon name="chevronDown" size={13} gold={false} />
      </button>
      {open && (
        <div
          ref={menuRef}
          className={styles.menu}
          role="menu"
          aria-label="Mode"
          tabIndex={-1}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); btnRef.current?.focus() } }}
        >
          {MODES.map(m => {
            const on = m.key === current.key
            return (
              <button
                key={m.key}
                type="button"
                role="menuitemradio"
                aria-checked={on}
                className={`${styles.opt} ${on ? styles.optOn : ''}`}
                data-guide={`workspace.mode.${m.key}`}
                onClick={() => pick(m.key)}
                title={m.desc}
              >
                <span className={styles.optIcon}>{m.key === 'grid' ? <GridGlyph size={15} /> : <WorkspaceGlyph />}</span>
                {/* Owner 2026-12-23 ("feels huge"): one line per mode; the full description is the row's tooltip. */}
                <span className={styles.optName}>{m.name}</span>
                <span className={styles.optDesc}>{m.hint}</span>
                {on && <span className={styles.optCheck}><UIcon name="check" size={13} gold={false} /></span>}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
