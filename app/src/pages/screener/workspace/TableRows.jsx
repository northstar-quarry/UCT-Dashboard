// The Table row style: a header that sorts, moves, resizes and removes its columns, and the rows under it.
// ResultList draws them, so selection, the arrow keys, live prices and loading more are the list's own.
import { memo, useRef, useState } from 'react'
import Sparkline from '../../../components/Sparkline'
import CompanyLogo from '../../../components/CompanyLogo'
import { ariaSortFor } from '../../../lib/presentation/dataGrid'
import { COLUMN_DEFS } from '../columnDefs'
import { fmtPrice, fmtChg } from '../focus/rowNumbers'
import Menu, { MenuDivider, MenuItem } from '../focus/Menu'
import { Mark } from '../focus/board/BoardRow'
import focus from '../focus/FocusScreener.module.css'
import board from '../focus/board/Board.module.css'
import { SETUP, clampWidth, moveColumn, tableLayout } from '../focus/tableColumns'
import css from './Table.module.css'

const inkOf = v => (v > 0 ? focus.up : v < 0 ? focus.down : focus.flat)

export const TableRow = memo(function TableRow({ idBase, r, i, sel, price, chg, onRadar, onSelect, hubProps, columns, setup = false, caption, structure, structureTip, tag, place, hasPlace, spark, logos, showSpark, seen, mark = null }) {
  return (
    <div id={`${idBase}-opt-${r.ticker}`} role="row" aria-selected={sel} data-index={i} data-stock={r.ticker} data-testid={`focus-row-${r.ticker}`} data-seen={seen && !sel ? '' : undefined}
      className={`${board.row} ${css.row} ${sel ? board.rowSel : ''}`} onClick={() => onSelect(i)} {...(hubProps || {})}>
      <span role="rowheader" className={css.sym}>
        <span className={onRadar ? focus.dotOn : focus.dotOff} {...(onRadar ? { 'aria-label': 'On your radar', role: 'img' } : { 'aria-hidden': true })} />
        {hasPlace && <span className={board.cPlace}>{place != null ? place.toLocaleString('en-US') : ''}</span>}
        {logos && <span className={board.cLogo}><CompanyLogo sym={r.ticker} size={18} round loading="lazy" /></span>}
        <span className={css.ticker}>{r.ticker}</span><Mark mark={mark} />
        {tag && !setup && <span className={css.tag} title={tag} aria-label={tag} role="img" />}
      </span>
      {setup && <span role="gridcell" className={css.setup} title={caption || undefined}><span className={board.cSetupText}>{(caption || '').split(' · ')[0]}</span>{tag && <span className={board.softTag}>{tag}</span>}</span>}
      {showSpark && <span role="gridcell" className={css.spark} title="Last 3 months, daily closes">{spark && spark.length > 1 && <Sparkline values={spark} width={52} height={16} fill={false} stroke={1.25} />}</span>}
      {columns.map(c => (c.key === 'base_render' && structure
        ? <span key={c.key} role="gridcell" className={css.text} title={structureTip}>{structure}</span>
        : <Cell key={c.key} c={c} r={r} price={price} chg={chg} />))}
    </div>
  )
})

function Cell({ c, r, price, chg }) {
  if (c.key === 'price') return <span role="gridcell" className={css.num}>{fmtPrice(price)}</span>
  if (c.key === 'chg_pct_1d') return <span role="gridcell" className={`${css.num} ${inkOf(chg)}`}>{fmtChg(chg)}</span>
  const def = COLUMN_DEFS[c.key]
  const v = r[c.key]
  const said = (c.say || def.fmt)(v, r)
  if (c.text) return <span role="gridcell" className={css.text} title={typeof said === 'string' && said.length > 14 ? said : undefined}>{said}</span>
  // a rating is only stronger or weaker: the top ones are bright, never green
  const heat = !def.heat ? '' : def.cell === 'rs' ? (v >= 90 ? css.top : '') : def.heat(v)
  return <span role="gridcell" className={`${css.num} ${heat === 'g' ? focus.up : heat === 'r' ? focus.down : heat.length > 2 ? heat : ''} ${v == null ? css.none : ''}`}>{said}</span>
}

/** `onColumns(keys)`, `onWidths(widths)`, `onSort(key, dir?)`: what the member changed. */
export function TableHead({ columns, sort, widths, shape, onSort, onColumns, onWidths, onSetup, onChoose }) {
  const head = useRef(null)
  const press = useRef(null) // the header being dragged: { key, x, moved }
  const swallow = useRef(false) // the click that ends a drag is not a sort
  const [drop, setDrop] = useState(null) // { key, at }: where it would land
  const keys = columns.map(c => c.key)
  const cells = () => [...head.current.querySelectorAll('[data-col]')]
  const landing = (x, key) => {
    const others = cells().filter(el => el.dataset.col !== key)
    const at = others.findIndex(el => { const b = el.getBoundingClientRect(); return x < b.left + b.width / 2 })
    return at < 0 ? others.length : at
  }
  const down = (e, key) => { swallow.current = false; if (e.button === 0 && e.pointerType !== 'touch') { press.current = { key, x: e.clientX, moved: false }; e.currentTarget.setPointerCapture?.(e.pointerId) } }
  const move = e => {
    const p = press.current
    if (!p || (!p.moved && Math.abs(e.clientX - p.x) < 6)) return
    p.moved = true
    setDrop({ key: p.key, at: landing(e.clientX, p.key) })
  }
  const up = e => {
    const p = press.current
    press.current = null
    setDrop(null)
    if (!p?.moved || e.type === 'pointercancel') return
    swallow.current = true
    onColumns(moveColumn(keys, p.key, landing(e.clientX, p.key)))
  }
  // While an edge is dragged only the list's own style changes; the width is kept when it is let go.
  const grab = (e, key) => {
    e.preventDefault(); e.stopPropagation()
    const edge = e.currentTarget, list = head.current.parentElement, from = e.clientX, was = edge.parentElement.getBoundingClientRect().width
    let now = null
    const draw = w => { const l = tableLayout(columns, { ...widths, [key]: w }, shape); list.style.setProperty('--tcols', l.cols); list.style.setProperty('--tmin', l.min) }
    const drag = ev => { now = clampWidth(was + ev.clientX - from); draw(now) }
    const done = ev => {
      for (const t of ['pointermove', 'pointerup', 'pointercancel']) edge.removeEventListener(t, t === 'pointermove' ? drag : done)
      if (now == null) return
      if (ev.type === 'pointerup') onWidths({ ...widths, [key]: now })
      else draw(widths?.[key])
    }
    edge.setPointerCapture?.(e.pointerId)
    edge.addEventListener('pointermove', drag); edge.addEventListener('pointerup', done); edge.addEventListener('pointercancel', done)
  }
  const keyDown = (e, key) => {
    if (!e.altKey || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return
    e.preventDefault()
    onColumns(moveColumn(keys, key, keys.indexOf(key) + (e.key === 'ArrowLeft' ? -1 : 1)))
  }
  const resetWidth = key => { const { [key]: _own, ...rest } = widths; onWidths(rest) }
  const grip = key => <span className={css.grip} aria-hidden="true" onPointerDown={e => grab(e, key)} onDoubleClick={() => { if (widths?.[key]) resetWidth(key) }} />
  const bySymbol = sort?.key === 'ticker'
  const left = drop ? keys.filter(k => k !== drop.key) : null
  return (
    // The list hears its own keys; a header button or its menu must not move the selection.
    <div ref={head} role="row" className={css.head} data-list-head="" onKeyDown={e => e.stopPropagation()}>
      <span role="columnheader" aria-sort={ariaSortFor(sort, 'ticker', 'none')} data-text="" data-on={bySymbol ? '' : undefined} className={`${css.sym} ${css.cell}`}>
        <button type="button" className={css.name} title="Symbol" onClick={() => onSort('ticker')}><span className={css.label}>Symbol</span>{bySymbol && <span aria-hidden="true">{sort.dir === 'asc' ? '↑' : '↓'}</span>}</button>
      </span>
      {shape.setup && (
        <span role="columnheader" className={css.cell} data-text="">
          <span className={css.still}>Setup</span>
          <span className={css.more}>
            <Menu label="Setup column" trigger="⋯" triggerClassName={css.moreBtn} align="right" width={200}>
              {widths?.[SETUP] && <MenuItem onSelect={() => resetWidth(SETUP)}>Reset width</MenuItem>}
              <MenuItem onSelect={() => onSetup(false)}>Remove column</MenuItem>
              <MenuDivider />
              <MenuItem onSelect={onChoose}>Choose columns</MenuItem>
            </Menu>
          </span>
          {grip(SETUP)}
        </span>
      )}
      {shape.spark && <span role="columnheader" className={css.spark} aria-label="Last 3 months" />}
      {columns.map((c, i) => {
        const on = sort?.key === c.key
        const lands = !left ? undefined : left[drop.at] === c.key ? 'before' : drop.at >= left.length && left[left.length - 1] === c.key ? 'after' : undefined
        return (
          <span key={c.key} role="columnheader" aria-sort={ariaSortFor(sort, c.key, 'none')} data-col={c.key} data-text={c.text ? '' : undefined} data-on={on ? '' : undefined}
            data-drop={lands} data-lifted={drop?.key === c.key ? '' : undefined} className={css.cell}
            // touch-menu: the column's own ⋯ is always in sight on touch (Table.module.css) and opens this same menu
            onContextMenu={e => { e.preventDefault(); e.currentTarget.querySelector('[aria-haspopup="menu"]')?.click() }}>
            <button type="button" className={css.name} title={c.title || c.label} onPointerDown={e => down(e, c.key)} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
              onKeyDown={e => keyDown(e, c.key)} onClick={() => { if (swallow.current) { swallow.current = false; return } onSort(c.key) }}>
              <span className={css.label}>{c.label}</span>{on && <span aria-hidden="true">{sort.dir === 'asc' ? '↑' : '↓'}</span>}
            </button>
            <span className={css.more}>
              <Menu label={`${c.label} column`} trigger="⋯" triggerClassName={css.moreBtn} align="right" width={200}>
                <MenuItem onSelect={() => onSort(c.key, 'desc')}>{c.text ? 'Sort Z to A' : 'Sort high to low'}</MenuItem>
                <MenuItem onSelect={() => onSort(c.key, 'asc')}>{c.text ? 'Sort A to Z' : 'Sort low to high'}</MenuItem>
                <MenuDivider />
                {i > 0 && <MenuItem onSelect={() => onColumns(moveColumn(keys, c.key, i - 1))}>Move left</MenuItem>}
                {i < keys.length - 1 && <MenuItem onSelect={() => onColumns(moveColumn(keys, c.key, i + 1))}>Move right</MenuItem>}
                {widths?.[c.key] && <MenuItem onSelect={() => resetWidth(c.key)}>Reset width</MenuItem>}
                {keys.length > 1 && <MenuItem onSelect={() => onColumns(keys.filter(k => k !== c.key))}>Remove column</MenuItem>}
                <MenuDivider />
                <MenuItem onSelect={onChoose}>Choose columns</MenuItem>
              </Menu>
            </span>
            {grip(c.key)}
          </span>
        )
      })}
    </div>
  )
}
