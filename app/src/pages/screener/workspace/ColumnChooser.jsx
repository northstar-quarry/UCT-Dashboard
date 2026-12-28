// "Columns" on a table's line of controls: the columns shown, in order, then every other one under its group.
// A change shows in the table at once; there is nothing to apply.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import Checkbox from '../../../components/ui/Checkbox'
import Input from '../../../components/ui/Input'
import UIcon from '../../../components/ui/UIcon'
import Down from '../focus/Down'
import useFloatMenu from '../focus/floatMenus'
import Menu, { MenuItem } from '../focus/Menu'
import { COLUMN_DEFS } from '../columnDefs'
import { bareName } from '../focus/bareDef'
import { MAX_COLUMNS, cleanColumns, columnGroups, moveColumn } from '../focus/tableColumns'
import focus from '../focus/FocusScreener.module.css'
import css from './Table.module.css'

const WIDTH = 320

/** `own`: these columns were chosen (by the member, or saved with the screen); null: they follow the screen. `btn`: the button that opens it;
 *  `drawn: false` when that button is not here but on the list's headings (LineHead.jsx). `setup`: whether the setup's words show. */
export default function ColumnChooser({ keys, own, meta, failed = false, open, setOpen, onChange, btn, drawn = true, setup, onSetup }) {
  const float = useFloatMenu(open, btn, { width: WIDTH, height: 480 })
  return (
    <>
      {drawn && <button ref={btn} type="button" className={`${focus.linkBtn} ${focus.choice}`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}><b className={focus.listHeadValue}>Columns</b><Down /></button>}
      {open && (!float.floats || float.style) && float.draw(
        <Panel keys={keys} own={own} meta={meta} failed={failed} onChange={onChange} setup={setup} onSetup={onSetup} table={drawn} button={btn} style={float.style ? { ...float.style, height: 480 } : { width: WIDTH }}
          onClose={back => { setOpen(false); if (back) btn.current?.focus() }} />)}
    </>
  )
}

function Panel({ keys, own, meta, failed, onChange, setup, onSetup, table, onClose, button, style }) {
  const [q, setQ] = useState('')
  const root = useRef(null), search = useRef(null)
  const close = useRef(onClose)
  useLayoutEffect(() => { close.current = onClose })
  useEffect(() => {
    search.current?.focus()
    const doc = root.current.ownerDocument
    // its own menus are drawn on the page's body, outside this panel
    const outside = e => { if (!root.current?.contains(e.target) && !button.current?.contains(e.target) && !e.target.closest?.('[role="menu"]')) close.current(false) }
    doc.addEventListener('pointerdown', outside)
    return () => doc.removeEventListener('pointerdown', outside)
  }, [button])
  const groups = useMemo(() => columnGroups(meta, keys), [meta, keys])
  const named = useMemo(() => new Map(groups.flatMap(g => g.columns).map(c => [c.key, c.label])), [groups])
  const needle = q.trim().toLowerCase()
  const found = groups.map(g => ({ ...g, columns: g.columns.filter(c => !needle || `${c.label} ${c.also}`.toLowerCase().includes(needle) || g.label.toLowerCase().includes(needle)) })).filter(g => g.columns.length)
  const full = keys.length >= MAX_COLUMNS
  const flip = key => onChange(keys.includes(key) ? keys.filter(k => k !== key) : [...keys, key])
  const row = (key, label, i = null) => {
    const on = keys.includes(key)
    const short = COLUMN_DEFS[key].label // its name over the column
    return (
      <div key={key} className={css.pick}>
        <label><Checkbox checked={on} disabled={on ? keys.length === 1 : full} onChange={() => flip(key)} /><span className={css.pickName}>{label}</span></label>
        {short !== label && <span className={css.pickHead} aria-hidden="true">{short}</span>}
        {i != null && (
          <span className={css.nudge}>
            <button type="button" aria-label={`Move ${label} up`} disabled={i === 0} onClick={() => onChange(moveColumn(keys, key, i - 1))}><UIcon name="chevronUp" size={12} gold={false} /></button>
            <button type="button" aria-label={`Move ${label} down`} disabled={i === keys.length - 1} onClick={() => onChange(moveColumn(keys, key, i + 1))}><UIcon name="chevronDown" size={12} gold={false} /></button>
          </span>
        )}
      </div>
    )
  }
  const sets = (meta?.views || []).map(v => ({ ...v, columns: cleanColumns(v.columns) })).filter(v => v.columns)
  return (
    <div ref={root} role="dialog" aria-label="Columns" className={`${focus.menu} ${css.panel}`} style={style}
      onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); onClose(true) } }}>
      <Input ref={search} className={css.search} placeholder="Find a column" aria-label="Find a column" value={q} onChange={e => setQ(e.target.value)} />
      <div className={css.scroll}>
        {!needle && <h3 className={css.group}>Shown</h3>}
        {(!needle || 'setup'.includes(needle)) && <div className={css.pick}><label><Checkbox checked={setup} onChange={() => onSetup(!setup)} /><span className={css.pickName}>Setup, in words</span></label></div>}
        {!needle && keys.map((k, i) => row(k, named.get(k) || bareName(k), i))}
        {found.map(g => {
          const left = needle ? g.columns : g.columns.filter(c => !keys.includes(c.key))
          return left.length ? <section key={g.key}><h3 className={css.group}>{g.label}</h3>{left.map(c => row(c.key, c.label))}</section> : null
        })}
        {!meta && <p className={css.nothing} role="status">{failed ? "The other columns couldn't be loaded." : 'Loading the other columns…'}</p>}
        {meta && needle && !found.length && !'setup'.includes(needle) && <p className={css.nothing}>No column matches &ldquo;{q.trim()}&rdquo;.</p>}
      </div>
      <div className={css.foot}>
        {sets.length > 0 && (
          <Menu label="Ready-made sets" trigger="Ready-made sets" triggerClassName={focus.linkBtn} width={230}>
            {sets.map(v => <MenuItem key={v.key} hint={v.columns.length} onSelect={() => onChange(v.columns)}>{v.label}</MenuItem>)}
          </Menu>
        )}
        {table && (own ? <button type="button" className={focus.linkBtn} title="Show what this screen's rules and order are about" onClick={() => onChange(null)}>Follow the screen</button> : <span>{full ? `${MAX_COLUMNS} at most` : 'Following the screen'}</span>)}
      </div>
    </div>
  )
}
