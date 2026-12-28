// The rows of an options widget: a header that sorts, and rows that put their stock on the chart. The look and the keys
// are the Results list's table (../TableRows.jsx, ../../focus/useFocusSelection.js).
import { memo, useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import CompanyLogo from '../../../../components/CompanyLogo'
import { useFlagged } from '../../../../hooks/useFlagged'
import { useNeighborWarm } from '../../../../hooks/useNeighborWarm'
import { chartsLinkPath } from '../../../../lib/chartDeepLink'
import { ariaSortFor } from '../../../../lib/presentation/dataGrid'
import { useSize } from '../analysis/useList'
import board from '../../focus/board/Board.module.css'
import useWatchlistTarget from '../../focus/useWatchlistTarget'
import { typeLabel } from '../../options/contractLabel'
import StockMenu from '../StockMenu'
import table from '../Table.module.css'
import { columnsThatFit, sortAfter } from './asks'
import own from './Options.module.css'

const px = n => `calc(${n}px * var(--scr-size, 1))`
const typing = t => /^(input|textarea|select)$/i.test(t.tagName || '') || t.isContentEditable
const SAID_MS = 3500
// What the longest name takes as it is drawn, cut or not. Symbols are as wide as their letters, so it has to be measured.
const nameRoom = list => {
  const words = list.ownerDocument.createRange()
  let most = 0
  for (const name of list.querySelectorAll('[role="rowheader"]')) { words.selectNodeContents(name); most = Math.max(most, words.getBoundingClientRect?.().width || 0) }
  return Math.ceil(most) + 12 // the space on both sides of it (.sym)
}

const Row = memo(function Row({ id, row, columns, on, onPick }) {
  const [name, ...rest] = columns
  return (
    <div id={id} role="row" aria-selected={on} data-stock={row.underlying} data-key={row.contract || row.underlying} className={`${board.row} ${table.row} ${own.row} ${on ? board.rowSel : ''}`} onClick={() => onPick(row)}>
      <span role="rowheader" className={table.sym}>
        <span className={board.cLogo}><CompanyLogo sym={row.underlying} size={18} round loading="lazy" /></span>
        <span className={`${table.ticker} ${own.symbol}`}>{row.underlying}</span>{name.after && <span className={own.after}>{name.after(row)}{row.type && <> <em data-type={row.type}>{typeLabel(row.type)}</em></>}</span>}
      </span>
      {rest.map(c => { const said = c.cell(row); return <span key={c.key} role="gridcell" className={c.wide ? own.wide : `${table.num} ${said === '—' ? table.none : ''}`} data-way={c.way?.(row)}>{said}</span> })}
    </div>
  )
})

/** `columns`: [{ key, label, title, width, sort (false: it does not), cell(row), way(row): 'up'|'down', wide }], the first
 *  one the stock's (`after(row)`: what follows its symbol; it then has the room its longest name takes). `spare`: which go
 *  first where the widget is narrow, so no number is ever cut in half; the member finds them again by making it wider.
 *  `least`: what one can do with where that is not enough. `chosen`: the key of the row that is on. `onSay(text)`: a line for
 *  the member. */
export default function OptionTable({ label, columns: every, rows, sort, onSort, chosen = null, onChoose, onSay }) {
  const id = useId(), box = useRef(null), said = useRef(0)
  const navigate = useNavigate()
  const { toggle } = useFlagged()
  const watch = useWatchlistTarget()
  const [slid, setSlid] = useState(false)
  const [measure, size] = useSize()
  const hold = useCallback(node => { box.current = node; measure(node) }, [measure])
  const [name, setName] = useState(0)
  const named = !!every[0].after, text = size?.text
  useLayoutEffect(() => {
    if (!named || !text) return
    const read = () => { if (box.current) setName(nameRoom(box.current) / text) }
    read()
    box.current.ownerDocument.fonts?.ready?.then(read) // a window of its own may still be loading its type
  }, [named, text, rows])
  const columns = useMemo(() => (size ? columnsThatFit(every, size.width / size.text, sort.key, named ? name : 0) : every), [every, size, sort.key, named, name])
  const keyOf = r => r.contract || r.underlying, rowId = key => `${id}-${key}`
  const at = rows.findIndex(r => keyOf(r) === chosen)
  const symbols = useMemo(() => [...new Set(rows.map(r => r.underlying))], [rows])
  useNeighborWarm(symbols, at < 0 ? null : rows[at].underlying, 'D', { radius: 2 })
  const pick = useCallback(row => { box.current?.focus({ preventScroll: true }); onChoose(row) }, [onChoose])
  const say = text => { clearTimeout(said.current); onSay?.(text); said.current = setTimeout(() => onSay?.(null), SAID_MS) }
  const keys = e => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || typing(e.target) || e.target.closest('[data-list-head]')) return
    const step = e.key === 'ArrowDown' || e.key === 'j' || (e.key === ' ' && !e.shiftKey) ? 1 : e.key === 'ArrowUp' || e.key === 'k' ? -1 : 0, row = rows[at]
    if (step) {
      const to = at < 0 ? 0 : at + step
      e.preventDefault(); e.stopPropagation()
      if (!rows[to]) return
      onChoose(rows[to])
      box.current.ownerDocument.getElementById(rowId(keyOf(rows[to])))?.scrollIntoView?.({ block: 'nearest' })
    } else if (row && !e.repeat && e.key === 'Enter') { e.preventDefault(); navigate(chartsLinkPath({ symbol: row.underlying, tf: 'D' })) }
    else if (row && !e.repeat && e.key === 'F' && e.shiftKey) { e.preventDefault(); toggle(row.underlying) }
    else if (row && !e.repeat && !e.shiftKey && (e.key === 'w' || e.key === 'W')) { e.preventDefault(); watch.add(row.underlying).then(r => r?.message && say(r.message)) }
  }
  const style = { '--tcols': columns.map((c, i) => `minmax(${px(c.width)}, ${c.wide ? 2 : i ? 1 : 1.4}fr)`).join(' '), '--tmin': px(columns.reduce((n, c) => n + c.width, 0)) }
  return (
    <StockMenu className={own.holder}>
      <div ref={hold} role="grid" aria-label={label} aria-rowcount={rows.length + 1} tabIndex={0} aria-activedescendant={at < 0 ? undefined : rowId(chosen)} className={`${table.list} ${own.list}`} style={style}
        data-scrolled={slid ? '' : undefined} onScroll={e => { const on = e.currentTarget.scrollLeft > 0; if (on !== slid) setSlid(on) }} onKeyDown={keys}>
        <div role="row" className={table.head} data-list-head="">
          {columns.map((c, i) => {
            const on = sort.key === c.key, name = <span className={table.label}>{c.label}</span>
            return (
              <span key={c.key} role="columnheader" aria-sort={ariaSortFor(sort, c.key, 'none')} data-text={i ? undefined : ''} data-on={on ? '' : undefined} className={i ? table.cell : `${table.sym} ${table.cell}`}>
                {c.sort === false ? <span className={own.still} title={c.title}>{name}</span>
                  : <button type="button" className={table.name} title={c.title || c.label} onClick={() => onSort(sortAfter(sort, c.key))}>{name}{on && <span aria-hidden="true">{sort.dir === 'asc' ? '↑' : '↓'}</span>}</button>}
              </span>
            )
          })}
        </div>
        {rows.map(r => <Row key={keyOf(r)} id={rowId(keyOf(r))} row={r} columns={columns} on={keyOf(r) === chosen} onPick={pick} />)}
      </div>
    </StockMenu>
  )
}
