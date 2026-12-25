// app/src/pages/charts/grid/GridTabs.jsx
//
// Top-bar option E (owner 2026-12-21): in Multi Chart the tabs after the mode title are the member's SAVED GRIDS, the
// same way Workspace's tabs are its layouts. A saved grid is its setup (size, tickers, timeframes, sync choices,
// Peer fill) — `gridTemplateLayout` — stored on the same /api/charts/layouts service with
// `kind: 'multichart'`, so the UCT Agent's saved grids and these tabs are one list.
//
//   tab        open that grid
//   ＋         save the board as a new grid (inline name)
//   ▾          save changes to the open grid · save as new · delete · prebuilt grids
//
// The open grid's tab carries a small dot while the board differs from what was saved.
// Escape and an outside press close the menu; Escape is element-scoped (TERM-063).
import { useEffect, useMemo, useRef, useState } from 'react'
import UIcon from '../../../components/ui/UIcon'
import { gridTemplateLayout } from './gridLayouts'
import styles from './GridTabs.module.css'

const isGrid = (t) => t?.layout?.kind === 'multichart'
// What a saved grid and the live board are compared on (the dirty dot): size, tickers, timeframes, the group, and each setup switch the SAVED grid recorded (an older save has none, so they never count).
const SETUP_KEYS = ['syncCrosshair', 'syncTimeRange', 'syncInterval', 'groupsMode']
function sig(l, keysFrom = l) {
  const cells = (l?.cells || []).map(c => [c.sym || null, c.tf || null])
  const out = { layout: l?.layout || null, cells, group: l?.group?.name ?? l?.group ?? null }
  for (const k of SETUP_KEYS) if (typeof keysFrom?.[k] === 'boolean') out[k] = !!l?.[k]
  try { return JSON.stringify(out) } catch { return '' }
}

export default function GridTabs({ mc, myLayouts = [], globalLayouts = [], saveLayout, deleteLayout, activeId, setActiveId, onBeforeMenu }) {
  const mine = useMemo(() => myLayouts.filter(isGrid), [myLayouts])
  const prebuilt = useMemo(() => globalLayouts.filter(isGrid), [globalLayouts])
  const active = useMemo(() => [...mine, ...prebuilt].find(t => String(t.id) === String(activeId)) || null, [mine, prebuilt, activeId])
  const dirty = !!active && sig(gridTemplateLayout(mc.state), active.layout) !== sig(active.layout)

  const [naming, setNaming] = useState(false)
  const [name, setName] = useState('')
  const [err, setErr] = useState('')
  const [menuOpen, setMenuOpen] = useState(false)
  const [confirmDel, setConfirmDel] = useState(false)
  const rootRef = useRef(null)
  const menuRef = useRef(null)
  const menuBtnRef = useRef(null)

  useEffect(() => {
    if (!menuOpen) return undefined
    menuRef.current?.focus({ preventScroll: true })
    const doc = rootRef.current?.ownerDocument || document
    const onDown = (e) => { if (!rootRef.current?.contains(e.target)) { setMenuOpen(false); setConfirmDel(false) } }
    doc.addEventListener('mousedown', onDown, true)
    return () => doc.removeEventListener('mousedown', onDown, true)
  }, [menuOpen])

  const open = (t) => { mc.applyGridTemplate(t); setActiveId(t.id); setMenuOpen(false) }

  const saveNew = async () => {
    const n = name.trim()
    if (!n) { setNaming(false); return }
    try {
      const saved = await saveLayout({ name: n, layout: gridTemplateLayout(mc.state), groups: null, scope: 'user', createOnly: true })
      if (saved?.id != null) setActiveId(saved.id)
      setNaming(false); setName(''); setErr('')
    } catch (e) {
      setErr(/409|exists/i.test(String(e?.message || e)) ? 'A grid with that name already exists' : 'Couldn’t save — try again')
    }
  }
  const saveActive = async () => {
    if (!active || active.scope === 'global') return
    setMenuOpen(false)
    try { await saveLayout({ name: active.name, layout: gridTemplateLayout(mc.state), groups: null, scope: 'user' }) } catch { /* the list keeps the last saved copy */ }
  }
  const removeActive = async () => {
    if (!active) return
    setMenuOpen(false); setConfirmDel(false)
    const id = active.id
    setActiveId(null)
    try { await deleteLayout(id) } catch { /* restored by the optimistic rollback */ }
  }
  const startNaming = () => { onBeforeMenu?.(); setMenuOpen(false); setErr(''); setName(''); setNaming(true) }

  return (
    <div className={styles.root} ref={rootRef} role="toolbar" aria-label="Saved grids" data-guide="multiChart.gridTabs">
      <div className={styles.lane}>
        {mine.length === 0 && !naming && (
          <span className={`${styles.tab} ${styles.tabActive} ${styles.tabGhost}`} title="This grid isn’t saved yet. ＋ saves it.">Unsaved grid</span>
        )}
        {mine.map(t => {
          const on = String(t.id) === String(activeId)
          return (
            <button
              key={t.id}
              type="button"
              className={`${styles.tab} ${on ? styles.tabActive : ''}`}
              aria-current={on ? 'true' : undefined}
              title={t.name}
              onClick={() => { onBeforeMenu?.(); if (!on) open(t) }}
            >
              <span className={styles.label}>{t.name}</span>
              {on && dirty && <span className={styles.dirty} title="Changed since it was saved" aria-label="unsaved changes" />}
            </button>
          )
        })}
        {active && active.scope === 'global' && (
          <span className={`${styles.tab} ${styles.tabActive}`} title={`${active.name} (prebuilt)`}>
            <span className={styles.label}>{active.name}</span>
            <UIcon name="lock" size={11} gold={false} className={styles.lock} />
          </span>
        )}
        {naming && (
          <span className={styles.nameWrap}>
            <input
              className={styles.nameInput}
              autoFocus
              aria-label="Name this grid"
              placeholder="Name this grid"
              maxLength={60}
              value={name}
              onChange={(e) => { setName(e.target.value); setErr('') }}
              onKeyDown={(e) => { if (e.key === 'Enter') saveNew(); if (e.key === 'Escape') { e.stopPropagation(); setNaming(false) } }}
              onBlur={() => { if (!name.trim()) setNaming(false) }}
            />
            {err && <span className={styles.err} role="alert">{err}</span>}
          </span>
        )}
      </div>
      <button type="button" className={styles.ctl} aria-label="Save this board as a new grid" title="Save this board as a new grid" data-guide="multiChart.saveGrid" onClick={startNaming}>
        <UIcon name="plus" size={14} gold={false} />
      </button>
      <span className={styles.menuWrap}>
        <button
          ref={menuBtnRef}
          type="button"
          className={styles.ctl}
          aria-label="Grids menu"
          title="Save, delete and prebuilt grids"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          data-guide="multiChart.gridsMenu"
          onClick={() => { const n = !menuOpen; if (n) onBeforeMenu?.(); setConfirmDel(false); setMenuOpen(n) }}
        ><UIcon name="chevronDown" size={13} gold={false} /></button>
        {menuOpen && (
          <div
            ref={menuRef}
            className={styles.menu}
            role="menu"
            tabIndex={-1}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setMenuOpen(false); menuBtnRef.current?.focus() } }}
          >
            {active && active.scope !== 'global' && (
              <button type="button" role="menuitem" className={styles.item} disabled={!dirty} onClick={saveActive}>
                <UIcon name="save" size={14} gold={false} /><span>{dirty ? `Save changes to “${active.name}”` : `“${active.name}” is saved`}</span>
              </button>
            )}
            <button type="button" role="menuitem" className={styles.item} onClick={startNaming}>
              <UIcon name="plus" size={14} gold={false} /><span>Save as new grid…</span>
            </button>
            {active && active.scope !== 'global' && (
              confirmDel ? (
                <button type="button" role="menuitem" className={`${styles.item} ${styles.danger}`} onClick={removeActive}>
                  <UIcon name="warning" size={14} gold={false} /><span>Click again to delete “{active.name}”</span>
                </button>
              ) : (
                <button type="button" role="menuitem" className={styles.item} onClick={() => setConfirmDel(true)}>
                  <UIcon name="noEntry" size={14} gold={false} /><span>Delete “{active.name}”</span>
                </button>
              )
            )}
            {prebuilt.length > 0 && <>
              <div className={styles.sep} />
              <div className={styles.section}>Prebuilt grids</div>
              {prebuilt.map(t => (
                <button key={t.id} type="button" role="menuitem" className={styles.item} onClick={() => open(t)}>
                  <UIcon name="board" size={14} gold={false} /><span>{t.name}</span>
                </button>
              ))}
            </>}
          </div>
        )}
      </span>
    </div>
  )
}
