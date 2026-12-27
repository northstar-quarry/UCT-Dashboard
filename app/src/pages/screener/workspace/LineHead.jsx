// The headings over a list in its own row style: a click sorts, an edge dragged sizes, "+" (or a right-click) opens the
// columns. The rows read the widths from the list's own style (`--w-…`, focus/board/Board.module.css); Setup has what is left.
import UIcon from '../../../components/ui/UIcon'
import s from '../focus/board/Board.module.css'
import css from './Table.module.css'
import { LINE_COLS, lineWidth } from './lineColumns'
import { FACT_HEAD } from '../focus/rowFact'

const LEAST = 44 // what an edge leaves of Setup

export default function LineHead({ sort, widths, shape, fact, onSort, onWidths, onChoose, choosing, addRef }) {
  // While an edge is dragged only the list's own style changes; the width is kept when it is let go.
  const grab = (e, key, dir) => {
    if (e.button !== 0) return
    e.preventDefault(); e.stopPropagation()
    const grip = e.currentTarget, cell = grip.parentElement, list = cell.closest('[data-board-rows]'), from = e.clientX, name = `--w-${key}`
    const was = cell.getBoundingClientRect().width
    const most = was + Math.max(0, cell.parentElement.querySelector('[data-setup]').getBoundingClientRect().width - LEAST)
    let now = null
    const drag = ev => { now = Math.min(most, lineWidth(key, was + (ev.clientX - from) * dir)); list.style.setProperty(name, `${now}px`) }
    const done = ev => {
      for (const t of ['pointermove', 'pointerup', 'pointercancel']) grip.removeEventListener(t, t === 'pointermove' ? drag : done)
      if (now == null) return
      if (ev.type === 'pointerup') onWidths({ ...widths, [key]: Math.round(now) })
      else if (widths?.[key]) list.style.setProperty(name, `${widths[key]}px`)
      else list.style.removeProperty(name)
    }
    grip.setPointerCapture?.(e.pointerId)
    grip.addEventListener('pointermove', drag); grip.addEventListener('pointerup', done); grip.addEventListener('pointercancel', done)
  }
  const reset = key => { if (widths?.[key]) { const { [key]: _own, ...rest } = widths; onWidths(rest) } }
  const col = key => {
    const { label, cell, words } = LINE_COLS[key], on = sort?.key === key, dir = key === 'ticker' ? 1 : -1 // its grip is on the side of Setup
    return (
      <span className={`${s[cell]} ${css.lineCell}`} data-text={key === 'ticker' ? '' : undefined} data-on={on ? '' : undefined}>
        <button type="button" className={css.lineName} aria-label={on ? `${label}, sorted ${words[sort.dir === 'asc' ? 0 : 1]}` : `Sort by ${label}`} onClick={() => onSort(key)}>
          {label}{on && <span aria-hidden="true">{sort.dir === 'asc' ? '↑' : '↓'}</span>}
        </button>
        <span className={css.lineGrip} data-side={dir > 0 ? 'right' : 'left'} data-grip={key} aria-hidden="true" onPointerDown={e => grab(e, key, dir)} onDoubleClick={() => reset(key)} />
      </span>
    )
  }
  return (
    <div className={`${s.cols} ${s.rLine} ${css.lineHead}`} data-near={fact ? '' : undefined} role="group" aria-label="Columns of the list" onKeyDown={e => e.stopPropagation()}
      // touch-menu: "+" opens the same panel
      onContextMenu={e => { e.preventDefault(); onChoose() }}>
      <span className={s.cRadar} />{shape.place && <span className={s.cPlace} />}{shape.logos && <span className={s.cLogo} />}
      {col('ticker')}
      <span className={`${s.cSetup} ${css.lineSetup}`} data-setup=""><span className={s.cSetupText}>Setup</span>
        <button ref={addRef} type="button" className={css.lineAdd} aria-label="Add a column" title="Add a column" aria-haspopup="dialog" aria-expanded={choosing} onClick={onChoose}><UIcon name="plus" size={11} gold={false} /></button>
        {fact && <span className={s.cNear}>{FACT_HEAD[fact]}</span>}
      </span>
      {shape.spark && <span className={s.cSpark} />}
      {col('rs_rank')}{col('chg_pct_1d')}{col('price')}
    </div>
  )
}
