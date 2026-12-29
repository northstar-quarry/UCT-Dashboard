// The top bar's menus, drawn as the Charts page's are: Layouts (every board, and the ready-made ones),
// Add widget (one click puts it on the board) and Tools.
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import UIcon from '../../../components/ui/UIcon'
import { menuGroups } from '../../../widgets/registry'
import { boardRefusalSentence } from '../../charts/boardBound'
import styles from '../../charts/ChartsWorkspace.module.css'
import css from './Workspace.module.css'
import BoardPicture from './BoardPicture'
import boardItems from './boardItems'
import { MAX_WIDGETS } from './boardModel'
import { MENU_TYPES, isOptionType, isScreenerType, typeMeta, typeName } from './widgetTypes'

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

/** `picture`: a board drawn small in the icon's place. `tip`: one line, with the hint as its tip. `note`: at the end of that line. */
export function BarItem({ icon, picture = null, label, hint, note, tip = false, on = false, disabled = false, onClick }) {
  return (
    <button type="button" className={styles.addMenuItem} disabled={disabled} title={tip ? hint : undefined} onClick={onClick}>
      {picture ? <BoardPicture widgets={picture} bare /> : <span className={styles.tbGlyph} aria-hidden="true">{icon && <UIcon name={icon} size={15} gold={false} />}</span>}
      <span className={styles.tbLbl}>{label}{hint && !tip && <span className={styles.tbHint}>{hint}</span>}</span>
      {note && <span className={`${styles.tbHint} ${css.rowNote}`}>{note}</span>}
      {on && <span className={styles.tbCheck}><UIcon name="check" size={13} gold={false} /><span className="sr-only">{on === true ? 'open now' : on}</span></span>}
    </button>
  )
}

// `sure`: the second press does it. It forgets the first when the menu closes.
function SureItem({ sure, label, onClick, ...rest }) {
  const [asked, setAsked] = useState(false)
  return <BarItem {...rest} label={asked ? sure : label} onClick={asked ? onClick : () => setAsked(true)} />
}

export function LayoutsMenu(props) {
  const { workspace } = props
  const [open, setOpen] = useState(false)
  return (
    <BarMenu open={open} setOpen={setOpen} label={`Layouts, ${workspace.board.name}`} triggerClass={styles.tbTabList} menuClass={css.layouts} guide="screener.layouts"
      trigger={<UIcon name="chevronDown" size={15} gold={false} />}>
      {close => boardItems(props).map(g => (
        <Fragment key={g.label}>
          <div className={styles.addMenuGroupLabel}>{g.label}</div>
          {g.rows.map(({ key, icon, picture, label, hint, note, on, off, run, sure }) => {
            const Item = sure ? SureItem : BarItem
            return <Item key={key} {...(sure ? { sure } : {})} icon={icon} picture={picture} label={label} hint={hint} note={note} tip on={on} disabled={off} onClick={() => { run(); close() }} />
          })}
        </Fragment>
      ))}
    </BarMenu>
  )
}

/** `options`: 'none' where option data is switched off, else 'after' or 'first' (the side the member is on). */
export function AddWidgetMenu({ widgets, onAdd, open, setOpen, options = 'after' }) {
  const [hover, setHover] = useState(null)
  const groups = useMemo(() => {
    const own = MENU_TYPES.filter(isScreenerType), rest = new Set(MENU_TYPES.filter(t => !isScreenerType(t)))
    const charts = menuGroups('workspace').map(g => ({ ...g, items: g.items.filter(t => rest.delete(t)) })).filter(g => g.items.length)
    const stocks = { key: 'screener', label: 'Screener', items: own.filter(t => !isOptionType(t)) }, contracts = { key: 'options', label: 'Options', items: own.filter(isOptionType) }
    return [...(options === 'first' ? [contracts, stocks] : options === 'after' ? [stocks, contracts] : [stocks]), ...charts, ...(rest.size ? [{ key: 'more', label: 'Selected stock', items: [...rest] }] : [])]
  }, [options])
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
                  <button key={t} type="button" className={styles.wAddChip} data-add-widget={t} disabled={!room} title={typeMeta(t).blurb || typeMeta(t).label}
                    onMouseEnter={() => setHover(t)} onFocus={() => setHover(t)} onClick={() => { onAdd(t); close() }}>
                    <UIcon name={typeMeta(t).icon} size={15} gold={false} />
                    <span className={styles.wAddChipLbl}>{typeMeta(t).label}</span>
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
      {close => items.map(([icon, label, fn, on, hint]) => <BarItem key={label} icon={icon} label={label} hint={hint} on={on && 'on'} onClick={() => { close(); fn() }} />)}
    </BarMenu>
  )
}
