// One choice: a button that says it, and a list to search with everything it could be. For the fields, groups and
// screens a widget is set to, of which there are too many for a plain menu.
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import Input from '../../../../components/ui/Input'
import UIcon from '../../../../components/ui/UIcon'
import useFloatMenu from '../../focus/floatMenus'
import focus from '../../focus/FocusScreener.module.css'
import table from '../Table.module.css'
import { STATS, typeFor } from './asks'
import css from './Analysis.module.css'

const SIZE = { width: 370, height: 420 } // the longest field name fits

/** `groups`: [{ key, label, items: [{ key, label, hint }] }]. `head`, `foot`: what stands above and under the list, given
 *  `close`. `note`: said in place of the list. */
export default function PickOne({ label, value = null, groups, onPick, children, className = focus.linkBtn, title, head = null, foot = null, note = null, find = 'Find' }) {
  const [open, setOpen] = useState(false)
  const btn = useRef(null)
  const float = useFloatMenu(open, btn, SIZE)
  const close = back => { setOpen(false); if (back) btn.current?.focus() }
  return (
    <>
      <button ref={btn} type="button" className={className} aria-haspopup="dialog" aria-expanded={open} aria-label={label} title={title} onClick={() => setOpen(o => !o)}>{children}</button>
      {open && (!float.floats || float.style) && float.draw(
        <Panel label={label} value={value} groups={groups} head={head} foot={foot} note={note} find={find} button={btn} close={close}
          onPick={key => { onPick(key); close(true) }} style={float.style ? { ...float.style, height: SIZE.height } : { width: SIZE.width }} />)}
    </>
  )
}

function Panel({ label, value, groups, onPick, head, foot, note, find, button, close, style }) {
  const [q, setQ] = useState('')
  const root = useRef(null), search = useRef(null), id = useId()
  const closer = useRef(close)
  useLayoutEffect(() => { closer.current = close })
  useEffect(() => {
    (search.current || root.current).focus()
    const doc = root.current.ownerDocument
    const outside = e => { if (!root.current?.contains(e.target) && !button.current?.contains(e.target) && !e.target.closest?.('[role="listbox"]')) closer.current(false) }
    doc.addEventListener('pointerdown', outside)
    return () => doc.removeEventListener('pointerdown', outside)
  }, [button])
  const found = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
    return groups.map(g => ({ ...g, items: g.items.filter(i => words.every(w => `${i.label} ${g.label || ''}`.toLowerCase().includes(w))) })).filter(g => g.items.length)
  }, [groups, q])
  const all = found.flatMap(g => g.items)
  const [at, setAt] = useState(null) // the row the arrow keys are on: the chosen one until they move
  const on = Math.max(0, all.findIndex(i => i.key === (at ?? (q ? null : value))))
  const row = key => `${id}-${key}`
  useEffect(() => { const key = all[on]?.key; if (key != null) root.current?.ownerDocument.getElementById(row(key))?.scrollIntoView?.({ block: 'nearest' }) }, [on, q]) // eslint-disable-line react-hooks/exhaustive-deps -- when the row changes, not the list
  const keys = e => {
    e.stopPropagation()
    if (e.key === 'Escape') { e.preventDefault(); close(true) } else if (e.target === search.current && all.length) {
      if (e.key === 'Enter') { e.preventDefault(); onPick(all[on].key) }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setAt(all[(on + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length].key) }
    }
  }
  return (
    <div ref={root} tabIndex={-1} role="dialog" aria-label={label} className={`${focus.menu} ${table.panel} ${css.panel}`} style={style} onKeyDown={keys}>
      {head && <div className={css.panelHead}>{head}</div>}
      {note ? <p className={table.nothing}>{note}</p> : <>
        <Input ref={search} className={table.search} role="combobox" aria-expanded="true" aria-controls={`${id}-list`} aria-activedescendant={all[on] ? row(all[on].key) : undefined}
          placeholder={find} aria-label={find} value={q} onChange={e => { setQ(e.target.value); setAt(null) }} />
        <div id={`${id}-list`} role="listbox" aria-label={label} className={table.scroll}>
          {found.map(g => (
            <div key={g.key} role="group" aria-label={g.label || undefined}>
              {g.label && <div className={table.group} aria-hidden="true">{g.label}</div>}
              {g.items.map(i => (
                <div key={i.key} id={row(i.key)} role="option" aria-selected={i.key === value} data-at={all[on]?.key === i.key ? '' : undefined} className={css.option} onClick={() => onPick(i.key)}>
                  <span className={table.pickName}>{i.label}</span>
                  {i.hint && <span className={table.pickHead}>{i.hint}</span>}
                  {i.key === value && <span className={css.tick}><UIcon name="check" size={13} gold={false} /></span>}
                </div>
              ))}
            </div>
          ))}
          {!all.length && <p className={table.nothing}>Nothing matches &ldquo;{q.trim()}&rdquo;.</p>}
        </div>
      </>}
      {foot && <div className={table.foot}>{foot(() => close(true))}</div>}
    </div>
  )
}

/** What a number is: how many, or an average, a share and so on of a field. A new kind that the field in place cannot
 *  answer waits for its field. */
export function PickMeasure({ measure, fields, onPick, stats = STATS, countNote, ...rest }) {
  const [stat, setStat] = useState(measure.stat)
  const [was, setWas] = useState(measure.stat)
  if (was !== measure.stat) { setWas(measure.stat); setStat(measure.stat) }
  const type = typeFor(stat)
  const choose = next => {
    setStat(next)
    const needs = typeFor(next)
    if (!needs) onPick({ stat: next, field: null })
    else if (fields.of(measure.field)?.type === needs) onPick({ stat: next, field: measure.field })
  }
  return (
    <PickOne {...rest} value={measure.field} groups={type ? fields.groups(type, [measure.field]) : []} find="Find a field" note={type ? null : countNote}
      onPick={field => onPick({ stat, field })}
      head={<ChoiceMenu ariaLabel="What to work out" value={stat} options={stats.map(([value, label]) => ({ value, label }))} onChange={choose} />} />
  )
}
