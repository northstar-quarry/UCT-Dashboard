// The top bar's menus, drawn as the Charts page's are: Layouts (every board, and the ready-made ones),
// Add widget (one click puts it on the board) and Tools.
import { useEffect, useMemo, useRef, useState } from 'react'
import UIcon from '../../../components/ui/UIcon'
import { menuGroups } from '../../../widgets/registry'
import { boardRefusalSentence } from '../../charts/boardBound'
import styles from '../../charts/ChartsWorkspace.module.css'
import { MAX_BOARDS, MAX_WIDGETS } from './boardModel'
import { MENU_TYPES, isScreenerType, typeMeta, typeName } from './widgetTypes'

// A top-bar button and the menu under it. Closes on Escape, a click elsewhere, or when `children`
// (given `close`) says so.
export function BarMenu({ trigger, label, triggerClass, menuClass = '', open, setOpen, children, guide }) {
  const box = useRef(null), btn = useRef(null)
  useEffect(() => {
    if (!open) return undefined
    const away = e => { if (!box.current?.contains(e.target)) setOpen(false) }
    document.addEventListener('pointerdown', away)
    return () => document.removeEventListener('pointerdown', away)
  }, [open, setOpen])
  const onKeyDown = e => {
    if (!open) return
    if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); btn.current?.focus(); return }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const items = [...box.current.querySelectorAll('[data-bar-menu] button:not([disabled])')]
    if (!items.length) return
    e.preventDefault()
    items[(items.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus()
  }
  return (
    <div ref={box} className={styles.toolbarBtnGroup} style={{ position: 'relative' }} onKeyDown={onKeyDown}>
      <button ref={btn} type="button" className={triggerClass} aria-haspopup="menu" aria-expanded={open} aria-label={label} data-guide={guide} onClick={() => setOpen(!open)}>{trigger}</button>
      {open && <div className={`${styles.addMenu} ${menuClass} ${styles.tbMenu}`} data-bar-menu="" role="group" aria-label={label}>{children(() => setOpen(false))}</div>}
    </div>
  )
}

export function BarItem({ icon, label, hint, on = false, disabled = false, onClick }) {
  return (
    <button type="button" className={styles.addMenuItem} disabled={disabled} onClick={onClick}>
      <span className={styles.tbGlyph} aria-hidden="true">{icon && <UIcon name={icon} size={15} gold={false} />}</span>
      <span className={styles.tbLbl}>{label}{hint && <span className={styles.tbHint}>{hint}</span>}</span>
      {on && <span className={styles.tbCheck}><UIcon name="check" size={13} gold={false} /><span className="sr-only">{on === true ? 'open now' : on}</span></span>}
    </button>
  )
}

// The second press deletes. It forgets the first when the menu closes.
function DeleteItem({ disabled, onDelete }) {
  const [sure, setSure] = useState(false)
  return <BarItem icon="trash" label={sure ? 'Delete this board?' : 'Delete'} disabled={disabled} onClick={sure ? onDelete : () => setSure(true)} />
}
const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })

export function LayoutsMenu({ workspace, api, presets, onPick, onRename, onNew }) {
  const [open, setOpen] = useState(false)
  const { boards, board, canUndo, deleted } = workspace
  const full = boards.length >= MAX_BOARDS
  return (
    <BarMenu open={open} setOpen={setOpen} label={`Layouts, ${board.name}`} triggerClass={styles.tbTabList} guide="screener.layouts"
      trigger={<UIcon name="chevronDown" size={15} gold={false} />}>
      {close => {
        const run = fn => () => { fn(); close() }
        return <>
          <div className={styles.addMenuGroupLabel}>Your boards</div>
          {boards.map(b => <BarItem key={b.id} label={b.name} on={b.id === board.id} onClick={run(() => onPick(b.id))} />)}
          <div className={styles.addMenuGroupLabel}>Start from</div>
          {presets.map(p => <BarItem key={p.id} icon="board" label={p.name} hint={p.blurb} disabled={full} onClick={run(() => api.addPresetBoard(p))} />)}
          <BarItem icon="plus" label="Blank board" disabled={full} onClick={run(onNew)} />
          <div className={styles.addMenuGroupLabel}>This board</div>
          <BarItem icon="refresh" label="Undo the last change" disabled={!canUndo} onClick={run(api.undo)} />
          <BarItem icon="columns" label="Fill the empty space" disabled={!board.widgets.length} onClick={run(api.tidyBoard)} />
          {board.preset && <BarItem icon="refresh" label="Back to how it started" disabled={!board.changed} onClick={run(() => api.resetBoard(board.id))} />}
          <BarItem icon="edit" label="Rename" onClick={run(() => onRename(board.id))} />
          <BarItem icon="copy" label="Duplicate" disabled={full} onClick={run(() => api.duplicateBoard(board.id))} />
          <DeleteItem disabled={boards.length <= 1} onDelete={run(() => api.deleteBoard(board.id))} />
          {deleted.length > 0 && <div className={styles.addMenuGroupLabel}>Recently deleted</div>}
          {deleted.map(d => <BarItem key={d.board.id} icon="clock" label={`Bring back ${d.board.name}`} hint={d.at ? DAY.format(d.at) : undefined} disabled={full} onClick={run(() => api.restoreBoard(d.board.id))} />)}
        </>
      }}
    </BarMenu>
  )
}

export function AddWidgetMenu({ widgets, onAdd, open, setOpen }) {
  const [hover, setHover] = useState(null)
  const groups = useMemo(() => {
    const own = MENU_TYPES.filter(isScreenerType), rest = new Set(MENU_TYPES.filter(t => !isScreenerType(t)))
    const charts = menuGroups('workspace').map(g => ({ ...g, items: g.items.filter(t => rest.delete(t)) })).filter(g => g.items.length)
    return [{ key: 'screener', label: 'Screener', items: own }, ...charts, ...(rest.size ? [{ key: 'more', label: 'Selected stock', items: [...rest] }] : [])]
  }, [])
  const count = {}
  for (const w of widgets) for (const t of [w, ...(w.wtabs || [])]) count[t.type] = (count[t.type] || 0) + 1
  const room = widgets.length < MAX_WIDGETS
  return (
    <BarMenu open={open} setOpen={o => { setHover(null); setOpen(o) }} label="Add widget" triggerClass={styles.tbPrim} menuClass={styles.wAddMenu} guide="screener.addWidget"
      trigger={<><UIcon name="plus" size={13} gold />Add widget</>}>
      {close => <>
        {!room && <div className={styles.boardBoundNote} role="note">{boardRefusalSentence(widgets.length + 1)}</div>}
        <div className={styles.wPickScroll}>
          {groups.map(g => (
            <div key={g.key} className={styles.wAddGroup}>
              <div className={styles.addMenuGroupLabel}>{g.label}</div>
              <div className={styles.wAddGrid}>
                {g.items.map(t => (
                  <button key={t} type="button" className={styles.wAddChip} data-add-widget={t} disabled={!room} title={typeMeta(t).blurb || typeName(t)}
                    onMouseEnter={() => setHover(t)} onFocus={() => setHover(t)} onClick={() => { onAdd(t); close() }}>
                    <UIcon name={typeMeta(t).icon} size={15} gold={false} />
                    <span className={styles.wAddChipLbl}>{typeName(t)}</span>
                    {count[t] > 0 && (
                      <span className={styles.wOnBoard}>
                        {count[t] > 1 && <span className={styles.wOnBoardN} aria-hidden="true">{count[t]}</span>}
                        <span className={styles.wOnBoardDot} aria-hidden="true" />
                        <span className="sr-only">{count[t] > 1 ? `${count[t]} on this board` : 'on this board'}</span>
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className={styles.wPickDesc} aria-live="polite">
          {hover ? <><b>{typeName(hover)}</b><br />{typeMeta(hover).blurb || ''}</> : room ? 'Hover a widget to see what it shows.' : 'Close a widget, or open another board, to add one.'}
        </div>
      </>}
    </BarMenu>
  )
}

export function ToolsMenu({ items }) {
  const [open, setOpen] = useState(false)
  const running = items.some(([, , , on]) => on) // a mode that is on is marked on the button too, as on /charts
  return (
    <BarMenu open={open} setOpen={setOpen} label="Tools" triggerClass={`${styles.tbSoft}${running ? ` ${styles.tbModeOn}` : ''}`} guide="screener.tools" trigger={<>Tools<UIcon name="chevronDown" size={12} gold={false} /></>}>
      {close => items.map(([icon, label, fn, on]) => <BarItem key={label} icon={icon} label={label} on={on && 'on'} onClick={() => { close(); fn() }} />)}
    </BarMenu>
  )
}
