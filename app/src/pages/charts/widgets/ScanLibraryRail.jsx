import { useEffect, useState } from 'react'
import UIcon from '../../../components/ui/UIcon'
import { RailMenu } from './LibraryRail'
import {
  SCAN_TABS, useScanLibrary, minePick,
  createScan, updateScan, deleteScan, refreshScanLibrary,
} from './scanLibrary'
import styles from './LibraryRail.module.css'

// The Scanner widget's library rail (owner 11-28, design A): the watchlist rail's twin —
// Prebuilt · Community · My scans as underline tabs, a search, then every scan (Prebuilt
// grouped). One click opens a scan. "New scan" opens the builder in the pane beside it.
// Each of the member's own scans has a ⋯ menu (Edit criteria, Rename, Duplicate, Share with
// community / Make private, Delete); a prebuilt or community scan offers "Copy to My scans".
export default function ScanLibraryRail({ currentKey, tab: tabProp = 'prebuilt', onTab = null, onPick, onNew, onEdit, overlay = false, closing = false }) {
  const [tabState, setTabState] = useState(tabProp || 'prebuilt')
  const tab = tabProp || tabState
  const setTab = (t) => { setTabState(t); onTab?.(t) }
  const [q, setQ] = useState('')
  const lib = useScanLibrary(q)

  const [note, setNote] = useState(null)
  useEffect(() => {
    if (!note) return undefined
    const t = setTimeout(() => setNote(null), 2600)
    return () => clearTimeout(t)
  }, [note])

  const [menu, setMenu] = useState(null)        // { sel, own, x, y }
  const [renaming, setRenaming] = useState(null) // { key, id, value, original }
  const [confirmDelete, setConfirmDelete] = useState(false)
  const closeMenu = () => { setMenu(null); setConfirmDelete(false) }
  const run = async (fn, okNote) => {
    closeMenu()
    try { await fn(); if (okNote) setNote(okNote) } catch { setNote('That did not work. Try again.') }
  }
  const commitRename = async () => {
    const r = renaming
    setRenaming(null)
    const name = String(r?.value || '').trim()
    if (!r || !name || name === r.original) return
    try {
      await updateScan(r.id, { name })
      await refreshScanLibrary()
      if (r.key === currentKey) onPick?.({ ...r.sel, name })
    } catch { setNote('Could not rename that scan.') }
  }

  const item = (sel, { own = false, count = null } = {}) => {
    if (renaming && renaming.key === sel.key) {
      return (
        <form key={sel.key} className={styles.editRow} onSubmit={(e) => { e.preventDefault(); commitRename() }}>
          <input
            autoFocus
            aria-label={`Rename ${sel.name}`}
            value={renaming.value}
            maxLength={60}
            onChange={(e) => setRenaming({ ...renaming, value: e.target.value })}
            onKeyDown={(e) => { if (e.key === 'Escape') setRenaming(null) }}
            onBlur={commitRename}
          />
        </form>
      )
    }
    const on = sel.key === currentKey
    return (
      <div key={sel.key} data-chrome-row="" className={`${styles.row} ${styles.rowOwn}`}>
        <button
          type="button"
          className={`${styles.item}${on ? ' ' + styles.itemOn : ''}`}
          aria-current={on ? 'true' : undefined}
          title={sel.hint || sel.name}
          onClick={() => { if (!on) onPick?.(sel) }}
        >
          <span className={styles.itemName}>{sel.name}</span>
          {count != null && <span className={styles.itemCount}>{count}</span>}
        </button>
        <button
          type="button"
          className={`${styles.rowMenuBtn}${menu?.sel.key === sel.key ? ' ' + styles.rowMenuBtnOn : ''}`}
          aria-label={`Options for ${sel.name}`}
          aria-haspopup="menu"
          aria-expanded={menu?.sel.key === sel.key}
          title="Scan options"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            setConfirmDelete(false)
            setMenu(menu?.sel.key === sel.key ? null : { sel, own, name: sel.name, x: r.right, y: r.bottom + 4 })
          }}
        ><UIcon name="more" size={14} gold={false} /></button>
      </div>
    )
  }

  let body
  if (tab === 'prebuilt') {
    body = lib.prebuiltGroups.length
      ? lib.prebuiltGroups.map((g) => (
        <div key={g.name} className={styles.group}>
          <div className={styles.groupHead}><span>{g.name}</span><span className={styles.groupCount}>{g.items.length}</span></div>
          {g.items.map((s) => item(s))}
        </div>
      ))
      : <div className={styles.empty}>{q ? 'No matches.' : (lib.loaded ? 'No prebuilt scans.' : 'Loading…')}</div>
  } else if (tab === 'community') {
    body = lib.community.length
      ? <div className={styles.group}><div className={styles.groupHead}><span>Shared by members</span><span className={styles.groupCount}>{lib.community.length}</span></div>{lib.community.map((s) => item(s))}</div>
      : <div className={styles.empty}>{q ? 'No matches.' : 'No shared scans yet. Share one of yours from its ⋯ menu.'}</div>
  } else {
    body = (
      <div className={styles.group}>
        <div className={styles.groupHead}><span>Your scans</span><span className={styles.groupCount}>{lib.mine.length}</span></div>
        {lib.mine.map((s) => item(s, { own: true }))}
        {!lib.mine.length && <div className={styles.empty}>{q ? 'No matches.' : 'No scans of your own yet.'}</div>}
      </div>
    )
  }

  const m = menu
  return (
    <nav className={`${styles.rail}${overlay ? ' ' + styles.overlay : ''}${closing ? ' ' + styles.overlayOut : ''}`} aria-label="Scan library" data-shot-exclude="" data-guide="scanner.library">
      <div className={styles.seg} data-chrome="subrow" role="tablist" aria-label="Library">
        {SCAN_TABS.map((t) => (
          <button key={t.key} type="button" role="tab" aria-selected={tab === t.key}
            className={`${styles.segBtn}${tab === t.key ? ' ' + styles.segOn : ''}`}
            onClick={() => setTab(t.key)}>{t.label}</button>
        ))}
      </div>
      <label className={styles.find} data-chrome="search">
        <UIcon name="search" size={12} gold={false} />
        <input placeholder="Find a scan…" aria-label="Find a scan" value={q} onChange={(e) => setQ(e.target.value)} />
      </label>
      <div className={styles.scroll}>{body}</div>
      <div className={styles.scanFoot} data-chrome="footer">
        <button type="button" className={styles.newScan} data-guide="scanner.newScan" onClick={() => onNew?.()}>
          <UIcon name="plus" size={13} gold={false} /> New scan
        </button>
      </div>
      {note && <div className={styles.note} role="status">{note}</div>}
      {m && (
        <RailMenu menu={m} onClose={closeMenu}>
          {m.own ? (
            <>
              <button type="button" role="menuitem" className={styles.menuItem} onClick={() => { closeMenu(); onEdit?.(m.sel) }}>
                <UIcon name="sliders" size={14} gold={false} /> Edit criteria
              </button>
              <button type="button" role="menuitem" className={styles.menuItem}
                onClick={() => { setRenaming({ key: m.sel.key, id: m.sel.id, sel: m.sel, value: m.sel.name, original: m.sel.name }); closeMenu() }}>
                <UIcon name="edit" size={14} gold={false} /> Rename
              </button>
              <button type="button" role="menuitem" className={styles.menuItem}
                onClick={() => run(async () => {
                  const copy = await createScan(`${m.sel.name} copy`, m.sel.spec)
                  await refreshScanLibrary()
                  onPick?.(minePick(copy))
                }, 'Duplicated.')}>
                <UIcon name="copy" size={14} gold={false} /> Duplicate
              </button>
              <button type="button" role="menuitem" className={styles.menuItem}
                onClick={() => run(async () => {
                  await updateScan(m.sel.id, { is_public: !m.sel.isPublic })
                  await refreshScanLibrary()
                }, m.sel.isPublic ? 'Now private.' : 'Shared with the community.')}>
                <UIcon name="community" size={14} gold={false} /> {m.sel.isPublic ? 'Make private' : 'Share with community'}
              </button>
              <button type="button" role="menuitem" className={`${styles.menuItem} ${styles.menuDanger}`}
                onClick={() => {
                  if (!confirmDelete) { setConfirmDelete(true); return }
                  run(async () => {
                    await deleteScan(m.sel.id)
                    await refreshScanLibrary()
                    if (m.sel.key === currentKey) onPick?.(null)
                  }, 'Scan deleted.')
                }}>
                <UIcon name="trash" size={14} gold={false} /> {confirmDelete ? 'Click again to delete' : 'Delete'}
              </button>
            </>
          ) : (
            <>
              {m.sel.spec && (
                <button type="button" role="menuitem" className={styles.menuItem}
                  onClick={() => { closeMenu(); onEdit?.({ ...m.sel, copy: true }) }}>
                  <UIcon name="sliders" size={14} gold={false} /> Copy and edit criteria
                </button>
              )}
              {m.sel.spec && (
                <button type="button" role="menuitem" className={styles.menuItem}
                  onClick={() => run(async () => {
                    const copy = await createScan(m.sel.name, m.sel.spec)
                    await refreshScanLibrary()
                    setTab('mine')
                    onPick?.(minePick(copy))
                  }, 'Saved to My scans.')}>
                  <UIcon name="copy" size={14} gold={false} /> Copy to My scans
                </button>
              )}
              {!m.sel.spec && <div className={styles.menuNote}>A live UCT scan. Its criteria are fixed.</div>}
            </>
          )}
        </RailMenu>
      )}
    </nav>
  )
}
